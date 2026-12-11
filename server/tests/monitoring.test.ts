/* Error monitoring and the public status answer. Full app against PGlite.

   What is proved: a request that fails with a 5xx is kept as one counted
   row; a 4xx is not; the row and the alert hold the error's class, the
   registered route and code locations, and never the error's message or
   the URL that was asked for; the same failure is emailed once, not once
   per request; the list is the platform team's only; and GET /api/status
   is public, says nothing about the build, and follows what the process
   has seen. */
import { afterAll, beforeAll, beforeEach, describe as group, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { sql } from "drizzle-orm";
import { createDb, type DbHandle } from "../src/db/index.js";
import { seed, DEMO } from "../src/seed.js";
import { buildApp } from "../src/app.js";
import { ALERTS_PER_HOUR, alertEmail, alertRecipients, describe, recordServerError, resetAlerts, shouldAlert, stackFrames } from "../src/monitoring/errors.js";
import { DATABASE_FAILURE_WINDOW_MS, RATES_STALE_MS, noteDatabase, noteRates, noteRatesOff, publicStatus, resetSignals } from "../src/monitoring/signals.js";
import { notifyBocFeed } from "../src/monitoring/boc-alert.js";

let handle: DbHandle;
let app: FastifyInstance;
let logged: string[] = [];

const SECRET = "owner@privateshop.example 4111-1111 hunter2";
const rows = async () => (await handle.db.execute(sql`SELECT * FROM server_errors ORDER BY first_seen`)).rows as Record<string, unknown>[];
const settle = async (want: (found: Record<string, unknown>[]) => boolean) => {
  for (let i = 0; i < 100; i++) {
    const found = await rows();
    if (want(found)) return found;
    await new Promise((r) => setTimeout(r, 20));
  }
  return rows();
};
const login = async (staffId: string) => {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password: DEMO.password, tenantId: DEMO.tenantId } });
  expect(res.statusCode).toBe(200);
  return { cdos_session: res.cookies.find((c) => c.name === "cdos_session")!.value };
};

beforeAll(async () => {
  process.env.PGLITE_MEMORY = "1";
  process.env.SEED_PASSWORD = "yorkville";
  process.env.PLATFORM_ADMIN_EMAILS = "j.masri";
  vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logged.push(a.join(" ")); });
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  handle = await createDb();
  await seed(handle.db);
  const { seedOwner } = await import("../src/platform/team.js");
  await seedOwner(handle.db);
  app = await buildApp(handle.db);
  app.get("/__test/boom/:clientId", async () => { throw new Error(SECRET); });
  app.get("/__test/refused/:clientId", async (_req, reply) => reply.code(503).send({ error: "temporarily_unavailable" }));
  app.get("/__test/bad/:clientId", async (_req, reply) => reply.code(422).send({ error: "invalid_request" }));
  const { DrizzleQueryError } = await import("drizzle-orm");
  const databaseFailure = (code: string, message: string) => {
    const cause = Object.assign(new Error(message), { code });
    return new DrizzleQueryError("select 1", [], cause);
  };
  app.get("/__test/shutdown", async () => { throw databaseFailure("57P01", "terminating connection due to administrator command"); });
  app.get("/__test/db-unique", async () => { throw databaseFailure("23505", "duplicate key value violates unique constraint"); });
});
afterAll(async () => {
  await app.close();
  await handle.close();
  vi.restoreAllMocks();
  delete process.env.PLATFORM_ADMIN_EMAILS;
  delete process.env.ERROR_ALERT_EMAILS;
});
beforeEach(async () => {
  logged = [];
  resetAlerts();
  resetSignals();
  delete process.env.ERROR_ALERT_EMAILS;
  await handle.db.execute(sql`DELETE FROM server_errors`);
});

group("what is read from an error", () => {
  it("takes code locations from the stack and never the message", () => {
    const error = new Error(SECRET);
    const frames = stackFrames(error);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toMatch(/tests\/monitoring\.test\.ts:\d+\)$/);
    expect(frames.join("\n")).not.toContain("hunter2");
    expect(frames.join("\n")).not.toContain("node_modules");
    expect(stackFrames("not an error")).toEqual([]);
    const multi = new Error(`line one\n    at ${SECRET} (/srv/x.ts:1:1)`);
    expect(stackFrames(multi).join("\n")).not.toContain("hunter2");
  });

  it("gives the same failure the same fingerprint, whatever its message", () => {
    const make = (message: string) => { const e = new Error(message); e.stack = `Error: ${message}\n    at handler (/app/server/src/routes/x.ts:10:5)`; return e; };
    const a = describe({ kind: "request", where: "/api/x/:id", method: "get", status: 500, error: make("for client A") });
    const b = describe({ kind: "request", where: "/api/x/:id", method: "GET", status: 500, error: make("for client B") });
    const c = describe({ kind: "request", where: "/api/y/:id", method: "GET", status: 500, error: make("for client A") });
    expect(a.fingerprint).toBe(b.fingerprint);
    expect(a.fingerprint).not.toBe(c.fingerprint);
    expect(a.fingerprint).toMatch(/^[0-9a-f]{20}$/);
    expect(JSON.stringify(a)).not.toContain("client A");
  });
});

group("what is kept", () => {
  it("keeps a failed request as one counted row, with the route as registered", async () => {
    const first = await app.inject({ method: "GET", url: "/__test/boom/cli_7f3a-private?email=someone@example.com" });
    expect(first.statusCode).toBe(500);
    let found = await settle((r) => r.length === 1);
    expect(found.length).toBe(1);
    expect(found[0]).toMatchObject({ kind: "request", name: "Error", where_at: "/__test/boom/:clientId", method: "GET", status: 500, count: 1 });

    await app.inject({ method: "GET", url: "/__test/boom/cli_another" });
    found = await settle((r) => Number(r[0]?.count) === 2);
    expect(found.length).toBe(1);
    expect(Number(found[0]!.count)).toBe(2);

    const kept = JSON.stringify(found);
    for (const secret of ["hunter2", "privateshop", "4111", "cli_7f3a-private", "cli_another", "someone@example.com"]) expect(kept).not.toContain(secret);
  });

  it("does not keep SQLSTATE 57P01, and still keeps any other database failure", async () => {
    process.env.ERROR_ALERT_EMAILS = "ops@currencydesk.example";
    const shut = await app.inject({ method: "GET", url: "/__test/shutdown" });
    expect(shut.statusCode).toBe(500);
    expect(shut.json()).toEqual({ error: "temporarily_unavailable" });
    await new Promise((r) => setTimeout(r, 50));
    expect(await rows()).toEqual([]);
    expect(logged.filter((l) => l.includes("[email simulated]"))).toEqual([]);
    expect(logged.join("\n")).not.toContain("administrator command");
    /* The connection was closed, so the status answer says the database
       did not answer. That is not the same as filing an application error. */
    expect((await app.inject({ method: "GET", url: "/api/status" })).json().components.database).toBe("down");

    const unique = await app.inject({ method: "GET", url: "/__test/db-unique" });
    expect(unique.statusCode).toBe(500);
    const found = await settle((r) => r.length === 1);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "request", name: "DrizzleQueryError", sql_state: "23505", where_at: "/__test/db-unique", status: 500 });
    expect(JSON.stringify(found)).not.toContain("duplicate key");
  });

  it("keeps a 5xx that was sent without a throw, and does not keep a 4xx", async () => {
    expect((await app.inject({ method: "GET", url: "/__test/refused/cli_1" })).statusCode).toBe(503);
    expect((await app.inject({ method: "GET", url: "/__test/bad/cli_1" })).statusCode).toBe(422);
    expect((await app.inject({ method: "GET", url: "/api/nothing-here" })).statusCode).toBe(404);
    expect((await app.inject({ method: "GET", url: "/api/staff" })).statusCode).toBe(401);
    const found = await settle((r) => r.length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    expect((await rows()).length).toBe(1);
    expect(found[0]).toMatchObject({ kind: "response", where_at: "/__test/refused/:clientId", status: 503 });
  });

  it("never throws, even when the table cannot be written", async () => {
    const broken = { execute: async () => { throw new Error("database is gone"); } } as unknown as typeof handle.db;
    const result = await recordServerError(broken, { kind: "job", where: "nightly", error: new Error("x") });
    expect(result.count).toBeNull();
  });
});

group("who is told", () => {
  it("emails one failure once, not once per request, and says nothing private", async () => {
    process.env.ERROR_ALERT_EMAILS = "ops@currencydesk.example";
    for (let i = 0; i < 4; i++) await app.inject({ method: "GET", url: `/__test/boom/cli_${i}` });
    await settle((r) => Number(r[0]?.count) === 4);
    const mails = logged.filter((l) => l.includes("[email simulated]") && l.includes("ops@currencydesk.example"));
    expect(mails.length).toBe(1);
    expect(mails[0]).toContain("/__test/boom/:clientId");
    expect(mails[0]).not.toContain("hunter2");
    expect(mails[0]).not.toContain("cli_0");
  });

  it("stops at a number of emails an hour, whatever is failing", () => {
    const now = Date.UTC(2026, 11, 8, 12);
    let sent = 0;
    for (let i = 0; i < 40; i++) if (shouldAlert(`fp${i}`, now + i)) sent++;
    expect(sent).toBe(ALERTS_PER_HOUR);
    expect(shouldAlert("fp0", now + 30 * 60_000)).toBe(false);
    expect(shouldAlert("fp0", now + 61 * 60_000)).toBe(true);
  });

  it("reads who to tell from ERROR_ALERT_EMAILS, then the platform owners, and an empty value means nobody", () => {
    expect(alertRecipients({ ERROR_ALERT_EMAILS: "a@x.ca, not-an-address, b@y.ca", PLATFORM_ADMIN_EMAILS: "c@z.ca" })).toEqual(["a@x.ca", "b@y.ca"]);
    expect(alertRecipients({ PLATFORM_ADMIN_EMAILS: "c@z.ca" })).toEqual(["c@z.ca"]);
    expect(alertRecipients({ ERROR_ALERT_EMAILS: "", PLATFORM_ADMIN_EMAILS: "c@z.ca" })).toEqual([]);
  });

  it("emails the desk that the board mid is used, and does not copy the feed", async () => {
    process.env.ERROR_ALERT_EMAILS = "ops@currencydesk.example";
    expect(await notifyBocFeed(handle.db, "failed")).toBe(true);
    expect(await notifyBocFeed(handle.db, "date_gap")).toBe(true);
    const mails = logged.filter((l) => l.includes("[email simulated]") && l.includes("ops@currencydesk.example"));
    expect(mails.some((l) => l.includes("pull failed") && l.includes("board mid"))).toBe(true);
    expect(mails.some((l) => l.includes("6 or more days old") && l.includes("board mid"))).toBe(true);
    expect(mails.join("\n")).not.toMatch(/HTTP|postgres:|password|secret/i);
  });

  it("writes an alert from the class, the place and the count", () => {
    const mail = alertEmail(describe({ kind: "request", where: "/api/x/:id", method: "POST", status: 500, error: new Error(SECRET) }), 3, "live", "abc1234");
    expect(mail.subject).toBe("[CurrencyDesk live] Error at POST /api/x/:id");
    expect(mail.text).toContain("Seen: 3 times");
    expect(mail.text).toContain("commit abc1234");
    expect(mail.text + mail.html).not.toContain("hunter2");
  });
});

group("the list in the admin panel", () => {
  it("is the platform team's only, and a resolved failure comes back if it happens again", async () => {
    await app.inject({ method: "GET", url: "/__test/boom/cli_1" });
    await settle((r) => r.length === 1);
    expect((await app.inject({ method: "GET", url: "/api/admin/errors" })).statusCode).toBe(401);
    expect((await app.inject({ method: "GET", url: "/api/admin/errors", cookies: await login("m.costa") })).statusCode).toBe(403);

    const admin = await login("j.masri");
    const list = (await app.inject({ method: "GET", url: "/api/admin/errors", cookies: admin })).json().errors;
    expect(list.length).toBe(1);
    expect(list[0]).toMatchObject({ whereAt: "/__test/boom/:clientId", count: 1, resolvedAt: null });
    expect(Array.isArray(list[0].frames)).toBe(true);

    const health = (await app.inject({ method: "GET", url: "/api/admin/health", cookies: admin })).json();
    expect(health.checks.find((c: { id: string }) => c.id === "errors")).toMatchObject({ state: "warn" });

    const resolved = await app.inject({ method: "POST", url: `/api/admin/errors/${list[0].fingerprint}/resolve`, cookies: admin });
    expect(resolved.statusCode, resolved.body).toBe(200);
    expect((await app.inject({ method: "POST", url: "/api/admin/errors/not-a-fingerprint/resolve", cookies: admin })).statusCode).toBe(404);
    const after = (await app.inject({ method: "GET", url: "/api/admin/health", cookies: admin })).json();
    expect(after.checks.find((c: { id: string }) => c.id === "errors")).toMatchObject({ state: "ok" });

    await app.inject({ method: "GET", url: "/__test/boom/cli_2" });
    const again = await settle((r) => Number(r[0]?.count) === 2);
    expect(again[0]!.resolved_at).toBeNull();
  });
});

group("GET /api/status", () => {
  it("is public and says nothing about the build", async () => {
    const res = await app.inject({ method: "GET", url: "/api/status" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(Object.keys(body).sort()).toEqual(["components", "ok", "service"]);
    expect(Object.keys(body.components).sort()).toEqual(["api", "boc", "database", "rates"]);
    expect(body.components.boc).toBe("stale");
    expect(res.body).not.toMatch(/lastPulled|newestDate/);
    expect(res.body).not.toMatch(/commit|migration|version/i);
  });

  it("knows nothing until something has happened, then follows what it saw", async () => {
    expect((await app.inject({ method: "GET", url: "/api/status" })).json().components).toEqual({ api: "up", database: "unknown", rates: "unknown", boc: "stale" });
    const cookies = await login("m.costa");
    await app.inject({ method: "GET", url: "/api/auth/me", cookies });
    expect((await app.inject({ method: "GET", url: "/api/status" })).json().components.database).toBe("up");
  });

  it("reads the database as down after a failure with no success since, and forgets after the window", () => {
    const t = Date.UTC(2026, 11, 8, 12);
    noteDatabase(true, t);
    noteDatabase(false, t + 1000);
    expect(publicStatus(t + 2000)).toMatchObject({ ok: false, components: { database: "down" } });
    noteDatabase(true, t + 3000);
    expect(publicStatus(t + 4000).components.database).toBe("up");
    noteDatabase(false, t + 5000);
    expect(publicStatus(t + 5000 + DATABASE_FAILURE_WINDOW_MS + 1).components.database).toBe("up");
  });

  it("reads rates as up after a pull, stale when pulls stop, and unknown when the sync is off", () => {
    const t = Date.UTC(2026, 11, 8, 12);
    noteRates(false, t);
    expect(publicStatus(t).components.rates).toBe("stale");
    noteRates(true, t + 1000);
    expect(publicStatus(t + 2000).components.rates).toBe("up");
    expect(publicStatus(t + 1000 + RATES_STALE_MS + 1).components.rates).toBe("stale");
    noteRatesOff();
    expect(publicStatus(t + 2000).components.rates).toBe("unknown");
  });
});
