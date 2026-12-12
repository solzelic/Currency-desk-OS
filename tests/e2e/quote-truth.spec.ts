import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test, expect, hasLedger, signInAtDesk, landOnDesktop } from "./fixtures";
import type { Page } from "@playwright/test";
const requireFromServer = createRequire(path.join(process.cwd(), "server", "package.json"));
const { Pool } = requireFromServer("pg") as { Pool: new (config: { connectionString: string }) => { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, string>[] }>; end: () => Promise<void> } };
test.skip(!hasLedger, "needs SEAM_DATABASE_URL");
const SHOTS = path.join("docs", "pr-shots", "quote-truth");
const WIDTHS = [360, 390, 430, 600, 1280] as const;
function sameMoney(left: string, right: string): boolean {
  const part = (value: string) => {
    const match = value.replace(/,/g, "").trim().match(/-?\d+(?:\.\d+)?/);
    if (!match) throw new Error(`not money: ${value}`);
    const [whole, frac = ""] = match[0].replace("-", "").split(".");
    return { neg: match[0].startsWith("-"), body: `${whole}${frac}`.replace(/^0+(?=\d)/, ""), scale: frac.length };
  };
  const a = part(left), b = part(right), scale = Math.max(a.scale, b.scale);
  const pad = (p: { body: string; scale: number }) => p.body + "0".repeat(scale - p.scale);
  return a.neg === b.neg && pad(a) === pad(b);
}
function expectSame(left: string, right: string, label: string) {
  expect(sameMoney(left, right), `${label}: ${left} vs ${right}`).toBe(true);
}
async function bookOf(openedBy: string): Promise<Record<string, string>> {
  const pool = new Pool({ connectionString: process.env.SEAM_DATABASE_URL! });
  try {
    const result = await pool.query(
      `SELECT b.currency, b.available_amount::text AS amount
         FROM ledger_till_balances b
         JOIN ledger_till_sessions s
           ON s.tenant_id=b.tenant_id AND s.legal_entity_id=b.legal_entity_id
          AND s.branch_id=b.branch_id AND s.workspace_id=b.workspace_id
          AND s.till_id=b.till_id
        WHERE s.status='open' AND s.opened_by=$1`,
      [openedBy],
    );
    const counts: Record<string, string> = {};
    for (const row of result.rows) counts[String(row.currency).trim()] = Number(row.amount).toFixed(2);
    return counts;
  } finally {
    await pool.end();
  }
}

async function takeTill(page: Page) {
  const state = await page.evaluate(async () => {
    const me = await fetch("/api/auth/me").then((r) => r.json());
    const id = String(me.user?.id ?? "");
    const session = await fetch("/api/ledger/till-session").then((r) => r.json());
    const book = await fetch("/api/ledger/till-balances").then((r) => r.json());
    const opener = String(session.session?.openedBy ?? "");
    const mine = session.session?.status === "open" && (opener === id || opener.endsWith(":" + id));
    return {
      mine,
      opener,
      status: String(session.session?.status ?? ""),
      withheld: !!book.amountsWithheld,
      balances: (book.balances ?? {}) as Record<string, string>,
    };
  });
  if (state.mine) return;
  if (state.status === "open") {
    const counts = state.withheld ? await bookOf(state.opener) : Object.fromEntries(
      Object.entries(state.balances).map(([currency, amount]) => [currency, Number(amount).toFixed(2)]),
    );
    const open = await page.evaluate(async (counts) => {
      const handed = await fetch("/api/ledger/till-sessions/handover", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ idempotencyKey: "qt-" + Date.now(), counts }),
      });
      return handed.ok ? "open" : await handed.text();
    }, counts);
    expect(open, "till open").toBe("open");
    return;
  }
  const open = await page.evaluate(async () => {
    let balances: Record<string, string> = (await fetch("/api/ledger/till-balances").then((r) => r.json())).balances ?? {};
    if (!Object.keys(balances).length) {
      const seeded = await fetch("/api/ledger/opening-balances", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ balances: { CAD: "20000.00", USD: "8000.00" } }),
      });
      if (!seeded.ok && seeded.status !== 409) return await seeded.text();
    }
    const res = await fetch("/api/ledger/till-sessions/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    return res.ok || res.status === 409 ? "open" : await res.text();
  });
  expect(open, "till open").toBe("open");
}
async function openExchange(page: Page) {
  const button = () => page.getByRole("button", { name: /^New transaction$/i }).first();
  await expect(button()).toBeVisible({ timeout: 30_000 });
  await takeTill(page);
  if (await page.locator(".cdos-tour-skip").isVisible().catch(() => false)) await page.locator(".cdos-tour-skip").click();
  const sessionOpen = await page.evaluate(async () => (await fetch("/api/ledger/till-session").then((r) => r.json())).session?.status === "open");
  /* The desk latches "day closed" from the session it saw at paint. Opening
     the till afterwards does not repaint that latch, so reload once. */
  if (!sessionOpen || !(await button().isEnabled())) {
    await page.reload();
    await landOnDesktop(page);
  }
  await expect(button()).toBeEnabled({ timeout: 30_000 });
  await button().click();
  await expect(page.locator(".cd-tx")).toBeVisible();
}
async function pickCurrency(page: Page, which: 0 | 1, code: string) {
  await page.locator(".cd-money button").nth(which).evaluate((el) => (el as HTMLElement).click());
  const option = page.locator("[style*='z-index: 99998'] button").filter({ hasText: new RegExp("^" + code) }).first();
  await option.evaluate((el) => (el as HTMLElement).click());
}
async function fillDeal(page: Page, amount: string, fee = "") {
  await page.locator(".cd-tx-customer input").fill("Quote Truth");
  const money = page.locator(".cd-money input").first();
  await money.fill(amount);
  await money.blur();
  if (fee) await page.locator(".cd-tx-fee").fill(fee);
  const purpose = page.locator(".cd-tx-purpose");
  if (await purpose.count()) {
    await purpose.fill("Personal travel");
    await page.locator(".cd-tx-source").fill("Employment income");
  }
}
async function showFrozenCard(page: Page) {
  const show = page.getByRole("button", { name: /Show customer the quote/i });
  await expect(show).toBeDisabled();
  await page.locator(".cd-tx-go").click();
  await expect(page.locator(".cd-tx-go")).toContainText(/Post frozen quote/, { timeout: 20_000 });
  await expect(show).toBeEnabled();
  await show.click();
  await expect(page.locator("[data-quote-face]")).toBeVisible();
}
async function postFrozen(page: Page) {
  await page.keyboard.press("Escape");
  const posted = page.waitForResponse((res) => res.url().includes("/post") && res.request().method() === "POST");
  await page.locator(".cd-tx-go").click();
  const res = await posted;
  expect(res.ok(), await res.text()).toBeTruthy();
  return res.json();
}
type Book = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, string>[] }> };
async function tillOut(pool: Book, transactionId: string, currency: string) {
  const till = await pool.query("SELECT amount::text AS amount FROM ledger_till_movements WHERE transaction_id = $1 AND direction = 'out' AND currency = $2", [transactionId, currency]);
  return till.rows[0].amount;
}
async function withBook(page: Page, user: string, run: (pool: Book) => Promise<void>) {
  test.setTimeout(120_000);
  const pool = new Pool({ connectionString: process.env.SEAM_DATABASE_URL! });
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await signInAtDesk(page, user);
    await run(pool);
  } finally { await pool.end(); }
}
async function topUp(page: Page, currency: string, amount: string, key: string) {
  await takeTill(page);
  const topped = await page.evaluate(async ({ currency, amount, key }) => {
    const res = await fetch("/api/ledger/till-movements", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idempotencyKey: key, direction: "in", currency, amount, counterpartyType: "bank", counterpartyRef: "quote-truth", reason: `${currency} for the quote truth deal` }),
    });
    return { status: res.status, body: await res.text() };
  }, { currency, amount, key });
  expect([201, 409], topped.body).toContain(topped.status);
  await page.evaluate((code) => {
    const ccy = (window as unknown as { CDOS: { CCY: string[] } }).CDOS.CCY;
    if (ccy.indexOf(code) < 0) ccy.push(code);
  }, currency);
}
test("CAD to USD: the card, the deal, and the till pay one amount", async ({ page }) => {
  await withBook(page, "a.singh", async (pool) => {
    await openExchange(page);
    await fillDeal(page, "1000");
    await expect(page.locator(".cd-tx-receive")).toHaveText("722.10", { timeout: 20_000 });
    await expect(page.locator(".cd-tx-rate-line .cd-tx-rate-shown")).toHaveText("1 CAD = 0.722104 USD");
    /* v2.8 over the desk: the till after this deal, from the ledger's
       own balances, plus what comes in and minus what goes out. */
    const till = page.locator("[data-v28-till]");
    expect(await page.locator('[data-deal-pop="open"]').count(), "the deal opens in the desk pop-up").toBe(1);
    await expect(till).toBeVisible();
    await expect(till.locator(".tr").filter({ hasText: "CAD" })).toContainText("+1,000.00");
    await expect(till.locator(".tr").filter({ hasText: "USD" })).toContainText("−722.10");
    const ratePaint = await page.locator(".cd-tx-rate-line .cd-tx-rate-shown").evaluate((el) => ({ size: getComputedStyle(el).fontSize, color: getComputedStyle(el).color }));
    expect(ratePaint).toEqual({ size: "14px", color: "rgb(17, 17, 17)" });
    await showFrozenCard(page);
    mkdirSync(SHOTS, { recursive: true });
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: width < 600 ? 780 : 900 });
      const face = page.locator("[data-quote-face]");
      await expect(face).toBeVisible();
      await page.screenshot({ path: path.join(SHOTS, `card-${width}.png`), fullPage: false });
      const box = await face.locator("[data-quote-rate]").boundingBox();
      const view = page.viewportSize();
      expect(box && view && box.x >= -1 && box.x + box.width <= view.width + 1, `rate fits ${width}`).toBeTruthy();
    }
    const card = (await page.locator("[data-quote-get]").innerText()).replace(/\s+/g, " ");
    const rate = (await page.locator("[data-quote-rate]").innerText()).replace(/\s+/g, " ");
    expect(card).toContain("722.10");
    expect(card).not.toContain("722.25");
    expect(rate).toContain("0.722104");
    expect(rate).not.toContain("0.722103704355");
    const body = await postFrozen(page);
    expectSame(body.outputAmount, "722.10", "posted");
    expect(String(body.rate)).toContain("0.722103704355");
    expectSame(await tillOut(pool, body.transactionId, "USD"), "722.10", "till");
    expectSame(card, "722.10", "card");
  });
});
test("USD to JPY pays whole yen on the card, the deal, and the till", async ({ page }) => {
  await withBook(page, "r.haddad", async (pool) => {
    await topUp(page, "JPY", "500000.00", "quote-truth-jpy-in");
    await openExchange(page);
    await pickCurrency(page, 0, "USD");
    await pickCurrency(page, 1, "JPY");
    await fillDeal(page, "100");
    await showFrozenCard(page);
    const card = (await page.locator("[data-quote-get]").innerText()).replace(/\s+/g, " ");
    expect(card).toMatch(/[\d,]+ JPY/);
    expect(card).not.toMatch(/\.\d/);
    const body = await postFrozen(page);
    expect(String(body.outputAmount)).not.toMatch(/\.\d*[1-9]/);
    expectSame(card, String(body.outputAmount), "jpy card");
    expectSame(String(body.outputAmount), await tillOut(pool, body.transactionId, "JPY"), "jpy till");
  });
});
test("a pay-in with a fee pays the quoted amount, and the fee is its own till movement", async ({ page }) => {
  await withBook(page, "a.singh", async (pool) => {
    await openExchange(page);
    await page.locator(".cd-tx-swap").click();
    await fillDeal(page, "100", "5.00");
    await showFrozenCard(page);
    const card = (await page.locator("[data-quote-get]").innerText()).replace(/\s+/g, " ");
    expect(card).toContain("CAD");
    const body = await postFrozen(page);
    expectSame(card, String(body.outputAmount), "fee card");
    const moves = await pool.query("SELECT direction, currency, amount::text AS amount FROM ledger_till_movements WHERE transaction_id = $1", [body.transactionId]);
    const out = moves.rows.find((row) => row.direction === "out" && row.currency === "CAD");
    const fee = moves.rows.find((row) => row.direction === "in" && row.currency === "CAD" && sameMoney(row.amount, "5.00"));
    expect(out, JSON.stringify(moves.rows)).toBeTruthy();
    expect(fee, JSON.stringify(moves.rows)).toBeTruthy();
    expectSame(String(body.outputAmount), out!.amount, "fee till");
    expectSame(String(body.feeCad), "5.00", "fee");
  });
});
test("Post stays disabled until the preview arrives", async ({ page }) => {
  test.setTimeout(90_000);
  let release = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/quotes/preview", async (route) => { await gate; await route.continue(); });
  await page.setViewportSize({ width: 390, height: 780 });
  await signInAtDesk(page, "a.singh");
  await openExchange(page);
  await fillDeal(page, "1000");
  const post = page.locator(".cd-tx-go");
  await expect(post).toBeDisabled();
  await expect(page.locator(".cd-tx-receive")).not.toHaveText(/\d/);
  await expect(page.locator(".cd-tx-rate-line .cd-tx-rate-shown")).not.toHaveText(/\d/);
  /* While the server prices it, the board field is empty and says so,
     not "Rate unavailable". */
  await expect(page.locator(".cd-tx-rate")).toHaveValue("");
  await expect(page.locator(".cd-tx-rate")).toHaveAttribute("placeholder", "Pricing\u2026");
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "loading-390.png") });
  const topAt = () => post.evaluate((el) => el.getBoundingClientRect().top);
  const top390 = await topAt();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(post).toBeDisabled();
  await expect(page.locator(".cd-tx-receive")).not.toHaveText(/\d/);
  await page.screenshot({ path: path.join(SHOTS, "loading-1280.png") });
  const top1280 = await topAt();
  release();
  await expect(page.locator(".cd-tx-receive")).toHaveText("722.10", { timeout: 20_000 });
  await expect(post).toBeEnabled();
  expect(Math.abs((await topAt()) - top1280)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(SHOTS, "head-1280.png") });
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(page.locator(".cd-tx-receive")).toHaveText("722.10");
  expect(Math.abs((await topAt()) - top390)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: path.join(SHOTS, "head-390.png") });
});
test("a stale board says why and stops showing Pending (#810)", async ({ page }) => {
  test.setTimeout(90_000);
  await page.route("**/api/quotes/preview", (route) => route.fulfill({
    status: 422,
    contentType: "application/json",
    body: JSON.stringify({ code: "RATE_PUBLICATION_STALE", message: "Rate publication is stale." }),
  }));
  await page.setViewportSize({ width: 1280, height: 900 });
  await signInAtDesk(page, "a.singh");
  await openExchange(page);
  await fillDeal(page, "1000");
  const refused = page.getByTestId("deal-rate-refused");
  await expect(refused).toBeVisible({ timeout: 20_000 });
  await expect(refused).toContainText("too old to price a deal");
  await expect(page.locator(".cd-tx-receive")).not.toHaveText("Pending");
  await expect(page.locator(".cd-tx-go")).toBeDisabled();
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, "stale-board-1280.png") });
});
test("a held text rate is the rate that posts", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  await page.evaluate(() => {
    localStorage.setItem("cdos_tg_requests_v2", JSON.stringify([{ ref: "TQ-2741", phone: "4165550142", name: "Held Rate", ccy: "USD", amount: 700, total: 1000, rate: 0.7, status: "held", kind: "quote", holdUntil: Date.now() + 3600000 }]));
  });
  await openExchange(page);
  await page.getByRole("button", { name: /Text quote/i }).click();
  await page.locator("input[placeholder='TQ-1044']").fill("TQ-2741");
  await page.getByRole("button", { name: /Fill it in/i }).click();
  await expect(page.locator(".cd-tx-rate")).toHaveValue("0.7");
  await expect(page.locator(".cd-tx-receive")).not.toHaveText(/722/);
  await page.locator(".cd-tx-purpose").fill("Personal travel");
  await page.locator(".cd-tx-source").fill("Employment income");
  await page.locator(".cd-tx-go").click();
  await expect(page.locator(".cd-tx-receive")).toHaveText("700.00", { timeout: 20_000 });
  const posted = page.waitForResponse((res) => res.url().includes("/post") && res.request().method() === "POST");
  await page.locator(".cd-tx-go").click();
  const res = await posted;
  expect(res.ok(), await res.text()).toBeTruthy();
  const body = await res.json();
  expect(String(body.outputAmount)).toBe("700.00");
  expect(String(body.rate)).toContain("0.7");
  expect(String(body.rate)).not.toContain("0.722103704355");
  await signInAtDesk(page, "a.singh");
  await takeTill(page);
});

/* New deal from the tools bar opens the same form as a pop-up over the
   desk, and a started deal that is left goes on hold. The form is the
   same component and posts through the same calls, so the same deal must
   land on the same amount; and holding it must post nothing. */
test("a deal from the pop-up over the desk, put on hold and picked up, posts the quoted amount once", async ({ page }) => {
  await withBook(page, "a.singh", async (pool) => {
    await openExchange(page);
    await page.locator(".cd-tx-cancel").click();
    await expect(page.locator(".cd-tx")).toHaveCount(0);
    const count = async () => Number((await pool.query("SELECT count(*)::text AS n FROM ledger_transactions")).rows[0].n);
    const before = await count();

    const tools = page.locator("[data-desk-tools]");
    if ((await tools.getAttribute("data-desk-tools")) === "folded") await tools.getByRole("button", { name: "Open the tools bar" }).click();
    await tools.getByRole("button", { name: "New deal", exact: true }).click();
    const pop = page.locator('[data-deal-pop="open"]');
    await expect(pop).toBeVisible();
    await fillDeal(page, "1000");
    await expect(page.locator(".cd-tx-receive")).toHaveText("722.10", { timeout: 20_000 });

    /* Leave it. It goes on hold and the book does not change. */
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
    await expect(page.locator(".cd-tx")).toHaveCount(0);
    expect(await count()).toBe(before);

    if ((await tools.getAttribute("data-desk-tools")) === "folded") await tools.getByRole("button", { name: "Open the tools bar" }).click();
    await tools.getByRole("button", { name: "1 deal on hold" }).click();
    await page.locator("[data-held-list]").getByRole("button", { name: "Pick up" }).click();
    await expect(pop).toBeVisible();
    await expect(page.locator(".cd-tx-receive")).toHaveText("722.10", { timeout: 20_000 });

    await page.locator(".cd-tx-go").click();
    await expect(page.locator(".cd-tx-go")).toContainText(/Post frozen quote/, { timeout: 20_000 });
    const posted = page.waitForResponse((res) => res.url().includes("/post") && res.request().method() === "POST");
    await page.locator(".cd-tx-go").click();
    const res = await posted;
    expect(res.ok(), await res.text()).toBeTruthy();
    const body = await res.json();
    expectSame(body.outputAmount, "722.10", "posted");
    expectSame(await tillOut(pool, body.transactionId, "USD"), "722.10", "till");
    expect(await count()).toBe(before + 1);
    /* The pop-up is gone, nothing is left on hold, and the Ledger shows the deal. */
    await expect(page.locator("[data-deal-pop]")).toHaveCount(0);
    await expect(page.locator("#desktop .win.show.active .win-title")).toContainText(/ledger/i);
  });
});
