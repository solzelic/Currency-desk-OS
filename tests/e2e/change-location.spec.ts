/* There is no location switch on the desk. Settings says where this
   session is signed in, and changing location is a sign-out that says
   so first. */
import { test, expect, signInAtDesk } from "./fixtures";
import type { Page } from "@playwright/test";

async function openMyAccount(page: Page) {
  const skip = page.locator(".cdos-tour-skip");
  if (await skip.isVisible({ timeout: 2_000 }).catch(() => false)) await skip.click();
  await page.locator('[data-app="settings"]').click();
  if (await skip.isVisible({ timeout: 2_000 }).catch(() => false)) await skip.click();
  await page.getByRole("button", { name: /My account/ }).click();
  const row = page.locator("[data-signed-in-at]");
  await expect(row).toBeVisible();
  return row;
}

test("My account says where the session is signed in, in the top bar's words", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const place = (await page.locator("#tenantbar [data-station-place]").innerText()).trim();
  const row = await openMyAccount(page);
  await expect(row).toContainText(place);
});

test("changing location warns first, and only Sign out ends the session", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const row = await openMyAccount(page);
  await row.getByRole("button", { name: /Change location/ }).click();
  const ask = page.getByRole("alertdialog");
  await expect(ask.getByText("You will be signed out", { exact: true })).toBeVisible();

  await ask.getByRole("button", { name: "Stay here" }).click();
  await expect(ask).toHaveCount(0);
  expect((await page.request.get("/api/auth/me")).status()).toBe(200);

  await row.getByRole("button", { name: /Change location/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Sign out" }).click();
  await expect.poll(async () => (await page.request.get("/api/auth/me")).status()).toBe(401);
  await expect(page.locator("#lock")).toBeVisible();
});
