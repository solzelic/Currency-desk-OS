/* The board field shows at least four significant figures. IDR at
   0.0000857 reads 0.00008570. A normal US dollar rate stays at four
   decimals. The full rate is what posts. */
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
