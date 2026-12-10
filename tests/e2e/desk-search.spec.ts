/* The tools bar's Search: one box for apps, actions, customers and deals. */
import { test, expect, signInAtDesk } from "./fixtures";
import type { Page } from "@playwright/test";

async function ready(page: Page, who = "j.masri") {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, who);
  const skip = page.locator(".cdos-tour-skip");
  if (await skip.isVisible({ timeout: 2_000 }).catch(() => false)) await skip.click();
}

test("Search opens from the tools bar, finds an app and opens it", async ({ page }) => {
  await ready(page);
  await page.locator('[data-desk-tools="open"]').getByRole("button", { name: "Search" }).click();
  const box = page.getByRole("dialog", { name: "Search this desk" });
  await expect(box).toBeVisible();
  const input = box.getByRole("textbox", { name: "Search this desk" });
  await expect(input).toBeFocused();
  await input.fill("calculator");
  await expect(box.getByText("Apps", { exact: true })).toBeVisible();
  await expect(box.locator(".ls .r.on")).toContainText("Calculator");
  await input.press("Enter");
  await expect(box).toHaveCount(0);
  await expect(page.locator("#desktop .win", { hasText: /calculator/i }).first()).toBeVisible();
});

test("Ctrl K opens it, an action runs from it, and Escape closes it", async ({ page }) => {
  await ready(page);
  await page.keyboard.press("Control+k");
  const box = page.getByRole("dialog", { name: "Search this desk" });
  await expect(box).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box).toHaveCount(0);

  await page.keyboard.press("Control+k");
  await box.getByRole("textbox").fill("lock the desk");
  await expect(box.locator(".ls .r.on")).toContainText("Lock the desk");
  await box.getByRole("textbox").press("Enter");
  await expect(page.locator("[data-desk-lock]")).toBeVisible();
  await page.locator("[data-desk-lock]").getByRole("button", { name: "Sign out" }).click();
});

test("words that match nothing say so, and show how they were read", async ({ page }) => {
  await ready(page);
  await page.keyboard.press("Control+k");
  const box = page.getByRole("dialog", { name: "Search this desk" });
  await box.getByRole("textbox").fill("zzqx-no-such-thing");
  await expect(box.getByText(/^Nothing on this desk matches that\./)).toBeVisible();
  await expect(box.getByText("Read as", { exact: true })).toBeVisible();
});

test("a person without the Ledger is not shown deals", async ({ page }) => {
  await ready(page, "m.costa");
  const hasLedger = await page.locator('#appbar [data-app="ledger"]').isVisible();
  await page.keyboard.press("Control+k");
  const box = page.getByRole("dialog", { name: "Search this desk" });
  await box.getByRole("button", { name: "Deals", exact: true }).click();
  await box.getByRole("textbox").fill("a");
  if (!hasLedger) await expect(box.locator(".ls .r")).toHaveCount(0);
  else await expect(box).toBeVisible();
});
