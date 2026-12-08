/* Catalog prices, pack credit, the re-check offer, and Live alerts.
   No database. Env values are not printed. */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { createDb } from "../src/db/index.js";
import {
  CATALOG_VERSION,
  ITEMS,
  catalogItem,
  catalogView,
  foldedAvailable,
  itemAvailable,
  packBonus,
  packByCode,
  wholeChecksForBalance,
} from "../src/kyc/catalog.js";
import { namesAPrice } from "../src/kyc/routes.js";
import { chargesRecorded, splitAgainstBalance } from "../src/kyc/money.js";
import {
  COUNTER_INSPECT_VERSION,
  NOT_SCREENED,
  PLUS_LABEL_EFFECT,
  addCalendarMonths,
  counterScanReady,
  liveAlertsListCents,
  liveAlertsPeriodAllowed,
  mayWriteNewsHistory,
  onListChange,
  plusIncludedMonths,
  plusLabelForBranch,
  plusLabelUntil,
  recheckDecision,
  requiredRescreen,
  type TierFlags,
} from "../src/kyc/policy.js";

const present = {
  DIDIT_DOC_WORKFLOW_ID: "wf-present-token",
  DIDIT_VERIFIED_WORKFLOW_ID: "wf-present-token",
  DIDIT_PLUS_WORKFLOW_ID: "wf-present-token",
  DIDIT_KYB_WORKFLOW_ID: "wf-present-token",
} as NodeJS.ProcessEnv;

describe("KYC catalog", () => {
  it("prices every SKU in CAD cents", () => {
    expect(CATALOG_VERSION).toBe(1);
    expect(catalogItem("in_person")!.listCents).toBe(0);
    expect(catalogItem("basic")!.listCents).toBe(299);
    expect(catalogItem("verified")!.listCents).toBe(699);
    expect(catalogItem("verified_plus")!.listCents).toBe(1499);
    expect(catalogItem("company_verified")!.listCents).toBe(1999);
    expect(catalogItem("recheck")!.listCents).toBe(99);
    expect(catalogItem("live_alerts")).toMatchObject({ name: "Live alerts", listCents: 79, period: "month" });
    expect(ITEMS.filter((item) => item.period === "month").map((item) => item.code)).toEqual(["live_alerts"]);
    for (const item of ITEMS) expect(item.currency).toBe("CAD");
  });

  it("keeps Company Verified automatic and entity-only, and unavailable until the adapter wires it", () => {
    const company = catalogItem("company_verified")!;
    expect(company.auto_applied).toBe(true);
    expect(company.entity_only).toBe(true);
    expect(company.picked).toBe(false);
    expect(itemAvailable(company, {})).toBe(false);
    expect(itemAvailable(company, present)).toBe(false);
    expect(ITEMS.filter((item) => item.auto_applied).map((item) => item.code)).toEqual(["company_verified"]);
  });

  it("lists Plus's included news alerts and leaves the folded checks unavailable", () => {
    const plus = catalogItem("verified_plus")!;
    expect(plus.includes).toEqual([{ item: "live_alerts", months: 12 }]);
    expect(plusIncludedMonths()).toBe(12);
    expect(plus.folded_in).toEqual([
      { item: "passport_chip_nfc", available: false },
      { item: "device_ip_risk", available: false },
      { item: "proof_of_address", available: false },
    ]);
    expect(plus.folded_in.map((feature) => foldedAvailable(feature))).toEqual([false, false, false]);
    const view = catalogView(present);
    const shown = view.items.find((item) => item.code === "verified_plus")!;
    expect(shown.available).toBe(false);
    expect(shown).not.toHaveProperty("workflowEnv");
    expect(shown.folded_in.every((feature) => feature.available === false)).toBe(true);
    expect(JSON.stringify(view)).not.toContain("wf-present-token");
    expect(JSON.stringify(view)).not.toContain("savingsPercent");
    expect(JSON.stringify(view)).not.toContain("6.99");
    expect(JSON.stringify(view)).not.toContain("14.99");
    expect(JSON.stringify(view)).not.toContain("19.99");
    expect(JSON.stringify(view).toLowerCase()).not.toContain("unscreened");
  });

  it("marks a tier available only when the adapter confirms the workflow", () => {
    const docId = "11111111-1111-4111-8111-111111111111";
    expect(itemAvailable(catalogItem("basic")!, {})).toBe(false);
    expect(itemAvailable(catalogItem("basic")!, { DIDIT_DOC_WORKFLOW_ID: "wf-present-token" })).toBe(false);
    expect(itemAvailable(catalogItem("basic")!, { DIDIT_DOC_WORKFLOW_ID: docId })).toBe(true);
    expect(itemAvailable(catalogItem("verified")!, present)).toBe(false);
    expect(itemAvailable(catalogItem("verified_plus")!, present)).toBe(false);
    expect(itemAvailable(catalogItem("company_verified")!, present)).toBe(false);
    expect(itemAvailable(catalogItem("in_person")!, {})).toBe(true);
    expect(itemAvailable(catalogItem("recheck")!, {})).toBe(true);
    expect(JSON.stringify(catalogView({ DIDIT_DOC_WORKFLOW_ID: docId }))).not.toContain("DIDIT_");
  });

  it("prices the three packs in cents and shows the bonus as free checks", () => {
    expect(packByCode("pack_1")).toMatchObject({ name: "Pack 1", cashCents: 29_900, creditCents: 32_890 });
    expect(packByCode("pack_2")).toMatchObject({ name: "Pack 2", cashCents: 149_500, creditCents: 171_925 });
    expect(packByCode("pack_3")).toMatchObject({ name: "Pack 3", cashCents: 299_000, creditCents: 358_800 });
    expect(packBonus(packByCode("pack_1")!)).toMatchObject({ paidChecks: 100, creditChecks: 110, bonusBps: 1000, bonusDisplay: "+10% free" });
    expect(packBonus(packByCode("pack_2")!)).toMatchObject({ paidChecks: 500, creditChecks: 575, bonusBps: 1500, bonusDisplay: "+15% free" });
    expect(packBonus(packByCode("pack_3")!)).toMatchObject({ paidChecks: 1000, creditChecks: 1200, bonusBps: 2000, bonusDisplay: "+20% free" });
    expect(packBonus(packByCode("pack_1")!)).not.toHaveProperty("savingsPercent");
  });

  it("counts whole checks a balance can buy, including a balance that is not a pack", () => {
    expect(wholeChecksForBalance(32_890)).toMatchObject({ basic: 110, verified: 47, verified_plus: 21, company_verified: 16 });
    expect(wholeChecksForBalance(171_925)).toMatchObject({ basic: 575, verified: 245, verified_plus: 114, company_verified: 86 });
    expect(wholeChecksForBalance(358_800)).toMatchObject({ basic: 1200, verified: 513, verified_plus: 239, company_verified: 179 });
    expect(wholeChecksForBalance(1_000)).toMatchObject({ basic: 3, verified: 1, verified_plus: 0, company_verified: 0 });
    expect(catalogView({}).packs.map((pack) => pack.exampleMix.basic)).toEqual([110, 575, 1200]);
  });

  it("draws the balance down at each list price, then bills the rest per check", () => {
    for (const price of [299, 699, 1499, 1999, 99, 79]) {
      expect(splitAgainstBalance(price, 40)).toEqual({ packCents: 40, chargedCents: price - 40, funding: "split" });
      expect(splitAgainstBalance(price, price)).toEqual({ packCents: price, chargedCents: 0, funding: "pack_pool" });
      expect(splitAgainstBalance(price, 0)).toEqual({ packCents: 0, chargedCents: price, funding: "recorded" });
      expect(splitAgainstBalance(price, price + 10).chargedCents).toBe(0);
    }
  });

  it("records charges for a test shop and for staging, and not for a real shop", () => {
    expect(chargesRecorded(true, {})).toBe(true);
    expect(chargesRecorded(false, {})).toBe(false);
    expect(chargesRecorded(false, { STAGING: "1", RENDER_EXTERNAL_HOSTNAME: "currencydesk-staging.onrender.com" })).toBe(true);
    expect(chargesRecorded(false, { STAGING: "1", RENDER_EXTERNAL_HOSTNAME: "www.currencydeskos.com" })).toBe(false);
  });

  it("rejects a client price", () => {
    expect(namesAPrice({ price: 299 })).toBe(true);
    expect(namesAPrice({ amount: 1 })).toBe(true);
    expect(namesAPrice({ discount: 0 })).toBe(true);
    expect(namesAPrice({ rate: 10 })).toBe(true);
    expect(namesAPrice({ total: 1 })).toBe(true);
    expect(namesAPrice({ pack: "pack_1", nested: { Price: 1 } })).toBe(true);
    expect(namesAPrice({ pack: "pack_1" })).toBe(false);
  });

  it("creates the money tables on the embedded database", async () => {
    process.env.PGLITE_MEMORY = "1";
    const previous = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const handle = await createDb();
    try {
      const found = await handle.db.execute(sql`SELECT to_regclass('kyc_charges') AS charges, to_regclass('kyc_pack_pool_ledger') AS pool`);
      const text = JSON.stringify(found);
      expect(text).toContain("kyc_charges");
      expect(text).toContain("kyc_pack_pool_ledger");
    } finally {
      await handle.close();
      if (previous) process.env.DATABASE_URL = previous;
    }
  });

  it("does not call Stripe or the KYC meter from this module", () => {
    const source = readdirSync(join(import.meta.dirname, "../src/kyc"))
      .filter((name) => name.endsWith(".ts"))
      .map((name) => readFileSync(join(import.meta.dirname, "../src/kyc", name), "utf8"))
      .join("\n");
    expect(source).not.toContain("reportKycUsage");
    expect(source).not.toContain("stripe");
  });
});

describe("Live alerts", () => {
  const eligible: TierFlags = {
    businessRelationship: true,
    highRisk: false,
    newsOptIn: false,
    liveAlertsEnabled: true,
  };

  it("does not write a news history without opt-in and a source", () => {
    expect(mayWriteNewsHistory(false, "a-source")).toBe(false);
    expect(mayWriteNewsHistory(true, null)).toBe(false);
    expect(mayWriteNewsHistory(true, "  ")).toBe(false);
    expect(mayWriteNewsHistory(true, "a-source")).toBe(true);
  });

  it("records a Live alerts month only for this month or the previous one", () => {
    expect(liveAlertsPeriodAllowed("2026-12", "2026-12-08")).toBe(true);
    expect(liveAlertsPeriodAllowed("2026-11", "2026-12-08")).toBe(true);
    expect(liveAlertsPeriodAllowed("2026-10", "2026-12-08")).toBe(false);
  });

  it("is one 79 cent price when the client has opted in", () => {
    expect(liveAlertsListCents(eligible)).toBe(79);
    expect(liveAlertsListCents({ ...eligible, liveAlertsEnabled: false })).toBeNull();
    expect(liveAlertsListCents({ ...eligible, businessRelationship: false })).toBeNull();
    expect(liveAlertsListCents({ ...eligible, businessRelationship: false, highRisk: true })).toBe(79);
    expect(catalogItem("live_alerts")!.delivers).toEqual(["instant_phone", "per_client_history"]);
  });

  it("keeps the required re-screen when the add-on is declined", async () => {
    const off: TierFlags = { ...eligible, liveAlertsEnabled: false };
    expect(requiredRescreen(off)).toEqual({ runs: true, chargedCents: 0, canDecline: false });
    expect(requiredRescreen(eligible).canDecline).toBe(false);
    let calls = 0;
    const plan = await onListChange(off, async () => {
      calls += 1;
      return { matched: true };
    });
    expect(calls).toBe(1);
    expect(plan).toEqual({
      rescreenRan: true,
      matchRaisedInApp: true,
      phoneInstant: false,
      storedInHistory: false,
      newsDelivered: false,
      chargedCents: 0,
    });
  });

  it("changes delivery and history only", async () => {
    const on = await onListChange(eligible, async () => ({ matched: true }));
    expect(on.phoneInstant).toBe(true);
    expect(on.storedInHistory).toBe(true);
    expect(on.newsDelivered).toBe(false);
    expect(on.matchRaisedInApp).toBe(true);
    expect(on.chargedCents).toBe(0);
    const clear = await onListChange(eligible, async () => ({ matched: false }));
    expect(clear.matchRaisedInApp).toBe(false);
    expect(clear.storedInHistory).toBe(false);
    expect(clear.rescreenRan).toBe(true);
  });

  it("describes delivery, not the screening", () => {
    const item = catalogItem("live_alerts")!;
    expect(item.delivers).toEqual(["instant_phone", "per_client_history"]);
    expect(item.delivers.join(" ")).not.toMatch(/screen|news|adverse/i);
    expect(item.listCents).toBe(79);
    expect(item.name).toBe("Live alerts");
  });
});

describe("re-check and the Plus label", () => {
  const base = {
    earlierRecordOn: "2025-01-15",
    today: "2026-01-15",
    samePerson: true,
    detailsUnchanged: true,
    noDoubts: true,
    nameChanged: false,
    earlierIdExpired: false,
  };

  it("offers the paid re-check inside 12 months and still allows reuse after that", () => {
    expect(recheckDecision(base)).toMatchObject({ paidRecheckOffered: true, reusePermitted: true, blocksDeal: false, requiresNewCheck: false });
    const later = recheckDecision({ ...base, today: "2026-01-16" });
    expect(later.paidRecheckOffered).toBe(false);
    expect(later.reusePermitted).toBe(true);
    expect(later.blocksDeal).toBe(false);
  });

  it("does not offer a re-check without a record, a confirmation, or the same name", () => {
    expect(recheckDecision({ ...base, earlierRecordOn: null })).toMatchObject({ paidRecheckOffered: false, reusePermitted: false, blocksDeal: false });
    expect(recheckDecision({ ...base, noDoubts: false })).toMatchObject({ paidRecheckOffered: false, reusePermitted: false, blocksDeal: false });
    expect(recheckDecision({ ...base, samePerson: false }).reusePermitted).toBe(false);
    expect(recheckDecision({ ...base, nameChanged: true })).toMatchObject({
      paidRecheckOffered: false, reusePermitted: false, blocksDeal: false, requiresNewCheck: true,
    });
  });

  it("does not treat an expired earlier ID as a reason to refuse reuse", () => {
    const expired = recheckDecision({ ...base, earlierIdExpired: true, today: "2027-06-01" });
    expect(expired.reusePermitted).toBe(true);
    expect(expired.blocksDeal).toBe(false);
    expect(expired.requiresNewCheck).toBe(false);
  });

  it("clamps the Plus label and does not let it downgrade a record", () => {
    expect(plusLabelUntil("2026-01-31")).toBe("2027-01-31");
    expect(addCalendarMonths("2028-02-29", 12)).toBe("2029-02-28");
    const instant = new Date("2026-02-01T04:30:00.000Z");
    expect(plusLabelForBranch(instant, "America/Toronto")).toBe("2027-01-31");
    expect(plusLabelForBranch(instant, "Asia/Jerusalem")).toBe("2027-02-01");
    expect(PLUS_LABEL_EFFECT).toEqual({
      deletesRecord: false,
      downgradesRecord: false,
      hidesRecord: false,
      forcesPaidRecheck: false,
    });
  });
});

describe("counter scan record", () => {
  const ready = {
    addressLine: "1 King St",
    occupation: "Teller",
    dateOfBirth: "1990-01-02",
    idNumberPresent: true,
    expiryDate: "2030-01-01",
    attestationVersion: COUNTER_INSPECT_VERSION,
    sanctionsRun: false,
  };

  it("is not complete without the record fields and the inspection attestation", () => {
    expect(counterScanReady(ready).ready).toBe(true);
    expect(counterScanReady(ready).sanctionsLine).toBe(NOT_SCREENED);
    expect(counterScanReady({ ...ready, sanctionsRun: true }).sanctionsLine).toBeNull();
    for (const [key, value] of [
      ["addressLine", ""],
      ["occupation", null],
      ["dateOfBirth", null],
      ["idNumberPresent", false],
      ["expiryDate", null],
      ["attestationVersion", "face-match-v1"],
    ] as const) {
      const facts = { ...ready, [key]: value };
      expect(counterScanReady(facts).ready, key).toBe(false);
    }
  });
});
