/* Didit sandbox adapter. Fixture payloads only. No live key and no network. */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { createDb, schema, type DbHandle } from "../src/db/index.js";
import { DEMO, seed } from "../src/seed.js";
import { buildApp } from "../src/app.js";
import { finishDiditWebhook } from "../src/idv/didit-webhook.js";
import {
  chargeForDiditOutcome, createDiditProvider, diditApiBase, diditDecisionChecks, diditDocWorkflow, diditSessionLink,
  diditWorkflowForTier, parseDiditWebhook, startDiditCheck,
} from "../src/idv/providers/didit.js";
import { DIDIT_CONSENT_VERSION } from "../src/idv/consent-copy.js";
import { reconcileDiditInquiry, reconcilePendingDidit } from "../src/idv/didit-pending.js";
import { finishIdvWebhook } from "../src/idv/webhook-record.js";
import { classifyCheck } from "../src/idv/tiers.js";

const SECRET = "fixture-didit-secret";
const KEY = "fixture-didit-key";
const WORKFLOW = "89c8dc5a-2673-4603-973a-b7172aa33c33";
const DOC = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const AML = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ENV = {
  DIDIT_API_KEY: KEY,
  DIDIT_WEBHOOK_SECRET: SECRET,
  DIDIT_WORKFLOW_ID: WORKFLOW,
};
const RENDER_LIVE = {
  ...ENV,
  RENDER: "true",
  RENDER_EXTERNAL_HOSTNAME: "currencydesk.onrender.com",
};
const NOW = 1_700_000_000_000;
const FIXTURE = readFileSync(join(import.meta.dirname, "fixtures/didit/status-updated.json"));
const SESSION = "11111111-2222-4333-8444-555555555555";

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) out[key] = sortKeys(source[key]);
    return out;
  }
  return value;
}

function mac(body: Buffer, secret = SECRET) {
  return createHmac("sha256", secret).update(body).digest("hex");
}
function headers(body: Buffer, seconds: number, secret = SECRET) {
  return { "content-type": "application/json", "x-timestamp": String(seconds), "x-signature": mac(body, secret) };
}

let handle: DbHandle;
let app: FastifyInstance;
let docApp: FastifyInstance;
let off: FastifyInstance;
let live: FastifyInstance;
const cookies: Record<string, Record<string, string>> = {};

function cookieOf(res: { cookies: { name: string; value: string }[] }) {
  return { cdos_session: res.cookies.find((item) => item.name === "cdos_session")!.value };
}

async function signIn(target: FastifyInstance, staffId: string) {
  const res = await target.inject({
    method: "POST", url: "/api/auth/login",
    payload: { staffId, password: DEMO.password, tenantId: DEMO.tenantId },
  });
  expect(res.statusCode, res.body).toBe(200);
  return cookieOf(res);
}

beforeAll(async () => {
  process.env.PGLITE_MEMORY = "1";
  handle = await createDb();
  await seed(handle.db);
  app = await buildApp(handle.db, {}, undefined, { env: ENV, fetch: fetchStub, sleep: async () => {} });
  docApp = await buildApp(handle.db, {}, undefined, {
    env: { ...ENV, DIDIT_DOC_WORKFLOW_ID: DOC }, fetch: fetchStub, sleep: async () => {},
  });
  off = await buildApp(handle.db, {}, undefined, { env: {}, fetch: fetchStub });
  live = await buildApp(handle.db, {}, undefined, {
    env: RENDER_LIVE,
    fetch: fetchStub,
  });
  cookies.owner = await signIn(app, "j.masri");
  cookies.teller = await signIn(app, "m.costa");
  cookies.off = await signIn(off, "m.costa");
});

afterAll(async () => {
  await app?.close();
  await docApp?.close();
  await off?.close();
  await live?.close();
  await handle?.close();
});

const calls: Array<{ url: string; body: string; key: string }> = [];
let sessionCount = 0;
const decisions = new Map<string, Record<string, unknown>>();
const fetchStub: typeof fetch = async (input, init) => {
  const url = String(input);
  const body = String(init?.body ?? "");
  const key = (init?.headers as Record<string, string>)["x-api-key"] ?? "";
  calls.push({ url, body, key });
  const sent = body ? JSON.parse(body) as { vendor_data?: string } : {};
  const fixed = sent.vendor_data === "ref-didit-1" || sent.vendor_data === "ref-aml";
  sessionCount += 1;
  const id = fixed ? SESSION : `44444444-5555-4666-8777-${String(sessionCount).padStart(12, "0")}`;
  if (url.endsWith("/decision/")) {
    const fromPath = decodeURIComponent(url.split("/v3/session/")[1]?.split("/")[0] ?? id);
    const extra = decisions.get(fromPath) ?? {};
    return new Response(JSON.stringify({
      session_id: fromPath,
      session_url: "https://verify.didit.me/session/fixturetoken",
      full_name: "Fixture Person",
      ...extra,
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  return new Response(JSON.stringify({
    session_id: id,
    url: "https://verify.didit.me/session/fixturetoken",
    full_name: "Fixture Person",
  }), { status: 201, headers: { "content-type": "application/json" } });
};

describe("didit provider", () => {
  const provider = () => {
    const made = createDiditProvider(ENV);
    if (!made) throw new Error("fixture provider");
    return made;
  };
  const seconds = Math.floor(NOW / 1000);

  it("accepts a raw-body signature and rejects a bad one", () => {
    const check = provider();
    expect(check.verifyWebhook({ rawBody: FIXTURE, headers: headers(FIXTURE, seconds), now: NOW })).toBe(true);
    const bad = headers(FIXTURE, seconds);
    bad["x-signature"] = bad["x-signature"].replace(/.$/, (char) => (char === "a" ? "b" : "a"));
    expect(check.verifyWebhook({ rawBody: FIXTURE, headers: bad, now: NOW })).toBe(false);
  });

  it("rejects a stale timestamp and a missing signature", () => {
    const check = provider();
    expect(check.verifyWebhook({ rawBody: FIXTURE, headers: headers(FIXTURE, seconds - 301), now: NOW })).toBe(false);
    expect(check.verifyWebhook({ rawBody: FIXTURE, headers: headers(FIXTURE, seconds + 301), now: NOW })).toBe(false);
    expect(check.verifyWebhook({ rawBody: FIXTURE, headers: { "x-timestamp": String(seconds) }, now: NOW })).toBe(false);
  });

  it("accepts the v2 signature without the raw-body header", () => {
    const check = provider();
    const canonical = JSON.stringify(sortKeys(JSON.parse(FIXTURE.toString("utf8"))));
    const v2 = createHmac("sha256", SECRET).update(canonical, "utf8").digest("hex");
    expect(check.verifyWebhook({
      rawBody: FIXTURE,
      headers: { "x-timestamp": String(seconds), "x-signature-v2": v2 },
      now: NOW,
    })).toBe(true);
    expect(check.verifyWebhook({
      rawBody: FIXTURE,
      headers: { "x-timestamp": String(seconds), "x-signature-v2": v2.replace(/.$/, "0") },
      now: NOW,
    })).toBe(false);
  });

  it("compares the signature with timingSafeEqual", () => {
    const source = readFileSync(join(import.meta.dirname, "../src/idv/providers/didit.ts"), "utf8");
    const body = source.slice(source.indexOf("function macEqual"), source.indexOf("function shortenFloats"));
    expect(body).toContain("timingSafeEqual(");
    expect(body).not.toMatch(/===\s*supplied|supplied\s*===/);
  });

  it("maps fixture statuses and does not keep the decision", () => {
    const parsed = parseDiditWebhook(JSON.parse(FIXTURE.toString("utf8")));
    expect(parsed).toMatchObject({
      provider: "didit",
      providerRef: SESSION,
      outcome: "approved",
      eventId: `didit:${SESSION}:Approved`,
    });
    expect(JSON.stringify(parsed)).not.toContain("Fixture Person");
    expect(JSON.stringify(parsed)).not.toContain("FIXTURE0001");
    const abandoned = parseDiditWebhook({ webhook_type: "status.updated", session_id: SESSION, status: "Abandoned" });
    const declined = parseDiditWebhook({ webhook_type: "data.updated", session_id: SESSION, status: "Declined" });
    const review = parseDiditWebhook({ webhook_type: "status.updated", session_id: SESSION, status: "In Review" });
    const expired = parseDiditWebhook({ webhook_type: "status.updated", session_id: SESSION, status: "Expired" });
    expect(abandoned?.outcome).toBe("failed");
    expect(declined?.outcome).toBe("declined");
    expect(review?.inquiryStatus).toBe("needs review");
    expect(expired?.outcome).toBe("expired");
    expect(parseDiditWebhook({ webhook_type: "user.status.updated", session_id: SESSION, status: "Approved" })?.ignore).toBe(true);
  });

  it("does not charge a failed, abandoned, or declined scan", () => {
    expect(chargeForDiditOutcome("failed")).toBe("no_charge");
    expect(chargeForDiditOutcome("declined")).toBe("no_charge");
    expect(chargeForDiditOutcome("expired")).toBe("no_charge");
    expect(chargeForDiditOutcome("approved")).toBe("unbilled");
    const source = readFileSync(join(import.meta.dirname, "../src/idv/didit-webhook.ts"), "utf8");
    expect(source).not.toMatch(/\.settle\(/);
  });

  it("maps tier 3 to the basic workflow and leaves tier 4 unavailable", () => {
    expect(diditWorkflowForTier("3", ENV)).toEqual({ ok: true, workflowId: WORKFLOW });
    expect(diditWorkflowForTier("4", ENV)).toEqual({ ok: false, reason: "tier_unavailable" });
    expect(diditWorkflowForTier("4", { ...ENV, DIDIT_AML_WORKFLOW_ID: AML })).toEqual({ ok: false, reason: "tier_unavailable" });
    expect(diditWorkflowForTier("3", { ...ENV, DIDIT_AML_WORKFLOW_ID: AML })).toEqual(diditWorkflowForTier("3", ENV));
    expect(diditWorkflowForTier("1", ENV).ok).toBe(false);
    expect(diditWorkflowForTier("3", {}).ok).toBe(false);
    const routes = readFileSync(join(import.meta.dirname, "../src/idv/routes.ts"), "utf8");
    expect(routes).not.toContain("ID, selfie and database");
  });

  it("is absent when the key or secret is missing, and on live Render", () => {
    expect(createDiditProvider({})).toBeNull();
    expect(createDiditProvider({ DIDIT_WEBHOOK_SECRET: SECRET, DIDIT_WORKFLOW_ID: WORKFLOW })).toBeNull();
    expect(createDiditProvider({ DIDIT_API_KEY: KEY, DIDIT_WORKFLOW_ID: WORKFLOW })).toBeNull();
    expect(createDiditProvider(RENDER_LIVE)).toBeNull();
    expect(createDiditProvider({ ...RENDER_LIVE, DIDIT_LIVE_ALLOWED: "1" })).not.toBeNull();
    expect(diditApiBase({ ...RENDER_LIVE, DIDIT_API_BASE: "http://127.0.0.1:4198" })).toBe("https://verification.didit.me");
    expect(diditApiBase({ ...ENV, DIDIT_API_BASE: "http://127.0.0.1:4198" })).toBe("http://127.0.0.1:4198");
    expect(diditApiBase({ ...ENV, DIDIT_API_BASE: "http://verification.didit.me" })).toBe("https://verification.didit.me");
    expect(diditApiBase({ ...ENV, DIDIT_API_BASE: "https://user:secret@verification.didit.me" })).toBe("https://verification.didit.me");
    expect(diditApiBase({ ...ENV, DIDIT_API_BASE: "https://verification.didit.me:8443" })).toBe("https://verification.didit.me");
    expect(diditApiBase({ ...ENV, DIDIT_API_BASE: "https://verification.didit.me:443/v3" })).toBe("https://verification.didit.me");
    expect(diditApiBase({ ...ENV, DIDIT_API_BASE: "http://user:secret@127.0.0.1:4198" })).toBe("https://verification.didit.me");
    expect(createDiditProvider({
      ...ENV,
      RENDER: "true",
      STAGING: "1",
      RENDER_EXTERNAL_HOSTNAME: "currencydesk-staging.onrender.com",
    })).not.toBeNull();
  });

  it("aborts a Didit call that does not answer", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      expect(ms).toBe(10_000);
      const controller = new AbortController();
      controller.abort();
      return controller.signal;
    });
    const hung: typeof fetch = async (_url, init) => {
      if (!init?.signal?.aborted) throw new Error("missing timeout");
      throw new DOMException("The operation was aborted", "AbortError");
    };
    await expect(startDiditCheck({
      referenceId: "ref-timeout", shopId: "shop", branchId: "branch", tellerId: "teller", tier: "3",
    }, { env: ENV, fetch: hung, sleep: async () => {} })).rejects.toThrow(/abort/i);
    await expect(diditSessionLink({ sessionId: SESSION, env: ENV, fetchImpl: hung })).rejects.toThrow(/abort/i);
    expect(timeout).toHaveBeenCalledWith(10_000);
    timeout.mockRestore();
  });

  it("creates a session with the workflow id and no customer fields", async () => {
    calls.length = 0;
    const started = await startDiditCheck({
      referenceId: "ref-didit-1", shopId: "shop", branchId: "branch", tellerId: "teller", tier: "3",
    }, { env: ENV, fetch: fetchStub, sleep: async () => {} });
    expect(started.providerRef).toBe(SESSION);
    expect(calls[0]?.url).toBe("https://verification.didit.me/v3/session/");
    expect(calls[0]?.key).toBe(KEY);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({ workflow_id: WORKFLOW, vendor_data: "ref-didit-1" });
    expect(calls[0]?.body).not.toContain("Fixture Person");
    const before = calls.length;
    await expect(startDiditCheck({
      referenceId: "ref-aml", shopId: "shop", branchId: "branch", tellerId: "teller", tier: "4",
    }, { env: { ...ENV, DIDIT_AML_WORKFLOW_ID: AML }, fetch: fetchStub, sleep: async () => {} })).rejects.toThrow("tier_unavailable");
    expect(calls).toHaveLength(before);
    calls.length = 0;
    const scanned = await startDiditCheck({
      referenceId: "ref-doc", shopId: "shop", branchId: "branch", tellerId: "teller", tier: "3", method: "counter_id_scan",
    }, { env: { ...ENV, DIDIT_DOC_WORKFLOW_ID: DOC }, fetch: fetchStub, sleep: async () => {} });
    expect(scanned.providerRef).toMatch(/^[0-9a-f-]{36}$/i);
    expect(JSON.parse(calls[0]?.body ?? "{}").workflow_id).toBe(DOC);
    expect(calls[0]?.body).not.toContain(WORKFLOW);
    const beforeDoc = calls.length;
    await expect(startDiditCheck({
      referenceId: "ref-doc-missing", shopId: "shop", branchId: "branch", tellerId: "teller", tier: "3", method: "counter_id_scan",
    }, { env: ENV, fetch: fetchStub, sleep: async () => {} })).rejects.toThrow("doc_workflow_unset");
    await expect(startDiditCheck({
      referenceId: "ref-doc-tier4", shopId: "shop", branchId: "branch", tellerId: "teller", tier: "4", method: "counter_id_scan",
    }, { env: { ...ENV, DIDIT_DOC_WORKFLOW_ID: DOC, DIDIT_AML_WORKFLOW_ID: AML }, fetch: fetchStub, sleep: async () => {} })).rejects.toThrow("tier_unavailable");
    const basic = await startDiditCheck({
      referenceId: "ref-basic-still", shopId: "shop", branchId: "branch", tellerId: "teller", tier: "3",
    }, { env: { ...ENV, DIDIT_DOC_WORKFLOW_ID: DOC }, fetch: fetchStub, sleep: async () => {} });
    expect(basic.providerRef).toBeTruthy();
    expect(JSON.parse(calls.at(-1)?.body ?? "{}").workflow_id).toBe(WORKFLOW);
    expect(calls).toHaveLength(beforeDoc + 1);
    const passed = diditDecisionChecks({
      id_verifications: [{ status: "Approved", full_name: "Fixture Person" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Approved" }],
    });
    expect(passed).toEqual({ passed: true, line: "ID passed, liveness passed, face match passed" });
    expect(passed.line).not.toContain("Fixture Person");
    expect(diditDecisionChecks({
      id_verifications: [{ status: "Approved" }],
    }, "counter_id_scan")).toEqual({ passed: true, line: "ID passed" });
    expect(diditDecisionChecks({
      id_verifications: [{ status: "Declined" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Approved" }],
    }, "counter_id_scan").passed).toBe(false);
    expect(classifyCheck("approved", "approved")).toEqual({ result: "pass", verification: true });
    expect(classifyCheck("approved", "failed")).toEqual({ result: "method_not_completed", verification: false });
    expect(classifyCheck("approved", null, { method: "counter_id_scan", idPassed: true, attested: false }).verification).toBe(false);
    expect(classifyCheck("approved", null, { method: "counter_id_scan", idPassed: true, attested: true })).toEqual({
      result: "pass", verification: true,
    });
    expect(classifyCheck("declined", null, { method: "counter_id_scan", idPassed: false, attested: true })).toEqual({
      result: "declined", verification: false,
    });
    expect(diditDocWorkflow(ENV)).toEqual({ ok: false, reason: "not_available" });
    expect(diditDocWorkflow({ ...ENV, DIDIT_DOC_WORKFLOW_ID: DOC })).toEqual({ ok: true, workflowId: DOC });
    expect(diditDecisionChecks({
      id_verifications: [{ status: "Approved" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Declined" }],
    }).passed).toBe(false);
  });
});

describe("didit routes", () => {
  async function enable(provider: string) {
    await handle.db.execute(sql`
      INSERT INTO idv_shop_config (shop_id, provider, checks_enabled, privacy_contact, privacy_email, privacy_phone, privacy_policy_url)
      VALUES (${DEMO.legalEntityId}, ${provider}, true, 'Privacy officer', 'privacy@example.com', '416-555-0100', 'https://example.com/privacy')
      ON CONFLICT (shop_id) DO UPDATE SET provider = ${provider}, checks_enabled = true
    `);
  }

  it("answers 503 when the key and secret are missing", async () => {
    await handle.db.update(schema.tenants).set({ isTestShop: true }).where(eq(schema.tenants.id, DEMO.tenantId));
    await enable("didit");
    const hook = await off.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: FIXTURE.toString("utf8"),
      headers: headers(FIXTURE, Math.floor(Date.now() / 1000)),
    });
    expect(hook.statusCode).toBe(503);
    expect(hook.json()).toEqual({ error: "not_available" });
    const start = await off.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.off, payload: { tier: "3" },
    });
    expect(start.statusCode).toBe(503);
    expect(start.json()).toEqual({ error: "not_available" });
  });

  it("refuses Didit on a shop that is not a test shop", async () => {
    await handle.db.update(schema.tenants).set({ isTestShop: false }).where(eq(schema.tenants.id, DEMO.tenantId));
    const saved = await app.inject({
      method: "PUT", url: "/api/settings/idv", cookies: cookies.owner, payload: { provider: "didit" },
    });
    expect(saved.statusCode).toBe(422);
    expect(saved.json().message).toBe("Automatic ID check with Didit is not available for this shop. Check the ID in person instead.");
    await enable("didit");
    const start = await app.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller, payload: { tier: "3" },
    });
    expect(start.statusCode).toBe(409);
    expect(start.json().message).toBe("Automatic ID check with Didit is not available for this shop. Check the ID in person instead.");
  });

  it("keeps Didit off on live Render unless the live flag is set", async () => {
    await handle.db.update(schema.tenants).set({ isTestShop: true }).where(eq(schema.tenants.id, DEMO.tenantId));
    const owner = await signIn(live, "j.masri");
    const teller = await signIn(live, "m.costa");
    const saved = await live.inject({
      method: "PUT", url: "/api/settings/idv", cookies: owner, payload: { provider: "didit", checksEnabled: true },
    });
    expect(saved.statusCode).toBe(422);
    expect(saved.json().message).toBe("Automatic ID check with Didit is not available for this shop. Check the ID in person instead.");
    await enable("didit");
    const start = await live.inject({
      method: "POST", url: "/api/idv/start-check", cookies: teller, payload: { tier: "3" },
    });
    expect(start.statusCode).toBe(409);
    expect(start.json().message).toBe("Automatic ID check with Didit is not available for this shop. Check the ID in person instead.");
    const hook = await live.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: FIXTURE.toString("utf8"),
      headers: headers(FIXTURE, Math.floor(Date.now() / 1000)),
    });
    expect(hook.statusCode).toBe(503);
    expect(hook.json()).toEqual({ error: "not_available" });
  });

  it("stores one event per session and status and drops the decision", async () => {
    await handle.db.update(schema.tenants).set({ isTestShop: true }).where(eq(schema.tenants.id, DEMO.tenantId));
    await enable("didit");
    await handle.db.execute(sql`
      INSERT INTO desk_clients (client_id, tenant_id, legal_entity_id, display_name)
      VALUES ('cli-didit', ${DEMO.tenantId}, ${DEMO.legalEntityId}, 'Didit Fixture')
      ON CONFLICT (client_id) DO NOTHING
    `);
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier)
      VALUES ('ref-didit-1', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${SESSION}, 'cli-didit', '3')
      ON CONFLICT (reference_id) DO NOTHING
    `);
    const seconds = Math.floor(Date.now() / 1000);
    armDecision(SESSION, {
      id_verifications: [{ status: "Approved" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Approved" }],
    });
    const first = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: FIXTURE.toString("utf8"),
      headers: headers(FIXTURE, seconds),
    });
    const again = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: FIXTURE.toString("utf8"),
      headers: headers(FIXTURE, seconds),
    });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toEqual({ received: true, duplicate: false });
    expect(again.json()).toEqual({ received: true, duplicate: true });
    expect(first.body).not.toContain("Fixture Person");
    expect(first.body).not.toContain(SECRET);
    const events = await handle.db.execute(sql`SELECT event_id FROM idv_events WHERE provider_ref = ${SESSION}`);
    expect(events.rows).toHaveLength(1);
    const record = await handle.db.execute(sql`
      SELECT name_on_id, provider, result, document_number_ciphertext FROM idv_check_records WHERE persona_inquiry_id = ${SESSION}
    `);
    expect(record.rows[0]).toMatchObject({
      name_on_id: null, provider: "didit", result: "pass", document_number_ciphertext: null,
    });
    expect(JSON.stringify(record.rows)).not.toContain("FIXTURE0001");
    const file = await app.inject({
      method: "GET", url: "/api/idv/clients/cli-didit/checks", cookies: cookies.teller,
    });
    expect(file.statusCode, file.body).toBe(200);
    const shown = file.json() as { standing: { chip: string }; records: Array<{ statusLine: string }> };
    expect(shown.standing.chip).toBe("Missing ID");
    expect(shown.records[0]?.statusLine).toContain("ID checked");
    expect(shown.records[0]?.statusLine).not.toBe("Missing ID");
    expect(file.body).not.toContain("ID verified, scan and selfie");
    const audited = await handle.db.execute(sql`
      SELECT action, detail::text AS detail FROM audit_events
       WHERE action = 'idv.didit_result' AND detail->>'referenceId' = 'ref-didit-1'
    `);
    expect(audited.rows).toHaveLength(1);
    expect(JSON.stringify(audited.rows)).not.toContain("Fixture Person");
    expect(JSON.stringify(audited.rows)).not.toContain(SECRET);
    expect(JSON.stringify(audited.rows)).not.toContain("FIXTURE0001");
  });

  it("does not record a pass when a later Approved status is skipped", async () => {
    const session = "33333333-4444-4555-8666-777777777777";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status)
      VALUES ('ref-declined', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-didit', '3', 'declined')
    `);
    const raw = Buffer.from(JSON.stringify({
      webhook_type: "status.updated",
      session_id: session,
      status: "Approved",
      vendor_data: "ref-declined",
      decision: {
        id_verifications: [{ status: "Approved" }],
        liveness_checks: [{ status: "Approved" }],
        face_matches: [{ status: "Approved" }],
      },
    }));
    const res = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: headers(raw, Math.floor(Date.now() / 1000)),
    });
    expect(res.statusCode, res.body).toBe(200);
    const rows = await handle.db.execute(sql`SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session}`);
    expect(rows.rows).toEqual([]);
    const status = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${session}`);
    expect(status.rows[0]).toMatchObject({ status: "declined" });
  });

  it("passes only when ID, liveness, and face match each passed", async () => {
    const session = "55555555-6666-4777-8888-999999999999";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status)
      VALUES ('ref-face', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-didit', '4', 'starting')
    `);
    armDecision(session, {
      id_verifications: [{ status: "Approved" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Declined" }],
    });
    const raw = Buffer.from(JSON.stringify({
      webhook_type: "status.updated",
      session_id: session,
      status: "Approved",
      vendor_data: "ref-face",
      decision: {
        full_name: "Fixture Person",
        id_verifications: [{ status: "Approved" }],
        liveness_checks: [{ status: "Approved" }],
        face_matches: [{ status: "Declined" }],
      },
    }));
    const res = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: headers(raw, Math.floor(Date.now() / 1000)),
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = await handle.db.execute(sql`
      SELECT result, method, database_step, provider_checks FROM idv_check_records WHERE persona_inquiry_id = ${session}
    `);
    expect(row.rows[0]).toMatchObject({
      result: "method_not_completed",
      method: "id_and_selfie",
      database_step: "off",
      provider_checks: "ID passed, liveness passed, face match not passed",
    });
    expect(String(row.rows[0]?.provider_checks)).not.toContain("database");
    expect(String(row.rows[0]?.method)).not.toContain("database");
    expect(JSON.stringify(row.rows[0])).not.toContain("Fixture Person");
  });

  it("does not apply a webhook off a test shop or on live Render", async () => {
    const session = "66666666-7777-4888-8999-aaaaaaaaaaaa";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status)
      VALUES ('ref-lock', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-didit', '3', 'starting')
    `);
    await handle.db.update(schema.tenants).set({ isTestShop: false }).where(eq(schema.tenants.id, DEMO.tenantId));
    const raw = Buffer.from(JSON.stringify({
      webhook_type: "status.updated",
      session_id: session,
      status: "Approved",
      vendor_data: "ref-lock",
      decision: {
        id_verifications: [{ status: "Approved" }],
        liveness_checks: [{ status: "Approved" }],
        face_matches: [{ status: "Approved" }],
      },
    }));
    const dropped = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: headers(raw, Math.floor(Date.now() / 1000)),
    });
    expect(dropped.statusCode, dropped.body).toBe(200);
    expect(dropped.json()).toEqual({ received: true, dropped: true });
    await handle.db.update(schema.tenants).set({ isTestShop: true }).where(eq(schema.tenants.id, DEMO.tenantId));
    const parsed = parseDiditWebhook(JSON.parse(raw.toString("utf8")));
    expect(await finishDiditWebhook(handle.db, parsed!, RENDER_LIVE)).toBe("unknown");
    const rows = await handle.db.execute(sql`SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session}`);
    expect(rows.rows).toEqual([]);
    const status = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${session}`);
    expect(status.rows[0]).toMatchObject({ status: "starting" });
    const refused = await handle.db.execute(sql`
      SELECT detail->>'reason' AS reason FROM audit_events
       WHERE action = 'idv.didit_webhook_refused' AND branch_id = ${DEMO.branchId}
       ORDER BY at DESC LIMIT 2
    `);
    expect(refused.rows.map((row) => row.reason).sort()).toEqual(["not_test_shop", "runtime_locked"]);
    await handle.db.execute(sql`UPDATE idv_inquiries SET status = 'failed' WHERE provider_ref = ${session}`);
  });

  it("rejects a vendor_data value that is not the stored reference", async () => {
    const session = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status)
      VALUES ('ref-stored', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-didit', '3', 'starting')
    `);
    const raw = Buffer.from(JSON.stringify({
      webhook_type: "status.updated",
      session_id: session,
      status: "Declined",
      vendor_data: "ref-other",
    }));
    const res = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: headers(raw, Math.floor(Date.now() / 1000)),
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json()).toEqual({ error: "invalid_webhook" });
    const events = await handle.db.execute(sql`SELECT event_id FROM idv_events WHERE provider_ref = ${session}`);
    expect(events.rows).toEqual([]);
    const refused = await handle.db.execute(sql`
      SELECT detail->>'reason' AS reason FROM audit_events
       WHERE action = 'idv.didit_webhook_refused'
       ORDER BY at DESC LIMIT 1
    `);
    expect(refused.rows[0]).toMatchObject({ reason: "vendor_data_conflict" });
    expect(JSON.stringify(refused.rows)).not.toContain("ref-other");
    await handle.db.execute(sql`UPDATE idv_inquiries SET status = 'failed' WHERE provider_ref = ${session}`);
  });

  it("rejects a bad signature and a stale replay before any write", async () => {
    const before = await handle.db.execute(sql`SELECT count(*)::int AS n FROM idv_events`);
    const raw = Buffer.from(JSON.stringify({
      webhook_type: "status.updated",
      session_id: "22222222-3333-4444-8555-666666666666",
      status: "Declined",
      vendor_data: "ref-didit-1",
      decision: { full_name: "Fixture Person" },
    }));
    const bad = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: { "content-type": "application/json", "x-timestamp": String(Math.floor(Date.now() / 1000)), "x-signature": "ab".repeat(32) },
    });
    expect(bad.statusCode).toBe(401);
    expect(bad.json()).toEqual({ error: "invalid_signature" });
    const stale = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: headers(raw, Math.floor(Date.now() / 1000) - 301),
    });
    expect(stale.statusCode).toBe(401);
    const after = await handle.db.execute(sql`SELECT count(*)::int AS n FROM idv_events`);
    expect(after.rows[0]).toEqual(before.rows[0]);
  });

  it("starts tier 3 on a test shop and refuses tier 4", async () => {
    calls.length = 0;
    await handle.db.update(schema.tenants).set({ isTestShop: true }).where(eq(schema.tenants.id, DEMO.tenantId));
    await enable("didit");
    const plus = await app.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller, payload: { tier: "4", clientId: "cli-didit" },
    });
    expect(plus.statusCode).toBe(409);
    expect(plus.json()).toMatchObject({ code: "IDV_TIER", message: "not available yet" });
    expect(plus.body).not.toContain("ID, selfie and database");
    expect(calls).toHaveLength(0);
    const started = await app.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller, payload: { tier: "3", clientId: "cli-didit" },
    });
    expect(started.statusCode, started.body).toBe(200);
    expect(started.json().providerRef).toMatch(/^44444444-5555-4666-8777-/);
    expect(started.json().method).toBe("ID and selfie");
    expect(JSON.stringify(started.json())).not.toContain("Fixture Person");
    const saved = await app.inject({
      method: "PUT", url: "/api/settings/idv", cookies: cookies.owner,
      payload: { provider: "didit", checksEnabled: true },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().provider).toBe("didit");
    expect(saved.json().diditSelectable).toBe(true);
    expect(saved.json().tier4).toBe("unavailable");
  });

  it("refuses a counter ID scan when the document workflow is unset, and on live, and for tier 4", async () => {
    calls.length = 0;
    await handle.db.update(schema.tenants).set({ isTestShop: true }).where(eq(schema.tenants.id, DEMO.tenantId));
    await enable("didit");
    const missing = await app.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
      payload: { tier: "3", method: "counter_id_scan", clientId: "cli-didit" },
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.json()).toMatchObject({
      code: "DOC_WORKFLOW_UNSET",
      error: "not_available",
      message: "The document-only ID scan is not set up on this server.",
    });
    expect(calls).toHaveLength(0);
    const plus = await docApp.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
      payload: { tier: "4", method: "counter_id_scan", clientId: "cli-didit" },
    });
    expect(plus.statusCode).toBe(409);
    expect(plus.json()).toMatchObject({ code: "IDV_TIER", message: "not available yet" });
    expect(calls).toHaveLength(0);
    const teller = await signIn(live, "m.costa");
    const locked = await live.inject({
      method: "POST", url: "/api/idv/start-check", cookies: teller,
      payload: { tier: "3", method: "counter_id_scan", clientId: "cli-didit" },
    });
    expect(locked.statusCode).toBe(409);
    expect(locked.json().message).toBe("Automatic ID check with Didit is not available for this shop. Check the ID in person instead.");
    expect(calls).toHaveLength(0);
  });

  it("starts a counter scan on the document workflow and keeps the basic workflow for ID and selfie", async () => {
    calls.length = 0;
    await handle.db.execute(sql`
      INSERT INTO desk_clients (client_id, tenant_id, legal_entity_id, display_name)
      VALUES ('cli-doc', ${DEMO.tenantId}, ${DEMO.legalEntityId}, 'Doc Fixture')
      ON CONFLICT (client_id) DO NOTHING
    `);
    const started = await docApp.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
      payload: { tier: "3", method: "counter_id_scan", clientId: "cli-doc" },
    });
    expect(started.statusCode, started.body).toBe(200);
    expect(started.json().method).toBe("ID scanned at the counter");
    expect(JSON.parse(calls[0]?.body ?? "{}").workflow_id).toBe(DOC);
    expect(calls[0]?.body).not.toContain(WORKFLOW);
    const stored = await handle.db.execute(sql`
      SELECT check_method FROM idv_inquiries WHERE provider_ref = ${started.json().providerRef}
    `);
    expect(stored.rows[0]).toMatchObject({ check_method: "counter_id_scan" });
    await handle.db.execute(sql`UPDATE idv_inquiries SET status = 'failed' WHERE client_id = 'cli-doc' AND status = 'starting'`);
    calls.length = 0;
    const basic = await docApp.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
      payload: { tier: "3", clientId: "cli-doc" },
    });
    expect(basic.statusCode, basic.body).toBe(200);
    expect(basic.json().method).toBe("ID and selfie");
    expect(JSON.parse(calls[0]?.body ?? "{}").workflow_id).toBe(WORKFLOW);
    await handle.db.execute(sql`UPDATE idv_inquiries SET status = 'failed' WHERE client_id = 'cli-doc' AND status = 'starting'`);
  });

  async function scanWebhook(session: string, reference: string, status: string, decision: unknown) {
    const raw = Buffer.from(JSON.stringify({
      webhook_type: "status.updated",
      session_id: session,
      status,
      vendor_data: reference,
      decision,
    }));
    return docApp.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: headers(raw, Math.floor(Date.now() / 1000)),
    });
  }

  function armDecision(session: string, decision: unknown, status = "Approved", workflowId?: string) {
    decisions.set(session, {
      status,
      ...(workflowId ? { workflow_id: workflowId } : {}),
      decision,
    });
  }

  it("does not verify a document-only pass until the teller attests", async () => {
    const session = "88888888-9999-4aaa-8bbb-cccccccccccc";
    await handle.db.execute(sql`
      INSERT INTO desk_clients (client_id, tenant_id, legal_entity_id, display_name)
      VALUES ('cli-scan', ${DEMO.tenantId}, ${DEMO.legalEntityId}, 'Scan Fixture')
      ON CONFLICT (client_id) DO NOTHING
    `);
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-scan', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', '3', 'starting', 'counter_id_scan')
    `);
    armDecision(session, { id_verifications: [{ status: "Approved" }] }, "Approved", DOC);
    const res = await scanWebhook(session, "ref-scan", "Approved", {
      full_name: "Fixture Person",
      id_verifications: [{ status: "Approved" }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const rows = await handle.db.execute(sql`SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session}`);
    expect(rows.rows).toEqual([]);
    const inquiry = await handle.db.execute(sql`
      SELECT status, id_scan_passed FROM idv_inquiries WHERE provider_ref = ${session}
    `);
    expect(inquiry.rows[0]).toMatchObject({ status: "in progress", id_scan_passed: true });
    const early = await app.inject({
      method: "POST", url: "/api/idv/checks/counter-scan/attest", cookies: cookies.teller,
      payload: { clientId: "cli-scan", providerRef: session, attested: true, attestedAt: "2000-01-01T00:00:00.000Z" },
    });
    expect(early.statusCode).toBe(400);
    const saved = await app.inject({
      method: "POST", url: "/api/idv/checks/counter-scan/attest", cookies: cookies.teller,
      payload: { clientId: "cli-scan", providerRef: session, attested: true },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ verified: true, pending: false });
    const attested = await handle.db.execute(sql`
      SELECT detail->>'verified' AS verified FROM audit_events
       WHERE action = 'idv.counter_scan_attested' AND detail->>'referenceId' = 'ref-scan'
    `);
    expect(attested.rows[0]).toMatchObject({ verified: "true" });
    const record = await handle.db.execute(sql`
      SELECT result, method, provider_checks, attestation_staff_id, attestation_role, inspector_staff_id,
             attestation, attestation_at <= now() AS not_future,
             attestation_at > now() - interval '2 minutes' AS recent
        FROM idv_check_records WHERE persona_inquiry_id = ${session}
    `);
    expect(record.rows[0]).toMatchObject({
      result: "pass",
      method: "counter_id_scan",
      provider_checks: "ID passed",
      attestation_staff_id: `${DEMO.tenantId}:m.costa`,
      attestation_role: "teller",
      inspector_staff_id: "m.costa",
      attestation: "I inspected the original ID. It looked authentic, valid, and not expired. The customer is in front of me, and their face matches the photo on this ID.",
      not_future: true,
      recent: true,
    });
    expect(JSON.stringify(record.rows)).not.toContain("Fixture Person");
    const words = await handle.db.execute(sql`
      SELECT statement, statement_version FROM idv_face_attestations WHERE reference_id = 'ref-scan'
    `);
    expect(words.rows[0]).toMatchObject({
      statement: "I inspected the original ID. It looked authentic, valid, and not expired. The customer is in front of me, and their face matches the photo on this ID.",
      statement_version: "face-match-v2",
    });
    const file = await app.inject({
      method: "GET", url: "/api/idv/clients/cli-scan/checks", cookies: cookies.teller,
    });
    expect(file.statusCode, file.body).toBe(200);
    const shown = file.json() as { records: Array<{ statusLine: string; methodLabel: string; result: string }> };
    expect(shown.records[0]?.result).toBe("pass");
    expect(shown.records[0]?.methodLabel).toBe("ID scanned at the counter");
    expect(shown.records[0]?.statusLine).toBe("ID scanned. Not an ID record.");
    expect(shown.records[0]?.statusLine).not.toContain("ID checked");
    expect(shown.records[0]?.statusLine).not.toContain("Check passed");
  });

  it("keeps a document scan unverified when nobody attests, and does not bill a decline", async () => {
    const open = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
    const declined = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-open-scan', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${open}, 'cli-scan', '3', 'starting', 'counter_id_scan')
    `);
    armDecision(open, { id_verifications: [{ status: "Approved" }] }, "Approved", DOC);
    const held = await scanWebhook(open, "ref-open-scan", "Approved", {
      id_verifications: [{ status: "Approved" }],
    });
    expect(held.statusCode, held.body).toBe(200);
    const openRows = await handle.db.execute(sql`SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${open}`);
    expect(openRows.rows).toEqual([]);
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-scan-declined', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${declined}, 'cli-scan', '3', 'starting', 'counter_id_scan')
    `);
    const dropped = await scanWebhook(declined, "ref-scan-declined", "Declined", {
      id_verifications: [{ status: "Declined" }],
    });
    expect(dropped.statusCode, dropped.body).toBe(200);
    expect(chargeForDiditOutcome("declined")).toBe("no_charge");
    expect(chargeForDiditOutcome("failed")).toBe("no_charge");
    const row = await handle.db.execute(sql`
      SELECT result, method FROM idv_check_records WHERE persona_inquiry_id = ${declined}
    `);
    expect(row.rows[0]).toMatchObject({ result: "declined", method: "counter_id_scan" });
  });

  it("refuses an attestation before the ID result, then accepts one after it", async () => {
    const session = "12121212-3434-4545-8656-787878787878";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-attest-first', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', '3', 'starting', 'counter_id_scan')
    `);
    const early = await app.inject({
      method: "POST", url: "/api/idv/checks/counter-scan/attest", cookies: cookies.teller,
      payload: { clientId: "cli-scan", providerRef: session, attested: true },
    });
    expect(early.statusCode, early.body).toBe(409);
    expect(early.json()).toMatchObject({ error: "scan_not_ready" });
    armDecision(session, { id_verifications: [{ status: "Approved" }] }, "Approved", DOC);
    const res = await scanWebhook(session, "ref-attest-first", "Approved", {
      id_verifications: [{ status: "Approved" }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const before = await handle.db.execute(sql`SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session} AND result = 'pass'`);
    expect(before.rows).toEqual([]);
    const saved = await app.inject({
      method: "POST", url: "/api/idv/checks/counter-scan/attest", cookies: cookies.teller,
      payload: { clientId: "cli-scan", providerRef: session, attested: true },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    const row = await handle.db.execute(sql`
      SELECT result, attestation_role, attestation_staff_id FROM idv_check_records WHERE persona_inquiry_id = ${session}
    `);
    expect(row.rows[0]).toMatchObject({
      result: "pass",
      attestation_role: "teller",
      attestation_staff_id: `${DEMO.tenantId}:m.costa`,
    });
  });

  it("does not turn a declined, expired, or review scan into a pass", async () => {
    async function seed(reference: string, session: string) {
      await handle.db.execute(sql`
        INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
        VALUES (${reference}, ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', '3', 'starting', 'counter_id_scan')
      `);
    }
    async function attest(session: string) {
      return app.inject({
        method: "POST", url: "/api/idv/checks/counter-scan/attest", cookies: cookies.teller,
        payload: { clientId: "cli-scan", providerRef: session, attested: true },
      });
    }
    async function expectKept(session: string, status: string) {
      const refused = await attest(session);
      expect(refused.statusCode, refused.body).toBe(409);
      expect(refused.json()).toMatchObject({ error: "scan_not_ready" });
      const passes = await handle.db.execute(sql`
        SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session} AND result = 'pass'
      `);
      expect(passes.rows).toEqual([]);
      const inquiry = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${session}`);
      expect(inquiry.rows[0]).toMatchObject({ status });
      const audited = await handle.db.execute(sql`
        SELECT detail->>'verified' AS verified FROM audit_events
         WHERE action = 'idv.counter_scan_attested'
           AND detail->>'referenceId' = (SELECT reference_id FROM idv_inquiries WHERE provider_ref = ${session})
         ORDER BY at DESC LIMIT 1
      `);
      expect(audited.rows[0]).toMatchObject({ verified: "false" });
    }
    const approved = { id_verifications: [{ status: "Approved" }] };
    await seed("ref-then-declined", "15151515-1616-4545-8616-191919191919");
    armDecision("15151515-1616-4545-8616-191919191919", approved, "Approved", DOC);
    expect((await scanWebhook("15151515-1616-4545-8616-191919191919", "ref-then-declined", "Approved", approved)).statusCode).toBe(200);
    expect((await scanWebhook("15151515-1616-4545-8616-191919191919", "ref-then-declined", "Declined", { id_verifications: [{ status: "Declined" }] })).statusCode).toBe(200);
    await expectKept("15151515-1616-4545-8616-191919191919", "declined");

    await seed("ref-declined-first", "16161616-1717-4545-8616-202020202020");
    expect((await scanWebhook("16161616-1717-4545-8616-202020202020", "ref-declined-first", "Declined", { id_verifications: [{ status: "Declined" }] })).statusCode).toBe(200);
    armDecision("16161616-1717-4545-8616-202020202020", approved, "Approved", DOC);
    expect((await scanWebhook("16161616-1717-4545-8616-202020202020", "ref-declined-first", "Approved", approved)).statusCode).toBe(200);
    await expectKept("16161616-1717-4545-8616-202020202020", "declined");

    await seed("ref-then-review", "17171717-1818-4545-8616-212121212121");
    armDecision("17171717-1818-4545-8616-212121212121", approved, "Approved", DOC);
    expect((await scanWebhook("17171717-1818-4545-8616-212121212121", "ref-then-review", "Approved", approved)).statusCode).toBe(200);
    expect((await scanWebhook("17171717-1818-4545-8616-212121212121", "ref-then-review", "In Review", approved)).statusCode).toBe(200);
    await expectKept("17171717-1818-4545-8616-212121212121", "needs review");
  });

  it("writes a later negative result over an attested pass without changing that pass", async () => {
    const sentence = "I inspected the original ID. It looked authentic, valid, and not expired. The customer is in front of me, and their face matches the photo on this ID.";
    async function passedScan(reference: string, session: string) {
      await handle.db.execute(sql`
        INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
        VALUES (${reference}, ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', '3', 'starting', 'counter_id_scan')
      `);
      armDecision(session, { id_verifications: [{ status: "Approved" }] }, "Approved", DOC);
      expect((await scanWebhook(session, reference, "Approved", { id_verifications: [{ status: "Approved" }] })).statusCode).toBe(200);
      const saved = await app.inject({
        method: "POST", url: "/api/idv/checks/counter-scan/attest", cookies: cookies.teller,
        payload: { clientId: "cli-scan", providerRef: session, attested: true },
      });
      expect(saved.statusCode, saved.body).toBe(200);
    }
    async function expectSuperseded(session: string, result: string) {
      const latest = await handle.db.execute(sql`
        SELECT result, attestation FROM idv_check_records
         WHERE persona_inquiry_id = ${session}
         ORDER BY verified_at DESC, record_id DESC
         LIMIT 1
      `);
      expect(latest.rows[0]?.result).toBe(result);
      expect(latest.rows[0]?.result).not.toBe("pass");
      const passes = await handle.db.execute(sql`
        SELECT attestation FROM idv_check_records
         WHERE persona_inquiry_id = ${session} AND result = 'pass'
      `);
      expect(passes.rows).toHaveLength(1);
      expect(passes.rows[0]).toMatchObject({ attestation: sentence });
      const audited = await handle.db.execute(sql`
        SELECT action FROM audit_events
         WHERE action = 'idv.counter_scan_superseded'
           AND detail->>'referenceId' = (SELECT reference_id FROM idv_inquiries WHERE provider_ref = ${session})
      `);
      expect(audited.rows).toHaveLength(1);
    }
    await passedScan("ref-after-declined", "18181818-1919-4545-8616-222222222222");
    expect((await scanWebhook("18181818-1919-4545-8616-222222222222", "ref-after-declined", "Declined", { id_verifications: [{ status: "Declined" }] })).statusCode).toBe(200);
    await expectSuperseded("18181818-1919-4545-8616-222222222222", "declined");

    await passedScan("ref-after-expired", "19191919-2020-4545-8616-232323232323");
    expect((await scanWebhook("19191919-2020-4545-8616-232323232323", "ref-after-expired", "Expired", {})).statusCode).toBe(200);
    await expectSuperseded("19191919-2020-4545-8616-232323232323", "method_not_completed");

    await passedScan("ref-after-review", "20202020-2121-4545-8616-242424242424");
    expect((await scanWebhook("20202020-2121-4545-8616-242424242424", "ref-after-review", "In Review", { id_verifications: [{ status: "Approved" }] })).statusCode).toBe(200);
    await expectSuperseded("20202020-2121-4545-8616-242424242424", "needs_review");
  });

  it("still requires liveness and face match on the ID and selfie path", async () => {
    const session = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status)
      VALUES ('ref-old-path', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', '3', 'starting')
    `);
    armDecision(session, { id_verifications: [{ status: "Approved" }] });
    const raw = Buffer.from(JSON.stringify({
      webhook_type: "status.updated",
      session_id: session,
      status: "Approved",
      vendor_data: "ref-old-path",
      decision: { id_verifications: [{ status: "Approved" }] },
    }));
    const res = await app.inject({
      method: "POST", url: "/api/webhooks/idv/didit", payload: raw.toString("utf8"),
      headers: headers(raw, Math.floor(Date.now() / 1000)),
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = await handle.db.execute(sql`
      SELECT result, method, provider_checks FROM idv_check_records WHERE persona_inquiry_id = ${session}
    `);
    expect(row.rows[0]).toMatchObject({
      result: "method_not_completed",
      method: "id_and_selfie",
      provider_checks: "ID passed, liveness not passed, face match not passed",
    });
  });

  it("labels a full counter check on its own and still requires the selfie", async () => {
    const session = "13131313-1414-4545-8616-171717171717";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-full', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', '3', 'starting', 'counter_full')
    `);
    armDecision(session, {
      id_verifications: [{ status: "Approved" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Declined" }],
    });
    const res = await scanWebhook(session, "ref-full", "Approved", {
      id_verifications: [{ status: "Approved" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Declined" }],
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = await handle.db.execute(sql`
      SELECT result, method FROM idv_check_records WHERE persona_inquiry_id = ${session}
    `);
    expect(row.rows[0]).toMatchObject({ result: "method_not_completed", method: "counter_full" });
    expect(chargeForDiditOutcome("failed")).toBe("no_charge");
  });

  it("fetches the decision when Approved has no feature results, and the client status follows the record", async () => {
    const session = "31313131-3232-4333-8444-353535353535";
    const reference = "ref-fetch-pass";
    decisions.set(session, {
      status: "Approved",
      decision: {
        id_verifications: [{ status: "Approved" }],
        liveness_checks: [{ status: "Approved" }],
        face_matches: [{ status: "Approved" }],
      },
    });
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES (${reference}, ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-didit', '3', 'in progress', 'id_and_selfie')
    `);
    const before = calls.length;
    const res = await scanWebhook(session, reference, "Approved", {});
    expect(res.statusCode, res.body).toBe(200);
    expect(calls.slice(before).some((call) => call.url.includes("/decision/"))).toBe(true);
    const row = await handle.db.execute(sql`
      SELECT result, provider_checks FROM idv_check_records WHERE persona_inquiry_id = ${session}
    `);
    expect(row.rows[0]).toMatchObject({
      result: "pass",
      provider_checks: "ID passed, liveness passed, face match passed",
    });
    const file = await app.inject({ method: "GET", url: "/api/idv/clients/cli-didit", cookies: cookies.teller });
    expect(file.statusCode, file.body).toBe(200);
    expect(file.json().status).toBe("Check passed (test)");
    decisions.delete(session);

    const missed = "32323232-3333-4333-8444-363636363636";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-fetch-miss', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${missed}, 'cli-didit', '3', 'in progress', 'id_and_selfie')
    `);
    expect((await scanWebhook(missed, "ref-fetch-miss", "Approved", {})).statusCode).toBe(200);
    const missedRow = await handle.db.execute(sql`
      SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${missed}
    `);
    expect(missedRow.rows).toEqual([]);
    const missedInquiry = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${missed}`);
    expect(missedInquiry.rows[0]).toMatchObject({ status: "in progress" });
    const again = await app.inject({ method: "GET", url: "/api/idv/clients/cli-didit", cookies: cookies.teller });
    expect(again.json().status).toBe("in progress");
    expect(again.json().status).not.toBe("Check passed (test)");
  });

  it("does not demand liveness or face match on a document-only Approved", async () => {
    const session = "33333333-3434-4333-8444-373737373737";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-doc-only', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', '3', 'in progress', 'counter_id_scan')
    `);
    armDecision(session, { id_verifications: [{ status: "Approved" }] }, "Approved", DOC);
    const before = calls.length;
    const res = await scanWebhook(session, "ref-doc-only", "Approved", {
      id_verifications: [{ status: "Approved" }],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(calls.slice(before).some((call) => call.url.includes("/decision/"))).toBe(true);
    const held = await handle.db.execute(sql`
      SELECT status, id_scan_passed FROM idv_inquiries WHERE provider_ref = ${session}
    `);
    expect(held.rows[0]).toMatchObject({ status: "in progress", id_scan_passed: true });
    const record = await handle.db.execute(sql`
      SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session} AND result = 'pass'
    `);
    expect(record.rows).toHaveLength(0);

    const bare = "34343434-3535-4333-8444-383838383838";
    decisions.set(bare, { status: "Approved", workflow_id: DOC, decision: {} });
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, requested_tier, status, check_method)
      VALUES ('ref-doc-bare', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${bare}, 'cli-scan', '3', 'in progress', 'counter_id_scan')
    `);
    expect((await scanWebhook(bare, "ref-doc-bare", "Approved", {})).statusCode).toBe(200);
    const bareRow = await handle.db.execute(sql`
      SELECT status, id_scan_passed FROM idv_inquiries WHERE provider_ref = ${bare}
    `);
    expect(bareRow.rows[0]).toMatchObject({ status: "approved", id_scan_passed: false });
    const bareRecord = await handle.db.execute(sql`
      SELECT result, provider_checks FROM idv_check_records WHERE persona_inquiry_id = ${bare}
    `);
    expect(bareRecord.rows[0]).toMatchObject({ result: "method_not_completed", provider_checks: "ID list not present" });
    expect(bareRecord.rows[0]?.result).not.toBe("pass");
    decisions.delete(bare);
  });

  it("reuses an open check only for the same method", async () => {
    await handle.db.execute(sql`
      UPDATE idv_inquiries SET status = 'failed'
       WHERE shop_id = ${DEMO.legalEntityId} AND status IN ('starting', 'in progress', 'needs review')
    `);
    const scan = await docApp.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
      payload: { tier: "3", method: "counter_id_scan", clientId: "cli-doc" },
    });
    expect(scan.statusCode, scan.body).toBe(200);
    const link = await docApp.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
      payload: { tier: "3", method: "id_and_selfie", clientId: "cli-doc" },
    });
    expect(link.statusCode, link.body).toBe(200);
    expect(link.json().referenceId).not.toBe(scan.json().referenceId);
    expect(link.json().reused).toBe(false);
    const again = await docApp.inject({
      method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
      payload: { tier: "3", method: "counter_id_scan", clientId: "cli-doc" },
    });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json().reused).toBe(true);
    expect(again.json().referenceId).toBe(scan.json().referenceId);
    await handle.db.execute(sql`UPDATE idv_inquiries SET status = 'failed' WHERE client_id = 'cli-doc' AND status IN ('starting', 'in progress')`);
  });

  it("reports one check's status, fetches a decision that is past five minutes, and expires a stale check", async () => {
    const live = "35353535-3636-4333-8444-393939393939";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, created_at)
      VALUES ('ref-status-live', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${live}, 'cli-didit', 'in progress', 'id_and_selfie', now())
    `);
    const open = await app.inject({ method: "GET", url: `/api/idv/inquiries/${live}/status`, cookies: cookies.teller });
    expect(open.statusCode, open.body).toBe(200);
    expect(open.json()).toMatchObject({ status: "in progress", phase: "waiting", result: null });

    const due = "36363636-3737-4333-8444-404040404040";
    decisions.set(due, {
      status: "Declined",
      decision: { id_verifications: [{ status: "Declined" }], liveness_checks: [{ status: "Declined" }], face_matches: [{ status: "Declined" }] },
    });
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, created_at)
      VALUES ('ref-status-due', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${due}, 'cli-didit', 'in progress', 'id_and_selfie', now() - interval '6 minutes')
    `);
    expect(await reconcileDiditInquiry(handle.db, due, ENV, { fetch: fetchStub })).toBe("fetched");
    const declined = await app.inject({ method: "GET", url: `/api/idv/inquiries/${due}/status`, cookies: cookies.teller });
    expect(declined.json()).toMatchObject({ phase: "declined", result: "declined" });
    decisions.delete(due);

    const stale = "37373737-3838-4333-8444-414141414141";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, created_at)
      VALUES ('ref-status-stale', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${stale}, 'cli-didit', 'in progress', 'id_and_selfie', now() - interval '25 hours')
    `);
    expect(await reconcileDiditInquiry(handle.db, stale, ENV, { fetch: fetchStub })).toBe("expired");
    const expired = await app.inject({ method: "GET", url: `/api/idv/inquiries/${stale}/status`, cookies: cookies.teller });
    expect(expired.json().phase).toBe("expired");
    const openCount = await handle.db.execute(sql`
      SELECT count(*)::int AS n FROM idv_inquiries WHERE provider_ref = ${stale} AND status IN ('starting', 'in progress', 'needs review')
    `);
    expect(Number((openCount.rows[0] as { n: number }).n)).toBe(0);

    const cancel = await app.inject({
      method: "POST", url: `/api/idv/inquiries/${live}/cancel`, cookies: cookies.teller, payload: {},
    });
    expect(cancel.statusCode, cancel.body).toBe(200);
    expect(cancel.json()).toEqual({ cancelled: true });
    const after = await app.inject({ method: "GET", url: `/api/idv/inquiries/${live}/status`, cookies: cookies.teller });
    expect(after.json()).toMatchObject({ status: "cancelled", phase: "cancelled" });
  });

  it("starts a counter ID scan when the branch has no province", async () => {
    await handle.db.update(schema.tenants).set({ isTestShop: true }).where(eq(schema.tenants.id, DEMO.tenantId));
    await enable("didit");
    await handle.db.execute(sql`UPDATE idv_shop_config SET face_crop_enabled = true WHERE shop_id = ${DEMO.legalEntityId}`);
    await handle.db.execute(sql`
      UPDATE idv_inquiries SET status = 'failed'
       WHERE shop_id = ${DEMO.legalEntityId} AND status IN ('starting', 'in progress', 'needs review')
    `);
    await handle.db.update(schema.branches).set({ province: null }).where(eq(schema.branches.id, DEMO.branchId));
    try {
      const blocked = await docApp.inject({
        method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
        payload: { tier: "3", clientId: "cli-doc" },
      });
      expect(blocked.statusCode).toBe(409);
      expect(blocked.json().code).toBe("COUNTER_ONLY");
      const started = await docApp.inject({
        method: "POST", url: "/api/idv/start-check", cookies: cookies.teller,
        payload: { tier: "3", method: "counter_id_scan", clientId: "cli-doc" },
      });
      expect(started.statusCode, started.body).toBe(200);
      expect(started.json().method).toBe("ID scanned at the counter");
      const consent = await docApp.inject({
        method: "POST", url: "/api/idv/consents", cookies: cookies.teller,
        payload: {
          clientId: "cli-doc", choice: "agreed", language: "en", inquiryId: started.json().providerRef,
          copyVersion: DIDIT_CONSENT_VERSION, faceCropShown: true,
        },
      });
      expect(consent.statusCode, consent.body).toBe(200);
      expect(consent.json().persona).toBe(false);
      const link = await docApp.inject({
        method: "POST", url: `/api/idv/inquiries/${started.json().providerRef}/one-time-link`,
        cookies: cookies.teller, payload: {},
      });
      expect(link.statusCode, link.body).toBe(200);
      expect(link.json().url).toContain("https://verify.didit.me/");
    } finally {
      await handle.db.update(schema.branches).set({ province: "ON" }).where(eq(schema.branches.id, DEMO.branchId));
      await handle.db.execute(sql`UPDATE idv_inquiries SET status = 'failed' WHERE client_id = 'cli-doc' AND status IN ('starting', 'in progress')`);
    }
  });

  it("keeps a cancelled check cancelled when a late Approved arrives", async () => {
    const session = "41414141-4242-4333-8444-434343434343";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method)
      VALUES ('ref-cancel-late', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', 'in progress', 'counter_id_scan')
    `);
    const cancelled = await app.inject({
      method: "POST", url: `/api/idv/inquiries/${session}/cancel`, cookies: cookies.teller, payload: {},
    });
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    armDecision(session, { id_verifications: [{ status: "Approved" }] }, "Approved", DOC);
    expect((await scanWebhook(session, "ref-cancel-late", "Approved", { id_verifications: [{ status: "Approved" }] })).statusCode).toBe(200);
    const row = await handle.db.execute(sql`
      SELECT status, id_scan_passed FROM idv_inquiries WHERE provider_ref = ${session}
    `);
    expect(row.rows[0]).toMatchObject({ status: "cancelled" });
    expect(row.rows[0]?.id_scan_passed).not.toBe(true);
    const passes = await handle.db.execute(sql`
      SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session} AND result = 'pass'
    `);
    expect(passes.rows).toEqual([]);
  });

  it("does not pass a counter scan whose workflow is not the document workflow", async () => {
    const session = "42424242-4343-4333-8444-444444444444";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method)
      VALUES ('ref-wrong-workflow', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', 'in progress', 'counter_id_scan')
    `);
    armDecision(session, { id_verifications: [{ status: "Approved" }] }, "Approved", WORKFLOW);
    expect((await scanWebhook(session, "ref-wrong-workflow", "Approved", { id_verifications: [{ status: "Approved" }] })).statusCode).toBe(200);
    const row = await handle.db.execute(sql`
      SELECT status, id_scan_passed FROM idv_inquiries WHERE provider_ref = ${session}
    `);
    expect(row.rows[0]?.id_scan_passed).not.toBe(true);
    const passes = await handle.db.execute(sql`
      SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session} AND result = 'pass'
    `);
    expect(passes.rows).toEqual([]);
  });

  it("expires an Approved that arrives a day after the check started", async () => {
    const session = "43434343-4444-4333-8444-454545454545";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, created_at)
      VALUES ('ref-late-approved', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', 'in progress', 'id_and_selfie', now() - interval '25 hours')
    `);
    armDecision(session, {
      id_verifications: [{ status: "Approved" }],
      liveness_checks: [{ status: "Approved" }],
      face_matches: [{ status: "Approved" }],
    });
    expect((await scanWebhook(session, "ref-late-approved", "Approved", {})).statusCode).toBe(200);
    const row = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${session}`);
    expect(row.rows[0]).toMatchObject({ status: "expired" });
    const passes = await handle.db.execute(sql`
      SELECT result FROM idv_check_records WHERE persona_inquiry_id = ${session} AND result = 'pass'
    `);
    expect(passes.rows).toEqual([]);
  });

  it("skips an attest-ready scan, expires needs review after a day, and does not fetch twice inside a minute", async () => {
    const ready = "44444444-4545-4333-8444-464646464646";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, id_scan_passed, created_at)
      VALUES ('ref-attest-ready', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${ready}, 'cli-scan', 'in progress', 'counter_id_scan', true, now() - interval '6 minutes')
    `);
    const before = calls.length;
    expect(await reconcileDiditInquiry(handle.db, ready, { ...ENV, DIDIT_DOC_WORKFLOW_ID: DOC }, { fetch: fetchStub })).toBe("skipped");
    expect(calls.slice(before).some((call) => call.url.includes("/decision/"))).toBe(false);

    const review = "45454545-4646-4333-8444-474747474747";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, created_at)
      VALUES ('ref-review-old', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${review}, 'cli-scan', 'needs review', 'id_and_selfie', now() - interval '25 hours')
    `);
    expect(await reconcileDiditInquiry(handle.db, review, ENV, { fetch: fetchStub })).toBe("expired");

    const paced = "46464646-4747-4333-8444-484848484848";
    decisions.set(paced, { status: "In Progress", decision: {} });
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, created_at)
      VALUES ('ref-paced', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${paced}, 'cli-scan', 'in progress', 'id_and_selfie', now() - interval '6 minutes')
    `);
    const now = Date.now();
    const firstCalls = calls.length;
    expect(await reconcileDiditInquiry(handle.db, paced, ENV, { fetch: fetchStub, now })).toBe("left");
    const fetched = calls.length - firstCalls;
    expect(fetched).toBeGreaterThan(0);
    expect(await reconcileDiditInquiry(handle.db, paced, ENV, { fetch: fetchStub, now: now + 1000 })).toBe("left");
    expect(calls.length - firstCalls).toBe(fetched);
    decisions.delete(paced);
  });

  it("saves a negative face answer and does not pass", async () => {
    const session = "47474747-4848-4333-8444-494949494949";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, check_method, id_scan_passed)
      VALUES ('ref-face-no', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', 'in progress', 'counter_id_scan', true)
    `);
    const saved = await app.inject({
      method: "POST", url: "/api/idv/checks/counter-scan/attest", cookies: cookies.teller,
      payload: { clientId: "cli-scan", providerRef: session, attested: false },
    });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ verified: false, pending: false });
    expect(saved.body).not.toContain("mismatch");
    const row = await handle.db.execute(sql`
      SELECT result, provider_checks FROM idv_check_records WHERE persona_inquiry_id = ${session}
    `);
    expect(row.rows[0]).toMatchObject({ result: "declined", provider_checks: "ID passed" });
    expect(JSON.stringify(row.rows)).not.toContain("mismatch");
    const inquiry = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${session}`);
    expect(inquiry.rows[0]).toMatchObject({ status: "declined" });
  });

  it("does not let a teller cancel a check that is in review", async () => {
    const session = "48484848-4949-4333-8444-505050505050";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status)
      VALUES ('ref-review-cancel', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', 'needs review')
    `);
    const refused = await app.inject({
      method: "POST", url: `/api/idv/inquiries/${session}/cancel`, cookies: cookies.teller, payload: {},
    });
    expect(refused.statusCode).toBe(403);
    const allowed = await app.inject({
      method: "POST", url: `/api/idv/inquiries/${session}/cancel`, cookies: cookies.owner, payload: {},
    });
    expect(allowed.statusCode, allowed.body).toBe(200);
    const row = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${session}`);
    expect(row.rows[0]).toMatchObject({ status: "cancelled" });
  });

  it("rotates which open checks the sweep reads", async () => {
    await handle.db.execute(sql`
      UPDATE idv_inquiries SET status = 'failed'
       WHERE provider = 'didit' AND status IN ('starting', 'in progress', 'needs review')
    `);
    for (let i = 0; i < 21; i += 1) {
      const reference = `ref-fair-${i}`;
      const session = `50505050-5151-4333-8444-${String(600000000000 + i)}`;
      await handle.db.execute(sql`
        INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status, created_at)
        VALUES (${reference}, ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'didit', ${session}, 'cli-scan', 'in progress', now() - interval '2 hours')
      `);
    }
    const top = async (bucket: string) => {
      const found = await handle.db.execute(sql`
        SELECT provider_ref FROM idv_inquiries
         WHERE reference_id LIKE 'ref-fair-%'
         ORDER BY md5(reference_id || ${bucket})
         LIMIT 20
      `);
      return (found.rows as Array<{ provider_ref: string }>).map((row) => row.provider_ref);
    };
    const minute = Math.floor(Date.now() / 60_000);
    let firstBucket = minute;
    let secondBucket = minute + 1;
    for (let i = 0; i < 40; i += 1) {
      const left = new Set(await top(String(minute + i)));
      const right = await top(String(minute + i + 1));
      if (right.some((id) => !left.has(id))) {
        firstBucket = minute + i;
        secondBucket = minute + i + 1;
        break;
      }
    }
    const seen = new Set<string>();
    const watching: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/decision/")) {
        const id = decodeURIComponent(url.split("/v3/session/")[1]?.split("/")[0] ?? "");
        seen.add(id);
        return new Response(JSON.stringify({ session_id: id, status: "In Progress", decision: {} }), { status: 200 });
      }
      return fetchStub(input, init);
    };
    await reconcilePendingDidit(handle.db, ENV, { fetch: watching, now: firstBucket * 60_000 });
    const firstSeen = new Set(seen);
    expect(firstSeen.size).toBe(20);
    seen.clear();
    await reconcilePendingDidit(handle.db, ENV, { fetch: watching, now: secondBucket * 60_000 });
    expect([...seen].some((id) => !firstSeen.has(id))).toBe(true);
  });

  it("does not ignore a refused Persona expiry write", async () => {
    const session = "inq_persona_expiry_refused";
    await handle.db.execute(sql`
      INSERT INTO idv_inquiries (reference_id, shop_id, branch_id, teller_id, provider, provider_ref, client_id, status)
      VALUES ('ref-persona-expiry', ${DEMO.legalEntityId}, ${DEMO.branchId}, 'm.costa', 'persona', ${session}, 'cli-scan', 'cancelled')
    `);
    const saved = await finishIdvWebhook(handle.db, {
      eventId: "persona:expiry-refused",
      provider: "persona",
      providerRef: session,
      referenceId: "ref-persona-expiry",
      outcome: "expired",
    }, { env: ENV });
    expect(saved).toBe("refused");
    const row = await handle.db.execute(sql`SELECT status FROM idv_inquiries WHERE provider_ref = ${session}`);
    expect(row.rows[0]).toMatchObject({ status: "cancelled" });
    const events = await handle.db.execute(sql`SELECT event_id FROM idv_events WHERE event_id = 'persona:expiry-refused'`);
    expect(events.rows).toEqual([]);
  });
});
