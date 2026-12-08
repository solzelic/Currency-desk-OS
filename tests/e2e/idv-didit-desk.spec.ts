/* Didit at the desk, against a local stub. No call leaves the machine.
   The counter scan and the send-link flow both come back with a real
   Approved or Declined record. Mail is not configured, which is the
   staging case: Copy link and Copy text are the path. */
import { createHmac, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { test, expect, hasLedger, landOnDesktop, signInAtDesk } from "./fixtures";
import type { APIRequestContext, Page } from "@playwright/test";

const requireFromServer = createRequire(path.join(process.cwd(), "server/package.json"));
const { Client } = requireFromServer("pg") as { Client: new (config: { connectionString: string }) => {
  connect(): Promise<void>;
  query(text: string, values?: unknown[]): Promise<{ rows: Array<{ is_test_shop: boolean }> }>;
  end(): Promise<void>;
} };

test.skip(!hasLedger, "needs SEAM_DATABASE_URL. The embedded database has no ledger");

const SECRET = "seam-didit-secret";
const DOC_WORKFLOW = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const STUB_PORT = Number(process.env.DIDIT_STUB_PORT);
if (!Number.isInteger(STUB_PORT) || STUB_PORT < 1) {
  throw new Error("DIDIT_STUB_PORT is required");
}
const ARTIFACTS = process.env.IDV_SHOTS_DIR || "/opt/cursor/artifacts";
const shots = process.env.IDV_SHOTS === "1";

let stub: Server | null = null;
let nextDecision: Record<string, unknown> | null = null;
let shopWasTest = false;

function uuid(): string {
  return randomUUID();
}

test.beforeAll(async () => {
  stub = createServer((req, res) => {
    const url = req.url || "";
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "POST" && url.includes("/v3/session/") && !url.includes("/decision")) {
        const id = uuid();
        res.writeHead(201, { "content-type": "application/json" });
        res.end(JSON.stringify({
          session_id: id,
          url: "https://verify.didit.me/session/seam-fixture",
        }));
        return;
      }
      if (req.method === "GET" && url.includes("/decision/")) {
        const id = decodeURIComponent(url.split("/v3/session/")[1]?.split("/")[0] || "");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          session_id: id,
          status: "Approved",
          workflow_id: DOC_WORKFLOW,
          session_url: "https://verify.didit.me/session/seam-fixture",
          decision: nextDecision ?? {
            id_verifications: [{ status: "Approved" }],
            liveness_checks: [{ status: "Approved" }],
            face_matches: [{ status: "Approved" }],
          },
        }));
        return;
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => stub!.listen(STUB_PORT, "127.0.0.1", () => resolve()));
});

test.afterAll(async () => {
  if (stub) await new Promise<void>((resolve) => stub!.close(() => resolve()));
});

function sign(raw: string): Record<string, string> {
  const body = Buffer.from(raw);
  const stamp = Math.floor(Date.now() / 1000).toString();
  const mac = createHmac("sha256", SECRET).update(body).digest("hex");
  return { "content-type": "application/json", "x-timestamp": stamp, "x-signature": mac };
}

async function postResult(page: Page, sessionId: string, status: string, decision: unknown) {
  const raw = JSON.stringify({
    webhook_type: "status.updated",
    session_id: sessionId,
    status,
    vendor_data: "",
    decision,
  });
  const res = await page.request.post("/api/webhooks/idv/didit", { data: raw, headers: sign(raw) });
  expect(res.ok(), await res.text()).toBeTruthy();
}

async function shotThemes(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(ARTIFACTS, { recursive: true });
  await page.evaluate(() => {
    const skip = document.querySelector(".cdos-tour-skip");
    if (skip instanceof HTMLButtonElement) skip.click();
  });
  for (const theme of ["light", "dark"] as const) {
    await page.evaluate((next) => {
      const set = (window as unknown as { CDOS?: { theme?: { set: (value: string) => void } } }).CDOS?.theme?.set;
      if (set) set(next);
    }, theme);
    for (const width of [390, 1280] as const) {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.screenshot({ path: path.join(ARTIFACTS, `${name}-${theme}-${width}.png`) });
    }
  }
  await page.evaluate(() => {
    const set = (window as unknown as { CDOS?: { theme?: { set: (value: string) => void } } }).CDOS?.theme?.set;
    if (set) set("light");
  });
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function shot(page: Page, name: string) {
  if (!shots) return;
  mkdirSync(ARTIFACTS, { recursive: true });
  await page.evaluate(() => {
    const skip = document.querySelector(".cdos-tour-skip");
    if (skip instanceof HTMLButtonElement) skip.click();
    const theme = (window as unknown as { CDOS?: { theme?: { set: (v: string) => void } } }).CDOS?.theme;
    if (theme) theme.set("light");
  });
  for (const width of [1280, 390] as const) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.screenshot({ path: path.join(ARTIFACTS, `${name}-${width}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function armDidit(request: APIRequestContext) {
  const db = new Client({ connectionString: process.env.SEAM_DATABASE_URL });
  await db.connect();
  try {
    const prior = await db.query("SELECT is_test_shop FROM tenants WHERE id = 'tnt-yorkfx'");
    shopWasTest = prior.rows[0]?.is_test_shop === true;
    await db.query("UPDATE tenants SET is_test_shop = true WHERE id = 'tnt-yorkfx'");
    await db.query("UPDATE idv_inquiries SET status = 'failed' WHERE shop_id = 'le-yorkfx-canada' AND status IN ('starting', 'in progress', 'needs review')");
  } finally {
    await db.end();
  }
  const login = await request.post("/api/auth/login", {
    data: { staffId: "j.masri", password: "yorkville", tenantId: "tnt-yorkfx" },
  });
  expect(login.ok(), await login.text()).toBeTruthy();
  const saved = await request.put("/api/settings/idv", {
    data: {
      provider: "didit",
      checksEnabled: true,
      faceCropEnabled: true,
      privacyContact: "Privacy officer",
      privacyEmail: "privacy@yorkfx.example",
      privacyPhone: "416-555-0100",
      privacyPolicyUrl: "https://yorkfx.example/privacy",
    },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
}

test.beforeAll(async ({ request }) => {
  if (!hasLedger) return;
  await armDidit(request);
});

test.afterAll(async ({ request }) => {
  if (!hasLedger) return;
  const login = await request.post("/api/auth/login", {
    data: { staffId: "j.masri", password: "yorkville", tenantId: "tnt-yorkfx" },
  });
  if (login.ok()) {
    await request.put("/api/settings/idv", {
      data: { provider: "persona", checksEnabled: false, faceCropEnabled: true },
    });
  }
  const db = new Client({ connectionString: process.env.SEAM_DATABASE_URL! });
  await db.connect();
  try {
    await db.query("UPDATE tenants SET is_test_shop = $1 WHERE id = 'tnt-yorkfx'", [shopWasTest]);
    await db.query("UPDATE idv_inquiries SET status = 'failed' WHERE shop_id = 'le-yorkfx-canada' AND provider = 'didit' AND status IN ('starting', 'in progress', 'needs review')");
  } finally {
    await db.end();
  }
});

async function makeClient(page: Page, name: string): Promise<string> {
  const created = await page.evaluate(async (legalName) => {
    const res = await fetch("/api/clients", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ legalName, kind: "individual" }),
    });
    return { status: res.status, body: await res.json() };
  }, name);
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return created.body.clientId as string;
}

async function backToDesk(page: Page) {
  await page.reload();
  await landOnDesktop(page);
}

async function openCheck(page: Page, name: string) {
  await page.locator('[data-app="clients"]').click();
  await expect(page.getByText(name, { exact: true })).toBeVisible({ timeout: 20_000 });
  await page.getByText(name, { exact: true }).click();
  await page.getByTestId("id-check-start").click();
  await expect(page.getByTestId("id-check-flow")).toBeVisible();
}

async function captureSession(page: Page): Promise<string> {
  const seen = page.waitForResponse((res) => res.url().includes("/api/idv/start-check") && res.ok());
  return seen.then(async (res) => (await res.json()).providerRef as string);
}

test("send link: mail is not set up, then Approved, Declined, expired, and the long wait", async ({ page }) => {
  test.setTimeout(180_000);
  nextDecision = null;
  await signInAtDesk(page, "m.costa");
  const name = `Didit Link ${Date.now()}`;
  await makeClient(page, name);
  await backToDesk(page);
  await page.locator('[data-app="clients"]').click();
  await page.getByText(name, { exact: true }).click();
  await page.getByTestId("id-check-start").click();
  await expect(page.getByTestId("id-check-primary")).toContainText("Scan the ID at the counter");
  await expect(page.getByTestId("id-check-customer-steps")).toContainText("There is no selfie.");
  await shot(page, "idv-chooser");
  await page.getByTestId("id-check-more").getByRole("button", { name: "More options" }).click();
  await expect(page.getByTestId("id-check-more-list")).toBeVisible();
  await shot(page, "idv-more-open");
  await page.getByTestId("id-check-more-3").click();
  await expect(page.getByTestId("id-check-notice")).toBeVisible();
  await shot(page, "idv-notice");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("id-check-consent")).toBeVisible();
  await shot(page, "idv-consent");
  await page.getByTestId("id-check-agree-box").check();
  const session = captureSession(page);
  await page.getByRole("button", { name: "I agree" }).click();
  const providerRef = await session;
  await expect(page.getByTestId("id-check-link")).toBeVisible();
  await expect(page.getByTestId("id-check-result-wait")).toContainText("Waiting for the customer");
  await shot(page, "idv-waiting");
  await page.getByTestId("id-check-send-email").fill("customer@example.com");
  await page.getByTestId("id-check-send-email-btn").click();
  await expect(page.getByTestId("id-check-mail-unset")).toContainText("Email is not set up");
  await expect(page.getByTestId("id-check-copy-link")).toBeVisible();
  await expect(page.getByTestId("id-check-copy-text")).toBeVisible();
  await shot(page, "idv-mail-unset");
  await shot(page, "idv-link");
  nextDecision = {
    id_verifications: [{ status: "Approved" }],
    liveness_checks: [{ status: "Approved" }],
    face_matches: [{ status: "Approved" }],
  };
  await postResult(page, providerRef, "Approved", {});
  await expect(page.getByTestId("id-check-done")).toContainText("ID checked", { timeout: 20_000 });
  await shot(page, "idv-approved");
  await page.getByTestId("id-check-close").click();

  const declinedName = `Didit Declined ${Date.now()}`;
  await makeClient(page, declinedName);
  await backToDesk(page);
  await openCheck(page, declinedName);
  await page.getByTestId("id-check-more").getByRole("button", { name: "More options" }).click();
  await page.getByTestId("id-check-more-3").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("id-check-agree-box").check();
  const declinedSession = captureSession(page);
  await page.getByRole("button", { name: "I agree" }).click();
  const declinedRef = await declinedSession;
  await postResult(page, declinedRef, "Declined", {
    id_verifications: [{ status: "Declined" }],
    liveness_checks: [{ status: "Declined" }],
    face_matches: [{ status: "Declined" }],
  });
  await expect(page.getByTestId("id-check-result")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("id-check-next-in-person")).toBeVisible();
  await expect(page.getByTestId("id-check-next-new")).toBeVisible();
  await shot(page, "idv-declined");
  await page.getByTestId("id-check-close").click();

  const expiredName = `Didit Expired ${Date.now()}`;
  await makeClient(page, expiredName);
  await backToDesk(page);
  await openCheck(page, expiredName);
  await page.getByTestId("id-check-more").getByRole("button", { name: "More options" }).click();
  await page.getByTestId("id-check-more-3").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("id-check-agree-box").check();
  const expiredSession = captureSession(page);
  await page.getByRole("button", { name: "I agree" }).click();
  const expiredRef = await expiredSession;
  await postResult(page, expiredRef, "Expired", {});
  await expect(page.getByTestId("id-check-result")).toContainText("expired", { timeout: 20_000 });
  await expect(page.getByTestId("id-check-next-new")).toBeVisible();
  await shot(page, "idv-expired");
  await page.getByTestId("id-check-close").click();

  const waitName = `Didit Wait ${Date.now()}`;
  await makeClient(page, waitName);
  await backToDesk(page);
  await page.evaluate(() => {
    (window as unknown as { CDOS: { idCheckWaitMs?: number } }).CDOS.idCheckWaitMs = 600;
  });
  await openCheck(page, waitName);
  await page.getByTestId("id-check-more").getByRole("button", { name: "More options" }).click();
  await page.getByTestId("id-check-more-3").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("id-check-agree-box").check();
  await page.getByRole("button", { name: "I agree" }).click();
  await expect(page.getByTestId("id-check-wait-long")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("id-check-send-again")).toBeVisible();
  await expect(page.getByTestId("id-check-wait-in-person")).toBeVisible();
  await expect(page.getByTestId("id-check-wait-close")).toBeVisible();
  await expect(page.getByTestId("id-check-result-wait")).toContainText("Still waiting");
  await shot(page, "idv-waiting-long");
});

test("counter scan: Approved then the face compare, and Declined", async ({ page }) => {
  test.setTimeout(180_000);
  nextDecision = null;
  await signInAtDesk(page, "m.costa");
  const name = `Didit Scan ${Date.now()}`;
  await makeClient(page, name);
  await backToDesk(page);
  await openCheck(page, name);
  await page.getByTestId("id-check-primary").click();
  await expect(page.getByTestId("id-check-scan-notice")).toBeVisible();
  await expect(page.getByTestId("id-check-scan-notice")).not.toContainText("I agree to this ID scan. No selfie is taken.");
  await shot(page, "idv-scan-notice");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByTestId("id-check-scan-consent")).toBeVisible();
  await shot(page, "idv-scan-consent");
  await page.getByTestId("id-check-scan-agree").check();
  const session = captureSession(page);
  await page.getByRole("button", { name: "I agree" }).click();
  const providerRef = await session;
  await expect(page.getByTestId("id-check-scan")).toBeVisible();
  await expect(page.getByTestId("id-check-scan-wait")).toContainText("Waiting for the scan");
  await shot(page, "idv-scan-start");
  await postResult(page, providerRef, "Approved", { id_verifications: [{ status: "Approved" }] });
  await expect(page.getByTestId("id-check-attest")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("id-check-not-same")).toBeVisible();
  await expect(page.getByTestId("id-check-attest")).toContainText("I inspected the original ID");
  await shot(page, "idv-face-compare");
  await shotThemes(page, "idv-face-compare");
  await page.getByTestId("id-check-not-same").click();
  await expect(page.getByTestId("id-check-face-no-line")).toContainText("The face did not match the ID photo");
  await expect(page.getByTestId("id-check-face-no-in-person")).toBeVisible();
  await expect(page.getByTestId("id-check-face-no-close")).toBeVisible();
  await expect(page.getByTestId("id-check-face-no")).not.toContainText("mismatch");
  await shotThemes(page, "idv-face-no");
  await page.getByTestId("id-check-face-no-close").click();

  const passedName = `Didit Scan Pass ${Date.now()}`;
  await makeClient(page, passedName);
  await backToDesk(page);
  await openCheck(page, passedName);
  await page.getByTestId("id-check-primary").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("id-check-scan-agree").check();
  const passedSession = captureSession(page);
  await page.getByRole("button", { name: "I agree" }).click();
  const passedRef = await passedSession;
  await postResult(page, passedRef, "Approved", { id_verifications: [{ status: "Approved" }] });
  await expect(page.getByTestId("id-check-attest")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("id-check-attest-box").check();
  await page.getByTestId("id-check-attest-confirm").click();
  await expect(page.getByTestId("id-check-done")).toContainText("ID scanned. Not an ID record.", { timeout: 20_000 });
  await expect(page.getByTestId("id-check-done")).toContainText("Not screened.");
  await expect(page.getByTestId("id-check-done")).not.toContainText("ID checked");
  await expect(page.getByTestId("id-check-done")).not.toContainText("Check passed");
  await shot(page, "idv-scan-result");
  await shot(page, "idv-attest-done");
  await page.getByTestId("id-check-close").click();

  const declinedName = `Didit Scan Declined ${Date.now()}`;
  await makeClient(page, declinedName);
  await backToDesk(page);
  await openCheck(page, declinedName);
  await page.getByTestId("id-check-primary").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("id-check-scan-agree").check();
  const declinedSession = captureSession(page);
  await page.getByRole("button", { name: "I agree" }).click();
  const declinedRef = await declinedSession;
  await postResult(page, declinedRef, "Declined", { id_verifications: [{ status: "Declined" }] });
  await expect(page.getByTestId("id-check-result")).toBeVisible({ timeout: 20_000 });
  await page.getByTestId("id-check-next-new").click();
  await expect(page.getByTestId("id-check-primary")).toBeVisible();

  const waitName = `Didit Scan Wait ${Date.now()}`;
  await makeClient(page, waitName);
  await backToDesk(page);
  await page.evaluate(() => {
    (window as unknown as { CDOS: { idCheckWaitMs?: number } }).CDOS.idCheckWaitMs = 600;
  });
  await openCheck(page, waitName);
  await page.getByTestId("id-check-primary").click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByTestId("id-check-scan-agree").check();
  await page.getByRole("button", { name: "I agree" }).click();
  await expect(page.getByTestId("id-check-scan-wait-long")).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("id-check-scan-wait")).toContainText("Still waiting for the scan");
  await shot(page, "idv-scan-after-90s");
});

test("the counter scan is disabled when the document workflow is unset", async ({ page }) => {
  test.setTimeout(120_000);
  nextDecision = null;
  await signInAtDesk(page, "m.costa");
  const name = `Didit Unset ${Date.now()}`;
  await makeClient(page, name);
  await page.route("**/api/idv/consent-copy", async (route) => {
    const res = await route.fetch();
    const body = await res.json();
    body.docScan = false;
    body.noSelfieConsent = null;
    await route.fulfill({ response: res, json: body });
  });
  await backToDesk(page);
  await openCheck(page, name);
  await expect(page.getByTestId("id-check-scan-unset")).toContainText("not set up on this server");
  await expect(page.getByTestId("id-check-scan-unset")).not.toHaveAttribute("role", "button");
  await expect(page.getByTestId("id-check-primary")).toContainText("ID and selfie");
  await shot(page, "idv-scan-unset");
});
