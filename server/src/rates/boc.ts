/* ============================================================
   The Bank of Canada's daily exchange rate (CD-146, GitHub #631).

   PCMLTFR s.125: the 3,000 and 10,000 CAD lines are measured at the
   bank's published rate, not the shop's board rate. This pulls that
   rate from the bank's Valet feed (group FX_RATES_DAILY, Canadian
   dollars per one unit, one value per business day at about 16:30 in
   Toronto) and stores it by date in boc_daily_rates. The gate reads it
   through server/src/ledger/boc-daily.ts.

   The feed answers one row per date, with a value for each series that
   has one that day: `{ observations: [{ d: "2026-11-05", FXUSDCAD:
   { v: "1.3977" }, ... }] }`. `recent=20` is the last 20 observations
   of every series, including ones the bank stopped, so a few days
   offline does not drop a business day. A series whose latest date
   is 6 or more days behind the newest date in the pull is marked
   dropped. RUB, SAR and VND are dropped from the Bank's own dates
   even when the pull is late for everyone.

   It is the shop's compliance rate, not its price. market_rates is the
   board's feed and nothing here touches it.
   ============================================================ */
import Decimal from "decimal.js";
import type pg from "pg";
import { civilTodayInZone } from "../civil-date.js";
import { bocSeriesDropped, BOC_STALE_DAYS, BOC_ZONE, calendarDaysBetween, msUntilDailyBocPull } from "./boc-calendar.js";

export const BOC_VALET_URL = "https://www.bankofcanada.ca/valet/observations/group/FX_RATES_DAILY/json?recent=20";
/* The bank publishes once a business day. Four looks a day is enough
   to have it within hours and costs the bank nothing to speak of. */
export const BOC_SYNC_MS = 6 * 60 * 60 * 1000;
const BOC_FAILURE_RETRY_MS = 30 * 60 * 1000;

export type BocRow = { rateDate: string; currency: string; cadPerUnit: string };
export type BocPull = { fetchedAt: Date; rows: BocRow[] };
export type BocPullResult = {
  ok: boolean;
  stored: number;
  detail: string;
  newestDate: string | null;
  dateGap: boolean;
};
export type BocSyncHooks = { onPull?: (result: BocPullResult) => void };

/* Live stays on the market-rate switch. Staging pulls the Bank of
   Canada rate even when that switch is off, so a desk can see the
   feed without turning the market sync on. BOC_SYNC=off stops it
   everywhere. Nothing here reads or writes a host's env file. */
export function bocSyncEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.BOC_SYNC === "off") return false;
  if (env.STAGING === "1") return true;
  return env.RATES_SYNC !== "off";
}

/* One row per date and currency from the feed's shape, in the feed's
   order. A series that is not FX<CCY>CAD, or a value that is not a
   positive number, is not a rate and is left out. */
export function parseValetDaily(body: unknown): BocRow[] {
  const observations = (body as { observations?: unknown })?.observations;
  if (!Array.isArray(observations)) return [];
  const rows: BocRow[] = [];
  for (const observation of observations) {
    if (!observation || typeof observation !== "object") continue;
    const record = observation as Record<string, unknown>;
    const rateDate = typeof record.d === "string" ? record.d : "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(rateDate)) continue;
    for (const [series, cell] of Object.entries(record)) {
      const match = /^FX([A-Z]{3})CAD$/.exec(series);
      if (!match) continue;
      const raw = (cell as { v?: unknown })?.v;
      if (typeof raw !== "string" || raw.trim() === "") continue;
      let value: Decimal;
      try {
        value = new Decimal(raw.trim());
      } catch {
        continue;
      }
      if (!value.isFinite() || !value.gt(0)) continue;
      rows.push({ rateDate, currency: match[1]!, cadPerUnit: raw.trim() });
    }
  }
  return rows;
}

export async function fetchBocDailyRates(): Promise<BocPull> {
  const res = await fetch(BOC_VALET_URL, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`Bank of Canada Valet HTTP ${res.status}`);
  const body = (await res.json()) as unknown;
  const rows = parseValetDaily(body);
  if (!rows.length) throw new Error("Bank of Canada Valet answered no rates");
  return { fetchedAt: new Date(), rows };
}

function newestDate(rows: BocRow[]): string {
  return rows.reduce((max, row) => (row.rateDate > max ? row.rateDate : max), "");
}

function dateGap(latest: string, at: Date): boolean {
  if (!latest) return false;
  return calendarDaysBetween(latest, civilTodayInZone(at, BOC_ZONE)) >= BOC_STALE_DAYS;
}

const safeDetail = (error: unknown) => {
  const text = error instanceof Error ? error.message : "unknown error";
  return text.replace(/\s+/g, " ").slice(0, 180);
};

/* Remember that the pull failed, without touching the rates on file. */
async function noteFeedFailure(pool: pg.Pool, detail: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(
      `INSERT INTO boc_feed (id, last_fetched_at, last_ok, last_error)
       VALUES (1, now(), false, $1)
       ON CONFLICT (id) DO UPDATE
         SET last_fetched_at = now(), last_ok = false, last_error = EXCLUDED.last_error`,
      [detail],
    );
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") throw error;
  } finally {
    client.release();
  }
}

/* One pull, stored. A row already on file for that date and currency is
   updated, so a second pull of the same day doubles nothing. Never
   throws: a failed pull is reported, and the rows on file stay. */
export async function syncBocDailyRates(
  pool: pg.Pool,
  fetcher: () => Promise<BocPull> = fetchBocDailyRates,
  hooks?: BocSyncHooks,
): Promise<BocPullResult> {
  try {
    const pull = await fetcher();
    const latest = newestDate(pull.rows);
    const byCurrency = new Map<string, string>();
    for (const row of pull.rows) {
      const prev = byCurrency.get(row.currency);
      if (!prev || row.rateDate > prev) byCurrency.set(row.currency, row.rateDate);
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const row of pull.rows) {
        await client.query(
          `INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit, fetched_at)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (rate_date, currency)
           DO UPDATE SET cad_per_unit = EXCLUDED.cad_per_unit, fetched_at = EXCLUDED.fetched_at`,
          [row.rateDate, row.currency, row.cadPerUnit, pull.fetchedAt],
        );
      }
      for (const [currency, rateDate] of byCurrency) {
        await client.query(
          `INSERT INTO boc_series (currency, latest_rate_date, dropped, updated_at)
           VALUES ($1, $2, $3, now())
           ON CONFLICT (currency) DO UPDATE
             SET latest_rate_date = EXCLUDED.latest_rate_date,
                 dropped = EXCLUDED.dropped,
                 updated_at = now()`,
          [currency, rateDate, bocSeriesDropped(currency, rateDate, latest)],
        );
      }
      await client.query(
        `INSERT INTO boc_feed (id, last_fetched_at, last_ok, newest_rate_date, last_error)
         VALUES (1, $1, true, $2, NULL)
         ON CONFLICT (id) DO UPDATE
           SET last_fetched_at = EXCLUDED.last_fetched_at,
               last_ok = true,
               newest_rate_date = EXCLUDED.newest_rate_date,
               last_error = NULL`,
        [pull.fetchedAt, latest || null],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    const gap = dateGap(latest, pull.fetchedAt);
    const result: BocPullResult = {
      ok: true,
      stored: pull.rows.length,
      detail: gap
        ? `${pull.rows.length} rates, newest ${latest}, which is ${BOC_STALE_DAYS} or more days old`
        : `${pull.rows.length} rates, latest ${latest}`,
      newestDate: latest || null,
      dateGap: gap,
    };
    hooks?.onPull?.(result);
    return result;
  } catch (error) {
    const detail = safeDetail(error);
    await noteFeedFailure(pool, detail).catch(() => {});
    const result: BocPullResult = { ok: false, stored: 0, detail, newestDate: null, dateGap: false };
    hooks?.onPull?.(result);
    return result;
  }
}

/* Boot, then every six hours, and once a day at 17:00 Toronto, after
   the Bank's 16:30 publication. A failed look tries again in half an
   hour rather than waiting the whole gap. */
export function startBocTimers(run: () => Promise<void>, gapMs: number = BOC_SYNC_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let daily: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const schedule = (delayMs: number) => {
    if (stopped) return;
    timer = setTimeout(() => { void tick(); }, delayMs);
    if (typeof timer.unref === "function") timer.unref();
  };
  const scheduleDaily = () => {
    if (stopped) return;
    daily = setTimeout(() => { void dailyTick(); }, msUntilDailyBocPull(new Date()));
    if (typeof daily.unref === "function") daily.unref();
  };
  const tick = async () => {
    if (stopped) return;
    let failed = false;
    try {
      await run();
    } catch {
      failed = true;
    }
    if (stopped) return;
    schedule(failed ? BOC_FAILURE_RETRY_MS : gapMs);
  };
  const dailyTick = async () => {
    if (stopped) return;
    try {
      await run();
    } catch {
      /* the six-hour timer reports the failure */
    }
    if (stopped) return;
    scheduleDaily();
  };
  void tick();
  scheduleDaily();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (daily) clearTimeout(daily);
  };
}

export function startBocSync(
  pool: pg.Pool,
  gapMs: number = BOC_SYNC_MS,
  fetcher: () => Promise<BocPull> = fetchBocDailyRates,
  hooks?: BocSyncHooks,
): () => void {
  return startBocTimers(async () => {
    const result = await syncBocDailyRates(pool, fetcher, hooks);
    console.log(`[boc-sync] ${result.ok ? "ok" : "FAILED"} - ${result.detail}`);
    if (!result.ok) throw new Error(result.detail);
  }, gapMs);
}
