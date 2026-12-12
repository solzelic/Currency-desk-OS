/* ============================================================
   What the desk earned, and what it is holding — read from the book.

   Every headline figure on this product used to be computed in the
   browser from a demo seed: an owner's dashboard announced 38 deals,
   $130,566 of volume and a EUR SHORT position for a desk that had done
   one $1,000 trade and was LONG twelve thousand euros. Nothing crashed.
   Two books never do — see docs/CASH_OWNERSHIP_INVARIANTS.md.

   So the figures come from here, out of the ledger, in SQL. Three reads:

     summary()      what was posted over a window: deals, volume, fees,
                    and REALIZED profit, taken from the stored figure the
                    disposal wrote — never a spread against a market mid
     position()     what the branch physically holds, till and vault,
                    with its cost basis and — only where both halves are
                    actually known — its unrealized gain
     jurisdiction() which pack the desk trades under: home currency,
                    reporting threshold, the regulator's report name

   ---- THE RULE THESE ALL FOLLOW ----

   A figure the ledger cannot answer comes back NULL, and the screen shows
   it as absent. Not zero. Zero is a claim — "the desk earned nothing",
   "the safe holds nothing", "these notes cost nothing" — and only the
   book gets to make it. A period with no transactions has no volume to
   report; a balance that predates cost tracking has no basis; a currency
   the branch has never published a rate for has no market value. Each of
   those is `null` here and "—" on screen, with a line saying why.

   See docs/ABSENT_FIGURES.md.
   ============================================================ */
import { createRequire } from "node:module";
import Decimal from "decimal.js";
import type pg from "pg";
import { SETTLEMENT_DEAL_KINDS_SQL } from "./cheques.js";

const require = createRequire(import.meta.url);
type CashLeg = { amount: unknown; ccy: unknown } | null;
const { cashLegs } = require("../../../shared/counter-cash.js") as {
  cashLegs: (row: Record<string, unknown>) => { in: CashLeg; out: CashLeg };
};
import { euAmlrNotice, loadEuAppliesFrom } from "./eu-amlr.js";
import {
  BASELINE_NOTICE,
  EU_AMLR_PACK_ID,
  RULES_UNAVAILABLE_NOTICE,
  resolvePack,
  type IdDealKind,
} from "./jurisdiction.js";
import {
  LEDGER_SCALE,
  isoMinorUnits,
  minorUnits,
  resolveDeskCurrencies,
} from "./currencies.js";
import { redactDeskEarnings } from "./earnings-redaction.js";
import { authorizeLedgerActor } from "./principal.js";
import { type LedgerActor } from "./service.js";

const tillScope = (actor: LedgerActor) => [
  actor.tenantId,
  actor.legalEntityId,
  actor.branchId,
  actor.workspaceId,
  actor.tillId,
];

const money = (value: Decimal.Value) =>
  new Decimal(value).toDecimalPlaces(2).toFixed(2);

/* A reversal drops its deal only when the reversal was posted in this
   same window. `$from` and `$to` are the query's window parameters. */
const reversalPostedInWindow = (fromRef: string, toRef: string) =>
  `r.reversal_id IS NOT NULL AND (${fromRef}::timestamptz IS NULL OR r.posted_at >= ${fromRef}) AND (${toRef}::timestamptz IS NULL OR r.posted_at < ${toRef})`;

const addDec = (current: Decimal | null, value: unknown): Decimal | null => {
  if (value == null) return current;
  return (current ?? new Decimal(0)).add(String(value));
};

/* Null stays null when this window has nothing to undo. A later
   reversal with no deal of its own in the window is a real negative. */
const subtractFigure = (current: unknown, delta: Decimal | null): string | null => {
  if (delta == null) return current == null ? null : money(current as Decimal.Value);
  const base = current == null ? new Decimal(0) : new Decimal(String(current));
  return money(base.sub(delta));
};
/* The same exception table, so a total can round each row in SQL.
   Postgres rounds a numeric half away from zero, which is half up
   for the positive amounts a payout is. */
const minorPlaceSql = (column: string) => {
  const arms = Object.entries(isoMinorUnits())
    .map(([code, places]) => `WHEN '${code}' THEN ${places}`)
    .join(" ");
  return `CASE trim(${column}) ${arms} ELSE ${LEDGER_SCALE} END`;
};
/* A window that still contains the open day. Its end is in the future,
   and the open day is the 24 hours that end then. A window that has
   already ended is a closed day: every stored amount is shown as stored. */
const openDayStart = (window: SummaryWindow): string | null => {
  if (!window.to) return null;
  const end = Date.parse(window.to);
  if (!Number.isFinite(end) || end <= Date.now()) return null;
  return new Date(end - 24 * 60 * 60 * 1000).toISOString();
};
const COST_PLACES = 12;

/* An identification amount, including zero. Zero means every deal.
   Null means this kind of deal has no line. money() is the wrong
   helper here: it is for figures, and a later reader that treated
   zero as "missing" would hide the "every deal" case. */
export function idLineAmount(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  try {
    const parsed = new Decimal(String(value));
    if (!parsed.isFinite() || parsed.isNegative()) return null;
    return parsed.toDecimalPlaces(2).toFixed(2);
  } catch {
    return null;
  }
}

export type ReportRuleFields = {
  deadlineValue: number | null;
  deadlineUnit:
    | "immediately"
    | "hours"
    | "before_execution"
    | "monthly_day"
    | "calendar_days"
    | "business_days"
    | null;
  windowKind: "fixed_24h" | "calendar_month" | "rolling_days" | "banking_day" | "none";
  /* Set only when windowKind is rolling_days. */
  windowDays: number | null;
  comparator: "gte" | "gt";
  direction: "in" | "out" | "both" | null;
  /* Currency the threshold is written in. When this is not the pack's
     home currency, the amount is converted to home currency at the rate
     on the deal. Seeded packs state the threshold in home currency, so
     the copy is the same amount and nothing is converted. */
  thresholdCurrency: string | null;
  /* True when the report counts cash only. Seeded rows are false. */
  cashOnly: boolean;
  /* LCTR and LVCTR add every amount in the window, including one
     already over the line. False, which is the default on every older
     row, keeps the previous rule: a single at the line is filed alone
     and left out of the aggregate. */
  aggregateAllAmounts: boolean;
  /* conductor, on_behalf_of, beneficiary. Null when the report does
     not name axes. The three are not mixed into one total. */
  aggregationAxes: ("conductor" | "on_behalf_of" | "beneficiary")[] | null;
};

const DEADLINE_UNITS = [
  "immediately",
  "hours",
  "before_execution",
  "monthly_day",
  "calendar_days",
  "business_days",
] as const;

const BARE_DEADLINES = new Set<string>(["immediately", "before_execution"]);

const asUnit = (value: unknown): ReportRuleFields["deadlineUnit"] =>
  DEADLINE_UNITS.includes(value as (typeof DEADLINE_UNITS)[number])
    ? (value as ReportRuleFields["deadlineUnit"])
    : null;

const asWindow = (value: unknown): ReportRuleFields["windowKind"] =>
  value === "fixed_24h" ||
  value === "calendar_month" ||
  value === "rolling_days" ||
  value === "banking_day" ||
  value === "none"
    ? value
    : "none";

const asComparator = (value: unknown): ReportRuleFields["comparator"] =>
  value === "gt" ? "gt" : "gte";

const asDirection = (value: unknown): ReportRuleFields["direction"] =>
  value === "in" || value === "out" || value === "both" ? value : null;

export function reportRuleFields(row: Record<string, unknown>): ReportRuleFields {
  const deadlineUnit = asUnit(row.deadline_unit);
  const raw =
    row.deadline_value == null ? null : Number(row.deadline_value);
  const valueOk =
    raw != null &&
    Number.isFinite(raw) &&
    raw > 0 &&
    (deadlineUnit !== "monthly_day" || (raw >= 1 && raw <= 31));
  const bare = deadlineUnit != null && BARE_DEADLINES.has(deadlineUnit);
  const stated = bare || (deadlineUnit != null && valueOk);
  const windowKind = asWindow(row.window_kind);
  const days = row.window_days == null ? null : Number(row.window_days);
  return {
    deadlineValue: stated && !bare ? raw : null,
    deadlineUnit: stated ? deadlineUnit : null,
    windowKind,
    windowDays:
      windowKind === "rolling_days" && days != null && Number.isFinite(days) && days > 0
        ? days
        : null,
    comparator: asComparator(row.comparator),
    direction: asDirection(row.direction),
    thresholdCurrency:
      row.threshold_currency == null
        ? null
        : String(row.threshold_currency).trim().toUpperCase() || null,
    cashOnly: row.cash_only === true,
    aggregateAllAmounts: row.aggregate_all_amounts === true,
    aggregationAxes: axesOf(row.aggregation_axes),
  };
}

const AXIS = ["conductor", "on_behalf_of", "beneficiary"] as const;

function axesOf(
  value: unknown,
): ReportRuleFields["aggregationAxes"] {
  if (!Array.isArray(value) || value.length === 0) return null;
  const axes = value.filter(
    (item): item is (typeof AXIS)[number] =>
      AXIS.includes(item as (typeof AXIS)[number]),
  );
  return axes.length ? axes : null;
}

/** Identification lines for the desk's pack.
    The 2027 EU pack stores several lines in jurisdiction_rule_lines.
    Every other pack still uses jurisdiction_id_thresholds, one row per
    deal kind. A database that has not applied the new migration has no
    rule-line table (Postgres 42P01). That is not an error for those
    packs: read the older table. A missing older table still throws. */
async function loadIdLines(
  client: pg.PoolClient,
  packId: string,
): Promise<{ rows: Record<string, unknown>[] }> {
  /* jurisdiction() is already inside a transaction. A missing table
     aborts that transaction unless the failed read sits on a savepoint. */
  await client.query("SAVEPOINT id_lines_rule");
  try {
    const ruled = await client.query(
      `SELECT line_id, deal_kind, threshold, currency, comparator, diligence, cash_only
         FROM jurisdiction_rule_lines
        WHERE pack_id=$1
        ORDER BY deal_kind, line_id`,
      [packId],
    );
    await client.query("RELEASE SAVEPOINT id_lines_rule");
    if (ruled.rows.length) return ruled;
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT id_lines_rule");
    const code = (error as { code?: string }).code;
    if (code !== "42P01" && code !== "42703") throw error;
  }
  return client.query(
    `SELECT deal_kind, threshold, currency, comparator, diligence, cash_only
       FROM jurisdiction_id_thresholds
      WHERE pack_id=$1
      ORDER BY deal_kind`,
    [packId],
  );
}

export function idLineFromRow(row: Record<string, unknown>): {
  lineId: string;
  dealKind: IdDealKind | string;
  threshold: string | null;
  currency: string | null;
  comparator: "gte" | "gt";
  diligence: "identify" | "cdd" | "edd";
  cashOnly: boolean;
} {
  return {
    lineId: row.line_id == null || row.line_id === "" ? "primary" : String(row.line_id),
    dealKind: String(row.deal_kind),
    threshold: idLineAmount(row.threshold),
    currency:
      row.currency == null ? null : String(row.currency).trim().toUpperCase() || null,
    comparator: row.comparator === "gt" ? "gt" : "gte",
    diligence:
      row.diligence === "cdd" || row.diligence === "edd" ? row.diligence : "identify",
    cashOnly: row.cash_only === true,
  };
}

export type SummaryWindow = { from?: string; to?: string };

export class LedgerReportingService {
  constructor(private readonly pool: pg.Pool) {}

  /**
   * Totals over a window, for the till this session is signed in at.
   *
   * `from` and `to` are instants, and the CALLER decides where its day
   * begins. That is deliberate: a business day is a fact about a branch's
   * clock, and inventing one inside this total would put every "today"
   * figure an hour or ten out without ever looking wrong. The till session
   * carries the business date and `branches.timezone`. The desk turns that
   * date into midnight in that zone, and that is the window it asks for.
   *
   * A reversal counts on the day it posts. The original deal stays in
   * its own day, including after that day is signed off. The reversal
   * day carries it as a negative line, and the cash comes back. A
   * reversal inside the same window still leaves that window with
   * nothing to total. The void stays in the tally.
   */
  async summary(actor: LedgerActor, window: SummaryWindow) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const role = await authorizeLedgerActor(client, actor, "ledger:view");
      const home = (await resolvePack(client, actor.legalEntityId)).homeCurrency;

      /* The home-currency size of a deal is one of its two legs — whichever
         one IS the home currency. A cross between two foreign currencies has
         neither, and the row does not carry a home valuation, so it is
         counted as unvalued rather than converted at some rate nobody quoted.
         `market_mid` is a price between the two foreign sides; multiplying by
         it produces a number in neither currency. */
      /* SETTLEMENTS ARE NOT DEALS. A cheque clearance and a cheque return
         each carry a journal, so each is a transaction row; neither is
         something a customer did at the counter. Counted here, one cheque
         cashed and then cleared would read as two deals and twice its own
         face amount of volume — which is precisely the shape of wrong
         this whole file exists to have stopped. */
      const totals = await client.query(
        `WITH live AS (
           SELECT t.*,
                  COALESCE(t.fee_amount, t.fee_cad) AS fee_home,
                  CASE WHEN t.from_currency = $6 THEN t.input_amount
                       WHEN t.to_currency   = $6 THEN t.output_amount
                       ELSE NULL END AS volume_home
             FROM ledger_transactions t
             LEFT JOIN ledger_reversals r ON r.transaction_id = t.transaction_id
            WHERE t.tenant_id=$1 AND t.legal_entity_id=$2 AND t.branch_id=$3
              AND t.workspace_id=$4 AND t.till_id=$5
              AND NOT (${reversalPostedInWindow("$7", "$8")})
              AND t.deal_kind NOT IN (${SETTLEMENT_DEAL_KINDS_SQL})
              AND ($7::timestamptz IS NULL OR t.posted_at >= $7)
              AND ($8::timestamptz IS NULL OR t.posted_at <  $8)
         )
         SELECT
           (SELECT count(*)::int FROM live) AS posted,
           (SELECT count(*)::int FROM ledger_transactions t
              JOIN ledger_reversals r ON r.transaction_id = t.transaction_id
             WHERE t.tenant_id=$1 AND t.legal_entity_id=$2 AND t.branch_id=$3
               AND t.workspace_id=$4 AND t.till_id=$5
               AND t.deal_kind NOT IN (${SETTLEMENT_DEAL_KINDS_SQL})
               AND ($7::timestamptz IS NULL OR r.posted_at >= $7)
               AND ($8::timestamptz IS NULL OR r.posted_at <  $8)) AS reversed,
           (SELECT sum(volume_home) FROM live) AS volume_home,
           (SELECT count(*)::int FROM live WHERE volume_home IS NULL) AS unvalued,
           (SELECT sum(fee_home) FROM live) AS fees_home,
           (SELECT sum(realized_pnl_home) FROM live
             WHERE realized_pnl_home IS NOT NULL) AS realized_home,
           (SELECT sum(cost_of_sale_home) FROM live
             WHERE cost_of_sale_home IS NOT NULL) AS cost_of_sale_home,
           (SELECT count(*)::int FROM live
             WHERE realized_pnl_home IS NOT NULL) AS priced,
           (SELECT min(posted_at) FROM live) AS first_at,
           (SELECT max(posted_at) FROM live) AS last_at`,
        [...tillScope(actor), home, window.from ?? null, window.to ?? null],
      );
      const row = totals.rows[0];

      /* "Who earned what" — the line on the close-out sheet that gets
         signed. It used to be summed in the browser over its own record of
         the day's deals, and on a desk where one person had traded once
         and voided it the sign-off named THREE tellers with earnings
         beside them. Nobody had earned anything; the browser was adding up
         a seed.

         So it is a GROUP BY over the same rows the totals above cover,
         with the same reversal exclusion, and the money follows the same
         rule as everywhere else in this file: fees are known when the
         column is non-null, realized margin is known only for deals a
         disposal priced, and a teller whose deals carry neither has
         `earningsHome: null` rather than a confident nothing. A teller who
         spent the day buying currency genuinely earned no realized margin
         — that is not the same fact as a teller who earned zero.

         `actorId` is the principal the ledger recorded, not a display
         name. Naming is the client's job and it already knows how (see
         personOf in cdos-till.jsx); inventing a directory here would put
         a second staff list on the server. */
      const byActor = await client.query(
        `SELECT t.actor_id AS actor_id,
                count(*)::int AS deals,
                sum(COALESCE(t.fee_amount, t.fee_cad)) AS fees_home,
                sum(t.realized_pnl_home) FILTER (
                  WHERE t.realized_pnl_home IS NOT NULL) AS realized_home,
                count(*) FILTER (
                  WHERE t.realized_pnl_home IS NOT NULL)::int AS priced,
                sum(CASE WHEN t.from_currency = $6 THEN t.input_amount
                         WHEN t.to_currency   = $6 THEN t.output_amount
                         ELSE NULL END) AS volume_home
           FROM ledger_transactions t
           LEFT JOIN ledger_reversals r ON r.transaction_id = t.transaction_id
          WHERE t.tenant_id=$1 AND t.legal_entity_id=$2 AND t.branch_id=$3
            AND t.workspace_id=$4 AND t.till_id=$5
            AND NOT (${reversalPostedInWindow("$7", "$8")})
            AND t.deal_kind NOT IN (${SETTLEMENT_DEAL_KINDS_SQL})
            AND ($7::timestamptz IS NULL OR t.posted_at >= $7)
            AND ($8::timestamptz IS NULL OR t.posted_at <  $8)
          GROUP BY t.actor_id
          ORDER BY t.actor_id`,
        [...tillScope(actor), home, window.from ?? null, window.to ?? null],
      );

      /* "Which currencies did we make money on" — the question
         docs/COST_BASIS.md says the whole business turns on. Realized P&L
         belongs to the currency that LEFT the desk, because that is the
         stock whose cost was consumed.

         A closed day shows the units that were stored. Rounding 200.80 yen
         to 201 rewrites that day. The open day rounds each row to the
         currency's own places and then adds, so the rows and the total
         are the same number. Rounding the sum instead turns 100.4 + 100.4
         into 201 while each row shows as 100. */
      const openFrom = openDayStart(window);
      const byCurrency = await client.query(
        `SELECT t.to_currency AS currency,
                count(*)::int AS deals,
                sum(
                  CASE
                    WHEN $9::timestamptz IS NOT NULL AND t.posted_at >= $9
                    THEN round(t.output_amount, ${minorPlaceSql("t.to_currency")})
                    ELSE t.output_amount
                  END
                ) AS sold,
                sum(t.realized_pnl_home) FILTER (
                  WHERE t.realized_pnl_home IS NOT NULL) AS realized_home,
                count(*) FILTER (
                  WHERE t.realized_pnl_home IS NOT NULL)::int AS priced
           FROM ledger_transactions t
           LEFT JOIN ledger_reversals r ON r.transaction_id = t.transaction_id
          WHERE t.tenant_id=$1 AND t.legal_entity_id=$2 AND t.branch_id=$3
            AND t.workspace_id=$4 AND t.till_id=$5
            AND NOT (${reversalPostedInWindow("$7", "$8")})
            AND t.to_currency <> $6
            AND ($7::timestamptz IS NULL OR t.posted_at >= $7)
            AND ($8::timestamptz IS NULL OR t.posted_at <  $8)
          GROUP BY t.to_currency
          ORDER BY t.to_currency`,
        [...tillScope(actor), home, window.from ?? null, window.to ?? null, openFrom],
      );
      /* Same open-day rule as units sold, on each leg, before the
         shared cash rule drops a leg that never crossed as cash.
         A cheque face is the input amount and it is not cash in. */
      const legs = await client.query(
        `SELECT t.deal_kind,
                trim(t.from_currency) AS from_currency,
                trim(t.to_currency) AS to_currency,
                CASE WHEN $8::timestamptz IS NOT NULL AND t.posted_at >= $8
                     THEN round(t.input_amount, ${minorPlaceSql("t.from_currency")})
                     ELSE t.input_amount END AS input_amount,
                CASE WHEN $8::timestamptz IS NOT NULL AND t.posted_at >= $8
                     THEN round(t.output_amount, ${minorPlaceSql("t.to_currency")})
                     ELSE t.output_amount END AS output_amount,
                t.received_instrument,
                t.disbursed_instrument
           FROM ledger_transactions t
           LEFT JOIN ledger_reversals r ON r.transaction_id = t.transaction_id
          WHERE t.tenant_id=$1 AND t.legal_entity_id=$2 AND t.branch_id=$3
            AND t.workspace_id=$4 AND t.till_id=$5
            AND NOT (${reversalPostedInWindow("$6", "$7")})
            AND t.deal_kind NOT IN (${SETTLEMENT_DEAL_KINDS_SQL})
            AND ($6::timestamptz IS NULL OR t.posted_at >= $6)
            AND ($7::timestamptz IS NULL OR t.posted_at < $7)`,
        [...tillScope(actor), window.from ?? null, window.to ?? null, openFrom],
      );
      const cashTotals = new Map<string, { received: Decimal; paidOut: Decimal }>();
      const addLeg = (leg: CashLeg, side: "received" | "paidOut") => {
        if (!leg || leg.ccy == null || String(leg.ccy).trim() === "") return;
        const currency = String(leg.ccy).trim();
        const bucket = cashTotals.get(currency) ?? { received: new Decimal(0), paidOut: new Decimal(0) };
        bucket[side] = bucket[side].add(new Decimal(String(leg.amount ?? 0)));
        cashTotals.set(currency, bucket);
      };
      for (const item of legs.rows) {
        const cash = cashLegs(item);
        addLeg(cash.in, "received");
        addLeg(cash.out, "paidOut");
      }
      /* Reversals whose deal posted outside this window. The deal stayed
         on its own day. Here it is the negative line, and the cash legs
         swap so what left the drawer comes back in. */
      const undone = await client.query(
        `SELECT t.actor_id,
                trim(t.from_currency) AS from_currency,
                trim(t.to_currency) AS to_currency,
                t.input_amount, t.output_amount,
                t.received_instrument, t.disbursed_instrument,
                COALESCE(t.fee_amount, t.fee_cad) AS fee_home,
                t.realized_pnl_home, t.cost_of_sale_home,
                CASE WHEN t.from_currency = $6 THEN t.input_amount
                     WHEN t.to_currency = $6 THEN t.output_amount
                     ELSE NULL END AS volume_home
           FROM ledger_transactions t
           JOIN ledger_reversals r ON r.transaction_id = t.transaction_id
          WHERE t.tenant_id=$1 AND t.legal_entity_id=$2 AND t.branch_id=$3
            AND t.workspace_id=$4 AND t.till_id=$5
            AND t.deal_kind NOT IN (${SETTLEMENT_DEAL_KINDS_SQL})
            AND ($7::timestamptz IS NULL OR r.posted_at >= $7)
            AND ($8::timestamptz IS NULL OR r.posted_at < $8)
            AND (($7::timestamptz IS NOT NULL AND t.posted_at < $7)
              OR ($8::timestamptz IS NOT NULL AND t.posted_at >= $8))`,
        [...tillScope(actor), home, window.from ?? null, window.to ?? null],
      );
      type MoneyUndo = {
        volume: Decimal | null;
        fees: Decimal | null;
        realized: Decimal | null;
        cost: Decimal | null;
        sold: Decimal | null;
      };
      const blankUndo = (): MoneyUndo => ({
        volume: null, fees: null, realized: null, cost: null, sold: null,
      });
      const totalsUndo = blankUndo();
      const actorUndo = new Map<string, MoneyUndo>();
      const currencyUndo = new Map<string, MoneyUndo>();
      for (const item of undone.rows) {
        totalsUndo.volume = addDec(totalsUndo.volume, item.volume_home);
        totalsUndo.fees = addDec(totalsUndo.fees, item.fee_home);
        totalsUndo.realized = addDec(totalsUndo.realized, item.realized_pnl_home);
        totalsUndo.cost = addDec(totalsUndo.cost, item.cost_of_sale_home);
        const actorId = String(item.actor_id);
        const actorBucket = actorUndo.get(actorId) ?? blankUndo();
        actorBucket.volume = addDec(actorBucket.volume, item.volume_home);
        actorBucket.fees = addDec(actorBucket.fees, item.fee_home);
        actorBucket.realized = addDec(actorBucket.realized, item.realized_pnl_home);
        actorUndo.set(actorId, actorBucket);
        const soldCurrency = String(item.to_currency ?? "").trim();
        if (soldCurrency && soldCurrency !== home) {
          const soldBucket = currencyUndo.get(soldCurrency) ?? blankUndo();
          soldBucket.sold = addDec(soldBucket.sold, item.output_amount);
          soldBucket.realized = addDec(soldBucket.realized, item.realized_pnl_home);
          currencyUndo.set(soldCurrency, soldBucket);
        }
        const cash = cashLegs(item);
        addLeg(cash.out, "received");
        addLeg(cash.in, "paidOut");
      }
      const movementRows = [...cashTotals.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([currency, bucket]) => {
          const received = money(bucket.received);
          const paidOut = money(bucket.paidOut);
          return {
            currency,
            received,
            paidOut,
            net: money(new Decimal(received).sub(paidOut)),
          };
        });
      await client.query("COMMIT");

      const posted = Number(row.posted);
      const fees = subtractFigure(row.fees_home, totalsUndo.fees);
      const realized = subtractFigure(row.realized_home, totalsUndo.realized);
      const volumeHome = subtractFigure(row.volume_home, totalsUndo.volume);
      const costOfSaleHome = subtractFigure(row.cost_of_sale_home, totalsUndo.cost);
      const actorRows = byActor.rows.map((item) => ({ ...item }));
      for (const [actorId, undo] of actorUndo) {
        const item = actorRows.find((row) => String(row.actor_id) === actorId);
        if (item) {
          item.volume_home = subtractFigure(item.volume_home, undo.volume);
          item.fees_home = subtractFigure(item.fees_home, undo.fees);
          item.realized_home = subtractFigure(item.realized_home, undo.realized);
        } else {
          actorRows.push({
            actor_id: actorId,
            deals: 0,
            volume_home: subtractFigure(null, undo.volume),
            fees_home: subtractFigure(null, undo.fees),
            realized_home: subtractFigure(null, undo.realized),
            priced: 0,
          });
        }
      }
      actorRows.sort((left, right) => String(left.actor_id).localeCompare(String(right.actor_id)));
      const currencyRows = byCurrency.rows.map((item) => ({ ...item }));
      for (const [currency, undo] of currencyUndo) {
        const item = currencyRows.find((row) => String(row.currency).trim() === currency);
        if (item) {
          item.sold = subtractFigure(item.sold, undo.sold);
          item.realized_home = subtractFigure(item.realized_home, undo.realized);
        } else {
          currencyRows.push({
            currency,
            deals: 0,
            sold: subtractFigure(null, undo.sold),
            realized_home: subtractFigure(null, undo.realized),
            priced: 0,
          });
        }
      }
      currencyRows.sort((left, right) =>
        String(left.currency).trim().localeCompare(String(right.currency).trim()));
      return redactDeskEarnings(role, {
        homeCurrency: home,
        tillId: actor.tillId,
        from: window.from ?? null,
        to: window.to ?? null,
        /* The counts are always real numbers — "no deals" is something the
           ledger genuinely knows. The MONEY is null when there is nothing
           to total, so a screen cannot render an empty period as a
           confident $0.00 beside a busy one. */
        posted,
        reversed: Number(row.reversed),
        volumeHome,
        /* Deals in the window whose size this book cannot state in home
           currency — a foreign-to-foreign cross. Shown, not hidden: a
           volume figure that silently omits deals is worse than one that
           says how many it omitted. */
        unvaluedDeals: Number(row.unvalued),
        feesHome: fees,
        /* What the desk EARNED, from the figure `dispose()` wrote at the
           moment of the sale. A purchase realizes nothing and carries
           null, so a day of nothing but buying reports no profit rather
           than a profit of zero. */
        realizedPnlHome: realized,
        costOfSaleHome,
        /* Fees are revenue and realized P&L is margin; the desk's take is
           both, and it is null unless at least one of them exists. */
        earningsHome:
          fees === null && realized === null
            ? null
            : money(new Decimal(fees ?? 0).add(realized ?? 0)),
        /* How many of the posted deals carry a cost basis. Below `posted`,
           somebody is looking at a partial earnings figure and deserves to
           be told so on the screen rather than in a support ticket. */
        pricedDeals: Number(row.priced),
        firstPostedAt: row.first_at ? new Date(row.first_at).toISOString() : null,
        lastPostedAt: row.last_at ? new Date(row.last_at).toISOString() : null,
        byActor: actorRows.map((item) => {
          const actorFees = item.fees_home == null ? null : money(item.fees_home);
          const actorRealized =
            item.realized_home == null ? null : money(item.realized_home);
          return {
            actorId: String(item.actor_id),
            deals: Number(item.deals),
            volumeHome: item.volume_home == null ? null : money(item.volume_home),
            feesHome: actorFees,
            realizedPnlHome: actorRealized,
            earningsHome:
              actorFees === null && actorRealized === null
                ? null
                : money(new Decimal(actorFees ?? 0).add(actorRealized ?? 0)),
            pricedDeals: Number(item.priced),
          };
        }),
        byCurrency: currencyRows.map((item) => ({
          currency: String(item.currency).trim(),
          deals: Number(item.deals),
          sold: money(item.sold ?? 0),
          realizedPnlHome:
            item.realized_home == null ? null : money(item.realized_home),
          pricedDeals: Number(item.priced),
        })),
        movement: movementRows,
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * What this branch is holding, and what it cost.
   *
   * The drawer and the strong room are read as two separate boxes and
   * reported as two, because they carry separate averages and a float
   * between them is a real movement of specific cash. The totals are the
   * sum of what is actually there.
   *
   * `unrealizedPnlHome` is market value minus cost basis, and it is null
   * unless BOTH are known for the WHOLE quantity. The Vault used to show
   * "+$4,813.65 unrealized" over currencies whose `avg_cost` is NULL on
   * this server — a P&L tile presenting an invented basis as fact, which
   * is the single most expensive kind of wrong a treasury screen can be.
   */
  async position(actor: LedgerActor) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const role = await authorizeLedgerActor(client, actor, "ledger:view");
      const home = (await resolvePack(client, actor.legalEntityId)).homeCurrency;

      const till = await client.query(
        `SELECT currency,available_amount,avg_cost
           FROM ledger_till_balances
          WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3
            AND workspace_id=$4 AND till_id=$5
          ORDER BY currency`,
        tillScope(actor),
      );
      const vault = await client.query(
        `SELECT currency,available_amount,avg_cost
           FROM ledger_vault_balances
          WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3
          ORDER BY currency`,
        [actor.tenantId, actor.legalEntityId, actor.branchId],
      );
      /* The desk's own published board — the only price on this server
         anybody stood behind. `units_per_cad` is what it says, so the home
         value of one unit is its reciprocal, and ONLY while the home
         currency is the Canadian dollar: a rate quoted against somebody
         else's money is not a valuation. A London entity gets nulls here
         and its screens say the market value is unknown, which is true.
         Same reasoning as boardUnitCostHome in vault-control.ts. */
      const rates = await client.query(
        `SELECT DISTINCT ON (currency) currency,units_per_cad
           FROM ledger_rates
          WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3
          ORDER BY currency,workspace_id`,
        [actor.tenantId, actor.legalEntityId, actor.branchId],
      );
      /* The board the branch last published from Rates (rate_boards).
         Its mids are home currency per one unit, the board convention.
         ledger_rates above is filled when a desk is set up and copied to
         new tills; a currency the shop added to its board afterwards was
         never in it, so the Vault, Cost & stock and the Dashboard said
         "no board rate published" for currencies the branch quotes every
         day (staging walk, 12 Dec). A board row answers only where
         ledger_rates has none, so no figure that was already shown moves,
         and only a row the board shows, because a hidden row is not a
         rate anybody published. */
      const board = await client.query(
        `SELECT board_rows
           FROM rate_boards
          WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3
          ORDER BY published_at DESC
          LIMIT 1`,
        [actor.tenantId, actor.legalEntityId, actor.branchId],
      );
      await client.query("COMMIT");

      type Box = { quantity: Decimal; avgCost: Decimal | null };
      const boxes = new Map<string, { till: Box | null; vault: Box | null }>();
      const put = (
        side: "till" | "vault",
        rows: { currency: string; available_amount: string; avg_cost: string | null }[],
      ) => {
        for (const item of rows) {
          const currency = String(item.currency).trim();
          const entry = boxes.get(currency) ?? { till: null, vault: null };
          entry[side] = {
            quantity: new Decimal(item.available_amount),
            avgCost: item.avg_cost == null ? null : new Decimal(item.avg_cost),
          };
          boxes.set(currency, entry);
        }
      };
      put("till", till.rows);
      put("vault", vault.rows);

      const unitHome = new Map<string, Decimal>();
      if (home === "CAD") {
        for (const item of rates.rows) {
          const perCad = new Decimal(item.units_per_cad);
          if (perCad.gt(0)) {
            unitHome.set(String(item.currency).trim(), new Decimal(1).div(perCad));
          }
        }
        const rows = (board.rows[0]?.board_rows ?? {}) as Record<string, { mid?: unknown; show?: boolean } | null>;
        for (const [code, row] of Object.entries(rows)) {
          const currency = String(code).trim();
          if (!row || row.show === false || unitHome.has(currency)) continue;
          let mid: Decimal;
          try {
            mid = new Decimal(row.mid as Decimal.Value);
          } catch {
            continue;
          }
          if (mid.isFinite() && mid.gt(0)) unitHome.set(currency, mid);
        }
      }

      /* One box, valued. Done here rather than on the screen so the rule
         about what may be shown lives in exactly one place: the Vault
         wants the safe's own figures, the Cash Drawer wants the drawer's,
         and if each of them multiplied a quantity by an average for
         itself there would be three answers to "what is the basis" again. */
      const value = (box: Box | null, isHome: boolean, unit: Decimal | null) => {
        if (!box) return null;
        /* How much of this box the ledger cannot price. A positive balance
           with no average has none of it priced; the home currency is
           priced at one by definition. The basis is reported only when
           that figure is nil, because a total silently covering three
           quarters of the stock is exactly the figure that got shown as
           fact. */
        const unpriced =
          !isHome && box.avgCost === null && box.quantity.gt(0)
            ? box.quantity
            : new Decimal(0);
        const basis = isHome
          ? box.quantity
          : unpriced.gt(0)
            ? null
            : box.quantity.mul(box.avgCost ?? 0);
        const marketValue = unit === null ? null : box.quantity.mul(unit);
        return {
          quantity: money(box.quantity),
          avgCost:
            isHome || box.avgCost === null
              ? null
              : box.avgCost.toFixed(COST_PLACES),
          unpricedQuantity: money(unpriced),
          costBasisHome: basis === null ? null : money(basis),
          marketValueHome: marketValue === null ? null : money(marketValue),
          unrealizedPnlHome:
            isHome || basis === null || marketValue === null
              ? null
              : money(marketValue.minus(basis)),
        };
      };

      const currencies = [...boxes.keys()].sort().map((currency) => {
        const entry = boxes.get(currency)!;
        const sides = [entry.till, entry.vault].filter(Boolean) as Box[];
        const quantity = sides.reduce(
          (total, box) => total.add(box.quantity),
          new Decimal(0),
        );
        /* The home currency's cost is one by definition — it is the unit
           everything else is measured in — so it never carries an average
           and never shows an unrealized gain against itself. */
        const isHome = currency === home;
        const unpriced = sides.reduce(
          (total, box) =>
            !isHome && box.avgCost === null && box.quantity.gt(0)
              ? total.add(box.quantity)
              : total,
          new Decimal(0),
        );
        const basis = isHome
          ? quantity
          : unpriced.gt(0)
            ? null
            : sides.reduce(
                (total, box) =>
                  total.add(box.quantity.mul(box.avgCost ?? 0)),
                new Decimal(0),
              );
        const unit = isHome ? new Decimal(1) : (unitHome.get(currency) ?? null);
        const marketValue = unit === null ? null : quantity.mul(unit);
        return {
          currency,
          quantity: money(quantity),
          till: value(entry.till, isHome, unit),
          vault: value(entry.vault, isHome, unit),
          unpricedQuantity: money(unpriced),
          costBasisHome: basis === null ? null : money(basis),
          /* What one unit cost, till and vault together, so a screen shows
             it rather than dividing two figures itself. Null for the home
             currency, for a holding with no basis, and for nothing held. */
          avgCostHome: isHome || basis === null || quantity.lte(0) ? null : basis.div(quantity).toFixed(COST_PLACES),
          marketUnitHome: unit === null ? null : unit.toFixed(COST_PLACES),
          marketValueHome: marketValue === null ? null : money(marketValue),
          unrealizedPnlHome:
            isHome || basis === null || marketValue === null
              ? null
              : money(marketValue.minus(basis)),
        };
      });

      const knownValue = currencies.filter((item) => item.marketValueHome !== null);
      const knownBasis = currencies.filter((item) => item.costBasisHome !== null);
      /* A box's own headline. Same rule as the branch total below: a sum
         is only offered when every row it covers has a figure, so the
         Vault's "Total on hand" cannot quietly omit the two currencies
         whose rate the branch has never published. */
      const boxTotals = (side: "till" | "vault") => {
        const held = currencies
          .map((item) => item[side])
          .filter(Boolean) as NonNullable<(typeof currencies)[number]["till"]>[];
        const sum = (
          pick: (row: (typeof held)[number]) => string | null,
        ) =>
          held.length && held.every((row) => pick(row) !== null)
            ? money(
                held.reduce((total, row) => total.add(pick(row)!), new Decimal(0)),
              )
            : null;
        return {
          currencies: held.length,
          marketValueHome: sum((row) => row.marketValueHome),
          costBasisHome: sum((row) => row.costBasisHome),
          unrealizedPnlHome:
            held.length &&
            held.every(
              (row) =>
                row.marketValueHome !== null && row.costBasisHome !== null,
            )
              ? money(
                  held.reduce(
                    (total, row) =>
                      total
                        .add(row.marketValueHome!)
                        .minus(row.costBasisHome!),
                    new Decimal(0),
                  ),
                )
              : null,
        };
      };
      return redactDeskEarnings(role, {
        homeCurrency: home,
        branchId: actor.branchId,
        tillId: actor.tillId,
        /* "Tracked" is the difference between a box that holds nothing and
           a box nobody has told the ledger about. They are not the same
           state and must never render the same. */
        tillTracked: till.rows.length > 0,
        vaultTracked: vault.rows.length > 0,
        currencies,
        tillTotals: boxTotals("till"),
        vaultTotals: boxTotals("vault"),
        /* A total is only a total if it covers everything. Where any held
           currency has no market value, the sum of the rest is not "the
           value of the desk's cash" and is not offered as one. */
        marketValueHome:
          knownValue.length === currencies.length && currencies.length
            ? money(
                currencies.reduce(
                  (total, item) => total.add(item.marketValueHome!),
                  new Decimal(0),
                ),
              )
            : null,
        costBasisHome:
          knownBasis.length === currencies.length && currencies.length
            ? money(
                currencies.reduce(
                  (total, item) => total.add(item.costBasisHome!),
                  new Decimal(0),
                ),
              )
            : null,
        /* What selling everything held at the market would make, from the
           server: the market value less the basis, only when both are
           known for every currency held (so the `!` below never meets a
           null). */
        unrealizedPnlHome:
          knownValue.length === currencies.length && knownBasis.length === currencies.length && currencies.length
            ? money(
                currencies.reduce(
                  (total, item) => total.add(item.marketValueHome!).minus(item.costBasisHome!),
                  new Decimal(0),
                ),
              )
            : null,
        /* Which currencies the totals above would have had to guess at.
           Named rather than counted, so the screen can say WHICH row is
           the reason the headline reads "—". */
        unvaluedCurrencies: currencies
          .filter((item) => item.marketValueHome === null)
          .map((item) => item.currency),
        unpricedCurrencies: currencies
          .filter((item) => item.costBasisHome === null)
          .map((item) => item.currency),
      });
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  /**
   * The rules this desk trades under, as the book holds them.
   *
   * The browser has been carrying `const THRESHOLD = 10000` in Canadian
   * dollars since the first commit, and flagging reportable deals at that
   * number on two screens while Compliance flagged at the owner's setting
   * on three others — the same desk, two different lines. There is one
   * answer to "what is the reporting threshold here", it belongs to the
   * jurisdiction pack, and this is where a client asks for it.
   */
  async jurisdiction(actor: LedgerActor) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await authorizeLedgerActor(client, actor, "ledger:view");
      const pack = await resolvePack(client, actor.legalEntityId);
      /* No pack: do not look up Canada's forms under an empty id. */
      const reports = pack.available
        ? await client.query(
            `SELECT DISTINCT ON (code)
                    code, name, kind, trigger_threshold, trigger_currency,
                    aggregation_hours, filing_format, fields, format_rules, version,
                    deadline_value, deadline_unit, window_kind, window_days,
                    comparator, direction, threshold_currency, cash_only,
                    aggregate_all_amounts, aggregation_axes
               FROM jurisdiction_reports
              WHERE pack_id=$1
              ORDER BY code, version DESC`,
            [pack.packId],
          )
        : { rows: [] as Record<string, unknown>[] };
      const idLines = pack.available
        ? await loadIdLines(client, pack.packId)
        : { rows: [] as Record<string, unknown>[] };
      /* THE FORMS THIS DESK HAS TO FILE, AND WHERE THEY GO.
         `jurisdiction_reports` has carried this since migration 012 and
         nothing served it, so the filing worksheet went on printing "FWR"
         — the name of Canada's portal — as the place a Dubai desk pastes
         its goAML report, and "7-digit FINTRAC ID" as the hint on a field
         a London desk fills with something else entirely.
         `filingFormat` is the regulator's own words for how the completed
         report is submitted, and it is null when the pack does not say. A
         screen with no filing format names no portal; naming the wrong
         country's is how this went wrong. Highest version of each code
         wins, for the same reason report-filings.ts resolves that way: a
         revised form is a new version, not a restatement. */
      /* What this desk may hold, and how many decimal places each of
         those has. The browser had its own copy of this — a literal
         `LEDGER_CCYS = ['CAD','USD','EUR','GBP']` in os-src/cdos-os.jsx
         which it checked BEFORE calling the server, so a desk holding
         pesos was told "PHP is not carried by the server ledger yet" by
         its own screen. One book, one answer: the ledger says what it
         carries and the screen renders it. See ./currencies.ts. */
      const desk = await resolveDeskCurrencies(client, {
        legalEntityId: actor.legalEntityId,
        branchId: actor.branchId,
        homeCurrency: pack.homeCurrency,
      });
      await client.query("COMMIT");
      return {
        pack,
        currencies: {
          home: desk.home,
          /* null means the owner has stated no set, which is not the
             same as an empty one: nothing is restricted. A screen shows
             `suggested` either way and only calls a currency refused
             when `stated` exists and excludes it. */
          stated: desk.stated,
          suggested: desk.suggested,
          /* Only the exceptions travel. Two is the rule, and sending
             every code's 2 would invite a client to treat the list as
             the set of currencies that exist. */
          minorUnits: Object.fromEntries(
            desk.suggested
              .map((code) => [code, minorUnits(code)] as const)
              .filter(([, places]) => places !== LEDGER_SCALE),
          ),
          /* The same exception table quote and booking round with.
             Absent means two places. Not minorUnits: that list is only
             the codes this desk was asked about. */
          scales: isoMinorUnits(),
        },
        /* A country pack is usually silent. The 2027 EU pack says so
           until the date the regulation applies. The baseline and the
           missing-pack sentences are unchanged. */
        notice: pack.baseline
          ? BASELINE_NOTICE
          : pack.available
            ? pack.packId === EU_AMLR_PACK_ID
              ? euAmlrNotice(await loadEuAppliesFrom(client, pack.packId))
              : null
            : RULES_UNAVAILABLE_NOTICE,
        idThresholds: idLines.rows.map((row) =>
          idLineFromRow(row as Record<string, unknown>),
        ),
        reports: reports.rows.map((row) => ({
          code: String(row.code),
          name: String(row.name),
          kind: String(row.kind),
          triggerThreshold:
            row.trigger_threshold == null ? null : money(row.trigger_threshold),
          triggerCurrency:
            row.trigger_currency == null
              ? null
              : String(row.trigger_currency).trim().toUpperCase(),
          aggregationHours:
            row.aggregation_hours == null ? null : Number(row.aggregation_hours),
          filingFormat: row.filing_format == null ? null : String(row.filing_format),
          ...reportRuleFields(row as Record<string, unknown>),
          /* Seeded EMPTY on purpose for every pack — migration 012 says
             why, and it is worth restating where a client can see it: a
             transcribed form is somebody else's paperwork and a guessed
             one looks official while being wrong. An empty list means
             "not transcribed yet", and a screen must render that as a
             gap rather than as a form with no fields. */
          fields: Array.isArray(row.fields) ? row.fields : [],
          formatRules:
            row.format_rules && typeof row.format_rules === "object"
              ? row.format_rules
              : {},
        })),
      };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}
