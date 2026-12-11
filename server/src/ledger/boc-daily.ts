/* The Bank of Canada's daily rate for a currency, as the gate reads it
   (CD-146, GitHub #631).

   The rate in effect is the latest one whose publication time (that
   date at 16:30 America/Toronto) is at or before the deal's own time.
   It is late when it is 6 or more calendar days old, or when the last
   pull failed. A weekend or a bank holiday is not late: the longest
   ordinary gap is 5 days.

   RUB, SAR and VND are dropped after the Bank's last date, and so is
   a series the last pull found 6 or more days behind the newest date
   in that pull. A newer observation clears that. A book not kept in
   dollars has no Bank of Canada rate. The dollar itself is one.
   Nothing here reads market_rates, which is the board. */
import Decimal from "decimal.js";
import type pg from "pg";
import { bocExplicitlyDropped, bocRateIsStale } from "../rates/boc-calendar.js";

export type BocStatus = "rate" | "dropped" | "never_published" | "no_data";

export type BocRead = {
  status: BocStatus;
  /** Set when status is "rate". */
  rate: Decimal | null;
  rateDate: string | null;
  rateAt: Date | null;
  /** The feed is old, or the last pull failed. Never set on a dropped series. */
  late: boolean;
};

function missingTable(error: unknown): boolean {
  return (error as { code?: string }).code === "42P01";
}

const EMPTY: BocRead = { status: "no_data", rate: null, rateDate: null, rateAt: null, late: false };

export type BocFeedView = { lastPulled: string | null; newestDate: string | null; ok: boolean | null };

/** The last pull, from the table. Null when the table is not there. */
export async function readBocFeed(pool: pg.Pool): Promise<BocFeedView | null> {
  try {
    const found = await pool.query(
      `SELECT last_fetched_at, last_ok, newest_rate_date::text AS newest FROM boc_feed WHERE id = 1`,
    );
    const row = found.rows[0] as { last_fetched_at?: Date | string | null; last_ok?: boolean | null; newest?: string | null } | undefined;
    if (!row) return { lastPulled: null, newestDate: null, ok: null };
    const pulled = row.last_fetched_at == null ? null : new Date(row.last_fetched_at);
    return {
      lastPulled: pulled && !Number.isNaN(pulled.getTime()) ? pulled.toISOString() : null,
      newestDate: row.newest ? String(row.newest).slice(0, 10) : null,
      ok: typeof row.last_ok === "boolean" ? row.last_ok : null,
    };
  } catch (error) {
    if (missingTable(error)) return null;
    throw error;
  }
}

export async function bocHomePerUnit(
  client: pg.PoolClient,
  unit: string,
  home: string,
  dealTime: Date = new Date(),
): Promise<BocRead | null> {
  const currency = unit.trim().toUpperCase();
  if (home.trim().toUpperCase() !== "CAD" || !/^[A-Z]{3}$/.test(currency)) return null;
  if (currency === "CAD") {
    return { status: "rate", rate: new Decimal(1), rateDate: null, rateAt: null, late: false };
  }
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
    let rate: Decimal | null = null;
    const rateDate = row?.rate_date ? String(row.rate_date).slice(0, 10) : null;
    if (row && row.cad_per_unit != null && row.cad_per_unit !== "") {
      try {
        const parsed = new Decimal(String(row.cad_per_unit));
        if (parsed.isFinite() && parsed.gt(0)) rate = parsed;
      } catch {
        rate = null;
      }
    }
    const usable = rate && rateDate ? { rate, rateDate } : null;

    const series = await client.query(
      `SELECT dropped, latest_rate_date::text AS latest FROM boc_series WHERE currency = $1`,
      [currency],
    );
    const mark = series.rows[0] as { dropped?: unknown; latest?: string } | undefined;
    const markedDropped = mark?.dropped === true;
    const markedLatest = mark?.latest ? String(mark.latest).slice(0, 10) : null;
    /* A newer rate than the one that was marked dropped clears the mark. */
    const feedDropped = markedDropped && (!usable || (markedLatest != null && usable.rateDate <= markedLatest));

    const feed = await client.query(`SELECT last_ok FROM boc_feed WHERE id = 1`);
    const lastOk = feed.rowCount ? (feed.rows[0] as { last_ok?: unknown }).last_ok : null;

    if (bocExplicitlyDropped(currency, usable?.rateDate ?? null) || feedDropped) {
      return { status: "dropped", rate: null, rateDate: null, rateAt: null, late: false };
    }
    if (!usable) {
      const any = await client.query(`SELECT EXISTS (SELECT 1 FROM boc_daily_rates) AS any`);
      const loaded = (any.rows[0] as { any?: unknown } | undefined)?.any === true;
      return { status: loaded ? "never_published" : "no_data", rate: null, rateDate: null, rateAt: null, late: false };
    }
    const fetched = row?.fetched_at instanceof Date ? row.fetched_at : new Date(String(row?.fetched_at ?? ""));
    return {
      status: "rate",
      rate: usable.rate,
      rateDate: usable.rateDate,
      rateAt: Number.isNaN(fetched.getTime()) ? null : fetched,
      late: bocRateIsStale(usable.rateDate, dealTime) || lastOk === false,
    };
  } catch (error) {
    if (!missingTable(error)) throw error;
    return EMPTY;
  }
}
