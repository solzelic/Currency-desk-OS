/* The tools bar's Search: one box for apps, actions, customers and deals. */
import { test, expect, hasLedger, signInAtDesk, landOnDesktop } from "./fixtures";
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

test("a customer found in Search can start a deal: the pop-up opens with their name in it", async ({ page }) => {
  test.skip(hasLedger, "with a real book the day is closed until a till opens, and New deal then leads to the Cash Drawer");
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  /* Put one customer on file the way the desk keeps them, then come back. */
  await page.evaluate(() => {
    const clients = JSON.parse(localStorage.getItem("cdos_clients_v1") || "{}");
    clients["R. Mensah"] = { kind: "individual" };
    localStorage.setItem("cdos_clients_v1", JSON.stringify(clients));
  });
  await page.reload();
  await landOnDesktop(page);
  await page.keyboard.press("Control+k");
  const box = page.getByRole("dialog", { name: "Search this desk" });
  await expect(box).toBeVisible();
  await box.locator("input").fill("mensah");
  await expect(box.getByText("R. Mensah", { exact: true }).first()).toBeVisible();
  await box.getByRole("button", { name: "New deal", exact: true }).click();
  await expect(box).toHaveCount(0);
  const pop = page.locator('[data-deal-pop="open"]');
  await expect(pop).toBeVisible();
  await expect(pop.locator(".cd-tx-customer input")).toHaveValue("R. Mensah");
  /* A deal that already names a customer is a started deal: leaving it holds it. */
  await page.keyboard.press("Escape");
  await expect(pop).toHaveCount(0);
  await expect(page.locator("[data-desk-tools]").getByRole("button", { name: "1 deal on hold" })).toBeVisible();
});

test("the Needs attention chip lists what Home lists, and opens it", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const setLock = (locked: boolean) =>
    page.evaluate((v) => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: v }) }).then((r) => r.status), locked);
  try {
    expect(await setLock(true)).toBe(200);
    await page.reload();
    await landOnDesktop(page);
    await page.keyboard.press("Control+k");
    const box = page.getByRole("dialog", { name: "Search this desk" });
    await box.getByRole("button", { name: "Needs attention", exact: true }).click();
    /* Before a word is typed, the chip lists everything that needs someone. */
    await expect(box.getByText("Rates are locked for this branch", { exact: true }).first()).toBeVisible();
    await box.locator("input").fill("zzz nothing like this");
    await expect(box.getByText("Rates are locked for this branch", { exact: true })).toHaveCount(0);
    await box.locator("input").fill("locked");
    await expect(box.getByText("Rates are locked for this branch", { exact: true }).first()).toBeVisible();
    await box.getByRole("button", { name: "Open rates", exact: true }).click();
    await expect(box).toHaveCount(0);
    await expect(page.locator(".win.show.active .win-title")).toContainText(/rate/i);
  } finally {
    await setLock(false);
  }
});
