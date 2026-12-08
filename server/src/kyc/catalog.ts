/* KYC prices. Integer cents, CAD, no tax. The browser renders what
   GET /api/kyc/catalog returns. It does not keep a price of its own.

   A workflow item is available only when its env name is present and
   non-empty. Callers read that fact. They never read the value. */

export const CATALOG_VERSION = 1;
export const CURRENCY = "CAD" as const;

/** Basic, the counter scan. Pack credit is counted in these cents. */
export const BASIC_CENTS = 299;

export type SkuCode =
  | "in_person"
  | "basic"
  | "verified"
  | "verified_plus"
  | "company_verified"
  | "recheck"
  | "live_alerts";

export type FoldedFeature = {
  item: "passport_chip_nfc" | "device_ip_risk" | "proof_of_address";
  available: boolean;
};

export type IncludedProduct = {
  item: SkuCode;
  months: number;
};

export type CatalogItem = {
  code: SkuCode;
  name: string;
  listCents: number;
  currency: typeof CURRENCY;
  /** A shop can choose this in the picker. Automatic items are not chosen. */
  picked: boolean;
  /** Applied by the desk, not chosen from the picker. Company Verified only. */
  auto_applied: boolean;
  /** The client can be on this item only when the client is an entity. */
  entity_only: boolean;
  /** Didit workflow env name. Null does not call Didit. */
  workflowEnv: string | null;
  period: "check" | "month";
  /** What the price pays for. Screening is never in this list. */
  delivers: readonly string[];
  includes: readonly IncludedProduct[];
  /** Folded into Verified Plus. Each flag stays false until that check exists. */
  folded_in: readonly FoldedFeature[];
};

const FOLDED_OFF: readonly FoldedFeature[] = [
  { item: "passport_chip_nfc", available: false },
  { item: "device_ip_risk", available: false },
  { item: "proof_of_address", available: false },
];

const check = (
  code: SkuCode,
  name: string,
  listCents: number,
  extra: Partial<CatalogItem> = {},
): CatalogItem => ({
  code,
  name,
  listCents,
  currency: CURRENCY,
  picked: false,
  auto_applied: false,
  entity_only: false,
  workflowEnv: null,
  period: "check",
  delivers: [],
  includes: [],
  folded_in: [],
  ...extra,
});

/* Live alerts is one price. It is delivery, a history, news, and
   adverse media, not the screening.
   Compliance ruling, 8 Dec 2026: for a business-relationship or
   high-risk client the sanctions re-screen on every list change
   runs free, whatever the add-on state, and a match is raised in
   the app. Card wording comes later and must not say a client is
   unscreened without the add-on. Verified Plus includes 12 months.
   After that the price is 49 cents a month, and the shop can opt out. */
const LIVE_ALERTS_RULING = "compliance-2026-12-08-live-alerts";

export const LIVE_ALERTS_RULING_ID = LIVE_ALERTS_RULING;

export const ITEMS: readonly CatalogItem[] = [
  check("in_person", "Photo ID, in person", 0, { picked: true }),
  check("basic", "Basic", BASIC_CENTS, {
    picked: true,
    workflowEnv: "DIDIT_DOC_WORKFLOW_ID",
  }),
  check("verified", "Verified", 699, {
    picked: true,
    workflowEnv: "DIDIT_VERIFIED_WORKFLOW_ID",
  }),
  check("verified_plus", "Verified Plus", 1499, {
    picked: true,
    workflowEnv: "DIDIT_PLUS_WORKFLOW_ID",
    /* The 12 months is a label. Granting the months is PR 2.
       Expiry does not delete or downgrade the ID record. */
    includes: [{ item: "live_alerts", months: 12 }],
    folded_in: FOLDED_OFF,
  }),
  check("company_verified", "Company Verified", 1999, {
    auto_applied: true,
    entity_only: true,
    workflowEnv: "DIDIT_KYB_WORKFLOW_ID",
  }),
  check("recheck", "Re-check", 99),
  check("live_alerts", "Live alerts", 49, {
    period: "month",
    delivers: ["instant_phone", "per_client_history", "news_alerts", "adverse_media"],
  }),
];

const BY_CODE = new Map(ITEMS.map((item) => [item.code, item]));

export function catalogItem(code: string): CatalogItem | undefined {
  return BY_CODE.get(code as SkuCode);
}

/** True when the name is set to a non-empty string. The value is not returned. */
export function workflowEnvSet(env: NodeJS.ProcessEnv, name: string): boolean {
  const value = env[name];
  return typeof value === "string" && value.trim().length > 0;
}

/** Folded-in checks stay unavailable. No env turns them on in this PR. */
export function foldedAvailable(feature: FoldedFeature): boolean {
  return feature.available;
}

export function itemAvailable(item: CatalogItem, env: NodeJS.ProcessEnv = process.env): boolean {
  if (item.workflowEnv == null) return true;
  return workflowEnvSet(env, item.workflowEnv);
}

export type PackCode = "pack_1" | "pack_2" | "pack_3";

export type Pack = {
  code: PackCode;
  name: string;
  cashCents: number;
  creditCents: number;
};

/* Credit is a cent balance, drawn down at each check's own list price.
   The bonus is extra Basic checks over the checks the cash would buy.
   Display is that ratio, not a savings percent. */
export const PACKS: readonly Pack[] = [
  { code: "pack_1", name: "Pack 1", cashCents: 29_900, creditCents: 32_890 },
  { code: "pack_2", name: "Pack 2", cashCents: 149_500, creditCents: 171_925 },
  { code: "pack_3", name: "Pack 3", cashCents: 299_000, creditCents: 358_800 },
];

const BY_PACK = new Map(PACKS.map((pack) => [pack.code, pack]));

export function packByCode(code: string): Pack | undefined {
  return BY_PACK.get(code as PackCode);
}

export type PackBonus = {
  paidChecks: number;
  creditChecks: number;
  bonusChecks: number;
  bonusBps: number;
  bonusDisplay: string;
};

export function packBonus(pack: Pack): PackBonus {
  if (pack.cashCents % BASIC_CENTS !== 0 || pack.creditCents % BASIC_CENTS !== 0) {
    throw new Error("Pack credit is not a whole number of Basic checks.");
  }
  const paidChecks = pack.cashCents / BASIC_CENTS;
  const creditChecks = pack.creditCents / BASIC_CENTS;
  const bonusChecks = creditChecks - paidChecks;
  if (bonusChecks < 0 || paidChecks < 1) throw new Error("Pack bonus is negative.");
  const scaled = bonusChecks * 10_000;
  if (scaled % paidChecks !== 0) throw new Error("Pack bonus is not an exact basis-point ratio.");
  const bonusBps = scaled / paidChecks;
  if (bonusBps % 100 !== 0) throw new Error("Pack bonus is not a whole percent.");
  return {
    paidChecks,
    creditChecks,
    bonusChecks,
    bonusBps,
    bonusDisplay: `+${bonusBps / 100}% free`,
  };
}

const MIX_CODES = [
  "basic",
  "verified",
  "verified_plus",
  "company_verified",
  "recheck",
  "live_alerts",
] as const;

export type MixCode = (typeof MIX_CODES)[number];
export type ExampleMix = Record<MixCode, number>;

/** Whole checks, or whole Live alerts months, that a cent balance can buy at list price. */
export function wholeChecksForBalance(cents: number): ExampleMix {
  if (!Number.isInteger(cents) || cents < 0) throw new Error("Balance is not a whole number of cents.");
  const mix = {} as ExampleMix;
  for (const code of MIX_CODES) {
    const price = catalogItem(code)!.listCents;
    mix[code] = price === 0 ? 0 : Math.floor(cents / price);
  }
  return mix;
}

export type CatalogViewItem = CatalogItem & { available: boolean; ruling?: string };

export type CatalogView = {
  catalogVersion: number;
  currency: typeof CURRENCY;
  items: CatalogViewItem[];
  packs: Array<Pack & PackBonus & { forSale: true; exampleMix: ExampleMix }>;
};

export function catalogView(env: NodeJS.ProcessEnv = process.env): CatalogView {
  return {
    catalogVersion: CATALOG_VERSION,
    currency: CURRENCY,
    items: ITEMS.map((item) => ({
      ...item,
      available: itemAvailable(item, env),
      ...(item.period === "month" ? { ruling: LIVE_ALERTS_RULING } : {}),
    })),
    packs: PACKS.map((pack) => ({
      ...pack,
      ...packBonus(pack),
      forSale: true as const,
      exampleMix: wholeChecksForBalance(pack.creditCents),
    })),
  };
}
