/* ============================================================
   What a Canadian deal is worth for the dollar lines (CD-146,
   GitHub #631).

   PCMLTFR s.125: an amount in a foreign currency is converted at the
   Bank of Canada's published rate, or, when the bank publishes none
   for that currency, at the rate the business would use in the
   ordinary course. The 3,000 identification line, the 10,000 report
   line and the large-cash 24-hour total are measured in that figure.
   The identification line tests both legs of the exchange. The
   24-hour total is cash the desk received.

   THE DEAL'S PRICE IS NOT TOUCHED. What the customer is paid, the
   spread and the cost basis stay at the board rate. This figure is
   used for the lines, stored as cash_in_home, and nothing else.

   Virtual currency is never converted here. The Bank does not
   publish those rates. virtualCurrencyLine uses the shop's own rate.

   If the Bank of Canada rate for this currency is unavailable or stale, the shop's board mid is used. If the Bank of Canada no longer publishes this currency, the shop's board mid is used, as the ordinary course rate.

   That is the owner's rule. A failed or late pull uses the board mid,
   not the higher of the two rates. LATE_BOC_POLICY is set to "board".

   Money is Decimal. A float never enters this file.
   ============================================================ */
import Decimal from "decimal.js";
import type pg from "pg";
import { civilTodayInZone } from "../civil-date.js";
import { bocHomePerUnit, type BocRead } from "./boc-daily.js";
import type { ComplianceRateSource } from "./compliance-gate.js";
import type { JurisdictionPack } from "./jurisdiction.js";
import { applyLateBocPolicy, LATE_BOC_POLICY, type LateBocPolicy } from "../rates/boc-policy.js";
import { BOC_ZONE } from "../rates/boc-calendar.js";

export type CanadaReason = "dropped" | "never_published" | "no_data_loaded";

export type CanadaThresholdValue = {
  /** Home value of this leg at the rate used for the lines. Null only when nothing could price it. */
  home: Decimal | null;
  /** Home value used for the identification prompt. */
  idHome: Decimal | null;
  /** Dollars per 1 unit, as used. */
  rate: Decimal | null;
  /** The date of the rate used. The Bank's date, or the deal's Toronto date when the board was used. Never the Bank's date beside a board rate. */
  rateDate: string | null;
  rateAt: Date | null;
  /** Null when the customer paid or received dollars and nothing was converted. */
  source: ComplianceRateSource | null;
  stale: boolean;
  reason: CanadaReason | null;
  overEveryLine: boolean;
  /** True when the stored value is a Bank of Canada rate that is in effect. */
  bocInEffect: boolean;
  bocRate: Decimal | null;
  bocDate: string | null;
  bocHome: Decimal | null;
  boardRate: Decimal | null;
  boardDate: string | null;
  boardHome: Decimal | null;
};

export type CanadaExchangeLines = {
  incoming: CanadaThresholdValue;
  outgoing: CanadaThresholdValue;
  /** Cash the desk received, for the report and the 24-hour total. */
  cashInHome: Decimal | null;
  /** The higher leg, for the identification line. */
  idHome: Decimal;
  /** The conversion stored on the deal. */
  recorded: CanadaThresholdValue;
  /** A late Bank figure would cross the report line and the board would not, or the board crosses it and a Bank rate in effect would not. */
  review: boolean;
};

const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

function blank(): Pick<CanadaThresholdValue, "bocRate" | "bocDate" | "bocHome" | "boardRate" | "boardDate" | "boardHome"> {
  return { bocRate: null, bocDate: null, bocHome: null, boardRate: null, boardDate: null, boardHome: null };
}

export function isCanadaPack(pack: JurisdictionPack): boolean {
  return !pack.baseline && pack.packId.startsWith("pack-ca-") && pack.homeCurrency.trim().toUpperCase() === "CAD";
}

/** Above any line a desk or a pack can state. Used only to ask the checks
    the question "and if it were over every line?". Never stored. */
export const OVER_EVERY_LINE = new Decimal("1e15");

function cadLeg(amount: Decimal): CanadaThresholdValue {
  const home = cents(amount);
  return {
    home, idHome: home, rate: new Decimal(1), rateDate: null, rateAt: null,
    source: null, stale: false, reason: null, overEveryLine: false, bocInEffect: false,
    ...blank(),
  };
}

/* Virtual currency never uses the Bank of Canada. FINTRAC: the Bank
   does not publish those rates, so the shop's own rate is the rate. */
export function virtualCurrencyLine(amount: Decimal, shopRate: Decimal): CanadaThresholdValue {
  const rate = shopRate.gt(0) ? shopRate : null;
  const home = rate ? cents(amount.mul(rate)) : null;
  return {
    home, idHome: home, rate, rateDate: null, rateAt: null,
    source: rate ? "shop_vc_rate" : "none", stale: false, reason: null,
    overEveryLine: !rate, bocInEffect: false, ...blank(),
  };
}

export function decideCanadaThreshold(
  amount: Decimal,
  currency: string,
  boc: { rate: Decimal; rateDate: string; rateAt: Date | null; late: boolean; dropped?: boolean } | null,
  boardMid: Decimal | null,
  opts: {
    boardDate?: string | null;
    unavailable?: "never_published" | "no_data_loaded" | null;
    policy?: LateBocPolicy;
    at?: Date | null;
  } = {},
): CanadaThresholdValue {
  if (currency.trim().toUpperCase() === "CAD") return cadLeg(amount);
  const board = boardMid && boardMid.isFinite() && boardMid.gt(0) ? boardMid : null;
  const boardDate = opts.boardDate ?? (opts.at ? civilTodayInZone(opts.at, BOC_ZONE) : null);
  const boardHome = board ? cents(amount.mul(board)) : null;
  const boardFields = { boardRate: board, boardDate: board ? boardDate : null, boardHome };
  const unavailable = (): CanadaThresholdValue => {
    if (board && boardHome) {
      const reason: CanadaReason = opts.unavailable === "no_data_loaded" ? "no_data_loaded" : "never_published";
      return {
        home: boardHome, idHome: boardHome, rate: board, rateDate: boardDate, rateAt: opts.at ?? null,
        source: "no_boc", stale: false, reason, overEveryLine: false, bocInEffect: false,
        bocRate: null, bocDate: null, bocHome: null, ...boardFields,
      };
    }
    return {
      home: null, idHome: null, rate: null, rateDate: null, rateAt: null,
      source: "none", stale: false, reason: opts.unavailable ?? "no_data_loaded",
      overEveryLine: true, bocInEffect: false, ...blank(),
    };
  };
  if (!boc || boc.dropped) {
    if (boc?.dropped) {
      const remembered = boc.rate.gt(0) && boc.rateDate ? boc : null;
      const old = remembered
        ? { bocRate: remembered.rate, bocDate: remembered.rateDate, bocHome: cents(amount.mul(remembered.rate)) }
        : { bocRate: null, bocDate: null, bocHome: null };
      if (board && boardHome) {
        return {
          home: boardHome, idHome: boardHome, rate: board, rateDate: boardDate, rateAt: opts.at ?? null,
          source: "no_boc", stale: false, reason: "dropped", overEveryLine: false, bocInEffect: false,
          ...old, ...boardFields,
        };
      }
      return {
        home: null, idHome: null, rate: null, rateDate: null, rateAt: null,
        source: "none", stale: false, reason: "dropped", overEveryLine: true, bocInEffect: false,
        ...old, boardRate: null, boardDate: null, boardHome: null,
      };
    }
    return unavailable();
  }
  const bocHome = cents(amount.mul(boc.rate));
  if (!boc.late) {
    return {
      home: bocHome, idHome: bocHome, rate: boc.rate, rateDate: boc.rateDate, rateAt: boc.rateAt,
      source: "boc", stale: false, reason: null, overEveryLine: false, bocInEffect: true,
      bocRate: boc.rate, bocDate: boc.rateDate, bocHome, ...boardFields,
    };
  }
  const choice = applyLateBocPolicy({
    bocRate: boc.rate, bocDate: boc.rateDate, bocHome,
    boardRate: board, boardDate: board ? boardDate : null, boardHome,
  }, opts.policy ?? LATE_BOC_POLICY);
  return {
    home: choice.usedHome, idHome: choice.idHome, rate: choice.usedRate, rateDate: choice.usedDate,
    rateAt: choice.usesBoc ? boc.rateAt : opts.at ?? null,
    source: "boc_late", stale: true, reason: null, overEveryLine: false, bocInEffect: choice.usesBoc,
    bocRate: boc.rate, bocDate: boc.rateDate, bocHome, ...boardFields,
  };
}

function fromRead(read: BocRead | null): {
  boc: { rate: Decimal; rateDate: string; rateAt: Date | null; late: boolean; dropped?: boolean } | null;
  unavailable: "never_published" | "no_data_loaded" | null;
} {
  if (!read || read.status === "no_data") return { boc: null, unavailable: "no_data_loaded" };
  if (read.status === "never_published") return { boc: null, unavailable: "never_published" };
  if (read.status === "dropped") {
    return { boc: { rate: new Decimal(0), rateDate: "", rateAt: null, late: false, dropped: true }, unavailable: null };
  }
  if (!read.rate || !read.rateDate) return { boc: null, unavailable: "no_data_loaded" };
  return { boc: { rate: read.rate, rateDate: read.rateDate, rateAt: read.rateAt, late: read.late }, unavailable: null };
}

export async function canadaThresholdValue(
  client: pg.PoolClient,
  pack: JurisdictionPack,
  received: { currency: string; amount: Decimal; boardMid: Decimal | null; at?: Date },
): Promise<CanadaThresholdValue | null> {
  if (!isCanadaPack(pack)) return null;
  const at = received.at ?? new Date();
  const currency = received.currency.trim().toUpperCase();
  if (currency === "CAD") return decideCanadaThreshold(received.amount, currency, null, null, { at });
  const boardDate = civilTodayInZone(at, BOC_ZONE);
  const read = await bocHomePerUnit(client, currency, pack.homeCurrency, at);
  if (read?.status === "dropped") {
    const old = await lastStoredRate(client, currency, at);
    return decideCanadaThreshold(received.amount, currency, {
      rate: old?.rate ?? new Decimal(0),
      rateDate: old?.rateDate ?? "",
      rateAt: old?.rateAt ?? null,
      late: false,
      dropped: true,
    }, received.boardMid, { boardDate, at });
  }
  const mapped = fromRead(read);
  return decideCanadaThreshold(received.amount, currency, mapped.boc, received.boardMid, {
    boardDate, unavailable: mapped.unavailable, at,
  });
}

async function lastStoredRate(
  client: pg.PoolClient,
  currency: string,
  dealTime: Date,
): Promise<{ rate: Decimal; rateDate: string; rateAt: Date | null } | null> {
  try {
    const found = await client.query(
      `SELECT rate_date::text AS rate_date, cad_per_unit, fetched_at
         FROM boc_daily_rates
        WHERE currency = $1
          AND (rate_date + time '16:30') AT TIME ZONE 'America/Toronto' <= $2::timestamptz
        ORDER BY rate_date DESC
        LIMIT 1`,
      [currency, dealTime],
    );
    const row = found.rows[0] as { rate_date?: string; cad_per_unit?: unknown; fetched_at?: unknown } | undefined;
    if (!row?.cad_per_unit || !row.rate_date) return null;
    const rate = new Decimal(String(row.cad_per_unit));
    if (!rate.isFinite() || !rate.gt(0)) return null;
    const rateAt = row.fetched_at instanceof Date ? row.fetched_at : new Date(String(row.fetched_at ?? ""));
    return { rate, rateDate: String(row.rate_date).slice(0, 10), rateAt: Number.isNaN(rateAt.getTime()) ? null : rateAt };
  } catch (error) {
    if ((error as { code?: string }).code === "42P01") return null;
    throw error;
  }
}

/** True when the two valuations disagree about the report line. A late
    Bank of Canada figure that would cross it, while the board would not,
    is the case the lines themselves do not catch, because a late pull
    uses the board. */
export function needsThresholdReview(recorded: CanadaThresholdValue, line: Decimal | null): boolean {
  if (!line || !line.gt(0) || !recorded.boardHome || !recorded.bocHome) return false;
  const lateWouldCross = recorded.stale && recorded.bocHome.gte(line) && recorded.boardHome.lt(line);
  const boardCrosses = recorded.bocInEffect && recorded.boardHome.gte(line) && recorded.bocHome.lt(line);
  return lateWouldCross || boardCrosses;
}

function higher(left: Decimal | null, right: Decimal | null): Decimal {
  if (left && right) return left.gte(right) ? left : right;
  return left ?? right ?? OVER_EVERY_LINE;
}

export async function canadaExchangeLines(
  client: pg.PoolClient,
  pack: JurisdictionPack,
  deal: {
    at: Date;
    from: { currency: string; amount: Decimal; boardMid: Decimal | null };
    to: { currency: string; amount: Decimal; boardMid: Decimal | null };
    reportLine: Decimal | null;
  },
): Promise<CanadaExchangeLines | null> {
  if (!isCanadaPack(pack)) return null;
  const incoming = await canadaThresholdValue(client, pack, { ...deal.from, at: deal.at });
  const outgoing = await canadaThresholdValue(client, pack, { ...deal.to, at: deal.at });
  if (!incoming || !outgoing) return null;
  const home = pack.homeCurrency.trim().toUpperCase();
  const fromCode = deal.from.currency.trim().toUpperCase();
  const recorded = fromCode !== home ? incoming : outgoing;
  const eitherMissing = incoming.overEveryLine || outgoing.overEveryLine;
  const idHome = eitherMissing ? OVER_EVERY_LINE : higher(incoming.idHome, outgoing.idHome);
  const cashInHome = incoming.home;
  const line = deal.reportLine && deal.reportLine.gt(0) ? deal.reportLine : null;
  const review = needsThresholdReview(recorded, line);
  return { incoming, outgoing, cashInHome, idHome, recorded, review };
}
