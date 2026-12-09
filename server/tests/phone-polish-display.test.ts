/* Phone polish is display only. These strings are the wiring:
   the board field keeps the full rate, and a short face is only a label,
   sign-out and the template image do not change money,
   and the audit list uses plain words. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function src(path: string) {
  return readFileSync(new URL(path, import.meta.url), "utf8");
}

describe("phone polish display", () => {
  it("shows the board rate at four places and keeps the server rate until a hand edit", () => {
    const tx = src("../../os-src/cdos-txmodal.jsx");
    expect(tx).toContain("function boardRateFace");
    expect(tx).toContain("return window.CDOS.boardRateFace(text)");
    expect(src("../../os-src/board-rate-face.js")).toContain("Math.max(4, 3 - exp)");
    expect(tx).toContain("heldRateText || serverRateText || 'Rate unavailable'");
    expect(tx).toContain("className=\"cd-tx-rate-face\"");
    expect(tx).toContain("const sentRate = typedRate || heldRateText");
  });

  it("maps raw audit names and teller ids on the screen", () => {
    const mod = src("../../os-src/cdos-modules.jsx");
    expect(mod).toContain("'Auth staging enter': 'Signed in on staging'");
    expect(mod).toContain("'Idv didit result': 'ID check result'");
    expect(mod).toContain("function deskPerson");
    expect(src("../../os-src/cdos-ledger.jsx")).toContain("deskPerson");
  });

  it("does not ship an unrendered image address", () => {
    const site = src("../../design/site/CurrencyDesk Site.dc.html");
    expect(site.includes(' src="{{ p.src }}"')).toBe(false);
    expect(site).toContain('data-src="{{ p.src }}"');
    expect(site).toContain("liftLiveSrc");
  });

  it("confirms a posted deal, waits for the ledger, and keeps the quote bar off Back to desk", () => {
    const ledger = src("../../os-src/cdos-ledger.jsx");
    expect(ledger).toContain('data-testid="deal-posted"');
    expect(ledger).toContain("Posted · <span className=\"cd-posted-ref\">{postedNote}</span>");
    expect(ledger).toContain("setTimeout(() => setPostedNote(''), 4000)");
    expect(ledger).toContain("Opening…");
    expect(ledger).toContain("if (bookPending) { setPendingNew(true); return; }");
    const tx = src("../../os-src/cdos-txmodal.jsx");
    expect(tx).toContain("is-quoting");
    expect(tx).toContain("onDone(row.id, posted.transactionRef || row.ref)");
    const css = src("../../os-src/york-os.css");
    expect(css).toContain(".cd-tx-overlay.is-quoting .cd-tx-actions,");
    expect(css).toContain(".cd-tx-overlay.is-recording .cd-tx-actions { display: none !important; }");
  });

  it("stacks settings and lets wide tables scroll on a phone", () => {
    const css = src("../../os-src/york-os.css");
    expect(css).toContain(".settings-nav { width: 100% !important; max-width: none !important; max-height: none !important;");
    expect(css).toContain("Swipe sideways for more columns");
    expect(css).toContain(".phone-swipe-hint { display: block; }");
  });
});
