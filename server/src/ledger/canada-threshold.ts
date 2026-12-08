/* ============================================================
   What a Canadian deal is worth for the dollar lines (CD-146,
   GitHub #631).

   PCMLTFR s.125: an amount in a foreign currency is converted at the
   Bank of Canada's published rate, or, when the bank publishes none
   for that currency, at the rate the business would use in the
   ordinary course. The 3,000 identification line, the 10,000 report
   line and the 24-hour total are all measured in that figure.

   Until now they were measured at the shop's own board mid. A board
   mid 2% under the bank's rate values USD worth CAD 3,050 at CAD
   2,989, and nobody is asked for identification.

   THE DEAL'S PRICE IS NOT TOUCHED. What the customer is paid, the
   spread and the cost basis stay at the board rate. This figure is
   used for the lines, stored as cash_in_home, and nothing else.

   THE RULES (Compliance, 3 Nov 2026; not a legal sign-off)
   1. The customer paid in dollars: the amount is the amount.
   2. The bank's latest published rate for the currency is the rate in
      effect. It is stale only when older than the last business day.
   3. The bank publishes no rate for the currency: the board mid, with
      the source saying so.
   4. Neither exists: the deal is over every line.

   ONE THING NOT YET RULED (the ticket's note of 21 Nov)
   A stale rate can mean the bank's feed is late for a currency it
   still covers, or that the bank stopped publishing the currency
   months ago and the row on file is the last one. The first is rule
   2 and the second is closer to rule 3, and nothing on file tells
   them apart. Until Compliance rules, a stale rate is valued both
   ways and the HIGHER figure is used. Whichever reading is right,
   the deal was not valued under it. The stored source says which
   rate that was, and the stale flag is set either way.

   Money is Decimal. A float never enters this file.
   ============================================================ */
import Decimal from "decimal.js";
import type pg from "pg";
import { bocHomePerUnit } from "./boc-daily.js";
import type { ComplianceRateSource } from "./compliance-gate.js";
import type { JurisdictionPack } from "./jurisdiction.js";

export type CanadaThresholdValue = {
  /** Home value of the cash received, for the lines. Null only when the deal is over every line. */
  home: Decimal | null;
  /** Dollars per 1 unit of the currency received, as used. Null when none was. */
  rate: Decimal | null;
  /** The bank's own date for its rate, YYYY-MM-DD. Null when the board mid was used. */
  rateDate: string | null;
  /** When the bank's rate was stored. Null when the board mid was used. */
  rateAt: Date | null;
  /** Null when the customer paid in dollars and nothing was converted. */
  source: ComplianceRateSource | null;
  stale: boolean;
  overEveryLine: boolean;
};

/* A seeded Canadian pack on a dollar book. The international baseline
   on a dollar book is not Canada and keeps its own converter. */
export function isCanadaPack(pack: JurisdictionPack): boolean {
  return !pack.baseline && pack.packId.startsWith("pack-ca-") && pack.homeCurrency.trim().toUpperCase() === "CAD";
}

const cents = (value: Decimal) => value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

/* The decision, with no database. `boc` is the bank's latest row for
   the currency or null. `boardMid` is dollars per 1 unit on the shop's
   board, or null when the board has none. */
export function decideCanadaThreshold(
  amount: Decimal,
  currency: string,
  boc: { rate: Decimal; rateDate: string; rateAt: Date | null; stale: boolean } | null,
  boardMid: Decimal | null,
): CanadaThresholdValue {
  if (currency.trim().toUpperCase() === "CAD") {
    return { home: cents(amount), rate: new Decimal(1), rateDate: null, rateAt: null, source: null, stale: false, overEveryLine: false };
  }
  const board = boardMid && boardMid.isFinite() && boardMid.gt(0) ? boardMid : null;
  if (boc && !boc.stale) {
    return { home: cents(amount.mul(boc.rate)), rate: boc.rate, rateDate: boc.rateDate, rateAt: boc.rateAt, source: "boc_daily", stale: false, overEveryLine: false };
  }
  if (boc && boc.stale) {
    /* Not yet ruled. The higher of the two figures. */
    if (board && board.gt(boc.rate)) {
      return { home: cents(amount.mul(board)), rate: board, rateDate: boc.rateDate, rateAt: boc.rateAt, source: "board_stale", stale: true, overEveryLine: false };
    }
    return { home: cents(amount.mul(boc.rate)), rate: boc.rate, rateDate: boc.rateDate, rateAt: boc.rateAt, source: "boc_daily", stale: true, overEveryLine: false };
  }
  if (board) {
    return { home: cents(amount.mul(board)), rate: board, rateDate: null, rateAt: null, source: "board_no_boc", stale: false, overEveryLine: false };
  }
  return { home: null, rate: null, rateDate: null, rateAt: null, source: "none", stale: false, overEveryLine: true };
}

/* The value of the cash a customer handed over, for a Canadian desk.
   Null when this is not a Canadian pack: every other pack keeps the
   converter it already had. */
export async function canadaThresholdValue(
  client: pg.PoolClient,
  pack: JurisdictionPack,
  received: { currency: string; amount: Decimal; boardMid: Decimal | null },
): Promise<CanadaThresholdValue | null> {
  if (!isCanadaPack(pack)) return null;
  const currency = received.currency.trim().toUpperCase();
  if (currency === "CAD") return decideCanadaThreshold(received.amount, currency, null, null);
  const boc = await bocHomePerUnit(client, currency, pack.homeCurrency);
  return decideCanadaThreshold(received.amount, currency, boc, received.boardMid);
}

/* Above any line a desk or a pack can state. Used only to ask the
   checks the question "and if it were over every line?". Never stored. */
export const OVER_EVERY_LINE = new Decimal("1e15");
