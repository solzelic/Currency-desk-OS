import type pg from "pg";

/* The clock a branch keeps. The process zone, and UTC, are not
   that clock. A missing branches table falls back to America/Toronto.

   A savepoint is only legal inside a transaction. Occupancy reads
   the zone on a pool connection that has not begun one, and a post
   reads it on the connection it already holds. The savepoint is
   used only when a transaction is already open, so a missing table
   does not abort that transaction. Outside one, the failed read
   ends with the statement. */

async function inTransaction(client: pg.PoolClient): Promise<boolean> {
  const status = await client.query("SELECT txid_current_if_assigned() AS tx");
  return status.rows[0]?.tx != null;
}

async function readZone(
  client: pg.PoolClient,
  savepoint: string,
  sql: string,
  params: unknown[],
): Promise<string> {
  const open = await inTransaction(client);
  if (open) await client.query(`SAVEPOINT ${savepoint}`);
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
