/* The desk is a desktop. Windows open large, overlap, sit behind each
   other and may hang over an edge. Two things never happen: a title bar
   is never out of reach, and a window is never too small to use.

   Every box here is read from the window's own left, top, width and
   height, not from its painted rectangle. A window opens with a short
   scale animation, and a painted rectangle read during it is a pixel or
   two off.

   What this file is the regression for (all measured on the live build
   of 26 Nov before the fix):
   - on a 1920 by 1080 screen the Ledger opened over 35% of the desk and
     Clients over 24%;
   - a window dragged past the corner left the desk whole, and opening
     the app again did not bring it back;
   - the left edge dragged past the desk's left side grew the window to
     the right;
   - there was no handle on the top edge or the top corners;
   - a window tiled to the left half was no longer half after the
     browser changed size;
   - a full-size window could not be moved at all.
*/
import { test, expect, signInAtDesk, type Page } from "./fixtures";

type Box = { title: string; x: number; y: number; w: number; h: number };

const desk = (page: Page) =>
  page.evaluate(() => {
    const d = document.getElementById("desktop")!;
    const r = d.getBoundingClientRect();
    return { w: d.clientWidth, h: d.clientHeight, left: r.left, top: r.top };
  });

const boxes = (page: Page): Promise<Box[]> =>
  page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("#desktop .win")).map((el) => ({
      title: el.querySelector(".win-title")?.textContent ?? "",
      x: parseFloat(el.style.left),
      y: parseFloat(el.style.top),
      w: parseFloat(el.style.width),
      h: parseFloat(el.style.height),
    })),
  );

/* Close what is open, then open these apps in this order. The desk's own
   openApp is the door every dock icon uses. */
async function openOnly(page: Page, ...ids: string[]): Promise<void> {
  await page.evaluate(() => {
    document.querySelectorAll<HTMLElement>("#desktop .win .win-close").forEach((b) => b.click());
  });
  await expect(page.locator("#desktop .win")).toHaveCount(0);
  for (const [i, id] of ids.entries()) {
    await page.evaluate((app) => (window as any).CDOS.openApp(app), id);
    await expect(page.locator("#desktop .win.show")).toHaveCount(i + 1);
  }
  /* A window fades and scales in over a third of a second, and until it
     settles its bar is drawn a little lower than its stored top. Wait
     until the newest window is drawn where its box says it is, so a
     press worked out from the box lands on the bar. */
  await expect
    .poll(() =>
      page.evaluate(() => {
        const wins = document.querySelectorAll<HTMLElement>("#desktop .win");
        const w = wins[wins.length - 1];
        if (!w) return true;
        const d = document.getElementById("desktop")!.getBoundingClientRect();
        const r = w.getBoundingClientRect();
        return Math.abs(r.top - (d.top + parseFloat(w.style.top))) < 0.5 && Math.abs(r.left - (d.left + parseFloat(w.style.left))) < 0.5;
      }),
    )
    .toBe(true);
}

async function atTheDesk(page: Page, width: number, height: number): Promise<void> {
  await page.setViewportSize({ width, height });
  await signInAtDesk(page);
  /* The first-run tour card sits over the desk's corner. It is not what
     this file is about. */
  const skip = page.getByText("Skip", { exact: true });
  if (await skip.count()) await skip.first().click();
}

/* Press on a point of the desk, move in steps, release. */
async function pull(page: Page, from: { x: number; y: number }, to: { x: number; y: number }): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}

for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]] as const) {
  test(`a window opens large and whole on a ${width} by ${height} screen`, async ({ page }) => {
    await atTheDesk(page, width, height);
    const d = await desk(page);
    for (const app of ["ledger", "clients", "settings"]) {
      await openOnly(page, app);
      const [b] = await boxes(page);
      expect(b!.w * b!.h, `${app} covers most of the desk`).toBeGreaterThan(0.65 * d.w * d.h);
      expect(b!.x, `${app} left edge`).toBeGreaterThanOrEqual(0);
      expect(b!.y, `${app} top edge`).toBeGreaterThanOrEqual(0);
      expect(b!.x + b!.w, `${app} right edge`).toBeLessThanOrEqual(d.w);
      expect(b!.y + b!.h, `${app} bottom edge`).toBeLessThanOrEqual(d.h);
    }
  });
}

test("the calculator keeps its own size", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "calc");
  const [b] = await boxes(page);
  expect(b!.w).toBe(340);
});

test("each new window steps down and right, so the ones behind keep an edge to click", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "ledger", "rates", "compliance", "clients");
  const all = await boxes(page);
  expect(all).toHaveLength(4);
  for (let i = 1; i < all.length; i++) {
    expect(all[i]!.x, `${all[i]!.title} is right of ${all[i - 1]!.title}`).toBeGreaterThanOrEqual(all[i - 1]!.x + 10);
    expect(all[i]!.y, `${all[i]!.title} is below ${all[i - 1]!.title}`).toBeGreaterThanOrEqual(all[i - 1]!.y + 10);
  }
  /* Close the second and open another: it takes the step that was freed,
     it does not march further off. */
  await page.evaluate(() => {
    document.querySelectorAll<HTMLElement>("#desktop .win")[1]!.querySelector<HTMLElement>(".win-close")!.click();
  });
  await expect(page.locator("#desktop .win")).toHaveCount(3);
  await page.evaluate(() => (window as any).CDOS.openApp("reports"));
  await expect(page.locator("#desktop .win")).toHaveCount(4);
  const after = await boxes(page);
  expect(after[3]!.x).toBe(all[1]!.x);
});

test("a window dragged past the corner keeps its title bar in reach, and can be dragged back", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "clients");
  const d = await desk(page);
  let [b] = await boxes(page);
  const grab = { x: d.left + b!.x + b!.w / 2, y: d.top + b!.y + 10 };
  await pull(page, grab, { x: 1440 + 600, y: 900 + 500 });
  [b] = await boxes(page);
  /* It went as far as a window may go, and no further: 96 px of its bar
     still on the desk, and the bar's own height above the bottom edge. */
  expect(b!.x, "some of the bar is still on the desk").toBe(d.w - 96);
  expect(b!.y, "the bar is not under the desk's bottom edge").toBe(d.h - 40);
  /* Take the part of the bar that is still showing and bring it back. */
  await pull(page, { x: d.left + b!.x + 40, y: d.top + b!.y + 10 }, { x: 400, y: d.top + 60 });
  [b] = await boxes(page);
  expect(b!.x).toBeLessThan(400);
  expect(b!.y).toBeLessThan(100);
});

test("a window dragged up or left stays in reach too", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "clients");
  const d = await desk(page);
  let [b] = await boxes(page);
  await pull(page, { x: d.left + b!.x + b!.w / 2, y: d.top + b!.y + 10 }, { x: -900, y: -400 });
  [b] = await boxes(page);
  expect(b!.y, "the bar is not above the desk").toBe(0);
  expect(b!.x + b!.w, "some of the window is still on the desk").toBe(96);
});

test("a window parked over the corner is still in reach after the browser gets smaller", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "clients");
  /* The browser gets smaller while the window sits at the far corner. */
  const d = await desk(page);
  let [b] = await boxes(page);
  await pull(page, { x: d.left + b!.x + b!.w / 2, y: d.top + b!.y + 10 }, { x: 2400, y: 1500 });
  [b] = await boxes(page);
  expect(b!.x, "parked at the far corner").toBe(d.w - 96);
  await page.setViewportSize({ width: 1100, height: 700 });
  await page.evaluate(() => (window as any).CDOS.openApp("clients"));
  const small = await desk(page);
  [b] = await boxes(page);
  expect(b!.x).toBeLessThanOrEqual(small.w - 90);
  expect(b!.y).toBeLessThanOrEqual(small.h - 40);
});

test("the left edge resizes without moving the right edge", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "clients");
  const d = await desk(page);
  let [b] = await boxes(page);
  const right = b!.x + b!.w;
  const mid = d.top + b!.y + b!.h / 2;
  /* Past the desk's own left side: the window used to grow to the right. */
  await pull(page, { x: d.left + b!.x + 1, y: mid }, { x: -500, y: mid });
  [b] = await boxes(page);
  expect(b!.x + b!.w).toBe(right);
  expect(b!.x).toBe(0);
  /* And inward, down to the smallest usable window, never past it. */
  await pull(page, { x: d.left + 1, y: mid }, { x: d.left + right + 300, y: mid });
  [b] = await boxes(page);
  expect(b!.x + b!.w).toBe(right);
  expect(b!.w).toBe(320);
});

test("the top edge and a top corner resize the window", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "clients");
  const d = await desk(page);
  let [b] = await boxes(page);
  /* Bring the window down first so its top edge has room to move up. */
  await pull(page, { x: d.left + b!.x + b!.w / 2, y: d.top + b!.y + 12 }, { x: d.left + b!.x + b!.w / 2, y: d.top + b!.y + 112 });
  [b] = await boxes(page);
  const bottom = b!.y + b!.h;
  const top = b!.y;
  await pull(page, { x: d.left + b!.x + b!.w / 2, y: d.top + b!.y + 2 }, { x: d.left + b!.x + b!.w / 2, y: d.top + b!.y - 60 });
  [b] = await boxes(page);
  expect(b!.y, "the top edge went up").toBe(top - 62);
  expect(b!.y + b!.h, "the bottom edge stayed").toBe(bottom);
  /* The top right corner: narrower and shorter at once. The press is 6 px
     in from each edge, on the window's rounded corner and not in the gap
     outside it. */
  const right = b!.x + b!.w;
  await pull(page, { x: d.left + right - 6, y: d.top + b!.y + 6 }, { x: d.left + right - 206, y: d.top + b!.y + 56 });
  [b] = await boxes(page);
  expect(b!.x + b!.w).toBe(right - 200);
  expect(b!.y + b!.h).toBe(bottom);
  /* The corners do not cover the buttons beside them. */
  await page.locator("#desktop .win .win-bar").hover({ position: { x: 300, y: 12 } });
  await page.locator("#desktop .win .win-zoom").click();
  await expect(page.locator("#desktop .win")).toHaveClass(/\bmax\b/);
});

test("a window tiled to the left half stays half when the browser changes size", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "ledger");
  await page.locator("#desktop .win .win-bar").hover();
  await page.locator("#desktop .win .win-tile").click();
  await page.locator(".win-tile-menu .wt-btn", { hasText: "Left" }).click();
  let d = await desk(page);
  let [b] = await boxes(page);
  expect(b!.w).toBe(Math.floor(d.w / 2));
  await page.setViewportSize({ width: 1140, height: 760 });
  await expect.poll(async () => (await boxes(page))[0]!.w).toBe(570);
  d = await desk(page);
  [b] = await boxes(page);
  expect(b!.h).toBe(d.h);
  /* Moved by hand, it is an ordinary window again and keeps its size. */
  await pull(page, { x: d.left + b!.x + b!.w / 2, y: d.top + 10 }, { x: d.left + b!.x + b!.w / 2 + 80, y: d.top + 70 });
  await page.setViewportSize({ width: 1300, height: 800 });
  await page.waitForTimeout(200);
  [b] = await boxes(page);
  expect(b!.w).toBe(570);
});

test("a full-size window pulled by its bar comes off full size and follows the pointer", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "clients");
  const d = await desk(page);
  const [first] = await boxes(page);
  await page.locator("#desktop .win .win-bar").dblclick({ position: { x: 400, y: 12 } });
  await expect.poll(async () => (await boxes(page))[0]!.w).toBe(d.w);
  await pull(page, { x: d.left + 700, y: d.top + 12 }, { x: d.left + 700, y: d.top + 160 });
  const [b] = await boxes(page);
  expect(b!.w, "back to the size it had").toBe(first!.w);
  expect(b!.y).toBeGreaterThan(100);
  await expect(page.locator("#desktop .win")).not.toHaveClass(/\bmax\b/);
});

test("while a window is dragged, nothing under the pointer can take the drag", async ({ page }) => {
  await atTheDesk(page, 1440, 900);
  await openOnly(page, "clients");
  const d = await desk(page);
  const [b] = await boxes(page);
  await page.mouse.move(d.left + b!.x + b!.w / 2, d.top + b!.y + 10);
  await page.mouse.down();
  await page.mouse.move(d.left + b!.x + b!.w / 2 + 40, d.top + b!.y + 60, { steps: 3 });
  await expect(page.locator("#desktop .win")).toHaveClass(/dragging/);
  await expect(page.locator("body")).toHaveClass(/win-busy/);
  expect(await page.evaluate(() => getComputedStyle(document.querySelector("#desktop .win .win-body")!).pointerEvents)).toBe("none");
  await page.mouse.up();
  await expect(page.locator("body")).not.toHaveClass(/win-busy/);
  await expect(page.locator("#desktop .win")).not.toHaveClass(/dragging/);
});
