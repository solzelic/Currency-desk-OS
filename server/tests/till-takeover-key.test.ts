/* A till takeover never replays an earlier takeover's answer (CD-52, #543).
   Two takeovers with the same counts send two keys. A retry after a failure,
   with the same counts, sends the same key. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

type RetryKey = { for: (payload: unknown) => string; done: () => void };

function backend(): { retryKey: () => RetryKey } {
  let n = 0;
  const window: Record<string, unknown> = {
    crypto: { randomUUID: () => `key-${(n += 1)}` },
  };
  const localStorage = { length: 0, key: () => null, getItem: () => null, setItem: () => undefined };
  window.localStorage = localStorage;
  const context: Record<string, unknown> = { localStorage, console, Set, Map, Date, JSON, Math, Number, String, Object, Array, Promise, RegExp, Error };
  /* In the browser the page's global is window; here the context is both. */
  Object.assign(context, window);
  context.window = context;
  context.self = context;
  /* The shell loads the shared ID catalogue before the backend; so does this. */
  for (const file of ["shared/id-document-types.js", "os-src/cdos-backend.js"]) {
    runInNewContext(readFileSync(resolve(__dirname, "../..", file), "utf8"), context);
  }
  return (context.CDOS as { Backend: { retryKey: () => RetryKey } }).Backend;
}

describe("till takeover keys", () => {
  const counts = { CAD: "1200.00", USD: "300.00" };

  it("sends a new key for a second takeover after a success", () => {
    const keys = backend().retryKey();
    const first = keys.for(counts);
    keys.done();
    const second = keys.for({ ...counts });
    expect(second).not.toBe(first);
  });

  it("sends the same key again when the same counts are retried after a failure", () => {
    const keys = backend().retryKey();
    const first = keys.for(counts);
    expect(keys.for({ ...counts })).toBe(first);
  });

  it("sends a new key when the counts change before the retry", () => {
    const keys = backend().retryKey();
    const first = keys.for(counts);
    expect(keys.for({ ...counts, USD: "301.00" })).not.toBe(first);
  });

  it("is what the till's takeover uses, in the source and the built desk", () => {
    for (const path of ["os-src/cdos-till.jsx", "web/app/os.js"]) {
      const text = readFileSync(resolve(__dirname, "../..", path), "utf8");
      expect(text, path).toContain("takeoverKeys.current.for(counts)");
      expect(text, path).toContain("takeoverKeys.current.done()");
      expect(text, path).not.toContain("('ho' + Date.now())");
    }
  });
});
