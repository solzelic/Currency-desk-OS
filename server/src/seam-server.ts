/* Playwright boots this file. The production entry is src/index.ts, and
   that file does not import the desk reset. */
import { bootServer, listenServer } from "./index.js";
import { markTestShop } from "./seed.js";
import { ledgerPoolFor } from "./ledger/routes.js";
import { registerTestDeskReset } from "./ledger/test-desk-reset.js";
import { openTestMailbox } from "./email-test-mailbox.js";
import { seamBreachFetch } from "./seam-breach-range.js";

/* Keep the real password rule, but never depend on HIBP uptime in local e2e. */
globalThis.fetch = seamBreachFetch(globalThis.fetch);
const started = await bootServer();
/* Sign-up codes are never logged; the browser suite reads them here instead. */
openTestMailbox(started.app);
/* The demo shop this harness walks is a test shop, so Transfers stay on
   for the specs that send one (CD-111). Staging marks it the same way. */
await markTestShop(started.db);
const databaseUrl = process.env.LEDGER_DATABASE_URL ?? process.env.DATABASE_URL ?? "";
const pool = ledgerPoolFor(started.app);
if (pool) registerTestDeskReset(started.app, pool, databaseUrl);
await listenServer(started.app, started.db, started.pool);
