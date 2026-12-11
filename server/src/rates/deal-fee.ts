/* CD-14: the server owns the deal fee.

   The pricing fee is the shop's: the owner sets a default (defaultFee) and
   tiers by deal size (feeTiers) in Settings, in the desk document
   (tenant_state, key cdos_settings). Until now only the browser applied
   them (os-src/rates-board.js feeFor) and the server took whatever fee the
   browser sent. feeFor below is that rule, ported exactly; the test file
   runs both on the same cases. Amounts are Decimal, never floating point
   (engineering standard §3).

   Staff may still charge another fee. The quote and the posted deal keep
   both: the pricing fee and the fee charged. A fee lower than the pricing
   fee by more than feeDiscountWarnPct (default 50) asks for more at post:
   a warning the teller accepts ("warn", the default), or a supervisor's
   PIN at the same till ("approve"). A fee raised above the pricing fee
   never asks. */
import Decimal from "decimal.js";

export type FeeDiscountMode = "warn" | "approve";
export type FeeNeeds = "none" | "warn" | "approve";

/* Who may approve a fee cut in "approve" mode. A teller, a trainee (a
   teller on the server), an auditor or a compliance officer may not. */
export const FEE_APPROVER_ROLES = ["supervisor", "branch_manager", "administrator"] as const;

/* The step-up action a supervisor's PIN proves for a fee cut (CD-140).
   The target is the quote id. */
export const FEE_APPROVE_ACTION = "deal.fee.approve" as const;

/* The refusal when a fee cut would carry a deal under a line it reaches at
   the pricing fee. The owner's wording, exact. */
export const FEE_BELOW_LINE_MESSAGE = "This fee cannot be changed. Ask a supervisor.";

/* The browser's num(): blank is no value; commas are thousands. */
function num(v: unknown): Decimal | null {
  if (v === null || v === undefined || v === "") return null;
  try {
    const d = new Decimal(String(v).replace(/,/g, "").trim());
    return d.isFinite() ? d : null;
  } catch {
    return null;
  }
}

/* The fee the shop charges on a deal of this size, in the home currency:
   the default fee, then the highest tier the amount is over (strictly).
   A tier with a blank or negative over or fee is no tier. Null when the
   shop set no fee at all. Port of os-src/rates-board.js feeFor. */
export function feeFor(settings: unknown, homeAmount: Decimal.Value): Decimal | null {
  const s = (settings && typeof settings === "object" ? settings : {}) as Record<string, unknown>;
  let fee = num(s.defaultFee);
  if (fee !== null && fee.lt(0)) fee = null;
  let amount: Decimal;
  try {
    amount = new Decimal(homeAmount);
    if (!amount.isFinite()) amount = new Decimal(0);
  } catch {
    amount = new Decimal(0);
  }
  const tiers = (Array.isArray(s.feeTiers) ? s.feeTiers : [])
    .map((t: unknown) => (t && typeof t === "object"
      ? { over: num((t as Record<string, unknown>).over), fee: num((t as Record<string, unknown>).fee) }
      : null))
    .filter((t): t is { over: Decimal; fee: Decimal } => !!t && t.over !== null && t.fee !== null && t.over.gte(0) && t.fee.gte(0))
    .sort((a, b) => a.over.comparedTo(b.over));
  for (const t of tiers) if (amount.gt(t.over)) fee = t.fee;
  return fee;
}

/* The pricing fee as a stored amount: two places, 0.00 when none is set. */
export function pricingFeeOf(settings: unknown, homeAmount: Decimal.Value): Decimal {
  const fee = feeFor(settings, homeAmount);
  return (fee ?? new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

/* The discount line, in percent. Default 50; blank, not a number or
   negative is the default; over 100 is 100. */
export function feeDiscountWarnPctOf(settings: Record<string, unknown>): Decimal {
  const v = num(settings.feeDiscountWarnPct);
  if (v === null || v.lt(0)) return new Decimal(50);
  return Decimal.min(v, 100);
}

/* What a fee cut over the line needs: a warning ("warn", the default) or a
   supervisor's approval ("approve"). */
export function feeDiscountModeOf(settings: Record<string, unknown>): FeeDiscountMode {
  return settings.feeDiscountApproval === "approve" ? "approve" : "warn";
}

/* How far the fee charged is under the pricing fee, in percent of the
   pricing fee. 0 when it is not under (a raise, the same fee, or no
   pricing fee to cut). */
export function feeDiscountPct(pricing: Decimal.Value, charged: Decimal.Value): Decimal {
  const p = new Decimal(pricing);
  const c = new Decimal(charged);
  if (p.lte(0) || c.gte(p)) return new Decimal(0);
  return p.sub(c).div(p).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export type FeeCheck = {
  pricingFee: string;
  chargedFee: string;
  changed: boolean;
  discountPct: string;
  warnPct: string;
  mode: FeeDiscountMode;
  needs: FeeNeeds;
};

/* The fee as the quote and the post judge it. A cut of more than the line
   needs the mode's step; at the line exactly it does not. A raise never
   needs anything. */
export function feeCheck(settings: Record<string, unknown>, pricing: Decimal.Value, charged: Decimal.Value): FeeCheck {
  const p = new Decimal(pricing).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const c = new Decimal(charged).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const discount = feeDiscountPct(p, c);
  const warnPct = feeDiscountWarnPctOf(settings);
  const mode = feeDiscountModeOf(settings);
  const over = c.lt(p) && discount.gt(warnPct);
  return {
    pricingFee: p.toFixed(2),
    chargedFee: c.toFixed(2),
    changed: !c.eq(p),
    discountPct: discount.toFixed(2),
    warnPct: warnPct.toString(),
    mode,
    needs: over ? mode : "none",
  };
}
