/* The Bank of Canada calendar, the late-rate choice, and the daily pull.
   No database. The default is option A until the owner answers. */
import { afterEach, describe, expect, it, vi } from "vitest";
import Decimal from "decimal.js";
import {
  bocPublicationTime,
  bocRateIsStale,
  bocSeriesDropped,
  msUntilDailyBocPull,
} from "../src/rates/boc-calendar.js";
import { applyLateBocPolicy, LATE_BOC_POLICY } from "../src/rates/boc-policy.js";
import { decideCanadaThreshold, virtualCurrencyLine } from "../src/ledger/canada-threshold.js";
import { bocSyncEnabled, fetchBocDailyRates, startBocTimers } from "../src/rates/boc.js";

const d = (v: string) => new Decimal(v);

describe("when a Bank of Canada rate is in effect", () => {
  it("counts a rate from 16:30 America/Toronto that day", () => {
    expect(bocPublicationTime("2026-12-07").toISOString()).toBe("2026-12-07T21:30:00.000Z");
    expect(bocPublicationTime("2026-07-02").toISOString()).toBe("2026-07-02T20:30:00.000Z");
  });

  it("does not treat a weekend, a holiday, or the Christmas gap as stale", () => {
    const morning = new Date("2026-12-29T15:00:00.000Z"); // 10:00 Toronto, the day after Boxing Day
    expect(bocRateIsStale("2026-12-24", morning)).toBe(false); // Thursday to Tuesday is 5 days
    expect(bocRateIsStale("2026-12-24", new Date("2026-12-26T15:00:00.000Z"))).toBe(false);
    expect(bocRateIsStale("2026-12-24", new Date("2026-12-28T15:00:00.000Z"))).toBe(false);
    expect(bocRateIsStale("2026-12-04", new Date("2026-12-07T15:00:00.000Z"))).toBe(false); // Friday to Monday
  });

  it("is stale at 6 or more calendar days", () => {
    const morning = new Date("2026-12-29T15:00:00.000Z");
    expect(bocRateIsStale("2026-12-23", morning)).toBe(true);
    expect(bocRateIsStale("2026-12-01", new Date("2026-12-08T15:00:00.000Z"))).toBe(true);
  });

  it("keeps the explicit dropped list and clears it when a new rate appears", () => {
    expect(bocSeriesDropped("RUB", "2026-04-30", "2026-12-07")).toBe(true);
    expect(bocSeriesDropped("SAR", "2026-04-30", "2026-12-07")).toBe(true);
    expect(bocSeriesDropped("VND", "2019-12-31", "2026-12-07")).toBe(true);
    expect(bocSeriesDropped("RUB", "2026-12-07", "2026-12-07")).toBe(false);
    expect(bocSeriesDropped("MYR", "2026-12-07", "2026-12-07")).toBe(false);
    expect(bocSeriesDropped("XXX", "2026-11-01", "2026-12-07")).toBe(true);
    expect(bocSeriesDropped("XXX", "2026-12-05", "2026-12-07")).toBe(false);
  });
});

describe("the late-rate choice", () => {
  const boc = { rate: d("1.4500"), rateDate: "2026-12-01", rateAt: null, late: true };
  const opts = { boardDate: "2026-12-08", at: new Date("2026-12-08T15:00:00.000Z") };

  it("defaults to the board mid", () => {
    expect(LATE_BOC_POLICY).toBe("board");
    const value = decideCanadaThreshold(d("1000"), "USD", boc, d("1.3720"), opts);
    expect(value.source).toBe("boc_late");
    expect(value.stale).toBe(true);
    expect(value.home!.toFixed(2)).toBe("1372.00");
    expect(value.idHome!.toFixed(2)).toBe("1372.00");
    expect(value.rateDate).toBe("2026-12-08");
    expect(value.bocDate).toBe("2026-12-01");
    expect(value.bocRate!.toFixed(4)).toBe("1.4500");
    expect(value.boardRate!.toFixed(4)).toBe("1.3720");
    expect(value.bocInEffect).toBe(false);
  });

  it("can keep the Bank of Canada rate and use the higher figure only for identification", () => {
    const higherBoard = decideCanadaThreshold(d("1000"), "USD", { ...boc, rate: d("1.3000") }, d("1.3720"), { ...opts, policy: "higher_for_id" });
    expect(higherBoard.home!.toFixed(2)).toBe("1300.00");
    expect(higherBoard.idHome!.toFixed(2)).toBe("1372.00");
    expect(higherBoard.rateDate).toBe("2026-12-01");
    expect(higherBoard.bocInEffect).toBe(true);
    const higherBank = applyLateBocPolicy({
      bocRate: d("1.4500"), bocDate: "2026-12-01", bocHome: d("1450.00"),
      boardRate: d("1.3720"), boardDate: "2026-12-08", boardHome: d("1372.00"),
    }, "higher_for_id");
    expect(higherBank.usedHome.toFixed(2)).toBe("1450.00");
    expect(higherBank.idHome.toFixed(2)).toBe("1450.00");
  });

  it("labels a dropped currency and does not call it stale", () => {
    const dropped = decideCanadaThreshold(d("1000"), "SAR", { rate: d("0.3600"), rateDate: "2026-04-30", rateAt: null, late: true, dropped: true }, d("0.3750"), opts);
    expect(dropped).toMatchObject({ source: "no_boc", stale: false, reason: "dropped", rateDate: "2026-12-08" });
    expect(dropped.home!.toFixed(2)).toBe("375.00");
    expect(dropped.bocDate).toBe("2026-04-30");
  });

  it("prices virtual currency at the shop's rate and never at the Bank", () => {
    const line = virtualCurrencyLine(d("2"), d("100"));
    expect(line.source).toBe("shop_vc_rate");
    expect(line.home!.toFixed(2)).toBe("200.00");
    expect(line.bocRate).toBeNull();
    expect(line.stale).toBe(false);
  });
});

describe("the pull", () => {
  afterEach(() => { vi.useRealTimers(); });

  it("stays off on live and runs only for staging or an explicit on", () => {
    expect(bocSyncEnabled({})).toBe(false);
    expect(bocSyncEnabled({ RATES_SYNC: "on" })).toBe(false);
    expect(bocSyncEnabled({ BOC_SYNC: "off" })).toBe(false);
    expect(bocSyncEnabled({ STAGING: "1" })).toBe(true);
    expect(bocSyncEnabled({ STAGING: "1", RATES_SYNC: "off" })).toBe(true);
    expect(bocSyncEnabled({ STAGING: "1", BOC_SYNC: "off" })).toBe(false);
    expect(bocSyncEnabled({ BOC_SYNC: "on" })).toBe(true);
  });

  it("does not follow a redirect and reads a capped body", async () => {
    const seen: Array<RequestInit | undefined> = [];
    const payload = new TextEncoder().encode(JSON.stringify({ observations: [{ d: "2026-11-05", FXUSDCAD: { v: "1.2000" } }] }));
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      seen.push(init);
      let sent = false;
      return {
        ok: true,
        body: {
          getReader: () => ({
            read: async () => (sent ? { done: true, value: undefined } : (sent = true, { done: false, value: payload })),
            releaseLock: () => undefined,
            cancel: async () => undefined,
          }),
        },
      };
    });
    try {
      const pull = await fetchBocDailyRates();
      expect(seen[0]?.redirect).toBe("error");
      expect(seen[0]?.signal).toBeTruthy();
      expect(pull.rows).toEqual([{ rateDate: "2026-11-05", currency: "USD", cadPerUnit: "1.2000" }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("pulls at boot and again at the daily hour", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T15:00:00.000Z"));
    let calls = 0;
    const stop = startBocTimers(async () => { calls += 1; }, 48 * 60 * 60 * 1000);
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    await vi.advanceTimersByTimeAsync(msUntilDailyBocPull(new Date()));
    expect(calls).toBe(2);
    stop();
  });
});
