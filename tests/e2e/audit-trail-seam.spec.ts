/* The Audit Trail screen shows the server's trail.

   Before this, the screen drew twelve sample rows dated 18 June and
   whatever the browser had noted since the page loaded. None of it came
   from the server, which has written every sign-in, posted deal and
   settings change to its own append-only tables all along.

   What is proved here: the sample rows are gone, the rows on screen are
   the ones the server holds, a teller sees only their own activity, and
   a failed read shows nothing rather than part of the record. */
import { test, expect, signInAtDesk, type Page } from "./fixtures";

async function openAudit(page: Page): Promise<void> {
  const skip = page.getByText("Skip", { exact: true });
  if (await skip.count()) await skip.first().click();
  await page.evaluate(() => (window as any).CDOS.openApp("audit"));
  await expect(page.locator("#desktop .win.show .win-title", { hasText: "Audit trail" })).toBeVisible();
}

const audit = (page: Page) => page.locator("#desktop .win.show", { has: page.locator(".win-title", { hasText: "Audit trail" }) });
/* The rows of the list. The filters above it are selects whose options
   repeat the same words, so a row is asked for by name. */
const rows = (page: Page, text?: string) => audit(page).locator("[data-audit-row]", text ? { hasText: text } : undefined);

test("the owner sees the server's trail, and no sample rows", async ({ page }) => {
  await signInAtDesk(page, "j.masri");
  const served = await page.evaluate(() => fetch("/api/audit-trail?limit=200").then((r) => r.json()));
  expect(served.scope).toBe("business");
  expect(served.events.length).toBeGreaterThan(0);

  await openAudit(page);
  const win = audit(page);
  // the newest thing the server holds is this sign-in, by this person
  await expect(rows(page).first()).toContainText("Signed in");
  await expect(rows(page).first()).toContainText("J. Masri");
  await expect(rows(page)).toHaveCount(served.events.length);
  // the old sample rows
  await expect(win.getByText("LT-260618-010")).toHaveCount(0);
  await expect(win.getByText("Drawer floats loaded")).toHaveCount(0);
  await expect(win.getByText("Northbridge Imports")).toHaveCount(0);
  // the count on screen is the count the server sent for this page
  await expect(win.getByText(new RegExp(`^${served.events.length} entr`))).toBeVisible();
});

test("a teller sees their own activity and nobody else's", async ({ page }) => {
  await signInAtDesk(page, "m.costa");
  await openAudit(page);
  const win = audit(page);
  await expect(win.locator('[data-audit-scope="own"]')).toBeVisible();
  await expect(rows(page, "Signed in").first()).toBeVisible();
  const total = await rows(page).count();
  await expect(rows(page, "M. Costa")).toHaveCount(total);
});

test("a read that fails shows nothing, says so, and recovers", async ({ page }) => {
  await signInAtDesk(page, "j.masri");
  await page.route("**/api/audit-trail**", (route) => route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"temporarily_unavailable"}' }));
  await openAudit(page);
  const win = audit(page);
  await expect(win.locator('[data-audit-state="error"]')).toBeVisible();
  await expect(rows(page)).toHaveCount(0);
  await page.unroute("**/api/audit-trail**");
  await win.getByRole("button", { name: "Try again" }).click();
  await expect(rows(page, "Signed in").first()).toBeVisible();
});
