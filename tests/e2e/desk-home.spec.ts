/* Home: what the desk shows when no window is open. Its cards come from
   what the desk already counts, so they must agree with the alert bell. */
import { test, expect, signInAtDesk, landOnDesktop } from "./fixtures";
import type { Page } from "@playwright/test";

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

test("with no window open the desk greets the person and says whose view it is", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  /* A window is open after sign-in, and Home stays out of its way. */
  await expect(page.locator("#desktop .win.show").first()).toBeVisible();
  await expect(page.locator("[data-desk-home]")).toHaveCount(0);

  await clearTheDesk(page);
  const home = page.locator("[data-desk-home]");
  await expect(home).toBeVisible();
  await expect(home.getByText(/^Good (morning|afternoon|evening), J\. Masri$/)).toBeVisible();
  await expect(home.getByText(/^Everything on the desk/)).toBeVisible();
});

test("the cards agree with the alert bell, and a card opens its app", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await clearTheDesk(page);
  const home = page.locator("[data-desk-home]");
  const bell = (await page.locator(".mb-bell").getAttribute("title")) || "";
  const flagged = /^\d+ compliance item/.test(bell);
  const alertCards = home.locator('[data-home-card="rpt"], [data-home-card="rules"], [data-home-card="str"], [data-home-card="id"]');
  if (flagged) await expect(alertCards.first()).toBeVisible();
  else await expect(alertCards).toHaveCount(0);

  const cards = home.locator("[data-home-card]");
  if ((await cards.count()) === 0) {
    await expect(home.getByText("Nothing needs you right now.", { exact: true })).toBeVisible();
    return;
  }
  await cards.first().getByRole("button").click();
  await expect(page.locator("#desktop .win.show").first()).toBeVisible();
  await expect(home).toHaveCount(0);
});

test("locked rates put a card on Home that opens Rates", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const setLock = (locked: boolean) =>
    page.evaluate((v) => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: v }) }).then((r) => r.status), locked);
  try {
    expect(await setLock(true)).toBe(200);
    await page.reload();
    await landOnDesktop(page);
    await clearTheDesk(page);
    const card = page.locator('[data-desk-home] [data-home-card="rates"]');
    await expect(card).toBeVisible();
    await expect(card.getByText("Rates are locked for this branch", { exact: true })).toBeVisible();
    await card.getByRole("button", { name: /Open rates/i }).click();
    await expect(page.locator("#desktop .win.show").first()).toBeVisible();
  } finally {
    await setLock(false);
  }
});

test("a teller's Home says it is a teller's view", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  await clearTheDesk(page);
  const home = page.locator("[data-desk-home]");
  await expect(home).toBeVisible();
  await expect(home.getByText(/^What a .+ handles/)).toBeVisible();
  await expect(home.getByText(/^Everything on the desk/)).toHaveCount(0);
});
