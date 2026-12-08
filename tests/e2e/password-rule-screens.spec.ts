/* The sign-in page is the seam for the first-sign-in screen and the
   emailed reset. Both used to stop at 8 characters and hide a 422.
   An owner is told 12, and the server's sentence is what they read. */
import { test, expect } from "./fixtures";

test("an owner setting a first password is told 12 and sees the server's reason", async ({ page }) => {
  await page.route("**/api/auth/login/start", route => route.fulfill({
    json: { needsCode: false, user: { id: "owner.rule", name: "Owner Rule", role: "administrator", mustChangePassword: true } },
  }));
  await page.route("**/api/auth/change-password", route => route.fulfill({
    status: 422,
    json: { error: "password_obvious", detail: "That password is too easy to guess. Pick another." },
  }));
  await page.goto("/login");
  await page.getByPlaceholder("your-staff-id").fill("owner.rule");
  await page.getByRole("button", { name: /continue/i }).click();
  await page.locator('input[type="password"]').fill("temporary-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Set your own password" })).toBeVisible();
  await expect(page.getByPlaceholder("at least 12 characters")).toBeVisible();
  const fields = page.locator('input[type="password"]');
  await fields.nth(0).fill("currencydesk1");
  await fields.nth(1).fill("currencydesk1");
  await page.getByRole("button", { name: /save & continue/i }).click();
  await expect(page.getByText("That password is too easy to guess. Pick another.")).toBeVisible();
  await expect(page.getByText("Couldn't save the new password (422)")).toHaveCount(0);
});

test("a teller's first password still says 8 characters", async ({ page }) => {
  await page.route("**/api/auth/login/start", route => route.fulfill({
    json: { needsCode: false, user: { id: "teller.rule", name: "Teller Rule", role: "teller", mustChangePassword: true } },
  }));
  await page.goto("/login");
  await page.getByPlaceholder("your-staff-id").fill("teller.rule");
  await page.getByRole("button", { name: /continue/i }).click();
  await page.locator('input[type="password"]').fill("temporary-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByPlaceholder("at least 8 characters")).toBeVisible();
  await expect(page.getByPlaceholder("at least 12 characters")).toHaveCount(0);
});

test("the emailed reset names 12 for an owner and shows a breached password", async ({ page }) => {
  await page.route("**/api/auth/forgot", route => route.fulfill({ json: { ok: true } }));
  await page.route("**/api/auth/reset", route => route.fulfill({
    status: 422,
    json: { error: "password_breached", detail: "That password has appeared in a leak. Pick another." },
  }));
  await page.goto("/login");
  await page.getByRole("button", { name: "Can't get in?" }).click();
  await page.getByPlaceholder("you@yourshop.com").fill("owner@rule.test");
  await page.getByRole("button", { name: "Send me a code" }).click();
  await expect(page.getByText("An owner or platform admin needs at least 12 characters.")).toBeVisible();
  await page.getByPlaceholder("000000").fill("123456");
  await page.getByPlaceholder("At least 8 characters. Owners need 12.").fill("harbour tide lantern");
  await page.getByRole("button", { name: "Set my new password" }).click();
  await expect(page.getByText("That password has appeared in a leak. Pick another.")).toBeVisible();
});
