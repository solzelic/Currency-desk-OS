/* Deals on hold, kept by the server (CD-317, CD-318). A hold is the
   person's own, posts nothing, ends by itself when the keep time passes,
   and every hold, end and keep-time change is in the audit log. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { createDb, schema, type DbHandle } from "../src/db/index.js";
import { seed, DEMO } from "../src/seed.js";
import { buildApp } from "../src/app.js";

let handle: DbHandle;
let app: FastifyInstance;
const cookies: Record<string, Record<string, string>> = {};
async function login(staffId: string) {
  if (cookies[staffId]) return cookies[staffId]!;
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password: DEMO.password } });
  return (cookies[staffId] = { cdos_session: res.cookies.find((c) => c.name === "cdos_session")!.value });
}
const as = async (staffId: string, method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: object) =>
  app.inject({ method, url, cookies: await login(staffId), payload });
const DEAL = { customer: "R. Mensah", deal: { type: "Currency Exchange", from: "CAD", to: "USD", amount: "2,740" } };

beforeAll(async () => {
  process.env.PGLITE_MEMORY = "1";
  handle = await createDb();
  await seed(handle.db);
  app = await buildApp(handle.db);
});
afterAll(async () => { await app.close(); await handle.close(); });

describe("Deals on hold", () => {
  it("holds a deal for the person who left it, for the shop's keep time, and lists it back", async () => {
    const res = await as("m.costa", "POST", "/api/held-deals", DEAL);
    expect(res.statusCode, res.body).toBe(201);
    const held = res.json().deal;
    expect(held).toMatchObject({ customer: "R. Mensah", deal: DEAL.deal });
    expect(held.expiresAt - held.heldAt).toBe(1440 * 60000);
    const mine = (await as("m.costa", "GET", "/api/held-deals")).json();
    expect(mine.deals.map((d: { id: string }) => d.id)).toEqual([held.id]);
    expect(mine.keepMinutes).toBe(1440);
    /* Nobody else sees it or ends it. */
    expect((await as("r.haddad", "GET", "/api/held-deals")).json().deals).toEqual([]);
    expect((await as("r.haddad", "DELETE", `/api/held-deals/${held.id}`, { reason: "dropped" })).statusCode).toBe(404);
  });

  it("ends a hold once: picked up, then gone; and it is in the audit log", async () => {
    const id = (await as("m.costa", "GET", "/api/held-deals")).json().deals[0].id;
    expect((await as("m.costa", "DELETE", `/api/held-deals/${id}`, { reason: "picked_up" })).statusCode).toBe(200);
    expect((await as("m.costa", "DELETE", `/api/held-deals/${id}`, { reason: "dropped" })).statusCode).toBe(404);
    expect((await as("m.costa", "GET", "/api/held-deals")).json().deals).toEqual([]);
    const audit = await handle.db.select().from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.tenantId, DEMO.tenantId), eq(schema.auditEvents.action, "deal.release")));
    expect(audit.map((a) => a.detail)).toContainEqual({ heldDealId: id, reason: "picked_up" });
  });

  it("a hold past its keep time is gone, ended as expired, and logged once with no person as the actor", async () => {
    const id = (await as("m.costa", "POST", "/api/held-deals", DEAL)).json().deal.id;
    await handle.db.update(schema.heldDeals).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.heldDeals.id, id));
    expect((await as("m.costa", "GET", "/api/held-deals")).json().deals).toEqual([]);
    expect((await as("m.costa", "GET", "/api/held-deals")).json().deals).toEqual([]);
    expect((await as("m.costa", "DELETE", `/api/held-deals/${id}`, { reason: "picked_up" })).statusCode).toBe(404);
    const row = (await handle.db.select().from(schema.heldDeals).where(eq(schema.heldDeals.id, id)))[0]!;
    expect(row.releaseReason).toBe("expired");
    expect(row.releasedAt).not.toBeNull();
    const ends = (await handle.db.select().from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.tenantId, DEMO.tenantId), eq(schema.auditEvents.action, "deal.release"))))
      .filter((a) => (a.detail as { heldDealId?: string }).heldDealId === id);
    expect(ends).toHaveLength(1);
    expect(ends[0]!.actorId).toBeNull();
    expect(ends[0]!.detail).toMatchObject({ heldDealId: id, reason: "expired" });
  });

  it("keeps at most eight open, and takes only a deal's shape", async () => {
    for (let i = 0; i < 8; i++) expect((await as("a.singh", "POST", "/api/held-deals", DEAL)).statusCode).toBe(201);
    expect((await as("a.singh", "POST", "/api/held-deals", DEAL)).json()).toMatchObject({ error: "too_many_held" });
    expect((await as("m.costa", "POST", "/api/held-deals", { deal: { type: "Currency Exchange", amount: "12abc" } })).statusCode).toBe(400);
    expect((await as("m.costa", "POST", "/api/held-deals", { deal: { type: "Currency Exchange" }, rate: 1.37 })).statusCode).toBe(400);
    expect((await as("m.costa", "DELETE", "/api/held-deals/x", { reason: "lost" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/held-deals" })).statusCode).toBe(401);
  });

  it("the owner sets the keep time from the allowed choices; nobody else can; the change is audited", async () => {
    expect((await as("r.haddad", "PUT", "/api/held-deals/settings", { keepMinutes: 4320 })).statusCode).toBe(403);
    expect((await as("j.masri", "PUT", "/api/held-deals/settings", { keepMinutes: 99 })).statusCode).toBe(400);
    const res = await as("j.masri", "PUT", "/api/held-deals/settings", { keepMinutes: 4320 });
    expect(res.statusCode, res.body).toBe(200);
    const held = (await as("m.costa", "POST", "/api/held-deals", DEAL)).json().deal;
    expect(held.expiresAt - held.heldAt).toBe(4320 * 60000);
    const audit = await handle.db.select().from(schema.auditEvents)
      .where(and(eq(schema.auditEvents.tenantId, DEMO.tenantId), eq(schema.auditEvents.action, "deals.keep")));
    expect(audit.map((a) => a.detail)).toEqual([{ old: 1440, new: 4320 }]);
  });
});
