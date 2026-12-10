/* The board field shows at least four significant figures. IDR at
   0.0000857 reads 0.00008570. A normal US dollar rate stays at four
   decimals. The full rate is what posts. */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { boardRateFace, quoteDirectionLine } = createRequire(import.meta.url)("../../os-src/board-rate-face.js") as {
  boardRateFace: (text: unknown) => string;
  quoteDirectionLine: (from: string, to: string, inputAmount: string, outputAmount: string, home: string) => string;
};

describe("board rate face", () => {
  it("keeps four decimals for a US dollar rate", () => {
    expect(boardRateFace("0.72077847")).toBe("0.7208");
    expect(boardRateFace("1.3848")).toBe("1.3848");
  });

  it("keeps four significant figures for an Indonesian rupiah rate", () => {
    expect(boardRateFace("0.0000857")).toBe("0.00008570");
  });

  it("says 1 foreign = x home for IDR and USD, in both directions", () => {
    expect(quoteDirectionLine("CAD", "IDR", "1000.00", "11668611.44", "CAD")).toBe("1 IDR = 0.00008570 CAD");
    expect(quoteDirectionLine("IDR", "CAD", "11668611.44", "1000.00", "CAD")).toBe("1 IDR = 0.00008570 CAD");
    expect(quoteDirectionLine("CAD", "USD", "1000.00", "722.10", "CAD")).toBe("1 USD = 1.3848 CAD");
    expect(quoteDirectionLine("USD", "CAD", "722.10", "1000.00", "CAD")).toBe("1 USD = 1.3848 CAD");
    expect(quoteDirectionLine("CAD", "IDR", "1000.00", "11668611.44", "CAD")).not.toBe("1 CAD = 0.000086 IDR");
  });

  it("leaves an unavailable rate alone", () => {
    expect(boardRateFace("Rate unavailable")).toBe("Rate unavailable");
    expect(boardRateFace("")).toBe("");
  });
});
