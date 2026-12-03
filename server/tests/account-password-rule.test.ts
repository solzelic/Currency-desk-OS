/* Issue #860. Owners and platform admins keep a password.
   The rule is enforced on the server. Tellers stay on the old minimum. */
import { createHash, generateKeyPairSync, randomUUID, sign as signData } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createDb, schema, type DbHandle } from "../src/db/index.js";
import { buildApp } from "../src/app.js";
import { hashPassword, verifyPassword } from "../src/auth/password.js";
import { applyResetStaffPassword } from "../src/auth/break-glass.js";
import { ensurePlatformAdmin } from "../src/admin-bootstrap.js";
import { setPrivilegedPasswordLookup } from "../src/auth/account-password.js";
import { clearJwksCache, type FetchJson } from "../src/auth/oidc.js";
import { setSsoHttp } from "../src/auth/sso-flow.js";
import { seed, DEMO } from "../src/seed.js";
import { forget as forgetCooldown } from "../src/cooldown.js";

const ORIGIN = "https://currencydesk-staging.onrender.com";
const TID = "22222222-2222-2222-2222-222222222222";
const googleKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const msKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const googleJwk = { ...googleKeys.publicKey.export({ format: "jwk" }), kid: "g1", alg: "RS256", use: "sig" };
const msJwk = { ...msKeys.publicKey.export({ format: "jwk" }), kid: "m1", alg: "RS256", use: "sig" };
let nextClaims: Record<string, unknown> = {};
let nextKid: "g1" | "m1" = "g1";

function idToken(claims: Record<string, unknown>, kid: "g1" | "m1"): string {
  const key = kid === "g1" ? googleKeys.privateKey : msKeys.privateKey;
  const h = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return `${h}.${p}.${signData("RSA-SHA256", Buffer.from(`${h}.${p}`), key).toString("base64url")}`;
}

const http: FetchJson = async (url, init) => {
  const href = String(url);
  if (init.method === "POST") return { id_token: idToken(nextClaims, nextKid), access_token: "should-not-be-stored", refresh_token: "should-not-be-stored" };
  if (href.includes("googleapis")) return { keys: [googleJwk] };
  if (href.includes("microsoftonline")) return { keys: [msJwk] };
  throw new Error(`unexpected ${href}`);
};

const sha1 = (pw: string) => createHash("sha1").update(pw, "utf8").digest("hex").toUpperCase();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

let handle: DbHandle;
let app: FastifyInstance;
const saved: Record<string, string | undefined> = {};
const logged: string[] = [];

beforeAll(async () => {
  process.env.PGLITE_MEMORY = "1";
  process.env.SEED_PASSWORD = "yorkville";
  delete process.env.RESEND_API_KEY;
  delete process.env.EMAIL_FROM;
  process.env.EARLY_ACCESS_OPEN = "1";
  process.env.PLATFORM_ADMIN_EMAILS = "j.masri";
  for (const key of ["SIGNIN_GOOGLE", "SIGNIN_MICROSOFT", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "MICROSOFT_CLIENT_ID", "MICROSOFT_CLIENT_SECRET", "SSO_SIGNIN_REDIRECT_URI", "SSO_LINK_REDIRECT_URI"]) {
    saved[key] = process.env[key];
  }
  process.env.SIGNIN_GOOGLE = "1";
  process.env.SIGNIN_MICROSOFT = "1";
  process.env.GOOGLE_CLIENT_ID = "google-client";
  process.env.GOOGLE_CLIENT_SECRET = "google-secret";
  process.env.MICROSOFT_CLIENT_ID = "ms-client";
  process.env.MICROSOFT_CLIENT_SECRET = "ms-secret";
  process.env.SSO_SIGNIN_REDIRECT_URI = `${ORIGIN}/auth/sso/callback`;
  process.env.SSO_LINK_REDIRECT_URI = `${ORIGIN}/auth/sso/link/callback`;
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { logged.push(args.join(" ")); });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  handle = await createDb();
  await seed(handle.db);
  app = await buildApp(handle.db);
  setSsoHttp(http);
});

afterEach(() => setPrivilegedPasswordLookup(null));

afterAll(async () => {
  setSsoHttp(null);
  setPrivilegedPasswordLookup(null);
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  delete process.env.EARLY_ACCESS_OPEN;
  delete process.env.PLATFORM_ADMIN_EMAILS;
  await app.close();
  await handle.close();
  vi.restoreAllMocks();
});

function sessionOf(res: { cookies: { name: string; value: string }[] }) {
  const token = res.cookies.find((item) => item.name === "cdos_session")?.value;
  if (!token) throw new Error("no session cookie");
  return { token, header: `cdos_session=${token}`, cookies: { cdos_session: token } };
}

async function login(staffId: string, password: string, tenantId = DEMO.tenantId) {
  const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password, tenantId } });
  expect(res.statusCode, res.body).toBe(200);
  return sessionOf(res);
}

async function loginByCode(staffId: string, password: string, tenantId: string) {
  forgetCooldown();
  const start = await app.inject({
    method: "POST", url: "/api/auth/login/start",
    payload: { staffId, password, tenantId },
  });
  expect(start.statusCode, start.body).toBe(200);
  const proof = start.cookies.find((item) => item.name === "cdos_login_proof")?.value;
  const code = [...logged].reverse().find((line) => line.includes(`to=${staffId}`))?.match(/\b(\d{6})\b/)?.[1];
  expect(proof, start.body).toBeTruthy();
  expect(code, logged.slice(-3).join("\n")).toBeTruthy();
  const verified = await app.inject({
    method: "POST", url: "/api/auth/login/verify",
    cookies: { cdos_login_proof: proof! },
    payload: { staffId, code, tenantId },
  });
  expect(verified.statusCode, verified.body).toBe(200);
  return sessionOf(verified);
}

async function hashOf(staffId: string): Promise<string> {
  const row = (await handle.db.select({ passwordHash: schema.staffUsers.passwordHash }).from(schema.staffUsers).where(eq(schema.staffUsers.staffId, staffId)).limit(1))[0];
  if (!row) throw new Error(`missing ${staffId}`);
  return row.passwordHash;
}

async function makeDeskUser(role: "administrator" | "teller", staffId: string, password: string) {
  const id = randomUUID().slice(0, 8);
  const tenantId = `tnt-${id}`;
  const legalEntityId = `le-${id}`;
  const branchId = `br-${id}`;
  const userId = `${tenantId}:${staffId}`;
  await handle.db.insert(schema.tenants).values({ id: tenantId, name: `Desk ${id}` });
  await handle.db.insert(schema.legalEntities).values({ id: legalEntityId, tenantId, name: `LE ${id}`, jurisdiction: "FINTRAC" });
  await handle.db.insert(schema.branches).values({ id: branchId, tenantId, legalEntityId, name: "Main", province: "ON" });
  await handle.db.insert(schema.staffUsers).values({
    id: userId, tenantId, legalEntityId, branchId, staffId, name: staffId, role,
    authorizedBranchIds: [branchId], passwordHash: await hashPassword(password),
    mustChangePassword: false, passwordUpdatedAt: new Date(),
  });
  return { tenantId, userId, staffId, password };
}

describe("owner and platform admin password rule", () => {
  it("refuses to remove the password for an owner or platform admin, and does not apply that refusal to a teller", async () => {
    const owner = await makeDeskUser("administrator", "owner.keep", "correct horse battery");
    const teller = await makeDeskUser("teller", "teller.keep", "eightchr");
    const operator = "operator-keep@currencydesk.test";
    expect(await ensurePlatformAdmin(handle.db, operator, "correct horse battery")).toBe("created");
    const platformRow = (await handle.db.select().from(schema.staffUsers).where(eq(schema.staffUsers.staffId, operator)).limit(1))[0]!;
    await handle.db.insert(schema.staffUsers).values({
      ...platformRow, id: "tnt-platform:p.admin", staffId: "p.admin", name: "Platform Admin", cdId: null,
      passwordHash: await hashPassword("correct horse battery"),
    });

    for (const [staffId, password, tenantId] of [
      [owner.staffId, owner.password, owner.tenantId],
      ["p.admin", "correct horse battery", "tnt-platform"],
    ] as const) {
      const before = await hashOf(staffId);
      const session = await login(staffId, password, tenantId);
      const removed = await app.inject({ method: "POST", url: "/api/auth/password/disconnect", cookies: session.cookies });
      expect(removed.statusCode, staffId).toBe(409);
      expect(removed.json()).toMatchObject({ error: "password_required" });
      expect(await hashOf(staffId)).toBe(before);
      expect(await verifyPassword(password, before)).toBe(true);
    }

    const tellerSession = await login(teller.staffId, teller.password, teller.tenantId);
    const beforeTeller = await hashOf(teller.staffId);
    const tellerRemoved = await app.inject({ method: "POST", url: "/api/auth/password/disconnect", cookies: tellerSession.cookies });
    expect(tellerRemoved.statusCode).toBe(404);
    expect(tellerRemoved.json().error).not.toBe("password_required");
    expect(await hashOf(teller.staffId)).toBe(beforeTeller);
  });

  it("requires 12 characters, accepts 64 and more including spaces and Unicode, and has no composition rule or expiry", async () => {
    const owner = await makeDeskUser("administrator", "owner.len", "correct horse battery");
    const session = await login(owner.staffId, owner.password, owner.tenantId);
    const aged = new Date(Date.now() - 400 * 24 * 60 * 60 * 1000);
    await handle.db.update(schema.staffUsers).set({ passwordUpdatedAt: aged, mustChangePassword: false }).where(eq(schema.staffUsers.id, owner.userId));
    const still = await app.inject({ method: "GET", url: "/api/auth/me", cookies: session.cookies });
    expect(still.statusCode).toBe(200);
    expect(still.json().user.mustChangePassword).toBe(false);

    const tooShort = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: owner.password, newPassword: "elevenchars" },
    });
    expect(tooShort.statusCode).toBe(422);
    expect(tooShort.json().error).toBe("password_too_short");

    const lower = "abcdefghijkl";
    const changed = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: owner.password, newPassword: lower },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    expect(await verifyPassword(lower, await hashOf(owner.staffId))).toBe(true);

    const spaced = `${" ".repeat(4)}${"k".repeat(60)}`;
    expect([...spaced].length).toBeGreaterThanOrEqual(64);
    const long = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: lower, newPassword: spaced },
    });
    expect(long.statusCode, long.body).toBe(200);

    const unicode = `café ${"m".repeat(60)}`;
    expect([...unicode.normalize("NFC")].length).toBeGreaterThanOrEqual(64);
    const withMark = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: spaced, newPassword: unicode },
    });
    expect(withMark.statusCode, withMark.body).toBe(200);
    expect(await verifyPassword(unicode, await hashOf(owner.staffId))).toBe(true);

    const tooLong = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: unicode, newPassword: "n".repeat(257) },
    });
    expect(tooLong.statusCode).toBe(422);
    expect(tooLong.json().error).toBe("password_too_long");

    const teller = await makeDeskUser("teller", "teller.len", "eightchr");
    const tellerSession = await login(teller.staffId, teller.password, teller.tenantId);
    const tellerChange = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: tellerSession.cookies,
      payload: { currentPassword: "eightchr", newPassword: "eightchr" },
    });
    expect(tellerChange.statusCode, tellerChange.body).toBe(200);
  });

  it("rejects an obvious password and a known-breached password, and allows a change when the range service is down", async () => {
    const owner = await makeDeskUser("administrator", "owner.list", "correct horse battery");
    const session = await login(owner.staffId, owner.password, owner.tenantId);
    const obvious = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: owner.password, newPassword: "currencydesk1!" },
    });
    expect(obvious.statusCode).toBe(422);
    expect(obvious.json().error).toBe("password_obvious");

    const leaked = "harbour tide lantern zz";
    setPrivilegedPasswordLookup(async (prefix) => {
      const hex = sha1(leaked);
      const pad = "00000000000000000000000000000000000:0";
      return hex.startsWith(prefix) ? `${hex.slice(5)}:4\n${pad}` : pad;
    });
    const breached = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: owner.password, newPassword: leaked },
    });
    expect(breached.statusCode).toBe(422);
    expect(breached.json().error).toBe("password_breached");
    expect(await verifyPassword(owner.password, await hashOf(owner.staffId))).toBe(true);

    setPrivilegedPasswordLookup(async () => { throw new Error("down"); });
    const fallback = "harbour tide lantern ok";
    const allowed = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: owner.password, newPassword: fallback },
    });
    expect(allowed.statusCode, allowed.body).toBe(200);
    const audit = (await handle.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.actorId, owner.userId)));
    const row = audit.find((item) => item.action === "auth.password_changed" && (item.detail as { breachCheck?: string }).breachCheck === "unavailable");
    expect(row?.detail).toMatchObject({ proof: "current_password", breachCheck: "unavailable" });
    expect(JSON.stringify(row)).not.toContain(fallback);
  });

  it("requires the current password or a recent step-up, and writes an audit row", async () => {
    const owner = await makeDeskUser("administrator", "owner.proof", "correct horse battery");
    const session = await login(owner.staffId, owner.password, owner.tenantId);
    const missing = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { newPassword: "abcdefghijkl" },
    });
    expect(missing.statusCode).toBe(403);
    expect(missing.json().error).toBe("reauth_required");

    const wrong = await app.inject({
      method: "POST", url: "/api/auth/stepup", headers: { cookie: session.header },
      payload: { password: "not-the-password" },
    });
    expect(wrong.statusCode).toBe(401);
    const stepped = await app.inject({
      method: "POST", url: "/api/auth/stepup", headers: { cookie: session.header },
      payload: { password: owner.password },
    });
    expect(stepped.statusCode, stepped.body).toBe(200);

    const lied = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { currentPassword: "not-the-password", newPassword: "abcdefghijkl" },
    });
    expect(lied.statusCode).toBe(401);

    const viaStep = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { newPassword: "abcdefghijkl" },
    });
    expect(viaStep.statusCode, viaStep.body).toBe(200);
    const written = (await handle.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.actorId, owner.userId)))
      .filter((item) => item.action === "auth.password_changed");
    expect(written.some((item) => (item.detail as { proof?: string }).proof === "step_up")).toBe(true);
    expect(JSON.stringify(written)).not.toContain("abcdefghijkl");

    await handle.db.update(schema.sessions).set({ stepUpAt: new Date(Date.now() - 6 * 60 * 1000) }).where(eq(schema.sessions.tokenHash, sha256(session.token)));
    const stale = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: session.cookies,
      payload: { newPassword: "correct horse next" },
    });
    expect(stale.statusCode).toBe(403);
    expect(stale.json().error).toBe("reauth_required");
  });

  it("checks a chosen password on staff create, staff reset, emailed reset, signup, a hand-built desk, break-glass, and bootstrap", async () => {
    const mgr = await login("j.masri", DEMO.password);
    const createdShort = await app.inject({
      method: "POST", url: "/api/staff", cookies: mgr.cookies,
      payload: { staffId: "k.owner", name: "K. Owner", role: "administrator", password: "short-pass1" },
    });
    expect(createdShort.statusCode).toBe(422);
    expect(createdShort.json().error).toBe("password_too_short");

    const created = await app.inject({
      method: "POST", url: "/api/staff", cookies: mgr.cookies,
      payload: { staffId: "k.owner", name: "K. Owner", role: "administrator", password: "abcdefghijkl" },
    });
    expect(created.statusCode, created.body).toBe(201);
    const obvious = await app.inject({
      method: "POST", url: "/api/staff/k.owner/password", cookies: mgr.cookies,
      payload: { password: "passwordpassword" },
    });
    expect(obvious.statusCode).toBe(422);
    expect(obvious.json().error).toBe("password_obvious");
    const reset = await app.inject({
      method: "POST", url: "/api/staff/k.owner/password", cookies: mgr.cookies,
      payload: { password: "correct horse" },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    const staffAudit = await handle.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "staff.password_reset"));
    expect(staffAudit.length).toBeGreaterThan(0);
    expect(JSON.stringify(staffAudit)).not.toContain("correct horse");

    forgetCooldown();
    const email = "owner-reset@rule.test";
    const base = (await handle.db.select().from(schema.staffUsers).where(eq(schema.staffUsers.staffId, "j.masri")).limit(1))[0]!;
    await handle.db.insert(schema.staffUsers).values({
      ...base, id: `${DEMO.tenantId}:${email}`, staffId: email, name: "Reset Owner", cdId: null, role: "administrator",
      passwordHash: await hashPassword("correct horse battery"), mustChangePassword: false,
    });
    logged.length = 0;
    expect((await app.inject({ method: "POST", url: "/api/auth/forgot", payload: { email, tenantId: DEMO.tenantId } })).statusCode).toBe(200);
    const code = [...logged].reverse().find((line) => line.includes(`to=${email}`))?.match(/\b(\d{6})\b/)?.[1];
    expect(code).toBeTruthy();
    const badReset = await app.inject({
      method: "POST", url: "/api/auth/reset",
      payload: { email, code, newPassword: "short-pass1", tenantId: DEMO.tenantId },
    });
    expect(badReset.statusCode).toBe(422);
    const goodReset = await app.inject({
      method: "POST", url: "/api/auth/reset",
      payload: { email, code, newPassword: "harbour tide lantern", tenantId: DEMO.tenantId },
    });
    expect(goodReset.statusCode, goodReset.body).toBe(200);
    const resetAudit = await handle.db.select().from(schema.auditEvents).where(eq(schema.auditEvents.action, "auth.reset_completed"));
    expect(JSON.stringify(resetAudit)).not.toContain("harbour tide lantern");

    const signupShort = await app.inject({
      method: "POST", url: "/api/signup",
      payload: { businessName: "Rule FX", ownerName: "Ada", email: "ada-short@rule.test", password: "short-pass1", slug: "rulefx-short" },
    });
    expect(signupShort.statusCode).toBe(422);
    expect(signupShort.json().error).toBe("password_too_short");
    const signup = await app.inject({
      method: "POST", url: "/api/signup",
      payload: { businessName: "Rule FX", ownerName: "Ada", email: "ada@rule.test", password: "harbour tide lantern", slug: "rulefx" },
    });
    expect(signup.statusCode, signup.body).toBe(201);

    const deskShort = await app.inject({
      method: "POST", url: "/api/admin/tenants", cookies: mgr.cookies,
      payload: { businessName: "Hand Co", ownerName: "Max", ownerEmail: "max-short@rule.test", slug: "handshort", plan: "basic", password: "short-pass1" },
    });
    expect(deskShort.statusCode).toBe(422);
    const desk = await app.inject({
      method: "POST", url: "/api/admin/tenants", cookies: mgr.cookies,
      payload: { businessName: "Hand Co", ownerName: "Max", ownerEmail: "max@rule.test", slug: "handco", plan: "basic", password: "harbour tide lantern" },
    });
    expect(desk.statusCode, desk.body).toBe(201);

    const glassId = `${DEMO.tenantId}:n.owner`;
    await handle.db.insert(schema.staffUsers).values({
      ...base, id: glassId, staffId: "n.owner", name: "N. Owner", cdId: null, role: "administrator",
      passwordHash: await hashPassword("correct horse battery"),
    });
    const beforeGlass = await hashOf("n.owner");
    expect(await applyResetStaffPassword(handle.db, "n.owner:short-pass1")).toBe("malformed");
    expect(await hashOf("n.owner")).toBe(beforeGlass);
    expect(await applyResetStaffPassword(handle.db, "n.owner:harbour tide lantern")).toBe("reset");
    expect(await verifyPassword("harbour tide lantern", await hashOf("n.owner"))).toBe(true);

    expect(await ensurePlatformAdmin(handle.db, "weak-boot@rule.test", "short-pass1")).toBe("refused");
    const missing = await handle.db.select().from(schema.staffUsers).where(eq(schema.staffUsers.staffId, "weak-boot@rule.test"));
    expect(missing).toHaveLength(0);
    expect(await ensurePlatformAdmin(handle.db, "strong-boot@rule.test", "harbour tide lantern")).toBe("created");

    const supportId = `${DEMO.tenantId}:support@rule.test`;
    await handle.db.insert(schema.staffUsers).values({
      ...base, id: supportId, staffId: "support@rule.test", name: "Support", cdId: null, role: "teller",
      passwordHash: await hashPassword("eightchr"), mustChangePassword: false,
    });
    await handle.db.insert(schema.platformUsers).values({ email: "support@rule.test", name: "Support", role: "support", status: "active", addedBy: "test" });
    const support = await loginByCode("support@rule.test", "eightchr", DEMO.tenantId);
    const supportShort = await app.inject({
      method: "POST", url: "/api/auth/change-password", cookies: support.cookies,
      payload: { currentPassword: "eightchr", newPassword: "ninechars" },
    });
    expect(supportShort.statusCode).toBe(422);
    expect(supportShort.json().error).toBe("password_too_short");
  });

  it("lets Google, Microsoft, and a passkey be added without removing the password", async () => {
    const owner = await makeDeskUser("administrator", "owner.link", "correct horse battery");
    const before = await hashOf(owner.staffId);
    const session = await login(owner.staffId, owner.password, owner.tenantId);
    expect((await app.inject({
      method: "POST", url: "/api/auth/stepup", headers: { cookie: session.header },
      payload: { password: owner.password },
    })).statusCode).toBe(200);

    async function link(provider: "google" | "microsoft", claims: Record<string, unknown>, kid: "g1" | "m1") {
      clearJwksCache();
      const start = await app.inject({
        method: "GET", url: `/api/auth/sso/link/${provider}/start`, headers: { cookie: session.header },
      });
      expect(start.statusCode, start.body).toBe(302);
      const loc = new URL(start.headers.location as string);
      const state = loc.searchParams.get("state") ?? "";
      const nonce = loc.searchParams.get("nonce") ?? "";
      const now = Math.floor(Date.now() / 1000);
      nextKid = kid;
      nextClaims = { aud: kid === "g1" ? "google-client" : "ms-client", exp: now + 300, iat: now, nonce, ...claims };
      const linked = await app.inject({
        method: "GET",
        url: `/auth/sso/link/callback?code=good&state=${state}`,
        headers: { cookie: session.header },
      });
      expect(linked.statusCode, String(linked.headers.location)).toBe(303);
      expect(linked.headers.location).toBe("/app?sso=linked");
    }

    await link("google", { iss: "https://accounts.google.com", sub: `sub-${randomUUID()}`, email_verified: true }, "g1");
    await link("microsoft", {
      iss: `https://login.microsoftonline.com/${TID}/v2.0`,
      sub: "ms-sub-not-a-key",
      oid: randomUUID(),
      tid: TID,
    }, "m1");
    await handle.db.insert(schema.staffPasskeys).values({
      id: `pk-${owner.userId}`, tenantId: owner.tenantId, staffUserId: owner.userId,
      credentialId: `cred-${owner.userId}`, publicKey: "aa", signCount: 0,
    });

    expect(await hashOf(owner.staffId)).toBe(before);
    expect(await verifyPassword(owner.password, before)).toBe(true);
    const methods = await app.inject({ method: "GET", url: "/api/auth/methods", cookies: session.cookies });
    expect(methods.statusCode).toBe(200);
    const connected = new Map((methods.json().methods as { id: string; connected: boolean }[]).map((item) => [item.id, item.connected]));
    expect(connected.get("password")).toBe(true);
    expect(connected.get("google")).toBe(true);
    expect(connected.get("microsoft")).toBe(true);
    expect(connected.get("passkey")).toBe(true);

    const removed = await app.inject({ method: "POST", url: "/api/auth/password/disconnect", cookies: session.cookies });
    expect(removed.statusCode).toBe(409);
    expect(await hashOf(owner.staffId)).toBe(before);
    const identities = await handle.db.select().from(schema.staffIdentities).where(eq(schema.staffIdentities.staffUserId, owner.userId));
    expect(identities.map((row) => row.provider).sort()).toEqual(["google", "microsoft"]);
    const passkeys = await handle.db.select().from(schema.staffPasskeys).where(eq(schema.staffPasskeys.staffUserId, owner.userId));
    expect(passkeys).toHaveLength(1);

    const factor = await app.inject({
      method: "POST", url: "/api/auth/stepup", headers: { cookie: session.header },
      payload: { password: owner.password },
    });
    expect(factor.statusCode).toBe(403);
    expect(factor.json().error).toBe("factor_required");
  });
});
