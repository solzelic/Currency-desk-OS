import { test, expect, signInAtDesk, landOnDesktop } from "./fixtures";
import type { Page } from "@playwright/test";

/* Desk layout, kept for each person. Built to the menubar, tenant bar and
   app bar in the design file and to Desk layout in the Settings design:
   where the dock sits, how long the rate ticker runs, how big the words
   are. The desk menu under the CurrencyDesk mark and Settings write one
   place, so they always agree. */

const brand = (page: Page) => page.getByRole("button", { name: /^CurrencyDesk OS: (settings|home) and layout$/ });

async function choose(page: Page, row: string, option: string): Promise<void> {
  const menu = page.locator("[data-desk-menu]");
  if (!(await menu.isVisible())) await brand(page).click();
  const head = menu.getByRole("menuitem", { name: new RegExp("^" + row) });
  if ((await head.getAttribute("aria-expanded")) !== "true") await head.click();
  await menu.getByRole("group", { name: row }).getByRole("button", { name: option, exact: true }).click();
}

async function backToDefaults(page: Page): Promise<void> {
  await choose(page, "Dock", "Top");
  await choose(page, "Rate ticker", "Half");
  await choose(page, "Text size", "Standard");
  await page.keyboard.press("Escape");
}

test("the dock moves to the left and the bottom, windows follow, and the choice survives a reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const os = page.locator("#os");
  try {
    await choose(page, "Dock", "Left");
    await expect(os).toHaveClass(/apps-left/);
    await page.keyboard.press("Escape");
    const bar = (await page.locator("#appbar").boundingBox())!;
    expect(bar.width).toBeLessThanOrEqual(100);
    expect(bar.height).toBeGreaterThan(400);
    const desk = (await page.locator("#desktop").boundingBox())!;
    expect(desk.x).toBeGreaterThanOrEqual(90);
    /* The dock hangs beside the desktop, not over the bars. */
    expect(Math.abs(bar.y - desk.y)).toBeLessThanOrEqual(1);
    /* An open window sits on the desktop, clear of the dock and inside the screen. */
    await expect.poll(async () => ((await page.locator(".win.show.active").boundingBox())?.x ?? 0)).toBeGreaterThanOrEqual(90);
    const win = (await page.locator(".win.show.active").boundingBox())!;
    expect(win.x + win.width).toBeLessThanOrEqual(1281);
    /* The dock still opens apps from there. */
    await page.locator('#appbar [data-app="rates"]').click();
    await expect(page.locator(".win.show.active .win-title")).toContainText(/rate/i);

    await page.reload();
    await landOnDesktop(page);
    await expect(os).toHaveClass(/apps-left/);

    await choose(page, "Dock", "Bottom");
    await expect(os).toHaveClass(/apps-bottom/);
    await page.keyboard.press("Escape");
    const low = (await page.locator("#appbar").boundingBox())!;
    const desk2 = (await page.locator("#desktop").boundingBox())!;
    expect(low.y).toBeGreaterThanOrEqual(desk2.y + desk2.height - 1);
    expect(low.y + low.height).toBeLessThanOrEqual(801);
  } finally {
    await backToDefaults(page);
  }
  await expect(os).not.toHaveClass(/apps-left|apps-bottom/);
});

test("the rate ticker runs half, full length or not at all, and at full length the till goes up beside the clock", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const chip = page.locator("[data-till-chip]");
  try {
    await expect(page.locator(".tenant-brand")).toBeVisible();
    await expect(chip).toBeHidden();
    await choose(page, "Rate ticker", "Full length");
    await expect(page.locator(".tenant-brand")).toBeHidden();
    await expect(page.locator(".mb-ticker").first()).toBeVisible();
    await expect(chip).toBeVisible();
    await expect(chip).toContainText(/Till|desk/i);
    /* Up there it is still the till switcher: the same list as the bar
       below, the same hand-over and Open a till. */
    await chip.getByRole("button").click();
    const list = chip.locator("[data-till-list]");
    await expect(list).toBeVisible();
    await expect(list.locator("[data-till-actions]")).toBeVisible();
    await expect(list.getByText(/To change store, sign out/)).toBeVisible();
    const lb = (await list.boundingBox())!;
    expect(lb.x + lb.width).toBeLessThanOrEqual(1281);
    await page.keyboard.press("Escape");
    await page.mouse.click(640, 400);
    await expect(list).toHaveCount(0);
    await choose(page, "Rate ticker", "Off");
    await expect(page.locator(".mb-ticker").first()).toBeHidden();
    await expect(page.locator(".tenant-brand")).toBeVisible();
    await expect(chip).toBeHidden();
  } finally {
    await backToDefaults(page);
  }
  await expect(page.locator(".mb-ticker").first()).toBeVisible();
});

test("text size makes the words bigger and leaves the bars their height", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const size = (sel: string) => page.locator(sel).first().evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  const barHeights = async () => [await page.locator("#menubar").boundingBox(), await page.locator("#tenantbar").boundingBox(), await page.locator("#appbar").boundingBox()].map((b) => Math.round(b!.height));
  const before = { label: await size("#appbar .app-btn .al"), shop: await size(".tenant-name"), bars: await barHeights() };
  try {
    await choose(page, "Text size", "Larger");
    await page.keyboard.press("Escape");
    await expect.poll(() => size("#appbar .app-btn .al")).toBeGreaterThan(before.label * 1.15);
    expect(await size(".tenant-name")).toBeGreaterThan(before.shop * 1.15);
    expect(await barHeights()).toEqual(before.bars);
  } finally {
    await backToDefaults(page);
  }
  await expect.poll(() => size("#appbar .app-btn .al")).toBeCloseTo(before.label, 1);
});

test("Settings, Desk layout and the desk menu write one place, and each person has their own", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const os = page.locator("#os");
  try {
    await page.locator(".mb-op-power").click();
    await page.locator(".mb-menu").getByText("Settings", { exact: true }).click();
    await page.locator("[data-settings-desk]").click();
    const panel = page.locator("[data-desk-layout]");
    await expect(panel.getByText("Just you.", { exact: false })).toBeVisible();
    await panel.getByRole("button", { name: "Left", exact: true }).click();
    await expect(os).toHaveClass(/apps-left/);
    /* The menu under the mark says the same. */
    await brand(page).click();
    await expect(page.locator("[data-desk-menu]").getByRole("menuitem", { name: /^Dock/ })).toContainText("Left");
    await page.keyboard.press("Escape");
    await panel.getByRole("button", { name: "Top", exact: true }).click();
    await expect(os).not.toHaveClass(/apps-left/);
  } finally {
    await backToDefaults(page);
  }
  /* One person's choice is not another's, and a value the desk does not
     know falls back to how the desk has always looked. */
  const read = await page.evaluate(() => {
    const of = (window as any).CDOS.deskLayoutOf;
    const settings = { staff: { "A. One": { desk: { dock: "left", tick: "full", text: "xl", fold: false } }, "B. Two": { desk: { dock: "sideways", text: "huge" } } } };
    return { a: of(settings, "A. One"), b: of(settings, "B. Two"), c: of(settings, "C. Three") };
  });
  expect(read.a).toEqual({ dock: "left", tick: "full", text: "xl", shows: "spot", fold: false, chip: true });
  expect(read.b).toEqual({ dock: "top", tick: "half", text: "m", shows: "spot", fold: true, chip: true });
  expect(read.c).toEqual(read.b);
});

test("a cashier's till in the top bar is a label, not a switch", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  const chip = page.locator("[data-till-chip]");
  try {
    await choose(page, "Rate ticker", "Full length");
    await expect(chip).toBeVisible();
    await expect(chip.getByRole("button")).toHaveAttribute("title", /Your assigned till/);
    await chip.getByRole("button").click();
    await expect(chip.locator("[data-till-list]")).toHaveCount(0);
  } finally {
    await backToDefaults(page);
  }
});
