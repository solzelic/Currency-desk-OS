import { test, expect, signInAtDesk } from "./fixtures";

/* The CurrencyDesk mark is a button. Built to the menubar in the design
   file: the wordmark folds into the mark after a few seconds, and a
   click opens the desk menu with Home, the App Store and More room. */

test("the wordmark folds into the mark, and the mark opens the desk menu", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const brand = page.getByRole("button", { name: "CurrencyDesk OS: home and layout" });
  await expect(brand).toBeVisible();
  await expect(brand).toHaveClass(/folded/, { timeout: 10_000 });
  /* Folded means the word takes no room; the mark is still there. */
  await expect.poll(async () => (await brand.locator(".mb-word").boundingBox())?.width ?? 0).toBeLessThan(2);
  await expect(brand.locator("svg").first()).toBeVisible();

  await brand.click();
  const menu = page.locator("[data-desk-menu]");
  await expect(menu).toBeVisible();
  await expect(brand).not.toHaveClass(/folded/);
  for (const name of ["Home", "App Store"]) await expect(menu.getByRole("menuitem", { name: new RegExp("^" + name) })).toBeVisible();
  await expect(menu.getByRole("menuitemcheckbox", { name: /^More room/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(brand).toHaveClass(/folded/, { timeout: 10_000 });
});

test("Home in the menu clears the desk to Home, and More room hides the lower bars and brings them back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await expect(page.locator("#desktop .win.show").first()).toBeVisible();
  const brand = page.getByRole("button", { name: "CurrencyDesk OS: home and layout" });
  await brand.click();
  const menu = page.locator("[data-desk-menu]");
  await menu.getByRole("menuitem", { name: /^Home/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator("#desktop .win.show")).toHaveCount(0);
  await expect(page.locator("[data-desk-home]")).toBeVisible();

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
  const brand = page.getByRole("button", { name: "CurrencyDesk OS: home and layout" });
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
