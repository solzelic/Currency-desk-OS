/* A locked desk is locked on the server (CD-319). Lock desk marks the
   session; the server refuses its work with 423 until the same person's
   right PIN; switching person and signing out stay open; lock and unlock
   are each audited once. */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { createDb, schema, type DbHandle } from "../src/db/index.js";
import { seed, DEMO } from "../src/seed.js";
import { buildApp } from "../src/app.js";
import { hashPin } from "../src/routes/pin.js";

let handle: DbHandle;
let app: FastifyInstance;
const signIn = async (staffId: string) => {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password: DEMO.password } });
  return { cdos_session: res.cookies.find((c) => c.name === "cdos_session")!.value };
};
const call = (cookies: Record<string, string>, method: "GET" | "POST", url: string, payload?: object) =>
  app.inject({ method, url, cookies, payload });
const auditOf = (action: string) => handle.db.select().from(schema.auditEvents)
  .where(and(eq(schema.auditEvents.tenantId, DEMO.tenantId), eq(schema.auditEvents.action, action)));

beforeAll(async () => {
  process.env.PGLITE_MEMORY = "1";
  vi.spyOn(console, "log").mockImplementation(() => {});
  handle = await createDb();
  await seed(handle.db);
  for (const [staffId, pin] of [["m.costa", "4829"], ["r.haddad", "7351"]] as const) {
    await handle.db.update(schema.staffUsers).set({ pinHash: await hashPin(pin), pinMustChange: false })
      .where(eq(schema.staffUsers.staffId, staffId));
  }
  app = await buildApp(handle.db);
});
afterAll(async () => { await app.close(); await handle.close(); vi.restoreAllMocks(); });

describe("A locked desk is locked on the server", () => {
  it("refuses the session's work while locked, and says so on who-am-I", async () => {
    const costa = await signIn("m.costa");
    expect((await call(costa, "GET", "/api/held-deals")).statusCode).toBe(200);
    expect((await call(costa, "GET", "/api/auth/me")).json().deskLocked).toBe(false);

    expect((await call(costa, "POST", "/api/desk/lock")).statusCode).toBe(200);
    const staff = await call(costa, "GET", "/api/held-deals");
    expect(staff.statusCode).toBe(423);
    expect(staff.json()).toEqual({ error: "desk_locked", detail: "The desk is locked. Your PIN unlocks it." });
    expect((await call(costa, "POST", "/api/quotes", { type: "exchange" })).statusCode).toBe(423);
    expect((await call(costa, "GET", "/api/staff")).statusCode).toBe(423);
    expect((await call(costa, "POST", "/api/auth/change-password", { currentPassword: DEMO.password, newPassword: "a-new-one-1234" })).statusCode).toBe(423);
    const me = await call(costa, "GET", "/api/auth/me");
    expect(me.statusCode).toBe(200);
    expect(me.json().deskLocked).toBe(true);

    /* Another person at the same desk is not affected. */
    const haddad = await signIn("r.haddad");
    expect((await call(haddad, "GET", "/api/held-deals")).statusCode).toBe(200);
  });

  it("a wrong PIN and someone else's right PIN leave it locked; the person's own right PIN unlocks", async () => {
    const costa = await signIn("m.costa");
    await call(costa, "POST", "/api/desk/lock");
    await call(costa, "POST", "/api/desk/lock");
    expect((await call(costa, "POST", "/api/staff/pin/verify", { pin: "0000" })).statusCode).toBe(401);
    expect((await call(costa, "GET", "/api/held-deals")).statusCode).toBe(423);
    expect((await call(costa, "POST", "/api/staff/pin/verify", { staffId: "r.haddad", pin: "7351" })).statusCode).toBe(200);
    expect((await call(costa, "GET", "/api/held-deals")).statusCode).toBe(423);

    const before = { lock: (await auditOf("desk.lock")).length, unlock: (await auditOf("desk.unlock")).length };
    expect((await call(costa, "POST", "/api/staff/pin/verify", { pin: "4829" })).statusCode).toBe(200);
    expect((await call(costa, "GET", "/api/held-deals")).statusCode).toBe(200);
    expect((await call(costa, "GET", "/api/auth/me")).json().deskLocked).toBe(false);
    expect((await auditOf("desk.unlock")).length).toBe(before.unlock + 1);
    /* A right PIN on an unlocked desk is not another unlock. */
    await call(costa, "POST", "/api/staff/pin/verify", { pin: "4829" });
    expect((await auditOf("desk.unlock")).length).toBe(before.unlock + 1);
    /* Two Lock desk presses above were one lock. */
    expect((await auditOf("desk.lock")).length).toBe(before.lock);
  });

  it("switching person and signing out stay open on a locked desk", async () => {
    const costa = await signIn("m.costa");
    await call(costa, "POST", "/api/desk/lock");
    /* The switch is reached and answers for itself: a wrong PIN is its own
       401, not the lock's 423. (A full switch needs the ledger database,
       which auth-switch.test.ts covers.) */
    const sw = await call(costa, "POST", "/api/auth/switch", { staffId: "r.haddad", pin: "1111" });
    expect(sw.statusCode, sw.body).toBe(401);
    expect(sw.json().error).not.toBe("desk_locked");

    const again = await signIn("m.costa");
    await call(again, "POST", "/api/desk/lock");
    expect((await call(again, "POST", "/api/auth/logout")).statusCode).toBe(200);
    expect((await call(again, "GET", "/api/held-deals")).statusCode).toBe(401);
  });

  it("without a session there is nothing to lock", async () => {
    expect((await app.inject({ method: "POST", url: "/api/desk/lock" })).statusCode).toBe(401);
  });
});
