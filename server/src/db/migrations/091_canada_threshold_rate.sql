-- The Bank of Canada rate frozen on a deal (CD-146, GitHub #631).
-- PCMLTFR s.125: the dollar lines are measured at the bank's published
-- rate. 028 and 033 already keep the rate, when it was stored and its
-- source. This adds the bank's own date for the rate and whether it was
-- stale when the deal posted. The source check is replaced once, in
-- 093, so this file does not drop and recreate it.
-- Older rows keep NULL in the new columns. Nothing backfills them.

ALTER TABLE ledger_transactions
  ADD COLUMN IF NOT EXISTS compliance_threshold_rate_date date,
  ADD COLUMN IF NOT EXISTS compliance_threshold_rate_stale boolean;
