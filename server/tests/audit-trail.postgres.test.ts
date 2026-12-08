/* The audit trail against Postgres, where the ledger's own trail exists.
   Proves that the ledger's rows are read with the desk's, in one order,
   under the same scope, and that the read changes nothing.

   The demo desk is shared with every other suite. The ledger's trail is
   append-only, so this file's rows stay. They are written under their
   own action name and dated 2001, so no other suite meets them as the
   latest event, and every read here starts from a cursor just above
   them. */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createDb, type DbHandle } from "../src/db/index.js";
import { runMigrations } from "../src/db/migrations.js";
import { DEMO, seed } from "../src/seed.js";
import { buildApp } from "../src/app.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

let pool: pg.Pool;
let handle: DbHandle;
let app: FastifyInstance;
const run = randomUUID().slice(0, 8);
const ACTION = `probe.audit_trail.${run}`;
const base = Date.UTC(2001, 0, 1, 9, 0, 0) + Math.floor(Math.random() * 1e9);
const FROM = `before=${base + 10000}_zzzz`;

async function signIn(staffId: string) {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password: DEMO.password, tenantId: DEMO.tenantId } });
  expect(res.statusCode, res.body).toBe(200);
  return { cdos_session: res.cookies.find((c) => c.name === "cdos_session")!.value };
}
const userId = async (staffId: string) =>
  (await pool.query("SELECT id FROM staff_users WHERE tenant_id=$1 AND staff_id=$2", [DEMO.tenantId, staffId])).rows[0]!.id as string;
const ledgerEvent = (o: { at: number; actorId: string; tenantId?: string; legalEntityId?: string; branchId?: string; target: string; reason?: string }) =>
  pool.query(
    `INSERT INTO ledger_audit_events (event_id,tenant_id,legal_entity_id,branch_id,workspace_id,actor_id,action,target_id,reason,correlation_id,created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [randomUUID(), o.tenantId ?? DEMO.tenantId, o.legalEntityId ?? DEMO.legalEntityId, o.branchId ?? DEMO.branchId, DEMO.workspaceId, o.actorId, ACTION, o.target, o.reason ?? null, randomUUID(), new Date(o.at)],
  );
const deskEvent = (o: { at: number; actorId: string | null }) =>
  pool.query(
    "INSERT INTO audit_events (id,tenant_id,legal_entity_id,branch_id,actor_id,action,detail,at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [randomUUID(), DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId, o.actorId, ACTION, JSON.stringify({ reason: "desk row" }), new Date(o.at)],
  );
type Sent = { id: string; action: string; source: string; actor: string; detail: string; label: string };
const mine = (body: { events: Sent[] }) => body.events.filter((e) => e.action === ACTION);

postgres("the audit trail with the ledger's rows", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.LEDGER_DATABASE_URL = url;
    handle = await createDb();
    pool = new pg.Pool({ connectionString: url });
    await runMigrations(pool);
    await seed(handle.db);
    app = await buildApp(handle.db);
    const teller = await userId("m.costa");
    const supervisor = await userId("a.singh");
    await ledgerEvent({ at: base + 4000, actorId: teller, target: `LT-${run}-A`, reason: "posted at the counter" });
    await deskEvent({ at: base + 3000, actorId: supervisor });
    await ledgerEvent({ at: base + 2000, actorId: supervisor, target: `LT-${run}-B` });
    await deskEvent({ at: base + 1000, actorId: teller });
    await ledgerEvent({ at: base + 500, actorId: teller, target: `LT-${run}-ELSEWHERE`, branchId: "br-not-authorized" });
    await ledgerEvent({ at: base + 400, actorId: "someone", target: `LT-${run}-OTHER`, tenantId: "tnt-other", legalEntityId: "le-other", branchId: "br-other" });
  });

  afterAll(async () => {
    await pool.query("DELETE FROM audit_events WHERE action=$1", [ACTION]);
    await app.close();
    await pool.end();
    await handle.close();
  });

  it("reads the ledger's rows and the desk's rows as one list, newest first", async () => {
    const res = await app.inject({ method: "GET", url: `/api/audit-trail?limit=500&${FROM}`, cookies: await signIn("r.haddad") });
    expect(res.statusCode, res.body).toBe(200);
    const rows = mine(res.json());
    expect(rows.map((r) => r.source)).toEqual(["ledger", "desk", "ledger", "desk"]);
    expect(rows.map((r) => r.actor)).toEqual(["M. Costa", "A. Singh", "A. Singh", "M. Costa"]);
    expect(rows[0]!.detail).toBe(`LT-${run}-A · posted at the counter`);
    expect(rows[2]!.detail).toBe(`LT-${run}-B`);
  });

  it("keeps the ledger's rows inside the reader's branches and business", async () => {
    const manager = await app.inject({ method: "GET", url: `/api/audit-trail?limit=500&${FROM}`, cookies: await signIn("r.haddad") });
    expect(manager.body).not.toContain(`LT-${run}-ELSEWHERE`);
    expect(manager.body).not.toContain(`LT-${run}-OTHER`);
    const owner = await app.inject({ method: "GET", url: `/api/audit-trail?limit=500&${FROM}`, cookies: await signIn("j.masri") });
    expect(owner.body).toContain(`LT-${run}-ELSEWHERE`);
    expect(owner.body).not.toContain(`LT-${run}-OTHER`);
  });

  it("gives a teller their own ledger rows and nobody else's", async () => {
    const res = await app.inject({ method: "GET", url: `/api/audit-trail?limit=500&${FROM}`, cookies: await signIn("m.costa") });
    const rows = mine(res.json());
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.actor).toBe("M. Costa");
    expect(res.body).not.toContain(`LT-${run}-B`);
  });

  it("pages across both trails without losing or repeating a row", async () => {
    const cookies = await signIn("r.haddad");
    const seen: string[] = [];
    let before = FROM;
    for (let guard = 0; guard < 12 && seen.length < 4; guard++) {
      const res = await app.inject({ method: "GET", url: `/api/audit-trail?limit=1&${before}`, cookies });
      const body = res.json() as { events: { id: string; action: string }[]; nextBefore: string | null };
      seen.push(...body.events.filter((e) => e.action === ACTION).map((e) => e.id));
      if (!body.nextBefore) break;
      before = `before=${body.nextBefore}`;
    }
    expect(seen.length).toBe(4);
    expect(new Set(seen).size).toBe(4);
  });

  it("writes nothing when it is read", async () => {
    const count = async () => Number((await pool.query("SELECT (SELECT count(*) FROM ledger_audit_events) + (SELECT count(*) FROM audit_events WHERE action <> 'auth.login') AS n")).rows[0]!.n);
    const cookies = await signIn("r.haddad");
    const before = await count();
    await app.inject({ method: "GET", url: "/api/audit-trail", cookies });
    expect(await count()).toBe(before);
  });
});
