/* The admin panel's Errors page.

   A server failure used to be one line in the host's log. Now each
   distinct failure is a counted row the platform team can open. This
   spec puts two failures in the table the way the server writes them,
   then reads the page: both are listed with where they are in the code,
   and marking one resolved moves it out of the open list. */
import path from "node:path";
import { createRequire } from "node:module";
import { test, expect, signInAsOperator } from "./fixtures";

const hasDatabase = !!process.env.SEAM_DATABASE_URL;
test.skip(!hasDatabase, "needs SEAM_DATABASE_URL to place the failures");

const requireFromServer = createRequire(path.join(process.cwd(), "server", "package.json"));
const { Pool } = requireFromServer("pg") as { Pool: new (o: { connectionString: string }) => { query(text: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; end(): Promise<void> } };

const A = "e2e0000000000000000a";
const B = "e2e0000000000000000b";
let pool: InstanceType<typeof Pool>;

test.beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.SEAM_DATABASE_URL! });
  await pool.query("DELETE FROM server_errors WHERE fingerprint = ANY($1::text[])", [[A, B]]);
  await pool.query(
    `INSERT INTO server_errors (fingerprint,kind,name,sql_state,where_at,method,status,frames,count,first_seen,last_seen,last_commit) VALUES
     ($1,'request','DrizzleQueryError','57P01','/api/e2e/ledger/:transactionId','POST',500,$3::jsonb,37,now()-interval '3 hours',now()+interval '2 minutes','abc1234'),
     ($2,'request','TypeError',NULL,'/api/e2e/clients/:clientId/documents','POST',500,$4::jsonb,2,now()-interval '1 day',now()+interval '1 minute','abc1234')`,
    [A, B, JSON.stringify(["postTransaction (src/ledger/service.ts:412)", "handler (src/ledger/routes.ts:388)"]), JSON.stringify(["addDocument (src/clients/records.ts:701)"])],
  );
});
test.afterAll(async () => {
  await pool.query("DELETE FROM server_errors WHERE fingerprint = ANY($1::text[])", [[A, B]]);
  await pool.end();
});

test("the platform team reads each failure, opens it, and resolves it", async ({ page }) => {
  await signInAsOperator(page);
  await page.goto("/admin#/errors");
  await page.reload();
  await expect(page.getByRole("heading", { name: "Errors", level: 1 })).toBeVisible({ timeout: 45_000 });

  const open = page.getByTestId("errors-open");
  const ledger = open.locator("[data-error-row]", { hasText: "/api/e2e/ledger/:transactionId" });
  const clients = open.locator("[data-error-row]", { hasText: "/api/e2e/clients/:clientId/documents" });
  await expect(ledger).toBeVisible();
  await expect(clients).toBeVisible();
  await expect(ledger).toContainText("37 times");
  await expect(ledger).toContainText("DrizzleQueryError · SQLSTATE 57P01 · sent 500");

  await ledger.getByRole("button").first().click();
  await expect(ledger).toContainText("postTransaction (src/ledger/service.ts:412)");
  await expect(ledger).toContainText("last on commit abc1234");

  await ledger.getByRole("button", { name: "Mark as resolved" }).click();
  await expect(open.locator("[data-error-row]", { hasText: "/api/e2e/ledger/:transactionId" })).toHaveCount(0);
  await expect(page.locator("[data-error-row]", { hasText: "/api/e2e/ledger/:transactionId" })).toBeVisible();
  await expect(clients).toBeVisible();
  const saved = await pool.query("SELECT resolved_at FROM server_errors WHERE fingerprint=$1", [A]);
  expect(saved.rows[0]!.resolved_at).not.toBeNull();

  // Overview says so too, in a sentence
  await page.goto("/admin#/overview");
  await expect(page.getByText("Server errors").first()).toBeVisible();
});

test("the public status answer is open to anyone and names three parts", async ({ page }) => {
  const res = await page.request.get("/api/status");
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(Object.keys(body.components).sort()).toEqual(["api", "boc", "database", "rates"]);
  expect(body.components.boc === "ok" || body.components.boc === "stale").toBe(true);
  expect(JSON.stringify(body)).not.toMatch(/lastPulled|newestDate/);
  expect(body.components.api).toBe("up");
  expect(JSON.stringify(body)).not.toMatch(/commit|migration/i);
});
