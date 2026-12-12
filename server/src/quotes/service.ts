import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import pg from "pg";
import {
  hasBackendPermission,
  type BackendPermission,
} from "../auth/permissions.js";
import { pairAllowed, resolvePack } from "../ledger/jurisdiction.js";
import { assertTradeable, fixedIn, roundTo } from "../ledger/currencies.js";
import { canadaExchangeLines } from "../ledger/canada-threshold.js";
import { withSerializationRetry } from "../ledger/retry.js";
import {
  cashWithFee,
  FeeBelowLineError,
  LedgerError,
  LedgerService,
  requireInstalledPack,
  type FrozenQuote,
  type LedgerActor,
} from "../ledger/service.js";
import { redactDeskEarnings } from "../ledger/earnings-redaction.js";
import { calculateQuoteTerms, cashierQuoteMessage, type QuoteDirection } from "./terms.js";
import { RATES_SYNC_HEADROOM_SECONDS, ratesSyncIntervalMs } from "../rates/sync-interval.js";
import { dealMarginPct, enforceOf, floorFor, readDeskSettings } from "../rates/guardrails.js";
import { FEE_APPROVE_ACTION, FEE_APPROVER_ROLES, feeCheck, pricingFeeOf, type FeeCheck } from "../rates/deal-fee.js";
import { holdForCustomer, TELLER_HOLD_MESSAGE } from "../screening/gate.js";
import { quoteTtlSeconds } from "./ttl.js";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });
/* A currency, as a code. This was a four-way union — CAD, USD, EUR, GBP
   — which is what a `char(3)` column had been narrowed to by hand. It
   was the type-level half of the ceiling described in migration 020: a
   desk trading pesos could not be represented, never mind stored. What
   a given desk may hold is data, and it is resolved per desk in
   ../ledger/currencies.ts. */
type Currency = string;
export type QuoteRequest = {
  customerId: string;
  from: Currency;
  to: Currency;
  inputAmount: string;
  /* CD-14: the fee the teller charges. Left out, it is the shop's pricing
     fee, which the server works out from the owner's settings. */
  feeCad?: string;
  /* Why the fee differs from the pricing fee, if the teller said. */
  feeReason?: string;
  direction: QuoteDirection;
  supersedesQuoteId?: string;
};

/* CD-14: what the quote service needs from the staff side (the app
   database) to judge a supervisor's approval of a fee cut. The route
   wires these to staff_users and the CD-140 step-up tokens; the ledger
   pool may be another database. */
export type FeeStaff = {
  /* Spends a step-up token for one action on one target (consumeStepUp).
     staffId is the token owner's internal staff id. */
  spendStepUp: (args: { token: string; action: string; target: string; tenantId: string; byStaffId: string }) =>
    Promise<{ ok: true; staffId: string } | { ok: false; reason: string }>;
  /* A staff member's code and role, by internal id, on this tenant. */
  lookup: (tenantId: string, id: string) => Promise<{ staffCode: string; role: string } | null>;
};
const NO_FEE_STAFF: FeeStaff = {
  spendStepUp: async () => ({ ok: false, reason: "unknown" }),
  lookup: async () => null,
};
const scope = (a: LedgerActor) => [
  a.tenantId,
  a.legalEntityId,
  a.branchId,
  a.workspaceId,
  a.tillId,
];
const fixed = (v: Decimal, p = 2) => v.toDecimalPlaces(p).toFixed(p);

/** A market-sync board may be quoted at most this old. The sync gap cannot raise it. */
export const QUOTE_MAX_AGE_SECONDS = 70 * 60;

/** A hand-published board, while the sync is off. Env cannot raise it. */
export const MANUAL_BOARD_MAX_AGE_SECONDS = 12 * 60 * 60;

/** The columns already on `rate_boards`. No new column.
    `staffPublish` is set only after `staff_users` has that id on this tenant. */
export type RateBoardSource = {
  marketSnapshotId?: string | null;
  publishedBy?: string | null;
  market_snapshot_id?: string | null;
  published_by?: string | null;
  staffPublish?: boolean;
};

function positiveFinite(raw: string | undefined): number | null {
  if (raw == null || raw === "") return null;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return null;
  return value;
}

/**
 * How old a published board may be and still be quotable.
 *
 * A synced board is capped at 70 minutes. `RATES_SYNC_MINUTES` is read
 * through the same clamp as the timer, so every setting stays on the
 * 60 minute gap and the window stays 70 minutes unless a shorter age
 * is set. The 12 hour window is only for a board whose `published_by`
 * is a staff id on that same tenant, and only while `RATES_SYNC` is
 * off. That window is `min(12 hours, a positive finite
 * RATE_BOARD_MAX_AGE_SECONDS, or 12 hours when that value is missing)`.
 * Provisioning, seed, market sync, an unknown publisher, and a lookup
 * that fails stay at 70 minutes. Neither cap can be raised.
 */
export function boardMaxAgeSeconds(board?: RateBoardSource | null): number {
  const manualHold = process.env.RATES_SYNC === "off" && board?.staffPublish === true;
  if (manualHold) {
    const stated = positiveFinite(process.env.RATE_BOARD_MAX_AGE_SECONDS);
    return Math.min(MANUAL_BOARD_MAX_AGE_SECONDS, stated ?? MANUAL_BOARD_MAX_AGE_SECONDS);
  }
  let maxAge = QUOTE_MAX_AGE_SECONDS;
  const stated = positiveFinite(process.env.RATE_BOARD_MAX_AGE_SECONDS);
  if (stated != null) maxAge = Math.min(maxAge, stated);
  const raw = process.env.RATES_SYNC_MINUTES;
  if (raw != null && raw !== "") {
    const gapSeconds = ratesSyncIntervalMs(raw) / 1000;
    maxAge = Math.min(maxAge, gapSeconds + RATES_SYNC_HEADROOM_SECONDS);
  }
  return maxAge;
}

/** The check preview and create share. Older than the window is stale. */
export function ratePublicationIsStale(
  publishedAtMs: number,
  nowMs = Date.now(),
  board?: RateBoardSource | null,
): boolean {
  const maxAge = boardMaxAgeSeconds(board);
  return !Number.isFinite(maxAge) || maxAge < 1 || nowMs - publishedAtMs > maxAge * 1000;
}
const complianceFact = (value: string, label: string) => {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 500)
    throw new LedgerError("INVALID_REQUEST", `${label} is required and must be at most 500 characters.`);
  return value.trim();
};

export class QuoteService {
  constructor(
    private readonly pool: pg.Pool,
    private readonly ledger = new LedgerService(pool),
    private readonly staffPublished: (tenantId: string, staffId: string) => Promise<boolean> = async () => false,
    private readonly feeStaff: FeeStaff = NO_FEE_STAFF,
  ) {}
  /* The owner's settings, from the desk document. */
  private async deskSettings(client: pg.PoolClient, tenantId: string) {
    const stored = await client.query("SELECT state->'cdos_settings' AS settings FROM tenant_state WHERE tenant_id=$1", [tenantId]);
    return readDeskSettings(stored.rows[0]?.settings ?? null);
  }
  /* CD-14. The shop's pricing fee for a deal of this size (the home value
     of what the customer hands over, at the board, as the browser sized
     it), and the fee charged: the teller's when they sent one, else the
     pricing fee. */
  private feeTerms(settings: Record<string, unknown>, inputHome: Decimal, sent: string | undefined, typed: Decimal) {
    const pricing = pricingFeeOf(settings, inputHome);
    const charged = sent === undefined ? pricing : typed.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return { pricing, charged, check: feeCheck(settings, pricing, charged) };
  }
  /* A staff member's code, for the audit line; the internal id when the
     lookup has nothing. */
  private async staffCode(tenantId: string, id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    try {
      return (await this.feeStaff.lookup(tenantId, id))?.staffCode ?? id;
    } catch {
      return id;
    }
  }
  /** True only when the lookup says this publisher is staff on this tenant. */
  private async staffPublish(board: { tenant_id?: string | null; published_by?: string | null }): Promise<boolean> {
    const tenantId = typeof board.tenant_id === "string" ? board.tenant_id : "";
    const staffId = typeof board.published_by === "string" ? board.published_by : "";
    if (!tenantId || !staffId) return false;
    try {
      return (await this.staffPublished(tenantId, staffId)) === true;
    } catch {
      return false;
    }
  }
  private async principal(
    client: pg.PoolClient,
    actor: LedgerActor,
    permission: BackendPermission,
  ) {
    const found = await client.query(
      "SELECT role,authorized_branch_ids FROM ledger_principals WHERE user_id=$1 AND tenant_id=$2 AND legal_entity_id=$3 AND branch_id=$4 AND workspace_id=$5 AND till_id=$6 FOR UPDATE",
      [actor.userId, ...scope(actor)],
    );
    if (!found.rowCount)
      throw new LedgerError(
        "SCOPE_DENIED",
        "Authenticated principal is outside this workspace.",
      );
    if (
      !hasBackendPermission(found.rows[0].role, permission) ||
      !found.rows[0].authorized_branch_ids.includes(actor.branchId)
    )
      throw new LedgerError("AUTHORIZATION_DENIED", `Missing ${permission}.`);
    return found.rows[0].role as string;
  }
  /* The ticket being priced still carries its spread and its mid.
     A posted, cancelled, or expired quote is a deal that already
     happened, and that read is the book's take. */
  private forReader<T>(role: string, body: T, priced: boolean): T {
    return priced ? body : redactDeskEarnings(role, body);
  }
  private async event(
    client: pg.PoolClient,
    quoteId: string,
    actorId: string,
    eventType: string,
    detail: unknown,
  ) {
    await client.query(
      "INSERT INTO quote_events (event_id,quote_id,actor_id,event_type,detail,created_at) VALUES ($1,$2,$3,$4,$5,$6)",
      [
        randomUUID(),
        quoteId,
        actorId,
        eventType,
        JSON.stringify(detail),
        new Date(),
      ],
    );
  }
  private async effective(client: pg.PoolClient, quoteId: string) {
    const quote = await client.query("SELECT * FROM quotes WHERE quote_id=$1", [
      quoteId,
    ]);
    if (!quote.rowCount)
      throw new LedgerError("QUOTE_NOT_FOUND", "Quote not found.");
    const override = await client.query(
      "SELECT * FROM quote_overrides WHERE quote_id=$1 ORDER BY created_at DESC LIMIT 1",
      [quoteId],
    );
    const q = quote.rows[0],
      o = override.rows[0];
    return {
      q,
      o,
      customerRate: o?.overridden_customer_rate ?? q.customer_rate,
      outputAmount: o?.overridden_output_amount ?? q.output_amount,
      spreadCad: o?.overridden_spread_cad ?? q.spread_cad,
    };
  }
  private response(value: Awaited<ReturnType<QuoteService["effective"]>>) {
    const { q, o, customerRate, outputAmount, spreadCad } = value;
    return {
      quoteId: q.quote_id,
      status: q.status,
      expiresAt: new Date(q.expires_at).toISOString(),
      from: q.from_currency,
      to: q.to_currency,
      inputAmount: q.input_amount,
      outputAmount,
      marketMid: q.market_mid,
      /* Null on an ordinary deal, where one side IS the home currency and
         its rate is 1 by definition. A cross carries both, because the
         pair is priced off two board rows and neither one describes it. */
      fromMid: q.from_mid ?? null,
      toMid: q.to_mid ?? null,
      customerRate,
      buyOrSellSide: q.buy_or_sell_side,
      feeCad: q.fee_cad,
      /* CD-14: the shop's pricing fee beside the fee charged. Null on a
         quote saved before the server kept it. */
      pricingFeeCad: q.pricing_fee_cad ?? null,
      feeChangeReason: q.fee_change_reason ?? null,
      /* The amount and the fee together, for a customer paying in the home
         currency ("Customer gives CAD 203.00 (incl. fee 3.00)"). The
         browser shows it; it does not add money up itself. */
      inputWithFee: fixed(new Decimal(q.input_amount).add(q.fee_cad)),
      spreadCad,
      rateBoardPublicationId: q.rate_board_publication_id,
      marketSnapshotId: q.market_snapshot_id,
      rateSourceType: q.rate_source_type,
      override: o
        ? {
            overrideId: o.override_id,
            actorId: o.actor_id,
            reason: o.reason,
            createdAt: new Date(o.created_at).toISOString(),
            customerRate: o.overridden_customer_rate,
          }
        : null,
    };
  }
  /* Retried on a serialization failure, like every write on the ledger
     side. Quoting is not a write in the teller's mind, but it takes the
     principal row and the quote table at SERIALIZABLE and it is the single
     most-hit path at a counter — so it aborts against anything else the
     desk is doing, and an abort here reached the teller as an unexplained
     failure on the one action they take before every deal. See
     ../ledger/retry.ts. */
  /* Same terms as a frozen quote. Nothing is written. */
  async preview(actor: LedgerActor, request: Omit<QuoteRequest, "customerId" | "supersedesQuoteId">) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const role = await this.principal(client, actor, "quote:view");
      const pack = await resolvePack(client, actor.legalEntityId);
      requireInstalledPack(pack);
      const home = pack.homeCurrency;
      const permitted = pairAllowed(pack, request.from, request.to);
      if (!permitted.ok) throw new LedgerError("UNSUPPORTED_CURRENCY_PAIR", permitted.reason);
      await assertTradeable(client, { legalEntityId: actor.legalEntityId, branchId: actor.branchId, homeCurrency: home }, request.from, request.to);
      const shape: QuoteDirection = request.from === home ? "customer_buy_foreign" : request.to === home ? "customer_sell_foreign" : "customer_cross";
      if (shape !== request.direction) throw new LedgerError("INVALID_REQUEST", "Transaction direction does not match the currency pair.");
      const boards = await client.query("SELECT * FROM rate_boards WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3 ORDER BY published_at DESC LIMIT 1", scope(actor).slice(0, 3));
      if (!boards.rowCount) throw new LedgerError("RATE_NOT_AVAILABLE", "No published branch board.");
      const board = boards.rows[0];
      if (ratePublicationIsStale(new Date(board.published_at).getTime(), Date.now(), { staffPublish: await this.staffPublish(board) })) throw new LedgerError("RATE_PUBLICATION_STALE", "Rate publication is stale.");
      const leg = (currency: string, sell: boolean) => {
        const row = board.board_rows[currency];
        if (!row || row.show === false) throw new LedgerError("RATE_NOT_AVAILABLE", "Currency is not published.");
        return { mid: String(row.mid), margin: String(row.spread ?? (sell ? board.sell_margin : board.buy_margin)) };
      };
      let terms;
      try {
        const cross = shape === "customer_cross";
        const paid = leg(cross || shape === "customer_sell_foreign" ? request.from : request.to, shape === "customer_buy_foreign");
        const bought = cross ? leg(request.to, true) : paid;
        terms = calculateQuoteTerms({ direction: shape, from: request.from, to: request.to, inputAmount: request.inputAmount, feeCad: request.feeCad ?? "0", homeCurrency: home, marketMid: paid.mid, margin: paid.margin, ...(cross ? { fromMid: paid.mid, toMid: bought.mid, outMargin: bought.margin } : {}) });
      } catch (error) {
        if (error instanceof LedgerError) throw error;
        throw new LedgerError("INVALID_REQUEST", cashierQuoteMessage(error));
      }
      /* What the cash is worth for the dollar lines, so the screen shows
         the tier the post will apply (#631). Both legs: the tier uses
         the higher one. Null on a desk that is not Canadian. The same
         call the post makes, with the same board mids. The time is now,
         which is this quote's deal time. */
      const foreignMid = (currency: string) => currency === home ? null : new Decimal(leg(currency, false).mid);
      const line = await canadaExchangeLines(client, pack, {
        at: new Date(),
        from: { currency: request.from, amount: terms.input, boardMid: foreignMid(request.from) },
        to: { currency: request.to, amount: terms.outputAmount, boardMid: foreignMid(request.to) },
        reportLine: null,
      });
      /* CD-14: the server's pricing fee, and the fee charged. */
      const fees = this.feeTerms(await this.deskSettings(client, actor.tenantId), terms.inputCad, request.feeCad, terms.fee);
      /* The dollar lines count the cash handed over, fee included (see
         cashWithFee in the ledger). */
      const withFee = line ? cashWithFee(line, line.cashInHome ?? terms.inputCad, fees.charged) : null;
      await client.query("COMMIT");
      return {
        ...this.forReader(role, { from: request.from, to: request.to, inputAmount: fixedIn(terms.input, request.from), outputAmount: fixedIn(terms.outputAmount, request.to), customerRate: fixed(terms.customerRate, 12), feeCad: fixed(fees.charged), spreadCad: fixed(terms.spreadCad), marketMid: fixed(terms.mid, 12), buyOrSellSide: terms.buyOrSellSide }, true),
        pricingFeeCad: fixed(fees.pricing),
        inputWithFee: fixed(terms.input.add(fees.charged)),
        fee: fees.check,
        threshold: line && withFee
          ? {
              home: withFee.idHome.gte("1e15") ? null : fixed(withFee.idHome),
              cashHome: fixed(withFee.cashHome),
              overEveryLine: line.incoming.overEveryLine || line.outgoing.overEveryLine,
              source: line.recorded.source,
              stale: line.recorded.stale,
              rateDate: line.recorded.rateDate,
              reason: line.recorded.reason,
            }
          : null,
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }

  create(actor: LedgerActor, request: QuoteRequest) {
    return withSerializationRetry(() => this.createOnce(actor, request));
  }

  private async createOnce(actor: LedgerActor, request: QuoteRequest) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await this.principal(client, actor, "quote:create");
      /* Which country's rules is this desk under, and what does it book in?
         Asked, not assumed — this used to test against the literal "CAD",
         which quoted a London desk in the wrong currency and refused a
         cross-currency deal that its jurisdiction actually permits. */
      const pack = await resolvePack(client, actor.legalEntityId);
      requireInstalledPack(pack);
      const home = pack.homeCurrency;
      const permitted = pairAllowed(pack, request.from, request.to);
      if (!permitted.ok)
        throw new LedgerError("UNSUPPORTED_CURRENCY_PAIR", permitted.reason);
      /* And whether THIS desk trades them, which is a different question
         from whether the jurisdiction permits the pair. The pack says what
         is legal here; the desk says what is in its drawers. Both have to
         agree, and until migration 020 the second was a four-way enum in
         the route rather than anything the desk had said. */
      await assertTradeable(
        client,
        {
          legalEntityId: actor.legalEntityId,
          branchId: actor.branchId,
          homeCurrency: pack.homeCurrency,
        },
        request.from,
        request.to,
      );
      /* The currencies and the home currency between them already say what
         shape this deal is. A caller who states a different one has built
         the wrong request, and there is no safe way to pick which half of
         the disagreement was right. */
      const shape: QuoteDirection =
        request.from === home
          ? "customer_buy_foreign"
          : request.to === home
            ? "customer_sell_foreign"
            : "customer_cross";
      if (shape !== request.direction)
        throw new LedgerError(
          "INVALID_REQUEST",
          "Transaction direction does not match the currency pair.",
        );
      const customer = await client.query(
        "SELECT 1 FROM ledger_customers WHERE customer_id=$1 AND tenant_id=$2 AND legal_entity_id=$3 AND branch_id=$4 AND workspace_id=$5",
        [request.customerId, ...scope(actor).slice(0, 4)],
      );
      if (!customer.rowCount)
        throw new LedgerError(
          "CUSTOMER_NOT_FOUND",
          "Customer is not in active workspace.",
        );
      const boards = await client.query(
        "SELECT * FROM rate_boards WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3 ORDER BY published_at DESC LIMIT 1",
        scope(actor).slice(0, 3),
      );
      if (!boards.rowCount)
        throw new LedgerError(
          "RATE_NOT_AVAILABLE",
          "No published branch board.",
        );
      const board = boards.rows[0];
      if (ratePublicationIsStale(new Date(board.published_at).getTime(), Date.now(), { staffPublish: await this.staffPublish(board) }))
        throw new LedgerError(
          "RATE_PUBLICATION_STALE",
          "Rate publication is stale.",
        );
      /* Both sides of a cross come off the SAME publication. Reading one
         mid from this board and the other from whatever is current would
         price the pair off two moments in the market, and the difference
         between those moments is a number nobody quoted. */
      const publishedMid = (currency: string) => {
        const row = board.board_rows[currency];
        if (!row || row.show === false)
          throw new LedgerError(
            "RATE_NOT_AVAILABLE",
            "Currency is not published.",
          );
        return row;
      };
      let terms;
      try {
        if (shape === "customer_cross") {
          const fromRow = publishedMid(request.from);
          const toRow = publishedMid(request.to);
          terms = calculateQuoteTerms({
            direction: shape,
            from: request.from,
            to: request.to,
            inputAmount: request.inputAmount,
            feeCad: request.feeCad ?? "0",
            /* Unused by a cross, but the shape of the input demands a rate.
               The incoming side is the one the deal is valued on. */
            marketMid: String(fromRow.mid),
            fromMid: String(fromRow.mid),
            toMid: String(toRow.mid),
            /* The desk buys the currency arriving and sells the one leaving,
               so each side takes the margin it would have taken had the
               customer done this as two deals through the home currency. */
            margin: String(fromRow.spread ?? board.buy_margin),
            outMargin: String(toRow.spread ?? board.sell_margin),
            homeCurrency: home,
          });
        } else {
          const row = publishedMid(
            shape === "customer_buy_foreign" ? request.to : request.from,
          );
          terms = calculateQuoteTerms({
            direction: shape,
            from: request.from,
            to: request.to,
            inputAmount: request.inputAmount,
            feeCad: request.feeCad ?? "0",
            marketMid: String(row.mid),
            margin: String(
              row.spread ??
                (shape === "customer_buy_foreign"
                  ? board.sell_margin
                  : board.buy_margin),
            ),
            homeCurrency: home,
          });
        }
      } catch (error) {
        if (error instanceof LedgerError) throw error;
        throw new LedgerError("INVALID_REQUEST", cashierQuoteMessage(error));
      }
      const {
        input,
        mid,
        customerRate: rate,
        outputAmount: output,
        spreadCad: spread,
      } = terms;
      /* CD-14: the server prices the fee. A fee the teller typed is the
         fee charged; the pricing fee is kept beside it, with who changed
         it, when (the database's clock) and why, if they said. */
      const fees = this.feeTerms(await this.deskSettings(client, actor.tenantId), terms.inputCad, request.feeCad, terms.fee);
      const fee = fees.charged;
      const feeReason = fees.check.changed ? request.feeReason?.trim().slice(0, 500) || null : null;
      if (request.supersedesQuoteId) {
        const previous = await client.query(
          "SELECT 1 FROM quotes WHERE quote_id=$1 AND tenant_id=$2 AND legal_entity_id=$3 AND branch_id=$4 AND workspace_id=$5",
          [request.supersedesQuoteId, ...scope(actor).slice(0, 4)],
        );
        if (!previous.rowCount)
          throw new LedgerError(
            "SCOPE_DENIED",
            "Superseded quote is outside active scope.",
          );
      }
      const rateSourceType = board.market_snapshot_id
        ? "market_sync"
        : board.published_by === "seed"
          ? "seed"
          : "manual";
      const quoteId = `qt_${randomUUID()}`,
        now = new Date(),
        expiresAt = new Date(
          now.getTime() + quoteTtlSeconds() * 1000,
        );
      await client.query(
        "INSERT INTO quotes (quote_id,tenant_id,legal_entity_id,branch_id,workspace_id,till_id,customer_id,created_by,direction,from_currency,to_currency,input_amount,output_amount,market_mid,from_mid,to_mid,customer_rate,buy_or_sell_side,fee_cad,spread_cad,rate_board_publication_id,market_snapshot_id,rate_source_type,status,expires_at,created_at,supersedes_quote_id,pricing_fee_cad,fee_changed_by,fee_changed_at,fee_change_reason) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,'active',$24,$25,$26,$27,$28,CASE WHEN $28::text IS NULL THEN NULL ELSE now() END,$29)",
        [
          quoteId,
          ...scope(actor),
          request.customerId,
          actor.userId,
          shape,
          request.from,
          request.to,
          fixed(input),
          fixedIn(output, request.to),
          /* `market_mid` stays what it always was — the single rate this
             deal is valued at — so every reader downstream keeps working.
             On a cross that is the incoming side's mid. */
          fixed(mid, 12),
          /* Both mids are frozen only where both are real. On an ordinary
             deal the home side's rate is 1 by definition and storing it
             would invite somebody to tamper-check against a constant. */
          shape === "customer_cross" ? fixed(terms.fromMid, 12) : null,
          shape === "customer_cross" ? fixed(terms.toMid, 12) : null,
          fixed(rate, 12),
          terms.buyOrSellSide,
          fixed(fee),
          fixed(spread),
          board.id,
          board.market_snapshot_id ?? null,
          rateSourceType,
          expiresAt,
          now,
          request.supersedesQuoteId ?? null,
          fixed(fees.pricing),
          fees.check.changed ? actor.userId : null,
          feeReason,
        ],
      );
      await this.event(client, quoteId, actor.userId, "created", {
        publicationId: board.id,
        ...(fees.check.changed ? { pricingFee: fees.check.pricingFee, chargedFee: fees.check.chargedFee } : {}),
      });
      const result = this.response(await this.effective(client, quoteId));
      await client.query("COMMIT");
      /* What a post of this quote will ask for the fee, under the owner's
         settings now: nothing, the discount warning, or a supervisor. */
      return { ...result, fee: fees.check };
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  async get(actor: LedgerActor, quoteId: string) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const role = await this.principal(client, actor, "quote:view");
      const value = await this.effective(client, quoteId);
      const q = value.q;
      if (
        q.tenant_id !== actor.tenantId ||
        q.legal_entity_id !== actor.legalEntityId ||
        q.branch_id !== actor.branchId ||
        q.workspace_id !== actor.workspaceId ||
        q.till_id !== actor.tillId
      )
        throw new LedgerError("SCOPE_DENIED", "Quote outside active scope.");
      if (
        q.status === "active" &&
        new Date(q.expires_at).getTime() <= Date.now()
      ) {
        await client.query(
          "UPDATE quotes SET status='expired' WHERE quote_id=$1",
          [quoteId],
        );
        q.status = "expired";
      }
      const result = this.response(value);
      await client.query("COMMIT");
      return this.forReader(role, result, q.status === "active");
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  async cancel(actor: LedgerActor, quoteId: string) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const role = await this.principal(client, actor, "quote:cancel");
      const value = await this.effective(client, quoteId),
        q = value.q;
      if (
        q.tenant_id !== actor.tenantId ||
        q.legal_entity_id !== actor.legalEntityId ||
        q.branch_id !== actor.branchId ||
        q.workspace_id !== actor.workspaceId ||
        q.till_id !== actor.tillId
      )
        throw new LedgerError("SCOPE_DENIED", "Quote outside active scope.");
      if (q.status !== "active")
        throw new LedgerError(
          "QUOTE_NOT_ACTIVE",
          "Only active quotes can be cancelled.",
        );
      await client.query(
        "UPDATE quotes SET status='cancelled' WHERE quote_id=$1",
        [quoteId],
      );
      await this.event(client, quoteId, actor.userId, "cancelled", {});
      q.status = "cancelled";
      const result = this.response(value);
      await client.query("COMMIT");
      return this.forReader(role, result, false);
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  override(
    actor: LedgerActor,
    quoteId: string,
    customerRate: string,
    reason: string,
  ) {
    return withSerializationRetry(() =>
      this.overrideOnce(actor, quoteId, customerRate, reason));
  }

  private async overrideOnce(
    actor: LedgerActor,
    quoteId: string,
    customerRate: string,
    reason: string,
  ) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL SERIALIZABLE");
      await this.principal(client, actor, "rates:override");
      if (!reason.trim())
        throw new LedgerError("INVALID_REQUEST", "Override reason required.");
      const value = await this.effective(client, quoteId),
        q = value.q;
      if (
        q.branch_id !== actor.branchId ||
        q.workspace_id !== actor.workspaceId ||
        q.tenant_id !== actor.tenantId ||
        q.legal_entity_id !== actor.legalEntityId
      )
        throw new LedgerError("SCOPE_DENIED", "Quote outside active scope.");
      if (
        q.status !== "active" ||
        new Date(q.expires_at).getTime() <= Date.now()
      )
        throw new LedgerError(
          "QUOTE_NOT_ACTIVE",
          "Only unexpired active quotes may be overridden.",
        );
      const rate = new Decimal(customerRate),
        original = new Decimal(q.customer_rate),
        limit = new Decimal(process.env.QUOTE_OVERRIDE_MAX_DEVIATION ?? "0.05");
      if (
        !rate.isFinite() ||
        rate.lte(0) ||
        rate.sub(original).abs().div(original).gt(limit)
      )
        throw new LedgerError(
          "OVERRIDE_LIMIT_EXCEEDED",
          "Override exceeds policy limit.",
        );
      /* What the overridden deal is worth to the desk, on both sides, in
         its own home currency. A cross has a real rate on each side and
         they are frozen on the quote; an ordinary deal has the home side
         at 1 by definition. Reading one mid for both — which is what
         testing against the literal "CAD" amounted to — values a
         foreign-to-foreign deal one-for-one. */
      const home = (await resolvePack(client, actor.legalEntityId))
        .homeCurrency;
      const mid = new Decimal(q.market_mid);
      const sideMid = (currency: string, frozen: string | null) =>
        frozen != null
          ? new Decimal(frozen)
          : currency === home
            ? new Decimal(1)
            : mid;
      const input = new Decimal(q.input_amount),
        output = roundTo(input.mul(rate), q.to_currency),
        inputCad = roundTo(
          input.mul(sideMid(q.from_currency, q.from_mid)),
          home,
        ),
        outputCad = roundTo(
          output.mul(sideMid(q.to_currency, q.to_mid)),
          home,
        ),
        spread = inputCad.sub(outputCad);
      if (spread.lt(0))
        throw new LedgerError(
          "OVERRIDE_LIMIT_EXCEEDED",
          "Override produces a negative spread.",
        );
      const id = `qov_${randomUUID()}`,
        now = new Date();
      await client.query(
        "INSERT INTO quote_overrides (override_id,quote_id,actor_id,original_market_mid,original_customer_rate,overridden_customer_rate,overridden_output_amount,overridden_spread_cad,reason,created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
        [
          id,
          quoteId,
          actor.userId,
          q.market_mid,
          q.customer_rate,
          fixed(rate, 12),
          fixedIn(output, q.to_currency),
          fixed(spread),
          reason,
          now,
        ],
      );
      await this.event(client, quoteId, actor.userId, "overridden", {
        overrideId: id,
        reason,
      });
      const result = this.response(await this.effective(client, quoteId));
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    } finally {
      client.release();
    }
  }
  /* The margin floor check (Rates v2.5 guardrails, rates/guardrails.ts):
     the deal's margin as the new-deal screen meters it, against the floor
     for its foreign currency, from the shop's settings. Null when the deal
     is at or over its floor; refused (MARGIN_BELOW_FLOOR) when under it,
     "block" is set, and no reason came with it; otherwise what to log. */
  private async belowFloor(
    client: pg.PoolClient,
    actor: LedgerActor,
    /* `q` and `o` are rows of quotes and quote_overrides as pg returns
       them (untyped, as everywhere in this service); only their columns
       named below are read, and each goes through Decimal or a string
       comparison before it is trusted. */
    value: { q: Record<string, any>; o?: Record<string, any>; outputAmount: string; spreadCad: string },
    reasonAtPost?: string,
  ) {
    const q = value.q;
    const home = (await resolvePack(client, actor.legalEntityId)).homeCurrency;
    const stored = await client.query("SELECT state->'cdos_settings' AS settings FROM tenant_state WHERE tenant_id=$1", [actor.tenantId]);
    const settings = readDeskSettings(stored.rows[0]?.settings ?? null);
    const marginPct = dealMarginPct({
      home, from: q.from_currency, to: q.to_currency,
      inputAmount: q.input_amount, outputAmount: value.outputAmount, marketMid: q.market_mid,
      spread: value.spreadCad, fee: q.fee_cad,
    });
    const currency = q.from_currency !== home ? q.from_currency : q.to_currency;
    const floor = floorFor(settings, currency);
    if (marginPct === null || marginPct.gte(floor)) return null;
    const enforce = enforceOf(settings);
    const atPost = reasonAtPost?.trim() || null;
    const overrideReason = value.o?.reason ? String(value.o.reason) : null;
    const reason = atPost ?? overrideReason;
    if (enforce === "block" && !reason) {
      throw new LedgerError("MARGIN_BELOW_FLOOR", `This deal keeps ${marginPct.toFixed(2)}%, under the ${floor.toFixed(1)}% floor for ${currency}. Give a reason to post it.`);
    }
    /* marginPct is logged as a decimal string, as it was measured. */
    return { currency, marginPct: marginPct.toDecimalPlaces(4).toString(), floor, enforce, reason, given: atPost ? "at_post" : overrideReason ? "rate_override" : null };
  }

  async post(
    actor: LedgerActor,
    quoteId: string,
    idempotencyKey: string,
    purpose: string,
    sourceOfFunds: string,
    thirdParty = false,
    thirdPartyName?: string,
    capture?: {
      identityNumber?: string;
      usdLargeNotes?: boolean;
      usdNoteSerials?: string[];
      reportSuspicion?: boolean;
      marginOverrideReason?: string;
      /* CD-14: the teller saw the fee discount warning and went on. */
      feeWarningAccepted?: boolean;
      /* CD-14: a supervisor's step-up token for a fee cut over the line. */
      feeApprovalToken?: string;
    },
  ) {
    const validatedPurpose = complianceFact(purpose, "Purpose");
    const validatedSourceOfFunds = complianceFact(sourceOfFunds, "Source of funds");
    const validatedThirdPartyName = thirdParty
      ? complianceFact(thirdPartyName || "", "Third-party name")
      : null;
    if (!thirdParty && thirdPartyName?.trim())
      throw new LedgerError("INVALID_REQUEST", "Third-party name requires third-party status.");
    const client = await this.pool.connect();
    let released = false;
    try {
      await client.query("BEGIN");
      const role = await this.principal(client, actor, "quote:post");
      const value = await this.effective(client, quoteId),
        q = value.q;
      if (
        q.tenant_id !== actor.tenantId ||
        q.legal_entity_id !== actor.legalEntityId ||
        q.branch_id !== actor.branchId ||
        q.workspace_id !== actor.workspaceId ||
        q.till_id !== actor.tillId
      )
        throw new LedgerError("SCOPE_DENIED", "Quote outside active scope.");
      if (q.status === "posted") {
        const replay = await client.query(
          "SELECT response FROM ledger_idempotency WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3 AND workspace_id=$4 AND till_id=$5 AND operation='quote-post' AND idempotency_key=$6",
          [...scope(actor), idempotencyKey],
        );
        if (replay.rowCount && replay.rows[0].response) {
          await client.query("COMMIT");
          return this.forReader(role, replay.rows[0].response, false);
        }
        throw new LedgerError("QUOTE_NOT_ACTIVE", "Quote already posted.");
      }
      if (q.status !== "active")
        throw new LedgerError("QUOTE_NOT_ACTIVE", "Quote cannot be posted.");
      if (new Date(q.expires_at).getTime() <= Date.now())
        throw new LedgerError("QUOTE_EXPIRED", "Quote has expired.");
      /* Guardrails (Rates v2.5): a deal under its margin floor does not
         post without a reason, or a manager's rate override and its reason.
         "warn" posts. Either way it is logged once the deal has posted. */
      const belowFloor = await this.belowFloor(client, actor, value, capture?.marginOverrideReason);
      /* CD-14: a fee cut over the owner's line. "warn" posts and records
         that the teller saw the warning; "approve" needs a supervisor's
         PIN at this till, spent below. A raise never asks. A quote saved
         before the pricing fee was kept is judged as charged. */
      const fee: FeeCheck | null = q.pricing_fee_cad == null
        ? null
        : feeCheck(await this.deskSettings(client, actor.tenantId), String(q.pricing_fee_cad), String(q.fee_cad));
      if (fee?.needs === "approve" && !capture?.feeApprovalToken)
        throw new LedgerError("FEE_APPROVAL_REQUIRED", `This fee is ${fee.discountPct}% under the shop fee of ${fee.pricingFee}. A supervisor must approve it with their PIN.`);
      const screen = await holdForCustomer(client, actor, String(q.customer_id), quoteId);
      await client.query("COMMIT");
      client.release();
      released = true;
      if (screen.hold) throw new LedgerError("NEEDS_REVIEW", TELLER_HOLD_MESSAGE);
      /* The approval is spent once, for this quote, by someone other than
         the teller posting it (the step-up's maker-checker rule), and only
         a supervisor, a branch manager or an administrator may give it. */
      let feeApprovedBy: string | null = null;
      if (fee?.needs === "approve") {
        const spent = await this.feeStaff.spendStepUp({
          token: String(capture?.feeApprovalToken ?? ""),
          action: FEE_APPROVE_ACTION,
          target: quoteId,
          tenantId: actor.tenantId,
          byStaffId: actor.userId,
        });
        const approver = spent.ok ? await this.feeStaff.lookup(actor.tenantId, spent.staffId) : null;
        if (!spent.ok || !approver || !(FEE_APPROVER_ROLES as readonly string[]).includes(approver.role))
          throw new LedgerError("FEE_APPROVAL_REFUSED", "That approval cannot be used for this fee. A supervisor, a manager or the owner must approve it with their PIN.");
        feeApprovedBy = approver.staffCode;
      }
      const feeWarningAccepted = fee?.needs === "warn" && capture?.feeWarningAccepted === true;
      /* The quote check is its own transaction, and it has committed.
         The deal is the next transaction, on its own connection, inside
         postFrozenQuote: the frozen terms, the idempotency row, and the
         journal commit together there, and a serialization failure
         retries there. Holding this connection while that one is
         acquired waits forever once every connection is in the same
         wait. The pool has no acquire timeout. */
      const posted = await this.ledger.postFrozenQuote(
        actor,
        {
          quoteId,
          customerId: q.customer_id,
          from: q.from_currency,
          to: q.to_currency,
          inputAmount: q.input_amount,
          outputAmount: value.outputAmount,
          marketMid: q.market_mid,
          fromMid: q.from_mid ?? null,
          toMid: q.to_mid ?? null,
          customerRate: value.customerRate,
          feeCad: q.fee_cad,
          spreadCad: value.spreadCad,
          rateBoardPublicationId: q.rate_board_publication_id,
          marketSnapshotId: q.market_snapshot_id,
          rateSourceType: q.rate_source_type,
          quoteOverrideId: value.o?.override_id ?? null,
          purpose: validatedPurpose,
          sourceOfFunds: validatedSourceOfFunds,
          thirdParty,
          thirdPartyName: validatedThirdPartyName,
          identityNumber: capture?.identityNumber,
          usdLargeNotes: capture?.usdLargeNotes,
          usdNoteSerials: capture?.usdNoteSerials,
          reportSuspicion: capture?.reportSuspicion,
          feeWarningAccepted,
          feeApprovedBy,
        } as FrozenQuote,
        idempotencyKey,
      ).catch(async (error: unknown) => {
        /* CD-14: a fee cut refused at a line goes to compliance review.
           Written on its own, so the post's rollback cannot take it. */
        if (error instanceof FeeBelowLineError && fee) {
          await this.pool.query(
            "INSERT INTO audit_events (id,tenant_id,legal_entity_id,branch_id,actor_id,action,detail) VALUES ($1,$2,$3,$4,$5,'deal.fee_change_refused',$6)",
            [randomUUID(), actor.tenantId, actor.legalEntityId, actor.branchId, actor.userId,
              JSON.stringify({
                quoteId,
                line: error.line,
                pricingFee: fee.pricingFee,
                chargedFee: fee.chargedFee,
                discountPct: fee.discountPct,
                dealBy: `Deal by ${await this.staffCode(actor.tenantId, actor.userId)}`,
                feeChangedBy: `Fee changed by ${await this.staffCode(actor.tenantId, q.fee_changed_by ?? q.created_by)}`,
                feeChange: `Fee ${fee.pricingFee} to ${fee.chargedFee}, ${fee.discountPct}% off`,
                reason: { id: "Under the identification line", report: "Under the large cash line", rolling: "Under the 24-hour cash total" }[error.line],
                review: "compliance",
              })],
          ).catch(() => undefined);
        }
        throw error;
      });
      /* Who posted under the floor, why, and how far under: the owner sees
         it on the Guardrails tab and in the audit trail. */
      if (belowFloor) {
        await this.pool.query(
          "INSERT INTO audit_events (id,tenant_id,legal_entity_id,branch_id,actor_id,action,detail) VALUES ($1,$2,$3,$4,$5,'deal.margin_below_floor',$6)",
          [randomUUID(), actor.tenantId, actor.legalEntityId, actor.branchId, actor.userId,
            /* The posted transaction's reference, when the ledger's answer
               carries one; the audit row is still written without it. */
            JSON.stringify({ quoteId, transactionRef: (posted as { transactionRef?: string }).transactionRef ?? null, ...belowFloor })],
        );
      }
      /* CD-14: every fee other than the pricing fee is on the audit trail,
         against this deal: who made the deal (the actor), who changed the
         fee, the pricing fee and the fee charged, the discount, and the
         time (the row's own, the database's clock). */
      if (fee?.changed) {
        await this.pool.query(
          "INSERT INTO audit_events (id,tenant_id,legal_entity_id,branch_id,actor_id,action,detail) VALUES ($1,$2,$3,$4,$5,'deal.fee_changed',$6)",
          [randomUUID(), actor.tenantId, actor.legalEntityId, actor.branchId, actor.userId,
            JSON.stringify({
              quoteId,
              transactionId: (posted as { transactionId?: string }).transactionId ?? null,
              transactionRef: (posted as { transactionRef?: string }).transactionRef ?? null,
              dealById: actor.userId,
              changedById: q.fee_changed_by ?? q.created_by,
              pricingFee: fee.pricingFee,
              chargedFee: fee.chargedFee,
              discountPct: fee.discountPct,
              warningAccepted: feeWarningAccepted,
              approvedById: feeApprovedBy,
              /* The line the Audit Trail shows (DETAIL_KEYS). */
              dealBy: `Deal by ${await this.staffCode(actor.tenantId, actor.userId)}`,
              feeChangedBy: `Fee changed by ${await this.staffCode(actor.tenantId, q.fee_changed_by ?? q.created_by)}`,
              feeChange: `Fee ${fee.pricingFee} to ${fee.chargedFee}` + (new Decimal(fee.discountPct).gt(0) ? `, ${fee.discountPct}% off` : ""),
              ...(feeWarningAccepted ? { feeWarning: "Discount warning accepted" } : {}),
              ...(feeApprovedBy ? { feeApprovedBy: `Approved by ${feeApprovedBy}` } : {}),
              ...(q.fee_change_reason ? { reason: String(q.fee_change_reason) } : {}),
            })],
        );
      }
      const body = this.forReader(role, posted, false);
      if (screen.outcome === "not_screened") return { ...body, screening: "Not screened" };
      return body;
    } catch (e) {
      if (!released) await client.query("ROLLBACK");
      throw e;
    } finally {
      if (!released) client.release();
    }
  }
}
