/* #810. When the server refuses to price a deal, the exchange form says
   why and stops showing Pending. The usual refusal is a rate board too
   old to price from (RATE_PUBLICATION_STALE). */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const require = createRequire(import.meta.url);

type LineFn = (err: { code?: string; message?: string; name?: string } | null) => string;

function loadLine(): LineFn {
  const win = { CDOS: {} as { Backend?: { quoteRefusalLine?: LineFn } } } as Record<string, unknown> & { CDOS: { Backend?: { quoteRefusalLine?: LineFn } } };
  win.window = win;
  /* The desk loads the ID-type catalogue before the backend; so does this. */
  win.CDOS_ID_TYPES = require("../../shared/id-document-types.js");
  const src = readFileSync(join(root, "os-src/cdos-backend.js"), "utf8");
  new Function("window", "document", "localStorage", src)(
    win,
    { addEventListener() {}, removeEventListener() {} },
    { getItem: () => null, setItem() {}, removeItem() {} },
  );
  const fn = win.CDOS.Backend?.quoteRefusalLine;
  if (!fn) throw new Error("quoteRefusalLine is not on the backend");
  return fn;
}

describe("the exchange form says why a deal can't be priced (#810)", () => {
  const line = loadLine();

  it("names a stale board, and who fixes it", () => {
    const text = line({ code: "RATE_PUBLICATION_STALE", message: "Rate publication is stale." });
    expect(text).toContain("too old to price a deal");
    expect(text).toContain("publishes new rates");
    expect(text).not.toMatch(/—|–/);
  });

  it("names a currency with no published rate", () => {
    expect(line({ code: "RATE_NOT_AVAILABLE" })).toContain("no published rate");
  });

  it("falls back to the server's own sentence, and says nothing for a cancelled request", () => {
    expect(line({ code: "SOMETHING_ELSE", message: "The ledger server rejected this request. Nothing was posted." }))
      .toBe("The ledger server rejected this request. Nothing was posted.");
    expect(line({})).toBe("The desk could not price this deal. Try again.");
    expect(line({ name: "AbortError" })).toBe("");
    expect(line(null)).toBe("");
  });

  it("keeps the refusal in the form instead of swallowing it", () => {
    const src = readFileSync(join(root, "os-src/cdos-txmodal.jsx"), "utf8");
    const preview = src.slice(src.indexOf("window.CDOS.Backend.previewQuote({"), src.indexOf("// cheque fee/hold from shared schedule"));
    expect(preview).toContain("quoteRefusalLine(err)");
    expect(preview).toContain("setPreviewError(line)");
    expect(preview).not.toContain(".catch(() => { if (!dead) setPreview(null); })");
    expect(src).toMatch(/const quotePending = [^;]*!previewError\)/);
    expect(src).toMatch(/const rateRefused = !!\(isExchange && previewError && !serverQuote\)/);
    expect(src).toContain('{rateRefused && <div data-testid="deal-rate-refused" role="alert"');
    expect(src).toContain("disabled={!canSave || serverBusy || quotePending || rateRefused}");
  });

  it("is in the built desk", () => {
    const built = readFileSync(join(root, "web/app/os.js"), "utf8");
    expect(built).toContain("quoteRefusalLine");
    expect(built).toContain("deal-rate-refused");
  });
});
