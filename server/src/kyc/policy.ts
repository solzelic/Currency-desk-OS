/* Offer rules and the Plus label. Neither one blocks a deal.
   Detecting a business relationship or a high-risk client, and
   granting Plus's included Live alerts months, are PR 2. */

import { civilTodayInZone } from "../civil-date.js";
import { catalogItem } from "./catalog.js";

export type TierFlags = {
  businessRelationship: boolean;
  highRisk: boolean;
  /** Set only with a consent row. It does not change the 79 cent price. */
  newsOptIn: boolean;
  liveAlertsEnabled: boolean;
};

/** News history needs the opt-in and a real source. Neither is assumed. */
export function mayWriteNewsHistory(newsOptIn: boolean, source: string | null | undefined): boolean {
  return newsOptIn === true && typeof source === "string" && source.trim().length > 0;
}

/** The owner. Clearing a business-relationship or high-risk flag stops here. */
export function isComplianceOwner(role: string): boolean {
  return role === "administrator";
}

/** Live alerts months that can be recorded: this month and the previous one. */
export function liveAlertsPeriodAllowed(period: string, today: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return false;
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const current = today.slice(0, 7);
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const previous = `${prevYear}-${String(prevMonth).padStart(2, "0")}`;
  return period === current || period === previous;
}

export function liveAlertsEligible(flags: TierFlags): boolean {
  return flags.businessRelationship === true || flags.highRisk === true;
}

/** The one Live alerts price, or null when it is off or the client is not eligible.
    Opting in does not pick a second price. The shop does not send one. */
export function liveAlertsSku(flags: TierFlags): "live_alerts" | null {
  if (!flags.liveAlertsEnabled || !liveAlertsEligible(flags)) return null;
  return "live_alerts";
}

export function liveAlertsListCents(flags: TierFlags): number | null {
  const sku = liveAlertsSku(flags);
  return sku ? catalogItem(sku)!.listCents : null;
}

/** Required sanctions re-screen. Free, and there is no decline switch. */
export function requiredRescreen(flags: TierFlags): { runs: boolean; chargedCents: 0; canDecline: false } {
  if (!liveAlertsEligible(flags)) return { runs: false, chargedCents: 0, canDecline: false };
  return { runs: true, chargedCents: 0, canDecline: false };
}

export type ListChangePlan = {
  rescreenRan: boolean;
  matchRaisedInApp: boolean;
  phoneInstant: boolean;
  storedInHistory: boolean;
  newsDelivered: boolean;
  chargedCents: 0;
};

/** The add-on changes phone delivery, history, and news. The re-screen
    and the in-app match do not read the add-on. */
export async function onListChange(
  flags: TierFlags,
  rescreen: () => Promise<{ matched: boolean }>,
): Promise<ListChangePlan> {
  if (!requiredRescreen(flags).runs) {
    return {
      rescreenRan: false,
      matchRaisedInApp: false,
      phoneInstant: false,
      storedInHistory: false,
      newsDelivered: false,
      chargedCents: 0,
    };
  }
  const matched = (await rescreen()).matched === true;
  const sku = liveAlertsSku(flags);
  return {
    rescreenRan: true,
    matchRaisedInApp: matched,
    phoneInstant: matched && sku != null,
    storedInHistory: matched && sku != null,
    /* News is not written until the client has opted in and a source exists. */
    newsDelivered: false,
    chargedCents: 0,
  };
}

export function addCalendarMonths(civil: string, months: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(civil);
  if (!match || !Number.isInteger(months) || months < 0) throw new Error("Not a civil date.");
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) throw new Error("Not a civil date.");
  const index = month - 1 + months;
  const nextYear = year + Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  const nextDay = Math.min(day, lastDay);
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(nextDay).padStart(2, "0")}`;
}

/** Months named on Verified Plus. Applying them to a subscription is PR 2. */
export function plusIncludedMonths(): number {
  const plus = catalogItem("verified_plus");
  return plus?.includes.find((row) => row.item === "live_alerts")?.months ?? 0;
}

export function plusLabelUntil(verifiedOn: string): string {
  return addCalendarMonths(verifiedOn, plusIncludedMonths());
}

/** The label is not a retention rule and not a standing rule. */
export const PLUS_LABEL_EFFECT = {
  deletesRecord: false,
  downgradesRecord: false,
  hidesRecord: false,
  forcesPaidRecheck: false,
} as const;

/** Which civil day the label uses. The process zone is not consulted. */
export function plusLabelForBranch(verifiedAt: Date, timeZone: string): string {
  return plusLabelUntil(civilTodayInZone(verifiedAt, timeZone));
}

export type RecheckInput = {
  earlierRecordOn: string | null;
  today: string;
  samePerson: boolean;
  detailsUnchanged: boolean;
  noDoubts: boolean;
  nameChanged: boolean;
  earlierIdExpired: boolean;
};

export type RecheckDecision = {
  paidRecheckOffered: boolean;
  reusePermitted: boolean;
  blocksDeal: false;
  requiresNewCheck: boolean;
};

/** The 12 months decide only whether the $0.99 re-check is offered.
    Reuse of an earlier record is not blocked when the window has passed.
    An expired earlier ID is not, by itself, a reason to refuse reuse. */
export function recheckDecision(input: RecheckInput): RecheckDecision {
  const blocksDeal = false as const;
  if (!input.earlierRecordOn) {
    return { paidRecheckOffered: false, reusePermitted: false, blocksDeal, requiresNewCheck: false };
  }
  if (input.nameChanged) {
    return { paidRecheckOffered: false, reusePermitted: false, blocksDeal, requiresNewCheck: true };
  }
  const confirmed = input.samePerson === true && input.detailsUnchanged === true && input.noDoubts === true;
  if (!confirmed) {
    return { paidRecheckOffered: false, reusePermitted: false, blocksDeal, requiresNewCheck: false };
  }
  const offerUntil = addCalendarMonths(input.earlierRecordOn, 12);
  return {
    paidRecheckOffered: input.today <= offerUntil,
    reusePermitted: true,
    blocksDeal,
    requiresNewCheck: false,
  };
}

export const COUNTER_INSPECT_VERSION = "counter-inspect-v1";

/** Kept with the version. The counter screen that shows it is a later PR. */
export const COUNTER_INSPECT_STATEMENT =
  "The customer is in front of me. I compared their face with the photo on this ID and they are the same person. I inspected the original. It is authentic, valid, and not expired.";

export const NOT_SCREENED = "Not screened.";

export type CounterFacts = {
  addressLine: string | null;
  occupation: string | null;
  dateOfBirth: string | null;
  idNumberPresent: boolean;
  expiryDate: string | null;
  attestationVersion: string | null;
  sanctionsRun: boolean;
};

function filled(value: string | null): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/** Whether a counter scan may be treated as complete. The counter flow
    that writes these fields is left for the ID-check PR. */
export function counterScanReady(facts: CounterFacts): { ready: boolean; missing: string[]; sanctionsLine: string | null } {
  const missing: string[] = [];
  if (!filled(facts.addressLine)) missing.push("address");
  if (!filled(facts.occupation)) missing.push("occupation");
  if (!filled(facts.dateOfBirth)) missing.push("date_of_birth");
  if (facts.idNumberPresent !== true) missing.push("id_number");
  if (!filled(facts.expiryDate)) missing.push("expiry");
  if (facts.attestationVersion !== COUNTER_INSPECT_VERSION) missing.push("attestation");
  return {
    ready: missing.length === 0,
    missing,
    sanctionsLine: facts.sanctionsRun ? null : NOT_SCREENED,
  };
}
