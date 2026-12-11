/* The avatar menu used to rename the screen. This walks that menu,
   proves the PIN refusals stay inside the dialog, and asks the ledger
   who posted the deal. */
import { test, expect, hasLedger, signInAtDesk } from "./fixtures";
import type { Browser, Page, TestInfo } from "@playwright/test";
import { screenshotPath } from "./screenshot-path";

test.skip(!hasLedger, "needs SEAM_DATABASE_URL. The embedded database has no ledger");

const NO_PIN = "A. Singh has no PIN yet. They need to choose their own PIN before switching in.";
const WEAK = "0000 is too easy to guess. Pick a different PIN.";
const LOCKED = "Too many wrong tries. This clears on its own in 5 minutes.";
const MUST_CHANGE = "S. Iqbal needs to choose their own PIN before switching in.";
const OWN_PIN = "4829";

async function visibleAccount(page: Page) {
  const button = page.locator(".mb-acct:visible");
  await expect(button).toBeVisible();
  return button;
}

/* The person at the desk proves who they are before the list of people
   shows: their own PIN, set here the way a person sets it. */
const MY_PIN = "3141";
async function ensureMyPin(page: Page) {
  const verify = await page.request.post("/api/staff/pin/verify", { data: { pin: MY_PIN } });
  if (verify.ok()) return;
  const set = await page.request.post("/api/staff/pin", { data: { pin: MY_PIN } });
  expect(set.ok(), await set.text()).toBe(true);
}

async function openSwitchList(page: Page) {
  await ensureMyPin(page);
  await (await visibleAccount(page)).click();
  await page.locator(".acct-menu:visible").getByRole("button", { name: "Switch person" }).click();
  await expect(page.getByText("Step 1 of 2 · your PIN", { exact: true })).toBeVisible();
  for (const digit of MY_PIN) await page.getByRole("button", { name: digit, exact: true }).click();
  const menu = page.locator(".acct-menu:visible");
  await expect(menu.getByText("Switch account", { exact: true })).toBeVisible();
  await menu.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  return menu;
}

async function shot(page: Page, name: string, testInfo: TestInfo) {
  await page.screenshot({ path: screenshotPath(testInfo, name) });
}

async function typePin(page: Page, digits: string) {
  for (const digit of digits) {
    await page.getByRole("button", { name: digit, exact: true }).click();
  }
}

async function openSinghPin(page: Page) {
  const menu = await openSwitchList(page);
  await menu.getByRole("button", { name: /A\. Singh/ }).click();
  await expect(page.getByText("Switch account", { exact: true })).toBeVisible();
}

async function chooseOwnPin(browser: Browser, staffId: string, pin: string) {
  const ctx = await browser.newContext();
  const login = await ctx.request.post("/api/auth/login", {
    data: { staffId, password: "yorkville", tenantId: "tnt-yorkfx" },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const set = await ctx.request.post("/api/staff/pin", { data: { pin } });
  expect(set.ok(), await set.text()).toBe(true);
  await ctx.close();
}

async function openIqbalPin(page: Page) {
  const menu = await openSwitchList(page);
  await menu.getByRole("button", { name: /S\. Iqbal/ }).click();
  await expect(page.getByText("Switch account", { exact: true })).toBeVisible();
}

test("switching from the avatar menu posts the deal as the next person", async ({ page, request, browser }, testInfo) => {
  const login = await request.post("/api/auth/login", {
    data: { staffId: "j.masri", password: "yorkville", tenantId: "tnt-yorkfx" },
  });
  expect(login.ok(), await login.text()).toBe(true);
  const till = await request.post("/api/desk/branches/br-yorkville/tills", {
    data: { tillId: "till-switch" },
  });
  const tillBody = await till.json();
  expect(till.ok(), JSON.stringify(tillBody)).toBe(true);
  const workspaceId = tillBody.workspaceId as string;

  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/app");
  await signInAtDesk(page, "m.costa");

  const menu = await openSwitchList(page);
  await shot(page, "menu-1280.png", testInfo);
  await menu.getByRole("button", { name: /A\. Singh/ }).click();
  await expect(page.getByText("Switch account", { exact: true })).toBeVisible();
  const cancel = page.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeVisible();
  const face = await cancel.evaluate((el) => ({
    family: (el as HTMLElement).style.fontFamily,
    size: (el as HTMLElement).style.fontSize,
  }));
  expect(face.size).toBe("15px");
  expect(face.family.toLowerCase()).not.toContain("space mono");
  expect(face.family).toMatch(/Archivo|f-display|system-ui/);
  await cancel.click();
  await expect(page.getByText("Switch account", { exact: true })).toBeHidden();

  await page.setViewportSize({ width: 390, height: 780 });
  await openSinghPin(page);
  await typePin(page, "1357");
  await expect(page.getByText(NO_PIN)).toBeVisible();
  await shot(page, "refusal-no-pin-390.png", testInfo);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await chooseOwnPin(browser, "a.singh", OWN_PIN);
  await openSinghPin(page);
  await typePin(page, "0000");
  await expect(page.getByText(WEAK)).toBeVisible();
  await shot(page, "refusal-0000-390.png", testInfo);
  await page.getByRole("button", { name: "Cancel", exact: true }).click();

  await page.setViewportSize({ width: 1280, height: 800 });
  await openSinghPin(page);
  await typePin(page, OWN_PIN);
  await expect.poll(async () => page.evaluate(async () => {
    const me = await fetch("/api/auth/me");
    if (!me.ok) return null;
    return (await me.json()).user?.id ?? null;
  })).toBe("a.singh");
  await expect(page.locator("#menubar .mb-acct-id b")).toHaveText("A. Singh");
  await page.waitForTimeout(1000);
  await expect(page.locator(".cdos-tour")).toHaveCount(0);
  await expect(page.getByText(/First run/)).toHaveCount(0);
  await shot(page, "desk-1280.png", testInfo);

  const booked = await page.evaluate(async (ws) => {
    const headers = { "content-type": "application/json", "x-workspace-id": ws };
    const opening = await fetch("/api/ledger/opening-balances", {
      method: "POST", headers, body: JSON.stringify({ balances: { CAD: "25000.00", USD: "8000.00" } }),
    });
    const session = await fetch("/api/ledger/till-sessions/open", { method: "POST", headers, body: "{}" });
    const sessionBody = await session.json().catch(() => ({}));
    const customer = await fetch("/api/ledger/customers", {
      method: "POST", headers,
      body: JSON.stringify({ name: "Switch customer", risk: "normal", idStatus: "verified" }),
    });
    const customerBody = await customer.json().catch(() => ({}));
    const quote = await fetch("/api/quotes", {
      method: "POST", headers,
      body: JSON.stringify({
        customerId: customerBody.customerId, from: "CAD", to: "USD",
        inputAmount: "200.00", feeCad: "4.00", direction: "customer_buy_foreign",
      }),
    });
    const quoteBody = await quote.json().catch(() => ({}));
    const posted = await fetch(`/api/quotes/${quoteBody.quoteId}/post`, {
      method: "POST", headers,
      body: JSON.stringify({
        idempotencyKey: "seam-staff-switch", purpose: "Personal travel", sourceOfFunds: "Employment income",
      }),
    });
    const list = await fetch("/api/ledger/transactions?limit=5", { headers: { "x-workspace-id": ws } });
    const listBody = await list.json().catch(() => ({}));
    return {
      opening: opening.status,
      session: session.status,
      openedBy: sessionBody.session?.openedBy ?? null,
      customer: customer.status,
      quote: quote.status,
      posted: posted.status,
      postedBody: posted.ok ? null : await posted.text(),
      actorId: listBody.transactions?.[0]?.actorId ?? null,
    };
  }, workspaceId);

  expect(booked.opening, JSON.stringify(booked)).toBe(201);
  expect(booked.session, JSON.stringify(booked)).toBe(201);
  expect(booked.posted, JSON.stringify(booked)).toBe(201);
  expect(booked.openedBy).toBe("tnt-yorkfx:a.singh");
  expect(booked.actorId).toBe("tnt-yorkfx:a.singh");

  await signInAtDesk(page, "m.costa");
  await page.setViewportSize({ width: 390, height: 780 });
  await openSinghPin(page);
  for (let i = 0; i < 4; i++) {
    await typePin(page, "1111");
    await expect(page.getByText("Incorrect PIN")).toBeVisible();
    await page.waitForTimeout(350);
  }
  await typePin(page, "1111");
  await expect(page.getByText(LOCKED)).toBeVisible();
  await expect(page.getByRole("button", { name: "OK", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Cancel", exact: true })).toHaveCount(0);
  await shot(page, "refusal-lockout-390.png", testInfo);
  await page.getByRole("button", { name: "OK", exact: true }).click();

  const issued = await request.post("/api/staff/s.iqbal/pin");
  expect(issued.ok(), await issued.text()).toBe(true);
  await page.setViewportSize({ width: 360, height: 780 });
  await openIqbalPin(page);
  await typePin(page, "1357");
  const must = page.getByText(MUST_CHANGE);
  await expect(must).toBeVisible();
  expect(await must.evaluate((el) => el.textContent || "")).toContain("S.\u00A0Iqbal");
  await shot(page, "must-change-360.png", testInfo);
  await page.setViewportSize({ width: 430, height: 780 });
  await shot(page, "must-change-430.png", testInfo);
});
