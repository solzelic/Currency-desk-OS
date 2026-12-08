-- KYC charges and the pack credit pool, in integer cents.
-- 092 is the counter ID PR. 093 is the rate PR. This file is 094.
-- The runner applies an id that is not recorded yet.
-- Nothing in this file collects a payment.
-- A void is a later reversing row. These tables do not update.

CREATE OR REPLACE FUNCTION kyc_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'kyc money rows are append-only';
END;
$$;

CREATE TABLE IF NOT EXISTS kyc_charges (
  charge_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  branch_id text NOT NULL,
  client_id text NOT NULL,
  record_id text,
  inquiry_id text,
  period text,
  sku text NOT NULL,
  catalog_version integer NOT NULL,
  list_cents bigint NOT NULL,
  discount_bps integer NOT NULL DEFAULT 0,
  pack_cents bigint NOT NULL,
  charged_cents bigint NOT NULL,
  funding text NOT NULL,
  staff_id text NOT NULL,
  kind text NOT NULL DEFAULT 'charge',
  reverses_charge_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kyc_charges_cents CHECK (
    list_cents >= 0 AND pack_cents >= 0 AND charged_cents >= 0
    AND pack_cents + charged_cents = list_cents
    AND discount_bps = 0
  ),
  CONSTRAINT kyc_charges_funding CHECK (
    (funding = 'recorded' AND pack_cents = 0)
    OR (funding = 'pack_pool' AND charged_cents = 0)
    OR (funding = 'split' AND pack_cents > 0 AND charged_cents > 0)
  ),
  CONSTRAINT kyc_charges_kind CHECK (kind IN ('charge', 'reversal')),
  CONSTRAINT kyc_charges_ref CHECK (
    (kind = 'charge' AND record_id IS NOT NULL AND inquiry_id IS NULL AND period IS NULL)
    OR (kind = 'charge' AND inquiry_id IS NOT NULL AND record_id IS NULL AND period IS NULL)
    OR (kind = 'charge' AND period IS NOT NULL AND record_id IS NULL AND inquiry_id IS NULL)
    OR (kind = 'reversal' AND reverses_charge_id IS NOT NULL)
  )
);

DROP INDEX IF EXISTS kyc_charges_one_record;
DROP INDEX IF EXISTS kyc_charges_one_inquiry;
CREATE UNIQUE INDEX IF NOT EXISTS kyc_charges_one_record
  ON kyc_charges (legal_entity_id, record_id) WHERE kind = 'charge' AND record_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS kyc_charges_one_inquiry
  ON kyc_charges (legal_entity_id, inquiry_id) WHERE kind = 'charge' AND inquiry_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS kyc_charges_one_month
  ON kyc_charges (legal_entity_id, client_id, period) WHERE kind = 'charge' AND period IS NOT NULL;
CREATE INDEX IF NOT EXISTS kyc_charges_shop_idx
  ON kyc_charges (legal_entity_id, created_at DESC);

DROP TRIGGER IF EXISTS kyc_charges_append_only ON kyc_charges;
CREATE TRIGGER kyc_charges_append_only
  BEFORE UPDATE OR DELETE ON kyc_charges
  FOR EACH ROW EXECUTE FUNCTION kyc_append_only();
DROP TRIGGER IF EXISTS kyc_charges_no_truncate ON kyc_charges;
CREATE TRIGGER kyc_charges_no_truncate
  BEFORE TRUNCATE ON kyc_charges
  FOR EACH STATEMENT EXECUTE FUNCTION kyc_append_only();

-- One pool per shop. A credit is cents, spent at the check's list price.
-- Grant is the credit, not the cash. There is no refund entry.
CREATE TABLE IF NOT EXISTS kyc_pack_purchases (
  purchase_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  pack_code text NOT NULL,
  cash_cents bigint NOT NULL,
  credit_cents bigint NOT NULL,
  catalog_version integer NOT NULL,
  purchased_by text NOT NULL,
  idempotency_key text NOT NULL,
  purchased_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kyc_pack_purchases_code CHECK (pack_code IN ('pack_1', 'pack_2', 'pack_3')),
  CONSTRAINT kyc_pack_purchases_cents CHECK (cash_cents > 0 AND credit_cents > 0)
);

ALTER TABLE kyc_pack_purchases ADD COLUMN IF NOT EXISTS idempotency_key text;
CREATE UNIQUE INDEX IF NOT EXISTS kyc_pack_purchases_idem
  ON kyc_pack_purchases (legal_entity_id, idempotency_key);
CREATE INDEX IF NOT EXISTS kyc_pack_purchases_shop_idx
  ON kyc_pack_purchases (legal_entity_id, purchased_at DESC);

DROP TRIGGER IF EXISTS kyc_pack_purchases_append_only ON kyc_pack_purchases;
CREATE TRIGGER kyc_pack_purchases_append_only
  BEFORE UPDATE OR DELETE ON kyc_pack_purchases
  FOR EACH ROW EXECUTE FUNCTION kyc_append_only();
DROP TRIGGER IF EXISTS kyc_pack_purchases_no_truncate ON kyc_pack_purchases;
CREATE TRIGGER kyc_pack_purchases_no_truncate
  BEFORE TRUNCATE ON kyc_pack_purchases
  FOR EACH STATEMENT EXECUTE FUNCTION kyc_append_only();

CREATE TABLE IF NOT EXISTS kyc_pack_pool_ledger (
  entry_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  entry_type text NOT NULL,
  amount_cents bigint NOT NULL,
  pack_code text,
  sku text,
  purchase_id text,
  charge_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kyc_pack_pool_shape CHECK (
    (entry_type = 'grant' AND amount_cents > 0 AND purchase_id IS NOT NULL AND charge_id IS NULL)
    OR (entry_type = 'use' AND amount_cents < 0 AND charge_id IS NOT NULL AND purchase_id IS NULL)
    OR (entry_type = 'reverse' AND amount_cents > 0 AND charge_id IS NOT NULL AND purchase_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS kyc_pack_pool_one_use
  ON kyc_pack_pool_ledger (charge_id) WHERE entry_type = 'use';
CREATE INDEX IF NOT EXISTS kyc_pack_pool_shop_idx
  ON kyc_pack_pool_ledger (legal_entity_id);

DROP TRIGGER IF EXISTS kyc_pack_pool_append_only ON kyc_pack_pool_ledger;
CREATE TRIGGER kyc_pack_pool_append_only
  BEFORE UPDATE OR DELETE ON kyc_pack_pool_ledger
  FOR EACH ROW EXECUTE FUNCTION kyc_append_only();
DROP TRIGGER IF EXISTS kyc_pack_pool_no_truncate ON kyc_pack_pool_ledger;
CREATE TRIGGER kyc_pack_pool_no_truncate
  BEFORE TRUNCATE ON kyc_pack_pool_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION kyc_append_only();

-- The shop balance is the sum of the pool. It cannot go below zero.
CREATE OR REPLACE FUNCTION kyc_pack_balance_at_least_zero() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  bal bigint;
BEGIN
  SELECT COALESCE(SUM(amount_cents), 0) INTO bal
    FROM kyc_pack_pool_ledger
   WHERE legal_entity_id = NEW.legal_entity_id;
  IF bal < 0 THEN
    RAISE EXCEPTION 'kyc pack balance would be negative';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS kyc_pack_balance_at_least_zero ON kyc_pack_pool_ledger;
CREATE TRIGGER kyc_pack_balance_at_least_zero
  AFTER INSERT ON kyc_pack_pool_ledger
  FOR EACH ROW EXECUTE FUNCTION kyc_pack_balance_at_least_zero();

-- Flags the Live alerts price reads. Detection of the two facts is PR 2.
-- There is no column that turns the required re-screen off.
CREATE TABLE IF NOT EXISTS kyc_client_tiers (
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  client_id text NOT NULL,
  business_relationship boolean NOT NULL DEFAULT false,
  high_risk boolean NOT NULL DEFAULT false,
  news_opt_in boolean NOT NULL DEFAULT false,
  live_alerts_enabled boolean NOT NULL DEFAULT false,
  live_alerts_enabled_at timestamptz,
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (legal_entity_id, client_id)
);
ALTER TABLE kyc_client_tiers ADD COLUMN IF NOT EXISTS news_opt_in boolean NOT NULL DEFAULT false;
ALTER TABLE kyc_client_tiers ADD COLUMN IF NOT EXISTS live_alerts_enabled_at timestamptz;

-- News opt-in is recorded only with a consent row: who, when, and the text version.
CREATE TABLE IF NOT EXISTS kyc_news_consents (
  consent_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  client_id text NOT NULL,
  staff_id text NOT NULL,
  text_version text NOT NULL,
  consented_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS kyc_news_consents_append_only ON kyc_news_consents;
CREATE TRIGGER kyc_news_consents_append_only
  BEFORE UPDATE OR DELETE ON kyc_news_consents
  FOR EACH ROW EXECUTE FUNCTION kyc_append_only();
DROP TRIGGER IF EXISTS kyc_news_consents_no_truncate ON kyc_news_consents;
CREATE TRIGGER kyc_news_consents_no_truncate
  BEFORE TRUNCATE ON kyc_news_consents
  FOR EACH STATEMENT EXECUTE FUNCTION kyc_append_only();

-- Every set or clear of business relationship or high risk. Append-only.
CREATE TABLE IF NOT EXISTS kyc_client_flag_events (
  event_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  client_id text NOT NULL,
  flag text NOT NULL,
  value boolean NOT NULL,
  reason text,
  staff_id text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kyc_client_flag_events_flag CHECK (flag IN ('business_relationship', 'high_risk')),
  CONSTRAINT kyc_client_flag_events_clear CHECK (value = true OR (reason IS NOT NULL AND char_length(btrim(reason)) > 0))
);

DROP TRIGGER IF EXISTS kyc_client_flag_events_append_only ON kyc_client_flag_events;
CREATE TRIGGER kyc_client_flag_events_append_only
  BEFORE UPDATE OR DELETE ON kyc_client_flag_events
  FOR EACH ROW EXECUTE FUNCTION kyc_append_only();
DROP TRIGGER IF EXISTS kyc_client_flag_events_no_truncate ON kyc_client_flag_events;
CREATE TRIGGER kyc_client_flag_events_no_truncate
  BEFORE TRUNCATE ON kyc_client_flag_events
  FOR EACH STATEMENT EXECUTE FUNCTION kyc_append_only();

-- Required re-screen log. Kept for 5 years. Written whether or not Live alerts is on.
-- Append-only: no update and no delete.
CREATE TABLE IF NOT EXISTS kyc_required_monitoring_log (
  log_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  client_id text NOT NULL,
  matched boolean NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS kyc_required_monitoring_log_append_only ON kyc_required_monitoring_log;
CREATE TRIGGER kyc_required_monitoring_log_append_only
  BEFORE UPDATE OR DELETE ON kyc_required_monitoring_log
  FOR EACH ROW EXECUTE FUNCTION kyc_append_only();
DROP TRIGGER IF EXISTS kyc_required_monitoring_log_no_truncate ON kyc_required_monitoring_log;
CREATE TRIGGER kyc_required_monitoring_log_no_truncate
  BEFORE TRUNCATE ON kyc_required_monitoring_log
  FOR EACH STATEMENT EXECUTE FUNCTION kyc_append_only();

-- Written only when the add-on is on. A news row also needs opt-in and a source.
-- The in-app match does not need a row.
CREATE TABLE IF NOT EXISTS kyc_alert_history (
  alert_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  client_id text NOT NULL,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT kyc_alert_history_kind CHECK (kind IN ('sanctions_match', 'news'))
);

CREATE INDEX IF NOT EXISTS kyc_alert_history_client_idx
  ON kyc_alert_history (legal_entity_id, client_id, created_at DESC);

DROP TRIGGER IF EXISTS kyc_alert_history_append_only ON kyc_alert_history;
CREATE TRIGGER kyc_alert_history_append_only
  BEFORE UPDATE OR DELETE ON kyc_alert_history
  FOR EACH ROW EXECUTE FUNCTION kyc_append_only();
DROP TRIGGER IF EXISTS kyc_alert_history_no_truncate ON kyc_alert_history;
CREATE TRIGGER kyc_alert_history_no_truncate
  BEFORE TRUNCATE ON kyc_alert_history
  FOR EACH STATEMENT EXECUTE FUNCTION kyc_append_only();

-- Per-check facts the counter scan needs. Written at insert. The
-- counter flow that fills them is not in this change.
ALTER TABLE idv_check_records ADD COLUMN IF NOT EXISTS occupation text;
ALTER TABLE idv_check_records ADD COLUMN IF NOT EXISTS sku text;
ALTER TABLE idv_check_records ADD COLUMN IF NOT EXISTS plus_label_until date;
ALTER TABLE idv_check_records DROP CONSTRAINT IF EXISTS idv_check_records_sku_known;
ALTER TABLE idv_check_records ADD CONSTRAINT idv_check_records_sku_known
  CHECK (sku IS NULL OR sku IN (
    'in_person', 'basic', 'verified', 'verified_plus', 'company_verified', 'recheck'
  ));
