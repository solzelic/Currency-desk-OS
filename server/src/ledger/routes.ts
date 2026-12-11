import type { FastifyInstance, FastifyRequest } from "fastify";
import { and, eq } from "drizzle-orm";
import Decimal from "decimal.js";
import pg from "pg";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { schema } from "../db/index.js";
import { audit } from "../audit.js";
import { hasBackendPermission } from "../auth/permissions.js";
import { resolveSession, SESSION_COOKIE, setSessionWorkspace } from "../auth/sessions.js";
import { resolveWorkspaceForUser } from "../auth/workspace-scope.js";
import { tenantPlan } from "../routes/tenant.js";
import { consumeStepUp } from "../routes/step-up.js";
import { LedgerError, LedgerService, type LedgerActor } from "./service.js";
import { assertTransfersAvailable } from "./transfers-gate.js";
import { ensureLedgerPrincipal } from "./principal.js";
import {
  LedgerProvisioningService,
  type CustomerInput,
} from "./provisioning.js";
import { TillControlService } from "./till-control.js";
import { VaultControlService } from "./vault-control.js";
import { CostMethodService } from "./cost-method-control.js";
import { EntityZoneService } from "./entity-zone.js";
import {
  ThresholdService,
  type ThresholdChanges,
} from "./threshold-control.js";
import { CurrencyService } from "./currency-control.js";
import { BranchLocationService } from "./branch-location.js";
import { currencyCode } from "./currencies.js";
import { isRetryable, LEDGER_BUSY_MESSAGE } from "./retry.js";
import {
  ChequeService,
  type ChequeCashInput,
  type ChequeReturnInput,
} from "./cheques.js";
import { ReportFilingService, type FilingInput } from "./report-filings.js";
import { StructuringWatchService } from "./structuring-watch.js";
import { LedgerReportingService } from "./reporting.js";
import { ObligationService } from "./obligations.js";
import { guardCustomerMoney, TELLER_HOLD_MESSAGE } from "../screening/gate.js";
import { attachPoolErrorHandler } from "../db/pool-error.js";
import { registerAssistantRoutes } from "../assistant/routes.js";
import { assistantModelFromEnv } from "../assistant/client.js";

/* ============================================================
   A CURRENCY ON A MONEY ROUTE

   Each of the five below was a four-way enum over CAD, USD, EUR and GBP,
   and between them they were the product's real currency ceiling.
   Nothing in the schema needed it — `ledger_till_balances.currency` is a
   `char(3)` — but a Toronto desk running the Philippine corridor was
   refused at the route when it tried to put a peso in a till.

   The route now checks the SHAPE of a currency code and nothing else.
   Whether this particular desk trades it is a question about the desk,
   not about the request, and it is answered where the desk is known —
   `resolveDeskCurrencies` in ./currencies.ts — so the refusal can name
   the set the desk actually holds instead of a list compiled into the
   binary. See migration 020. */
/* The desk's own currency set. `null` hands the question back — see
   CurrencyService.set on why that is not the same as an empty list. */
const deskCurrenciesBody = z.object({
  currencies: z.union([z.array(z.string().trim().min(1).max(8)).max(60), z.null()]),
}).strict();

const decimalString = z.string().regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, "Expected decimal string with at most two places.");
const monetary = (minimum: Decimal.Value) => decimalString.refine((value) => new Decimal(value).gte(minimum) && new Decimal(value).lte("1000000000"), "Amount is outside the permitted range.");
const postBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  customerId: z.string().min(1).max(120),
  from: currencyCode,
  to: currencyCode,
  inputAmount: monetary("0.01"),
  feeCad: monetary("0"),
  purpose: z.string().trim().max(500),
  sourceOfFunds: z.string().trim().max(500),
  thirdParty: z.boolean().default(false),
  thirdPartyName: z.string().trim().max(200).optional(),
  identityNumber: z.string().trim().max(40).optional(),
  usdLargeNotes: z.boolean().optional(),
  usdNoteSerials: z.array(z.string().trim().min(1).max(40)).max(200).optional(),
  reportSuspicion: z.boolean().optional(),
})
  .refine((value) => value.from !== value.to, { message: "Currencies must differ.", path: ["to"] })
  .refine((value) => !value.thirdParty || !!value.thirdPartyName, { message: "Third-party name is required.", path: ["thirdPartyName"] })
  .refine((value) => value.thirdParty || !value.thirdPartyName, { message: "Third-party name requires third-party status.", path: ["thirdPartyName"] });
const reverseBody = z.object({ idempotencyKey: z.string().min(1).max(200), reason: z.string().trim().min(1).max(1000) });
const customerBody = z.object({
  externalRef: z.string().trim().min(1).max(200).optional(),
  name: z.string().trim().min(1).max(200),
  risk: z.enum(["normal", "enhanced", "high"]),
  idStatus: z.enum(["verified", "pending", "missing", "expired"]),
}).strict();
/* A map keyed by currency — a drawer count, an opening position, the unit
   costs beside one.

   Each of these was a `.strict()` object with exactly four keys: CAD,
   USD, EUR and GBP. The count one was the dangerous member of the set.
   Once a desk could HOLD a peso (migration 020) but still could not
   COUNT one, its day could never be closed — a close refuses to run
   unless every ledger currency has a real count, so the drawer with
   pesos in it would have locked the till open. Removing a ceiling in one
   place and leaving it in another is worse than leaving it everywhere.

   Keyed on the code's shape; whether this desk trades it is answered
   where the desk is known. Uppercase is required rather than coerced,
   because these keys are compared against balances the ledger returns
   uppercase and a silently-normalised key is a second spelling. */
const byCurrency = <T extends z.ZodTypeAny>(value: T, what: string) =>
  z
    .record(z.string().regex(/^[A-Z]{3}$/, "A currency is a three-letter ISO 4217 code."), value)
    .refine((map) => Object.keys(map).length > 0, `At least one ${what} is required.`);

const balancesBody = z.object({
  balances: byCurrency(monetary("0"), "balance"),
}).strict();
const transactionQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
const tillCounts = byCurrency(monetary("0"), "count");
const countBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  counts: tillCounts,
}).strict();
const handoverBody = countBody.extend({
  approverStaffId: z.string().trim().min(1).max(120).optional(),
  approverPin: z.string().regex(/^\d{4}$/).optional(),
  /* A step-up token from POST /api/staff/pin/verify stands in for the
     approver's PIN (CD-140, PR 2). */
  approverToken: z.string().regex(/^[0-9a-f]{64}$/).optional(),
}).strict();
const closeTillBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  counts: tillCounts,
  note: z.string().trim().max(1000).default(""),
  /* The mark on the drawer when these figures were counted. A whole
     number, carried as text so a long generation is not rounded.
     Missing on a tab opened before the mark existed. That close is
     answered in the route, in a sentence. A mark that is present
     but not a whole number is still a bad request. */
  balanceGeneration: z.string().regex(/^(?:0|[1-9]\d{0,18})$/).nullish(),
}).strict();
const cashMovementBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  direction: z.enum(["in", "out"]),
  currency: currencyCode,
  amount: monetary("0.01"),
  counterpartyType: z.enum(["vault", "bank", "other"]),
  counterpartyRef: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(1000),
}).strict();
/* A unit cost is a ratio, not a money amount, so it is not `monetary`: two
   decimal places on a per-unit figure drift the basis measurably over a day
   of trading, and the column carries twelve. */
const unitCost = z.string()
  .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,12})?$/, "Expected a unit cost with at most twelve places.")
  .refine((value) => new Decimal(value).gt(0) && new Decimal(value).lte("1000000"), "Unit cost is outside the permitted range.");
const vaultBalancesBody = z.object({
  balances: byCurrency(monetary("0"), "balance"),
  /* What a unit of the opening position cost, where the desk can say. Its
     own field rather than a change to `balances` so that every caller
     sending the original shape keeps working — a desk that cannot
     reconstruct what its safe cost must still be able to state what is in
     it, and gets an unset basis rather than an invented one. */
  unitCosts: byCurrency(unitCost, "unit cost").optional(),
}).strict().refine(
  (value) =>
    Object.keys(value.unitCosts ?? {}).every((currency) => currency in value.balances),
  { message: "A unit cost needs an opening amount to belong to.", path: ["unitCosts"] },
);
const vaultReceiptBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  direction: z.enum(["in", "out"]),
  currency: currencyCode,
  amount: monetary("0.01"),
  counterpartyType: z.enum(["supplier", "bank", "other"]),
  counterpartyRef: z.string().trim().min(1).max(200),
  reason: z.string().trim().min(1).max(1000),
  /* The home-currency price of the whole movement — the supplier's invoice
     coming in, the sum the bank credited going out. Optional because the
     cash can reach the safe before the paperwork does. */
  costHome: monetary("0.01").optional(),
}).strict();
const vaultRunBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  toBranchId: z.string().trim().min(1).max(120),
  currency: currencyCode,
  amount: monetary("0.01"),
  reason: z.string().trim().min(1).max(1000),
}).strict();
const movementQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
/* `pack_default` rather than a null: a client that means "hand this back to
   the jurisdiction pack" should have to say so, because a null arriving in a
   JSON body is just as often a field somebody forgot to fill in. */
const costMethodBody = z.object({
  method: z.enum(["weighted_average", "fifo", "pack_default"]),
}).strict();
const entityZoneBody = z.object({
  zone: z.string().trim().min(1).max(64).nullable(),
}).strict();
/* The desk's own thresholds. Every field is optional — a client changing
   the identification line should not have to restate the reporting one,
   and a PUT that carried all four would let a stale screen quietly undo
   somebody else's change to a field it was not editing.

   `pack_default` for the same reason it appears above: a client that means
   "hand this line back to the jurisdiction pack" says so, because a null
   arriving in a JSON body is just as often a field somebody forgot. */
const packDefault = z.literal("pack_default");
const thresholdAmount = z
  .string()
  .trim()
  .regex(/^\d{1,22}(\.\d{1,2})?$/, "A threshold is an amount, to two decimals.")
  .refine((value) => Number(value) > 0, "A threshold has to be above zero.");
const wholeNumber = (max: number) => z.coerce.number().int().min(1).max(max);
const deskThresholdsBody = z.object({
  reportThreshold: z.union([thresholdAmount, packDefault]).optional(),
  idThreshold: z.union([thresholdAmount, packDefault]).optional(),
  /* A month is already an absurd aggregation window and the column agrees;
     the bound exists so a typo cannot become a rule nobody notices. */
  aggregationHours: z.union([wholeNumber(24 * 31), packDefault]).optional(),
  retentionYears: z.union([wholeNumber(100), packDefault]).optional(),
}).strict().refine(
  (value) => Object.values(value).some((field) => field !== undefined),
  { message: "Name at least one threshold to change." },
);
/* A sealed regulatory filing arriving from the worksheet.

   `payload` is left as an opaque object on purpose: it is the regulator's
   form, and every jurisdiction's form is a different shape. Validating its
   contents here would mean this file knowing what an LCTR looks like,
   which is the hardcoding the jurisdiction packs exist to undo — the form
   is data, and it is transcribed in `jurisdiction_reports`.

   The acknowledgement is required because a filing without one is a desk
   claiming it filed with nothing to show for it. */
const iso8601 = z.string().datetime({ offset: true });
const filingBody = z.object({
  reportCode: z.string().trim().min(1).max(40),
  obligationId: z.string().trim().min(1).max(400),
  obligationGroupId: z.string().trim().min(1).max(400),
  reportRef: z.string().trim().min(1).max(200),
  subjectName: z.string().trim().min(1).max(300),
  reportedAmount: decimalString.nullable().default(null),
  reportedCurrency: z.string().trim().length(3).nullable().default(null),
  transactionRefs: z.array(z.string().trim().min(1).max(120)).max(500).default([]),
  aggregationBasis: z.string().trim().max(40).nullable().default(null),
  windowStart: iso8601.nullable().default(null),
  windowEnd: iso8601.nullable().default(null),
  acknowledgementRef: z.string().trim().min(1).max(200),
  payload: z.unknown(),
  amendsFilingId: z.string().trim().min(1).max(120).nullable().default(null),
}).strict();
const filingQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
const watchAckBody = z.object({
  customerId: z.string().trim().min(1).max(200),
}).strict();
/* The window a summary covers, as two instants.

   The caller states them because a business day belongs to a branch's
   clock, not to this server's — see the note on LedgerReportingService
   .summary. Both are optional and omitting both means "everything this
   till has ever posted", which is the only window that needs no timezone
   to be right. */
const summaryQuery = z.object({
  from: iso8601.optional(),
  to: iso8601.optional(),
}).refine(
  (value) => !value.from || !value.to || value.from < value.to,
  { message: "The window has to start before it ends.", path: ["to"] },
);
/* ---- cashing a cheque ----

   Notably absent: a currency field, and a hold-until date.

   The currency IS on the wire, because the server has to be able to
   REFUSE a cheque that is not in the desk's home currency by name rather
   than by silently assuming one — and a field the client cannot send is a
   refusal that cannot be tested. The desk's screens hardcode the home
   currency today and nothing in the UI offers a choice.

   The hold date is not on the wire because it is derived: the till
   session's business date plus the hold the teller chose. The browser
   used to compute it, along with the cheque's own reference number, from
   its own local list — which is how two tills cashing at the same moment
   both minted CHQ-260618-003. Anything a screen can get wrong about money
   is worked out on the server. feeAmount is still on the wire so an
   older screen has a place to put its figure. It is not the booked fee. */
const chequeCashBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  customerId: z.string().min(1).max(120),
  chequeNumber: z.string().trim().min(1).max(60),
  maker: z.string().trim().min(1).max(200),
  draweeBank: z.string().trim().max(200).optional(),
  chequeType: z.string().trim().min(1).max(60),
  typeLabel: z.string().trim().min(1).max(120),
  currency: z.string().trim().length(3),
  faceAmount: monetary("0.01"),
  feeAmount: monetary("0"),
  holdDays: z.coerce.number().int().min(0).max(365),
  endorsed: z.boolean().default(false),
  purpose: z.string().trim().max(500).default(""),
  sourceOfFunds: z.string().trim().max(500).default(""),
}).strict().refine(
  (value) => new Decimal(value.feeAmount).lte(value.faceAmount),
  { message: "The fee cannot be larger than the cheque.", path: ["feeAmount"] },
);
const chequeClearBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  note: z.string().trim().max(1000).optional(),
  reference: z.string().trim().max(200).optional(),
}).strict();
/* A return needs a reason and a reversal needs a reason, and they are
   different acts with different journals — see the long note in
   cheques.ts. Separate bodies so that neither can be posted to the
   other's route by accident of shape. */
const chequeReturnBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  reason: z.string().trim().min(1).max(1000),
  nsf: z.boolean().default(false),
  fraud: z.boolean().default(false),
  note: z.string().trim().max(1000).optional(),
  reference: z.string().trim().max(200).optional(),
}).strict();
const chequeReversalBody = z.object({
  idempotencyKey: z.string().min(1).max(200),
  reason: z.string().trim().min(1).max(1000),
}).strict();
const chequeQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(200),
});
type Resolution = { kind: "authenticated"; actor: LedgerActor } | { kind: "unauthenticated" } | { kind: "scope_denied" } | { kind: "plan_denied" };

const ledgerPools = new WeakMap<FastifyInstance, pg.Pool>();

/* The seam harness registers its reset on this same pool. A second pool
   would be a second checkout while a till transaction still holds one. */
export function ledgerPoolFor(app: FastifyInstance): pg.Pool | undefined {
  return ledgerPools.get(app);
}

export function registerLedgerRoutes(app: FastifyInstance, db: Db, databaseUrl: string) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  attachPoolErrorHandler(pool);
  async function screenMoney(actor: LedgerActor, customerId: string, post: () => Promise<unknown>): Promise<unknown> {
    const plan = await guardCustomerMoney(pool, actor, customerId);
    if (plan.hold) throw new LedgerError("NEEDS_REVIEW", TELLER_HOLD_MESSAGE);
    const body = await post();
    if (plan.outcome === "not_screened" && body && typeof body === "object") return { ...body, screening: "Not screened" };
    return body;
  }
  ledgerPools.set(app, pool);
  const service = new LedgerService(pool);
  const provisioning = new LedgerProvisioningService(pool);
  const tillControl = new TillControlService(pool);
  const vaultControl = new VaultControlService(pool);
  const costMethod = new CostMethodService(pool);
  const entityZone = new EntityZoneService(pool);
  const thresholds = new ThresholdService(pool);
  const branchLocation = new BranchLocationService(pool);
  const currencies = new CurrencyService(pool);
  const reportFilings = new ReportFilingService(pool);
  const structuringWatch = new StructuringWatchService(pool);
  const cheques = new ChequeService(pool);
  const reporting = new LedgerReportingService(pool);
  app.addHook("onClose", async () => { await pool.end(); });

  async function resolveActor(req: FastifyRequest): Promise<Resolution> {
    const user = await resolveSession(db, req.cookies[SESSION_COOKIE]);
    if (!user) return { kind: "unauthenticated" };
    // tier gate: the ledger is a Pro/Premium app — a basic tenant only has
    // the rate board, so its sessions can't post to the book
    if ((await tenantPlan(db, user.tenantId)) === "basic") return { kind: "plan_denied" };
    const workspace = await resolveWorkspaceForUser(
      db,
      user,
      req.headers["x-workspace-id"],
      req.cookies[SESSION_COOKIE],
    );
    if (!workspace) return { kind: "scope_denied" };
    const actor = { userId: user.id, tenantId: user.tenantId, legalEntityId: user.legalEntityId, branchId: workspace.branchId, workspaceId: workspace.id, tillId: workspace.tillId, role: user.role, authorizedBranchIds: user.authorizedBranchIds };
    await ensureLedgerPrincipal(pool, actor);
    return { kind: "authenticated", actor };
  }

  function failure(reply: { code(status: number): { send(value: unknown): unknown } }, error: unknown) {
    /* A serialization failure that survived its retries is contention, not
       a fault: the transaction rolled back whole and nothing was written.
       Saying "unexpected server error" about it is wrong in both halves —
       it is expected, and nothing is in error — and it sends a teller
       looking for a problem with a movement that was perfectly good. */
    if (isRetryable(error)) {
      app.log.warn(error, "ledger contention after retries");
      return reply.code(409).send({
        code: "LEDGER_BUSY",
        message: LEDGER_BUSY_MESSAGE,
      });
    }
    if (!(error instanceof LedgerError)) {
      app.log.error(error, "ledger route failure");
      return reply.code(500).send({ code: "INTERNAL_ERROR", message: "Unexpected server error." });
    }
    const status =
      error.code === "AUTHENTICATION_REQUIRED" || error.code === "WRONG_PIN" ? 401
        : error.code === "PIN_LOCKED" ? 429
        : error.code === "AUTHORIZATION_DENIED" || error.code === "SCOPE_DENIED" || error.code === "HANDOVER_APPROVAL_REQUIRED" || error.code === "SELF_APPROVAL" ? 403
          : error.code === "CUSTOMER_NOT_FOUND" ||
              error.code === "TRANSACTION_NOT_FOUND" ||
              error.code === "LEGAL_ENTITY_NOT_FOUND" ||
              error.code === "FILING_NOT_FOUND" ||
              error.code === "CHEQUE_NOT_FOUND" ||
              error.code === "OBLIGATION_NOT_FOUND" ||
              error.code === "TILL_SESSION_NOT_FOUND" ? 404
              : error.code === "IDEMPOTENCY_IN_PROGRESS" ||
                error.code === "IDEMPOTENCY_CONFLICT" ||
                error.code === "TILL_ALREADY_ACTIVE" ||
                error.code === "TILL_ALREADY_CLOSED" ||
                error.code === "TILL_NOT_OPEN" ||
                error.code === "TILL_HELD" ||
                error.code === "CUSTOMER_EXTERNAL_REF_CONFLICT" ||
                error.code === "VAULT_ALREADY_INITIALIZED" ||
                error.code === "OBLIGATION_ALREADY_FILED" ||
                /* Already cleared, already returned, already reversed —
                   a state conflict, not a bad request. The teller's
                   screen is simply out of date about a cheque somebody
                   else has already dealt with, and 409 is what tells it
                   to go and look again. */
                error.code === "CHEQUE_NOT_HELD" ||
                error.code === "CHEQUE_ALREADY_HELD" ||
                /* Same story on an obligation somebody has already
                   settled, written off or reversed. */
                error.code === "OBLIGATION_NOT_OPEN" ||
                error.code === "OPENING_BALANCES_ALREADY_SET" ||
                error.code === "PACK_OPT_IN_REFUSED" ||
                error.code === "JURISDICTION_PACK_CONFLICT" ? 409
              : 422;
    const body: { code: string; message: string; next?: string; stays?: string; holderName?: string } = {
      code: error.code,
      message: error.message,
    };
    if (error.next) body.next = error.next;
    if (error.stays) body.stays = error.stays;
    if (error.holderName) body.holderName = error.holderName;
    return reply.code(status).send(body);
  }

  async function actorOrReply(
    req: FastifyRequest,
    reply: { code(status: number): { send(value: unknown): unknown } },
  ): Promise<LedgerActor | null> {
    const current = await resolveActor(req);
    if (current.kind === "unauthenticated") {
      reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
      return null;
    }
    if (current.kind === "plan_denied") {
      reply.code(403).send({
        code: "PLAN_NOT_ENTITLED",
        message: "The ledger is a Pro feature — upgrade the plan to use it.",
      });
      return null;
    }
    if (current.kind === "scope_denied") {
      reply.code(403).send({ code: "SCOPE_DENIED" });
      return null;
    }
    return current.actor;
  }

  /* The desk's own topology: which tills this session's branch actually has on
     the ledger. Deliberately NOT resolved through resolveActor — that picks one
     workspace. Listing tills must not go through that: a client that has
     not yet seen this list has no header to send, and a second till at
     the branch must not turn the roster itself into SCOPE_DENIED. Scope
     still comes only from the session record — the request cannot name a
     tenant, entity or branch.

     Which also means a till this session is not posted at is never in the
     answer, so a till switcher built on this list cannot offer somebody a
     drawer they are not authorized to sit at. */
  type SessionUser = NonNullable<Awaited<ReturnType<typeof resolveSession>>>;
  /* Sorted by till id so a client that has to pick one picks the same one on
     every reload rather than following whatever order the database returned. */
  async function branchTills(user: SessionUser) {
    const rows = await db
      .select({ workspace: schema.workspaces, branch: schema.branches })
      .from(schema.workspaces)
      .innerJoin(schema.branches, eq(schema.workspaces.branchId, schema.branches.id))
      .where(and(
        eq(schema.workspaces.tenantId, user.tenantId),
        eq(schema.workspaces.legalEntityId, user.legalEntityId),
        eq(schema.workspaces.branchId, user.branchId),
      ));
    return rows
      .map((row) => ({
        workspaceId: row.workspace.id,
        tillId: row.workspace.tillId,
        branchId: row.branch.id,
        branchName: row.branch.name,
      }))
      .sort((a, b) => a.tillId.localeCompare(b.tillId));
  }

  /* The gate both of them sit behind. Same three refusals, in the same order,
     because the roster is the same disclosure as the list. */
  async function tillListUser(
    req: FastifyRequest,
    reply: { code(status: number): { send(value: unknown): unknown } },
  ): Promise<SessionUser | null> {
    const user = await resolveSession(db, req.cookies[SESSION_COOKIE]);
    if (!user) {
      reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
      return null;
    }
    if ((await tenantPlan(db, user.tenantId)) === "basic") {
      reply.code(403).send({
        code: "PLAN_NOT_ENTITLED",
        message: "The ledger is a Pro feature — upgrade the plan to use it.",
      });
      return null;
    }
    if (!user.authorizedBranchIds.includes(user.branchId)) {
      reply.code(403).send({ code: "SCOPE_DENIED" });
      return null;
    }
    return user;
  }

  app.get("/api/ledger/workspaces", async (req, reply) => {
    try {
      const user = await tillListUser(req, reply);
      return user ? reply.send({ workspaces: await branchTills(user) }) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* The same tills, plus who is on each one according to the book.

     Separate from the list above only because that response shape is what
     other callers already read; this is the one the till switcher uses, and
     the switcher is the reason occupancy has to come from the server at all.
     It used to come from a roster baked into the browser, which announced
     "Till 2 — Express · M. Costa on now" for a till that had never held a
     session and a person the ledger has never heard of. A teller reads that
     line to decide which drawer to sit at.

     `session` is the LATEST session for the till, with its status, or null
     when the till has never been opened. Null means "the book cannot say" —
     the client renders nothing there, never "free". */
  app.get("/api/ledger/till-roster", async (req, reply) => {
    try {
      const user = await tillListUser(req, reply);
      if (!user) return undefined;
      const tills = await branchTills(user);
      const occupancy = await tillControl.branchOccupancy({
        tenantId: user.tenantId,
        legalEntityId: user.legalEntityId,
        branchId: user.branchId,
      });
      return reply.send({
        workspaces: tills.map((till) => ({
          ...till,
          session: occupancy.get(till.workspaceId) ?? null,
        })),
      });
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* Moving the operator to another drawer, recorded.

     The client sends the target workspace in x-workspace-id like every other
     ledger call, so this goes through exactly the same resolution and the same
     refusal as the money routes do: a workspace outside this session's branch,
     or a branch the principal is not authorized for, is SCOPE_DENIED here
     before anything is written or shown.

     It exists so the browser has something to AWAIT before it renames the
     screen. The old switcher changed a label and kept sending the previous
     workspace header, so the header said Till 2 while every read and write
     went to Till 1 — a count saved in that state overwrote an innocent till's
     figures. Now the name on screen only changes after the server has agreed,
     stamped the audit row the confirmation modal promises, and handed back the
     new till's session and balances in the same response. */
  app.post("/api/ledger/till-selection", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      if (!actor) return undefined;
      const selected = await tillControl.selectTill(actor);
      const token = req.cookies[SESSION_COOKIE];
      if (token) await setSessionWorkspace(db, token, actor.workspaceId);
      return reply.send(selected);
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/readiness", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await provisioning.readiness(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/customers", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send({ customers: await provisioning.listCustomers(actor) })
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/customers", async (req, reply) => {
    const parsed = customerBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply
            .code(201)
            .send(
              await provisioning.saveCustomer(
                actor,
                parsed.data as CustomerInput,
              ),
            )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.put("/api/ledger/customers/:customerId", async (req, reply) => {
    const parsed = customerBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(
            await provisioning.saveCustomer(
              actor,
              parsed.data as CustomerInput,
              (req.params as { customerId: string }).customerId,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* The till's cash, for the screen and for the desk assistant alike. */
  async function tillBalancesFor(actor: LedgerActor) {
    const balances = await provisioning.getBalances(actor);
    const current = await tillControl.current(actor);
    /* Same gate as the session below. A teller who does not hold the
       till does not receive the book amounts. */
    if (current.session && current.session.status === "open" && current.session.openedBy !== actor.userId) {
      return {
        tillId: balances.tillId,
        balanceGeneration: balances.balanceGeneration,
        balances: {},
        currencies: current.currencies,
        amountsWithheld: true,
      };
    }
    return balances;
  }

  app.get("/api/ledger/till-balances", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      if (!actor) return;
      return reply.send(await tillBalancesFor(actor));
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/till-session", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      if (!actor) return;
      const current = await tillControl.current(actor);
      /* A count that is not saved yet must not show the expected figure
         to the person who does not hold the till. Variance is the same
         figure with the count subtracted, so it stays off too. */
      if (current.session && current.session.openedBy !== actor.userId) {
        for (const figure of Object.values(current.latestCounts)) {
          const row = figure as { expected?: unknown; storedExpected?: unknown; variance?: unknown };
          delete row.expected;
          delete row.storedExpected;
          delete row.variance;
        }
      }
      if (!hasBackendPermission(actor.role, "till:close")) return reply.send(current);
      const notes = await tillControl.handoverNotes(actor);
      return reply.send({ ...current, handoverFlags: notes.flags, handoverRecords: notes.records });
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/till-sessions/open", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(await tillControl.open(actor))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/till-sessions/handover", async (req, reply) => {
    const parsed = handoverBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      const approval = parsed.data.approverStaffId || parsed.data.approverPin || parsed.data.approverToken
        ? { staffId: parsed.data.approverStaffId ?? "", pin: parsed.data.approverPin ?? "", token: parsed.data.approverToken }
        : undefined;
      return actor
        ? reply.code(201).send(await tillControl.handover(
            actor,
            parsed.data.idempotencyKey,
            parsed.data.counts,
            approval,
            /* The token table is the application database's, which may not
               be the ledger's, so the service is handed the spender. It
               spends only after its own checks, once per takeover. */
            (approverStaffId, token) => consumeStepUp(db, {
              token, action: "till.handover.approve", target: actor.tillId, tenantId: actor.tenantId, byStaffId: actor.userId,
            }).then((spent) => spent.ok && spent.staffId === `${actor.tenantId}:${approverStaffId.trim().toLowerCase()}` ? spent.staffId : null),
          ))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/till-counts", async (req, reply) => {
    const parsed = countBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(
            await tillControl.recordCount(
              actor,
              parsed.data.idempotencyKey,
              parsed.data.counts,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/till-sessions/:sessionId/close", async (req, reply) => {
    const parsed = closeTillBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    /* An old tab, still open across the deploy that added the mark,
       posts the close it always posted: counts, and no generation.
       There is nothing to compare, so this count cannot be written
       back. Say that in a sentence and leave the session open. */
    if (parsed.data.balanceGeneration == null) {
      return reply.code(422).send({
        code: "TILL_COUNT_UNMARKED",
        message: "The desk was updated. Reload, then count again.",
      });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(
            await tillControl.close(
              actor,
              (req.params as { sessionId: string }).sessionId,
              parsed.data.idempotencyKey,
              parsed.data.counts,
              parsed.data.note,
              parsed.data.balanceGeneration,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/till-movements", async (req, reply) => {
    const parsed = cashMovementBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(await tillControl.moveCash(actor, parsed.data))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* How the desk costs its inventory. A setting, not a preference: it lives
     on the legal entity in the book, not in the browser's saved state, because
     it decides what every future sale reports as profit. */
  app.get("/api/ledger/cost-method", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await costMethod.current(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.put("/api/ledger/cost-method", async (req, reply) => {
    const parsed = costMethodBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(
            await costMethod.set(
              actor,
              parsed.data.method === "pack_default" ? null : parsed.data.method,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/entity-zone", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await entityZone.current(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.put("/api/ledger/entity-zone", async (req, reply) => {
    const parsed = entityZoneBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await entityZone.set(actor, parsed.data.zone)) : undefined;
    } catch (error) {
      if (error instanceof LedgerError && error.code === "INVALID_REQUEST") {
        return reply.code(400).send({ code: error.code, message: error.message });
      }
      return failure(reply, error);
    }
  });

  /* What this desk reports and identifies at.

     The pack states what the regulator requires and the desk may tighten
     it, at any time — not only at sign-up. Like the costing method these
     live on the legal entity in the book rather than in the browser's
     saved state, and for a harder reason: the posting path enforces the
     identification line, and a number the server cannot see is a number
     the server cannot enforce. It used to be a hardcoded 3,000.

     The read is `ledger:view` because everybody working the counter needs
     to know where the line is. The write is its own permission. */
  app.get("/api/ledger/desk-thresholds", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await thresholds.current(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* One-way move from the published EU pack onto the 2027 rules.
     The owner permission is the same one that moves a threshold. */
  app.post("/api/ledger/jurisdiction-pack/eu-amlr", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await thresholds.optInEuAmlr(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.put("/api/ledger/desk-thresholds", async (req, reply) => {
    const parsed = deskThresholdsBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    /* "pack_default" becomes the NULL that means "follow the pack". The
       wire says it in words and the column says it in SQL; nothing in
       between gets to confuse the two. */
    const changes: ThresholdChanges = {};
    for (const [field, value] of Object.entries(parsed.data)) {
      if (value === undefined) continue;
      changes[field as keyof ThresholdChanges] =
        value === "pack_default" ? null : value;
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await thresholds.set(actor, changes)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* An owner moves a Canada desk from pack version 1 to version 2.
     There is no route back. Existing desks are not moved by the
     migration that installs version 2. */
  app.post("/api/ledger/jurisdiction-pack/canada-v2", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await thresholds.optInCanadaV2(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* Airside or casino. Serbia demands identity on every buy and sell at
     those counters. The read is the same permission as the threshold
     line, because the teller has to know. The write is the same
     permission as moving a threshold, and it is audited. */
  app.get("/api/ledger/branch-location", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await branchLocation.current(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });
  app.put("/api/ledger/branch-location", async (req, reply) => {
    const parsed = z.object({ airsideOrCasino: z.boolean() }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await branchLocation.set(actor, parsed.data.airsideOrCasino)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* A desk that opened on pack-gb-v1 can move to pack-gb-v2. The
     first pack is not edited. Posted deals keep the pack they were
     stamped with. The same permission as moving a threshold: this
     changes what the next deal is judged against. */
  app.post("/api/ledger/jurisdiction-pack/gb-v2", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(await thresholds.adoptUnitedKingdomV2(actor))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* A desk that opened on pack-ae-v1 can move to pack-ae-v2. The
     first pack is not edited. Posted deals keep the pack they were
     stamped with. The same permission as moving a threshold: this
     changes what the next deal is judged against. */
  app.post("/api/ledger/jurisdiction-pack/ae-v2", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(await thresholds.adoptUnitedArabEmiratesV2(actor))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* WHICH CURRENCIES THIS DESK DEALS IN.

     Read by anyone who can see the ledger; changed by whoever may move a
     reporting line, which is the administrator. Both answers include the
     minor units of anything that is not the ordinary two, so no screen
     has to carry its own table of which currencies have no cents. */
  app.get("/api/ledger/desk-currencies", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await currencies.current(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.put("/api/ledger/desk-currencies", async (req, reply) => {
    const parsed = deskCurrenciesBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(await currencies.set(actor, parsed.data.currencies))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* The desk's filed reports. Scoped to the legal entity, not the till:
     these used to live in one browser's localStorage, which meant two
     counters held two disjoint sets of the same entity's filings and a
     cleared browser held none. */
  app.get("/api/ledger/report-filings", async (req, reply) => {
    const parsed = filingQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(await reportFilings.list(actor, parsed.data.limit))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/report-filings/:filingId", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(
            await reportFilings.get(
              actor,
              (req.params as { filingId: string }).filingId,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* Sealing a report. There is no PUT and no DELETE beside this on purpose:
     a filed report is evidence, the database refuses to let one be edited,
     and a correction arrives here as a new filing naming what it corrects. */
  app.post("/api/ledger/report-filings", async (req, reply) => {
    const parsed = filingBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(await reportFilings.file(actor, parsed.data as FilingInput))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* Just-under deals for one customer. Supervisor and the three STR
     roles. The role set is shared/str-role.js. A teller is refused
     before the list is read and before an acknowledgement is written. */
  app.get("/api/ledger/structuring-watch", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await structuringWatch.list(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/structuring-watch/acknowledge", async (req, reply) => {
    const parsed = watchAckBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(await structuringWatch.acknowledge(actor, parsed.data.customerId))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* ---- CHEQUE CASHING ----

     The desk's cheque register, and the three events in a cheque's life.

     All of it used to live in `cdos_cheques_v1` in one browser, which is
     not a place a cash figure can live: the "Cash at risk" tile on the
     Cheques desk is the branch's own credit exposure, and it was being
     totalled from a store that dies with a browser profile and that the
     second till cannot see. Cashing moved real money out of a real
     drawer and the ledger never heard about it at all.

     There is no PUT and no DELETE here, for the same reason there is none
     beside a filed report: a cheque's history is what somebody will be
     asked about, so a cheque changes by having something HAPPEN to it —
     it clears, it comes back, or the cashing is reversed — and each of
     those is its own posting with its own journal. */
  app.get("/api/ledger/cheques", async (req, reply) => {
    const parsed = chequeQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(await cheques.list(actor, parsed.data.limit))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/cheques", async (req, reply) => {
    const parsed = chequeCashBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(await screenMoney(actor, parsed.data.customerId, () => cheques.cash(actor, parsed.data as ChequeCashInput)))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/cheques/:chequeId/clearance", async (req, reply) => {
    const parsed = chequeClearBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(
            await cheques.clear(
              actor,
              (req.params as { chequeId: string }).chequeId,
              parsed.data,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* Two separate routes, and never one with a flag. A return is money the
     desk has genuinely lost and a reversal is a deal that never happened;
     they book different journals, one keeps the fee and one gives it
     back, and a single endpoint distinguishing them by a boolean is one
     mistyped field away from refunding a fee on every bounced cheque. */
  app.post("/api/ledger/cheques/:chequeId/return", async (req, reply) => {
    const parsed = chequeReturnBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(
            await cheques.returnUnpaid(
              actor,
              (req.params as { chequeId: string }).chequeId,
              parsed.data as ChequeReturnInput,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/cheques/:chequeId/reversal", async (req, reply) => {
    const parsed = chequeReversalBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(
            await cheques.reverseCashing(
              actor,
              (req.params as { chequeId: string }).chequeId,
              parsed.data,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* ---- the reads every summary screen was inventing for itself ----

     The Dashboard, the Ledger header, the Vault position and the close-out
     each derived their headline figures in the browser from a demo seed,
     and each of them was wrong in a different direction. These three
     answer the same questions out of the ledger instead. Read-only, and
     behind the same `ledger:view` gate as every other book read.

     Everything they cannot answer comes back null — see
     docs/ABSENT_FIGURES.md and the note at the top of reporting.ts. */
  app.get("/api/ledger/summary", async (req, reply) => {
    const parsed = summaryQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await reporting.summary(actor, parsed.data)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/position", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await reporting.position(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* CD-326. The desk assistant reads through these same services, as the
     person asking, so it sees what their screens see and no more. */
  registerAssistantRoutes(app, {
    db,
    model: assistantModelFromEnv(),
    actorOrReply,
    log: app.log,
    reads: {
      summaryWindow(input) {
        const parsed = summaryQuery.safeParse(input);
        return parsed.success ? parsed.data : null;
      },
      summary: (actor, window) => reporting.summary(actor, window),
      position: (actor) => reporting.position(actor),
      tillBalances: (actor) => tillBalancesFor(actor),
      vault: (actor) => vaultControl.current(actor),
      zone: async (actor) => (await entityZone.current(actor)).zone ?? null,
    },
  });

  app.get("/api/ledger/jurisdiction", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await reporting.jurisdiction(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* An owner on the published Australia pack can take the current one.
     New desks already open on it. Posted deals are not rewritten. */
  app.post("/api/ledger/jurisdiction-pack/au-v2", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await thresholds.optInAustraliaV2(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/vault", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await vaultControl.current(actor)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/vault/opening-position", async (req, reply) => {
    const parsed = vaultBalancesBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(await vaultControl.initialize(actor, parsed.data.balances, parsed.data.unitCosts))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/vault/receipts", async (req, reply) => {
    const parsed = vaultReceiptBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(await vaultControl.receive(actor, parsed.data))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/vault/runs", async (req, reply) => {
    const parsed = vaultRunBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(await vaultControl.run(actor, parsed.data))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/vault/movements", async (req, reply) => {
    const parsed = movementQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(await vaultControl.movements(actor, parsed.data.limit))
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/opening-balances", async (req, reply) => {
    const parsed = balancesBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply
            .code(201)
            .send(
              await provisioning.initializeBalances(
                actor,
                parsed.data.balances,
              ),
            )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/transactions", async (req, reply) => {
    const parsed = transactionQuery.safeParse(req.query);
    if (!parsed.success) {
      return reply.code(400).send({ code: "INVALID_REQUEST" });
    }
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(
            await provisioning.listTransactions(actor, parsed.data.limit),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.get("/api/ledger/transactions/:transactionId/receipt", async (req, reply) => {
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.send(
            await provisioning.transactionReceipt(
              actor,
              (req.params as { transactionId: string }).transactionId,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* The direct-post path, kept for development only — production and staging
     refuse it below, because a real deal must come from a frozen quote.

     It also books NO COST BASIS. It still credits `revenue:fx_spread` against
     a market mid, which is the model docs/COST_BASIS.md replaced, so anything
     posted here creates inventory the ledger has no purchase price for. That
     is survivable in a scratch database — `ensureBasis` gives such stock a
     labelled estimate the first time it is sold — and would not be survivable
     anywhere else. If this is ever opened up, it needs the cost treatment in
     `postFrozenQuote` first, not a wider gate. */
  app.post("/api/ledger/exchanges", async (req, reply) => {
    if (process.env.NODE_ENV === "production" || process.env.STAGING === "true") return reply.code(410).send({ code: "QUOTE_REQUIRED" });
    const parsed = postBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const current = await resolveActor(req);
      if (current.kind === "unauthenticated") return reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
      if (current.kind === "plan_denied") return reply.code(403).send({ code: "PLAN_NOT_ENTITLED", message: "The ledger is a Pro feature — upgrade the plan to post transactions." });
      if (current.kind === "scope_denied") return reply.code(403).send({ code: "SCOPE_DENIED" });
      return reply.code(201).send(await service.post(current.actor, parsed.data));
    } catch (error) { return failure(reply, error); }
  });

  app.post("/api/ledger/transactions/:transactionId/reversal", async (req, reply) => {
    const parsed = reverseBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const current = await resolveActor(req);
      if (current.kind === "unauthenticated") return reply.code(401).send({ code: "AUTHENTICATION_REQUIRED" });
      if (current.kind === "plan_denied") return reply.code(403).send({ code: "PLAN_NOT_ENTITLED", message: "The ledger is a Pro feature — upgrade the plan to post transactions." });
      if (current.kind === "scope_denied") return reply.code(403).send({ code: "SCOPE_DENIED" });
      return reply.code(201).send(await service.reverse(current.actor, (req.params as { transactionId: string }).transactionId, parsed.data.idempotencyKey, parsed.data.reason));
    } catch (error) { return failure(reply, error); }
  });

  /* ============================================================
     The four deal types that are cash on one side and a promise on the
     other — remittance send and receive, bill payment, money order.

     They post here rather than through the quote path because none of
     them is a quoted exchange: no frozen board rate is involved and
     nothing crosses the drawer in a foreign currency. What each of them
     leaves behind is an OBLIGATION with a balance, and that balance is
     money — see docs/OBLIGATION_LINES.md for the journal at every event
     and why no margin is claimed until settlement.

     Every one of them is idempotent, serializable and retried, refuses
     when the till is shut, and refuses to pay out cash the drawer has
     not got. Those are not four implementations of those rules; they
     are one, in ObligationService.
     ============================================================ */
  const obligations = new ObligationService(pool);
  const idempotencyKey = z.string().trim().min(1).max(200);
  const reference = z.string().trim().min(1).max(200);
  const counterparty = z.string().trim().min(1).max(200);
  /* Purpose and source of funds arrive on every one of these, and are
     allowed to be empty: the SERVER decides whether they were needed,
     against the desk's own reporting line, exactly as it does for an
     exchange. A schema that demanded them here would be a second
     threshold, in a second place, in a product whose whole history is
     two copies of one rule drifting apart. */
  const capture = {
    purpose: z.string().trim().max(500).default(""),
    sourceOfFunds: z.string().trim().max(500).default(""),
    thirdParty: z.boolean().default(false),
    thirdPartyName: z.string().trim().max(200).optional(),
    reportSuspicion: z.boolean().optional(),
  };
  const thirdPartyPaired = <T extends z.ZodTypeAny>(schema: T) =>
    schema
      .refine((value: { thirdParty: boolean; thirdPartyName?: string }) => !value.thirdParty || !!value.thirdPartyName, { message: "Third-party name is required.", path: ["thirdPartyName"] })
      .refine((value: { thirdParty: boolean; thirdPartyName?: string }) => value.thirdParty || !value.thirdPartyName, { message: "Third-party name requires third-party status.", path: ["thirdPartyName"] });
  /* A corridor is a country, ISO-3166 alpha-2. Two letters and nothing
     else, because it ends up in a char(2) column that a report reads. */
  const corridor = z.string().trim().length(2).regex(/^[A-Z]{2}$/, "A corridor is an ISO country code.");
  const currency = z.string().trim().length(3).regex(/^[A-Z]{3}$/, "A currency is an ISO code.");

  const remittanceSendBody = thirdPartyPaired(z.object({
    idempotencyKey,
    customerId: z.string().min(1).max(120),
    reference,
    principalAmount: monetary("0.01"),
    feeAmount: monetary("0"),
    payoutCurrency: currency,
    payoutAmount: monetary("0.01"),
    corridor,
    partner: counterparty,
    beneficiaryName: z.string().trim().min(1).max(200),
    beneficiaryAddress: z.string().trim().max(500).optional(),
    ...capture,
  }).strict());

  const remittanceReceiveBody = thirdPartyPaired(z.object({
    idempotencyKey,
    customerId: z.string().min(1).max(120),
    reference,
    sentCurrency: currency,
    sentAmount: monetary("0.01"),
    payoutAmount: monetary("0.01"),
    feeAmount: monetary("0"),
    corridor,
    partner: counterparty,
    beneficiaryName: z.string().trim().max(200).optional(),
    beneficiaryAddress: z.string().trim().max(500).optional(),
    ...capture,
  }).strict());

  const billPaymentBody = thirdPartyPaired(z.object({
    idempotencyKey,
    customerId: z.string().min(1).max(120),
    reference,
    billAmount: monetary("0.01"),
    feeAmount: monetary("0"),
    biller: counterparty,
    accountRef: z.string().trim().min(1).max(200),
    ...capture,
  }).strict());

  const moneyOrderBody = thirdPartyPaired(z.object({
    idempotencyKey,
    customerId: z.string().min(1).max(120),
    reference,
    faceAmount: monetary("0.01"),
    feeAmount: monetary("0"),
    payee: counterparty,
    serial: z.string().trim().min(1).max(120),
    ...capture,
  }).strict());

  /* A settlement amount may be zero — a corridor partner that nets a
     payout against what it already owed the desk really did discharge
     the obligation for nothing — so the floor is 0 and not a cent. What
     it may not be is absent, because the entire point of settlement is
     that a real price finally exists. */
  const settlementBody = z.object({
    idempotencyKey,
    amountHome: monetary("0"),
    reference: z.string().trim().max(200).optional(),
    note: z.string().trim().max(1000).optional(),
  }).strict();
  const writeOffBody = z.object({
    idempotencyKey,
    reason: z.string().trim().min(1).max(1000),
  }).strict();
  const obligationQuery = z.object({
    status: z.enum(["open", "settled", "written_off", "reversed"]).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  });

  /* One helper for four routes that differ only in which service method
     they call. Written out four times it would be four places for the
     201, the parse failure and the actor gate to drift apart. */
  function obligationPost<T>(
    path: string,
    body: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
    post: (actor: LedgerActor, input: T) => Promise<unknown>,
    /* NoInfer: the gate only reads the retry key, so it must not narrow
       the input type the route's own body schema decides. */
    gate?: (actor: LedgerActor, input: NoInfer<T>) => Promise<void>,
  ) {
    app.post(path, async (req, reply) => {
      const parsed = body.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
      try {
        const actor = await actorOrReply(req, reply);
        if (!actor) return undefined;
        /* A gate refuses before screening, idempotency or any write (CD-111). */
        if (gate) await gate(actor, parsed.data);
        const input = parsed.data as T & { customerId: string };
        return reply.code(201).send(await screenMoney(actor, input.customerId, () => post(actor, parsed.data)));
      } catch (error) {
        return failure(reply, error);
      }
    });
  }

  /* Transfers are off for a real shop (CD-111): refused and audited
     before sanctions screening, and before the posting service reads
     idempotency or writes money. Each refused retry gets its own audit
     event, not a financial replay. Settling or writing off an obligation
     below is not gated. */
  const transfersGate = (direction: "send" | "receive") =>
    async (actor: LedgerActor, input: { idempotencyKey: string }): Promise<void> => {
      try {
        await assertTransfersAvailable(db, actor.tenantId);
      } catch (error) {
        if (error instanceof LedgerError && error.code === "TRANSFERS_NOT_AVAILABLE") {
          // Scope is authenticated; only the schema-bounded retry key is
          // caller supplied. Never copy customer, beneficiary or money fields.
          // An audit failure propagates and can never reach the posting call.
          await audit(db, {
            tenantId: actor.tenantId, legalEntityId: actor.legalEntityId,
            branchId: actor.branchId, actorId: actor.userId,
            action: "transfer.refused_real_shop",
            detail: { route: `/api/ledger/remittances/${direction}`, idempotencyKey: input.idempotencyKey },
          });
        }
        throw error;
      }
    };
  obligationPost("/api/ledger/remittances/send", remittanceSendBody, (actor, input) =>
    obligations.remittanceSend(actor, input), transfersGate("send"));
  obligationPost("/api/ledger/remittances/receive", remittanceReceiveBody, (actor, input) =>
    obligations.remittanceReceive(actor, input), transfersGate("receive"));
  obligationPost("/api/ledger/bill-payments", billPaymentBody, (actor, input) =>
    obligations.billPayment(actor, input));
  obligationPost("/api/ledger/money-orders", moneyOrderBody, (actor, input) =>
    obligations.moneyOrder(actor, input));

  app.get("/api/ledger/obligations", async (req, reply) => {
    const parsed = obligationQuery.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      return actor ? reply.send(await obligations.list(actor, parsed.data)) : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* Settling and writing off are separate routes on purpose. They are
     different acts — one is a promise honoured for a real price, the
     other is money the desk lost — and a single endpoint with a `kind`
     field is how they end up sharing a code path and then sharing a
     figure. See the head of obligations.ts. */
  app.post("/api/ledger/obligations/:obligationId/settlement", async (req, reply) => {
    const parsed = settlementBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      if (!actor) return undefined;
      const obligationId = (req.params as { obligationId: string }).obligationId;
      const found = await pool.query(
        `SELECT customer_id FROM ledger_obligations
          WHERE obligation_id = $1 AND tenant_id = $2 AND legal_entity_id = $3 AND branch_id = $4`,
        [obligationId, actor.tenantId, actor.legalEntityId, actor.branchId],
      );
      const customerId = found.rows[0] ? String(found.rows[0].customer_id ?? "") : null;
      const settle = () => obligations.settle(actor, obligationId, parsed.data);
      return customerId === null
        ? reply.code(201).send(await settle())
        : reply.code(201).send(await screenMoney(actor, customerId, settle));
    } catch (error) {
      return failure(reply, error);
    }
  });

  app.post("/api/ledger/obligations/:obligationId/write-off", async (req, reply) => {
    const parsed = writeOffBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(
            await obligations.writeOff(
              actor,
              (req.params as { obligationId: string }).obligationId,
              parsed.data,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });

  /* Undoing a mis-keyed one. Its own route rather than the exchange
     reversal above, because that one mirrors cost events and knows
     nothing about an obligation — a remittance reversed through it would
     leave the payout still owed on a deal whose cash had gone back over
     the counter. */
  app.post("/api/ledger/obligation-deals/:transactionId/reversal", async (req, reply) => {
    const parsed = reverseBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    try {
      const actor = await actorOrReply(req, reply);
      return actor
        ? reply.code(201).send(
            await obligations.reverse(
              actor,
              (req.params as { transactionId: string }).transactionId,
              parsed.data.idempotencyKey,
              parsed.data.reason,
            ),
          )
        : undefined;
    } catch (error) {
      return failure(reply, error);
    }
  });
}
