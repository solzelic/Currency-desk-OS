import { test as base, type APIRequestContext, type Page } from "@playwright/test";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

/* ============================================================
   Shared machinery for the end-to-end walks.

   REACT COMES FROM DISK, NOT FROM unpkg

   The uncompiled shells (`CurrencyDesk OS.html`, `admin.html`) load React
   and Babel from unpkg. The built public pages name the same unpkg
   addresses but map them to /web/vendor, and the compiled web/app pages
   load /web/vendor directly; neither fetches from unpkg.
   That is fine in a browser and wrong in a test: a CDN hiccup would fail
   the build for a reason that has nothing to do with the change, and in
   a sandboxed runner the request may not leave at all. The same versions
   are in node_modules, so they are served from there. What is being
   tested is our code, not unpkg's uptime.

   THE VERSIONS HAVE TO AGREE, EXACTLY

   Those <script> tags carry an SRI `integrity` hash. The browser hashes
   whatever comes back and blocks it if the digest differs — so serving
   7.29.7 in answer to a request for 7.29.0 does not merely serve the
   wrong file, it serves nothing at all. Babel never loads, none of the
   JSX on the page ever compiles, and the panel comes up as a black
   rectangle with one line in the console. That is a genuinely horrible
   thing to debug from a CI log, so the substitution below refuses to
   guess: if node_modules and the page disagree, the test says which
   two versions and where to fix it.
   ============================================================ */
/* Playwright runs from the directory holding its config, which is the
   repo root. import.meta is not available here — the runner compiles
   these to CommonJS. */
const ROOT = process.cwd();
/* What we are willing to answer for, and the file inside each package
   that unpkg would have served. */
const VENDOR: Record<string, true> = { react: true, "react-dom": true, "@babel/standalone": true };
const UNPKG = /unpkg\.com\/((?:@[^/]+\/)?[^@/]+)@([^/]+)\/(.+)$/;

function installedVersion(pkg: string): string {
  return JSON.parse(readFileSync(path.join(ROOT, "node_modules", pkg, "package.json"), "utf8")).version;
}

export const test = base.extend<{ page: Page; resetSignup: void }>({
  resetSignup: [async ({ request }, use, testInfo) => {
    /* All browser tests share one server. Reset only the abuse history,
       leaving the real limit active throughout this test. The endpoint
       exists only on the explicitly opted-in, local Postgres seam server. */
    if (hasLedger) {
      /* A spec may override baseURL for its own isolated server. The
         history belongs to the shared server configured by Playwright. */
      const sharedServer = testInfo.config.webServer?.url;
      if (!sharedServer) throw new Error("signup reset needs the shared webServer URL");
      const response = await request.post(new URL("/api/test/reset-signup", sharedServer).href);
      if (!response.ok()) {
        throw new Error(`signup reset failed: ${response.status()} ${await response.text()}`);
      }
    }
    await use(undefined);
  }, { auto: true }],
  page: async ({ page }, use) => {
    await page.route("**unpkg.com/**", (route) => {
      const url = route.request().url();
      const m = UNPKG.exec(url);
      if (!m || !VENDOR[m[1]!]) return route.abort();
      const [, pkg, want, file] = m as unknown as [string, string, string, string];

      const have = installedVersion(pkg);
      if (have !== want) {
        throw new Error(
          `${pkg}: the page asks for ${want}, node_modules has ${have}.\n` +
            `These are served from disk and the page pins them with an SRI hash, so a\n` +
            `mismatch is blocked by the browser and the page renders nothing at all.\n` +
            `Pin "${pkg}": "${want}" in package.json, or update the <script> tag and its\n` +
            `integrity hash in 'CurrencyDesk OS.html' and 'admin.html' to ${have}.`,
        );
      }
      return route.fulfill({
        status: 200,
        contentType: "application/javascript",
        body: readFileSync(path.join(ROOT, "node_modules", pkg, file), "utf8"),
      });
    });
    /* Tailwind's CDN build is a nicety the OS degrades without, and it is
       not what any of this is testing. */
    await page.route("**cdn.tailwindcss.com**", (route) =>
      route.fulfill({ status: 200, contentType: "application/javascript", body: "" }));
    /* Fonts. Same reasoning, and a blocked font request would otherwise
       show up as a console error in every run. */
    await page.route("**fonts.googleapis.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "text/css", body: "" }));

    await use(page);
  },
});

export const expect = test.expect;

/* ============================================================
   SEAM HELPERS

   A cash figure exists in two places during any of these tests: on the
   screen, and in the ledger. The whole point of a seam test is to read
   both and assert they say the same thing — a server test and a browser
   test, run side by side, will each pass while the two disagree.

   These run only when SEAM_DATABASE_URL names a real PostgreSQL, because
   the embedded database has no ledger routes at all.
   ============================================================ */
export const hasLedger = !!process.env.SEAM_DATABASE_URL;

/* Puts the seeded York till back, through the test-only route: no
   session on that drawer, and the opening figures. Specs that share
   one book opt in with seamTest. A file that trades on a till it
   opened itself does not. */
export async function restoreSeededDesk(request: APIRequestContext): Promise<void> {
  if (!hasLedger) return;
  const response = await request.post("/api/test/reset-desk");
  if (!response.ok()) {
    throw new Error(`desk reset failed: ${response.status()} ${await response.text()}`);
  }
}

export const seamTest = test.extend({
  resetDesk: [async ({ request }, use) => {
    await restoreSeededDesk(request);
    await use(undefined);
  }, { auto: true }],
});


/**
 * Get from wherever the page is to the desk itself.
 *
 * An owner, and anyone posted to more than one branch, is asked where
 * they are working before the desk opens. A person with one branch and
 * a till on it lands straight on the desktop.
 *
 * The desk signal is an open window. The module strip used to be the
 * signal, because it always said "Rates" (once "Rate Board"), and a phone
 * hides that strip.
 *
 * Exported because ANY reload puts an owner back on that screen, and a
 * helper that reloads mid-test (to open a till, to top up a drawer) leaves
 * the caller on the chooser with no error to explain why the next click
 * found nothing. Call this after a reload.
 */
export async function landOnDesktop(page: Page, opts: { stayOnHome?: boolean } = {}): Promise<void> {
  const chooser = page.getByRole("heading", { name: /Where are you working/i });
  const deskWin = page.locator("#desktop .win.show");
  /* A wide window still paints "Rates" on the module strip before the
     window has finished opening. A phone hides that strip. */
  const rateBoard = page.getByText(/^Rates$/i).first();
  /* isVisible answers this instant. A missing window or label is
     false, not an error, so there is nothing to catch. A throw is a
     broken page and the helper should fail on it. */
  /* A desktop lands on Home with no window open. */
  const home = page.locator("[data-desk-home]");
  const arrived = () =>
    Promise.race([
      deskWin.first().waitFor({ state: "visible", timeout: 15_000 }),
      home.waitFor({ state: "visible", timeout: 15_000 }),
    ]);
  const onDesk = async () =>
    (await deskWin.first().isVisible()) ||
    (await home.isVisible()) ||
    (await rateBoard.isVisible());
  /* Waits for whichever arrives. `isVisible()` does NOT wait — it answers
     about this instant — so asking it straight after a reload answered "no
     chooser" while the chooser was still rendering. */
  await Promise.race([
    chooser.waitFor({ state: "visible", timeout: 45_000 }),
    deskWin.first().waitFor({ state: "visible", timeout: 45_000 }),
    home.waitFor({ state: "visible", timeout: 45_000 }),
    rateBoard.waitFor({ state: "visible", timeout: 45_000 }),
  ]);
  if (!(await chooser.isVisible()) || (await onDesk())) {
    await frontWindow(page, !opts.stayOnHome);
    return;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    /* A free drawer by preference: the chooser labels each till with who is
       on it, and a session outlives a browser context, so the obvious first
       till is often one this same person already holds. Scoped to the
       chooser so a phone tab named Till is not that button. */
    const free = page.locator("#lock").getByRole("button", { name: /· free$/ });
    const anyTill = page.locator("#lock").getByRole("button", { name: /^(Till \d|Wholesale)/ });
    await ((await free.count()) ? free.first() : anyTill.first()).click();
    await page.getByRole("button", { name: /^Open workspace$/ }).click();
    /* Somebody may already be on that drawer. The desk asks before taking
       it, and confirming is what a person does. */
    const takeOver = page.getByRole("button", { name: /^Take over till$/ });
    /* A missing Take over button is false. The catch is only a
       navigation that destroys the page mid-question: that attempt
       did not show the button, so the loop continues. */
    if (await takeOver.isVisible({ timeout: 3_000 }).catch(() => false)) await takeOver.click();
    if (await onDesk()) {
      await frontWindow(page, !opts.stayOnHome);
      return;
    }
    /* This till did not open the desk. The loop tries another, and
       the wait after the loop throws if none of them do. */
    await arrived().catch(() => {
      /* ignored on purpose: a timeout here is the retry, not the result */
    });
    if (await onDesk()) {
      await frontWindow(page, !opts.stayOnHome);
      return;
    }
  }
  await Promise.race([
    deskWin.first().waitFor({ state: "visible", timeout: 45_000 }),
    home.waitFor({ state: "visible", timeout: 45_000 }),
  ]);
  await frontWindow(page, !opts.stayOnHome);
}

/* A desktop lands on Home; a phone still opens the Ledger (or Rates, on
   a basic plan) as the desk appears. The specs were written against a
   desk that opened the Ledger, so on Home the helper opens it the way a
   teller does, from the dock, and then waits for it: a window that is
   still arriving sits on top of the next click. A spec about Home itself
   closes the window again. */
async function frontWindow(page: Page, openLedger = true): Promise<void> {
  const win = page.locator(".win.show.active").first();
  const home = page.locator("[data-desk-home]");
  await Promise.race([
    win.waitFor({ state: "visible", timeout: 15_000 }),
    home.waitFor({ state: "visible", timeout: 15_000 }),
  ]);
  /* A locked desk has nothing to open: the glass is over everything. */
  if (await page.locator("[data-desk-lock]").isVisible()) return;
  /* A spec about the landing itself asks to be left where the desk put it. */
  if (!openLedger) return;
  if (!(await win.isVisible())) {
    const ledger = page.locator('#appbar [data-app="ledger"]');
    await ((await ledger.isVisible()) ? ledger : page.locator('#appbar [data-app="rates"]')).click();
  }
  await win.waitFor({ state: "visible", timeout: 15_000 });
}

/** Sign in at the desk and land on the OS, whoever they are. */
export async function signInAtDesk(page: Page, staffId = "a.singh"): Promise<void> {
  await page.goto("/app");
  const status = await page.evaluate(async (id) => {
    const r = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ staffId: id, password: "yorkville", tenantId: "tnt-yorkfx" }),
    });
    return r.status;
  }, staffId);
  if (status !== 200) throw new Error(`desk sign-in failed: ${status}`);
  await page.reload();

  await landOnDesktop(page);
}

/** Ask the ledger directly, from inside the signed-in page. */
export function ledger(page: Page) {
  const get = (url: string) => page.evaluate((u) => fetch(u).then((r) => r.json()), url);
  return {
    till: () => get("/api/ledger/till-balances").then((r: any) => r.balances ?? {}),
    session: () => get("/api/ledger/till-session").then((r: any) => r.session ?? null),
    vault: () => get("/api/ledger/vault"),
    /* Put the desk in a known state through its own endpoints rather than
       fixture SQL — setup that lies about how the product works is setup
       that stops catching the product breaking. */
    async ensureOpeningBalances(balances: Record<string, string>) {
      return page.evaluate(async (b) => {
        const r = await fetch("/api/ledger/opening-balances", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ balances: b }),
        });
        return { status: r.status, body: await r.json().catch(() => ({})) };
      }, balances);
    },
  };
}

/* Sign in as the platform operator through the panel's own door.

   A desk password session is not enough: once the operator has an
   authenticator, /admin stays on the sign-in screen until a code is
   accepted, and before that the shell still will not open. The first
   call enrolls (the secret is shown once, on that response). Later
   calls reuse it. A failed test restarts the Playwright worker, so the
   secret is also kept in the machine temp directory for the rest of
   this run. It is not logged and it is not written under test-results,
   which CI uploads on failure. A server whose database already enrolled
   j.masri before this run has nothing left to read; this throws instead
   of opening a back door. Desk sign-in (signInAtDesk) stays
   password-only. */
type OperatorTotp = { period: number; generate(opts?: { timestamp?: number }): string };
const requireFromServer = createRequire(path.join(ROOT, "server/package.json"));
const OTPAuth = requireFromServer("otpauth") as {
  TOTP: new (opts: {
    issuer: string;
    label: string;
    algorithm: string;
    digits: number;
    period: number;
    secret: unknown;
  }) => OperatorTotp;
  Secret: { fromBase32(secret: string): unknown };
};
/* The suite is one worker and one database, but a failed test restarts
   the worker and a retry is a new process. The secret is shown once, so
   it is kept here for the rest of the run. Not the server log, and not
   a product back door. */
const OPERATOR_TOTP_FILE = path.join(tmpdir(), "currencydesk-seam-operator-totp.json");
let operatorTotp: OperatorTotp | null = null;
let operatorTotpSecret: string | null = null;
let operatorTotpLastStep = -1;

function totpFromBase32(secret: string): OperatorTotp {
  return new OTPAuth.TOTP({
    issuer: "CurrencyDesk",
    label: "j.masri",
    algorithm: "SHA1",
    digits: 6,
    period: 30,
    secret: OTPAuth.Secret.fromBase32(secret),
  });
}

function rememberOperator(secret: string, lastStep: number): void {
  operatorTotpSecret = secret;
  operatorTotp = totpFromBase32(secret);
  operatorTotpLastStep = lastStep;
  writeFileSync(OPERATOR_TOTP_FILE, JSON.stringify({ secret, lastStep }), { mode: 0o600 });
}

function loadOperator(): void {
  if (operatorTotp) return;
  try {
    const saved = JSON.parse(readFileSync(OPERATOR_TOTP_FILE, "utf8")) as { secret?: string; lastStep?: number };
    if (!saved.secret) return;
    operatorTotpSecret = saved.secret;
    operatorTotp = totpFromBase32(saved.secret);
    operatorTotpLastStep = saved.lastStep ?? -1;
  } catch {
    /* First sign-in of this run. */
  }
}

async function operatorCode(totp: OperatorTotp): Promise<string> {
  const period = (totp.period || 30) * 1000;
  for (let attempt = 0; attempt < 40; attempt++) {
    const now = Date.now();
    const current = Math.floor(now / period);
    /* The server accepts the current step and one either side, and it
       refuses a step it has already accepted. Stay on the current step
       or the next one so a boundary does not hand it a code that has
       just fallen out of the window. */
    const open = [current, current + 1].filter((step) => step > operatorTotpLastStep);
    if (open.length) {
      const step = Math.min(...open);
      if (operatorTotpSecret) rememberOperator(operatorTotpSecret, step);
      else operatorTotpLastStep = step;
      return totp.generate({ timestamp: step * period + Math.floor(period / 2) });
    }
    const resumeAt = operatorTotpLastStep * period;
    const wait = Math.min(Math.max(resumeAt - now + 250, 250), period);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  throw new Error("operator authenticator window did not advance");
}

export async function signInAsOperator(page: Page): Promise<void> {
  loadOperator();
  await page.goto("/admin");
  const started = await page.evaluate(async () => {
    const r = await fetch("/api/admin/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ staffId: "j.masri", password: "yorkville", tenantId: "tnt-yorkfx" }),
    });
    const body = await r.json().catch(() => ({}));
    return { status: r.status, body: body as { step?: string; ticket?: string; manualSecret?: string } };
  });
  if (started.status !== 200) throw new Error(`operator sign-in failed: ${started.status}`);
  const step = started.body.step;
  const ticket = started.body.ticket;
  if (!ticket) throw new Error("operator sign-in did not return a ticket");

  let totp = operatorTotp;
  if (step === "enroll") {
    const secret = started.body.manualSecret;
    if (!secret) throw new Error("operator enrollment did not return a setup key");
    rememberOperator(secret, -1);
    totp = operatorTotp;
  } else if (step === "totp") {
    if (!totp) {
      throw new Error(
        "j.masri is already enrolled and this process never saw the authenticator secret. The panel shows it once. Restart the seam server against a fresh database.",
      );
    }
  } else {
    throw new Error(`operator sign-in returned an unexpected step`);
  }
  if (!totp) throw new Error("operator authenticator is missing");

  const code = await operatorCode(totp);
  const confirmPath = step === "enroll" ? "/api/admin/login/enroll" : "/api/admin/login/totp";
  const confirmed = await page.evaluate(
    async ({ confirmPath, ticket, code }) => {
      const r = await fetch(confirmPath, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ticket, code }),
      });
      return r.status;
    },
    { confirmPath, ticket, code },
  );
  if (confirmed !== 200) throw new Error(`operator ${step} failed: ${confirmed}`);
}

/* Wait for a Babel-compiled page to have actually rendered. These pages
   compile in the browser, so "loaded" and "showing anything" are several
   hundred milliseconds apart and the gap moves with machine speed. */
export async function rendered(page: Page, text: string | RegExp): Promise<void> {
  await page.getByText(text).first().waitFor({ state: "visible", timeout: 45_000 });
}

/* The six-digit code, read off the server's output the way a person does
   while email is not configured: the send is written out rather than
   delivered. The log is tee'd to a file by the webServer command, so
   there is no test-only endpoint and no backdoor in the product.

   Polled, because the send and the write race on a fast machine. */
const SERVER_LOG = path.join(ROOT, "test-results", "server.log");
export async function codeFor(email: string, since = 0): Promise<string> {
  for (let i = 0; i < 60; i++) {
    let log = "";
    try { log = readFileSync(SERVER_LOG, "utf8").slice(since); } catch { /* not written yet */ }
    const line = log.split("\n").reverse().find((l) => l.includes(`to=${email}`) && /\b\d{6}\b/.test(l));
    const m = line?.match(/\b(\d{6})\b/);
    if (m) return m[1]!;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no verification code for ${email} in the server output`);
}
export function logSize(): number {
  try { return readFileSync(SERVER_LOG, "utf8").length; } catch { return 0; }
}

/* On a desktop the Cash drawer and Settings are no longer on the dock:
   the drawer is on the tools bar and Settings is in the power menu. A
   phone, where the dock was never drawn, has its own ways in and a spec
   for a phone uses those. These open each the way a person at the desk
   does. */
export async function openCashDrawer(page: Page): Promise<void> {
  const dock = page.locator('#appbar [data-app="till"]');
  if (await dock.isVisible()) {
    await dock.click();
    return;
  }
  const tools = page.locator("[data-desk-tools]");
  if ((await tools.getAttribute("data-desk-tools")) === "folded") await tools.getByRole("button", { name: "Open the tools bar" }).click();
  await page.locator('[data-desk-tools="open"]').getByRole("button", { name: "Cash drawer", exact: true }).click();
  await page.locator("[data-till-menu]").getByRole("menuitem", { name: "Open Cash drawer" }).click();
}

export async function openSettings(page: Page): Promise<void> {
  const dock = page.locator('#appbar [data-app="settings"]');
  if (await dock.isVisible()) {
    await dock.click();
    return;
  }
  await page.locator(".mb-op-power").click();
  await page.locator(".mb-menu").getByText("Settings", { exact: true }).click();
}

/* Deals on hold are kept by the server for the person who left them, so
   a spec that leaves one behind would hand it to the next spec that signs
   in as the same person. This ends every open hold of whoever is signed
   in on the page. */
export async function dropHeldDeals(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const got = await fetch("/api/held-deals").then((r) => (r.ok ? r.json() : { deals: [] })).catch(() => ({ deals: [] }));
    for (const d of got.deals || []) {
      await fetch("/api/held-deals/" + encodeURIComponent(d.id), { method: "DELETE", headers: { "content-type": "application/json" }, body: JSON.stringify({ reason: "dropped" }) });
    }
  }).catch(() => {});
}
