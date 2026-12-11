/* CD-14: the server owns the deal fee. The server's copy of the rule.

   The new-deal screen used to work out the fee itself (os-src/rates-board.js
   feeFor) and the server took whatever it was sent. The server now prices
   the fee from the same settings (rates/deal-fee.ts). Two copies of one
   rule drift, so this file runs both on the same cases: the fee the screen
   would have shown is the fee the server charges. It also pins the
   discount policy and the fee-inclusive cash figure on a Canadian desk. */
import { createRequire } from "node:module";
import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import {
  FEE_APPROVER_ROLES,
  FEE_BELOW_LINE_MESSAGE,
  feeCheck,
  feeDiscountModeOf,
  feeDiscountPct,
  feeDiscountWarnPctOf,
  feeFor,
  pricingFeeOf,
} from "../src/rates/deal-fee.js";
import { cashWithFee } from "../src/ledger/service.js";
import { OVER_EVERY_LINE, type CanadaExchangeLines } from "../src/ledger/canada-threshold.js";

const require = createRequire(import.meta.url);
const browser = require("../../os-src/rates-board.js") as { feeFor: (s: unknown, amount: unknown) => number | null };

describe("the pricing fee", () => {
  const tiers = [{ over: 1000, fee: 5 }, { over: "5,000", fee: "9" }, { over: 250, fee: 3 }, { over: -1, fee: 1 }, { over: "", fee: 2 }, null, { over: 10000, fee: -4 }];
  const cases: [unknown, number][] = [
    [{ defaultFee: 3 }, 100],
    [{ defaultFee: "2.50" }, 100],
    [{ defaultFee: "" }, 100],
    [{ defaultFee: -1 }, 100],
    [{ defaultFee: 3, feeTiers: tiers }, 250],
    [{ defaultFee: 3, feeTiers: tiers }, 250.01],
    [{ defaultFee: 3, feeTiers: tiers }, 1000],
    [{ defaultFee: 3, feeTiers: tiers }, 1000.5],
    [{ defaultFee: 3, feeTiers: tiers }, 5000],
    [{ defaultFee: 3, feeTiers: tiers }, 5001],
    [{ defaultFee: 3, feeTiers: tiers }, 20000],
    [{ feeTiers: [{ over: 0, fee: 4 }] }, 0],
    [{ feeTiers: [{ over: 0, fee: 4 }] }, 0.01],
    [{ feeTiers: "nope" }, 10],
    [{}, 10],
    [null, 10],
  ];
  it.each(cases)("is the same on the server as on the screen (%j, %s)", (settings, amount) => {
    const screen = browser.feeFor(settings, amount);
    const server = feeFor(settings, amount);
    if (screen === null) expect(server).toBeNull();
    else expect(server!.toNumber()).toBe(screen);
  });
  it("is stored to the cent, 0.00 when the shop set none", () => {
    expect(pricingFeeOf({ defaultFee: 3 }, "200").toFixed(2)).toBe("3.00");
    expect(pricingFeeOf({}, "200").toFixed(2)).toBe("0.00");
    expect(pricingFeeOf({ defaultFee: "2.505" }, "200").toFixed(2)).toBe("2.51");
  });
});

describe("the fee discount policy", () => {
  it("warns past 50% by default, and the owner can move the line or ask for approval", () => {
    expect(feeDiscountWarnPctOf({}).toString()).toBe("50");
    expect(feeDiscountWarnPctOf({ feeDiscountWarnPct: "" }).toString()).toBe("50");
    expect(feeDiscountWarnPctOf({ feeDiscountWarnPct: -5 }).toString()).toBe("50");
    expect(feeDiscountWarnPctOf({ feeDiscountWarnPct: 20 }).toString()).toBe("20");
    expect(feeDiscountWarnPctOf({ feeDiscountWarnPct: 250 }).toString()).toBe("100");
    expect(feeDiscountModeOf({})).toBe("warn");
    expect(feeDiscountModeOf({ feeDiscountApproval: "approve" })).toBe("approve");
    expect(feeDiscountModeOf({ feeDiscountApproval: "anything" })).toBe("warn");
  });
  it("measures the cut against the pricing fee, exactly", () => {
    expect(feeDiscountPct("3.00", "1.00").toFixed(2)).toBe("66.67");
    expect(feeDiscountPct("3.00", "1.50").toFixed(2)).toBe("50.00");
    expect(feeDiscountPct("3.00", "4.00").toFixed(2)).toBe("0.00");
    expect(feeDiscountPct("0.00", "0.00").toFixed(2)).toBe("0.00");
  });
  it("asks only past the line; exactly at it posts", () => {
    expect(feeCheck({}, "3.00", "1.50")).toMatchObject({ needs: "none", changed: true, discountPct: "50.00" });
    expect(feeCheck({}, "3.00", "1.00")).toMatchObject({ needs: "warn", changed: true, pricingFee: "3.00", chargedFee: "1.00" });
    expect(feeCheck({ feeDiscountApproval: "approve" }, "3.00", "1.00")).toMatchObject({ needs: "approve", mode: "approve" });
    expect(feeCheck({}, "3.00", "3.00")).toMatchObject({ needs: "none", changed: false });
  });
  it("never asks when the fee is raised", () => {
    expect(feeCheck({ feeDiscountWarnPct: 0, feeDiscountApproval: "approve" }, "3.00", "30.00")).toMatchObject({ needs: "none", changed: true, discountPct: "0.00" });
    expect(feeCheck({ feeDiscountWarnPct: 0 }, "0.00", "5.00")).toMatchObject({ needs: "none", changed: true });
  });
  it("lets only a supervisor, a branch manager or an administrator approve", () => {
    expect([...FEE_APPROVER_ROLES].sort()).toEqual(["administrator", "branch_manager", "supervisor"]);
    for (const role of ["teller", "auditor", "compliance_officer"]) expect(FEE_APPROVER_ROLES as readonly string[]).not.toContain(role);
  });
  it("refuses a cut under a line in the owner's words", () => {
    expect(FEE_BELOW_LINE_MESSAGE).toBe("This fee cannot be changed. Ask a supervisor.");
  });
});

describe("the cash a customer hands over, on a Canadian desk", () => {
  const leg = (home: string | null) => ({ home: home === null ? null : new Decimal(home), idHome: home === null ? null : new Decimal(home) });
  const lines = (incoming: string | null, outgoing: string | null) => ({
    incoming: leg(incoming), outgoing: leg(outgoing),
    cashInHome: incoming === null ? null : new Decimal(incoming),
    idHome: incoming && outgoing ? Decimal.max(incoming, outgoing) : OVER_EVERY_LINE,
  }) as unknown as CanadaExchangeLines;

  it("adds the fee once, to the cash and to the leg handed over", () => {
    const got = cashWithFee(lines("2998.00", "2100.00"), new Decimal("2998.00"), new Decimal("3.00"));
    expect(got.cashHome.toFixed(2)).toBe("3001.00");
    expect(got.idHome.toFixed(2)).toBe("3001.00");
  });
  it("keeps the higher leg for identification when the payout is larger", () => {
    const got = cashWithFee(lines("1000.00", "1900.00"), new Decimal("1000.00"), new Decimal("3.00"));
    expect(got.cashHome.toFixed(2)).toBe("1003.00");
    expect(got.idHome.toFixed(2)).toBe("1900.00");
  });
  it("leaves a deal nobody could value over every line", () => {
    const got = cashWithFee(lines(null, "100.00"), new Decimal("100.00"), new Decimal("3.00"));
    expect(got.idHome.eq(OVER_EVERY_LINE)).toBe(true);
  });
  it("changes nothing on any other pack", () => {
    const got = cashWithFee(null, new Decimal("9998.00"), new Decimal("3.00"));
    expect(got.cashHome.toFixed(2)).toBe("9998.00");
    expect(got.idHome.toFixed(2)).toBe("9998.00");
  });
});
