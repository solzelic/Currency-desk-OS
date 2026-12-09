/* The board field has to keep a small rate readable. IDR at
   0.0000857 was rounding to 0.0001, and an edit then started from
   that wrong face. A normal US dollar rate stays at four decimals. */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { boardRateFace } = createRequire(import.meta.url)("../../os-src/board-rate-face.js") as {
  boardRateFace: (text: unknown) => string;
};

describe("board rate face", () => {
  it("keeps four decimals for a US dollar rate", () => {
    expect(boardRateFace("0.72077847")).toBe("0.7208");
    expect(boardRateFace("1.3848")).toBe("1.3848");
  });

  it("keeps four significant figures for an Indonesian rupiah rate", () => {
    expect(boardRateFace("0.0000857")).toBe("0.00008570");
  });

  it("leaves an unavailable rate alone", () => {
    expect(boardRateFace("Rate unavailable")).toBe("Rate unavailable");
    expect(boardRateFace("")).toBe("");
  });
});
