/* What a late Bank of Canada rate contributes (CD-146, #631).

   OPEN, waiting on the owner. Two readings, one function.
   (A) "board" — the shop's board mid, flagged. Compliance's reading.
       Compliance says the owner told them this directly.
   (B) "higher_for_id" — keep the last Bank of Canada rate for the
       value, and use the higher of the two only for the identification
       prompt and the review flag. The CEO's reading.

   The default is (A). Switching is this one constant. */
import Decimal from "decimal.js";

export type LateBocPolicy = "board" | "higher_for_id";

/** Option A until the owner answers. */
export const LATE_BOC_POLICY: LateBocPolicy = "board";

export type LateBocInput = {
  bocRate: Decimal;
  bocDate: string;
  bocHome: Decimal;
  boardRate: Decimal | null;
  boardDate: string | null;
  boardHome: Decimal | null;
};

export type LateBocChoice = {
  /** The rate stored as the one used for the lines and the report. */
  usedRate: Decimal;
  usedDate: string | null;
  usedHome: Decimal;
  source: "boc_late";
  stale: true;
  /** The figure for the identification prompt. */
  idHome: Decimal;
  /** True when the stored value is the Bank of Canada rate. */
  usesBoc: boolean;
};

export function applyLateBocPolicy(
  input: LateBocInput,
  policy: LateBocPolicy = LATE_BOC_POLICY,
): LateBocChoice {
  const board = input.boardRate && input.boardHome && input.boardRate.gt(0) ? input.boardHome : null;
  if (policy === "board" && board && input.boardRate) {
    return {
      usedRate: input.boardRate,
      usedDate: input.boardDate,
      usedHome: board,
      source: "boc_late",
      stale: true,
      idHome: board,
      usesBoc: false,
    };
  }
  /* (B), and (A) when the shop has no board rate: the last published
     Bank of Canada rate stays, flagged. The deal is not blocked.
     Under (B) the identification prompt uses the higher CAD figure. */
  const higher = board && board.gt(input.bocHome) ? board : input.bocHome;
  const idHome = policy === "higher_for_id" ? higher : input.bocHome;
  return {
    usedRate: input.bocRate,
    usedDate: input.bocDate,
    usedHome: input.bocHome,
    source: "boc_late",
    stale: true,
    idHome,
    usesBoc: true,
  };
}
