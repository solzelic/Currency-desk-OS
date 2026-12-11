/* Calendar facts for the Bank of Canada's daily rate (CD-146, #631).

   A rate dated D is published at 16:30 America/Toronto on D. The Bank
   says "by 16:30", so a deal before that does not use D's rate.

   Stale means 6 or more calendar days from the rate date to the
   Toronto date of the deal. The longest ordinary gap in the Bank's
   own series is 5 days (Christmas and Boxing Day across a weekend),
   so a weekend or a holiday is not stale.

   RUB and SAR stopped after 2026-04-30. VND stopped after 2019-12-31.
   A later observation means the Bank resumed the series (MYR and THB
   came back in May 2026), and the dropped status clears. */
import { civilTodayInZone } from "../civil-date.js";

export const BOC_ZONE = "America/Toronto";
/** The Bank publishes the daily average by 16:30 ET. */
export const BOC_PUBLISH_HOUR = 16;
export const BOC_PUBLISH_MINUTE = 30;
/** Stale at 6 or more calendar days. 5 is still a normal holiday gap. */
export const BOC_STALE_DAYS = 6;
/** A series this far behind the newest date in the same pull was dropped. */
export const BOC_FEED_DROPPED_DAYS = 6;
/** The daily pull sits after the 16:30 publication. */
export const BOC_DAILY_PULL_HOUR = 17;

/** Last date the Bank published, inclusive. A later rate means it resumed. */
export const BOC_DROPPED_AFTER: Readonly<Record<string, string>> = {
  RUB: "2026-04-30",
  SAR: "2026-04-30",
  VND: "2019-12-31",
};

export function calendarDaysBetween(earlier: string, later: string): number {
  const utc = (iso: string) => {
    const [y, m, d] = iso.split("-").map(Number);
    return Date.UTC(y!, (m ?? 1) - 1, d ?? 1);
  };
  return Math.round((utc(later) - utc(earlier)) / 86_400_000);
}

function zoneOffsetMs(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
  let hour = pick("hour");
  if (hour === 24) hour = 0;
  const asUtc = Date.UTC(pick("year"), pick("month") - 1, pick("day"), hour, pick("minute"), pick("second"));
  return asUtc - at.getTime();
}

/** The UTC instant of a clock time on a calendar day in a zone. */
export function zonedInstant(isoDate: string, hour: number, minute: number, timeZone = BOC_ZONE): Date {
  const [y, m, d] = isoDate.split("-").map(Number);
  const wallAsUtc = Date.UTC(y!, (m ?? 1) - 1, d ?? 1, hour, minute, 0);
  const offset = zoneOffsetMs(new Date(wallAsUtc), timeZone);
  let utc = wallAsUtc - offset;
  const corrected = zoneOffsetMs(new Date(utc), timeZone);
  if (corrected !== offset) utc = wallAsUtc - corrected;
  return new Date(utc);
}

/** When the Bank's rate for `rateDate` counts as published. */
export function bocPublicationTime(rateDate: string): Date {
  return zonedInstant(rateDate, BOC_PUBLISH_HOUR, BOC_PUBLISH_MINUTE);
}

/** True when that publication is at or before the deal. */
export function bocRatePublishedBy(rateDate: string, dealTime: Date): boolean {
  return bocPublicationTime(rateDate).getTime() <= dealTime.getTime();
}

/** 6 or more calendar days from the rate date to the deal's Toronto date. */
export function bocRateIsStale(rateDate: string, dealTime: Date): boolean {
  const day = civilTodayInZone(dealTime, BOC_ZONE);
  return calendarDaysBetween(rateDate, day) >= BOC_STALE_DAYS;
}

/** The explicit list. A rate dated after the last published day clears it. */
export function bocExplicitlyDropped(currency: string, latestDate: string | null): boolean {
  const last = BOC_DROPPED_AFTER[currency.trim().toUpperCase()];
  if (!last) return false;
  if (!latestDate) return true;
  return latestDate <= last;
}

/** True when this series lags the newest date in the same pull. */
export function bocFeedDropped(latestDate: string, newestDate: string): boolean {
  return calendarDaysBetween(latestDate, newestDate) >= BOC_FEED_DROPPED_DAYS;
}

export function bocSeriesDropped(currency: string, latestDate: string, newestDate: string): boolean {
  return bocExplicitlyDropped(currency, latestDate) || bocFeedDropped(latestDate, newestDate);
}

/** Milliseconds until the next 17:00 America/Toronto. Always in (0, 24h]. */
export function msUntilDailyBocPull(now: Date = new Date()): number {
  const day = civilTodayInZone(now, BOC_ZONE);
  let at = zonedInstant(day, BOC_DAILY_PULL_HOUR, 0).getTime();
  if (at <= now.getTime()) at = zonedInstant(addDays(day, 1), BOC_DAILY_PULL_HOUR, 0).getTime();
  const wait = at - now.getTime();
  return wait > 0 ? wait : 24 * 60 * 60 * 1000;
}

function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}
