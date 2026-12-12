import { randomBytes } from "node:crypto";
import type pg from "pg";
import { civilTodayInZone } from "../civil-date.js";
import { branchZone as branchZoneOnClient } from "./branch-zone.js";

/* Occupancy reads the branch clock on the pool, before its own
   query. It does not hold a transaction. A missing branches table
   falls back to America/Toronto. A post, an open, and a handover
   use the savepoint read in branch-zone.ts, on the connection
   they already hold. */
export async function branchZone(
  client: pg.Pool | pg.PoolClient,
  branchId: string,
): Promise<string> {
  let zone = "America/Toronto";
  try {
    const found = await client.query(
      "SELECT timezone FROM branches WHERE id = $1",
      [branchId],
    );
    const stored = String(found.rows[0]?.timezone ?? "").trim();
    if (stored) zone = stored;
  } catch (error) {
    if ((error as { code?: string }).code !== "42P01") throw error;
  }
  return zone;
}

/* YYMMDD of that same day, for a CD- reference and an obligation
   reference. toISOString().slice(2, 10) is the UTC day. 00:04 in
   Asia/Jerusalem is still the previous UTC date, so a deal on 21 Oct
   was named CD-261020. The day uses branchZone from branch-zone.ts,
   on the connection the post already holds. */
export async function branchRefDay(
  client: pg.PoolClient,
  branchId: string,
  now: Date,
): Promise<string> {
  return civilTodayInZone(now, await branchZoneOnClient(client, branchId)).slice(2).replace(/-/g, "");
}

/* A CD- reference is the branch's day and six hex characters, and it
   is unique across every shop (ledger_transactions.transaction_ref).
   Six characters give 16.7 million names a day. Two deals drawing the
   same name becomes likely once the platform posts a few thousand
   deals in one day, and the second post then failed with a 500.
   So the name is checked before it is used, and a taken name is
   drawn again. The id's own tail is tried first, so a reference
   still ends in its transaction id whenever it can. */
const REF_DRAWS = 8;

export async function freeTransactionRef(
  client: Pick<pg.PoolClient, "query">,
  day: string,
  transactionId: string,
  draw: () => string = () => randomBytes(3).toString("hex"),
): Promise<string> {
  let tail = transactionId.slice(-6);
  for (let attempt = 0; attempt < REF_DRAWS; attempt += 1) {
    const ref = `CD-${day}-${tail}`;
    const taken = await client.query(
      "SELECT 1 FROM ledger_transactions WHERE transaction_ref = $1",
      [ref],
    );
    if (!taken.rowCount) return ref;
    tail = draw();
  }
  throw new Error("no free deal reference after " + REF_DRAWS + " draws");
}

/* The reference a post writes: the branch's civil day, then a free
   six-character name. */
export async function mintTransactionRef(
  client: pg.PoolClient,
  branchId: string,
  now: Date,
  transactionId: string,
): Promise<string> {
  return freeTransactionRef(client, await branchRefDay(client, branchId, now), transactionId);
}
