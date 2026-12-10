import { test, expect, hasLedger, signInAtDesk, landOnDesktop } from "./fixtures";

/* The rate badge beside the ticker is the control. Built to the tenant bar
   in the design file: it says how rates update and what the ticker
   shows, and a click opens the rates menu. Only what the desk can do
   today is offered: a manager or the owner may hold rates at the last
   pull; the ticker shows the spot rate. */

test("the badge opens the rates menu, a manager holds rates from it, and the badge says so", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const badge = page.locator("[data-rate-badge]");
  const setLock = (locked: boolean) =>
    page.evaluate((v) => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: v }) }).then((r) => r.status), locked);
  try {
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute("aria-label", /update hourly, showing the spot rate/);
    await expect(badge.locator(".tk-word.a")).toHaveText("HOURLY");
    await badge.click();
    const menu = page.locator("[data-rate-menu]");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("group", { name: "The ticker shows" }).getByRole("button", { name: "Spot", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(menu.getByRole("menuitemradio", { name: /^Hourly, from the Rate Board/ })).toHaveAttribute("aria-checked", "true");
    const locked = page.waitForResponse((res) => res.url().includes("/api/rates/lock") && res.request().method() === "PUT");
    await menu.getByRole("menuitemradio", { name: /^Hold at the last pull/ }).click();
    expect((await locked).ok()).toBeTruthy();
    await expect(badge.locator(".tk-word.a")).toHaveText("LOCKED");
    await expect(badge).toHaveAttribute("aria-label", /held at the last pull/);
    await expect(menu.getByRole("menuitemradio", { name: /^Hold at the last pull/ })).toHaveAttribute("aria-checked", "true");
    /* And back, from the same menu. */
    await menu.getByRole("menuitemradio", { name: /^Hourly, from the Rate Board/ }).click();
    await expect(badge.locator(".tk-word.a")).toHaveText("HOURLY");
    /* Margins are one click away. */
    await menu.getByRole("menuitem", { name: /^Open Pricing & Rates/ }).click();
    await expect(menu).toHaveCount(0);
    await expect(page.locator(".win.show.active .win-title")).toContainText(/pricing|rate/i);
  } finally {
    await setLock(false);
  }
});

test("a teller sees how rates update and cannot change it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  await page.locator("[data-rate-badge]").click();
  const menu = page.locator("[data-rate-menu]");
  await expect(menu).toBeVisible();
  await expect(menu.getByRole("menuitemradio", { name: /^Hold at the last pull/ })).toBeDisabled();
  await expect(menu.getByText("Only the owner and managers can hold rates.", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("Lock for a busy hour locks with an end time the badge menu shows, and Hourly ends it early", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const badge = page.locator("[data-rate-badge]");
  const menu = page.locator("[data-rate-menu]");
  try {
    await badge.click();
    const sent = page.waitForRequest((req) => req.url().includes("/api/rates/lock") && req.method() === "PUT");
    await menu.getByRole("menuitemradio", { name: /^Lock for a busy hour/ }).click();
    expect(JSON.parse((await sent).postData() || "{}")).toEqual({ locked: true, minutes: 60 });
    await expect(badge.locator(".tk-word.a")).toHaveText("LOCKED");
    await expect(menu.getByRole("menuitemradio", { name: /^Lock for a busy hour/ })).toHaveAttribute("aria-checked", "true");
    await expect(menu.getByRole("menuitemradio", { name: /^Lock for a busy hour/ })).toContainText(/until \d/);
    const server = await page.evaluate(() => fetch("/api/rates").then((r) => r.json()));
    expect(server.locked.until - Date.now()).toBeGreaterThan(55 * 60000);
    await menu.getByRole("menuitemradio", { name: /^Hourly, from the Rate Board/ }).click();
    await expect(badge.locator(".tk-word.a")).toHaveText("HOURLY");
  } finally {
    await page.evaluate(() => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: false }) }));
  }
});

test("the ticker can show the published sell or buy rate, kept for the person, and spot is always there", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const badge = page.locator("[data-rate-badge]");
  const menu = page.locator("[data-rate-menu]");
  await badge.click();
  const sell = menu.getByRole("group", { name: "The ticker shows" }).getByRole("button", { name: "We sell", exact: true });
  /* Sell and buy need a published board in the shop's own currency. */
  if (await sell.isDisabled()) {
    await expect(menu.getByText(/Sell and buy show once a board is published/)).toBeVisible();
    return;
  }
  const spotPrice = await page.locator(".mb-ticker .tk-price").first().innerText();
  try {
    await sell.click();
    await expect(badge.locator(".tk-word.b")).toHaveText("WE SELL");
    await expect(badge).toHaveAttribute("aria-label", /showing our sell rate/);
    await expect.poll(() => page.locator(".mb-ticker .tk-price").first().innerText()).not.toBe(spotPrice);
    await page.reload();
    await landOnDesktop(page);
    await expect(badge.locator(".tk-word.b")).toHaveText("WE SELL");
  } finally {
    await badge.click();
    await menu.getByRole("group", { name: "The ticker shows" }).getByRole("button", { name: "Spot", exact: true }).click();
  }
});

test("the rates menu says where the rates come from and when they were last pulled", async ({ page }) => {
  test.skip(!hasLedger, "the market feed is read from the real database");
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const feed = await page.evaluate(() => fetch("/api/rates/market").then((r) => r.json()));
  await page.locator("[data-rate-badge]").click();
  const line = page.locator("[data-rate-feed]");
  if (!feed.fetchedAt) { await expect(line).toHaveCount(0); return; }
  await expect(line).toContainText(/last pull \d/);
});
