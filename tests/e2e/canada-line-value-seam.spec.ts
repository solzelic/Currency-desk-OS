/* The deal form's value for the dollar lines (CD-146, GitHub #631).

   The form used to work the value out itself from the board, and when
   it had no rate for a currency it used 1. Two thousand of a currency
   worth four dollars each read as CAD 2,000, and the form said no
   identification was needed.

   Now the server sends the value with its preview, measured at the Bank
   of Canada's rate, and the form prefers it. With no server figure and
   no rate the form answers "unknown", which it already treats as
   identification required. */
import path from "node:path";
import { createRequire } from "node:module";
import { test, expect, hasLedger, signInAtDesk } from "./fixtures";

test.skip(!hasLedger, "needs SEAM_DATABASE_URL. The embedded database has no ledger");

const requireFromServer = createRequire(path.join(process.cwd(), "server", "package.json"));
const { Pool } = requireFromServer("pg") as { Pool: new (c: { connectionString: string }) => { query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>; end(): Promise<void> } };
let pool: InstanceType<typeof Pool>;

test.beforeAll(async () => {
  pool = new Pool({ connectionString: process.env.SEAM_DATABASE_URL! });
  await pool.query("DELETE FROM boc_daily_rates WHERE currency = 'USD'");
  await pool.query("DELETE FROM boc_feed");
  await pool.query(`INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit) VALUES (
    (CASE WHEN (timezone('America/Toronto', now()))::time >= time '16:30'
          THEN (timezone('America/Toronto', now()))::date
          ELSE (timezone('America/Toronto', now()))::date - 1 END), 'USD', 3.2000)`);
});
test.afterAll(async () => {
  await pool.query("DELETE FROM boc_daily_rates WHERE currency = 'USD'");
  await pool.end();
});

test("the form takes the line value from the server, and never values cash one for one", async ({ page }) => {
  await signInAtDesk(page);

  /* The server's answer for USD 1,000 with the bank at 3.2000. The board
     has it far lower, so the two figures cannot be confused. */
  const preview = await page.evaluate(() =>
    (window as any).CDOS.Backend.previewQuote({ from: "USD", to: "CAD", inputAmount: "1000.00", feeCad: "0.00", direction: "customer_sell_foreign" }),
  );
  expect(preview.threshold).toMatchObject({ home: "3200.00", source: "boc", stale: false });
  expect(Number(preview.outputAmount)).toBeLessThan(3000);

  const read = await page.evaluate((p) => {
    const line = (window as any).CDOS._lineValue;
    return {
      // the server's figure wins for the currency and amount it was asked about
      server: line.serverLineHome(p, "USD", 1000),
      // a preview for another amount or currency is not used
      otherAmount: line.serverLineHome(p, "USD", 500),
      otherCurrency: line.serverLineHome(p, "EUR", 1000),
      none: line.serverLineHome(null, "USD", 1000),
      // a deal the server could not value is over every line: unknown, which asks for ID
      over: line.serverLineHome({ from: "USD", inputAmount: "1000.00", threshold: { home: null, overEveryLine: true } }, "USD", 1000),
      // the board fallback, before the server answers
      dollars: line.cashInHome(250, "CAD", "CAD"),
      nothing: line.cashInHome(0, "USD", "CAD"),
      // a currency the desk has no rate for used to be valued at 1 to 1
      noRate: line.cashInHome(5000, "ZZZ", "CAD"),
    };
  }, preview);

  expect(read.server).toBe(3200);
  expect(read.otherAmount).toBeUndefined();
  expect(read.otherCurrency).toBeUndefined();
  expect(read.none).toBeUndefined();
  expect(read.over).toBeNull();
  expect(read.dollars).toBe(250);
  expect(read.nothing).toBe(0);
  expect(read.noRate).toBeNull();
});
