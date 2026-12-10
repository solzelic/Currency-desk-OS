/* The second bar of the desk: the shop's logo slot is as big as the
   CurrencyDesk mark, the place is said quietly and the till in bold. */
import { test, expect, signInAtDesk } from "./fixtures";

test("the logo slot is as tall as the CurrencyDesk mark and holds no placeholder words", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const slot = await page.locator("#tenantbar .tenant-logo").boundingBox();
  const mark = await page.locator("#menubar .mb-brand svg").first().boundingBox();
  expect(slot).not.toBeNull();
  expect(mark).not.toBeNull();
  expect(slot!.height).toBeGreaterThanOrEqual(mark!.height);
  expect(slot!.height).toBeGreaterThanOrEqual(40);
  expect(slot!.width).toBeLessThanOrEqual(48);
  await expect(page.getByText("Your logo", { exact: true })).toHaveCount(0);
  /* The business is named once across the top bars. */
  const name = (await page.locator("#tenantbar .tenant-name").innerText()).trim();
  const top = await page.locator("#menubar, #tenantbar").allInnerTexts();
  expect(top.join(" ").split(name).length - 1).toBe(1);
});

test("the till is the bold part of the station line", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const place = page.locator("#tenantbar [data-station-place]");
  const till = page.locator("#tenantbar [data-station-till]");
  await expect(place).toBeVisible();
  await expect(till).toBeVisible();
  const weight = (el: Element) => Number(getComputedStyle(el).fontWeight);
  expect(await till.evaluate(weight)).toBeGreaterThanOrEqual(700);
  expect(await place.evaluate(weight)).toBeLessThan(600);
});

test("the till drop-down lists the tills, then Hand over and Open a till; a cashier has no drop-down", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await page.locator("#tenantbar").getByTitle("Switch till at this location").click();
  const actions = page.locator("[data-till-actions]");
  await expect(actions).toBeVisible();
  await expect(actions.locator("[data-till-handover]")).toContainText(/Hand .+ over/);
  await expect(page.getByText(/To change store, sign out/)).toBeVisible();

  /* Hand over asks for your own PIN first, as the power menu's does. */
  await actions.locator("[data-till-handover]").click();
  await expect(page.locator('[data-pin-pad="open"]')).toBeVisible();
  await expect(page.locator('[data-pin-pad="open"]')).toContainText("Confirm it’s you");
  await page.locator('[data-pin-pad="open"]').getByRole("button", { name: "Cancel" }).click();

  await page.locator("#tenantbar").getByTitle("Switch till at this location").click();
  await page.locator("[data-till-open]").click();
  await expect(page.locator("#desktop .win.show.active .win-bar")).toContainText(/Cash drawer/i);
});

test("a cashier sees their till with no drop-down", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  await expect(page.locator("#tenantbar").getByTitle("Your assigned till — ask a manager to move you")).toBeVisible();
  await expect(page.locator("[data-till-actions]")).toHaveCount(0);
});

test("Add someone to today opens Employees for the owner; a cashier does not have it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await page.locator(".mb-acct:visible").first().click();
  await page.locator("[data-who-add]").first().click();
  await expect(page.locator("#desktop .win.show.active .win-bar")).toContainText(/Settings/i);
  await expect(page.getByRole("button", { name: /Add employee/ })).toBeVisible();
});

test("a cashier's who menu has no Add someone", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  await page.locator(".mb-acct:visible").first().click();
  await expect(page.locator(".acct-menu").first()).toBeVisible();
  await expect(page.locator("[data-who-add]")).toHaveCount(0);
});

test("the owner's shop name opens Locations: a pin and a row per branch, here in green, and going elsewhere asks before signing out", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await page.locator("#tenantbar .tenant-name").click();
  const pop = page.locator("[data-locations]");
  await expect(pop).toBeVisible();
  const pins = pop.locator("[data-loc-pin]");
  const rows = pop.locator("[data-loc-row]");
  expect(await pins.count()).toBeGreaterThanOrEqual(1);
  expect(await rows.count()).toBe(await pins.count());
  await expect(pop.locator(".loc-pin.here")).toHaveCount(1);
  await expect(pop.locator(".loc-row.on small")).toHaveText("here");
  await expect(pop.getByText("Not to scale")).toBeVisible();
  const box = (await pop.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(801);

  /* Here: the tills at this branch. */
  await pop.locator(".loc-row.on").click();
  await expect(pop).toHaveCount(0);
  await expect(page.locator("[data-till-list]")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.mouse.click(640, 500);

  const others = await rows.count();
  if (others > 1) {
    await page.locator("#tenantbar .tenant-logo").click();
    await pop.locator(".loc-row:not(.on)").first().click();
    const ask = page.locator('[data-change-location="ask"]');
    await expect(ask).toBeVisible();
    await expect(ask).toContainText("You will be signed out");
    await page.keyboard.press("Escape");
    await expect(ask).toHaveCount(0);
    expect((await page.request.get("/api/auth/me")).status()).toBe(200);
  }
});

test("for everyone else the shop name opens the tills at this branch", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  await page.locator("#tenantbar .tenant-name").click();
  await expect(page.locator("[data-locations]")).toHaveCount(0);
  await expect(page.locator("[data-till-list]")).toBeVisible();
});
