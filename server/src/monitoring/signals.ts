/* What this process has seen lately, kept in memory, for the public
   status answer.

   GET /api/status is asked every few minutes from outside. It must not
   read the database: Neon suspends after five quiet minutes, and a probe
   that reads would keep it awake all day and night. So the answer is
   built from what real work has already shown. A signed-in request that
   answered means the database answered. A database error on a request
   means it did not. The hourly market pull says whether rates landed.

   The cost of that choice: on a quiet night the answer is the last thing
   seen, and a database that stopped with nobody using it reads as up
   until the next person tries. */

export type ComponentState = "up" | "down" | "stale" | "unknown";

/* A failure counts against the database for this long with no success
   after it. Past that, nothing recent is known. */
export const DATABASE_FAILURE_WINDOW_MS = 15 * 60_000;
/* The market pull runs hourly and retries ten minutes after a failure.
   Two missed pulls is stale. */
export const RATES_STALE_MS = 150 * 60_000;

type Signals = {
  dbOkAt: number;
  dbFailAt: number;
  ratesOkAt: number;
  ratesFailAt: number;
  ratesOff: boolean;
  bocAt: number;
  bocOk: boolean | null;
  bocNewest: string | null;
};
const fresh = (): Signals => ({
  dbOkAt: 0, dbFailAt: 0, ratesOkAt: 0, ratesFailAt: 0, ratesOff: false,
  bocAt: 0, bocOk: null, bocNewest: null,
});
let seen = fresh();

export function noteDatabase(ok: boolean, now = Date.now()): void {
  if (ok) seen.dbOkAt = now;
  else seen.dbFailAt = now;
}
export function noteRates(ok: boolean, now = Date.now()): void {
  if (ok) seen.ratesOkAt = now;
  else seen.ratesFailAt = now;
}
export function noteRatesOff(): void {
  seen.ratesOff = true;
}
/** The last Bank of Canada pull this process finished. No database read. */
export function noteBoc(update: { at: number; ok: boolean; newestDate: string | null }): void {
  seen.bocAt = update.at;
  seen.bocOk = update.ok;
  seen.bocNewest = update.newestDate;
}
export function resetSignals(): void {
  seen = fresh();
}

export type BocStatusView = { lastPulled: string | null; newestDate: string | null; ok: boolean | null };

export function publicStatus(now = Date.now()): { ok: boolean; components: { api: ComponentState; database: ComponentState; rates: ComponentState }; boc: BocStatusView } {
  let database: ComponentState = "unknown";
  if (seen.dbFailAt > seen.dbOkAt && now - seen.dbFailAt <= DATABASE_FAILURE_WINDOW_MS) database = "down";
  else if (seen.dbOkAt > 0) database = "up";

  let rates: ComponentState = "unknown";
  if (!seen.ratesOff) {
    if (seen.ratesOkAt > 0) rates = now - seen.ratesOkAt > RATES_STALE_MS ? "stale" : "up";
    else if (seen.ratesFailAt > 0) rates = "stale";
  }
  const boc: BocStatusView = {
    lastPulled: seen.bocAt > 0 ? new Date(seen.bocAt).toISOString() : null,
    newestDate: seen.bocNewest,
    ok: seen.bocOk,
  };
  return { ok: database !== "down", components: { api: "up", database, rates }, boc };
}
