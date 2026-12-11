/* CD-326. The desk assistant's door, end to end on a real ledger. The
   model is a stub on the network edge: no key, no provider. */
import pg from "pg";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createDb, schema, type DbHandle } from "../src/db/index.js";
import { DEMO, seed } from "../src/seed.js";
import { buildApp } from "../src/app.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
let pool: pg.Pool, off: FastifyInstance, on: FastifyInstance, handle: DbHandle;
const scope = [DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId, DEMO.workspaceId, "till-01"];
const realFetch = globalThis.fetch;
let modelCalls: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
let script: unknown[] = [];

async function cookie(app: FastifyInstance, staffId: string) {
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password: DEMO.password } });
  expect(login.statusCode, login.body).toBe(200);
  return { cdos_session: login.cookies.find((c) => c.name === "cdos_session")!.value };
}
const ask = async (app: FastifyInstance, staffId: string, text = "How much USD do we hold?") =>
  app.inject({ method: "POST", url: "/api/assistant/messages", cookies: await cookie(app, staffId), payload: { messages: [{ role: "user", content: text }] } });

postgres("desk assistant door", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const real = await createDb();
    await seed(real.db);
    await real.close();
    delete process.env.DATABASE_URL;
    process.env.PGLITE_MEMORY = "1";
    process.env.LEDGER_DATABASE_URL = url;
    pool = new pg.Pool({ connectionString: url });
    handle = await createDb();
    await seed(handle.db);
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ASSISTANT_MODEL;
    off = await buildApp(handle.db);
    process.env.ANTHROPIC_API_KEY = "test-key";
    process.env.ASSISTANT_MODEL = "test-model";
    process.env.ASSISTANT_DAILY_QUESTIONS = "3";
    on = await buildApp(handle.db);
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).startsWith("https://api.anthropic.com/")) return realFetch(input, init);
      modelCalls.push(JSON.parse(String(init?.body)));
      const next = script.shift() ?? { content: [{ type: "text", text: "No more." }], stop_reason: "end_turn", usage: {} };
      return new Response(JSON.stringify(next), { status: 200 });
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await off.close();
    await on.close();
    await handle.close();
    await pool.end();
    for (const key of ["LEDGER_DATABASE_URL", "ANTHROPIC_API_KEY", "ASSISTANT_MODEL", "ASSISTANT_DAILY_QUESTIONS"]) delete process.env[key];
  });

  beforeEach(async () => {
    modelCalls = [];
    script = [];
    await pool.query("TRUNCATE ledger_till_sessions,ledger_till_balances,ledger_principals CASCADE");
    for (const [staffId, role] of [["j.masri", "administrator"], ["m.costa", "teller"], ["a.singh", "supervisor"]] as const) {
      await handle.db.update(schema.staffUsers).set({ role, authorizedBranchIds: [DEMO.branchId] }).where(eq(schema.staffUsers.id, `${DEMO.tenantId}:${staffId}`));
    }
    await handle.db.update(schema.tenants).set({ plan: "premium" }).where(eq(schema.tenants.id, DEMO.tenantId));
    await pool.query("INSERT INTO tenants (id,name) VALUES ($1,'York FX') ON CONFLICT DO NOTHING", [DEMO.tenantId]);
    await pool.query(
      `INSERT INTO legal_entities (id,tenant_id,name,home_currency,jurisdiction_pack_id,jurisdiction_pack_version)
       VALUES ($1,$2,'York FX Canada','CAD','pack-ca-v1',1)
       ON CONFLICT (id) DO UPDATE SET jurisdiction_pack_id='pack-ca-v1', home_currency='CAD'`,
      [DEMO.legalEntityId, DEMO.tenantId],
    );
    await pool.query("INSERT INTO branches (id,tenant_id,legal_entity_id,name) VALUES ($1,$2,$3,'Yorkville') ON CONFLICT DO NOTHING", [DEMO.branchId, DEMO.tenantId, DEMO.legalEntityId]);
    await pool.query(
      `INSERT INTO ledger_till_balances (tenant_id,legal_entity_id,branch_id,workspace_id,till_id,currency,available_amount,avg_cost)
       VALUES ($1,$2,$3,$4,$5,'CAD',50000,NULL),($1,$2,$3,$4,$5,'USD',4000,'1.340000000000')`,
      scope,
    );
  });

  it("needs a signed-in person", async () => {
    const res = await on.inject({ method: "POST", url: "/api/assistant/messages", payload: { messages: [{ role: "user", content: "hi" }] } });
    expect(res.statusCode).toBe(401);
  });

  it("says it is not set up when the server has no key, and calls no model", async () => {
    const status = await off.inject({ method: "GET", url: "/api/assistant/status", cookies: await cookie(off, "a.singh") });
    expect(status.json()).toMatchObject({ available: false, code: "ASSISTANT_UNAVAILABLE" });
    const res = await ask(off, "a.singh");
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("ASSISTANT_UNAVAILABLE");
    expect(modelCalls).toHaveLength(0);
  });

  it("is off for a teller until the owner turns it on", async () => {
    const res = await ask(on, "m.costa");
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("ASSISTANT_ROLE_OFF");
    expect(modelCalls).toHaveLength(0);
  });

  it("is a Premium feature", async () => {
    await handle.db.update(schema.tenants).set({ plan: "pro" }).where(eq(schema.tenants.id, DEMO.tenantId));
    const res = await ask(on, "a.singh");
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe("PLAN_NOT_ENTITLED");
  });

  it("answers from the till's own figures and keeps an audit row without the words", async () => {
    script = [
      { content: [{ type: "tool_use", id: "t1", name: "till_balances", input: {} }], stop_reason: "tool_use", usage: { input_tokens: 100, output_tokens: 20 } },
      { content: [{ type: "text", text: "The till holds 4000 USD." }], stop_reason: "end_turn", usage: { input_tokens: 150, output_tokens: 10 } },
    ];
    const res = await ask(on, "a.singh", "How much USD is in my till? secret-question-words");
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ answer: "The till holds 4000 USD.", reads: ["till_balances"], outcome: "answered" });
    const handedBack = JSON.stringify(modelCalls[1]!.messages.at(-1));
    expect(handedBack).toContain("USD");
    expect(handedBack).toContain("4000");
    expect(JSON.stringify(modelCalls[0])).toContain("The time now is");
    const rows = await handle.db.select().from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.tenantId, DEMO.tenantId), eq(schema.auditEvents.action, "assistant.question")));
    const row = rows.at(-1)!;
    expect(row.detail).toMatchObject({ model: "test-model", outcome: "answered", reads: ["till_balances"], inputTokens: 250, outputTokens: 30 });
    expect(JSON.stringify(row.detail)).not.toContain("secret-question-words");
  });

  it("stops at the desk's daily cap", async () => {
    const results = [];
    for (let i = 0; i < 4; i += 1) results.push((await ask(on, "j.masri")).statusCode);
    expect(results.at(-1)).toBe(429);
  });
});
