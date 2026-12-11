/* A zone read on a transaction that has not written yet. A transaction
   id is assigned on the first write, so a check of that id says the
   transaction is not open and skips the savepoint. A missing branches
   table then aborts the caller's transaction. */
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/index.js";
import { entityZone } from "../src/ledger/branch-zone.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

postgres("the legal-entity clock inside a transaction", () => {
  let handle: DbHandle;
  let pool: pg.Pool;
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    handle = await createDb();
    pool = new pg.Pool({ connectionString: url });
  });
  afterAll(async () => { await handle.close(); await pool.end(); });

  it("does not abort a transaction that has not written when the branches table is hidden", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL search_path TO pg_temp");
      const zone = await entityZone(client, "no-such-entity");
      expect(zone).toBe("America/Toronto");
      const stillOpen = await client.query("SELECT 1 AS n");
      expect(stillOpen.rows[0].n).toBe(1);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });
});
