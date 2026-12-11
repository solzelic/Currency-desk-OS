/* The tools bar's Search: one box for apps, actions, customers and deals. */
import { test, expect, hasLedger, signInAtDesk, landOnDesktop, dropHeldDeals } from "./fixtures";
import type { Page } from "@playwright/test";

/* Two tests put a customer or a deal into this browser's copy of the
   desk. They take it out again, so the shop the next spec signs in to is
   the shop it expects. */
async function takeOut(page: Page): Promise<void> {
  await dropHeldDeals(page);
  await page.evaluate(() => {
    const clients = JSON.parse(localStorage.getItem("cdos_clients_v1") || "{}");
    delete clients["R. Mensah"];
    delete clients["L. Wei"];
    localStorage.setItem("cdos_clients_v1", JSON.stringify(clients));
    const rows = JSON.parse(localStorage.getItem("cdos_rows_v1") || "[]");
    localStorage.setItem("cdos_rows_v1", JSON.stringify(rows.filter((r: { id?: string }) => !String((r && r.id) || "").startsWith("t-recent-"))));
  });
  await page.reload();
  await landOnDesktop(page);
}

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
  try {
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
  } finally {
    await takeOut(page);
  }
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

test("before anything is typed, Search lists the customers of the newest deals", async ({ page }) => {
  test.skip(hasLedger, "with a real book the deals come from the ledger, not from this browser");
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await page.evaluate(() => {
    const clients = JSON.parse(localStorage.getItem("cdos_clients_v1") || "{}");
    clients["R. Mensah"] = { kind: "individual" };
    clients["L. Wei"] = { kind: "individual" };
    localStorage.setItem("cdos_clients_v1", JSON.stringify(clients));
    const rows = JSON.parse(localStorage.getItem("cdos_rows_v1") || "[]");
    rows.push(
      { id: "t-recent-1", ref: "T-1", date: "2026-12-08", time: "10:00", customer: "R. Mensah", type: "Currency Exchange", inAmt: 1000, inCcy: "CAD", status: "posted" },
      { id: "t-recent-2", ref: "T-2", date: "2026-12-09", time: "11:00", customer: "L. Wei", type: "Currency Exchange", inAmt: 500, inCcy: "CAD", status: "posted" },
      { id: "t-recent-3", ref: "T-3", date: "2026-12-09", time: "12:00", customer: "Not On File", type: "Currency Exchange", inAmt: 50, inCcy: "CAD", status: "posted" },
    );
    localStorage.setItem("cdos_rows_v1", JSON.stringify(rows));
  });
  await page.reload();
  await landOnDesktop(page);
  try {
  await page.keyboard.press("Control+k");
  const box = page.getByRole("dialog", { name: "Search this desk" });
  await expect(box.getByText("Recent customers", { exact: true })).toBeVisible();
  const names = await box.locator(".ls .r .tx b").allInnerTexts();
  /* Newest first, and only customers who are on file. */
  expect(names.slice(0, 2)).toEqual(["L. Wei", "R. Mensah"]);
  expect(names).not.toContain("Not On File");
  /* Typing takes over from the recent list. */
  await box.locator("input").fill("mensah");
  await expect(box.getByText("Recent customers", { exact: true })).toHaveCount(0);
  } finally {
    await takeOut(page);
  }
});

test("the summary row totals the deals it found the way the Ledger does", async ({ page }) => {
  test.skip(hasLedger, "with a real book the deals come from the ledger, not from this browser");
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  await page.evaluate(() => {
    const rows = JSON.parse(localStorage.getItem("cdos_rows_v1") || "[]");
    rows.push(
      { id: "t-recent-4", ref: "T-4", date: "2026-12-08", time: "10:00", customer: "Zyx Total", type: "Currency Exchange", inAmt: 1000, inCcy: "CAD", outAmt: 720, outCcy: "USD", status: "posted" },
      { id: "t-recent-5", ref: "T-5", date: "2026-12-09", time: "11:00", customer: "Zyx Total", type: "Currency Exchange", inAmt: 250.5, inCcy: "CAD", outAmt: 180, outCcy: "USD", status: "posted" },
    );
    localStorage.setItem("cdos_rows_v1", JSON.stringify(rows));
  });
  await page.reload();
  await landOnDesktop(page);
  try {
    const expected = await page.evaluate(() => {
      const rows = JSON.parse(localStorage.getItem("cdos_rows_v1") || "[]").filter((r: any) => r.customer === "Zyx Total");
      return (window as any).CDOS.sumDealHome(rows, "CAD").total;
    });
    await page.keyboard.press("Control+k");
    const box = page.getByRole("dialog", { name: "Search this desk" });
    await box.locator("input").fill("zyx");
    await expect(box.getByText("2 deals match", { exact: true })).toBeVisible();
    await expect(box.getByText(/^CAD [\d,.]+ paid in/)).toContainText(Number(expected).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
  } finally {
    await takeOut(page);
  }
});
