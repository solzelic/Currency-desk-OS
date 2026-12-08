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
export const BOC_FETCH_TIMEOUT_MS = 15_000;
export const BOC_BODY_CAP = 2 * 1024 * 1024;
/** A rate may not move by more than this from the value already on file. */
export const BOC_MAX_MOVE = new Decimal("0.25");
const PLAIN_DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
const PULL_FAILED = "pull_failed";

export type BocRow = { rateDate: string; currency: string; cadPerUnit: string };
export type BocPull = { fetchedAt: Date; rows: BocRow[] };
export type BocPullResult = {
  ok: boolean;
  stored: number;
  detail: string;
  newestDate: string | null;
  dateGap: boolean;
  /** True only when boc_feed moved into a state the desk has not been told about. */
  alert: boolean;
};
export type BocSyncHooks = { onPull?: (result: BocPullResult) => void };

/* Off when BOC_SYNC is exactly "off", including on staging. Otherwise
   it runs only when STAGING is exactly "1" or BOC_SYNC is exactly "on".
   Live sets neither, so live does not start it. */
export function bocSyncEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.BOC_SYNC === "off") return false;
  return env.STAGING === "1" || env.BOC_SYNC === "on";
}

function realCalendarDate(iso: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

/* One row per date and currency. A blank value is not a rate. A date
   that is not a real calendar day, a date after today in Toronto, or
   a rate that is not a plain positive decimal fails the whole pull. */
export function parseValetDaily(body: unknown, today = civilTodayInZone(new Date(), BOC_ZONE)): BocRow[] {
  const observations = (body as { observations?: unknown })?.observations;
  if (!Array.isArray(observations)) throw new Error(PULL_FAILED);
  const rows: BocRow[] = [];
  for (const observation of observations) {
    if (!observation || typeof observation !== "object") throw new Error(PULL_FAILED);
    const record = observation as Record<string, unknown>;
    const rateDate = typeof record.d === "string" ? record.d : "";
    if (!realCalendarDate(rateDate) || rateDate > today) throw new Error(PULL_FAILED);
    for (const [series, cell] of Object.entries(record)) {
      const match = /^FX([A-Z]{3})CAD$/.exec(series);
      if (!match) continue;
      const raw = (cell as { v?: unknown })?.v;
      if (raw == null || raw === "") continue;
      if (typeof raw !== "string" || !PLAIN_DECIMAL.test(raw)) throw new Error(PULL_FAILED);
      let value: Decimal;
      try {
        value = new Decimal(raw);
      } catch {
        throw new Error(PULL_FAILED);
      }
      if (!value.isFinite() || !value.gt(0)) throw new Error(PULL_FAILED);
      rows.push({ rateDate, currency: match[1]!, cadPerUnit: raw });
    }
  }
  if (!rows.length) throw new Error(PULL_FAILED);
  return rows;
}

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) throw new Error(PULL_FAILED);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const step = await reader.read();
      if (step.done) break;
      size += step.value.byteLength;
      if (size > BOC_BODY_CAP) {
        await reader.cancel().catch(() => {});
        throw new Error(PULL_FAILED);
      }
      chunks.push(step.value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

export async function fetchBocDailyRates(): Promise<BocPull> {
  const res = await fetch(BOC_VALET_URL, {
    redirect: "error",
    signal: AbortSignal.timeout(BOC_FETCH_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(PULL_FAILED);
  const text = await readCapped(res);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(PULL_FAILED);
  }
  const rows = parseValetDaily(body);
  return { fetchedAt: new Date(), rows };
}

function newestDate(rows: BocRow[]): string {
  return rows.reduce((max, row) => (row.rateDate > max ? row.rateDate : max), "");
}

function dateGap(latest: string, at: Date): boolean {
  if (!latest) return false;
  return calendarDaysBetween(latest, civilTodayInZone(at, BOC_ZONE)) >= BOC_STALE_DAYS;
}

type FeedState = "ok" | "failed" | "date_gap";

/** One note per day while the pull stays failed or the date stays old. */
const BOC_ALERT_GAP = "24 hours";

/* Record the pull on boc_feed. Returns whether to email. A change of
   state emails at once. The same failed or stale state emails again
   only after a day, and not again inside that day. The feed's own
   text is never stored. */
async function claimFeedState(client: pg.PoolClient, state: FeedState, newest: string | null): Promise<boolean> {
  await client.query(
    `INSERT INTO boc_feed (id, last_fetched_at, last_ok, newest_rate_date, last_error, alert_state)
     VALUES (1, now(), true, NULL, NULL, 'ok')
     ON CONFLICT (id) DO NOTHING`,
  );
  const locked = await client.query(
    `SELECT alert_state,
            alerted_at IS NULL OR alerted_at <= now() - $1::interval AS due
       FROM boc_feed
      WHERE id = 1
      FOR UPDATE`,
    [BOC_ALERT_GAP],
  );
  const previous = String(locked.rows[0]?.alert_state ?? "ok");
  const changed = previous !== state;
  const due = locked.rows[0]?.due === true;
  const alert = state !== "ok" && (changed || due);
  await client.query(
    `UPDATE boc_feed
        SET last_fetched_at = now(),
            last_ok = $1,
            newest_rate_date = COALESCE($2::date, newest_rate_date),
            last_error = NULL,
            alert_state = $3,
            alerted_at = CASE WHEN $4 THEN now() WHEN $5 THEN NULL ELSE alerted_at END
      WHERE id = 1`,
    [state !== "failed", newest, state, alert, changed],
  );
  return alert;
}

async function rejectMove(client: pg.PoolClient, rows: BocRow[]): Promise<void> {
  const newest = new Map<string, BocRow>();
  for (const row of rows) {
    const prev = newest.get(row.currency);
    if (!prev || row.rateDate > prev.rateDate) newest.set(row.currency, row);
  }
  for (const row of newest.values()) {
    const onFile = await client.query(
      `SELECT rate_date::text AS rate_date, cad_per_unit
         FROM boc_daily_rates
        WHERE currency = $1
        ORDER BY rate_date DESC
        LIMIT 1`,
      [row.currency],
    );
    const stored = onFile.rows[0] as { rate_date?: string; cad_per_unit?: unknown } | undefined;
    if (!stored?.cad_per_unit || !stored.rate_date) continue;
    if (row.rateDate < String(stored.rate_date).slice(0, 10)) continue;
    const previous = new Decimal(String(stored.cad_per_unit));
    if (!previous.gt(0)) continue;
    const next = new Decimal(row.cadPerUnit);
    if (next.minus(previous).abs().div(previous).gt(BOC_MAX_MOVE)) throw new Error(PULL_FAILED);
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
    const today = civilTodayInZone(pull.fetchedAt, BOC_ZONE);
    for (const row of pull.rows) {
      if (!realCalendarDate(row.rateDate) || row.rateDate > today) throw new Error(PULL_FAILED);
      if (!PLAIN_DECIMAL.test(row.cadPerUnit) || !new Decimal(row.cadPerUnit).gt(0)) throw new Error(PULL_FAILED);
    }
    const latest = newestDate(pull.rows);
    const byCurrency = new Map<string, string>();
    for (const row of pull.rows) {
      const prev = byCurrency.get(row.currency);
      if (!prev || row.rateDate > prev) byCurrency.set(row.currency, row.rateDate);
    }
    const client = await pool.connect();
    let saved = false;
    let result: BocPullResult | undefined;
    try {
      await client.query("BEGIN");
      await rejectMove(client, pull.rows);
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
      const gap = dateGap(latest, pull.fetchedAt);
      const alert = await claimFeedState(client, gap ? "date_gap" : "ok", latest || null);
      await client.query("COMMIT");
      saved = true;
      result = {
        ok: true,
        stored: pull.rows.length,
        detail: gap ? "date_gap" : "ok",
        newestDate: latest || null,
        dateGap: gap,
        alert,
      };
    } catch (error) {
      if (!saved) await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (result) {
      hooks?.onPull?.(result);
      return result;
    }
    throw new Error(PULL_FAILED);
  } catch {
    const alert = await claimFailed(pool);
    const result: BocPullResult = { ok: false, stored: 0, detail: PULL_FAILED, newestDate: null, dateGap: false, alert };
    hooks?.onPull?.(result);
    return result;
  }
}

async function claimFailed(pool: pg.Pool): Promise<boolean> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const alert = await claimFeedState(client, "failed", null);
    await client.query("COMMIT");
    return alert;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if ((error as { code?: string }).code === "42P01") return false;
    return false;
  } finally {
    client.release();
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
