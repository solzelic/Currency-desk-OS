-- The server owns the deal fee (CD-14, GitHub #457).
--
-- The server now works out the shop's fee from the owner's settings
-- (defaultFee, feeTiers) when a quote is made. Staff may still charge
-- another fee, so a quote and the deal it posts keep both:
--
-- pricing_fee_cad       the shop's fee for this deal, in the home
--                       currency, worked out by the server. fee_cad
--                       stays the fee charged. Null on a row saved
--                       before this migration.
-- fee_changed_by        the staff member who set a fee other than the
--                       pricing fee on the quote. Null when the fee was
--                       not changed.
-- fee_changed_at        when, on the database's clock.
-- fee_change_reason     the note they gave, if any. Not required.
--
-- On the posted deal, also:
--
-- fee_warning_accepted  the fee was cut by more than the owner's warning
--                       line and the teller saw the warning and went on.
-- fee_approved_by       the staff id of the supervisor whose PIN
--                       approved a cut over the line, when the owner
--                       asks for approval.
--
-- 092, 093, 094 and 100 are taken by other open changes, so this is 101.

ALTER TABLE quotes
  ADD COLUMN IF NOT EXISTS pricing_fee_cad numeric(24,2) CHECK (pricing_fee_cad IS NULL OR pricing_fee_cad >= 0),
  ADD COLUMN IF NOT EXISTS fee_changed_by text,
  ADD COLUMN IF NOT EXISTS fee_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS fee_change_reason text;

ALTER TABLE ledger_transactions
  ADD COLUMN IF NOT EXISTS pricing_fee_cad numeric(24,2) CHECK (pricing_fee_cad IS NULL OR pricing_fee_cad >= 0),
  ADD COLUMN IF NOT EXISTS fee_changed_by text,
  ADD COLUMN IF NOT EXISTS fee_changed_at timestamptz,
  ADD COLUMN IF NOT EXISTS fee_change_reason text,
  ADD COLUMN IF NOT EXISTS fee_warning_accepted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS fee_approved_by text;

-- An activated quote's fee terms are as fixed as its price. The function
-- is the one from 013_cross_currency_quotes.sql with the four new
-- columns added to what may not change; the rest is unchanged.
CREATE OR REPLACE FUNCTION quote_terms_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.status IN ('active','expired','cancelled','posted','rejected') AND (
    NEW.input_amount <> OLD.input_amount OR NEW.output_amount <> OLD.output_amount OR
    NEW.market_mid <> OLD.market_mid OR NEW.customer_rate <> OLD.customer_rate OR
    NEW.from_mid IS DISTINCT FROM OLD.from_mid OR
    NEW.to_mid IS DISTINCT FROM OLD.to_mid OR
    NEW.fee_cad <> OLD.fee_cad OR NEW.spread_cad <> OLD.spread_cad OR
    NEW.pricing_fee_cad IS DISTINCT FROM OLD.pricing_fee_cad OR
    NEW.fee_changed_by IS DISTINCT FROM OLD.fee_changed_by OR
    NEW.fee_changed_at IS DISTINCT FROM OLD.fee_changed_at OR
    NEW.fee_change_reason IS DISTINCT FROM OLD.fee_change_reason OR
    NEW.rate_board_publication_id <> OLD.rate_board_publication_id OR
    NEW.market_snapshot_id IS DISTINCT FROM OLD.market_snapshot_id OR
    NEW.rate_source_type <> OLD.rate_source_type
  ) THEN RAISE EXCEPTION 'activated quote terms are immutable'; END IF;
  RETURN NEW;
END; $$;
