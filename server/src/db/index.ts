/* ============================================================
   CurrencyDesk server — database bootstrap
   One schema, two drivers:
     • DATABASE_URL set   → node-postgres against managed Postgres (prod)
     • DATABASE_URL unset → embedded PGlite (dev / tests, zero install)
   Both are real Postgres, so the queries never fork; only the managed
   path runs migrations (see the note above desk_clients).
   ============================================================ */
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { runMigrations, type Migration } from "./migrations.js";
import { attachPoolErrorHandler } from "./pool-error.js";
import * as schema from "./schema.js";

export type Db = PgliteDatabase<typeof schema> | NodePgDatabase<typeof schema>;

export interface DbHandle {
  db: Db;
  /** The Postgres pool when DATABASE_URL is set. Null on the embedded database. */
  pool: pg.Pool | null;
  close(): Promise<void>;
}

// The base schema and ledger migration are idempotent and applied during the
// existing database bootstrap. This keeps the production database lifecycle
// versioned alongside the server instead of creating a separate ledger-only
// setup path.
const ENUM_DDL = `CREATE TYPE staff_role AS ENUM ('teller','supervisor','compliance_officer','branch_manager','administrator','auditor');`;

const DDL = `
CREATE TABLE IF NOT EXISTS tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  plan text NOT NULL DEFAULT 'premium',
  site_slug text,
  site_domain text,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS plan text NOT NULL DEFAULT 'premium';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS site_slug text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS site_domain text;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS site_config jsonb;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS setup jsonb;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS suspended boolean NOT NULL DEFAULT false;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS ms_tenant_allowlist jsonb;
CREATE TABLE IF NOT EXISTS rate_quotes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  phone text NOT NULL,
  name text,
  have_ccy text NOT NULL,
  want_ccy text NOT NULL,
  have_amount numeric(24,2) NOT NULL,
  quoted_rate numeric(24,12) NOT NULL,
  receive_amount numeric(24,2) NOT NULL,
  status text NOT NULL DEFAULT 'held',
  sms_status text NOT NULL DEFAULT 'simulated',
  sms_text text NOT NULL,
  expires_at timestamptz NOT NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_quotes_tenant_idx ON rate_quotes(tenant_id, created_at);
-- existing databases created these as double precision; CREATE TABLE IF NOT
-- EXISTS will not change them. Cast in place so PGlite (DDL only) and a
-- lived-in Postgres stay on the same numeric scales as the ledger.
ALTER TABLE rate_quotes
  ALTER COLUMN have_amount TYPE numeric(24,2) USING have_amount::numeric(24,2),
  ALTER COLUMN quoted_rate TYPE numeric(24,12) USING quoted_rate::numeric(24,12),
  ALTER COLUMN receive_amount TYPE numeric(24,2) USING receive_amount::numeric(24,2);
CREATE TABLE IF NOT EXISTS pending_signups (
  id text PRIMARY KEY,
  email text NOT NULL,
  business_name text NOT NULL,
  owner_name text NOT NULL,
  password_hash text NOT NULL,
  slug text NOT NULL,
  onboarding jsonb,
  code_hash text NOT NULL,
  attempts double precision NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- existing databases already have pending_signups without the guided-onboarding
-- blob; CREATE TABLE IF NOT EXISTS is a no-op there, so add the column explicitly
ALTER TABLE pending_signups ADD COLUMN IF NOT EXISTS onboarding jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS pending_signups_email_idx ON pending_signups(email);
CREATE TABLE IF NOT EXISTS platform_users (
  email text PRIMARY KEY,
  name text,
  role text NOT NULL DEFAULT 'support',
  status text NOT NULL DEFAULT 'active',
  added_by text,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE platform_users ADD COLUMN IF NOT EXISTS totp_secret_enc text;
ALTER TABLE platform_users ADD COLUMN IF NOT EXISTS totp_enrolled_at timestamptz;
ALTER TABLE platform_users ADD COLUMN IF NOT EXISTS totp_last_step integer;
CREATE TABLE IF NOT EXISTS platform_mfa_backup_codes (
  id text PRIMARY KEY,
  email text NOT NULL REFERENCES platform_users(email) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_mfa_backup_codes_email_idx ON platform_mfa_backup_codes(email);
CREATE TABLE IF NOT EXISTS platform_mfa_challenges (
  id text PRIMARY KEY,
  email text NOT NULL REFERENCES platform_users(email) ON DELETE CASCADE,
  staff_user_id text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('enroll', 'login')),
  secret_enc text,
  backup_hashes jsonb,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS platform_mfa_challenges_email_idx ON platform_mfa_challenges(email);
CREATE TABLE IF NOT EXISTS enquiries (
  id text PRIMARY KEY,
  reference text NOT NULL,
  kind text NOT NULL,
  email text NOT NULL,
  name text,
  details jsonb,
  status text NOT NULL DEFAULT 'new',
  notes text,
  tenant_id text,
  decided_at timestamptz,
  decided_by text,
  handled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS charter_no integer;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS is_demo boolean NOT NULL DEFAULT false;
-- an enquiry carries its own progress; existing rows predate these columns
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'new';
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS notes text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS tenant_id text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS decided_at timestamptz;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS decided_by text;
-- what an application is LIKE, as opposed to where it IS. Free-form and
-- multi-valued; status stays the single ordered thing automation keys off.
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS labels jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS do_not_contact boolean NOT NULL DEFAULT false;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS do_not_contact_at timestamptz;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS do_not_contact_by text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS do_not_contact_reason text;
CREATE UNIQUE INDEX IF NOT EXISTS enquiries_reference_idx ON enquiries(reference);
CREATE INDEX IF NOT EXISTS enquiries_kind_idx ON enquiries(kind, created_at);
CREATE INDEX IF NOT EXISTS enquiries_status_idx ON enquiries(status);
-- Early Access v2.1 (migration 072): the ID, the waitlist decision, the
-- invite code and the place in line, on the application.
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS cd_id text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS waitlist_reason text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS invite_code text;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS place_in_line integer;
CREATE UNIQUE INDEX IF NOT EXISTS enquiries_cd_id_idx ON enquiries (cd_id) WHERE cd_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS enquiries_invite_code_idx ON enquiries (invite_code) WHERE invite_code IS NOT NULL;
-- Consent evidence is operational metadata, not an answer the applicant
-- typed. Keeping it beside rather than inside details preserves provenance.
CREATE TABLE IF NOT EXISTS enquiry_contact_consents (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  form_version text NOT NULL,
  ip_address text NOT NULL,
  user_agent text,
  timezone text,
  timezone_source text,
  consented_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_contact_consents_idx ON enquiry_contact_consents(enquiry_id, consented_at);
-- The SAM call's consent, kept as evidence and only ever inserted (073).
CREATE TABLE IF NOT EXISTS enquiry_call_consents (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  event text NOT NULL CHECK (event IN ('consent', 'stop')),
  phone text NOT NULL,
  consent_text text,
  ip_address text,
  ip_country text,
  user_agent text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_call_consents_idx ON enquiry_call_consents (enquiry_id, at);
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS sam_call_at timestamptz;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS sam_call_zone text;
-- Sign-up v2.1 owner account, credentials and challenges (075).
CREATE TABLE IF NOT EXISTS signup_accounts (
  enquiry_id text PRIMARY KEY REFERENCES enquiries(id),
  account_id text NOT NULL UNIQUE,
  state text NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved', 'enrolling', 'verified', 'active')),
  email_verified_at timestamptz,
  last_step text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS signup_credentials (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  kind text NOT NULL CHECK (kind IN ('passkey', 'google', 'microsoft', 'password')),
  attempt_hash text NOT NULL,
  verified_at timestamptz,
  passkey_id text UNIQUE,
  public_key text,
  sign_count bigint,
  transports jsonb,
  aaguid text,
  backup_eligible boolean,
  backup_state boolean,
  device_label text,
  sso_subject text,
  sso_tenant text,
  password_hash text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signup_credentials_enquiry_idx ON signup_credentials (enquiry_id);
CREATE UNIQUE INDEX IF NOT EXISTS signup_credentials_sso_idx ON signup_credentials (kind, sso_subject) WHERE sso_subject IS NOT NULL AND verified_at IS NOT NULL;
CREATE TABLE IF NOT EXISTS signup_challenges (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  purpose text NOT NULL CHECK (purpose IN ('passkey', 'google', 'microsoft')),
  challenge text NOT NULL,
  verifier text,
  nonce text,
  attempt_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS signup_challenges_idx ON signup_challenges (enquiry_id, created_at);
-- Sign-up v2.1 email code and enrolment session (076).
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS code_hash text;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS code_expires_at timestamptz;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS code_attempts integer NOT NULL DEFAULT 0;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS code_sends jsonb NOT NULL DEFAULT '[]'::jsonb;
CREATE TABLE IF NOT EXISTS enrolment_sessions (
  token_hash text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS enrolment_sessions_enquiry_idx ON enrolment_sessions (enquiry_id);
-- Sign-up v2.1 counter PIN (077).
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS pin_hash text;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS pin_set_at timestamptz;
-- Sign-up v2.1 confirm, plan and SetupIntent (078).
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS confirmed_name text;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS declaration_version text;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS answers_hash text;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS plan_choice jsonb;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS stripe_customer_id text;
ALTER TABLE signup_accounts ADD COLUMN IF NOT EXISTS setup_intent_id text;
CREATE UNIQUE INDEX IF NOT EXISTS signup_accounts_setup_intent_idx ON signup_accounts (setup_intent_id) WHERE setup_intent_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS enquiry_research_runs (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  run_at timestamptz NOT NULL DEFAULT now(),
  provider text NOT NULL,
  model text,
  status text NOT NULL,
  summary text,
  credits_used integer,
  cost_cents integer,
  error text,
  created_by text NOT NULL
);
CREATE INDEX IF NOT EXISTS enquiry_research_runs_idx ON enquiry_research_runs(enquiry_id, run_at);
ALTER TABLE enquiry_research_runs ADD COLUMN IF NOT EXISTS brief jsonb;
CREATE TABLE IF NOT EXISTS enquiry_research_facts (
  id text PRIMARY KEY,
  research_id text NOT NULL REFERENCES enquiry_research_runs(id),
  key text NOT NULL,
  value text NOT NULL,
  source_url text NOT NULL CHECK (btrim(source_url) <> ''),
  confidence double precision NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  method text NOT NULL CHECK (method IN ('web_search','website_read','registry','model_inference'))
);
CREATE INDEX IF NOT EXISTS enquiry_research_facts_idx ON enquiry_research_facts(research_id);
CREATE TABLE IF NOT EXISTS enquiry_research_reviews (
  id text PRIMARY KEY,
  research_id text NOT NULL REFERENCES enquiry_research_runs(id),
  reviewed_by text NOT NULL,
  reviewed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_research_reviews_idx ON enquiry_research_reviews(research_id, reviewed_at);
CREATE TABLE IF NOT EXISTS enquiry_calls (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  research_id text REFERENCES enquiry_research_runs(id),
  trigger_key text NOT NULL,
  provider text NOT NULL,
  agent_id text NOT NULL,
  provider_call_id text,
  conversation_id text,
  phone text NOT NULL,
  timezone text NOT NULL,
  status text NOT NULL,
  requested_at timestamptz NOT NULL DEFAULT now(),
  placed_at timestamptz,
  completed_at timestamptz,
  duration_seconds integer,
  outcome text,
  recording_url text,
  transcript jsonb,
  summary text,
  error text,
  created_by text NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS enquiry_calls_trigger_idx ON enquiry_calls(trigger_key);
CREATE INDEX IF NOT EXISTS enquiry_calls_enquiry_idx ON enquiry_calls(enquiry_id, requested_at);
CREATE UNIQUE INDEX IF NOT EXISTS enquiry_calls_conversation_idx ON enquiry_calls(conversation_id) WHERE conversation_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS platform_settings (
  key text PRIMARY KEY,
  value jsonb NOT NULL,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS enquiry_growth_jobs (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed')),
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  available_at timestamptz NOT NULL DEFAULT now(),
  locked_at timestamptz,
  completed_at timestamptz,
  research_id text REFERENCES enquiry_research_runs(id),
  error text,
  requested_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_growth_jobs_queue_idx ON enquiry_growth_jobs(status, available_at, created_at);
CREATE INDEX IF NOT EXISTS enquiry_growth_jobs_enquiry_idx ON enquiry_growth_jobs(enquiry_id, created_at);
CREATE TABLE IF NOT EXISTS enquiry_growth_events (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  type text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_growth_events_idx ON enquiry_growth_events(enquiry_id, created_at);
CREATE TABLE IF NOT EXISTS enquiry_growth_assignments (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL REFERENCES enquiries(id),
  assigned_to text,
  assigned_by text NOT NULL,
  assigned_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_growth_assignments_idx ON enquiry_growth_assignments(enquiry_id, assigned_at);
-- our side of a thread with somebody who wrote to us. Outbound only.
CREATE TABLE IF NOT EXISTS enquiry_replies (
  id text PRIMARY KEY,
  enquiry_id text NOT NULL,
  body text NOT NULL,
  sent_by text NOT NULL,
  email_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS enquiry_replies_idx ON enquiry_replies(enquiry_id, created_at);
CREATE INDEX IF NOT EXISTS enquiries_email_idx ON enquiries(email);
CREATE TABLE IF NOT EXISTS onboarding (
  enquiry_id text PRIMARY KEY,
  answers jsonb NOT NULL DEFAULT '{}',
  touched jsonb NOT NULL DEFAULT '{}',
  marks jsonb NOT NULL DEFAULT '{}',
  tenant_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
DROP TABLE IF EXISTS desk_onboarding;
CREATE TABLE IF NOT EXISTS tenant_state (
  tenant_id text PRIMARY KEY REFERENCES tenants(id),
  state jsonb NOT NULL DEFAULT '{}',
  updated_by text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Bumped on every write. A client sends back the version it last saw, and a
-- save built on a stale one is refused instead of quietly erasing whatever
-- landed in between. See routes/tenantState.ts.
ALTER TABLE tenant_state ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS legal_entities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  msb_number text,
  jurisdiction text NOT NULL DEFAULT 'FINTRAC',
  -- which country's rules this entity operates under, and the currency it
  -- keeps its books in. Migration 011 adds these to existing databases; they
  -- are here so a freshly created one has them from the start.
  home_currency char(3),
  jurisdiction_pack_id text,
  jurisdiction_pack_version integer,
  -- Per-deal identification lines and the extra columns on a report
  -- (deadline, window, comparator, direction, threshold currency) are
  -- migration 028, on jurisdiction_id_thresholds and jurisdiction_reports.
  -- Those tables are not created here. PGlite does not run the SQL
  -- migrations, and a foreign key to jurisdiction_packs would fail
  -- because that table is created by migration 011, which runs after
  -- this script on Postgres. Same split as the pack tables themselves.
  -- how this desk costs its inventory: 'weighted_average' or 'fifo'. NULL
  -- means "follow the jurisdiction pack's suggestion". Migration 014 adds it
  -- to existing databases; it is here because the test database is built from
  -- this constant rather than from the migrations.
  cost_method text,
  -- what this desk reports and identifies at, and how long it keeps the
  -- paperwork. NULL on every one of them means "follow the jurisdiction
  -- pack" — the pack states the mandate, the desk may only tighten it.
  -- Migration 016 adds them to existing databases; they are here because
  -- the test database is built from this constant rather than from the
  -- migrations. See server/src/ledger/thresholds.ts.
  report_threshold numeric(24,2),
  id_threshold numeric(24,2),
  aggregation_hours integer,
  retention_years integer,
  -- which currencies this desk trades, beside the one its books are kept
  -- in. NULL means nobody has stated a set and the resolver falls back to
  -- what the branch's rate board already quotes. Migration 020 adds it to
  -- existing databases; it is here because the test database is built from
  -- this constant rather than from the migrations. The CHECK constraint
  -- lives with the migration — see server/src/ledger/currencies.ts for why
  -- minor units are deliberately NOT a column.
  traded_currencies text[],
  -- the ID types this shop accepts, as catalogue codes. NULL means
  -- "follow the jurisdiction pack". Migration 047 adds it, with the
  -- CHECK constraint; it is here because the test database is built
  -- from this constant rather than from the migrations. See
  -- server/src/clients/accepted-id-types.ts.
  accepted_id_types text[],
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS cost_method text;
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS traded_currencies text[];
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS accepted_id_types text[];
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS report_threshold numeric(24,2);
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS id_threshold numeric(24,2);
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS aggregation_hours integer;
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS retention_years integer;
-- Shop reporting zone. Migration 100 on Postgres. PGlite needs both the
-- nullable column and the check here; boot runs before migrations on PG.
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS timezone text;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'legal_entities'::regclass
      AND conname = 'legal_entities_timezone_nonblank'
  ) THEN
    ALTER TABLE legal_entities ADD CONSTRAINT legal_entities_timezone_nonblank
      CHECK (timezone IS NULL OR btrim(timezone) <> '');
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS legal_entities_tenant_idx ON legal_entities(tenant_id);
CREATE TABLE IF NOT EXISTS branches (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  name text NOT NULL,
  timezone text NOT NULL DEFAULT 'America/Toronto',
  created_at timestamptz NOT NULL DEFAULT now()
);
-- Serbia airside or casino counter. Migration 033 on Postgres. Default
-- false so a branch that never sets it does not demand ID on every deal.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS airside_or_casino boolean NOT NULL DEFAULT false;
-- Rates v2.5 Auto-publish. Migration 065 on Postgres. Off until staff turn it on.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS auto_publish_rates boolean NOT NULL DEFAULT false;
-- Rates v2.5 Lock rates. Migration 067 on Postgres. Null is unlocked.
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rates_locked_at timestamptz;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rates_locked_until timestamptz;
CREATE TABLE IF NOT EXISTS held_deals (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  branch_id text NOT NULL,
  held_by text NOT NULL,
  customer text,
  deal jsonb NOT NULL DEFAULT '{}'::jsonb,
  held_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  released_at timestamptz,
  released_by text,
  release_reason text
);
CREATE INDEX IF NOT EXISTS held_deals_open_idx ON held_deals (tenant_id, branch_id, held_by) WHERE released_at IS NULL;
ALTER TABLE legal_entities ADD COLUMN IF NOT EXISTS held_deal_keep_minutes integer;
ALTER TABLE branches ADD COLUMN IF NOT EXISTS rates_locked_by text;
CREATE INDEX IF NOT EXISTS branches_entity_idx ON branches(legal_entity_id);
CREATE TABLE IF NOT EXISTS workspaces (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  branch_id text NOT NULL REFERENCES branches(id),
  till_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workspaces_branch_till_idx ON workspaces(branch_id, till_id);
CREATE TABLE IF NOT EXISTS staff_users (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  branch_id text NOT NULL REFERENCES branches(id),
  staff_id text NOT NULL,
  name text NOT NULL,
  role staff_role NOT NULL,
  authorized_branch_ids jsonb NOT NULL DEFAULT '[]',
  password_hash text NOT NULL,
  must_change_password boolean NOT NULL DEFAULT false,
  password_updated_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_tenant_staffid_idx ON staff_users(tenant_id, staff_id);
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS password_updated_at timestamptz;
-- the till PIN, hashed. Held here rather than in the desk's saved state, which
-- the browser downloads whole — see routes/tenantState.ts for the migration.
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS pin_hash text;
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS pin_set_at timestamptz;
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS pin_must_change boolean NOT NULL DEFAULT false;
-- the human identifier a person quotes to support and signs in with. Unique
-- where set; Postgres allows many NULLs, so accounts predating it keep working.
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS cd_id text;
CREATE UNIQUE INDEX IF NOT EXISTS staff_cd_id_idx ON staff_users(cd_id);
-- the work email the welcome goes to when the staff id is a username. A
-- contact, not a sign-in name: not unique, never looked up at sign-in.
ALTER TABLE staff_users ADD COLUMN IF NOT EXISTS email text;
-- usernames are free on every desk, so they are looked up across tenants
CREATE INDEX IF NOT EXISTS staff_users_staff_id_lower_idx ON staff_users (lower(staff_id));
CREATE TABLE IF NOT EXISTS password_resets (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES staff_users(id),
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS password_resets_user_idx ON password_resets(user_id);
CREATE TABLE IF NOT EXISTS signin_failures (
  bucket text PRIMARY KEY,
  failures integer NOT NULL,
  window_started_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS login_challenges (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS login_challenges_user_idx ON login_challenges(user_id);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id text NOT NULL REFERENCES staff_users(id),
  workspace_id text REFERENCES workspaces(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS platform_mfa_at timestamptz;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS step_up_at timestamptz;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS desk_locked_at timestamptz;
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS staff_identities (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  staff_user_id text NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('google', 'microsoft')),
  issuer text NOT NULL,
  subject text NOT NULL,
  ms_tid text,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text,
  last_used_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS staff_identities_tenant_subject_idx ON staff_identities (tenant_id, issuer, subject);
CREATE UNIQUE INDEX IF NOT EXISTS staff_identities_user_provider_idx ON staff_identities (staff_user_id, provider);
CREATE INDEX IF NOT EXISTS staff_identities_subject_idx ON staff_identities (provider, subject);
CREATE INDEX IF NOT EXISTS staff_identities_ms_tid_idx ON staff_identities (provider, ms_tid, subject);
CREATE TABLE IF NOT EXISTS staff_passkeys (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  staff_user_id text NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  credential_id text NOT NULL UNIQUE,
  public_key text NOT NULL,
  sign_count integer NOT NULL DEFAULT 0,
  transports jsonb NOT NULL DEFAULT '[]',
  aaguid text NOT NULL DEFAULT '',
  backup_eligible boolean NOT NULL DEFAULT false,
  backup_state boolean NOT NULL DEFAULT false,
  label text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS staff_passkeys_user_idx ON staff_passkeys (staff_user_id);
CREATE TABLE IF NOT EXISTS auth_challenges (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  purpose text NOT NULL CHECK (purpose IN ('oidc_signin', 'oidc_link', 'passkey_register', 'passkey_auth', 'stepup')),
  challenge_hash text NOT NULL,
  nonce text,
  verifier text,
  provider text,
  return_to text,
  issuer text,
  subject text,
  ms_tid text,
  staff_user_id text REFERENCES staff_users(id) ON DELETE CASCADE,
  session_hash text,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS auth_challenges_hash_idx ON auth_challenges (purpose, challenge_hash);
CREATE TABLE IF NOT EXISTS staff_recovery_codes (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  staff_user_id text NOT NULL REFERENCES staff_users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS staff_recovery_codes_user_idx ON staff_recovery_codes (staff_user_id);
CREATE TABLE IF NOT EXISTS staff_totp (
  staff_user_id text PRIMARY KEY REFERENCES staff_users(id) ON DELETE CASCADE,
  tenant_id text NOT NULL REFERENCES tenants(id),
  secret_enc text NOT NULL,
  enrolled_at timestamptz,
  last_step integer
);
CREATE TABLE IF NOT EXISTS audit_events (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  branch_id text NOT NULL,
  actor_id text,
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS audit_scope_idx ON audit_events(tenant_id, branch_id, at);
CREATE TABLE IF NOT EXISTS rate_boards (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  branch_id text NOT NULL REFERENCES branches(id),
  buy_margin numeric(24,12) NOT NULL,
  sell_margin numeric(24,12) NOT NULL,
  board_rows jsonb NOT NULL,
  board_order jsonb,
  published_by text,
  market_snapshot_id text,
  published_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rate_boards_branch_idx ON rate_boards(branch_id, published_at);
ALTER TABLE rate_boards
  ALTER COLUMN buy_margin TYPE numeric(24,12) USING buy_margin::numeric(24,12),
  ALTER COLUMN sell_margin TYPE numeric(24,12) USING sell_margin::numeric(24,12);
CREATE TABLE IF NOT EXISTS stripe_customers (
  tenant_id text PRIMARY KEY REFERENCES tenants(id),
  stripe_customer_id text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS stripe_subscriptions (
  stripe_subscription_id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  stripe_customer_id text NOT NULL,
  price_id text,
  plan text,
  status text NOT NULL,
  cancel_at_period_end boolean NOT NULL DEFAULT false,
  current_period_end timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stripe_subscriptions_tenant_idx ON stripe_subscriptions(tenant_id, updated_at);
CREATE TABLE IF NOT EXISTS stripe_invoices (
  stripe_invoice_id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  stripe_customer_id text NOT NULL,
  stripe_subscription_id text,
  status text,
  currency text,
  amount_due integer,
  amount_paid integer,
  tax integer,
  hosted_invoice_url text,
  invoice_pdf text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stripe_invoices_tenant_idx ON stripe_invoices(tenant_id, updated_at);
CREATE TABLE IF NOT EXISTS stripe_events (
  stripe_event_id text PRIMARY KEY,
  type text NOT NULL,
  object_id text,
  tenant_id text REFERENCES tenants(id),
  livemode boolean NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS stripe_events_tenant_idx ON stripe_events(tenant_id, received_at);
CREATE TABLE IF NOT EXISTS market_rates (
  id text PRIMARY KEY,
  provider text NOT NULL,
  mids jsonb NOT NULL,
  provider_timestamp text,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS market_rates_fetched_idx ON market_rates(fetched_at);
/* ---- the desk's customer files ---------------------------------------

   Mirrors migration 019, which is where all the reasoning lives. These
   are here because the embedded database is built from this constant and
   does NOT run migrations, so a table that exists only in a migration
   file does not exist in dev or in the unit suite at all.

   What is deliberately NOT mirrored here is the one statement in 019
   that touches ledger_customers — the client_id column that joins
   the desk's record to the ledger's counter row. That table is created
   by the ledger migration and so has never existed on the embedded
   database; adding a column to a table that is not there would fail the
   bootstrap for every dev machine. It follows that the client ROUTES are
   registered only where the ledger's are (see app.ts): scoping is per
   legal entity, but the join is per till and the till's table lives with
   the migrations.

   The IDENTIFYING / SIGNAL split, why a name is not a key, what a reveal
   records and what retention obliges are all written down once, in
   019_client_records.sql and docs/CLIENT_RECORDS.md. Do not restate them
   here — two copies of that reasoning is how the two halves start
   disagreeing. */
CREATE TABLE IF NOT EXISTS desk_clients (
  client_id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id),
  legal_entity_id text NOT NULL REFERENCES legal_entities(id),
  -- identifying
  display_name text NOT NULL,
  date_of_birth date,
  address_line text,
  city text,
  postal_code text,
  email text,
  phone text,
  notes text,
  -- signal
  kind text NOT NULL DEFAULT 'individual' CHECK (kind IN ('individual','business')),
  region text,
  country text,
  occupation text,
  risk_rating text NOT NULL DEFAULT 'normal' CHECK (risk_rating IN ('low','normal','medium','high')),
  verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified','identified','verified','expired')),
  verified_at timestamptz,
  screening_outcome text CHECK (screening_outcome IS NULL OR screening_outcome IN ('clear','hit','pending')),
  screening_matched text,
  screened_at timestamptz,
  incorporation_date date,
  incorporation_jurisdiction text,
  nature_of_business text,
  contact_name text,
  contact_title text,
  -- NOT unique, and must never become unique: two customers legitimately
  -- share a name. It exists so a collision is visible instead of silent.
  name_key text GENERATED ALWAYS AS (lower(regexp_replace(btrim(display_name), '\\s+', ' ', 'g'))) STORED,
  possible_duplicate boolean NOT NULL DEFAULT false,
  duplicate_reason text,
  -- reserved for cross-desk matching, written by nothing. See 019.
  network_match_hash text,
  network_match_hash_version integer,
  created_by text,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS desk_clients_entity_idx ON desk_clients (tenant_id, legal_entity_id, name_key);
CREATE INDEX IF NOT EXISTS desk_clients_entity_updated_idx ON desk_clients (tenant_id, legal_entity_id, updated_at DESC);
CREATE INDEX IF NOT EXISTS desk_clients_network_hash_idx ON desk_clients (network_match_hash) WHERE network_match_hash IS NOT NULL;
CREATE TABLE IF NOT EXISTS desk_client_aliases (
  alias_id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES desk_clients(client_id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  alias text NOT NULL,
  alias_key text GENERATED ALWAYS AS (lower(regexp_replace(btrim(alias), '\\s+', ' ', 'g'))) STORED,
  alias_kind text NOT NULL DEFAULT 'also_known_as'
    CHECK (alias_kind IN ('legacy_name_key','former_name','also_known_as')),
  created_by text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS desk_client_aliases_unique ON desk_client_aliases (client_id, alias_key, alias_kind);
CREATE INDEX IF NOT EXISTS desk_client_aliases_lookup_idx ON desk_client_aliases (tenant_id, legal_entity_id, alias_key);
CREATE TABLE IF NOT EXISTS desk_client_identity_documents (
  document_id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES desk_clients(client_id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  doc_type text NOT NULL,
  doc_number text,
  issuing_jurisdiction text,
  issued_on date,
  expires_on date,
  is_primary boolean NOT NULL DEFAULT false,
  created_by text,
  updated_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS desk_client_documents_client_idx ON desk_client_identity_documents (client_id, is_primary DESC, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS desk_client_documents_one_primary ON desk_client_identity_documents (client_id) WHERE is_primary;
CREATE TABLE IF NOT EXISTS desk_client_images (
  image_id text PRIMARY KEY,
  client_id text NOT NULL REFERENCES desk_clients(client_id) ON DELETE CASCADE,
  tenant_id text NOT NULL,
  legal_entity_id text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('identity_document','client_photograph','supporting_file')),
  document_id text REFERENCES desk_client_identity_documents(document_id) ON DELETE CASCADE,
  content_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size > 0),
  sha256 text NOT NULL,
  bytes bytea NOT NULL,
  label text,
  file_name text,
  captured_by text,
  captured_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT desk_client_images_purpose_shape CHECK (
    (purpose = 'identity_document' AND document_id IS NOT NULL) OR
    (purpose = 'client_photograph' AND document_id IS NULL) OR
    (purpose = 'supporting_file' AND document_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS desk_client_images_client_idx ON desk_client_images (client_id, purpose, captured_at DESC);
CREATE INDEX IF NOT EXISTS desk_client_images_document_idx ON desk_client_images (document_id) WHERE document_id IS NOT NULL;
-- Inquiry to shop map. Migration 049. PGlite does not run SQL migrations.
CREATE TABLE IF NOT EXISTS idv_inquiries (
  reference_id text PRIMARY KEY,
  shop_id text NOT NULL,
  branch_id text NOT NULL,
  teller_id text NOT NULL,
  provider text NOT NULL,
  provider_ref text NOT NULL,
  status text NOT NULL DEFAULT 'starting',
  client_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_ref)
);
ALTER TABLE idv_inquiries ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'starting';
ALTER TABLE idv_inquiries ADD COLUMN IF NOT EXISTS client_id text;
CREATE TABLE IF NOT EXISTS idv_events (
  event_id text PRIMARY KEY,
  provider text NOT NULL,
  provider_ref text NOT NULL,
  reference_id text NOT NULL REFERENCES idv_inquiries(reference_id),
  shop_id text NOT NULL,
  branch_id text NOT NULL,
  teller_id text NOT NULL,
  outcome text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idv_events_shop_idx ON idv_events (shop_id);
/* Identity-verification settings per shop (migration 050). PGlite skips SQL migrations. */
CREATE TABLE IF NOT EXISTS idv_shop_config (
  shop_id text PRIMARY KEY REFERENCES legal_entities(id),
  provider text NOT NULL DEFAULT 'persona',
  api_key_ref text,
  template_id text,
  retention_days integer,
  checks_enabled boolean NOT NULL DEFAULT false,
  CONSTRAINT idv_shop_config_provider_shape CHECK (
    provider ~ '^[a-z][a-z0-9_-]{0,31}$'
  ),
  CONSTRAINT idv_shop_config_retention_days CHECK (
    retention_days IS NULL OR (retention_days BETWEEN 1 AND 3650)
  ),
  CONSTRAINT idv_shop_config_api_key_ref_shape CHECK (
    api_key_ref IS NULL OR api_key_ref ~ '^[A-Z][A-Z0-9_]{2,63}$'
  ),
  CONSTRAINT idv_shop_config_template_id_shape CHECK (
    template_id IS NULL OR (
      char_length(template_id) BETWEEN 1 AND 80
      AND template_id ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'
    )
  )
);
CREATE TABLE IF NOT EXISTS server_errors (
  fingerprint text PRIMARY KEY,
  kind text NOT NULL,
  name text NOT NULL,
  sql_state text,
  where_at text NOT NULL,
  method text,
  status integer,
  frames jsonb NOT NULL DEFAULT '[]',
  count integer NOT NULL DEFAULT 1,
  first_seen timestamptz NOT NULL DEFAULT now(),
  last_seen timestamptz NOT NULL DEFAULT now(),
  last_commit text,
  resolved_at timestamptz
);
CREATE INDEX IF NOT EXISTS server_errors_last_seen_idx ON server_errors(last_seen);
`;

/** App schema plus ledger migrations, on the connection string the caller passes.
    A caller can stop before the last migration to rehearse an upgrade. */
export async function provisionPostgres(
  connectionString: string,
  configuredMigrations?: readonly Migration[],
) {
  const pool = new pg.Pool({ connectionString });
  attachPoolErrorHandler(pool);
  const typeExists = await pool.query(`SELECT 1 FROM pg_type WHERE typname = 'staff_role'`);
  if (typeExists.rows.length === 0) await pool.query(ENUM_DDL);
  await pool.query(DDL);
  await runMigrations(pool, configuredMigrations);
  return pool;
}

export async function createDb(): Promise<DbHandle> {
  const url = process.env.DATABASE_URL;
  if (url) {
    const pool = await provisionPostgres(url);
    const db = drizzlePg(pool, { schema });
    return { db, pool, close: () => pool.end() };
  }
  // embedded Postgres — file-backed in dev so data survives restarts,
  // pure in-memory when PGLITE_MEMORY=1 (tests)
  const dataDir = process.env.PGLITE_MEMORY === "1" ? undefined : process.env.PGLITE_DIR ?? "./.pgdata";
  const client = dataDir ? new PGlite(dataDir) : new PGlite();
  // idempotent bootstrap: the enum CREATE throws if it exists — probe just
  // that; the table DDL is IF NOT EXISTS throughout, so re-running it picks
  // up newly added tables in an existing data directory
  const typeExists = await client.query(`SELECT 1 FROM pg_type WHERE typname = 'staff_role'`);
  if (typeExists.rows.length === 0) {
    await client.exec(ENUM_DDL);
  }
  await client.exec(DDL);
  /* PGlite does not run SQL migrations. Postgres adds is_test_shop
     only in 056, so this file is applied here and not in the shared
     DDL. A leftover of the wrong shape raises, same as on Postgres. */
  await client.exec(
    await readFile(new URL("./migrations/056_tenant_test_shop.sql", import.meta.url), "utf8"),
  );
  /* The rate page and window screen tables, for the same reason. */
  await client.exec(
    await readFile(new URL("./migrations/062_rate_pages_and_screens.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/063_rate_page_content.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/064_rate_page_logo_and_screen_options.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/066_window_screen_last_seen.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/068_rate_page_domain_request.sql", import.meta.url), "utf8"),
  );
  /* Official-list snapshots. PGlite does not run the SQL migrations. */
  await client.exec(
    await readFile(new URL("./migrations/075_sanctions_lists.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/076_sanctions_reviews.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/077_sanctions_review_rules.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/081_idv_check_records.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/085_idv_didit_provider.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/086_idv_counter_scan.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/088_idv_face_match_version.sql", import.meta.url), "utf8"),
  );
  await client.exec(await readFile(new URL("./migrations/080_signup_agreement_history.sql", import.meta.url), "utf8"));
  await client.exec(
    await readFile(new URL("./migrations/082_pep_answer_events.sql", import.meta.url), "utf8"),
  );
  await client.exec(
    await readFile(new URL("./migrations/083_staff_sign_in_identities.sql", import.meta.url), "utf8"),
  );
  /* The PIN step-up token table (CD-140, PR 2). PGlite does not run the SQL migrations. */
  await client.exec(
    await readFile(new URL("./migrations/099_step_up_tokens.sql", import.meta.url), "utf8"),
  );
  const db = drizzlePglite(client, { schema });
  return { db, pool: null, close: () => client.close() };
}

export { schema };
