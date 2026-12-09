/* On a phone the ID check sheet used to be forced under the client
   file. Opening the check from that file has to leave the sheet on top. */
import { test, expect, signInAtDesk, landOnDesktop } from "./fixtures";

test("an ID check opened from a client file sits above that file on a phone", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await signInAtDesk(page);
  await landOnDesktop(page);
  const skip = page.locator(".cdos-tour-skip");
  if (await skip.isVisible().catch(() => false)) await skip.click();
  const name = `Sheet ${Date.now()}`;
  const created = await page.evaluate(async (legalName) => {
    const res = await fetch("/api/clients", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ legalName, kind: "individual" }),
    });
    return { status: res.status };
  }, name);
  expect(created.status).toBe(201);
  await page.evaluate(() => (window as unknown as { CDOS: { openApp: (id: string) => void } }).CDOS.openApp("clients"));
  const card = page.locator('div[role="button"]').filter({ hasText: name }).first();
  await card.waitFor({ state: "visible", timeout: 20_000 });
  await card.click();
  await page.getByTestId("id-check-start").click();
  const flow = page.getByTestId("id-check-flow");
  await expect(flow).toBeVisible();
  const stack = await page.evaluate(() => {
    const sheet = document.querySelector("[data-testid='id-check-flow']") as HTMLElement;
    const file = document.querySelector(".client-file-overlay") as HTMLElement;
    const sheetZ = Number(getComputedStyle(sheet).zIndex);
    const fileZ = Number(getComputedStyle(file).zIndex);
    const box = sheet.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left + Math.min(box.width / 2, 180), box.top + 120);
    return { sheetZ, fileZ, onSheet: !!(hit && sheet.contains(hit)) };
  });
  expect(stack.sheetZ).toBeGreaterThan(stack.fileZ);
  expect(stack.onSheet).toBe(true);
});
