import { test, expect, signInAtDesk } from "./fixtures";

/* The CurrencyDesk mark is a button. Built to the menubar in the design
   file: the wordmark folds into the mark after a few seconds, and a
   click opens the desk menu with Settings, the App Store and More room.
   Settings took Home's place on 11 December (Jakob); a person who may not
   open Settings still sees Home there. */

test("the wordmark folds into the mark, and the mark opens the desk menu", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const brand = page.getByRole("button", { name: /^CurrencyDesk OS: (settings|home) and layout$/ });
  await expect(brand).toBeVisible();
  await expect(brand).toHaveClass(/folded/, { timeout: 10_000 });
  /* Folded means the word takes no room; the mark is still there. */
  await expect.poll(async () => (await brand.locator(".mb-word").boundingBox())?.width ?? 0).toBeLessThan(2);
  await expect(brand.locator("svg").first()).toBeVisible();

  await brand.click();
  const menu = page.locator("[data-desk-menu]");
  await expect(menu).toBeVisible();
  await expect(brand).not.toHaveClass(/folded/);
  for (const name of ["Settings", "App Store"]) await expect(menu.getByRole("menuitem", { name: new RegExp("^" + name) })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: /^Home/ })).toHaveCount(0);
  await expect(menu.getByRole("menuitemcheckbox", { name: /^More room/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(brand).toHaveClass(/folded/, { timeout: 10_000 });
});

test("Settings in the menu opens Settings, and More room hides the lower bars and brings them back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const brand = page.getByRole("button", { name: "CurrencyDesk OS: settings and layout" });
  await brand.click();
  const menu = page.locator("[data-desk-menu]");
  await menu.getByRole("menuitem", { name: /^Settings/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator(".win.show .win-title", { hasText: "Settings" })).toBeVisible();

  await brand.click();
  const room = menu.getByRole("menuitemcheckbox", { name: /^More room/ });
  await expect(room).toHaveAttribute("aria-checked", "false");
  await room.click();
  await expect(room).toHaveAttribute("aria-checked", "true");
  await expect(page.locator("#tenantbar")).toBeHidden();
  await expect(page.locator("#appbar")).toBeHidden();
  await room.click();
  await expect(page.locator("#tenantbar")).toBeVisible();
  await expect(page.locator("#appbar")).toBeVisible();
});

test("the App Store opens from the menu, a desktop has no right edge rail, and the power menu says who and where", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await expect(page.locator(".edge-rail")).toBeHidden();
  const brand = page.getByRole("button", { name: /^CurrencyDesk OS: (settings|home) and layout$/ });
  await brand.click();
  await page.locator("[data-desk-menu]").getByRole("menuitem", { name: /^App Store/ }).click();
  await expect(page.locator("#appbar")).toHaveClass(/editing/);
  await brand.click();
  await page.locator("[data-desk-menu]").getByRole("menuitem", { name: /^Done arranging/ }).click();
  await expect(page.locator("#appbar")).not.toHaveClass(/editing/);

  await page.locator(".mb-op-power").click();
  const who = page.locator("[data-power-who]");
  await expect(who).toBeVisible();
  await expect(who).toContainText("J. Masri");
  await expect(who).toContainText("Owner");
});

test("the people list names a till only where the ledger has an open session for that person", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  const mine = await page.request.post("/api/staff/pin/verify", { data: { pin: "3141" } });
  if (!mine.ok()) expect((await page.request.post("/api/staff/pin", { data: { pin: "3141" } })).ok()).toBe(true);
  await page.locator(".mb-acct:visible").click();
  await page.locator(".acct-menu:visible").getByRole("button", { name: "Switch person" }).click();
  for (const digit of "3141") await page.getByRole("button", { name: digit, exact: true }).click();
  const menu = page.locator(".acct-menu:visible");
  await expect(menu.getByText("Switch account", { exact: true })).toBeVisible();
  /* What the ledger says is open right now. With no ledger that is nothing. */
  const open = await page.evaluate(async () => {
    const backend = (window as any).CDOS.Backend;
    try {
      const result = await backend.loadWorkspaces();
      return ((result && result.workspaces) || []).filter((w: any) => backend.tillOccupant(w.session)).map((w: any) => String(w.tillId));
    } catch (e) {
      return [];
    }
  });
  const shown = await menu.locator("[data-who-till]").allInnerTexts();
  for (const till of shown) expect(open).toContain(till.trim());
  /* The roster compiled into the page says A. Singh is on Till 1. Without
     a session the desk does not repeat it. */
  if (!open.length) await expect(menu.locator("[data-who-till]")).toHaveCount(0);
});
