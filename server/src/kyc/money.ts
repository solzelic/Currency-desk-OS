/* Recorded KYC charges and the pack credit pool. Nothing here
   collects. Stripe is not called. A real shop gets no rows.
   Test shops and the staging runtime do.

   When the balance is shorter than the list price, the balance is
   used first and the rest is a per-check charge at list price.
   One row holds both parts. */

import { randomUUID } from "node:crypto";
import pg from "pg";
import { isStagingRuntime } from "../auth/staging-runtime.js";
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
import { liveAlertsSku, type TierFlags } from "./policy.js";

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

export function chargesRecorded(isTestShop: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  if (isTestShop) return true;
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
    throw error;
  } finally {
    client.release();
  }
}

function cents(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isSafeInteger(n)) throw new KycRefused("bad_amount", 500);
  return n;
}

async function shopIsTest(client: Client, tenantId: string): Promise<boolean> {
  const found = await client.query<{ is_test_shop: boolean }>(
    "SELECT is_test_shop FROM tenants WHERE id = $1",
    [tenantId],
  );
  return found.rows[0]?.is_test_shop === true;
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
    row = await chargeBy(client, `SELECT ${CHARGE_COLS} FROM kyc_charges WHERE kind = 'charge' AND record_id = $1`, [ref.recordId]);
  } else if (ref.inquiryId) {
    row = await chargeBy(client, `SELECT ${CHARGE_COLS} FROM kyc_charges WHERE kind = 'charge' AND inquiry_id = $1`, [ref.inquiryId]);
  } else {
    row = await chargeBy(
      client,
      `SELECT ${CHARGE_COLS} FROM kyc_charges
        WHERE kind = 'charge' AND legal_entity_id = $1 AND client_id = $2 AND period = $3`,
      [scope.legalEntityId, clientId, ref.period],
    );
  }
  if (!row) return null;
  if (row.legal_entity_id !== scope.legalEntityId) throw new KycRefused("conflict", 409);
  return toCharge(row);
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

export async function recordCheckCharge(
  pool: pg.Pool,
  scope: ShopScope,
  input: { clientId: string; sku: string; outcome: string; ref: ChargeRef },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ChargeResult> {
  if (!input.clientId || (!input.ref.recordId && !input.ref.inquiryId)) throw new KycRefused("invalid_request", 400);
  if (input.ref.period) throw new KycRefused("invalid_request", 400);
  if (!outcomeIsBillable(input.outcome)) return { recorded: false, reason: "not_a_pass", chargeId: null };
  const item = await pricedItem(input.sku, env);
  return withShop(pool, scope.legalEntityId, async (client) => {
    const prior = await findCharge(client, scope, input.clientId, input.ref);
    if (prior) return prior;
    if (!chargesRecorded(await shopIsTest(client, scope.tenantId), env)) {
      return { recorded: false, reason: "real_shop", chargeId: null };
    }
    const split = splitAgainstBalance(item.listCents, await balanceOf(client, scope.legalEntityId));
    return writeCharge(client, scope, input.clientId, item, input.ref, split);
  });
}

export async function recordLiveAlertsMonth(
  pool: pg.Pool,
  scope: ShopScope,
  input: { clientId: string; period: string },
  env: NodeJS.ProcessEnv = process.env,
): Promise<ChargeResult> {
  if (!input.clientId || !periodOk(input.period)) throw new KycRefused("invalid_request", 400);
  return withShop(pool, scope.legalEntityId, async (client) => {
    const flags = await readFlags(client, scope.legalEntityId, input.clientId);
    const sku = liveAlertsSku(flags);
    if (!sku) throw new KycRefused(flags.liveAlertsEnabled ? "not_eligible" : "not_enabled", 409);
    const item = catalogItem(sku)!;
    const prior = await findCharge(client, scope, input.clientId, { period: input.period });
    if (prior) return prior;
    if (!chargesRecorded(await shopIsTest(client, scope.tenantId), env)) {
      return { recorded: false, reason: "real_shop", chargeId: null };
    }
    const split = splitAgainstBalance(item.listCents, await balanceOf(client, scope.legalEntityId));
    return writeCharge(client, scope, input.clientId, item, { period: input.period }, split);
  });
}

export type PurchaseResult = {
  recorded: boolean;
  reason?: string;
  purchaseId: string | null;
  pack: string;
  cashCents: number;
  creditCents: number;
  balanceCents: number | null;
};

export async function buyPack(
  pool: pg.Pool,
  scope: ShopScope,
  packCode: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<PurchaseResult> {
  const pack: Pack | undefined = packByCode(packCode);
  if (!pack) throw new KycRefused("unknown_pack", 400);
  return withShop(pool, scope.legalEntityId, async (client) => {
    if (!chargesRecorded(await shopIsTest(client, scope.tenantId), env)) {
      return {
        recorded: false,
        reason: "real_shop",
        purchaseId: null,
        pack: pack.code,
        cashCents: pack.cashCents,
        creditCents: pack.creditCents,
        balanceCents: null,
      };
    }
    const purchaseId = `kpack_${randomUUID()}`;
    await client.query(
      `INSERT INTO kyc_pack_purchases (
         purchase_id, tenant_id, legal_entity_id, pack_code, cash_cents, credit_cents, catalog_version, purchased_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [purchaseId, scope.tenantId, scope.legalEntityId, pack.code, pack.cashCents, pack.creditCents, CATALOG_VERSION, scope.staffId],
    );
    await client.query(
      `INSERT INTO kyc_pack_pool_ledger (
         entry_id, tenant_id, legal_entity_id, entry_type, amount_cents, pack_code, purchase_id
       ) VALUES ($1,$2,$3,'grant',$4,$5,$6)`,
      [`kpool_${randomUUID()}`, scope.tenantId, scope.legalEntityId, pack.creditCents, pack.code, purchaseId],
    );
    return {
      recorded: true,
      purchaseId,
      pack: pack.code,
      cashCents: pack.cashCents,
      creditCents: pack.creditCents,
      balanceCents: await balanceOf(client, scope.legalEntityId),
    };
  });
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
  liveAlertsEnabled: false,
};

async function readFlags(client: Client, legalEntityId: string, clientId: string): Promise<TierFlags> {
  const found = await client.query<{
    business_relationship: boolean;
    high_risk: boolean;
    live_alerts_enabled: boolean;
  }>(
    `SELECT business_relationship, high_risk, live_alerts_enabled
       FROM kyc_client_tiers WHERE legal_entity_id = $1 AND client_id = $2`,
    [legalEntityId, clientId],
  );
  const row = found.rows[0];
  if (!row) return { ...EMPTY_FLAGS };
  return {
    businessRelationship: row.business_relationship,
    highRisk: row.high_risk,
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

/** PR 2's detector calls this. It does not decide either fact itself,
    and it does not touch the add-on or the required re-screen. */
export async function writeTierFlags(
  pool: pg.Pool,
  scope: ShopScope,
  clientId: string,
  flags: { businessRelationship: boolean; highRisk: boolean },
): Promise<TierFlags> {
  if (!clientId) throw new KycRefused("invalid_request", 400);
  return withShop(pool, scope.legalEntityId, async (client) => {
    await client.query(
      `INSERT INTO kyc_client_tiers (
         tenant_id, legal_entity_id, client_id, business_relationship, high_risk, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (legal_entity_id, client_id) DO UPDATE SET
         business_relationship = EXCLUDED.business_relationship,
         high_risk = EXCLUDED.high_risk,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [scope.tenantId, scope.legalEntityId, clientId, flags.businessRelationship, flags.highRisk, scope.staffId],
    );
    return readFlags(client, scope.legalEntityId, clientId);
  });
}

/** Cancel turns the add-on off. The required re-screen has no column here. */
export async function setLiveAlertsEnabled(
  pool: pg.Pool,
  scope: ShopScope,
  clientId: string,
  enabled: boolean,
): Promise<TierFlags> {
  if (!clientId || typeof enabled !== "boolean") throw new KycRefused("invalid_request", 400);
  return withShop(pool, scope.legalEntityId, async (client) => {
    const current = await readFlags(client, scope.legalEntityId, clientId);
    if (enabled && !(current.businessRelationship || current.highRisk)) throw new KycRefused("not_eligible", 409);
    await client.query(
      `INSERT INTO kyc_client_tiers (
         tenant_id, legal_entity_id, client_id, business_relationship, high_risk, live_alerts_enabled, updated_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (legal_entity_id, client_id) DO UPDATE SET
         live_alerts_enabled = EXCLUDED.live_alerts_enabled,
         updated_by = EXCLUDED.updated_by,
         updated_at = now()`,
      [
        scope.tenantId, scope.legalEntityId, clientId,
        current.businessRelationship, current.highRisk, enabled, scope.staffId,
      ],
    );
    return readFlags(client, scope.legalEntityId, clientId);
  });
}

export async function storeListChange(
  pool: pg.Pool,
  scope: ShopScope,
  clientId: string,
  plan: { storedInHistory: boolean; newsDelivered: boolean },
): Promise<void> {
  if (!plan.storedInHistory && !plan.newsDelivered) return;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    if (plan.storedInHistory) {
      await client.query(
        `INSERT INTO kyc_alert_history (alert_id, tenant_id, legal_entity_id, client_id, kind)
         VALUES ($1,$2,$3,$4,'sanctions_match')`,
        [`kalt_${randomUUID()}`, scope.tenantId, scope.legalEntityId, clientId],
      );
    }
    if (plan.newsDelivered) {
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
