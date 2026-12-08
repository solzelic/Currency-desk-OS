/* Recorded KYC charges and the pack credit pool. Nothing here
   collects. Stripe is not called. Rows are written only while
   this process is the staging runtime.

   When the balance is shorter than the list price, the balance is
   used first and the rest is a per-check charge at list price.
   One row holds both parts. */

import { randomUUID } from "node:crypto";
import pg from "pg";
import { isStagingRuntime } from "../auth/staging-runtime.js";
import { civilTodayInZone } from "../civil-date.js";
import type { Db } from "../db/index.js";
import {
  CATALOG_VERSION,
  type CatalogItem,
  type ExampleMix,
  type Pack,
  catalogItem,
  itemAvailable,
  packByCode,
  wholeChecksForBalance,
} from "./catalog.js";
import {
  isComplianceOwner,
  liveAlertsPeriodAllowed,
  liveAlertsSku,
  mayWriteNewsHistory,
  type TierFlags,
} from "./policy.js";

export type Funding = "recorded" | "pack_pool" | "split";

export class KycRefused extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, status: number) {
    super(code);
    this.name = "KycRefused";
    this.code = code;
    this.status = status;
  }
}

export type ShopScope = {
  tenantId: string;
  legalEntityId: string;
  branchId: string;
  staffId: string;
  userId: string;
};

export type Split = {
  packCents: number;
  chargedCents: number;
  funding: Funding;
};

/** Use the remaining balance first. The rest stays at list price. */
export function splitAgainstBalance(listCents: number, balanceCents: number): Split {
  if (!Number.isInteger(listCents) || listCents < 0) throw new KycRefused("bad_amount", 400);
  if (!Number.isInteger(balanceCents) || balanceCents < 0) throw new KycRefused("bad_amount", 400);
  const packCents = Math.min(balanceCents, listCents);
  const chargedCents = listCents - packCents;
  const funding: Funding = packCents === 0 ? "recorded" : chargedCents === 0 ? "pack_pool" : "split";
  return { packCents, chargedCents, funding };
}

/** Rows are written only while this process is the staging runtime. */
export function chargesRecorded(env: NodeJS.ProcessEnv = process.env): boolean {
  return isStagingRuntime(undefined, env);
}

const BILLABLE = new Set(["pass", "returning_confirmed"]);

export function outcomeIsBillable(outcome: string): boolean {
  return BILLABLE.has(outcome);
}

type Client = pg.PoolClient;

async function withShop<T>(pool: pg.Pool, legalEntityId: string, fn: (client: Client) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`kyc-pack:${legalEntityId}`]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* already aborted */ }
    if (isUniqueViolation(error)) throw new KycRefused("conflict", 409);
    throw error;
  } finally {
    client.release();
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: string }).code === "23505";
}

async function ensureAudit(
  client: Client,
  scope: ShopScope,
  action: string,
  detail: Record<string, unknown>,
  matchKey: string,
) {
  const matchValue = detail[matchKey];
  if (typeof matchValue !== "string" || matchValue.length === 0) return;
  const found = await client.query(
    `SELECT 1 FROM audit_events
      WHERE tenant_id = $1 AND legal_entity_id = $2 AND action = $3 AND detail->>$4 = $5
      LIMIT 1`,
    [scope.tenantId, scope.legalEntityId, action, matchKey, matchValue],
  );
  if ((found.rowCount ?? 0) > 0) return;
  await client.query(
    `INSERT INTO audit_events (id, tenant_id, legal_entity_id, branch_id, actor_id, action, detail)
     VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb)`,
    [randomUUID(), scope.tenantId, scope.legalEntityId, scope.branchId, scope.userId, action, JSON.stringify(detail)],
  );
}

function cents(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) throw new KycRefused("bad_amount", 500);
  return n;
}

async function balanceOf(client: Client, legalEntityId: string): Promise<number> {
  const found = await client.query<{ balance: string }>(
    "SELECT COALESCE(SUM(amount_cents), 0)::text AS balance FROM kyc_pack_pool_ledger WHERE legal_entity_id = $1",
    [legalEntityId],
  );
  return cents(found.rows[0]?.balance ?? 0);
}

export type ChargeRow = {
  chargeId: string;
  sku: string;
  listCents: number;
  packCents: number;
  chargedCents: number;
  funding: Funding;
  recorded: true;
};

export type ChargeResult = ChargeRow | { recorded: false; reason: string; chargeId: null };

type DbCharge = {
  charge_id: string;
  legal_entity_id: string;
  sku: string;
  list_cents: string;
  pack_cents: string;
  charged_cents: string;
  funding: Funding;
};

function toCharge(row: DbCharge): ChargeRow {
  return {
    chargeId: row.charge_id,
    sku: row.sku,
    listCents: cents(row.list_cents),
    packCents: cents(row.pack_cents),
    chargedCents: cents(row.charged_cents),
    funding: row.funding,
    recorded: true,
  };
}

const CHARGE_COLS = "charge_id, legal_entity_id, sku, list_cents::text, pack_cents::text, charged_cents::text, funding";

async function chargeBy(client: Client, sql: string, args: unknown[]): Promise<DbCharge | null> {
  const found = await client.query<DbCharge>(sql, args);
  return found.rows[0] ?? null;
}

export type ChargeRef =
  | { recordId: string; inquiryId?: undefined; period?: undefined }
  | { inquiryId: string; recordId?: undefined; period?: undefined }
  | { period: string; recordId?: undefined; inquiryId?: undefined };

function periodOk(period: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(period);
}

async function findCharge(client: Client, scope: ShopScope, clientId: string, ref: ChargeRef): Promise<ChargeRow | null> {
  let row: DbCharge | null;
  if (ref.recordId) {
    row = await chargeBy(
      client,
      `SELECT ${CHARGE_COLS} FROM kyc_charges WHERE kind = 'charge' AND legal_entity_id = $1 AND record_id = $2`,
      [scope.legalEntityId, ref.recordId],
    );
  } else if (ref.inquiryId) {
    row = await chargeBy(
      client,
      `SELECT ${CHARGE_COLS} FROM kyc_charges WHERE kind = 'charge' AND legal_entity_id = $1 AND inquiry_id = $2`,
      [scope.legalEntityId, ref.inquiryId],
    );
  } else {
    row = await chargeBy(
      client,
      `SELECT ${CHARGE_COLS} FROM kyc_charges
        WHERE kind = 'charge' AND legal_entity_id = $1 AND client_id = $2 AND period = $3`,
      [scope.legalEntityId, clientId, ref.period],
    );
  }
  if (!row) return null;
  return toCharge(row);
}

const METHOD_SKU: Record<string, string> = {
  in_person: "in_person",
  returning_client: "recheck",
  counter_id_scan: "basic",
  id_and_selfie: "verified",
  id_selfie_database: "verified_plus",
  counter_full: "verified",
};

function skuFromCheck(method: string | null, stored: string | null): string | null {
  const fromMethod = method ? METHOD_SKU[method] ?? null : null;
  if (stored && fromMethod && stored !== fromMethod) return null;
  return stored || fromMethod;
}

async function writeCharge(
  client: Client,
  scope: ShopScope,
  clientId: string,
  item: CatalogItem,
  ref: ChargeRef,
  split: Split,
): Promise<ChargeRow> {
  const chargeId = `kyc_${randomUUID()}`;
  await client.query(
    `INSERT INTO kyc_charges (
       charge_id, tenant_id, legal_entity_id, branch_id, client_id, record_id, inquiry_id, period,
       sku, catalog_version, list_cents, discount_bps, pack_cents, charged_cents, funding, staff_id, kind
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,0,$12,$13,$14,$15,'charge')`,
    [
      chargeId, scope.tenantId, scope.legalEntityId, scope.branchId, clientId,
      ref.recordId ?? null, ref.inquiryId ?? null, ref.period ?? null,
      item.code, CATALOG_VERSION, item.listCents, split.packCents, split.chargedCents, split.funding, scope.staffId,
    ],
  );
  if (split.packCents > 0) {
    await client.query(
      `INSERT INTO kyc_pack_pool_ledger (
         entry_id, tenant_id, legal_entity_id, entry_type, amount_cents, sku, charge_id
       ) VALUES ($1,$2,$3,'use',$4,$5,$6)`,
      [`kpool_${randomUUID()}`, scope.tenantId, scope.legalEntityId, -split.packCents, item.code, chargeId],
    );
  }
  return {
    chargeId,
    sku: item.code,
    listCents: item.listCents,
    packCents: split.packCents,
    chargedCents: split.chargedCents,
    funding: split.funding,
    recorded: true,
  };
}

async function pricedItem(code: string, env: NodeJS.ProcessEnv): Promise<CatalogItem> {
  const item = catalogItem(code);
  if (!item || item.period !== "check") throw new KycRefused("unknown_sku", 400);
  if (!itemAvailable(item, env)) throw new KycRefused("not_available", 409);
  return item;
}

export type ChargeClaim = { sku?: string; clientId?: string; outcome?: string };

/** The charge is derived from this shop's check record. A failure is a
    result, not an exception, so it cannot block the check or the deal. */
export async function recordChargeForRecord(
  pool: pg.Pool,
  db: Db,
  scope: ShopScope,
  recordId: string,
  claim: ChargeClaim = {},
  env: NodeJS.ProcessEnv = process.env,
): Promise<ChargeResult> {
  if (!recordId) return { recorded: false, reason: "invalid_request", chargeId: null };
  const recordedShop = chargesRecorded(env);
  const fresh = { id: "" };
  try {
    const result: ChargeResult = await withShop(pool, scope.legalEntityId, async (client): Promise<ChargeResult> => {
      const found = await client.query<{ client_id: string; sku: string | null; method: string; result: string }>(
        `SELECT client_id, sku, method, result FROM idv_check_records
          WHERE record_id = $1 AND tenant_id = $2 AND legal_entity_id = $3`,
        [recordId, scope.tenantId, scope.legalEntityId],
      );
      const row = found.rows[0];
      if (!row) return { recorded: false, reason: "not_found", chargeId: null };
      const sku = skuFromCheck(row.method, row.sku);
      if (!sku) return { recorded: false, reason: "mismatch", chargeId: null };
      if (claim.sku && claim.sku !== sku) return { recorded: false, reason: "mismatch", chargeId: null };
      if (claim.clientId && claim.clientId !== row.client_id) return { recorded: false, reason: "mismatch", chargeId: null };
      if (claim.outcome && claim.outcome !== row.result) return { recorded: false, reason: "mismatch", chargeId: null };
      if (!outcomeIsBillable(row.result)) return { recorded: false, reason: "not_a_pass", chargeId: null };
      let item: CatalogItem;
      try {
        item = await pricedItem(sku, env);
      } catch (error) {
        if (error instanceof KycRefused) return { recorded: false, reason: error.code, chargeId: null };
        throw error;
      }
      const prior = await findCharge(client, scope, row.client_id, { recordId });
      if (prior) {
        await ensureAudit(client, scope, "kyc.charge_recorded", { chargeId: prior.chargeId, sku: prior.sku, listCents: prior.listCents }, "chargeId");
        return prior;
      }
      if (!recordedShop) return { recorded: false, reason: "real_shop", chargeId: null };
      const split = splitAgainstBalance(item.listCents, await balanceOf(client, scope.legalEntityId));
      const written = await writeCharge(client, scope, row.client_id, item, { recordId }, split);
      if (fresh.id.length === 0) fresh.id = written.chargeId;
      if (fresh.id === written.chargeId) {
        await ensureAudit(client, scope, "kyc.charge_recorded", { chargeId: written.chargeId, sku: written.sku, listCents: written.listCents }, "chargeId");
      }
      return written;
    });
    return result;
  } catch (error) {
    if (error instanceof KycRefused) return { recorded: false, reason: error.code, chargeId: null };
    return { recorded: false, reason: "not_recorded", chargeId: null };
  }
}

export async function recordLiveAlertsMonth(
  pool: pg.Pool,
  db: Db,
  scope: ShopScope,
  input: { clientId: string; period: string; now?: Date },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ChargeResult> {
  if (!input.clientId || !periodOk(input.period)) return { recorded: false, reason: "invalid_request", chargeId: null };
  const recordedShop = chargesRecorded(env);
  try {
    const written = await withShop(pool, scope.legalEntityId, async (client) => {
      const zoneRow = await client.query<{ timezone: string | null }>(
        "SELECT timezone FROM branches WHERE id = $1 AND legal_entity_id = $2",
        [scope.branchId, scope.legalEntityId],
      );
      const zone = zoneRow.rows[0]?.timezone || "America/Toronto";
      const today = civilTodayInZone(input.now ?? new Date(), zone);
      if (!liveAlertsPeriodAllowed(input.period, today)) {
        return { recorded: false as const, reason: "period", chargeId: null };
      }
      const flags = await readFlags(client, scope.legalEntityId, input.clientId);
      const sku = liveAlertsSku(flags);
      if (!sku) return { recorded: false as const, reason: flags.liveAlertsEnabled ? "not_eligible" : "not_enabled", chargeId: null };
      const item = catalogItem(sku)!;
      const prior = await findCharge(client, scope, input.clientId, { period: input.period });
      if (prior) {
        await ensureAudit(client, scope, "kyc.charge_recorded", { chargeId: prior.chargeId, sku: prior.sku, listCents: prior.listCents }, "chargeId");
        return prior;
      }
      if (!recordedShop) return { recorded: false as const, reason: "real_shop", chargeId: null };
      const split = splitAgainstBalance(item.listCents, await balanceOf(client, scope.legalEntityId));
      const charged = await writeCharge(client, scope, input.clientId, item, { period: input.period }, split);
      await ensureAudit(client, scope, "kyc.charge_recorded", { chargeId: charged.chargeId, sku: charged.sku, listCents: charged.listCents }, "chargeId");
      return charged;
    });
    return written;
  } catch (error) {
    if (error instanceof KycRefused) return { recorded: false, reason: error.code, chargeId: null };
    return { recorded: false, reason: "not_recorded", chargeId: null };
  }
}

export type PurchaseResult = {
  recorded: boolean;
  fresh: boolean;
  reason?: string;
  purchaseId: string | null;
  pack: string;
  cashCents: number;
  creditCents: number;
  balanceCents: number | null;
};

export async function buyPack(
  pool: pg.Pool,
  db: Db,
  scope: ShopScope,
  packCode: string,
  idempotencyKey: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PurchaseResult> {
  const pack: Pack | undefined = packByCode(packCode);
  if (!pack) throw new KycRefused("unknown_pack", 400);
  if (!idempotencyKey || idempotencyKey.length > 200) throw new KycRefused("invalid_request", 400);
  const recordedShop = chargesRecorded(env);
  const created = { id: "" };
  const result = await withShop(pool, scope.legalEntityId, async (client) => {
    const existing = await client.query<{ purchase_id: string; pack_code: string; cash_cents: string; credit_cents: string }>(
      `SELECT purchase_id, pack_code, cash_cents::text, credit_cents::text FROM kyc_pack_purchases
        WHERE legal_entity_id = $1 AND idempotency_key = $2`,
      [scope.legalEntityId, idempotencyKey],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].pack_code !== pack.code) throw new KycRefused("conflict", 409);
      const stored = existing.rows[0];
      await ensureAudit(client, scope, "kyc.pack_purchased", {
        purchaseId: stored.purchase_id, pack: stored.pack_code, creditCents: cents(stored.credit_cents),
      }, "purchaseId");
      return {
        recorded: true,
        fresh: false,
        purchaseId: stored.purchase_id,
        pack: stored.pack_code,
        cashCents: cents(stored.cash_cents),
        creditCents: cents(stored.credit_cents),
        balanceCents: await balanceOf(client, scope.legalEntityId),
      };
    }
    if (!recordedShop) {
      return {
        recorded: false,
        fresh: false,
        reason: "real_shop",
        purchaseId: null,
        pack: pack.code,
        cashCents: pack.cashCents,
        creditCents: pack.creditCents,
        balanceCents: null,
      };
    }
    const purchaseId = `kpack_${randomUUID()}`;
    if (created.id.length > 0) throw new KycRefused("conflict", 409);
    created.id = purchaseId;
    await client.query(
      `INSERT INTO kyc_pack_purchases (
         purchase_id, tenant_id, legal_entity_id, pack_code, cash_cents, credit_cents, catalog_version, purchased_by, idempotency_key
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [purchaseId, scope.tenantId, scope.legalEntityId, pack.code, pack.cashCents, pack.creditCents, CATALOG_VERSION, scope.staffId, idempotencyKey],
    );
    await client.query(
      `INSERT INTO kyc_pack_pool_ledger (
         entry_id, tenant_id, legal_entity_id, entry_type, amount_cents, pack_code, purchase_id
       ) VALUES ($1,$2,$3,'grant',$4,$5,$6)`,
      [`kpool_${randomUUID()}`, scope.tenantId, scope.legalEntityId, pack.creditCents, pack.code, purchaseId],
    );
    if (created.id !== purchaseId) throw new KycRefused("conflict", 409);
    await ensureAudit(client, scope, "kyc.pack_purchased", {
      purchaseId, pack: pack.code, creditCents: pack.creditCents,
    }, "purchaseId");
    return {
      recorded: true,
      fresh: true,
      purchaseId,
      pack: pack.code,
      cashCents: pack.cashCents,
      creditCents: pack.creditCents,
      balanceCents: await balanceOf(client, scope.legalEntityId),
    };
  });
  return { ...result, fresh: created.id.length > 0 && result.purchaseId === created.id };
}

export async function poolBalance(pool: pg.Pool, legalEntityId: string): Promise<{ balanceCents: number; exampleMix: ExampleMix }> {
  const client = await pool.connect();
  try {
    const balanceCents = await balanceOf(client, legalEntityId);
    return { balanceCents, exampleMix: wholeChecksForBalance(balanceCents) };
  } finally {
    client.release();
  }
}

const EMPTY_FLAGS: TierFlags = {
  businessRelationship: false,
  highRisk: false,
  newsOptIn: false,
  liveAlertsEnabled: false,
};

async function readFlags(client: Client, legalEntityId: string, clientId: string): Promise<TierFlags> {
  const found = await client.query<{
    business_relationship: boolean;
    high_risk: boolean;
    news_opt_in: boolean;
    live_alerts_enabled: boolean;
  }>(
    `SELECT business_relationship, high_risk, news_opt_in, live_alerts_enabled
       FROM kyc_client_tiers WHERE legal_entity_id = $1 AND client_id = $2`,
    [legalEntityId, clientId],
  );
  const row = found.rows[0];
  if (!row) return { ...EMPTY_FLAGS };
  return {
    businessRelationship: row.business_relationship,
    highRisk: row.high_risk,
    newsOptIn: row.news_opt_in,
    liveAlertsEnabled: row.live_alerts_enabled,
  };
}

export async function readClientTier(pool: pg.Pool, legalEntityId: string, clientId: string): Promise<TierFlags> {
  const client = await pool.connect();
  try {
    return await readFlags(client, legalEntityId, clientId);
  } finally {
    client.release();
  }
}

/** Sets business relationship or high risk. A clear needs the owner and a reason.
    News opt-in is not set here. Every set or clear is appended. */
export async function writeTierFlags(
  pool: pg.Pool,
  db: Db,
  scope: ShopScope,
  clientId: string,
  flags: { businessRelationship?: boolean; highRisk?: boolean },
  actor: { role: string; reason?: string },
): Promise<TierFlags> {
  const changes: Array<["business_relationship" | "high_risk", boolean]> = [];
  if (typeof flags.businessRelationship === "boolean") changes.push(["business_relationship", flags.businessRelationship]);
  if (typeof flags.highRisk === "boolean") changes.push(["high_risk", flags.highRisk]);
  if (!clientId || changes.length === 0) throw new KycRefused("invalid_request", 400);
  for (const [, value] of changes) {
    if (value !== true && value !== false) throw new KycRefused("invalid_request", 400);
    if (value === false) {
      if (!isComplianceOwner(actor.role)) throw new KycRefused("forbidden", 403);
      if (!actor.reason || actor.reason.trim().length === 0) throw new KycRefused("reason_required", 400);
    }
  }
  const saved = await withShop(pool, scope.legalEntityId, async (client) => {
    const current = await readFlags(client, scope.legalEntityId, clientId);
    const nextBR = flags.businessRelationship ?? current.businessRelationship;
    const nextHR = flags.highRisk ?? current.highRisk;
    await client.query(
      `INSERT INTO kyc_client_tiers (
         tenant_id, legal_entity_id, client_id, business_relationship, high_risk, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (legal_entity_id, client_id) DO UPDATE SET
         business_relationship = EXCLUDED.business_relationship,
         high_risk = EXCLUDED.high_risk,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [scope.tenantId, scope.legalEntityId, clientId, nextBR, nextHR, scope.staffId],
    );
    for (const [flag, value] of changes) {
      const eventId = `kflag_${randomUUID()}`;
      await client.query(
        `INSERT INTO kyc_client_flag_events (
           event_id, tenant_id, legal_entity_id, client_id, flag, value, reason, staff_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [eventId, scope.tenantId, scope.legalEntityId, clientId, flag, value, value ? null : actor.reason?.trim(), scope.staffId],
      );
      await ensureAudit(client, scope, "kyc.flag_changed", { eventId, clientId, flag, value: String(value) }, "eventId");
    }
    return readFlags(client, scope.legalEntityId, clientId);
  });
  return saved;
}

/** Opt in to news only together with the consent row. */
export async function recordNewsConsent(
  pool: pg.Pool,
  scope: ShopScope,
  clientId: string,
  textVersion: string,
): Promise<TierFlags> {
  if (!clientId || !textVersion.trim()) throw new KycRefused("invalid_request", 400);
  return withShop(pool, scope.legalEntityId, async (client) => {
    const current = await readFlags(client, scope.legalEntityId, clientId);
    await client.query(
      `INSERT INTO kyc_news_consents (
         consent_id, tenant_id, legal_entity_id, client_id, staff_id, text_version
       ) VALUES ($1,$2,$3,$4,$5,$6)`,
      [`kcon_${randomUUID()}`, scope.tenantId, scope.legalEntityId, clientId, scope.staffId, textVersion.trim()],
    );
    await client.query(
      `INSERT INTO kyc_client_tiers (
         tenant_id, legal_entity_id, client_id, business_relationship, high_risk, news_opt_in, updated_by
       ) VALUES ($1,$2,$3,$4,$5,true,$6)
       ON CONFLICT (legal_entity_id, client_id) DO UPDATE SET
         news_opt_in = true,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [scope.tenantId, scope.legalEntityId, clientId, current.businessRelationship, current.highRisk, scope.staffId],
    );
    return readFlags(client, scope.legalEntityId, clientId);
  });
}

/** Cancel turns the add-on off. The required re-screen has no column here. */
export async function setLiveAlertsEnabled(
  pool: pg.Pool,
  db: Db,
  scope: ShopScope,
  clientId: string,
  enabled: boolean,
): Promise<TierFlags> {
  if (!clientId || typeof enabled !== "boolean") throw new KycRefused("invalid_request", 400);
  const saved = await withShop(pool, scope.legalEntityId, async (client) => {
    const current = await readFlags(client, scope.legalEntityId, clientId);
    if (enabled && !(current.businessRelationship || current.highRisk)) throw new KycRefused("not_eligible", 409);
    await client.query(
      `INSERT INTO kyc_client_tiers (
         tenant_id, legal_entity_id, client_id, business_relationship, high_risk,
         live_alerts_enabled, live_alerts_enabled_at, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $6 THEN now() ELSE NULL END, $7)
       ON CONFLICT (legal_entity_id, client_id) DO UPDATE SET
         live_alerts_enabled = EXCLUDED.live_alerts_enabled,
         live_alerts_enabled_at = CASE
           WHEN EXCLUDED.live_alerts_enabled THEN now()
           ELSE kyc_client_tiers.live_alerts_enabled_at
         END,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [
        scope.tenantId, scope.legalEntityId, clientId,
        current.businessRelationship, current.highRisk, enabled, scope.staffId,
      ],
    );
    const toggleId = `ktog_${randomUUID()}`;
    await ensureAudit(client, scope, "kyc.live_alerts_toggled", { toggleId, clientId, enabled: String(enabled) }, "toggleId");
    return readFlags(client, scope.legalEntityId, clientId);
  });
  return saved;
}

export async function storeListChange(
  pool: pg.Pool,
  scope: ShopScope,
  clientId: string,
  plan: { rescreenRan: boolean; matchRaisedInApp: boolean; storedInHistory: boolean },
  news: { optIn: boolean; source: string | null } = { optIn: false, source: null },
): Promise<void> {
  if (!plan.rescreenRan && !plan.storedInHistory) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (plan.rescreenRan) {
      await client.query(
        `INSERT INTO kyc_required_monitoring_log (log_id, tenant_id, legal_entity_id, client_id, matched)
         VALUES ($1,$2,$3,$4,$5)`,
        [`kmon_${randomUUID()}`, scope.tenantId, scope.legalEntityId, clientId, plan.matchRaisedInApp],
      );
    }
    if (plan.storedInHistory) {
      await client.query(
        `INSERT INTO kyc_alert_history (alert_id, tenant_id, legal_entity_id, client_id, kind)
         VALUES ($1,$2,$3,$4,'sanctions_match')`,
        [`kalt_${randomUUID()}`, scope.tenantId, scope.legalEntityId, clientId],
      );
    }
    if (mayWriteNewsHistory(news.optIn, news.source)) {
      await client.query(
        `INSERT INTO kyc_alert_history (alert_id, tenant_id, legal_entity_id, client_id, kind)
         VALUES ($1,$2,$3,$4,'news')`,
        [`kalt_${randomUUID()}`, scope.tenantId, scope.legalEntityId, clientId],
      );
    }
    await client.query("COMMIT");
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch { /* already aborted */ }
    throw error;
  } finally {
    client.release();
  }
}

export async function monitoringLogCount(pool: pg.Pool, legalEntityId: string, clientId: string): Promise<number> {
  const found = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM kyc_required_monitoring_log WHERE legal_entity_id = $1 AND client_id = $2",
    [legalEntityId, clientId],
  );
  return cents(found.rows[0]?.n ?? 0);
}

export async function alertHistoryCount(pool: pg.Pool, legalEntityId: string, clientId: string): Promise<number> {
  const found = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM kyc_alert_history WHERE legal_entity_id = $1 AND client_id = $2",
    [legalEntityId, clientId],
  );
  return cents(found.rows[0]?.n ?? 0);
}

export async function chargeCount(pool: pg.Pool, legalEntityId: string): Promise<number> {
  const found = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM kyc_charges WHERE legal_entity_id = $1",
    [legalEntityId],
  );
  return cents(found.rows[0]?.n ?? 0);
}

export async function purchaseCount(pool: pg.Pool, legalEntityId: string): Promise<number> {
  const found = await pool.query<{ n: string }>(
    "SELECT count(*)::text AS n FROM kyc_pack_purchases WHERE legal_entity_id = $1",
    [legalEntityId],
  );
  return cents(found.rows[0]?.n ?? 0);
}
