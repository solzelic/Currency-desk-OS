/* ============================================================
   Turning answers into a desk.

   Two doors lead here and they must not build different things:

     · /api/signup/verify        — somebody who signed up directly
     · /api/onboarding/:ref/launch — somebody finishing the designed flow

   Before this file existed only the first one could create anything, so
   the designed flow ended on a screen that said "You're live" over a
   database in which nothing had happened. The creation itself is now one
   function, and both doors call it.

   `specFromAnswers` is the other half: the design's field names on one
   side, the tenant/entity/branch/workspace hierarchy on the other. It is
   the only place that translation happens.
   ============================================================ */
import Decimal from "decimal.js";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { schema } from "../db/index.js";
import { publishStartingBoard, seedOpeningFloat } from "../rates/starting-board.js";
import { UK_PACK_V2 } from "../ledger/uk-mlr.js";
import { AE_FX_CID, AE_PACK_V2 } from "../ledger/uae-exchange.js";
import {
  packForCountry,
  packIdThreshold,
  REPORT_CURRENCY_FOR_PACK,
  SETUP_ID_DEAL,
} from "../ledger/jurisdiction.js";
import { isStagingRuntime } from "../auth/staging-runtime.js";
import type { Db } from "../db/index.js";
import { audit } from "../audit.js";
import { ensureDefaultChequeSchedule } from "../state/default-cheque-schedule.js";
import { landApplicantStatedPhone } from "./applicant-phone.js";
import { JURISDICTION, type Resolved } from "./flow.js";
import { ensureRatePage } from "../rates/rate-page.js";
/* One list of reserved words, shared with sign-up and the Early Access
   address check (reserved-slugs.ts). */
import { isReservedSlug } from "./reserved-slugs.js";

/* The design sells three plans; the server gates on three tiers. They are
   not the same axis — "AI Bundle" is Full System plus an assistant, not a
   fourth level of access — so the bundle is recorded as a flag and both
   full tiers entitle the whole desk. Under-entitling somebody who has just
   paid for "the complete exchange desk" is the worse way to be wrong. */
const PLAN_TIER: Record<string, "basic" | "pro" | "premium"> = {
  rates: "basic",
  full: "pro",
  ai: "premium",
};

/* The design's role names are the ones a shop owner uses. The system's are
   the ones authorization is written against. */
const ROLE_MAP: Record<string, typeof schema.staffRole.enumValues[number]> = {
  "Manager": "branch_manager",
  "Compliance officer": "compliance_officer",
  "Senior teller": "supervisor",
  "Cashier": "teller",
  "Bookkeeper": "auditor",
  "Trainee": "teller",
};


/* "York Currency Exchange" → "york-currency-exchange". The design never asks
   for a desk address — it shows one derived from the shop name — so this is
   where that promise is kept. */
export function slugFrom(name: string): string {
  const s = String(name || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return s.length >= 2 ? s : "";
}

/* The province the shop stated, when the setup actually has one.
   Anything else stays unset. A missing province is not guessed. */
export function branchProvince(setup: Record<string, unknown>): string | null {
  const address = setup.address;
  if (!address || typeof address !== "object") return null;
  const region = (address as { region?: unknown }).region;
  if (typeof region !== "string") return null;
  const value = region.trim();
  if (!value || value.length > 40) return null;
  if (!/^[\p{L}][\p{L} .'-]{0,39}$/u.test(value)) return null;
  return value;
}

/* Live provisioning does not copy the owner's free-text region.
   Staging does, so a Day 1 shop can leave the counter-only gate. */
export function provinceOnOpen(setup: Record<string, unknown>, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!isStagingRuntime(undefined, env)) return null;
  return branchProvince(setup);
}

export interface TeamMember { name: string; role: string; email: string }

export interface DeskSpec {
  businessName: string;
  legalName: string;
  ownerName: string;
  email: string;
  slug: string;
  plan: string;
  /* Everything the design collected, kept whole. This is what lands on
     tenants.setup, and it is deliberately the design's own field names —
     a desk should be able to say what it was set up as. */
  setup: Record<string, unknown>;
  msbNumber: string | null;
  regulator: string;
  team: TeamMember[];
  /* Staging fresh-shop verify only. Every other door leaves it false. */
  isTestShop?: boolean;
  /* The one-time password from POST /api/staging/fresh-shop.
     Onboarding sets the owner's own password, so it leaves this off. */
  mustChangePassword?: boolean;
}

const str = (r: Record<string, Resolved>, id: string): string =>
  typeof r[id]?.value === "string" ? (r[id]!.value as string).trim() : "";

/* A number the owner typed on the identification screen. Blank, zero,
   and anything that is not a number are not a choice. Zero on the pack's
   own table means "every deal"; zero in this field means the box was empty. */
export function typedIdentificationLine(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  return parsed;
}

/* Build the spec from resolved answers. Resolved, not raw, so that the
   regulator and home currency that follow from the country come along
   without anybody having typed them. */
export function specFromAnswers(
  resolved: Record<string, Resolved>,
  application?: { details?: Record<string, unknown> | null } | null,
): DeskSpec {
  /* A blank country, or one this list does not know ("KE", "Somewhere
     else"), is not Canada. It does not get FINTRAC, and it does not get
     CAD, unless the setup actually named a home currency. Serbia is on
     the list and opens on pack-rs-v1. */
  const country = str(resolved, "country");
  const j = country ? JURISDICTION[country] : undefined;
  const businessName = str(resolved, "operatingName");
  const legalName = str(resolved, "bizName") || businessName;

  /* The address they picked on the application is the one they have been
     told they are getting, so it wins over one derived from the shop name. */
  const applied = (application?.details ?? {}) as Record<string, unknown>;
  const fromApplication =
    typeof applied.workspace === "string" && applied.workspace
      ? slugFrom(applied.workspace.split(".")[0]!)
      : "";
  let slug = fromApplication || slugFrom(businessName);
  if (!slug || isReservedSlug(slug)) slug = slugFrom(businessName + "-fx") || "desk";

  const planId = str(resolved, "plan") || "full";
  const teamRaw = resolved.team?.value;
  const team: TeamMember[] = Array.isArray(teamRaw)
    ? (teamRaw as unknown[])
        .filter((m): m is Record<string, unknown> => !!m && typeof m === "object")
        .map((m) => ({
          name: String(m.name ?? "").trim(),
          role: String(m.role ?? "Cashier"),
          email: String(m.email ?? "").trim().toLowerCase(),
        }))
        .filter((m) => m.name.length > 0)
    : [];

  const val = (id: string): unknown => resolved[id]?.value ?? null;

  /* A blank identification field used to copy the report threshold.
     10,000 is what Canada reports at. It is not what Canada identifies
     at. Blank stays blank here; provisionDesk fills it from the pack's
     identification line for foreign exchange, once it can read the pack. */
  return {
    businessName,
    legalName,
    ownerName: str(resolved, "ownerName"),
    email: str(resolved, "ownerEmail").toLowerCase(),
    slug,
    plan: PLAN_TIER[planId] ?? "premium",
    msbNumber: str(resolved, "msbNumber") || null,
    regulator: str(resolved, "regulator") || j?.regulator || "",
    team,
    /* The whole picture, in the design's own words. A desk that cannot say
       what spread it opened on, or who its compliance officer is, has
       thrown away the only time anybody was going to tell us. */
    setup: {
      plan: planId,
      planTier: PLAN_TIER[planId] ?? "premium",
      aiBundle: planId === "ai",
      term: val("term") ?? "annual",
      addons: val("addons") ?? {},
      promo: val("promo") ?? "",

      country,
      regulator: str(resolved, "regulator") || j?.regulator || "",
      homeCurrency: str(resolved, "homeCurrency") || j?.currency || "",
      reportThreshold: val("reportThreshold") ?? j?.reportThreshold ?? null,
      reportName: val("reportName") ?? j?.report ?? "",
      idThreshold: typedIdentificationLine(val("idOver")),

      operatingName: businessName,
      bizName: legalName,
      msbNumber: str(resolved, "msbNumber"),
      address: {
        street: str(resolved, "street"), city: str(resolved, "city"),
        region: str(resolved, "region"), postal: str(resolved, "postal"),
        country: str(resolved, "country_addr") || j?.country || country,
      },

      phone: str(resolved, "phone"),
      compliance: {
        name: str(resolved, "compName"), email: str(resolved, "compEmail"),
        mode: str(resolved, "complianceMode") || "other",
      },

      currencies: val("currencies") ?? [],
      sameSpread: val("sameSpread") ?? true,
      spreadAll: val("spreadAll") ?? "2.0",
      spreads: val("spreads") ?? {},
      openingFloat: val("float") ?? {},

      publish: {
        mode: str(resolved, "siteMode") || "none",
        website: str(resolved, "website"),
        contactName: str(resolved, "webPerson"),
        contactEmail: str(resolved, "webEmail"),
      },

      team,
    },
  };
}

export async function slugTaken(db: Db, slug: string, exceptEmail?: string): Promise<boolean> {
  const asTenant = await db.select({ id: schema.tenants.id }).from(schema.tenants).where(eq(schema.tenants.siteSlug, slug)).limit(1);
  if (asTenant.length) return true;
  const asPending = await db.select({ email: schema.pendingSignups.email }).from(schema.pendingSignups).where(eq(schema.pendingSignups.slug, slug));
  return asPending.some((p) => p.email !== exceptEmail);
}

/* Find a free address rather than refusing. Somebody at the end of a
   fifteen-screen setup should not be sent back because another shop is
   also called Currency Exchange. */
export async function freeSlug(db: Db, wanted: string, email: string): Promise<string> {
  if (wanted && !(await slugTaken(db, wanted, email))) return wanted;
  for (let n = 2; n < 60; n++) {
    const candidate = `${wanted}-${n}`.slice(0, 40).replace(/-+$/, "");
    if (!(await slugTaken(db, candidate, email))) return candidate;
  }
  return `${wanted}-${Date.now().toString(36)}`.slice(0, 40);
}

export interface Provisioned {
  tenantId: string;
  legalEntityId: string;
  branchId: string;
  ownerId: string;
  slug: string;
  staffCreated: number;
}

/* The identification line an owner picked during onboarding, as a desk
   override — or null, meaning "follow the pack", which is the truthful
   state for every answer that is not a real tightening. See the call site
   for why, and docs/DESK_THRESHOLDS.md for the rule.

   The pack's own figure is read rather than kept in a second table here,
   because a duplicated threshold is exactly the kind of copy that drifts.
   Where the packs cannot be read at all — the embedded database used in
   development and tests carries no `jurisdiction_packs` — no override is
   recorded, which leaves the desk following its pack. That is the safe
   direction to be wrong in: a desk that follows its regulator. */
/* True when the foreign-exchange identification line is written in a
   currency other than the book. A euro figure must not be stored as a
   dinar override: 2,500 would then mean 2,500 dinars, not 2,500 euro.
   The desk follows the pack, and a tighter dinar line is set later. */
function missingOptionalTable(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("code" in error && error.code === "42P01") return true;
  return "cause" in error && error.cause !== error ? missingOptionalTable(error.cause) : false;
}

async function fxLineIsForeign(db: Db, packId: string, home: string): Promise<boolean> {
  try {
    const found = await db.transaction((tx) => tx.execute(
      sql`SELECT currency FROM jurisdiction_id_thresholds WHERE pack_id = ${packId} AND deal_kind = 'fx'`,
    ));
    const rows = (Array.isArray(found) ? found : (found as { rows?: unknown[] }).rows) ?? [];
    const currency = String((rows[0] as { currency?: unknown } | undefined)?.currency ?? "")
      .trim()
      .toUpperCase();
    if (!currency) return false;
    return currency !== home.trim().toUpperCase();
  } catch (error) {
    if (!missingOptionalTable(error)) throw error;
    return false;
  }
}

async function idThresholdFromSetup(
  setup: unknown,
  packId: string,
  home: string,
  db: Db,
): Promise<string | null> {
  if (await fxLineIsForeign(db, packId, home)) return null;
  const chosen = Number((setup as Record<string, unknown> | null)?.idThreshold);
  if (!Number.isFinite(chosen) || chosen <= 0) return null;
  let mandate: number | null = null;
  try {
    const found = await db.transaction((tx) => tx.execute(
      sql`SELECT id_threshold FROM jurisdiction_packs WHERE pack_id = ${packId}`,
    ));
    const rows = (Array.isArray(found) ? found : (found as { rows?: unknown[] }).rows) ?? [];
    const value = Number((rows[0] as { id_threshold?: unknown } | undefined)?.id_threshold);
    mandate = Number.isFinite(value) && value > 0 ? value : null;
  } catch (error) {
    if (!missingOptionalTable(error)) throw error;
    return null;
  }
  if (mandate === null || chosen >= mandate) return null;
  return chosen.toFixed(2);
}

/* Create the desk. Everything here is onConflictDoNothing, so a retry after
   a dropped connection finishes the job rather than half-failing on the
   first row that already exists. */
export async function provisionDesk(
  db: Db,
  spec: DeskSpec,
  passwordHash: string,
  via: string,
  options: { requireNewTenant?: boolean; requireMarketRates?: boolean } = {},
): Promise<Provisioned> {
  const slug = spec.slug;
  const tenantId = "tnt-" + slug;
  const legalEntityId = "le-" + slug;
  const branchId = "br-" + slug + "-main";
  const workspaceId = "ws-" + slug + "-till-01";

  /* The country they picked installs the jurisdiction: its regulator, its
     reporting thresholds, and the currency this desk keeps its books in.
     A country with no pack still gets a desk. It does not get Canada's.
     Done before the tenant row is written, because the identification
     line filled in below is part of the setup that row stores. */
  const setup = spec.setup;
  const pack = packForCountry(
    typeof setup.country === "string" ? setup.country : null,
  );
  /* A country with no pack is not paused. It trades under the
     international baseline, in the home currency it named, or USD
     when it named none. Canada's pack is not applied. */
  const statedHome =
    typeof setup.homeCurrency === "string" ? setup.homeCurrency.trim().toUpperCase() : "";
  const bookHome = pack ? pack.homeCurrency : statedHome || "USD";
  if (!pack) {
    setup.baselineRules = true;
    setup.rulesUnavailable = false;
    setup.homeCurrency = bookHome;
  }
  const reportCurrency = pack ? REPORT_CURRENCY_FOR_PACK[pack.packId] : undefined;
  if (reportCurrency && reportCurrency !== bookHome) setup.reportCurrency = reportCurrency;
  /* The wizard used to seed a £10,000 reporting figure for the UK.
     The law has no large-cash report. Drop that figure so the first
     screen does not invent one. The identification box is filled
     from the pack below, and is stored only when it is stricter. */
  if (pack?.packId === UK_PACK_V2) {
    setup.noCashReport = true;
    setup.reportThreshold = null;
    setup.reportName = "Suspicious Activity Report";
  }
  /* The wizard used to seed AED 55,000 as a cash report. An exchange
     house does not file one. Drop that figure so the first screen
     does not invent a 10,000 either. A typed identification number
     at or above 3,500 is the statute, not a tighter policy, so the
     screen shows 3,500 and the column stays "follow the pack". */
  if (pack?.packId === AE_PACK_V2) {
    setup.noCashReport = true;
    setup.reportThreshold = null;
    setup.reportName = "Suspicious Transaction Report";
    const typed = typedIdentificationLine(setup.idThreshold);
    if (typed == null || new Decimal(String(typed)).gte(AE_FX_CID)) {
      setup.idThreshold = Number(AE_FX_CID.toFixed(2));
    }
  }
  const foreignLine = pack ? await fxLineIsForeign(db, pack.packId, bookHome) : false;
  if (pack && !foreignLine && typedIdentificationLine(setup.idThreshold) == null) {
    const line = await packIdThreshold({ execute: (query) => db.transaction((tx) => tx.execute(query)) }, pack.packId, SETUP_ID_DEAL);
    /* A positive amount fills the blank box. Zero means every deal on
       the pack's own table, and it is not written back into this field,
       because zero here means the box was left empty. */
    if (line.status === "amount") {
      setup.idThreshold = Number(line.amount.toDecimalPlaces(2).toFixed(2));
    }
  }
  const insertedTenant = await db.insert(schema.tenants).values({
    id: tenantId, name: spec.businessName, plan: spec.plan, siteSlug: slug, setup,
    isTestShop: spec.isTestShop === true,
  }).onConflictDoNothing().returning();
  if (options.requireNewTenant && !insertedTenant.length) throw new Error("signup_tenant_collision");
  /* Rates v2.5: every shop has a rate page from the day it opens, at its
     own address and private until the owner turns it on. */
  await ensureRatePage(db, tenantId);
  /* "When should the desk ask for ID?" — screen four of onboarding, and the
     answer used to land in `tenants.setup` and stop there. The browser read
     it once into its own saved state on first run; the ledger, which is
     what actually REFUSES a deal for an unidentified customer, never saw it
     at all and compared against a hardcoded 3,000.

     So the answer becomes the desk's real line, on the legal entity, where
     the posting path resolves it — and where the owner can move it again
     later, which is the other half of what they asked for. See
     docs/DESK_THRESHOLDS.md.

     Written ONLY where it is a genuine tightening. The picker's top option
     is worded "the legal minimum — nothing extra", which is a desk saying
     "follow my regulator" rather than a desk pinning a figure; recorded as
     an override it would stop that desk ever being moved by a pack
     correction. And a number ABOVE the pack's cannot be honoured as an
     identification line in any case: it would put a desk out of compliance
     on the day it opened, on the strength of a question it thought it was
     answering about something else. NULL means "follow the pack", and for
     every answer except a real tightening that is the truthful state. */
  const chosenIdLine = await idThresholdFromSetup(
    setup,
    pack?.packId ?? "pack-intl-v1",
    bookHome,
    db,
  );
  await db.insert(schema.legalEntities).values({
    id: legalEntityId, tenantId, name: spec.legalName, msbNumber: spec.msbNumber, jurisdiction: spec.regulator,
    homeCurrency: bookHome,
    jurisdictionPackId: pack?.packId ?? "pack-intl-v1",
    jurisdictionPackVersion: pack?.version ?? 1,
    idThreshold: chosenIdLine,
  }).onConflictDoNothing();
  /* Sol, 5 Nov 2026: a new shop's board follows the market from the
     first hour (Rates v2.5 Auto-publish). While the hourly sync runs a
     board can be quoted for 70 minutes, so a shop that never switched it
     on would stop quoting within the hour. The owner can switch it off. */
  await db.insert(schema.branches).values({
    id: branchId, tenantId, legalEntityId, name: "Main", autoPublishRates: true,
    province: provinceOnOpen(setup),
  }).onConflictDoNothing();
  await db.insert(schema.workspaces).values({ id: workspaceId, tenantId, legalEntityId, branchId, tillId: "till-01" }).onConflictDoNothing();

  /* A DESK ARRIVES ABLE TO TRADE.

     It did not before. A newly provisioned desk had no rate board, so its
     first quote failed — while the screen showed another shop's board
     because `/api/rates` fell back to a demo branch. And the opening float
     the owner typed during onboarding was stored in `setup` and applied to
     nothing, so the drawer was empty even though they had said what was in
     it. Both are fixed here, at the moment the desk is made.

     The vault is deliberately NOT seeded: nobody asked what is in their
     safe, and inventing a figure for somebody's cash is exactly what the
     cash-ownership invariants forbid. The Vault screen asks them to count
     it in. */
  const board = await publishStartingBoard(db, {
    tenantId, legalEntityId, branchId,
    currencies: Array.isArray(setup.currencies) ? (setup.currencies as string[]) : [],
    /* Canada with no home currency in the body is still a CAD book.
       A baseline desk is priced in the currency it named, or USD. */
    homeCurrency: bookHome,
    // the margin they set, shown back to them, and previewed on screen 12
    spreadAll: setup.spreadAll,
    requireMarketRates: options.requireMarketRates,
  });
  await seedOpeningFloat(db, {
    tenantId, legalEntityId, branchId, workspaceId, tillId: "till-01",
    float: (setup.openingFloat ?? {}) as Record<string, unknown>,
  });

  const ownerId = `${tenantId}:${spec.email}`;
  await db.insert(schema.staffUsers).values({
    id: ownerId,
    tenantId, legalEntityId, branchId,
    staffId: spec.email, // email-as-identity for the owner
    name: spec.ownerName,
    role: "administrator",
    authorizedBranchIds: [branchId],
    passwordHash,
    mustChangePassword: spec.mustChangePassword === true,
    passwordUpdatedAt: new Date(),
  }).onConflictDoNothing();

  /* The team they listed. They arrive needing a password set — we have no
     business inventing one — but they exist, with the right role, so the
     owner opens on their actual shop rather than an empty one.

     Somebody named without an email cannot sign in, so they are recorded
     but not given an account: a login nobody can reach is worse than an
     absence, because it looks like it works. */
  let staffCreated = 0;
  for (const m of spec.team) {
    if (!m.email || m.email === spec.email) continue;
    const role = ROLE_MAP[m.role] ?? "teller";
    const res = await db.insert(schema.staffUsers).values({
      id: `${tenantId}:${m.email}`,
      tenantId, legalEntityId, branchId,
      staffId: m.email,
      name: m.name,
      role,
      authorizedBranchIds: [branchId],
      passwordHash: "",
      mustChangePassword: true,
      passwordUpdatedAt: null,
    }).onConflictDoNothing();
    void res;
    staffCreated++;
  }

  await ensureDefaultChequeSchedule(db, tenantId);
  await audit(db, {
    tenantId, legalEntityId, branchId, actorId: ownerId,
    action: "tenant.created",
    detail: { via, slug, ...(via === "signup-v2.1" ? {} : { email: spec.email }), plan: spec.plan, team: staffCreated },
  });

  return { tenantId, legalEntityId, branchId, ownerId, slug, staffCreated };
}

/* Close the loop on the early-access application this desk came from. This
   is the join that makes the funnel a funnel: without it the control panel
   shows applications and desks as two unrelated lists and can never say
   which application became which desk. Best-effort — a desk is real whether
   or not it started as an application. */
/* Mark the application this desk came from as Open.

   `enquiryId` when the caller knows which application it is — the
   onboarding flow always does, because the code in the link IS the
   application. Matching on the email instead was a real bug: the address
   somebody applies with and the address they put down as the desk owner
   are allowed to differ, and when they did the desk opened while its
   application sat in Invited forever. The funnel then disagreed with the
   customer list, and Open stayed empty however many desks existed.

   The email is still the fallback, for the plain signup route where
   there is no reference to go on. */
export async function closeApplication(
  db: Db,
  match: { enquiryId?: string | null; email: string },
  tenantId: string,
  by: string,
  setup?: unknown,
): Promise<void> {
  try {
    const target = match.enquiryId
      ? eq(schema.enquiries.id, match.enquiryId)
      : eq(schema.enquiries.email, match.email);
    const open = and(
      target,
      eq(schema.enquiries.kind, "early_access"),
      notInArray(schema.enquiries.status, ["accepted", "declined"]),
    );
    /* Selected before the status write. Afterwards these rows are
       accepted, and this same filter would miss them — so the mobile
       on the setup blob would never reach the number the call dials.
       Both signup and launch close the application here; doing the
       copy in only one of them would leave the other door uncallable. */
    const rows = await db.select().from(schema.enquiries).where(open);
    await db
      .update(schema.enquiries)
      .set({ status: "accepted", tenantId, decidedAt: new Date(), decidedBy: by })
      .where(open);
    if (rows.length) await landApplicantStatedPhone(db, rows, setup, by);
  } catch {
    /* the application record is bookkeeping; never let it fail a signup */
  }
}
