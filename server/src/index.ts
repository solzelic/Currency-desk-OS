// local secrets (OXR_APP_ID etc.) — server/.env is gitignored; in production
// these come from the host's environment (Render dashboard)
try {
  process.loadEnvFile(new URL("../.env", import.meta.url).pathname);
} catch {
  /* no .env — fine */
}

import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import { createDb, type Db } from "./db/index.js";
import { seed, DEMO } from "./seed.js";
import {
  ensureDemoStaff,
  parseDemoStaffBootstrap,
  populateDemoDesk,
  shouldPopulateDemoDesk,
} from "./demo-desk.js";
import { seedOwner } from "./platform/team.js";
import { buildApp } from "./app.js";
import { ratesSyncIntervalMs, warnRatesSyncMinutes } from "./rates/sync-interval.js";
import { startRatesSync } from "./rates/sync-schedule.js";
import { BOC_SYNC_MS, bocSyncEnabled, fetchBocDailyRates, startBocSync } from "./rates/boc.js";
import { ledgerPoolFor } from "./ledger/routes.js";
import { noteBoc, noteRatesOff } from "./monitoring/signals.js";
import { notifyBocFeed } from "./monitoring/boc-alert.js";
import { recordServerError } from "./monitoring/errors.js";
import { startSanctionsFetch } from "./screening/fetch.js";
import { siteDomainRefreshIntervalMs, startSiteDomainRefresh } from "./sites.js";
import { applyResetStaffPassword } from "./auth/break-glass.js";
import { attachPoolErrorHandler, setPoolErrorLog } from "./db/pool-error.js";
import { runStagingPinReset } from "./staging/pin-reset.js";
import { QUOTE_TTL_DEFAULT_SECONDS, QUOTE_TTL_MAX_SECONDS, quoteTtlSeconds } from "./quotes/ttl.js";


for (const key of ["RATE_BOARD_MAX_AGE_SECONDS", "QUOTE_OVERRIDE_MAX_DEVIATION"] as const) {
  const value = process.env[key];
  if (value !== undefined && (!Number.isFinite(Number(value)) || Number(value) <= 0)) throw new Error(`Invalid ${key}`);
}
/* A quote's life is clamped, not refused (CD-56): a value it cannot use
   falls back to 60 seconds, and boot says so once. */
if (process.env.QUOTE_TTL_SECONDS !== undefined && String(quoteTtlSeconds()) !== process.env.QUOTE_TTL_SECONDS.trim()) {
  console.warn(`QUOTE_TTL_SECONDS is not a whole number from 1 to ${QUOTE_TTL_MAX_SECONDS}; quotes last ${QUOTE_TTL_DEFAULT_SECONDS} seconds.`);
}
if (process.env.NODE_ENV === "production" && (!process.env.DATABASE_URL || !process.env.SEED_PASSWORD)) throw new Error("DATABASE_URL and SEED_PASSWORD are required in production.");
if (process.env.NODE_ENV === "production" && !process.env.PLATFORM_MFA_KEY?.trim()) throw new Error("PLATFORM_MFA_KEY is required in production.");

export async function bootServer(): Promise<{ app: FastifyInstance; db: Db; pool: import("pg").Pool | null }> {
  const handle = await createDb();
// seed on every boot — it's idempotent (onConflictDoNothing throughout), so
// an empty database gets the demo tenant/staff/board and an existing one is
// untouched. First boot on Render provisions Neon automatically this way.
await seed(handle.db);
// the platform team is a table now; the env vars only seed the first owner
await seedOwner(handle.db);

// break-glass recovery: RESET_STAFF_PASSWORD="staffId:newpassword" resets one
// account at boot (audited, marked temporary). For the day an owner is locked
// out — set it in the Render dashboard, sign in, then REMOVE the env var:
// while it is set, every boot repeats the reset.
if (process.env.RESET_STAFF_PASSWORD) {
  await applyResetStaffPassword(handle.db, process.env.RESET_STAFF_PASSWORD);
}

// platform-admin bootstrap: PLATFORM_ADMIN_BOOTSTRAP="email:password" creates
// the operator account on a fresh deploy if it is missing. One-shot: an
// existing account's password is never overwritten. Remove the env var from
// Render after first sign-in (defense in depth — the plaintext otherwise
// stays in the host environment).
if (process.env.PLATFORM_ADMIN_BOOTSTRAP) {
  const [email, ...rest] = process.env.PLATFORM_ADMIN_BOOTSTRAP.split(":");
  const password = rest.join(":");
  if (email && password) {
    const { ensurePlatformAdmin } = await import("./admin-bootstrap.js");
    const normalized = email.trim().toLowerCase();
    const result = await ensurePlatformAdmin(handle.db, normalized, password);
    if (result === "created") {
      console.warn(`[platform-admin] created ${normalized} — sign in at /admin and enroll an authenticator, then REMOVE PLATFORM_ADMIN_BOOTSTRAP from Render`);
    } else {
      console.warn(`[platform-admin] ${normalized} already exists — password was NOT reset. REMOVE PLATFORM_ADMIN_BOOTSTRAP from Render`);
    }
  } else {
    console.warn("[platform-admin] PLATFORM_ADMIN_BOOTSTRAP malformed — expected email:password");
  }
}

// product-demo staff on York FX only. DEMO_STAFF_BOOTSTRAP="demo:password"
// creates the account (or stamps a password that has never been set). An
// existing demo password is never overwritten. Remove the env var from
// Render after first sign-in — while it is set the plaintext lives in the
// host environment.
{
  const parsed = parseDemoStaffBootstrap(process.env.DEMO_STAFF_BOOTSTRAP);
  if (process.env.DEMO_STAFF_BOOTSTRAP && !parsed) {
    console.warn("[demo-desk] DEMO_STAFF_BOOTSTRAP malformed — expected demo:password (password ≥ 8 chars). Other staff ids are refused.");
  }
  const result = await ensureDemoStaff(handle.db, parsed?.password ?? null);
  if (parsed) {
    if (result === "created" || result === "password_set") {
      console.warn("[demo-desk] staff id demo is ready — sign in at /login, then REMOVE DEMO_STAFF_BOOTSTRAP from Render");
    } else if (result === "exists") {
      console.warn("[demo-desk] staff id demo already exists — password was NOT reset. REMOVE DEMO_STAFF_BOOTSTRAP from Render");
    } else {
      console.warn("[demo-desk] DEMO_STAFF_BOOTSTRAP set but the York FX tenant is missing");
    }
  } else if (result === "created") {
    console.warn("[demo-desk] staff id demo created without a sign-in password — set DEMO_STAFF_BOOTSTRAP=demo:password once to stamp it");
  }
}

// York FX book activity. Opt-in: DEMO_POPULATE=1. Posts through the real
// quote / ledger / client-record services and is a no-op on a second boot.
// Never touches a tenant that is not York FX (siteSlug yorkfx).
if (shouldPopulateDemoDesk()) {
  const ledgerUrl = process.env.LEDGER_DATABASE_URL ?? process.env.DATABASE_URL;
  if (!ledgerUrl) {
    console.warn("[demo-desk] DEMO_POPULATE set but no DATABASE_URL — ledger activity was not seeded");
  } else {
    const { default: pg } = await import("pg");
    const pool = new pg.Pool({ connectionString: ledgerUrl });
    attachPoolErrorHandler(pool);
    try {
      const result = await populateDemoDesk(pool, handle.db);
      if (result.status === "skipped") {
        console.warn(`[demo-desk] populate skipped (${result.reason ?? "unknown"})`);
      } else {
        console.warn(
          `[demo-desk] ${result.status} — ${result.customers} customers, ${result.transactions} deals on the book, till ${result.tillOpen ? "open" : "not open"}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "unknown error";
      console.warn(`[demo-desk] populate failed — ${message}`);
    } finally {
      await pool.end();
    }
  }
}

  // Staging test shops get the stored PIN 0000 (#609 PR B), after the demo
  // seed. Three gates inside, never throws; a live database is untouched.
  if (process.env.DATABASE_URL) {
    const { default: pg } = await import("pg");
    // a database that does not answer within 5 s fails the reset (one log line), not boot
    const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5000 });
    attachPoolErrorHandler(pool);
    try { await runStagingPinReset(pool); } finally { await pool.end(); }
  }

  const app = await buildApp(handle.db);
  setPoolErrorLog(app.log);
  // buildApp loaded the custom-domain map once. A shop save reloads it on
  // this process. This safety pass covers another instance or a direct
  // database edit. The gap is 30 minutes to 24 hours
  // (SITE_DOMAIN_REFRESH_MINUTES) so an idle Neon database can suspend.
  startSiteDomainRefresh(handle.db, siteDomainRefreshIntervalMs(process.env.SITE_DOMAIN_REFRESH_MINUTES));
  return { app, db: handle.db, pool: handle.pool };
}

export async function listenServer(app: FastifyInstance, db: Db, pool: import("pg").Pool | null = null): Promise<void> {
  const port = Number(process.env.PORT ?? 8787);
  // bind all interfaces in production (Render/Railway route external traffic);
  // loopback-only in dev
  const host = process.env.HOST ?? (process.env.NODE_ENV === "production" ? "0.0.0.0" : "127.0.0.1");
  await app.listen({ port, host });
  console.log(`currencydesk-server on http://${host}:${port}`);

  // Live market rates. The gap is exactly 60 minutes.
  // RATES_SYNC_MINUTES cannot change it. A different value logs one
  // warning here and is ignored. The first check runs now. A fresh
  // snapshot waits out the rest of that hour, so this does not query
  // every 15 minutes, and a restart does not wait a second full hour.
  // RATES_SYNC=off disables it.
  if (process.env.RATES_SYNC !== "off") {
    warnRatesSyncMinutes(process.env.RATES_SYNC_MINUTES);
    startRatesSync(db, DEMO.branchId, ratesSyncIntervalMs(process.env.RATES_SYNC_MINUTES));
  } else {
    noteRatesOff();
  }
  /* The Bank of Canada's daily rate (CD-146). Off on live unless
     BOC_SYNC is exactly "on". Staging (STAGING exactly "1") runs it.
     Boot, every six hours, and once a day at 17:00 Toronto. */
  if (bocSyncEnabled()) {
    const ledger = ledgerPoolFor(app);
    if (ledger) {
      startBocSync(ledger, BOC_SYNC_MS, fetchBocDailyRates, {
        onPull: (result) => {
          noteBoc(result.ok && !result.dateGap);
          if (result.alert) void notifyBocFeed(db, result.ok ? "date_gap" : "failed");
        },
      });
    }
  }
  /* A failure outside any request: a timer, a background pull, a promise
     nobody awaited. The monitor is told and changes nothing: the process
     still ends the way Node ends it. The save is best effort, because the
     process may be gone before it lands. */
  process.on("uncaughtExceptionMonitor", (error, origin) => {
    void recordServerError(db, { kind: "process", where: origin, error });
  });
  /* Daily official-list fetch. A failure keeps the last good list.
     SCREENING_FETCH=off is the test harness. Production leaves it unset. */
  if (process.env.SCREENING_FETCH !== "off") {
    startSanctionsFetch(db, pool);
  }
}

/* Importing this module must not listen. The seam harness boots through
   bootServer and registers its own route before listenServer. */
const invokedDirectly = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  const started = await bootServer();
  await listenServer(started.app, started.db, started.pool);
}
