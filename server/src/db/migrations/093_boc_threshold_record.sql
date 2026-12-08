-- What a Canadian deal records about the Bank of Canada rate
-- (CD-146, GitHub #631). The rate used stays in
-- compliance_threshold_rate and compliance_threshold_rate_date, and
-- that date is the date of the rate that was used. The Bank's rate
-- and the board rate are both kept, so a board rate is never shown
-- with the Bank's date.
--
-- boc            the Bank's rate, in effect.
-- boc_late       the rate on file is 6 or more days old, or the last
--                pull failed. The shop's board mid is used. The stale
--                flag is set.
-- no_boc         the Bank publishes none. The reason says dropped,
--                never_published, or no_data_loaded. The board mid
--                was used. The stale flag is not set.
-- shop_vc_rate   virtual currency. The Bank's rate is not used.
-- The older source names stay allowed so a deal already posted still
-- satisfies the check.

ALTER TABLE ledger_transactions
  ADD COLUMN IF NOT EXISTS compliance_threshold_rate_reason text,
  ADD COLUMN IF NOT EXISTS compliance_threshold_boc_rate numeric(24,12),
  ADD COLUMN IF NOT EXISTS compliance_threshold_boc_date date,
  ADD COLUMN IF NOT EXISTS compliance_threshold_boc_home numeric(24,12),
  ADD COLUMN IF NOT EXISTS compliance_threshold_board_rate numeric(24,12),
  ADD COLUMN IF NOT EXISTS compliance_threshold_board_date date,
  ADD COLUMN IF NOT EXISTS compliance_threshold_board_home numeric(24,12),
  ADD COLUMN IF NOT EXISTS compliance_threshold_review boolean;

-- One replacement of the source check from 033. Added without
-- scanning existing rows, then validated on its own.
ALTER TABLE ledger_transactions
  DROP CONSTRAINT IF EXISTS ledger_transactions_compliance_threshold_rate_source_check;

ALTER TABLE ledger_transactions
  ADD CONSTRAINT ledger_transactions_compliance_threshold_rate_source_check
    CHECK (
      compliance_threshold_rate_source IS NULL
      OR compliance_threshold_rate_source IN (
        'nbs_middle', 'none', 'boc_daily', 'board_no_boc', 'board_stale',
        'boc', 'boc_late', 'no_boc', 'shop_vc_rate'
      )
    ) NOT VALID;

ALTER TABLE ledger_transactions
  VALIDATE CONSTRAINT ledger_transactions_compliance_threshold_rate_source_check;

ALTER TABLE ledger_transactions
  ADD CONSTRAINT ledger_transactions_compliance_threshold_rate_reason_check
    CHECK (
      compliance_threshold_rate_reason IS NULL
      OR compliance_threshold_rate_reason IN ('dropped', 'never_published', 'no_data_loaded')
    ) NOT VALID;

ALTER TABLE ledger_transactions
  VALIDATE CONSTRAINT ledger_transactions_compliance_threshold_rate_reason_check;

-- One row per currency: the latest date in the last pull, and whether
-- that series is dropped. A later pull clears it when a new rate appears.
CREATE TABLE IF NOT EXISTS boc_series (
  currency text PRIMARY KEY,
  latest_rate_date date,
  dropped boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The last pull. A failed pull sets last_ok false and leaves the rates.
-- alert_state is the last condition the desk was emailed about, so a
-- second process does not send the same note again. last_error is not
-- filled from the feed.
CREATE TABLE IF NOT EXISTS boc_feed (
  id integer PRIMARY KEY CHECK (id = 1),
  last_fetched_at timestamptz,
  last_ok boolean,
  newest_rate_date date,
  last_error text,
  alert_state text,
  alerted_at timestamptz
);
