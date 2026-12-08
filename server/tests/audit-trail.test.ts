/* The desk's audit trail, read back over HTTP. Full app against PGlite.
   What is proved: a person must be signed in, a teller reads only their
   own events, a reader with audit:view reads their branches and nothing
   else, another business is never selected, sensitive detail is never
   sent, and paging returns every row once. */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { createDb, schema, type DbHandle } from "../src/db/index.js";
import { seed, DEMO } from "../src/seed.js";
import { buildApp } from "../src/app.js";
import { auditDetailLine, auditLabel, ledgerDetailLine } from "../src/routes/audit-trail.js";
import { hasBackendPermission } from "../src/auth/permissions.js";

let handle: DbHandle;
let app: FastifyInstance;

const cookieOf = (res: { cookies: { name: string; value: string }[] }): Record<string, string> => {
  const c = res.cookies.find((x) => x.name === "cdos_session");
  return c ? { cdos_session: c.value } : {};
};
const login = async (staffId: string) => {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password: DEMO.password } });
  expect(res.statusCode).toBe(200);
  return cookieOf(res);
};
const trail = async (cookies: Record<string, string>, query = "") =>
  app.inject({ method: "GET", url: `/api/audit-trail${query}`, cookies });
const write = (o: { tenantId?: string; legalEntityId?: string; branchId?: string; actorId?: string | null; action: string; detail?: Record<string, unknown>; at?: Date }) =>
  handle.db.insert(schema.auditEvents).values({
    id: randomUUID(),
    tenantId: o.tenantId ?? DEMO.tenantId,
    legalEntityId: o.legalEntityId ?? DEMO.legalEntityId,
    branchId: o.branchId ?? DEMO.branchId,
    actorId: o.actorId ?? null,
    action: o.action,
    detail: o.detail ?? {},
    ...(o.at ? { at: o.at } : {}),
  });

beforeAll(async () => {
  process.env.PGLITE_MEMORY = "1";
  handle = await createDb();
  await seed(handle.db);
  app = await buildApp(handle.db);
});

afterAll(async () => {
  await app.close();
  await handle.close();
});

describe("who may read the trail", () => {
  it("refuses a caller who is not signed in", async () => {
    const res = await app.inject({ method: "GET", url: "/api/audit-trail" });
    expect(res.statusCode).toBe(401);
  });

  it("a teller holds no audit:view; every role above the counter does", () => {
    expect(hasBackendPermission("teller", "audit:view")).toBe(false);
    for (const role of ["supervisor", "compliance_officer", "branch_manager", "administrator", "auditor"]) {
      expect(hasBackendPermission(role, "audit:view")).toBe(true);
    }
  });

  it("a teller reads their own events and nobody else's", async () => {
    const manager = await login("r.haddad");
    const teller = await login("m.costa");
    const res = await trail(teller);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.scope).toBe("own");
    expect(body.events.length).toBeGreaterThan(0);
    for (const event of body.events) expect(event.actor).toBe("M. Costa");
    // the manager signed in a moment ago, on the same branch
    const all = (await trail(manager)).json();
    expect(all.scope).toBe("branches");
    expect(all.events.some((e: { actor: string; action: string }) => e.actor === "R. Haddad" && e.action === "auth.login")).toBe(true);
    expect(all.events.some((e: { actor: string }) => e.actor === "M. Costa")).toBe(true);
  });
});

describe("what is selected", () => {
  it("never selects another business, another legal entity, or a branch the reader is not on", async () => {
    await write({ tenantId: "tnt-other", legalEntityId: "le-other", branchId: "br-other", action: "probe.other_tenant" });
    await write({ legalEntityId: "le-yorkfx-second", action: "probe.other_entity" });
    await write({ branchId: "br-elsewhere", action: "probe.other_branch" });
    await write({ action: "probe.same_branch" });

    const manager = (await trail(await login("r.haddad"))).json();
    const seen = manager.events.map((e: { action: string }) => e.action);
    expect(seen).toContain("probe.same_branch");
    expect(seen).not.toContain("probe.other_tenant");
    expect(seen).not.toContain("probe.other_entity");
    expect(seen).not.toContain("probe.other_branch");

    // the owner reads the whole business, and still nothing outside it
    const owner = (await trail(await login("j.masri"))).json();
    expect(owner.scope).toBe("business");
    const ownerSeen = owner.events.map((e: { action: string }) => e.action);
    expect(ownerSeen).toContain("probe.other_branch");
    expect(ownerSeen).not.toContain("probe.other_tenant");
    expect(ownerSeen).not.toContain("probe.other_entity");
  });

  it("names the person, CurrencyDesk support, or the system, and never an id", async () => {
    await write({ action: "admin.password_reset", actorId: "platform-admin-7", detail: { staffId: "m.costa" } });
    await write({ action: "rates.auto_publish", actorId: null });
    const events = (await trail(await login("j.masri"))).json().events as { action: string; actor: string }[];
    expect(events.find((e) => e.action === "admin.password_reset")!.actor).toBe("CurrencyDesk support");
    expect(events.find((e) => e.action === "rates.auto_publish")!.actor).toBe("System");
    expect(JSON.stringify(events)).not.toContain("platform-admin-7");
  });
});

describe("what is sent", () => {
  it("sends the allowed detail and none of the rest", async () => {
    await write({
      action: "probe.detail",
      detail: { staffId: "n.demir", role: "teller", email: "private@example.com", ip: "203.0.113.9", userAgent: "Mozilla/5.0 probe", sessionId: "sess-secret", codes: ["111111"], nested: { reason: "hidden" } },
    });
    const res = await trail(await login("j.masri"));
    const event = (res.json().events as { action: string; detail: string }[]).find((e) => e.action === "probe.detail")!;
    expect(event.detail).toBe("n.demir · teller");
    for (const secret of ["private@example.com", "203.0.113.9", "Mozilla", "sess-secret", "111111", "hidden"]) {
      expect(res.body).not.toContain(secret);
    }
    expect(String(res.headers["cache-control"])).toContain("no-store");
  });

  it("builds the line from plain values only, and cuts a long one", () => {
    expect(auditDetailLine({ reason: "x".repeat(200) }).length).toBe(80);
    expect(auditDetailLine({ reason: { deep: "no" }, count: 3, currencies: ["USD", "EUR"] })).toBe("USD, EUR · 3");
    expect(auditDetailLine(null)).toBe("");
    expect(auditDetailLine(["staffId"])).toBe("");
  });

  it("writes a ledger row without internal ids, and balances as words", () => {
    const id = "cli_0ed854f9-2599-4474-ba9c-b5a8be8fcaf6";
    expect(ledgerDetailLine(id, `${id} · individual · James Okonkwo`)).toBe("individual · James Okonkwo");
    expect(ledgerDetailLine("till-01", '{"CAD":"25000.00","USD":"12000.00"}')).toBe("till-01 · CAD 25000.00, USD 12000.00");
    expect(ledgerDetailLine("CD-261208-eb3376", null)).toBe("CD-261208-eb3376");
    expect(ledgerDetailLine("till_session_73a9596f-4d23-4543-9c26-195fe8aba9b3", "session=1")).toBe("session=1");
    expect(ledgerDetailLine("x", "y".repeat(400)).length).toBe(200);
  });

  it("says what an act is in words", () => {
    expect(auditLabel("auth.login")).toBe("Signed in");
    expect(auditLabel("transaction.post")).toBe("Transaction posted");
    expect(auditLabel("something.new_here")).toBe("Something new here");
  });
});

describe("paging", () => {
  it("returns every row exactly once, newest first, across pages", async () => {
    const base = Date.UTC(2031, 0, 1, 12, 0, 0);
    // forty rows; the first ten share one millisecond, which is where a careless cursor loses rows
    for (let i = 0; i < 40; i++) await write({ action: "probe.page", at: new Date(base + (i < 10 ? 0 : i * 1000)) });
    const owner = await login("j.masri");
    const seen: string[] = [];
    let before = "";
    for (let guard = 0; guard < 20; guard++) {
      const res = await trail(owner, `?limit=7${before ? `&before=${before}` : ""}`);
      expect(res.statusCode).toBe(200);
      const body = res.json() as { events: { id: string; action: string; at: string }[]; nextBefore: string | null };
      expect(body.events.length).toBeLessThanOrEqual(7);
      const times = body.events.map((e) => Date.parse(e.at));
      expect([...times].sort((a, b) => b - a)).toEqual(times);
      seen.push(...body.events.filter((e) => e.action === "probe.page").map((e) => e.id));
      if (!body.nextBefore) break;
      before = body.nextBefore;
      // stop once we are past the rows this test wrote
      if (seen.length === 40) break;
    }
    expect(seen.length).toBe(40);
    expect(new Set(seen).size).toBe(40);
  });

  it("refuses a limit or a cursor that is not one", async () => {
    const owner = await login("j.masri");
    expect((await trail(owner, "?limit=0")).statusCode).toBe(400);
    expect((await trail(owner, "?limit=abc")).statusCode).toBe(400);
    expect((await trail(owner, "?before=yesterday")).statusCode).toBe(400);
    expect((await trail(owner, "?limit=100000")).statusCode).toBe(200);
  });
});
