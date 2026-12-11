/* ============================================================
   A NEW SHOP'S FIRST DAY.

   `a-day-at-the-desk` runs a shift on the demo desk, which was seeded
   with staff, a board, a till and a strong room. That proves the desk.
   It does not prove that a shop nobody has ever seen can get from the
   public site to a closed, balanced drawer, because the demo never had
   to be created.

   This is that walk, on a shop made during the test by the product's
   own doors: it applies on the public site, the operator approves it,
   the owner sets the desk up and lands inside it signed in, and then
   the owner works one day: counts the float in, opens the till, puts a
   customer on file, sells and buys dollars, is refused an unidentified
   customer over the line, counts the drawer and closes.

   THE ASSERTION THAT MATTERS is at the close: the ledger's drawer
   equals a tally kept here from the opening float and each movement,
   never read from the server, in every currency the drawer holds.

   Each step says what a person is doing, so a failure names the moment
   of the first day that broke.
   ============================================================ */
import { test, expect, hasLedger, signInAsOperator, rendered, codeFor, logSize } from "./fixtures";
import type { Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });
test.skip(!hasLedger, "needs SEAM_DATABASE_URL. The embedded database has no ledger");

const stamp = Date.now();
const SHOP = { name: `First Day FX ${String(stamp).slice(-5)}`, slug: `firstday${stamp}`.slice(0, 24) };
const APPLICANT = { name: "Tomas Okafor", email: `tomas-${stamp}@firstdayfx.example` };
const OWNER = { email: `owner-${stamp}@firstdayfx.example`, password: "a-strong-pass-2026" };
const OPENING_FLOAT = 10000;

let reference = "";
let tenantId = "";
/* The owner's own tally, on paper. */
const paper: Record<string, number> = {};
let customerId = "";

type Answer = { status: number; body: any };
const call = (page: Page, method: string, url: string, body?: unknown): Promise<Answer> =>
  page.evaluate(
    async ([m, u, b]) => {
      const r = await fetch(u as string, {
        method: m as string,
        headers: b === null ? {} : { "content-type": "application/json" },
        credentials: "same-origin",
        ...(b === null ? {} : { body: JSON.stringify(b) }),
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    },
    [method, url, body === undefined ? null : body] as const,
  );

/* The owner at their own desk. The first time, they sign in the way a
   new owner really does the morning after: password, then the code
   emailed to them. After that the same session is carried from step to
   step, because Playwright gives every test a clean browser and a real
   owner does not sign in again for every customer. */
let ownerCookies: Awaited<ReturnType<import("@playwright/test").BrowserContext["cookies"]>> = [];
async function ownerAtDesk(page: Page): Promise<void> {
  if (ownerCookies.length) {
    await page.context().addCookies(ownerCookies);
    await page.goto("/app");
  } else {
    await page.goto("/app");
    const before = logSize();
    const started = await call(page, "POST", "/api/auth/login/start", { staffId: OWNER.email, password: OWNER.password });
    expect(started.status, `the owner's password was refused: ${JSON.stringify(started.body)}`).toBe(200);
    if (started.body.needsCode) {
      const code = started.body.code ?? (await codeFor(OWNER.email, before));
      const verified = await call(page, "POST", "/api/auth/login/verify", { staffId: OWNER.email, code });
      expect(verified.status, `the emailed code was refused: ${JSON.stringify(verified.body)}`).toBe(200);
    }
    ownerCookies = await page.context().cookies();
  }
  const me = await call(page, "GET", "/api/auth/me");
  expect(me.body.user?.tenantId, "this is not the new shop's owner").toBe(tenantId);
}

test("a shop that does not exist yet applies on the public site", async ({ request }) => {
  const res = await request.post("/api/enquiries", {
    data: {
      kind: "early_access",
      email: APPLICANT.email,
      name: APPLICANT.name,
      details: { jurisdiction: "CA", workspace: `${SHOP.slug}.currencydeskos.com`, monthlyVolume: "$500K – $2M", phone: "+1 4165550199", bestTime: "Mornings" },
    },
  });
  expect(res.status()).toBe(201);
  reference = (await res.json()).reference;
  expect(reference).toMatch(/^CD-[2-9A-HJ-NP-Z]{6}$/);
});

test("the operator approves it", async ({ page }) => {
  await signInAsOperator(page);
  const list = await call(page, "GET", "/api/admin/enquiries");
  expect(list.status).toBe(200);
  const mine = (list.body.enquiries ?? list.body.items ?? []).find((e: { reference?: string }) => e.reference === reference);
  expect(mine, "the application is not in the operator's list").toBeTruthy();
  const moved = await call(page, "PATCH", `/api/admin/enquiries/${mine.id}`, { status: "invited" });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
  expect((await page.request.get(`/api/onboarding/${reference}/state`)).status()).toBe(200);
});

test("the owner sets the desk up and lands inside it, signed in", async ({ page }) => {
  await page.goto(`/onboarding/${reference}`);
  await rendered(page, /Let.s open your desk/i);
  const before = logSize();
  await page.request.put(`/api/onboarding/${reference}/state`, {
    data: { at: 3, data: { ownerEmail: OWNER.email, operatingName: SHOP.name, bizName: `${SHOP.name} Inc.`, plan: "full", city: "Toronto", currencies: ["USD", "EUR"] } },
  });
  expect((await page.request.post(`/api/onboarding/${reference}/verify/send`, { data: { data: {} } })).status()).toBe(200);
  const code = await codeFor(OWNER.email, before);
  expect((await page.request.post(`/api/onboarding/${reference}/verify/check`, { data: { code } })).status()).toBe(200);
  const launched = await page.request.post(`/api/onboarding/${reference}/launch`, { data: { data: { ownerPass: OWNER.password } } });
  expect(launched.status(), await launched.text()).toBe(201);
  const body = await launched.json();
  expect(body.signedIn).toBe(true);
  tenantId = body.tenantId;
  expect(tenantId).toMatch(/^tnt-/);
  expect(tenantId).not.toBe("tnt-yorkfx");

  await page.goto("/app");
  await rendered(page, /Where are you working|CHOOSE YOUR STATION|LEDGER/i);
  const shell = await page.locator("body").innerText();
  expect(shell).toContain(SHOP.name);
  expect(shell).not.toMatch(/York Foreign Exchange/i);
});

test("morning: the float is counted in and the till opens", async ({ page }) => {
  await ownerAtDesk(page);

  /* A new shop's drawer is empty until somebody counts money into it. */
  const empty = await call(page, "GET", "/api/ledger/till-balances");
  expect(empty.status, JSON.stringify(empty.body)).toBe(200);
  for (const amount of Object.values<string>(empty.body.balances ?? {})) expect(Number(amount)).toBe(0);

  const opened = await call(page, "POST", "/api/ledger/opening-balances", { balances: { CAD: OPENING_FLOAT.toFixed(2) } });
  expect(opened.status, `the float was refused: ${JSON.stringify(opened.body)}`).toBe(201);
  paper.CAD = OPENING_FLOAT;

  const session = await call(page, "POST", "/api/ledger/till-sessions/open", {});
  expect([201, 409], `the till would not open: ${JSON.stringify(session.body)}`).toContain(session.status);
  const now = await call(page, "GET", "/api/ledger/till-session");
  expect(now.body.session?.status).toBe("open");
  expect(Number((await call(page, "GET", "/api/ledger/till-balances")).body.balances.CAD)).toBeCloseTo(paper.CAD, 2);
});

test("a first customer is put on file, and dollars are bought in for the day", async ({ page }) => {
  await ownerAtDesk(page);
  const made = await call(page, "POST", "/api/ledger/customers", { externalRef: `first-${stamp}`, name: "Priya Raman", risk: "normal", idStatus: "verified" });
  expect(made.status, JSON.stringify(made.body)).toBe(201);
  customerId = made.body.customerId;

  const float = await call(page, "POST", "/api/ledger/till-movements", {
    idempotencyKey: `first-usd-${stamp}`, direction: "in", currency: "USD", amount: "3000.00",
    counterpartyType: "bank", counterpartyRef: "morning float", reason: "US dollars for the day",
  });
  expect(float.status, JSON.stringify(float.body)).toBe(201);
  paper.USD = 3000;
});

test("the counter trades: dollars are sold, then bought back", async ({ page }) => {
  await ownerAtDesk(page);

  /* A customer buys US dollars with Canadian cash. */
  const sell = await call(page, "POST", "/api/quotes", { customerId, from: "CAD", to: "USD", inputAmount: "1000.00", feeCad: "5.00", direction: "customer_buy_foreign" });
  expect(sell.status, `a new shop could not quote: ${JSON.stringify(sell.body)}`).toBe(201);
  const sold = await call(page, "POST", `/api/quotes/${sell.body.quoteId}/post`, { idempotencyKey: `first-sell-${stamp}`, purpose: "Personal travel", sourceOfFunds: "Employment income" });
  expect(sold.status, JSON.stringify(sold.body)).toBe(201);
  paper.CAD += 1000 + 5;
  paper.USD -= Number(sell.body.outputAmount);

  /* Another customer sells US dollars for Canadian cash. */
  const buy = await call(page, "POST", "/api/quotes", { customerId, from: "USD", to: "CAD", inputAmount: "400.00", feeCad: "0.00", direction: "customer_sell_foreign" });
  expect(buy.status, JSON.stringify(buy.body)).toBe(201);
  const bought = await call(page, "POST", `/api/quotes/${buy.body.quoteId}/post`, { idempotencyKey: `first-buy-${stamp}`, purpose: "Personal travel", sourceOfFunds: "Employment income" });
  expect(bought.status, JSON.stringify(bought.body)).toBe(201);
  paper.USD += 400;
  paper.CAD -= Number(buy.body.outputAmount);

  /* The margin is real: the shop sells dollars dearer than it buys them. */
  const soldAt = 1000 / Number(sell.body.outputAmount);
  const boughtAt = Number(buy.body.outputAmount) / 400;
  expect(soldAt).toBeGreaterThan(boughtAt);

  const held = (await call(page, "GET", "/api/ledger/till-balances")).body.balances;
  expect(Number(held.CAD)).toBeCloseTo(paper.CAD, 2);
  expect(Number(held.USD)).toBeCloseTo(paper.USD, 2);
});

test("an unidentified customer over the line is refused, and nothing moves", async ({ page }) => {
  await ownerAtDesk(page);
  const stranger = await call(page, "POST", "/api/ledger/customers", { externalRef: `stranger-${stamp}`, name: "Walk In", risk: "normal", idStatus: "missing" });
  expect(stranger.status).toBe(201);
  const quote = await call(page, "POST", "/api/quotes", { customerId: stranger.body.customerId, from: "CAD", to: "USD", inputAmount: "3500.00", feeCad: "0", direction: "customer_buy_foreign" });
  expect(quote.status, JSON.stringify(quote.body)).toBe(201);
  const refused = await call(page, "POST", `/api/quotes/${quote.body.quoteId}/post`, { idempotencyKey: `first-refused-${stamp}`, purpose: "Personal travel", sourceOfFunds: "Employment income" });
  expect(refused.status, `an unidentified customer was served over the line: ${JSON.stringify(refused.body)}`).toBe(422);
  expect(String(refused.body.code)).toContain("COMPLIANCE");

  const held = (await call(page, "GET", "/api/ledger/till-balances")).body.balances;
  expect(Number(held.CAD)).toBeCloseTo(paper.CAD, 2);
  expect(Number(held.USD)).toBeCloseTo(paper.USD, 2);
});

test("night: the drawer is counted, it agrees with the paper tally, and the day closes", async ({ page }) => {
  await ownerAtDesk(page);
  const heldResponse = (await call(page, "GET", "/api/ledger/till-balances")).body;
  const held: Record<string, string> = heldResponse.balances ?? {};

  /* The whole point. Every currency in the drawer, against the paper. */
  for (const [code, amount] of Object.entries(held)) {
    expect(Number(amount), `${code}: the ledger's drawer and the paper tally have parted company`).toBeCloseTo(paper[code] ?? 0, 2);
  }
  for (const code of Object.keys(paper)) expect(held[code], `${code} is on paper and not in the drawer`).toBeDefined();

  const session = (await call(page, "GET", "/api/ledger/till-session")).body.session;
  const counts: Record<string, string> = {};
  for (const [code, amount] of Object.entries(held)) counts[code] = String(amount);
  const closed = await call(page, "POST", `/api/ledger/till-sessions/${session.sessionId}/close`, {
    idempotencyKey: `first-close-${stamp}`, counts, balanceGeneration: heldResponse.balanceGeneration, note: "End of the first day",
  });
  expect(closed.status, `the day would not close: ${JSON.stringify(closed.body)}`).toBe(200);
  for (const code of Object.keys(counts)) {
    const line = closed.body.latestCounts?.[code];
    expect(line, `${code} was not counted at close`).toBeTruthy();
    expect(Number(line.variance), `${code} closed with a variance`).toBeCloseTo(0, 2);
  }
  expect((await call(page, "GET", "/api/ledger/till-session")).body.session?.status).toBe("closed");

  const summary = (await call(page, "GET", "/api/ledger/summary")).body;
  expect(summary.posted, "a day of trading posted nothing").toBe(2);
});

test("none of it touched the demo shop, and the owner can read their own day back", async ({ page }) => {
  await ownerAtDesk(page);
  const deals = (await call(page, "GET", "/api/ledger/transactions?limit=100")).body.transactions ?? [];
  expect(deals.length).toBe(2);
  const state = JSON.stringify((await call(page, "GET", "/api/tenant/state")).body.state ?? {});
  expect(state).not.toMatch(/York Foreign Exchange/i);
});
