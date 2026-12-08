import { defineConfig, devices } from "@playwright/test";

/* ============================================================
   End-to-end, against what actually ships.

   This used to boot the Vite app and open frontend.html — an
   application production never builds and never serves. Every run was
   green and none of it touched the code a customer loads.

   So it boots the real server, configured the way Render configures it:
   the compiled OS at /app, the built marketing pages at /, the panel at
   /admin. In-memory Postgres so a run leaves nothing behind, and rate
   syncing off so no test depends on a rate provider being up.
   ============================================================ */
const PORT = 4173;
const DIDIT_STUB_PORT = process.env.DIDIT_STUB_PORT || "4211";
process.env.DIDIT_STUB_PORT = DIDIT_STUB_PORT;

export default defineConfig({
  testDir: "./tests/e2e",
  /* One worker. These walk a shared funnel — a desk opening changes what
     the panel shows — and a flaky suite is worse than a slow one. */
  workers: 1,
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : [["list"]],
  timeout: 90_000,
  expect: { timeout: 15_000 },

  webServer: {
    /* Tee'd to a file so a test can read the verification code out of it,
       which is exactly what a person does when email is not configured:
       the send is written to the server's output instead of delivered. No
       test-only endpoint, no backdoor in the product. */
    command:
      "mkdir -p test-results && cd server && npx tsx src/seam-server.ts 2>&1 | tee ../test-results/server.log",
    url: `http://127.0.0.1:${PORT}/api/health`,
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    stdout: "pipe",
    stderr: "pipe",
    env: {
      PORT: String(PORT),
      /* The same shape Render runs: repo root as the static dir, the
         uncompiled shell named in STATIC_INDEX, the built site at the
         front. The server still prefers web/app when that output is
         present — that is what a customer loads. */
      STATIC_DIR: "..",
      STATIC_INDEX: "CurrencyDesk OS.html",
      SITE_INDEX: "web/index.html",
      /* A database that exists only for this run — unless a real PostgreSQL
         is offered for the seam suite.

         The ledger routes only register when a database URL is configured
         (`app.ts`), so with the embedded database this server has NO LEDGER
         AT ALL. That is why every cash defect in this project survived a
         green end-to-end run: the suite walked the desk with the book torn
         out. Point SEAM_DATABASE_URL at a real PostgreSQL and the server
         comes up in the shape Render runs — one database holding both the
         application tables and the ledger — so a test can drive the screen
         and then ask the ledger whether it agrees. Left unset, everything
         below behaves exactly as before. */
      DATABASE_URL: process.env.SEAM_DATABASE_URL ?? "",
      PGLITE_MEMORY: "1",
      SEED_PASSWORD: "yorkville",
      PLATFORM_ADMIN_EMAILS: "j.masri",
      /* No provider calls. Rates stay put, and email is written to the
         log — which is also where these tests read a confirmation code
         from, exactly as a person would read it off the server output. */
      RATES_SYNC: "off",
      SCREENING_FETCH: "off",
      /* The reset route allows only NODE_ENV test or development, and
         only on the seam entry. Production boots src/index.ts and does
         not set this. */
      NODE_ENV: "development",
      CD_TEST_RESET: "1",
      /* Every spec posts its applications from this one address. The
         server allows twenty an hour from one address unless this says
         otherwise (routes/enquiries.ts); Render leaves it unset. */
      ENQUIRY_IP_MAX: "1000",
      /* The ID check seam talks to a stub, not Persona. The key has no
         persona_ prefix, which this local host allows. A sandbox prefix
         is refused here and is used only when the host is staging. */
      PERSONA_API_KEY: "seam-fixture-key",
      PERSONA_WEBHOOK_SECRET: "seam-webhook-secret",
      PERSONA_API_BASE: "http://127.0.0.1:4199/api/v1",
      /* Didit seam stub on its own port. The document workflow is set here
         so the counter scan can be driven. A shop that is not a test shop
         still cannot select Didit. Live is not this process. */
      DIDIT_API_KEY: "seam-didit-key",
      DIDIT_WEBHOOK_SECRET: "seam-didit-secret",
      DIDIT_WORKFLOW_ID: "89c8dc5a-2673-4603-973a-b7172aa33c33",
      DIDIT_DOC_WORKFLOW_ID: "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff",
      DIDIT_STUB_PORT,
      DIDIT_API_BASE: `http://127.0.0.1:${DIDIT_STUB_PORT}`,
      /* The seam is NODE_ENV development, so the fixed test key is not
         used. This value exists only for that local server. */
      ID_NUMBER_KEY: "seam-id-number-key",
      /* Sign-up v2.1: the codes it emails are never logged, so the seam
         entry keeps them in memory for the suite (email-test-mailbox.ts).
         Passkeys need an origin the browser trusts: localhost, over http,
         outside production only (onboarding/passkey.ts). */
      CD_TEST_MAILBOX: "1",
      SIGNUP_TEST_SEED: "1",
      WEBAUTHN_RP_ID: "localhost",
      WEBAUTHN_ORIGINS: `http://localhost:${PORT}`,
    },
  },

  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    /* CI downloads its own browser. Some sandboxes ship one already and
       would otherwise refuse to run because the build number differs from
       what this Playwright expects — point PW_CHROMIUM at it there. */
    ...(process.env.PW_CHROMIUM ? { launchOptions: { executablePath: process.env.PW_CHROMIUM } } : {}),
  },

  /* When a run sets TZ, the browser follows it. The desktop clock spec
     pins its own zone with test.use and is not covered by this. */
  projects: [{
    name: "chromium",
    use: {
      ...devices["Desktop Chrome"],
      ...(process.env.TZ ? { timezoneId: process.env.TZ } : {}),
    },
  }, {
    /* The PIN pad bug showed up in Safari: a click left focus in the
       field behind the pad. This file is the regression for that. */
    name: "webkit",
    testMatch: /add-contact-close\.spec\.ts/,
    use: { ...devices["Desktop Safari"] },
  }],
});
