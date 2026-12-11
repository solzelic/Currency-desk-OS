import type pg from "pg";

/* The clock a branch keeps. The process zone, and UTC, are not
   that clock. A missing branches table falls back to America/Toronto.

   A savepoint keeps a missing table from aborting the caller's
   transaction. It is legal only inside one. A transaction that has
   not written yet still has no assigned id, so the savepoint is
   tried, and SQLSTATE 25P01 means there was no transaction. */

async function readZone(
  client: pg.PoolClient,
  savepoint: string,
  sql: string,
  params: unknown[],
): Promise<string> {
  let open = true;
  try {
    await client.query(`SAVEPOINT ${savepoint}`);
  } catch (error) {
    if ((error as { code?: string }).code !== "25P01") throw error;
    open = false;
  }
  try {
    const found = await client.query(sql, params);
    if (open) await client.query(`RELEASE SAVEPOINT ${savepoint}`);
    const stored = String(found.rows[0]?.timezone ?? "").trim();
    if (stored) return stored;
  } catch (error) {
    if (open) await client.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
    if ((error as { code?: string }).code !== "42P01") throw error;
  }
  return "America/Toronto";
}

export async function branchZone(
  client: pg.PoolClient,
  branchId: string,
): Promise<string> {
  return readZone(
    client,
    "branch_zone",
    "SELECT timezone FROM branches WHERE id = $1",
    [branchId],
  );
}

/* One clock for the whole legal entity. The branch that is posting
   does not choose it. Every branch of the entity uses the timezone
   of the branch created first (created_at, then id when two share
   that instant). */
export async function entityZone(
  client: pg.PoolClient,
  legalEntityId: string,
): Promise<string> {
  return readZone(
    client,
    "entity_zone",
    `SELECT timezone FROM branches
      WHERE legal_entity_id = $1 AND btrim(COALESCE(timezone, '')) <> ''
      ORDER BY created_at ASC, id ASC
      LIMIT 1`,
    [legalEntityId],
  );
}
