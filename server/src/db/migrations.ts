import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { sql as dbSql } from "drizzle-orm";
import type pg from "pg";

export type Migration = readonly [migrationId: string, path: string];

export const migrations: readonly Migration[] = [
  ["001_ledger", "src/ledger/migration.sql"],
  ["002_quote_service", "src/db/migrations/002_quote_service.sql"],
  ["003_quote_transaction_lineage", "src/db/migrations/003_quote_transaction_lineage.sql"],
  ["004_ledger_workspace_provisioning", "src/db/migrations/004_ledger_workspace_provisioning.sql"],
  ["005_transaction_compliance_capture", "src/db/migrations/005_transaction_compliance_capture.sql"],
  ["006_till_control", "src/db/migrations/006_till_control.sql"],
  ["007_stripe_billing", "src/db/migrations/007_stripe_billing.sql"],
  ["008_password_reset", "src/db/migrations/008_password_reset.sql"],
  ["009_vault_control", "src/db/migrations/009_vault_control.sql"],
  ["010_cost_basis", "src/db/migrations/010_cost_basis.sql"],
  ["011_jurisdiction_packs", "src/db/migrations/011_jurisdiction_packs.sql"],
  ["012_jurisdiction_reports", "src/db/migrations/012_jurisdiction_reports.sql"],
  ["013_cross_currency_quotes", "src/db/migrations/013_cross_currency_quotes.sql"],
  ["014_cost_method_fifo", "src/db/migrations/014_cost_method_fifo.sql"],
  ["015_report_filing_record", "src/db/migrations/015_report_filing_record.sql"],
  ["016_desk_thresholds", "src/db/migrations/016_desk_thresholds.sql"],
  ["017_cheque_cashing", "src/db/migrations/017_cheque_cashing.sql"],
  ["018_obligations", "src/db/migrations/018_obligations.sql"],
  ["019_client_records", "src/db/migrations/019_client_records.sql"],
  ["020_traded_currencies", "src/db/migrations/020_traded_currencies.sql"],
  ["021_growth_pipeline", "src/db/migrations/021_growth_pipeline.sql"],
  ["022_growth_operations", "src/db/migrations/022_growth_operations.sql"],
  ["023_session_workspace", "src/db/migrations/023_session_workspace.sql"],
  ["024_storefront_holds_decimal", "src/db/migrations/024_storefront_holds_decimal.sql"],
  ["025_platform_mfa", "src/db/migrations/025_platform_mfa.sql"],
  ["026_client_supporting_files", "src/db/migrations/026_client_supporting_files.sql"],
  ["028_pack_rule_fields", "src/db/migrations/028_pack_rule_fields.sql"],
  ["029_pack_ca_v2", "src/db/migrations/029_pack_ca_v2.sql"],
  ["031_pack_eu_amlr", "src/db/migrations/031_pack_eu_amlr.sql"],
  /* 027 and 030 still belong to open drafts. 033 is Serbia. 034 is Australia. 035 is the United Kingdom. 036 is the United Arab Emirates. 037 is India. 038 is the Philippines. */
  ["033_serbia_pack", "src/db/migrations/033_serbia_pack.sql"],
  ["034_pack_au_v2", "src/db/migrations/034_pack_au_v2.sql"],
  ["035_pack_gb_v2", "src/db/migrations/035_pack_gb_v2.sql"],
  ["036_pack_ae_v2", "src/db/migrations/036_pack_ae_v2.sql"],
  ["037_pack_in_v1", "src/db/migrations/037_pack_in_v1.sql"],
  ["038_pack_ph_v1", "src/db/migrations/038_pack_ph_v1.sql"],
  /* 039 is the live-cheque index, now on main. 040 is the till mark.
     041 is claimed by open draft #132. 042 is #130.
     043 is #138. 044 is shop sign-in failure counts and the emailed-code marker. */
  ["039_live_cheque_paper", "src/db/migrations/039_live_cheque_paper.sql"],
  ["040_till_balance_generation", "src/db/migrations/040_till_balance_generation.sql"],
  ["044_signin_rate_limit", "src/db/migrations/044_signin_rate_limit.sql"],
  /* 045 is the default cheque schedule. Deleting this entry fails the backfill test. */
  ["045_cheque_fee_schedule", "src/db/migrations/045_cheque_fee_schedule.sql"],
  /* 046 is the work email on a staff account, and the case-folded staff id index. */
  ["046_staff_contact_email", "src/db/migrations/046_staff_contact_email.sql"],
  /* 047 is the ID types a shop accepts. NULL follows the pack. */
  ["047_accepted_id_types", "src/db/migrations/047_accepted_id_types.sql"],
  /* 048 is the unrounded expected saved beside a count's variance. */
  ["048_till_count_stored_expected", "src/db/migrations/048_till_count_stored_expected.sql"],
  /* 049 is the inquiry-to-shop map. 050 is the per-shop identity-verification config. */
  ["049_idv_inquiry_map", "src/db/migrations/049_idv_inquiry_map.sql"],
  ["050_idv_shop_config", "src/db/migrations/050_idv_shop_config.sql"],
  /* 051 is the inquiry status. 049 and 050 come first. */
  ["051_idv_inquiry_status", "src/db/migrations/051_idv_inquiry_status.sql"],
  /* 052 is identity-check credits. 050 and 051 are on main. */
  ["052_idv_credit_ledger", "src/db/migrations/052_idv_credit_ledger.sql"],
  /* 053 is the booking-error flag beside a prepared or filed LCTR. The filing row is not updated. */
  ["053_lctr_filing_flag", "src/db/migrations/053_lctr_filing_flag.sql"],
  /* 054 is the per-customer lock a reversal takes. A booking does not take it. */
  ["054_watch_customer_lock", "src/db/migrations/054_watch_customer_lock.sql"],
  /* 055 stores each structuring-watch acknowledgement in
     ledger_structuring_watch_acks. The session role is on the row.
     Update, delete, and truncate are refused. */
  ["055_structuring_ack", "src/db/migrations/055_structuring_ack.sql"],
  /* 056 marks a tenant as a staging test shop. Nothing sets it yet.
     055 is on main, so this file is 056. */
  ["056_tenant_test_shop", "src/db/migrations/056_tenant_test_shop.sql"],
  /* 057 is the handover audit fields. 056 is on main. */
  ["057_handover_audit_fields", "src/db/migrations/057_handover_audit_fields.sql"],
  /* 058 is the handover approver and the mid stored on the count. 057 is on this branch. */
  ["058_handover_approver_and_variances", "src/db/migrations/058_handover_approver_and_variances.sql"],
  /* 059 binds a till handover key to the actor and a hash of the body. 058 is on this branch. */
  ["059_handover_idempotency_actor", "src/db/migrations/059_handover_idempotency_actor.sql"],
  /* 060 is the insert-only staging marker and tenants.seeded_by (#609 PR B). */
  ["060_db_environment", "src/db/migrations/060_db_environment.sql"],
  /* 062 is each shop's public rate page and its window screens (Rates v2.5).
     061 is taken by the till settings PR. */
  ["062_rate_pages_and_screens", "src/db/migrations/062_rate_pages_and_screens.sql"],
  /* 063 is what the shop wrote for its rate page (the editor). */
  ["063_rate_page_content", "src/db/migrations/063_rate_page_content.sql"],
  /* 064 is the shop's logo and the window screen options. */
  ["064_rate_page_logo_and_screen_options", "src/db/migrations/064_rate_page_logo_and_screen_options.sql"],
  /* 065 is the Auto-publish switch on a branch (Rates v2.5). */
  ["065_branch_auto_publish_rates", "src/db/migrations/065_branch_auto_publish_rates.sql"],
  /* 066 is when a window screen was last seen (Rates v2.5). */
  ["066_window_screen_last_seen", "src/db/migrations/066_window_screen_last_seen.sql"],
  /* 067 is Lock rates on a branch (Rates v2.5). */
  ["067_branch_rates_lock", "src/db/migrations/067_branch_rates_lock.sql"],
  /* 068 is a rate page's custom domain request (Rates v2.5, Take it further). */
  ["068_rate_page_domain_request", "src/db/migrations/068_rate_page_domain_request.sql"],
  /* 072 is Early Access v2.1 on the application: the CurrencyDesk ID, the
     waitlist decision, the invite code and the place in line. 069 to 071
     are held by open PRs on main (#673 to #675). */
  ["072_enquiry_v2_1", "src/db/migrations/072_enquiry_v2_1.sql"],
  ["073_enquiry_sam", "src/db/migrations/073_enquiry_sam.sql"],
  ["074_idv_inquiry_client", "src/db/migrations/074_idv_inquiry_client.sql"],
  /* Keep the published full IDs: signup and sanctions independently reserved
     075–077. The runner keys/checksums and sorts the full ID, not its prefix. */
  ["075_sanctions_lists", "src/db/migrations/075_sanctions_lists.sql"],
  ["075_signup_accounts", "src/db/migrations/075_signup_accounts.sql"],
  ["076_sanctions_reviews", "src/db/migrations/076_sanctions_reviews.sql"],
  ["076_signup_email_code", "src/db/migrations/076_signup_email_code.sql"],
  ["077_sanctions_review_rules", "src/db/migrations/077_sanctions_review_rules.sql"],
  ["077_signup_pin", "src/db/migrations/077_signup_pin.sql"],
  ["078_signup_open", "src/db/migrations/078_signup_open.sql"],
  ["079_signup_every_deal_id", "src/db/migrations/079_signup_every_deal_id.sql"],
  ["080_signup_agreement_history", "src/db/migrations/080_signup_agreement_history.sql"],
  ["081_idv_check_records", "src/db/migrations/081_idv_check_records.sql"],
  /* PEP answers are an append-only log. 082 follows 081. */
  ["082_pep_answer_events", "src/db/migrations/082_pep_answer_events.sql"],
  /* 083 is linked staff identities, passkeys, sign-in challenges,
     recovery codes, and the owner authenticator. 082 is on staging. */
  ["083_staff_sign_in_identities", "src/db/migrations/083_staff_sign_in_identities.sql"],
  /* 084 seeds the platform tenant. Sign-in reads it and does not insert it. */
  ["084_platform_tenant", "src/db/migrations/084_platform_tenant.sql"],
  /* 085 names the identity provider on a check record. Existing rows stay persona. */
  ["085_idv_didit_provider", "src/db/migrations/085_idv_didit_provider.sql"],
  /* 086 is the counter ID scan: the method on the inquiry, and the teller's attestation. */
  ["086_idv_counter_scan", "src/db/migrations/086_idv_counter_scan.sql"],
  /* 088 stores the face-match statement version. 087 is the remote pre-verify method. */
  ["088_idv_face_match_version", "src/db/migrations/088_idv_face_match_version.sql"],
  /* 089 keeps server errors: one counted row per distinct failure, with no message and no URL. */
  ["089_server_errors", "src/db/migrations/089_server_errors.sql"],
  ["090_branch_rates_lock_until", "src/db/migrations/090_branch_rates_lock_until.sql"],
  ["091_held_deals", "src/db/migrations/091_held_deals.sql"],
  ["092_session_desk_lock", "src/db/migrations/092_session_desk_lock.sql"],
  ["093_onboarding_scrub_secrets", "src/db/migrations/093_onboarding_scrub_secrets.sql"],
  /* 100 is the optional shop reporting zone (CD-108). 093 to 099 are held by
     open PRs; the runner records each ID, so an earlier one arriving later
     still applies. */
  ["100_legal_entity_timezone", "src/db/migrations/100_legal_entity_timezone.sql"],

  /* 095 keeps the Bank of Canada's daily rate by date. 096 freezes it on a deal:
     the bank's date, the stale flag, and the sources a Canadian line can name.
     The bank's rate is the compliance rate, not the price. 097 records both
     rates on a Canadian deal, and whether a Bank of Canada series is dropped.
     The rate used and its own date stay in the columns 096 added. These were
     090, 091 and 093 before staging took 090 to 092; 093 and 094 are claimed
     by open PRs (#892, #870). The runner sorts the full id. */
  ["095_boc_daily_rates", "src/db/migrations/095_boc_daily_rates.sql"],
  ["096_canada_threshold_rate", "src/db/migrations/096_canada_threshold_rate.sql"],
  ["097_boc_threshold_record", "src/db/migrations/097_boc_threshold_record.sql"],

  /* 098 is the maker-checker rule on a takeover's approver (CD-140). A
     ledger table, so not run on PGlite, which has no ledger. */
  ["098_maker_checker_guard", "src/db/migrations/098_maker_checker_guard.sql"],
  /* 099 is the PIN step-up token table (CD-140, PR 2). */
  ["099_step_up_tokens", "src/db/migrations/099_step_up_tokens.sql"],
  /* 101 keeps the shop's pricing fee beside the fee charged, on the quote
     and on the posted deal, with who changed it, when and why (CD-14,
     GitHub #457). Ledger tables, so not run on PGlite. 092, 093, 094 and
     100 are taken by other open changes. */
  ["101_deal_fee_pricing", "src/db/migrations/101_deal_fee_pricing.sql"],
] as const;

type MigrationReader = {
  execute: (query: ReturnType<typeof dbSql>) => Promise<{ rows: ReadonlyArray<{ migration_id?: unknown }> }>;
};

/* Health must not keep a pooled connection. Postgres cancels the read.
   PGlite has no statement_timeout, so that path stops waiting in process. */
const MIGRATION_READ_TIMEOUT_MS = 1000;

function postgresPool(db: MigrationReader): pg.Pool | null {
  const client = (db as { session?: { client?: pg.Pool } }).session?.client;
  if (client && typeof client.connect === "function") return client;
  return null;
}

async function newestFromReader(db: MigrationReader): Promise<string | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const found = await Promise.race([
      db.execute(dbSql`
        SELECT migration_id FROM schema_migrations
        ORDER BY applied_at DESC, migration_id DESC
        LIMIT 1
      `),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), MIGRATION_READ_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
    const id = found.rows[0]?.migration_id;
    return typeof id === "string" && id.length > 0 ? id : null;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* Newest applied id, or null when the table is missing, the read fails
   (including a connect failure), or Postgres cancels it. Names only. */
export async function newestAppliedMigration(db: MigrationReader): Promise<string | null> {
  const pool = postgresPool(db);
  if (pool) return newestFromPostgres(pool);
  return newestFromReader(db);
}

export async function runMigrations(
  pool: pg.Pool,
  configuredMigrations: readonly Migration[] = migrations,
) {
  /* Before the runner's first query. Name only: no connection string. */
  console.log("opening database");
  const ordered = [...configuredMigrations].sort(([left], [right]) =>
    left.localeCompare(right),
  );
  if (new Set(ordered.map(([migrationId]) => migrationId)).size !== ordered.length)
    throw new Error("Duplicate migration identifier.");
  await pool.query("CREATE TABLE IF NOT EXISTS schema_migrations (migration_id text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())");
  for (const [migrationId, path] of ordered) {
    const sql = await readFile(resolve(process.cwd(), path), "utf8");
    const checksum = createHash("sha256").update(sql).digest("hex");
    const applied = await pool.query("SELECT checksum FROM schema_migrations WHERE migration_id=$1", [migrationId]);
    if (applied.rowCount) {
      if (applied.rows[0].checksum !== checksum) throw new Error(`Migration checksum drift: ${migrationId}`);
      continue;
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (migration_id,checksum) VALUES ($1,$2)", [migrationId, checksum]);
      await client.query("COMMIT");
      console.log(`migration applied: ${migrationId}`);
    } catch (error) { await client.query("ROLLBACK"); throw error; } finally { client.release(); }
  }
}

/* Below the runner. A pack test takes the first BEGIN in this file as the
   runner's transaction, so this read must not sit above that one.
   Own transaction so SET LOCAL dies with it. Always release the client. */
async function newestFromPostgres(pool: pg.Pool): Promise<string | null> {
  let client: pg.PoolClient | undefined;
  try {
    client = await pool.connect();
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 1000");
    const found = await client.query(
      "SELECT migration_id FROM schema_migrations ORDER BY applied_at DESC, migration_id DESC LIMIT 1",
    );
    await client.query("COMMIT");
    const id = found.rows[0]?.migration_id;
    return typeof id === "string" && id.length > 0 ? id : null;
  } catch {
    try { await client?.query("ROLLBACK"); } catch { /* the server already aborted it */ }
    return null;
  } finally {
    client?.release();
  }
}
