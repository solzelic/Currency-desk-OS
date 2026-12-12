import { test, expect, hasLedger, signInAtDesk, landOnDesktop, dropHeldDeals } from "./fixtures";
import type { Page } from "@playwright/test";

/* New deal is a pop-up over the desk, and a deal that is left goes on
   hold. Built to the tools bar in the design file. The form is the coded
   New transaction; these tests are about the desk around it: where it
   opens, what leaving it does, and that a held deal comes back as it
   was. Posting from the pop-up is held to the ledger in
   quote-truth.spec.ts, which has a real book. */

/* With a real book the day is closed until a till is opened, and New
   deal then leads to the Cash Drawer. quote-truth.spec.ts opens a till
   and walks this same pop-up through hold, pick up and post there. The
   three tests about the desk around the form run on the embedded desk;
   the first test here runs on both. */
const NEEDS_OPEN_DAY = "the desk around the form runs on the embedded desk; the ledger run is in quote-truth.spec.ts";

test.afterEach(async ({ page }) => { await dropHeldDeals(page); });

async function toolsBar(page: Page) {
  const tools = page.locator("[data-desk-tools]");
  if ((await tools.getAttribute("data-desk-tools")) === "folded") await tools.getByRole("button", { name: "Open the tools bar" }).click();
  return page.locator('[data-desk-tools="open"]');
}

async function clearTheDesk(page: Page): Promise<void> {
  const skip = page.locator(".cdos-tour-skip");
  if (await skip.isVisible({ timeout: 2_000 }).catch(() => false)) await skip.click();
  for (let i = 0; i < 12; i++) {
    const close = page.locator("#desktop .win.show .win-close").first();
    if (!(await close.isVisible().catch(() => false))) break;
    await close.click();
    await page.waitForTimeout(250);
  }
  await expect(page.locator("#desktop .win.show")).toHaveCount(0);
}

test("New deal never opens the Ledger window: it is the pop-up, or the Cash Drawer when the day is closed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await clearTheDesk(page);
  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  const drawer = page.locator("#desktop .win.show.active .win-title", { hasText: /Cash drawer/i });
  await expect(pop.or(drawer).first()).toBeVisible();
  /* Either way the Ledger was not opened to get there. */
  await expect(page.locator("#desktop .win.show .win-title", { hasText: /^\s*Ledger\s*$/i })).toHaveCount(0);
  if (await pop.isVisible()) {
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
  }
});

test("New deal opens over the desk with no window behind it, the top bar stays live, and an empty deal just closes", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await clearTheDesk(page);
  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  await expect(pop).toBeVisible();
  /* The pop-up did not need the Ledger: the desk under it is still Home. */
  await expect(page.locator("#desktop .win.show")).toHaveCount(0);
  /* The desk dims below the top bar, and the tools bar steps aside. */
  const box = (await pop.boundingBox())!;
  const bar = (await page.locator("#menubar").boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
  await expect(page.locator("[data-desk-tools]")).toBeHidden();
  /* The top bar still works with the pop-up open. */
  await page.getByRole("button", { name: "Notifications" }).click();
  await expect(page.locator("[data-today-tray]")).toBeVisible();
  /* ...and its menu opens over the pop-up, not behind it. */
  const trayOnTop = await page.locator("[data-today-tray]").evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(40, r.height / 2));
    return !!(hit && el.contains(hit));
  });
  expect(trayOnTop).toBe(true);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-today-tray]")).toHaveCount(0);

  /* Nothing was started, so leaving closes it and nothing is on hold. */
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-deal-pop]")).toHaveCount(0);
  await expect(page.locator("[data-desk-tools]")).toBeVisible();
  await expect((await toolsBar(page)).getByRole("button", { name: /on hold$/ })).toHaveCount(0);
});

test("leaving a started deal puts it on hold, and Pick up brings it back as it was", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  await expect(pop).toBeVisible();
  await pop.locator(".cd-tx-customer input").fill("R. Mensah");
  const money = pop.locator(".cd-money input").first();
  await money.fill("2740");
  await money.blur();

  /* A click outside the form leaves it. The deal is not lost. */
  await pop.click({ position: { x: 6, y: 6 } });
  await expect(pop).toHaveCount(0);
  /* On hold, the form draws nothing: there is no second form on the page. */
  await expect(page.locator(".cd-tx")).toHaveCount(0);
  const tools = await toolsBar(page);
  const held = tools.getByRole("button", { name: "1 deal on hold" });
  await expect(held).toBeVisible();
  await held.click();
  const list = page.locator("[data-held-list]");
  await expect(list.locator("[data-held-row]")).toHaveCount(1);
  await expect(list).toContainText("R. Mensah");
  await expect(list).toContainText("CAD 2,740 for USD");

  /* A second deal can be started while the first waits. */
  await page.keyboard.press("Escape");
  await tools.getByRole("button", { name: "New deal", exact: true }).click();
  await expect(pop).toBeVisible();
  await expect(pop.locator(".cd-tx-customer input")).toHaveValue("");
  await pop.locator(".cd-tx-cancel").click();
  await expect(pop).toHaveCount(0);

  await (await toolsBar(page)).getByRole("button", { name: "1 deal on hold" }).click();
  await list.getByRole("button", { name: "Pick up" }).click();
  await expect(pop).toBeVisible();
  await expect(pop.locator(".cd-tx-customer input")).toHaveValue("R. Mensah");
  await expect(pop.locator(".cd-money input").first()).toHaveValue(/2,?740/);
  await expect(page.locator("[data-desk-tools]")).toBeHidden();

  /* Cancel in the form drops the deal for good. */
  await pop.locator(".cd-tx-cancel").click();
  await expect(page.locator("[data-deal-pop]")).toHaveCount(0);
  await expect((await toolsBar(page)).getByRole("button", { name: /on hold$/ })).toHaveCount(0);
});

test("the folded bar counts held deals, a held deal can be dropped, and a sign-out keeps the rest", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  for (const who of ["A. Boateng", "L. Wei"]) {
    await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
    const pop = page.locator('[data-deal-pop="open"]');
    await pop.locator(".cd-tx-customer input").fill(who);
    await page.keyboard.press("Escape");
    await expect(pop).toHaveCount(0);
  }
  const tools = await toolsBar(page);
  await expect(tools.getByRole("button", { name: "2 deals on hold" })).toBeVisible();
  await tools.getByRole("button", { name: "Fold the tools bar" }).click();
  await expect(page.locator("[data-held-count]")).toHaveText("2");

  await (await toolsBar(page)).getByRole("button", { name: "2 deals on hold" }).click();
  await page.getByRole("button", { name: "Drop the deal for A. Boateng" }).click();
  await expect(page.locator("[data-held-row]")).toHaveCount(1);
  await page.keyboard.press("Escape");

  /* The server keeps the hold, so signing out does not ask and does not
     drop it: the same person finds it on the next sign-in. */
  await expect.poll(() => page.evaluate(() => fetch("/api/held-deals").then((r) => r.json()).then((d) => d.deals.length))).toBe(1);
  await page.locator(".mb-op-power").click();
  await page.locator(".mb-menu").getByText("Sign out", { exact: true }).click();
  await expect(page.locator("[data-held-ask]")).toHaveCount(0);
  await expect.poll(async () => (await page.request.get("/api/auth/me")).status()).toBe(401);
  await signInAtDesk(page, "j.masri");
  await expect((await toolsBar(page)).getByRole("button", { name: "1 deal on hold" })).toBeVisible();
  await (await toolsBar(page)).getByRole("button", { name: "1 deal on hold" }).click();
  await expect(page.locator("[data-held-list]")).toContainText("L. Wei");
});

test("a deal going on hold flies to the tools bar, and the copy is gone afterwards", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await page.evaluate(() => {
    (window as any).__flies = 0;
    new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => { if ((n as HTMLElement).classList?.contains("cd-fly")) (window as any).__flies += 1; }))).observe(document.body, { childList: true });
  });
  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  await pop.locator(".cd-tx-customer input").fill("R. Mensah");
  await page.keyboard.press("Escape");
  await expect.poll(() => page.evaluate(() => (window as any).__flies)).toBe(1);
  await expect(page.locator(".cd-fly")).toHaveCount(0, { timeout: 3_000 });
});

test("a held deal is kept by the server: after a reload it is still on hold, and Pick up brings back what it was", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await dropHeldDeals(page);
  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  await pop.locator(".cd-tx-customer input").fill("L. Wei");
  const money = pop.locator(".cd-money input").first();
  await money.fill("1500");
  await money.blur();
  const saved = page.waitForResponse((res) => res.url().endsWith("/api/held-deals") && res.request().method() === "POST");
  await page.keyboard.press("Escape");
  expect((await saved).status()).toBe(201);

  await page.reload();
  await landOnDesktop(page);
  const tools = await toolsBar(page);
  await tools.getByRole("button", { name: "1 deal on hold" }).click();
  const list = page.locator("[data-held-list]");
  await expect(list).toContainText("L. Wei");
  await expect(list).toContainText("1,500");
  await expect(list).toContainText(/kept for a day/i);
  const ended = page.waitForRequest((req) => req.url().includes("/api/held-deals/") && req.method() === "DELETE");
  await list.getByRole("button", { name: "Pick up" }).click();
  expect(JSON.parse((await ended).postData() || "{}")).toEqual({ reason: "picked_up" });
  await expect(pop).toBeVisible();
  await expect(pop.locator(".cd-tx-customer input")).toHaveValue("L. Wei");
  await expect(pop.locator(".cd-money input").first()).toHaveValue(/1,?500/);
  const left = await page.evaluate(() => fetch("/api/held-deals").then((r) => r.json()));
  expect(left.deals).toEqual([]);
  await pop.locator(".cd-tx-cancel").click();
});

test("the owner sets how long a held deal is kept, in Settings, Deals", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await page.locator(".mb-op-power").click();
  await page.locator(".mb-menu").getByText("Settings", { exact: true }).click();
  await page.getByRole("button", { name: "Deals", exact: true }).click();
  const panel = page.locator("[data-deals-settings]");
  await expect(panel).toBeVisible();
  const keep = panel.locator("[data-deals-keep]");
  try {
    const put = page.waitForResponse((res) => res.url().includes("/api/held-deals/settings"));
    await keep.selectOption("4320");
    expect((await put).ok()).toBeTruthy();
    await expect(panel.getByText("Saved.", { exact: true })).toBeVisible();
    expect((await page.evaluate(() => fetch("/api/held-deals").then((r) => r.json()))).keepMinutes).toBe(4320);
    await expect(panel.getByText(/minutes · Rate board/)).toBeVisible();
  } finally {
    await page.evaluate(() => fetch("/api/held-deals/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ keepMinutes: 1440 }) }));
  }
});

test("Hold in the pop-up, or the H key outside a field, puts the deal on hold; typing an H in a field does not", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const tools = await toolsBar(page);
  await tools.getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  const hold = pop.locator("[data-deal-hold]");
  await expect(hold).toBeDisabled();
  const who = pop.locator(".cd-tx-customer input");
  await who.fill("");
  await who.pressSequentially("Hana H");
  await expect(pop).toBeVisible();
  await expect(who).toHaveValue("Hana H");
  await expect(hold).toBeEnabled();
  await hold.click();
  await expect(pop).toHaveCount(0);
  await expect((await toolsBar(page)).getByRole("button", { name: "1 deal on hold" })).toBeVisible();

  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  await pop.locator(".cd-tx-customer input").fill("K. Osei");
  await pop.locator(".cd-tx-customer input").blur();
  await page.locator(".cd-tx-head").click({ position: { x: 4, y: 4 } });
  await page.keyboard.press("h");
  await expect(pop).toHaveCount(0);
  await expect((await toolsBar(page)).getByRole("button", { name: "2 deals on hold" })).toBeVisible();
});

test("over the desk the form is v2.8: the kind is one chip (T), the dot flips the deal (F), what the amount needs, and the strip", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1440, height: 860 });
  await signInAtDesk(page, "j.masri");
  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  await expect(pop.locator(".cd-v28-title")).toHaveText("New transaction");
  await expect(pop.locator(".cd-tx-types-bar")).toHaveCount(0);
  const kind = pop.locator("[data-v28-kind]");
  await expect(kind).toContainText("Exchange");
  await expect(pop.locator("[data-v28-strip]")).toContainText("Draft");
  await expect(pop.locator("[data-v28-needs]")).toBeVisible();
  await expect(pop.locator("[data-v28-needs]")).toHaveAttribute("data-stage", "under");
  await expect(pop.locator("[data-v28-record]")).toContainText("Not chosen yet");
  await expect(pop.locator("[data-v28-record]")).toContainText("None due");
  await expect(pop.getByText("Before you pay out", { exact: true })).toBeVisible();

  /* F flips the deal when no field has the cursor. */
  const give = pop.locator(".cd-v28-gg .gg-side").first().locator(".cd-v28-ccy");
  const get = pop.locator(".cd-v28-gg .gg-side.right .cd-v28-ccy");
  const [g0, r0] = [(await give.textContent())!.trim(), (await get.textContent())!.trim()];
  await pop.locator(".cd-v28-title").click();
  await page.keyboard.press("f");
  await expect(give).toHaveText(r0);
  await expect(get).toHaveText(g0);
  await pop.locator(".cd-tx-swap").click();
  await expect(give).toHaveText(g0);

  /* T opens the kinds; picking one changes the form. */
  await page.keyboard.press("t");
  const kinds = pop.locator("[data-v28-kinds]");
  await expect(kinds).toBeVisible();
  await expect(kinds.getByRole("menuitem")).toHaveCount(6);
  await kinds.getByRole("menuitem", { name: /Money order/ }).click();
  await expect(kinds).toHaveCount(0);
  await expect(kind).toContainText("Money order");
  await expect(pop.locator("[data-v28-exchange]")).toHaveCount(0);
  await kind.click();
  await kinds.getByRole("menuitem", { name: /Exchange/ }).click();
  await expect(pop.locator("[data-v28-exchange]")).toBeVisible();

  /* Typing an F or a T in a field is typing. */
  const who = pop.locator(".cd-tx-customer input");
  await who.fill("");
  await who.pressSequentially("Taft");
  await expect(who).toHaveValue("Taft");
  await expect(kinds).toHaveCount(0);
  await expect(give).toHaveText(g0);
  await pop.locator(".cd-tx-x").click();
});

test("over the desk the amount takes commas as it is typed, keeps the plain figure, and stops at nine digits", async ({ page }) => {
  test.skip(hasLedger, NEEDS_OPEN_DAY);
  await page.setViewportSize({ width: 1440, height: 860 });
  await signInAtDesk(page, "j.masri");
  await (await toolsBar(page)).getByRole("button", { name: "New deal", exact: true }).click();
  const pop = page.locator('[data-deal-pop="open"]');
  const amt = pop.locator(".cd-money input").first();
  await amt.pressSequentially("1234567");
  await expect(amt).toHaveValue("1,234,567");
  await amt.pressSequentially(".5");
  await expect(amt).toHaveValue("1,234,567.5");
  await amt.fill("");
  await amt.pressSequentially("1234567890");
  await expect(amt).toHaveValue("123,456,789");
  await amt.fill("");
  await amt.pressSequentially("12x3");
  await expect(amt).toHaveValue("123");
  await pop.locator(".cd-tx-x").click();
});
