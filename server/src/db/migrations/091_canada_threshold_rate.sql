-- The Bank of Canada rate frozen on a deal (CD-146, GitHub #631).
-- PCMLTFR s.125: the dollar lines are measured at the bank's published
-- rate. 028 and 033 already keep the rate, when it was stored and its
-- source. This adds the bank's own date for the rate and whether it was
-- stale when the deal posted, and lets the source say so.
--
-- boc_daily      the bank's latest published rate for the currency.
-- board_no_boc   the bank publishes no rate for the currency, so the
--                shop's board mid was used (s.125(b)).
-- board_stale    the bank's rate on file was stale and the board mid
--                valued the cash higher, so the board mid was used.
-- Older rows keep NULL in the new columns. Nothing backfills them.

ALTER TABLE ledger_transactions
  ADD COLUMN IF NOT EXISTS compliance_threshold_rate_date date,
  ADD COLUMN IF NOT EXISTS compliance_threshold_rate_stale boolean;

ALTER TABLE ledger_transactions
  DROP CONSTRAINT IF EXISTS ledger_transactions_compliance_threshold_rate_source_check;

ALTER TABLE ledger_transactions
  ADD CONSTRAINT ledger_transactions_compliance_threshold_rate_source_check
    CHECK (
      compliance_threshold_rate_source IS NULL
      OR compliance_threshold_rate_source IN ('nbs_middle', 'none', 'boc_daily', 'board_no_boc', 'board_stale')
    );
