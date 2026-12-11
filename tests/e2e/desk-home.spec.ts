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
  const alertCards = home.locator('[data-home-card^="rpt:"], [data-home-card="rules"], [data-home-card^="str:"], [data-home-card^="id:"]');
  if (flagged) await expect(alertCards.first()).toBeVisible();
  else await expect(alertCards).toHaveCount(0);

  const cards = home.locator("[data-home-card]");
  if ((await cards.count()) === 0) {
    await expect(home.getByText("Nothing needs you right now.", { exact: true })).toBeVisible();
    return;
  }
  await cards.first().locator(".dhome-btn").click();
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

test("a card can be skipped for today and brought back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const setLock = (locked: boolean) =>
    page.evaluate((v) => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: v }) }).then((r) => r.status), locked);
  try {
    expect(await setLock(true)).toBe(200);
    await page.reload();
    await landOnDesktop(page);
    await clearTheDesk(page);
    const home = page.locator("[data-desk-home]");
    const card = home.locator('[data-home-card="rates"]');
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Skip for today" }).click();
    await expect(card).toHaveCount(0);
    await expect(home.getByText("1 skipped for today", { exact: false })).toBeVisible();
    /* Still skipped after a reload in the same tab. */
    await page.reload();
    await landOnDesktop(page);
    await clearTheDesk(page);
    await expect(home.locator('[data-home-card="rates"]')).toHaveCount(0);
    await home.getByRole("button", { name: "Undo" }).click();
    await expect(home.locator('[data-home-card="rates"]')).toBeVisible();
  } finally {
    await setLock(false);
  }
});

test("each kind of record becomes its own card, and a filing cannot be skipped", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const cards = await page.evaluate(() => {
    const build = (window as any).CDOS.buildHomeCards;
    return build({
      today: "2026-12-10", wireCode: "EFTR", largeCode: "LCTR",
      alertList: {
        rpt: [{ id: "R1", ref: "CD-1", customer: "R. Mensah", kind: "LCTR", agg: false, obligation: { id: "R1" } }, { id: "R2", ref: "CD-2", customer: "J. Santos", kind: "EFTR", agg: false, obligation: { id: "R2" } }],
        str: [{ customer: "O. Adeyemi", count: 2 }],
        kyc: [{ customer: "K. Darko", reason: "none" }],
      },
      jViol: [],
      clients: { "A. Boateng": { idExpiry: "2026-12-12" }, "L. Wei": { idExpiry: "2026-12-17" }, "Old Id": { idExpiry: "2026-12-01" }, "Far Off": { idExpiry: "2027-03-01" } },
      cheques: [{ ref: "CHQ-1", customer: "K. Darko", status: "returned", timeline: [{ status: "returned", ts: "2026-12-08 09:10" }] }, { ref: "CHQ-2", customer: "Long Ago", status: "returned", timeline: [{ status: "returned", ts: "2026-06-19 09:10" }] }, { ref: "CHQ-3", customer: "Fine", status: "cleared", timeline: [] }],
      dayClosed: false, ratesLocked: false,
      can: (id: string) => id !== "cheques",
    }).map((c: any) => ({ id: c.id, title: c.title, keep: !!c.keep, open: c.open || "app" }));
  });
  expect(cards.map((c: any) => c.id)).toEqual(["rpt:R1", "rpt:R2", "str:O. Adeyemi", "id:K. Darko", "idexp"]);
  expect(cards[0]).toMatchObject({ title: "File a large cash report", keep: true, open: "filing" });
  expect(cards[1]).toMatchObject({ title: "A transfer needs a report", keep: true });
  /* Compliance cannot be put off: structuring, ID needed and lapsing IDs stay. */
  expect(cards[2]).toMatchObject({ keep: true });
  expect(cards[3]).toMatchObject({ keep: true, open: "client" });
  expect(cards[4]).toMatchObject({ title: "2 client IDs expire this week", keep: true });
});

test("the bell lists what is routine, puts a row off until later, and brings it back", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const setLock = (locked: boolean) =>
    page.evaluate((v) => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: v }) }).then((r) => r.status), locked);
  try {
    expect(await setLock(true)).toBe(200);
    await page.reload();
    await landOnDesktop(page);
    const bell = page.getByRole("button", { name: "Notifications" });
    await expect(bell).toHaveAttribute("title", /thing(s)? waiting today/);
    await bell.click();
    const tray = page.locator("[data-today-tray]");
    await expect(tray).toBeVisible();
    const row = tray.locator('[data-tray-row="rates"]');
    await expect(row.getByText("Waiting", { exact: true })).toBeVisible();
    await row.locator(".tray-row-hd").click();
    await expect(row.getByText("Nobody can change the board until they are unlocked.", { exact: true })).toBeVisible();
    await row.getByRole("button", { name: "Later today" }).click();
    await expect(row.getByText("Later", { exact: true })).toBeVisible();
    await expect(row.getByText(/^Back at /)).toBeVisible();
    /* Put off in the tray is put off on Home too: one list, two views. */
    await tray.getByRole("button", { name: "Show as cards" }).click();
    await expect(tray).toHaveCount(0);
    const home = page.locator("[data-desk-home]");
    await expect(home).toBeVisible();
    await expect(home.locator('[data-home-card="rates"]')).toHaveCount(0);
    await bell.click();
    await tray.getByRole("button", { name: "Restore skipped" }).click();
    await expect(tray.locator('[data-tray-row="rates"]').getByText("Waiting", { exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tray).toHaveCount(0);
    await expect(home.locator('[data-home-card="rates"]')).toBeVisible();
  } finally {
    await setLock(false);
  }
});

test("a desktop lands on Home after sign-in, and a phone still opens the Ledger", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  /* The sign-in helper opens the Ledger for the specs that need it. A
     reload comes back through the same landing with nothing clicked. */
  await page.reload();
  await landOnDesktop(page, { stayOnHome: true });
  const home = page.locator("[data-desk-home]");
  await expect(home).toBeVisible();
  await expect(page.locator("#desktop .win.show")).toHaveCount(0);
  await expect(home.getByText(/^Good (morning|afternoon|evening), M\. Costa$/)).toBeVisible();

  await page.setViewportSize({ width: 390, height: 780 });
  await page.reload();
  await landOnDesktop(page, { stayOnHome: true });
  await expect(page.locator("#desktop .win.show").first()).toBeVisible();
  await expect(home).toBeHidden();
});

test("the morning intro plays the first time Home shows in a day, and not again", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "m.costa");
  /* Signing in already showed Home once. Forget that, so the next
     showing is the first of the day again. */
  await page.evaluate(() => sessionStorage.removeItem("cdos_home_seen"));
  await clearTheDesk(page);
  const home = page.locator("[data-desk-home]");
  await expect(home.locator("[data-home-intro]")).toHaveCount(1);
  await expect(home.locator("[data-home-intro] h1")).toContainText("Good");
  /* The intro takes no clicks: the desk under it stays live. */
  await expect(home.locator("[data-home-intro]")).toHaveCSS("pointer-events", "none");
  await page.reload();
  await landOnDesktop(page, { stayOnHome: true });
  await expect(home).toBeVisible();
  await expect(home.locator("[data-home-intro]")).toHaveCount(0);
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

test("cash under its reorder point, a stale board and a registration running out each become a card", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "j.masri");
  const cards = await page.evaluate(() => {
    const build = (window as any).CDOS.buildHomeCards;
    const day = Date.parse("2026-12-10T12:00:00Z");
    return build({
      today: "2026-12-10", alertList: { rpt: [], str: [], kyc: [] }, jViol: [], clients: {}, cheques: [],
      homeCcy: "CAD", floors: { USD: 5000, EUR: 2000, GBP: 0 },
      position: { byCode: { USD: { qty: 1200, vault: 1000, till: 200 }, EUR: { qty: 2500, vault: 2500, till: 0 }, GBP: { qty: 10, vault: 10, till: 0 } } },
      board: { publishedAt: day - 3 * 86400000 }, marketAt: day - 3600000, autoPublish: false, now: day, dayText: () => "Mon 7 Dec",
      msbExpiry: "2027-01-20", msbNumber: "M21-0098765", isOwner: true,
      can: () => true,
    }).map((c: any) => ({ id: c.id, title: c.title, keep: !!c.keep, ch: c.ch }));
  });
  expect(cards.map((c: any) => c.id)).toEqual(["float:USD", "board", "reg"]);
  expect(cards[0]).toMatchObject({ title: "USD is running low", ch: "bell" });
  expect(cards[1]).toMatchObject({ title: "The rate board is out of date", ch: "bell" });
  expect(cards[2]).toMatchObject({ title: "Renew your MSB registration", keep: true, ch: "alert" });
  /* Not the owner, auto-publish on, or a lock: those cards stay away. */
  const none = await page.evaluate(() => (window as any).CDOS.buildHomeCards({
    today: "2026-12-10", alertList: { rpt: [], str: [], kyc: [] }, jViol: [], clients: {}, cheques: [],
    board: { publishedAt: 1 }, marketAt: 2, autoPublish: true, now: 1e13, msbExpiry: "2026-12-20", isOwner: false, can: () => true,
  }).length);
  expect(none).toBe(0);
});

test("a quick decision in the bell's tray does the work, and the row stays struck through as done", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const setLock = (locked: boolean) =>
    page.evaluate((v) => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: v }) }).then((r) => r.status), locked);
  try {
    expect(await setLock(true)).toBe(200);
    await page.reload();
    await landOnDesktop(page);
    await page.getByRole("button", { name: "Notifications" }).click();
    const tray = page.locator("[data-today-tray]");
    await tray.locator('[data-tray-row="rates"] .tray-row-hd').click();
    const unlocked = page.waitForResponse((res) => res.url().includes("/api/rates/lock") && res.request().method() === "PUT");
    await tray.getByRole("button", { name: "Unlock rates", exact: true }).click();
    expect((await unlocked).ok()).toBeTruthy();
    const done = tray.locator("[data-tray-done]");
    await expect(done).toContainText("Rates unlocked.");
    await expect(done.getByText("Done", { exact: true })).toBeVisible();
    await expect(tray.locator('[data-tray-row="rates"]')).toHaveCount(0);
    await expect(page.locator("[data-rate-badge] .tk-word.a")).toHaveText("HOURLY");
  } finally {
    await setLock(false);
  }
});

test("a teller's tray has no quick decision for rates", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await signInAtDesk(page, "r.haddad");
  const setLock = (locked: boolean) =>
    page.evaluate((v) => fetch("/api/rates/lock", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locked: v }) }).then((r) => r.status), locked);
  expect(await setLock(true)).toBe(200);
  try {
    await signInAtDesk(page, "m.costa");
    await page.getByRole("button", { name: "Notifications" }).click();
    const tray = page.locator("[data-today-tray]");
    const row = tray.locator('[data-tray-row="rates"]');
    if (await row.count()) {
      await row.locator(".tray-row-hd").click();
      await expect(tray.getByRole("button", { name: "Unlock rates", exact: true })).toHaveCount(0);
    }
  } finally {
    await signInAtDesk(page, "r.haddad");
    await setLock(false);
  }
});
