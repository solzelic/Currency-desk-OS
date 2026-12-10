/* The second bar of the desk: the shop's logo slot is as big as the
   CurrencyDesk mark, the place is said quietly and the till in bold. */
import { test, expect, signInAtDesk } from "./fixtures";

test("the logo slot is as tall as the CurrencyDesk mark and holds no placeholder words", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const slot = await page.locator("#tenantbar .tenant-logo").boundingBox();
  const mark = await page.locator("#menubar .mb-brand svg").first().boundingBox();
  expect(slot).not.toBeNull();
  expect(mark).not.toBeNull();
  expect(slot!.height).toBeGreaterThanOrEqual(mark!.height);
  expect(slot!.height).toBeGreaterThanOrEqual(40);
  expect(slot!.width).toBeLessThanOrEqual(48);
  await expect(page.getByText("Your logo", { exact: true })).toHaveCount(0);
  /* The business is named once across the top bars. */
  const name = (await page.locator("#tenantbar .tenant-name").innerText()).trim();
  const top = await page.locator("#menubar, #tenantbar").allInnerTexts();
  expect(top.join(" ").split(name).length - 1).toBe(1);
});

test("the till is the bold part of the station line", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const place = page.locator("#tenantbar [data-station-place]");
  const till = page.locator("#tenantbar [data-station-till]");
  await expect(place).toBeVisible();
  await expect(till).toBeVisible();
  const weight = (el: Element) => Number(getComputedStyle(el).fontWeight);
  expect(await till.evaluate(weight)).toBeGreaterThanOrEqual(700);
  expect(await place.evaluate(weight)).toBeLessThan(600);
});
