import { test, expect, signInAtDesk, landOnDesktop } from "./fixtures";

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
    await expect(menu.getByText("Spot rate", { exact: true })).toBeVisible();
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
