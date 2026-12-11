/* The tools bar at the bottom of the desk: a deal starts there, the
   money tools sit beside it, and it folds to a dot. */
import { test, expect, signInAtDesk, landOnDesktop } from "./fixtures";
import type { Page } from "@playwright/test";

async function dismissTour(page: Page): Promise<void> {
  const skip = page.locator(".cdos-tour-skip");
  if (await skip.isVisible({ timeout: 2_000 }).catch(() => false)) await skip.click();
}

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await dismissTour(page);
});

test("the bar opens the calculator and starts a deal", async ({ page }) => {
  const bar = page.locator('[data-desk-tools="open"]');
  await expect(bar).toBeVisible();

  await bar.getByRole("button", { name: "Calculator" }).click();
  await expect(page.locator("#desktop .win", { hasText: /calculator/i }).first()).toBeVisible();

  /* New deal is the coded New transaction: the Ledger with its form open.
     With the day closed it does what that button always did and opens
     the Cash Drawer, so either is the right answer here. */
  await bar.getByRole("button", { name: "New deal" }).click();
  await expect(page.locator(".cd-tx-customer").or(page.locator("#desktop .win", { hasText: /cash drawer/i })).first()).toBeVisible();
});

test("the bar sits over an open window, inside the desk", async ({ page }) => {
  const bar = page.locator('[data-desk-tools="open"]');
  const box = await bar.boundingBox();
  const desk = await page.locator("#desktop").boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(desk!.x);
  expect(box!.x + box!.width).toBeLessThanOrEqual(desk!.x + desk!.width);
  expect(box!.y + box!.height).toBeLessThanOrEqual(desk!.y + desk!.height);
  /* Nothing on the desk covers it. */
  const calc = bar.getByRole("button", { name: "Calculator" });
  const c = await calc.boundingBox();
  const top = await page.evaluate(([x, y]) => {
    const el = document.elementFromPoint(x!, y!);
    return !!(el && el.closest("[data-desk-tools]"));
  }, [c!.x + c!.width / 2, c!.y + c!.height / 2]);
  expect(top).toBe(true);
});

test("it folds to a dot, stays folded over a reload, and opens again", async ({ page }) => {
  await page.locator('[data-desk-tools="open"]').getByRole("button", { name: "Fold the tools bar" }).click();
  const dot = page.locator('[data-desk-tools="folded"]');
  await expect(dot).toBeVisible();
  await expect(page.getByRole("button", { name: "New deal" })).toHaveCount(0);

  await page.reload();
  await landOnDesktop(page);
  await expect(dot).toBeVisible();

  await dot.getByRole("button", { name: "Open the tools bar" }).click();
  await expect(page.locator('[data-desk-tools="open"]').getByRole("button", { name: "New deal" })).toBeVisible();
});

test("left alone it folds itself, and that fold is not kept over a reload", async ({ page }) => {
  await expect(page.locator('[data-desk-tools="open"]')).toBeVisible();
  await page.mouse.move(40, 300);
  await expect(page.locator('[data-desk-tools="folded"]')).toBeVisible({ timeout: 16_000 });
  await page.reload();
  await landOnDesktop(page);
  await expect(page.locator('[data-desk-tools="open"]')).toBeVisible();
});

test("the grip moves the bar to an edge, and it stays there over a reload", async ({ page }) => {
  const bar = page.locator('[data-desk-tools="open"]');
  await expect(bar).toHaveAttribute("data-dock", "bottom");
  const desk = (await page.locator("#desktop").boundingBox())!;
  const dragTo = async (x: number, y: number) => {
    const grip = (await page.locator('[data-desk-tools="open"] .grip').boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.up();
  };
  await dragTo(desk.x + 20, desk.y + desk.height / 2);
  await expect(bar).toHaveAttribute("data-dock", "left");
  const box = (await bar.boundingBox())!;
  expect(box.height).toBeGreaterThan(box.width);
  expect(box.x).toBeGreaterThanOrEqual(desk.x);

  await page.reload();
  await landOnDesktop(page);
  await expect(page.locator('[data-desk-tools="open"]')).toHaveAttribute("data-dock", "left");

  await dragTo(desk.x + desk.width / 2, desk.y + desk.height - 10);
  await expect(page.locator('[data-desk-tools="open"]')).toHaveAttribute("data-dock", "bottom");
});

test("while the bar is dragged, a green outline shows the edge it will dock to", async ({ page }) => {
  const desk = (await page.locator("#desktop").boundingBox())!;
  const grip = (await page.locator('[data-desk-tools="open"] .grip').boundingBox())!;
  const target = page.locator("[data-dock-target]");
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 2, grip.y + grip.height / 2, { steps: 2 });
  await expect(target).toHaveCount(0);
  await page.mouse.move(desk.x + desk.width - 30, desk.y + desk.height / 2, { steps: 8 });
  await expect(target).toHaveAttribute("data-dock-target", "right");
  const box = (await target.boundingBox())!;
  expect(box.height).toBeGreaterThan(box.width);
  expect(box.x + box.width).toBeLessThanOrEqual(desk.x + desk.width + 1);
  await page.mouse.move(desk.x + desk.width / 2, desk.y + 20, { steps: 8 });
  await expect(target).toHaveAttribute("data-dock-target", "top");
  await page.mouse.up();
  await expect(target).toHaveCount(0);
  await expect(page.locator('[data-desk-tools="open"]')).toHaveAttribute("data-dock", "top");
  await page.evaluate(() => sessionStorage.removeItem("cdos_tools_dock"));
});

test("the phone keeps its own bar", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 780 });
  await expect(page.locator("[data-desk-tools]")).toBeHidden();
  await expect(page.locator("#phonebar")).toBeVisible();
});

test("Cash drawer opens a short menu that ends with Open Cash drawer, and a row lands on its tab", async ({ page }) => {
  const tools = page.locator("[data-desk-tools]");
  if ((await tools.getAttribute("data-desk-tools")) === "folded") await tools.getByRole("button", { name: "Open the tools bar" }).click();
  await tools.getByRole("button", { name: "Cash drawer", exact: true }).click();
  const menu = page.locator("[data-till-menu]");
  await expect(menu).toBeVisible();
  for (const name of ["Count the drawer", "Hand over to another teller", "Open Cash drawer"]) await expect(menu.getByRole("menuitem", { name: new RegExp("^" + name) })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);

  await tools.getByRole("button", { name: "Cash drawer", exact: true }).click();
  await menu.getByRole("menuitem", { name: /(Reconcile and close the day|Reopen or review the day)/ }).click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator(".win.show.active .fld-tab.on")).toContainText("Reconcile & close");

  /* Count the drawer brings the same window back to its first tab. */
  if ((await tools.getAttribute("data-desk-tools")) === "folded") await tools.getByRole("button", { name: "Open the tools bar" }).click();
  await tools.getByRole("button", { name: "Cash drawer", exact: true }).click();
  await menu.getByRole("menuitem", { name: /^Count the drawer/ }).click();
  await expect(page.locator(".win.show.active .fld-tab.on")).toContainText("Cash drawer");
});
