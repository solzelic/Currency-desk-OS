/* ============================================================
   CurrencyDesk server — database schema
   Scope hierarchy:
     tenant → legal entity → branch → workspace (till)
   The frontend maps these staff roles to its own labels (SRV2OS in
   os-src/cdos-signin.jsx and os-src/cdos-os.jsx).
   ============================================================ */
import { sql } from "drizzle-orm";
import { bigint, boolean, doublePrecision, index, integer, jsonb, numeric, pgEnum, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const staffRole = pgEnum("staff_role", [
  "teller",
  "supervisor",
  "compliance_officer",
  "branch_manager",
  "administrator",
  "auditor",
]);

export const tenants = pgTable("tenants", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  // purchased tier — decides which apps the OS unlocks and which APIs the
  // server serves. basic = rate board + live rates on the customer's site.
  plan: text("plan").notNull().default("premium"),
  // hosted storefront: served at /sites/<site_slug>; when the customer
  // points their domain's DNS here, requests for site_domain serve the
  // same site at their root (see src/sites.ts)
  siteSlug: text("site_slug"),
  siteDomain: text("site_domain"),
  // public storefront content the OS publishes: contact + hours the site
  // hydrates from — one source of truth for every shop we host
  siteConfig: jsonb("site_config").$type<SiteConfig>(),
  // onboarding answers captured at signup: regulator/country, home currency,
  // MSB number, address, compliance thresholds. The OS reads these as the
  // desk's starting configuration.
  setup: jsonb("setup").$type<Record<string, unknown>>(),
  // platform admin can freeze a desk (non-payment/abuse): a suspended desk's
  // people can't sign in. Reversible.
  suspended: boolean("suspended").notNull().default(false),
  /* Optional Microsoft tenant allowlist. Null means the shop has not
     turned it on. Migration 083. */
  msTenantAllowlist: jsonb("ms_tenant_allowlist").$type<string[] | null>(),
  /* Staging test shop. Migration 056. False unless signup verify
     is finishing a staging fresh shop. */
  isTestShop: boolean("is_test_shop").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/* Per-tenant OS working state — one JSON snapshot per desk. The buildless
   OS keeps its live state (rate board, ledger rows, clients, till counts,
   settings, texts…) in ~30 browser keys; this is the server-authoritative
   copy so a desk is REAL and durable: it hydrates from here on sign-in and
   writes back (debounced) as things change, isolated per tenant. Relational
   promotion of individual apps (ledger→book, texts→quotes) layers on later. */
export const tenantState = pgTable("tenant_state", {
  tenantId: text("tenant_id").primaryKey().references(() => tenants.id),
  state: jsonb("state").$type<Record<string, unknown>>().notNull().default({}),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  /* Bumped on every write. Two tellers on two machines each hold a whole
     copy of this document, so a save without a precondition silently erased
     whatever the other one had just done. The client sends back the version
     it last saw and a stale save is refused. */
  version: integer("version").notNull().default(0),
});

export interface SiteConfig {
  phone?: string;
  email?: string;
  address?: string;
  city?: string;
  region?: string;
  postal?: string;
  hours?: { days: string; hours: string }[];
  /* Hours by day, from the rate page editor: what says open or closed. */
  week?: OpeningDay[];
  updatedAt?: string;
}

export type TenantPlan = "basic" | "pro" | "premium";
export const TENANT_PLANS: TenantPlan[] = ["basic", "pro", "premium"];

/* Stripe is the commercial system of record. These projections contain only
   identifiers and billing state needed to operate CurrencyDesk — never card
   data, billing addresses, or raw webhook payloads. */
/* The people who run CurrencyDesk, as opposed to the people who run a desk.

   Was an environment variable. An env var has no roles, no record of who
   added whom, nothing to suspend, and it resets to the deploy config on
   every restart — which is also why the bootstrap password kept coming
   back. The table is authoritative; the env vars only seed it when it is
   empty. */
export const platformUsers = pgTable("platform_users", {
  email: text("email").primaryKey(),
  name: text("name"),
  role: text("role").notNull().default("support"),
  status: text("status").notNull().default("active"),
  addedBy: text("added_by"),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /* Authenticator secret, AES-256-GCM ciphertext. Null until enrollment
     is confirmed. Never the raw secret. */
  totpSecretEnc: text("totp_secret_enc"),
  totpEnrolledAt: timestamp("totp_enrolled_at", { withTimezone: true }),
  /* Last TOTP time-step accepted. A code inside the window is refused
     again so it cannot be replayed. */
  totpLastStep: integer("totp_last_step"),
});

/* One-time recovery codes for a platform operator. Only the scrypt hash
   is stored. used_at is set on the sign-in that consumes the code. */
export const platformMfaBackupCodes = pgTable(
  "platform_mfa_backup_codes",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull().references(() => platformUsers.email),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("platform_mfa_backup_codes_email_idx").on(t.email)],
);

/* Password proved, second factor not yet. The ticket the browser holds is
   not stored — this row is its SHA-256, same as a session. Enrollment
   keeps the encrypted secret here until a code confirms it, so a restart
   does not eat the setup the operator is in the middle of. */
export const platformMfaChallenges = pgTable(
  "platform_mfa_challenges",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull().references(() => platformUsers.email),
    /* The staff row that proved the password. A platform owner can be a
       desk staff id, so this is not assumed to live in tnt-platform. */
    staffUserId: text("staff_user_id").notNull(),
    purpose: text("purpose").notNull(),
    secretEnc: text("secret_enc"),
    backupHashes: jsonb("backup_hashes").$type<string[]>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("platform_mfa_challenges_email_idx").on(t.email)],
);

export const stripeCustomers = pgTable(
  "stripe_customers",
  {
    tenantId: text("tenant_id").primaryKey().references(() => tenants.id),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("stripe_customers_customer_idx").on(t.stripeCustomerId)],
);

export const stripeSubscriptions = pgTable(
  "stripe_subscriptions",
  {
    stripeSubscriptionId: text("stripe_subscription_id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    priceId: text("price_id"),
    plan: text("plan").$type<TenantPlan>(),
    status: text("status").notNull(),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("stripe_subscriptions_tenant_idx").on(t.tenantId, t.updatedAt)],
);

export const stripeInvoices = pgTable(
  "stripe_invoices",
  {
    stripeInvoiceId: text("stripe_invoice_id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    stripeCustomerId: text("stripe_customer_id").notNull(),
    stripeSubscriptionId: text("stripe_subscription_id"),
    status: text("status"),
    currency: text("currency"),
    amountDue: integer("amount_due"),
    amountPaid: integer("amount_paid"),
    tax: integer("tax"),
    hostedInvoiceUrl: text("hosted_invoice_url"),
    invoicePdf: text("invoice_pdf"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("stripe_invoices_tenant_idx").on(t.tenantId, t.updatedAt)],
);

export const stripeEvents = pgTable(
  "stripe_events",
  {
    stripeEventId: text("stripe_event_id").primaryKey(),
    type: text("type").notNull(),
    objectId: text("object_id"),
    tenantId: text("tenant_id").references(() => tenants.id),
    livemode: boolean("livemode").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (t) => [index("stripe_events_tenant_idx").on(t.tenantId, t.receivedAt)],
);

/* Opening a desk, in progress.

   Keyed on the APPLICATION, not on a tenant — because the whole point is
   that this happens BEFORE the desk exists. Somebody applies, we invite
   them, and then they work through it from their link. The desk is
   created at the end, out of these answers; tenantId is set at that
   moment and not before.

   `answers` holds only what somebody actually typed. What the application
   already told us, and what follows from it, is worked out on read (see
   src/onboarding/flow.ts) so that changing the country moves the regulator
   with it instead of leaving a stale copy nobody notices. */
export const onboarding = pgTable("onboarding", {
  enquiryId: text("enquiry_id").primaryKey(),
  answers: jsonb("answers").$type<Record<string, unknown>>().notNull().default({}),
  // stepId → who last touched it, so "did we do this or did they" survives
  touched: jsonb("touched").$type<Record<string, unknown>>().notNull().default({}),
  // steps with nothing to type: paperwork sighted, payment cleared
  marks: jsonb("marks").$type<Record<string, unknown>>().notNull().default({}),
  tenantId: text("tenant_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const legalEntities = pgTable(
  "legal_entities",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    name: text("name").notNull(),
    // MSB registration lives at the legal-entity level (per-jurisdiction)
    msbNumber: text("msb_number"),
    /* How long a held deal is kept, in minutes (migration 091). Null: one day. */
    heldDealKeepMinutes: integer("held_deal_keep_minutes"),
    jurisdiction: text("jurisdiction").notNull().default("FINTRAC"),
    /* Which country's rules this entity operates under, and the currency it
       keeps its books in. Installed from the country chosen at onboarding —
       see server/src/ledger/jurisdiction.ts. Nullable because entities
       created before packs existed are backfilled by migration 011. */
    homeCurrency: text("home_currency"),
    jurisdictionPackId: text("jurisdiction_pack_id"),
    jurisdictionPackVersion: integer("jurisdiction_pack_version"),
    /* How this desk costs its inventory — 'weighted_average' or 'fifo'.
       Nullable on purpose: NULL is not a missing value, it means "follow
       whatever the jurisdiction pack suggests", which is where a desk starts
       and stays until an owner decides otherwise. See migration 014. */
    costMethod: text("cost_method"),
    /* NULL follows branch zones. Migration 100; see entity-zone.ts. */
    timezone: text("timezone"),
    /* What this desk reports at, identifies at, aggregates over and keeps
       records for. Nullable for the same reason `costMethod` is: NULL means
       "follow the jurisdiction pack", which states the regulator's mandate.
       A desk may tighten any of these and may never loosen one — see
       migration 016 and server/src/ledger/thresholds.ts. Read as strings
       because they are numeric columns and node-postgres does not narrow
       arbitrary-precision numbers into a float. */
    reportThreshold: text("report_threshold"),
    idThreshold: text("id_threshold"),
    aggregationHours: integer("aggregation_hours"),
    retentionYears: integer("retention_years"),
    /* The currencies this desk trades, beside the one its books are kept
       in. Onboarding asks for these and has always used the answer to
       publish the opening rate board; until migration 020 it was never
       written anywhere the LEDGER could read, so the ledger kept its own
       four-currency opinion and a Philippine-corridor desk could not put
       a peso in a till. NULL means unstated, not empty — the resolver
       falls back to the branch's board. */
    tradedCurrencies: text("traded_currencies").array(),
    /* The ID types this shop accepts, as catalogue codes. NULL means
       follow the jurisdiction pack, which is where every desk starts.
       The owner changes it in Settings → Accepted IDs. Migration 047. */
    acceptedIdTypes: text("accepted_id_types").array(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("legal_entities_tenant_idx").on(t.tenantId)],
);

/* Identity-verification settings per shop (migration 050). */
export const idvShopConfig = pgTable("idv_shop_config", {
  shopId: text("shop_id").primaryKey().references(() => legalEntities.id),
  provider: text("provider").notNull().default("persona"),
  apiKeyRef: text("api_key_ref"),
  templateId: text("template_id"),
  templateIdTier3: text("template_id_tier3"),
  templateIdTier4: text("template_id_tier4"),
  privacyContact: text("privacy_contact"),
  privacyEmail: text("privacy_email"),
  privacyPhone: text("privacy_phone"),
  privacyPolicyUrl: text("privacy_policy_url"),
  faceCropEnabled: boolean("face_crop_enabled").notNull().default(true),
  retentionDays: integer("retention_days"),
  checksEnabled: boolean("checks_enabled").notNull().default(false),
});

export const branches = pgTable(
  "branches",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    legalEntityId: text("legal_entity_id").notNull().references(() => legalEntities.id),
    name: text("name").notNull(),
    timezone: text("timezone").notNull().default("America/Toronto"),
    /* Serbia, NBS exchange decision Point 21 notice item 4. Off unless
       this counter is airside or inside a casino. Other countries ignore
       it. Migration 033 adds the column on Postgres; the default keeps
       every existing branch off. */
    airsideOrCasino: boolean("airside_or_casino").notNull().default(false),
    /* Rates v2.5 Auto-publish: every market pull publishes this branch's
       board again, in the shop's home currency. Migration 065; off until
       staff who may change rates turn it on. */
    autoPublishRates: boolean("auto_publish_rates").notNull().default(false),
    /* Rates v2.5 Lock rates: while set, nobody publishes this branch's
       board and the market sync leaves it alone. Migration 067; null is
       unlocked. Who locked it is a staff id, for the screen and the log. */
    ratesLockedAt: timestamp("rates_locked_at", { withTimezone: true }),
    ratesLockedUntil: timestamp("rates_locked_until", { withTimezone: true }),
    ratesLockedBy: text("rates_locked_by"),
    /* Branch province. Unknown means the counter path only. Quebec is counter only. Migration 081. */
    province: text("province"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("branches_entity_idx").on(t.legalEntityId)],
);

// a workspace is a till/station within a branch — the finest scope unit
export const workspaces = pgTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    legalEntityId: text("legal_entity_id").notNull().references(() => legalEntities.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    tillId: text("till_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("workspaces_branch_till_idx").on(t.branchId, t.tillId)],
);

export const staffUsers = pgTable(
  "staff_users",
  {
    // human-memorable staff id ("a.singh") scoped per tenant; the login key
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    legalEntityId: text("legal_entity_id").notNull().references(() => legalEntities.id),
    // home branch; may be authorized into others
    branchId: text("branch_id").notNull().references(() => branches.id),
    staffId: text("staff_id").notNull(),
    /* The human identifier a person quotes to us and signs in with:
       CD-YORK-0042. Unique across the platform, so support can act on it
       without first asking which desk. Null until issued — every account
       created before the scheme existed keeps working on its staff id. */
    cdId: text("cd_id"),
    /* Where the welcome goes when the staff id is a username rather than an
       address. A contact, not a sign-in name: not unique, and sign-in never
       looks it up. Null for anyone added before it existed. */
    email: text("email"),
    name: text("name").notNull(),
    role: staffRole("role").notNull(),
    authorizedBranchIds: jsonb("authorized_branch_ids").$type<string[]>().notNull().default([]),
    passwordHash: text("password_hash").notNull(),
    // true while the password is a manager-issued temporary — the person is
    // forced to pick their own at next sign-in
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    passwordUpdatedAt: timestamp("password_updated_at", { withTimezone: true }),
    /* The 4-digit code that confirms it is really them before they take a
       drawer, switch accounts or void a ticket. Hashed like a password: it is
       short, so it is worth nobody — including us — being able to read it. */
    pinHash: text("pin_hash"),
    pinSetAt: timestamp("pin_set_at", { withTimezone: true }),
    /* True while the PIN on file is one somebody else issued. A PIN the owner
       read out is known by the owner, so it is a way in, not an identity —
       the person picks their own and this clears. */
    pinMustChange: boolean("pin_must_change").notNull().default(false),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("staff_tenant_staffid_idx").on(t.tenantId, t.staffId),
    uniqueIndex("staff_cd_id_idx").on(t.cdId),
    // a username is free on every desk, so it is looked up across tenants
    index("staff_users_staff_id_lower_idx").on(sql`lower(${t.staffId})`),
  ],
);

/* A password reset in flight.

   Only the hash of the code is kept, for the same reason sessions keep
   only the hash of the token: a leak of this table must not be a way in.

   One live reset per person — issuing a new code deletes the last, so
   "ask for another" is always safe advice and there is never a second
   code quietly still working. `attempts` is what makes six digits enough:
   the code dies on the fifth wrong guess, so the million-wide space is
   never walked. */
export const passwordResets = pgTable(
  "password_resets",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => staffUsers.id),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("password_resets_user_idx").on(t.userId)],
);

/* Wrong shop-sign-in passwords. One row per account (`acct:<user id>`)
   and one per client address (`ip:<address>`). A miss is its own bucket
   so an unknown id locks on the same sentence as a real one. Postgres,
   not a process map: a restart must not reset the count. */
export const signinFailures = pgTable("signin_failures", {
  bucket: text("bucket").primaryKey(),
  failures: integer("failures").notNull(),
  windowStartedAt: timestamp("window_started_at", { withTimezone: true }).notNull(),
});

/* Password proved, code not yet. The cookie is random; only its hash is
   stored. Checking a code requires this row. ON DELETE CASCADE so removing
   a staff user mid sign-in does not fail the foreign key. */
export const loginChallenges = pgTable(
  "login_challenges",
  {
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id").notNull().references(() => staffUsers.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    attempts: integer("attempts").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("login_challenges_user_idx").on(t.userId)],
);

export const sessions = pgTable(
  "sessions",
  {
    // stores only the SHA-256 of the session token — a DB leak can't replay sessions
    tokenHash: text("token_hash").primaryKey(),
    userId: text("user_id").notNull().references(() => staffUsers.id),
    workspaceId: text("workspace_id").references(() => workspaces.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    /* Set when this session completed platform-operator TOTP (or a backup
       code). Desk sessions leave it null. The panel requires it once the
       operator has enrolled. */
    platformMfaAt: timestamp("platform_mfa_at", { withTimezone: true }),
    /* Set by a fresh step-up. Linking and unlinking read it. A new
       sign-in does not copy it onto the next session. */
    stepUpAt: timestamp("step_up_at", { withTimezone: true }),
    /* Set by Lock desk, cleared by the same person's right PIN. While set,
       the server refuses the session's work (CD-319). */
    deskLockedAt: timestamp("desk_locked_at", { withTimezone: true }),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/* A Google or Microsoft account linked to one existing staff row.
   subject is Google's sub, or Microsoft's oid. ms_tid is Microsoft's
   tid. Email is not stored and is not a match key. */
export const staffIdentities = pgTable(
  "staff_identities",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    staffUserId: text("staff_user_id").notNull().references(() => staffUsers.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    msTid: text("ms_tid"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by"),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("staff_identities_tenant_subject_idx").on(t.tenantId, t.issuer, t.subject),
    uniqueIndex("staff_identities_user_provider_idx").on(t.staffUserId, t.provider),
    index("staff_identities_subject_idx").on(t.provider, t.subject),
    index("staff_identities_ms_tid_idx").on(t.provider, t.msTid, t.subject),
  ],
);

/* A passkey registered to a staff row. The credential id and the public
   key are stored. The attestation statement is not. */
export const staffPasskeys = pgTable(
  "staff_passkeys",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    staffUserId: text("staff_user_id").notNull().references(() => staffUsers.id, { onDelete: "cascade" }),
    credentialId: text("credential_id").notNull().unique(),
    publicKey: text("public_key").notNull(),
    signCount: integer("sign_count").notNull().default(0),
    transports: jsonb("transports").$type<string[]>().notNull().default([]),
    aaguid: text("aaguid").notNull().default(""),
    backupEligible: boolean("backup_eligible").notNull().default(false),
    backupState: boolean("backup_state").notNull().default(false),
    label: text("label").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("staff_passkeys_user_idx").on(t.staffUserId)],
);

/* Single-use sign-in, link, passkey, and step-up challenges.
   challenge_hash is the hash of the state or the cookie. The IdP
   access token and refresh token are not columns. */
export const authChallenges = pgTable(
  "auth_challenges",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    purpose: text("purpose").notNull(),
    challengeHash: text("challenge_hash").notNull(),
    nonce: text("nonce"),
    verifier: text("verifier"),
    provider: text("provider"),
    returnTo: text("return_to"),
    issuer: text("issuer"),
    subject: text("subject"),
    msTid: text("ms_tid"),
    staffUserId: text("staff_user_id").references(() => staffUsers.id, { onDelete: "cascade" }),
    sessionHash: text("session_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("auth_challenges_hash_idx").on(t.purpose, t.challengeHash)],
);

/* Owner recovery codes. scrypt hash only. Shown once, at issue. */
export const staffRecoveryCodes = pgTable(
  "staff_recovery_codes",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    staffUserId: text("staff_user_id").notNull().references(() => staffUsers.id, { onDelete: "cascade" }),
    codeHash: text("code_hash").notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("staff_recovery_codes_user_idx").on(t.staffUserId)],
);

/* Owner authenticator. secret_enc is ciphertext. enrolled_at stays
   null until a code from that secret verifies. */
export const staffTotp = pgTable("staff_totp", {
  staffUserId: text("staff_user_id").primaryKey().references(() => staffUsers.id, { onDelete: "cascade" }),
  tenantId: text("tenant_id").notNull().references(() => tenants.id),
  secretEnc: text("secret_enc").notNull(),
  enrolledAt: timestamp("enrolled_at", { withTimezone: true }),
  lastStep: integer("last_step"),
});

/* Rate board publications — APPEND-ONLY. A publication is the full board
   at a moment in time (same shape the prototype's converter reads):
   mids are CAD per 1 unit, margins are fractions (0.015 = 1.5%), a row's
   `spread` overrides the board margin for that currency. The current board
   is simply the newest row per branch; history is the compliance trail. */
export interface RateBoardRow {
  mid: number;
  spread?: number;
  show?: boolean;
  /* The shop pinned this rate (Pricing): the market sync never moves it. */
  pinned?: boolean;
}

export const rateBoards = pgTable(
  "rate_boards",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    legalEntityId: text("legal_entity_id").notNull().references(() => legalEntities.id),
    branchId: text("branch_id").notNull().references(() => branches.id),
    buyMargin: numeric("buy_margin", { precision: 24, scale: 12 }).notNull(),
    sellMargin: numeric("sell_margin", { precision: 24, scale: 12 }).notNull(),
    boardRows: jsonb("board_rows").$type<Record<string, RateBoardRow>>().notNull(),
    boardOrder: jsonb("board_order").$type<string[]>(),
    publishedBy: text("published_by"),
    marketSnapshotId: text("market_snapshot_id"),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("rate_boards_branch_idx").on(t.branchId, t.publishedAt)],
);

/* Market-rate snapshots — APPEND-ONLY. One row per provider pull; mids are
   CAD per 1 unit (board convention). The scheduler publishes a fresh board
   from the newest snapshot, preserving staff margins/spreads/order. */
/* Rates v2.5 (migration 062). Where a shop's published board is shown. */
export const shopRatePages = pgTable("shop_rate_pages", {
  tenantId: text("tenant_id").primaryKey().references(() => tenants.id, { onDelete: "cascade" }),
  slug: text("slug").notNull(),
  live: boolean("live").notNull().default(false),
  /* What the shop wrote for its page (migration 063). See rates/rate-page.ts. */
  content: jsonb("content").$type<RatePageContent>().notNull().default({}),
  /* The shop's logo, a checked PNG data URL, and when it changed (064). */
  logo: text("logo"),
  logoAt: timestamp("logo_at", { withTimezone: true }),
  /* A request to put the page on the shop's own domain, while the team
     works it (068). Null is none. */
  domainRequest: jsonb("domain_request").$type<DomainRequest | null>(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* Rates v2.5, Take it further: the domain a shop asked the team to point
   at its rate page, where it was bought, when, who asked, and the
   reference of the message in the team's inbox. */
export type DomainRequest = { domain: string; registrar: string; at: string; by: string; reference: string };

/* A day's opening hours, [opens, closes] in hours (9.5 is 9:30), or null
   for closed. A week is seven of them, Sunday first. */
export type OpeningDay = [number, number] | null;
export type RatePageContent = {
  name?: string;
  tagline?: string;
  show?: { converter?: boolean; hours?: boolean; compliance?: boolean };
  /* null or absent: the first six of the board, in board order. */
  codes?: string[] | null;
  regulator?: { name: string; number: string; officer: string };
  feeNote?: string;
};

export type WindowScreenKind = "tv" | "portrait" | "tablet" | "strip";
export type WindowScreenLayout = "one" | "two" | "rotate";
/* What shows on a screen; an absent key means shown (064). */
export type WindowScreenShow = { flags?: boolean; names?: boolean; clock?: boolean; logo?: boolean };
export type WindowScreenTheme = "light" | "dark";
export const windowScreens = pgTable("window_screens", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull().references(() => tenants.id),
  name: text("name").notNull(),
  kind: text("kind").$type<WindowScreenKind>().notNull(),
  layout: text("layout").$type<WindowScreenLayout>().notNull(),
  theme: text("theme").$type<WindowScreenTheme>().notNull(),
  currencies: jsonb("currencies").$type<string[]>().notNull().default([]),
  showHours: boolean("show_hours").notNull().default(true),
  show: jsonb("show").$type<WindowScreenShow>().notNull().default({}),
  token: text("token").notNull(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  retiredAt: timestamp("retired_at", { withTimezone: true }),
  /* When the screen last asked for its rates (066), for "On" at the desk. */
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
});

export const marketRates = pgTable(
  "market_rates",
  {
    id: text("id").primaryKey(),
    provider: text("provider").notNull(),
    mids: jsonb("mids").$type<Record<string, number>>().notNull(),
    providerTimestamp: text("provider_timestamp"),
    fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("market_rates_fetched_idx").on(t.fetchedAt)],
);

/* Pending signups — a business is creating a desk but hasn't verified
   their email yet. Held here (password already hashed, a hashed 6-digit
   code with a 10-min expiry) so an abandoned signup never creates an
   orphan tenant. On successful verification the tenant + owner are
   created and the row is deleted. */
export const pendingSignups = pgTable(
  "pending_signups",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    businessName: text("business_name").notNull(),
    ownerName: text("owner_name").notNull(),
    passwordHash: text("password_hash").notNull(),
    slug: text("slug").notNull(),
    onboarding: jsonb("onboarding").$type<Record<string, unknown>>(),
    codeHash: text("code_hash").notNull(),
    attempts: doublePrecision("attempts").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("pending_signups_email_idx").on(t.email)],
);

/* What the public site sends us: an application for early access, or a
   note from the contact page. Neither belongs to a tenant — the sender
   doesn't have one yet — so this table sits outside tenancy. The
   reference is what the site shows the sender to quote back at us. */
export const enquiries = pgTable(
  "enquiries",
  {
    id: text("id").primaryKey(),
    reference: text("reference").notNull(),
    kind: text("kind").$type<EnquiryKind>().notNull(),
    email: text("email").notNull(),
    name: text("name"),
    details: jsonb("details").$type<Record<string, unknown>>(),
    /* Where this application has got to. An application is not a message in
       an inbox — it is a thing an operator works, so the row carries its own
       progress rather than leaving it in somebody's head. */
    status: text("status").$type<EnquiryStatus>().notNull().default("new"),
    notes: text("notes"),
    /* Their place in the founding cohort — the number printed on the charter
       card they keep. Assigned once, when they apply, and never reused: the
       card says "on the record", so two people must never hold Nº 0007, and
       a number cannot come back to mean somebody else because an earlier
       applicant was turned down. Null for contact messages, which are not
       claims on a place. */
    charterNo: integer("charter_no"),
    /* The walkthrough. One permanent application the platform team can open
       any time to practise onboarding end to end. It is a real row with a
       real reference, because a rehearsal against a special case rehearses
       the special case — but it is kept out of every count, or the site
       would tell visitors a place had gone when none had. */
    isDemo: boolean("is_demo").notNull().default(false),
    /* The desk this application became. Set when a signup completes against
       the same address — the join that turns two unrelated lists into a
       funnel you can actually measure. */
    tenantId: text("tenant_id"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decidedBy: text("decided_by"),
    /* What an application is LIKE — "high volume", "toronto", "referred by
       jordan". Many, unordered, and they drive nothing: status is the single
       ordered value automation keys off, and mixing the two is how you end
       up with a stage called "high-volume-reviewing". */
    labels: jsonb("labels").$type<string[]>().notNull().default([]),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    /* A safety state, not an inferred fact. Once set, no automation may dial
       this lead; only a deliberate operator action may clear it. */
    doNotContact: boolean("do_not_contact").notNull().default(false),
    doNotContactAt: timestamp("do_not_contact_at", { withTimezone: true }),
    doNotContactBy: text("do_not_contact_by"),
    doNotContactReason: text("do_not_contact_reason"),
    /* Early Access v2.1 (migration 072). The CurrencyDesk ID minted when
       the application was accepted (enquiries/cd-id.ts), unique and never
       reused; null when waitlisted, for a contact message, and before v2.1. */
    cdId: text("cd_id"),
    /* The server's waitlist decision; null when accepted. */
    waitlistReason: text("waitlist_reason").$type<"outside-canada" | "not-fintrac-registered">(),
    /* A waitlisted shop outside Canada: its code to give another shop, and
       its place in line for its own country. */
    inviteCode: text("invite_code"),
    placeInLine: integer("place_in_line"),
    /* When the applicant asked SAM to call, in UTC, and the zone its
       calling hours were read in (enquiries/sam.ts, 073). */
    samCallAt: timestamp("sam_call_at", { withTimezone: true }),
    samCallZone: text("sam_call_zone"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("enquiries_reference_idx").on(t.reference),
    index("enquiries_kind_idx").on(t.kind, t.createdAt),
    index("enquiries_status_idx").on(t.status),
    index("enquiries_email_idx").on(t.email),
  ],
);
/* "signup" is Early Access v2.1 in open sign-up mode (OPEN_SIGNUP): an
   application with no founding-cohort place. */
export type EnquiryKind = "early_access" | "signup" | "contact";
/* reviewing → invited → accepted, with hold and declined as the two other
   ways out of review. "accepted" is not set by hand: it is what a completed
   signup means. "new" is only for rows that arrived before applications
   were acknowledged automatically — nothing lands there any more, and the
   ordering here is what the board's columns are drawn from. */
export type EnquiryStatus = "new" | "reviewing" | "hold" | "invited" | "accepted" | "declined";
export const ENQUIRY_STATUSES: EnquiryStatus[] = ["new", "reviewing", "hold", "invited", "accepted", "declined"];

/* Evidence for the permission to contact this applicant. Kept outside
   `details`: that blob is exactly what the applicant typed, while this row is
   server/browser evidence about how and when the form was submitted. */
export const enquiryContactConsents = pgTable(
  "enquiry_contact_consents",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    formVersion: text("form_version").notNull(),
    ipAddress: text("ip_address").notNull(),
    userAgent: text("user_agent"),
    timezone: text("timezone"),
    timezoneSource: text("timezone_source"),
    consentedAt: timestamp("consented_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("enquiry_contact_consents_idx").on(t.enquiryId, t.consentedAt)],
);

/* Consent to the SAM call, kept as evidence (Early Access v2.1, 073).
   Only ever inserted: a stop is another row, and the latest row is the
   answer (enquiries/sam.ts). */
export const enquiryCallConsents = pgTable(
  "enquiry_call_consents",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    event: text("event").$type<"consent" | "stop">().notNull(),
    phone: text("phone").notNull(),
    consentText: text("consent_text"),
    ipAddress: text("ip_address"),
    ipCountry: text("ip_country"),
    userAgent: text("user_agent"),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("enquiry_call_consents_idx").on(t.enquiryId, t.at)],
);

/* Sign-up v2.1 (migration 075): the owner's account before the desk exists,
   what they chose to sign in with, and one-use challenges. */
export type SignupState = "reserved" | "enrolling" | "verified" | "active";
export type CredentialKind = "passkey" | "google" | "microsoft" | "password";
export type ChallengePurpose = "passkey" | "google" | "microsoft";

export const signupAccounts = pgTable("signup_accounts", {
  enquiryId: text("enquiry_id").primaryKey().references(() => enquiries.id),
  accountId: text("account_id").notNull().unique(),
  state: text("state").$type<SignupState>().notNull().default("reserved"),
  emailVerifiedAt: timestamp("email_verified_at", { withTimezone: true }),
  lastStep: text("last_step"),
  /* 076: the one active email code, as a hash, and its limits. */
  codeHash: text("code_hash"),
  codeExpiresAt: timestamp("code_expires_at", { withTimezone: true }),
  codeAttempts: integer("code_attempts").notNull().default(0),
  codeSends: jsonb("code_sends").$type<number[]>().notNull().default([]),
  /* 077: the counter PIN, hashed. */
  pinHash: text("pin_hash"),
  pinSetAt: timestamp("pin_set_at", { withTimezone: true }),
  /* 078: the signed declaration, the plan, the card's SetupIntent. */
  confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  confirmedName: text("confirmed_name"),
  declarationVersion: text("declaration_version"),
  answersHash: text("answers_hash"),
  planChoice: jsonb("plan_choice").$type<Record<string, unknown>>(),
  stripeCustomerId: text("stripe_customer_id"),
  setupIntentId: text("setup_intent_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Immutable evidence, separate from mutable signup progress (080). */
export const signupAgreements = pgTable("signup_agreements", {
  id: text("id").primaryKey(),
  enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
  accountId: text("account_id").notNull().references(() => signupAccounts.accountId),
  kind: text("kind").$type<"desk" | "plan">().notNull(),
  signerName: text("signer_name").notNull(),
  declarationVersion: text("declaration_version").notNull(),
  answersHash: text("answers_hash").notNull(),
  record: jsonb("record").$type<Record<string, unknown>>().notNull(),
  signedAt: timestamp("signed_at", { withTimezone: true }).notNull().defaultNow(),
});

export const enrolmentSessions = pgTable(
  "enrolment_sessions",
  {
    tokenHash: text("token_hash").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("enrolment_sessions_enquiry_idx").on(t.enquiryId)],
);

export const signupCredentials = pgTable(
  "signup_credentials",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    kind: text("kind").$type<CredentialKind>().notNull(),
    attemptHash: text("attempt_hash").notNull(),
    verifiedAt: timestamp("verified_at", { withTimezone: true }),
    passkeyId: text("passkey_id").unique(),
    publicKey: text("public_key"),
    signCount: bigint("sign_count", { mode: "number" }),
    transports: jsonb("transports").$type<string[]>(),
    aaguid: text("aaguid"),
    backupEligible: boolean("backup_eligible"),
    backupState: boolean("backup_state"),
    deviceLabel: text("device_label"),
    ssoSubject: text("sso_subject"),
    ssoTenant: text("sso_tenant"),
    passwordHash: text("password_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("signup_credentials_enquiry_idx").on(t.enquiryId)],
);

export const signupChallenges = pgTable(
  "signup_challenges",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    purpose: text("purpose").$type<ChallengePurpose>().notNull(),
    challenge: text("challenge").notNull(),
    verifier: text("verifier"),
    nonce: text("nonce"),
    attemptHash: text("attempt_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("signup_challenges_idx").on(t.enquiryId, t.createdAt)],
);

/* One immutable snapshot per research attempt. A re-run adds a row; it never
   rewrites what the caller saw before an earlier conversation. */
export const enquiryResearchRuns = pgTable(
  "enquiry_research_runs",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    provider: text("provider").notNull(),
    model: text("model"),
    status: text("status").notNull(),
    summary: text("summary"),
    brief: jsonb("brief").$type<ResearchBrief>(),
    creditsUsed: integer("credits_used"),
    costCents: integer("cost_cents"),
    error: text("error"),
    createdBy: text("created_by").notNull(),
  },
  (t) => [index("enquiry_research_runs_idx").on(t.enquiryId, t.runAt)],
);

export type ResearchBrief = {
  executiveSummary: string;
  sourceCount: number;
  registryStatus: "possible_match" | "not_confirmed";
  talkingPoints: string[];
  openQuestions: string[];
  /* A call may only rely on research that independently named the business
     the applicant supplied. Older snapshots remain visible, but are not
     callable context merely because they happen to contain web text. */
  identity?: {
    businessName: string;
    websiteHost: string | null;
    verification: "exact_business_name";
  };
};

export const enquiryGrowthJobs = pgTable(
  "enquiry_growth_jobs",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    status: text("status").$type<"queued" | "running" | "completed" | "failed">().notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    availableAt: timestamp("available_at", { withTimezone: true }).notNull().defaultNow(),
    lockedAt: timestamp("locked_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    researchId: text("research_id").references(() => enquiryResearchRuns.id),
    error: text("error"),
    requestedBy: text("requested_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("enquiry_growth_jobs_queue_idx").on(t.status, t.availableAt, t.createdAt), index("enquiry_growth_jobs_enquiry_idx").on(t.enquiryId, t.createdAt)],
);

export const enquiryGrowthEvents = pgTable(
  "enquiry_growth_events",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    type: text("type").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    actor: text("actor").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("enquiry_growth_events_idx").on(t.enquiryId, t.createdAt)],
);

export const enquiryGrowthAssignments = pgTable(
  "enquiry_growth_assignments",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    assignedTo: text("assigned_to"),
    assignedBy: text("assigned_by").notNull(),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("enquiry_growth_assignments_idx").on(t.enquiryId, t.assignedAt)],
);

export type ResearchMethod = "web_search" | "website_read" | "registry" | "model_inference";
export const enquiryResearchFacts = pgTable(
  "enquiry_research_facts",
  {
    id: text("id").primaryKey(),
    researchId: text("research_id").notNull().references(() => enquiryResearchRuns.id),
    key: text("key").notNull(),
    value: text("value").notNull(),
    sourceUrl: text("source_url").notNull(),
    confidence: doublePrecision("confidence").notNull(),
    method: text("method").$type<ResearchMethod>().notNull(),
  },
  (t) => [index("enquiry_research_facts_idx").on(t.researchId)],
);

/* Reviewing is an event of its own. It does not mutate the run, which keeps
   the research history append-only. */
export const enquiryResearchReviews = pgTable(
  "enquiry_research_reviews",
  {
    id: text("id").primaryKey(),
    researchId: text("research_id").notNull().references(() => enquiryResearchRuns.id),
    reviewedBy: text("reviewed_by").notNull(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("enquiry_research_reviews_idx").on(t.researchId, t.reviewedAt)],
);

/* One row per attempted real-world call. `trigger_key` is the reservation:
   the provider is never contacted unless this insert wins. */
export const enquiryCalls = pgTable(
  "enquiry_calls",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull().references(() => enquiries.id),
    researchId: text("research_id").references(() => enquiryResearchRuns.id),
    triggerKey: text("trigger_key").notNull(),
    provider: text("provider").notNull(),
    agentId: text("agent_id").notNull(),
    providerCallId: text("provider_call_id"),
    conversationId: text("conversation_id"),
    phone: text("phone").notNull(),
    timezone: text("timezone").notNull(),
    status: text("status").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    placedAt: timestamp("placed_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    durationSeconds: integer("duration_seconds"),
    outcome: text("outcome"),
    recordingUrl: text("recording_url"),
    transcript: jsonb("transcript").$type<unknown[]>(),
    summary: text("summary"),
    error: text("error"),
    createdBy: text("created_by").notNull(),
  },
  (t) => [
    uniqueIndex("enquiry_calls_trigger_idx").on(t.triggerKey),
    index("enquiry_calls_enquiry_idx").on(t.enquiryId, t.requestedAt),
    uniqueIndex("enquiry_calls_conversation_idx").on(t.conversationId),
  ],
);

/* Operational switches must be reachable without a deploy. Values stay JSON
   so future settings do not require a new table shape. */
export const platformSettings = pgTable("platform_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").$type<Record<string, unknown>>().notNull(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/* SMS rate-hold quotes — a site visitor asks for a rate by text; the
   server prices it off the newest published board and HOLDS it for 30
   minutes. Status walks held → confirmed | expired | cancelled; expiry
   is computed on read, no scheduler needed. */
export const rateQuotes = pgTable(
  "rate_quotes",
  {
    id: text("id").primaryKey(),                    // customer-facing ref, "Q-4821"
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    phone: text("phone").notNull(),                 // normalized +E.164
    name: text("name"),
    haveCcy: text("have_ccy").notNull(),
    wantCcy: text("want_ccy").notNull(),
    haveAmount: numeric("have_amount", { precision: 24, scale: 2 }).notNull(),
    quotedRate: numeric("quoted_rate", { precision: 24, scale: 12 }).notNull(),   // want per 1 have
    receiveAmount: numeric("receive_amount", { precision: 24, scale: 2 }).notNull(),
    status: text("status").notNull().default("held"),
    smsStatus: text("sms_status").notNull().default("simulated"),
    smsText: text("sms_text").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("rate_quotes_tenant_idx").on(t.tenantId, t.createdAt)],
);

// append-only security audit (most rows are written by audit() in src/audit.ts)
export const auditEvents = pgTable(
  "audit_events",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    legalEntityId: text("legal_entity_id").notNull(),
    branchId: text("branch_id").notNull(),
    actorId: text("actor_id"),
    action: text("action").notNull(),
    detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("audit_scope_idx").on(t.tenantId, t.branchId, t.at)],
);

/* What we have written back to somebody who messaged us.

   Their note lives on `enquiries`; this is our side of the thread. Kept
   as rows rather than appended to a text field because each one has a
   sender, a time and a delivery result — "did that reply actually leave
   the building" is the question you ask when a customer says they never
   heard back, and a blob of concatenated text cannot answer it.

   Outbound only, and deliberately so: nothing here receives email. When
   they reply it goes to the reply-to address, which is a real inbox a
   person reads — not into this table. The panel says so rather than
   implying a two-way thread it does not have. */
export const enquiryReplies = pgTable(
  "enquiry_replies",
  {
    id: text("id").primaryKey(),
    enquiryId: text("enquiry_id").notNull(),
    body: text("body").notNull(),
    /* Who wrote it. A staff id rather than a name, so it still resolves
       after somebody changes what they are called. */
    sentBy: text("sent_by").notNull(),
    /* sent | simulated | failed — the same three answers sendEmail gives.
       A reply that only reached a log file must not look like one that
       reached a person. */
    emailStatus: text("email_status").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("enquiry_replies_idx").on(t.enquiryId, t.createdAt)],
);

/* Server errors: one counted row per distinct failure. Written and read
   by src/monitoring/errors.ts. No message and no URL is ever stored. */
export const serverErrors = pgTable(
  "server_errors",
  {
    fingerprint: text("fingerprint").primaryKey(),
    kind: text("kind").notNull(),
    name: text("name").notNull(),
    sqlState: text("sql_state"),
    whereAt: text("where_at").notNull(),
    method: text("method"),
    status: integer("status"),
    frames: jsonb("frames").$type<string[]>().notNull().default([]),
    count: integer("count").notNull().default(1),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    lastCommit: text("last_commit"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("server_errors_last_seen_idx").on(t.lastSeen)],
);

/* Deals on hold, kept by the server (migration 091, CD-317). A held deal
   posts nothing and moves no cash; it ends when picked up, dropped,
   posted, or when expires_at passes. Rows are never deleted. */
export const heldDeals = pgTable(
  "held_deals",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull(),
    legalEntityId: text("legal_entity_id").notNull(),
    branchId: text("branch_id").notNull(),
    heldBy: text("held_by").notNull(),
    customer: text("customer"),
    deal: jsonb("deal").$type<Record<string, unknown>>().notNull().default({}),
    heldAt: timestamp("held_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedBy: text("released_by"),
    releaseReason: text("release_reason"),
  },
);

/* A PIN step-up token (CD-140, PR 2): minted by POST /api/staff/pin/verify
   for one action on one target, stored as a hash, spent once by the route
   that performs the action (server/src/routes/step-up.ts). Migration 099. */
export const staffStepUpTokens = pgTable(
  "staff_step_up_tokens",
  {
    id: text("id").primaryKey(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id),
    /* The PIN's owner (staff_users.id) and the session that asked. */
    staffId: text("staff_id").notNull(),
    issuedBy: text("issued_by").notNull(),
    action: text("action").notNull(),
    targetId: text("target_id").notNull(),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    usedBy: text("used_by"),
  },
  (t) => [index("staff_step_up_tokens_staff_idx").on(t.staffId, t.createdAt)],
);
