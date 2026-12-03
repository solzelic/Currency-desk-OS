/* Owner and platform-admin passwords (issue #860, NIST SP 800-63B).

   A shop owner is a staff row with role administrator. A platform admin
   is that role on tnt-platform, or any active platform_users row. Tellers
   and other desk roles are not covered: the same routes can tell them
   apart, and their existing minimum of 8 characters stays.

   The rule is decided here, on the server. A screen that still says
   "8 characters" does not set it.

   Length is counted in characters a person sees (NFC code points), so
   spaces and Unicode count. There is no required mix of letters, digits,
   or symbols, and passwordUpdatedAt is never read as an expiry.

   A new password is checked against a small obvious list and against
   the HIBP range API (k-anonymity: only the first five hex characters
   of the SHA-1 leave this server). Sign-up v2.1 already refuses a
   password when that service cannot be reached. A password change does
   not: an outage must not trap an owner who still knows the current
   password. The audit row records breachCheck "unavailable" and the
   password is not written into the log.

   Unit tests set VITEST and substitute a clean range so they do not
   call the range API. Production does not. */
import { eq } from "drizzle-orm";
import { schema, type Db } from "../db/index.js";
import { isBreached, lengthOf, pwnedRange, type RangeFetch } from "../onboarding/password-rule.js";

/* Same tenant as admin-bootstrap's PLATFORM_TENANT. Inlined so this module
   does not import the bootstrap (the bootstrap calls the checker). */
const PLATFORM_TENANT = "tnt-platform";

export const PRIVILEGED_MIN = 12;
export const PRIVILEGED_MAX = 256;

/* Compared after letters and digits are kept and the rest is dropped.
   A hit is the word itself, the word repeated, or the word with only
   digits added. A longer passphrase that happens to contain one of
   these words is not on the list. */
const OBVIOUS_WORDS = ["currencydesk", "administrator", "password", "currency", "qwerty", "letmein", "welcome", "changeme"];

export type PrivilegedAccount = { role: string; tenantId: string; staffId: string };

export type PasswordCheck =
  | { ok: true; breachCheck: "ok" | "unavailable" }
  | { ok: false; reason: "too_short" | "too_long" | "obvious" | "breached"; detail: string };

const letters = (s: string): string => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]/g, "");

/** True when the password is an obvious word, that word repeated, or that word plus digits. */
export function obviousPassword(pw: string): boolean {
  const flat = letters(pw);
  return OBVIOUS_WORDS.some((word) => {
    if (!flat.includes(word)) return false;
    const rest = flat.split(word).join("");
    return rest.length === 0 || /^\d+$/.test(rest);
  });
}

let installed: RangeFetch | null = null;

/** Tests install a range lookup. Null restores the default. */
export function setPrivilegedPasswordLookup(next: RangeFetch | null): void {
  installed = next;
}

function lookup(): RangeFetch {
  if (installed) return installed;
  if (process.env.VITEST) return async () => "00000000000000000000000000000000000:0";
  return pwnedRange;
}

export async function passwordRuleApplies(db: Db, user: PrivilegedAccount): Promise<boolean> {
  if (user.role === "administrator" || user.tenantId === PLATFORM_TENANT) return true;
  const row = (await db.select({ status: schema.platformUsers.status }).from(schema.platformUsers).where(
    eq(schema.platformUsers.email, user.staffId.toLowerCase()),
  ).limit(1))[0];
  return row?.status === "active";
}

export async function checkPrivilegedPassword(password: string): Promise<PasswordCheck> {
  const n = lengthOf(password);
  if (n < PRIVILEGED_MIN) return { ok: false, reason: "too_short", detail: "At least 12 characters." };
  if (n > PRIVILEGED_MAX) return { ok: false, reason: "too_long", detail: "Keep it under 256 characters." };
  if (obviousPassword(password)) {
    return { ok: false, reason: "obvious", detail: "That password is too easy to guess. Pick another." };
  }
  try {
    if (await isBreached(password, lookup())) {
      return { ok: false, reason: "breached", detail: "That password has appeared in a leak. Pick another." };
    }
  } catch (err) {
    console.warn(`[password] breach check unavailable: ${err instanceof Error ? err.name : "error"}`);
    return { ok: true, breachCheck: "unavailable" };
  }
  return { ok: true, breachCheck: "ok" };
}

export function privilegedPasswordBody(check: PasswordCheck): { error: string; detail: string } | null {
  if (check.ok) return null;
  return { error: `password_${check.reason}`, detail: check.detail };
}

export const PASSWORD_REQUIRED = {
  error: "password_required",
  detail: "This account keeps a password. Google, Microsoft, and a passkey can be added beside it.",
} as const;
