/* Lock desk used to open on a timer after any four digits, with no
   call to the server, and a reload took the lock away. These walk the
   lock screen and ask the network what was sent. */
import { test, expect, signInAtDesk, landOnDesktop } from "./fixtures";
import type { Page } from "@playwright/test";

/* The owner's PIN is 2468 wherever the suite needs one
   (till-handover.spec.ts sets it the same way), so whichever spec runs
   first leaves the other its starting point. */
const STAFF = "j.masri";
const PIN = "2468";
const WRONG = "7306";

async function ensureOwnPin(page: Page): Promise<void> {
  const verify = await page.request.post("/api/staff/pin/verify", { data: { pin: PIN } });
  if (verify.ok()) return;
  const set = await page.request.post("/api/staff/pin", { data: { pin: PIN } });
  expect(set.ok(), await set.text()).toBeTruthy();
}

async function dismissTour(page: Page): Promise<void> {
  const skip = page.locator(".cdos-tour-skip");
  if (await skip.isVisible({ timeout: 2_000 }).catch(() => false)) await skip.click();
}

async function lockTheDesk(page: Page) {
  await page.locator(".mb-op-power:visible").click();
  await page.getByRole("button", { name: "Lock desk" }).click();
  const lock = page.locator("[data-desk-lock]");
  await expect(lock).toBeVisible();
  return lock;
}

async function typePin(page: Page, digits: string): Promise<void> {
  const pad = page.locator('[data-pin-pad="open"]');
  await expect(pad).toBeVisible();
  for (const digit of digits) await pad.getByRole("button", { name: digit, exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, STAFF);
  await dismissTour(page);
  await ensureOwnPin(page);
});

test("the lock screen opens on Unlock and only the server's yes opens the desk", async ({ page }) => {
  const checks: { status: number }[] = [];
  page.on("response", (res) => {
    if (res.url().includes("/api/staff/pin/verify")) checks.push({ status: res.status() });
  });

  const lock = await lockTheDesk(page);
  await expect(lock.getByText("Desk locked", { exact: true })).toBeVisible();
  await expect(lock.getByText("J. Masri", { exact: true })).toBeVisible();
  /* No keypad until Unlock is pressed. */
  await expect(page.locator('[data-pin-pad="open"]')).toHaveCount(0);

  await lock.getByRole("button", { name: "Unlock" }).click();
  await typePin(page, WRONG);
  await expect(page.getByText("Incorrect PIN", { exact: true })).toBeVisible();
  await expect(lock).toBeVisible();
  expect(checks.map((c) => c.status)).toEqual([401]);

  /* Cancel goes back to the lock screen. It does not open the desk. */
  await page.locator('[data-pin-pad="open"]').getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator('[data-pin-pad="open"]')).toHaveCount(0);
  await expect(lock.getByRole("button", { name: "Unlock" })).toBeVisible();

  /* Switch person is not a way round the PIN: backing out of the
     hand-over lands on the lock screen, not on the desk. */
  await lock.getByRole("button", { name: "Not J. Masri? Switch person" }).click();
  await page.getByRole("button", { name: /Keep the desk with me/ }).click();
  await expect(lock.getByRole("button", { name: "Unlock" })).toBeVisible();

  await lock.getByRole("button", { name: "Unlock" }).click();
  await typePin(page, PIN);
  await expect(lock).toHaveCount(0);
  expect(checks.map((c) => c.status)).toEqual([401, 200]);
});

test("a reload does not take the lock away, and Sign out still works from it", async ({ page }) => {
  await lockTheDesk(page);
  await page.reload();
  await landOnDesktop(page);
  const lock = page.locator("[data-desk-lock]");
  await expect(lock).toBeVisible();
  await expect(lock.getByRole("button", { name: "Unlock" })).toBeVisible();

  await lock.getByRole("button", { name: "Sign out" }).click();
  await expect(lock).toHaveCount(0);
  await expect.poll(async () => (await page.request.get("/api/auth/me")).status()).toBe(401);
});

test("the lock screen fits a phone and its buttons can be tapped", async ({ page }) => {
  await lockTheDesk(page);
  await page.setViewportSize({ width: 390, height: 780 });
  const lock = page.locator("[data-desk-lock]");
  for (const name of ["Unlock", "Sign out"]) {
    const box = await lock.getByRole("button", { name }).boundingBox();
    expect(box, name).not.toBeNull();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
});

test("the lock is the server's: work is refused while locked, a fresh tab opens on the lock, and the PIN gives it back", async ({ page, context }) => {
  await lockTheDesk(page);
  await expect.poll(async () => (await page.request.get("/api/auth/me")).json().then((d) => d.deskLocked)).toBe(true);
  const refused = await page.request.get("/api/held-deals");
  expect(refused.status()).toBe(423);
  expect((await refused.json()).error).toBe("desk_locked");

  /* Taking the lock out of the tab is not a way in: a fresh tab has no
     memory of it, and the server puts the lock screen back. */
  const other = await context.newPage();
  await other.setViewportSize({ width: 1280, height: 800 });
  await other.goto("/app");
  await landOnDesktop(other, { stayOnHome: true });
  await expect(other.locator("[data-desk-lock]")).toBeVisible({ timeout: 20_000 });
  await other.close();

  const lock = page.locator("[data-desk-lock]");
  await lock.getByRole("button", { name: "Unlock" }).click();
  await typePin(page, PIN);
  await expect(lock).toHaveCount(0);
  expect((await page.request.get("/api/held-deals")).status()).toBe(200);
  expect((await (await page.request.get("/api/auth/me")).json()).deskLocked).toBe(false);
});
