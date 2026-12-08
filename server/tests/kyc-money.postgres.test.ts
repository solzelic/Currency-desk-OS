/* Pack credit, recorded charges, and the shops that get no rows.
   A fresh database. Nothing here calls Stripe. */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { createDb, schema, type DbHandle } from "../src/db/index.js";
import { DEMO, seed } from "../src/seed.js";
import { buildApp } from "../src/app.js";
import { createSession, SESSION_COOKIE } from "../src/auth/sessions.js";
import { idFileStanding } from "../src/idv/records.js";
import {
  alertHistoryCount,
  buyPack,
  chargeCount,
  poolBalance,
  purchaseCount,
  monitoringLogCount,
  recordChargeForRecord,
  recordLiveAlertsMonth,
  setLiveAlertsEnabled,
  storeListChange,
  writeTierFlags,
  type ShopScope,
} from "../src/kyc/money.js";
import { onListChange, requiredRescreen } from "../src/kyc/policy.js";

const calls = vi.hoisted(() => ({ stripe: 0 }));
vi.mock("../src/billing/stripe.js", async () => {
  const actual = await vi.importActual<typeof import("../src/billing/stripe.js")>("../src/billing/stripe.js");
  return {
    ...actual,
    stripeClient: () => {
      calls.stripe += 1;
      throw new Error("stripe was called");
    },
  };
});

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
const workflowEnv = {
  DIDIT_DOC_WORKFLOW_ID: "11111111-1111-4111-8111-111111111111",
  STAGING: "1",
  RENDER_EXTERNAL_HOSTNAME: "currencydesk-staging.onrender.com",
} as NodeJS.ProcessEnv;
const METHOD: Record<string, string> = {
  basic: "counter_id_scan",
  verified: "id_and_selfie",
  verified_plus: "id_selfie_database",
  company_verified: "id_and_selfie",
  recheck: "returning_client",
  in_person: "in_person",
};
const TIER: Record<string, string> = {
  basic: "3", verified: "3", verified_plus: "4", company_verified: "3", recheck: "2", in_person: "1",
};

postgres("KYC money on Postgres", () => {
  let handle: DbHandle;
  let pool: pg.Pool;
  let app: FastifyInstance;
  let ownerCookie: Record<string, string>;
  let managerCookie: Record<string, string>;
  let tellerCookie: Record<string, string>;
  let realCookie: Record<string, string>;
  const shop = `tnt-kyc-${randomUUID().slice(0, 8)}`;
  const entity = `le-${shop}`;
  const branch = `br-${shop}`;
  const other = `tnt-kyc-b-${randomUUID().slice(0, 8)}`;
  const otherEntity = `le-${other}`;

  const scope: ShopScope = { tenantId: shop, legalEntityId: entity, branchId: branch, staffId: "kyc.owner", userId: `${shop}:owner` };
  const otherScope: ShopScope = { tenantId: other, legalEntityId: otherEntity, branchId: `br-${other}`, staffId: "kyc.b", userId: `${other}:owner` };

  const savedStaging = process.env.STAGING;
  const savedHost = process.env.RENDER_EXTERNAL_HOSTNAME;

  beforeAll(async () => {
    delete process.env.STAGING;
    delete process.env.RENDER_EXTERNAL_HOSTNAME;
    process.env.DATABASE_URL = url;
    process.env.LEDGER_DATABASE_URL = url;
    handle = await createDb();
    pool = handle.pool ?? new pg.Pool({ connectionString: url });
    await seed(handle.db);
    app = await buildApp(handle.db);
    process.env.STAGING = "1";
    process.env.RENDER_EXTERNAL_HOSTNAME = "currencydesk-staging.onrender.com";
    await handle.db.insert(schema.tenants).values({ id: shop, name: shop, plan: "trial", isTestShop: true });
    await handle.db.insert(schema.legalEntities).values({ id: entity, tenantId: shop, name: shop });
    await handle.db.insert(schema.branches).values({ id: branch, tenantId: shop, legalEntityId: entity, name: "Desk" });
    await handle.db.insert(schema.tenants).values({ id: other, name: other, plan: "trial", isTestShop: true });
    await handle.db.insert(schema.legalEntities).values({ id: otherEntity, tenantId: other, name: other });
    await handle.db.insert(schema.branches).values({ id: otherScope.branchId, tenantId: other, legalEntityId: otherEntity, name: "Other" });
    async function staff(id: string, staffId: string, role: "administrator" | "branch_manager" | "teller", tenantId: string, legalEntityId: string, branchId: string) {
      await handle.db.insert(schema.staffUsers).values({
        id, tenantId, legalEntityId, branchId, staffId, name: staffId, role,
        authorizedBranchIds: [branchId], passwordHash: "x",
      });
      const { token } = await createSession(handle.db, id);
      return { [SESSION_COOKIE]: token };
    }
    ownerCookie = await staff(`${shop}:owner`, "kyc.owner", "administrator", shop, entity, branch);
    managerCookie = await staff(`${shop}:manager`, "kyc.manager", "branch_manager", shop, entity, branch);
    tellerCookie = await staff(`${shop}:teller`, "kyc.teller", "teller", shop, entity, branch);
    const realUser = `${DEMO.tenantId}:kyc-${randomUUID().slice(0, 8)}`;
    realCookie = await staff(realUser, `kyc.${randomUUID().slice(0, 8)}`, "administrator", DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId);
  });

  afterAll(async () => {
    if (savedStaging === undefined) delete process.env.STAGING;
    else process.env.STAGING = savedStaging;
    if (savedHost === undefined) delete process.env.RENDER_EXTERNAL_HOSTNAME;
    else process.env.RENDER_EXTERNAL_HOSTNAME = savedHost;
    await app?.close();
    await handle?.close();
  });

  it("applies migration 094", async () => {
    const found = await pool.query("SELECT migration_id FROM schema_migrations WHERE migration_id = '094_kyc_money'");
    expect(found.rowCount).toBe(1);
  });

  async function passCheck(who: ShopScope, sku: string, result = "pass", recordId = `rec-${randomUUID()}`) {
    await pool.query(
      `INSERT INTO idv_check_records
        (record_id, tenant_id, legal_entity_id, branch_id, client_id, tier, method, result, staff_id, sku)
       VALUES ($1,$2,$3,$4,'client-draw',$5,$6,$7,$8,$9)`,
      [recordId, who.tenantId, who.legalEntityId, who.branchId, TIER[sku], METHOD[sku], result, who.staffId, sku],
    );
    return recordId;
  }

  async function charge(who: ShopScope, sku: string, result = "pass", recordId?: string) {
    const id = await passCheck(who, sku, result, recordId);
    return recordChargeForRecord(pool, handle.db, who, id, {}, workflowEnv);
  }

  it("stacks every purchase into one balance", async () => {
    const first = await buyPack(pool, handle.db, scope, "pack_1", randomUUID(), workflowEnv);
    const second = await buyPack(pool, handle.db, scope, "pack_1", randomUUID(), workflowEnv);
    const third = await buyPack(pool, handle.db, scope, "pack_2", randomUUID(), workflowEnv);
    const sameKey = randomUUID();
    const fourth = await buyPack(pool, handle.db, scope, "pack_3", sameKey, workflowEnv);
    const replay = await buyPack(pool, handle.db, scope, "pack_3", sameKey, workflowEnv);
    expect(replay.purchaseId).toBe(fourth.purchaseId);
    expect([first, second, third, fourth].every((row) => row.recorded)).toBe(true);
    const expected = 32_890 * 2 + 171_925 + 358_800;
    expect(fourth.balanceCents).toBe(expected);
    expect((await poolBalance(pool, entity)).balanceCents).toBe(expected);
    expect((await poolBalance(pool, otherEntity)).balanceCents).toBe(0);
  });

  it("draws each list price from the pool", async () => {
    const before = (await poolBalance(pool, entity)).balanceCents;
    const prices: Array<[string, number]> = [
      ["basic", 299],
      ["recheck", 99],
    ];
    let spent = 0;
    for (const [sku, price] of prices) {
      const row = await charge(scope, sku);
      expect(row.recorded).toBe(true);
      if (row.recorded) {
        expect(row.funding).toBe("pack_pool");
        expect(row.chargedCents).toBe(0);
        expect(row.packCents).toBe(price);
        expect(row.listCents).toBe(price);
      }
      spent += price;
    }
    expect((await poolBalance(pool, entity)).balanceCents).toBe(before - spent);
    expect(calls.stripe).toBe(0);
  });

  it("uses the remaining cents first, then bills the rest at list price", async () => {
    const short = `tnt-kyc-short-${randomUUID().slice(0, 8)}`;
    const shortEntity = `le-${short}`;
    const shortBranch = `br-${short}`;
    await handle.db.insert(schema.tenants).values({ id: short, name: short, plan: "trial", isTestShop: true });
    await handle.db.insert(schema.legalEntities).values({ id: shortEntity, tenantId: short, name: short });
    await handle.db.insert(schema.branches).values({ id: shortBranch, tenantId: short, legalEntityId: shortEntity, name: "Short" });
    const shortScope: ShopScope = { tenantId: short, legalEntityId: shortEntity, branchId: shortBranch, staffId: "kyc.short", userId: `${short}:owner` };
    const shortPurchase = `kpack_${randomUUID()}`;
    await pool.query(
      `INSERT INTO kyc_pack_purchases
        (purchase_id, tenant_id, legal_entity_id, pack_code, cash_cents, credit_cents, catalog_version, purchased_by, idempotency_key)
       VALUES ($1,$2,$3,'pack_1',200,200,1,'kyc.short',$4)`,
      [shortPurchase, short, shortEntity, randomUUID()],
    );
    await pool.query(
      `INSERT INTO kyc_pack_pool_ledger
        (entry_id, tenant_id, legal_entity_id, entry_type, amount_cents, pack_code, purchase_id)
       VALUES ($1,$2,$3,'grant',200,'pack_1',$4)`,
      [`kpool_${randomUUID()}`, short, shortEntity, shortPurchase],
    );
    const split = await charge(shortScope, "basic");
    expect(split).toMatchObject({ recorded: true, funding: "split", packCents: 200, chargedCents: 99, listCents: 299 });
    expect((await poolBalance(pool, shortEntity)).balanceCents).toBe(0);
    const rest = await charge(shortScope, "basic");
    expect(rest).toMatchObject({ recorded: true, funding: "recorded", packCents: 0, chargedCents: 299 });
    const againId = rest.recorded ? await (async () => {
      const found = await pool.query<{ record_id: string }>(
        "SELECT record_id FROM kyc_charges WHERE charge_id = $1",
        [rest.chargeId],
      );
      return found.rows[0]?.record_id ?? "";
    })() : "";
    const again = await recordChargeForRecord(pool, handle.db, shortScope, againId, {}, workflowEnv);
    expect(again).toMatchObject({ chargeId: rest.recorded ? rest.chargeId : "" });
    expect(await chargeCount(pool, shortEntity)).toBe(2);
    const declined = await charge(shortScope, "basic", "declined");
    expect(declined).toEqual({ recorded: false, reason: "not_a_pass", chargeId: null });
    expect(await chargeCount(pool, shortEntity)).toBe(2);
  });

  it("lets an owner or a manager buy, and refuses a teller and a client price", async () => {
    const before = await purchaseCount(pool, entity);
    const teller = await app.inject({
      method: "POST", url: "/api/kyc/packs", cookies: tellerCookie, payload: { pack: "pack_1" },
    });
    expect(teller.statusCode).toBe(403);
    const priced = await app.inject({
      method: "POST", url: "/api/kyc/packs", cookies: ownerCookie, payload: { pack: "pack_1", price: 1 },
    });
    expect(priced.statusCode).toBe(400);
    expect(priced.json().error).toBe("price_not_accepted");
    const manager = await app.inject({
      method: "POST", url: "/api/kyc/packs", cookies: managerCookie,
      headers: { "idempotency-key": randomUUID() },
      payload: { pack: "pack_1" },
    });
    expect(manager.statusCode).toBe(201);
    expect(manager.json().creditCents).toBe(32_890);
    expect(await purchaseCount(pool, entity)).toBe(before + 1);
    expect(calls.stripe).toBe(0);
  });

  it("writes no charge row when the process is live and does not call Stripe", async () => {
    const catalog = await app.inject({ method: "GET", url: "/api/kyc/catalog", cookies: realCookie });
    expect(catalog.statusCode).toBe(200);
    expect(catalog.json().items.find((item: { code: string }) => item.code === "basic").listCents).toBe(299);
    expect(JSON.stringify(catalog.json())).not.toContain("wf-present-token");
    const savedStaging = process.env.STAGING;
    const savedHost = process.env.RENDER_EXTERNAL_HOSTNAME;
    delete process.env.STAGING;
    process.env.RENDER_EXTERNAL_HOSTNAME = "www.currencydeskos.com";
    try {
      const bought = await app.inject({
        method: "POST", url: "/api/kyc/packs", cookies: realCookie,
        headers: { "idempotency-key": randomUUID() },
        payload: { pack: "pack_2" },
      });
      expect(bought.statusCode).toBe(200);
      expect(bought.json().recorded).toBe(false);
      expect(await purchaseCount(pool, DEMO.legalEntityId)).toBe(0);
      const realRecord = `real-${randomUUID()}`;
      await pool.query(
        `INSERT INTO idv_check_records
          (record_id, tenant_id, legal_entity_id, branch_id, client_id, tier, method, result, staff_id, sku)
         VALUES ($1,$2,$3,$4,'real-client','1','in_person','pass','kyc.real','in_person')`,
        [realRecord, DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId],
      );
      const charged = await app.inject({
        method: "POST", url: "/api/kyc/charges", cookies: realCookie,
        payload: { recordId: realRecord },
      });
      expect(charged.statusCode).toBe(200);
      expect(charged.json()).toMatchObject({ recorded: false, reason: "real_shop" });
      expect(await chargeCount(pool, DEMO.legalEntityId)).toBe(0);
      expect(calls.stripe).toBe(0);
    } finally {
      if (savedStaging === undefined) delete process.env.STAGING;
      else process.env.STAGING = savedStaging;
      if (savedHost === undefined) delete process.env.RENDER_EXTERNAL_HOSTNAME;
      else process.env.RENDER_EXTERNAL_HOSTNAME = savedHost;
    }
  });

  it("does not record a charge when the adapter has not confirmed the tier", async () => {
    const row = await charge(scope, "verified");
    expect(row).toEqual({ recorded: false, reason: "not_available", chargeId: null });
  });

  it("bills Live alerts from the opt-in and still re-screens after cancel", async () => {
    const clientId = `client-live-${randomUUID().slice(0, 8)}`;
    await writeTierFlags(pool, handle.db, scope, clientId, { businessRelationship: true }, { role: "administrator" });
    await expect(writeTierFlags(pool, handle.db, scope, clientId, { businessRelationship: false }, { role: "teller" })).rejects.toMatchObject({ code: "forbidden" });
    await expect(writeTierFlags(pool, handle.db, scope, clientId, { businessRelationship: false }, { role: "administrator" })).rejects.toMatchObject({ code: "reason_required" });
    await writeTierFlags(pool, handle.db, scope, clientId, { businessRelationship: false }, { role: "administrator", reason: "Not this client" });
    await writeTierFlags(pool, handle.db, scope, clientId, { businessRelationship: true }, { role: "administrator" });
    await setLiveAlertsEnabled(pool, handle.db, scope, clientId, true);
    const enabledAt = await pool.query<{ live_alerts_enabled_at: Date | null }>(
      "SELECT live_alerts_enabled_at FROM kyc_client_tiers WHERE legal_entity_id = $1 AND client_id = $2",
      [entity, clientId],
    );
    expect(enabledAt.rows[0]?.live_alerts_enabled_at).toBeTruthy();
    await pool.query("UPDATE branches SET timezone = 'Pacific/Kiritimati' WHERE id = $1", [branch]);
    const crossed = await recordLiveAlertsMonth(pool, handle.db, scope, {
      clientId, period: "2026-12", now: new Date("2026-11-30T12:00:00Z"),
    }, workflowEnv);
    expect(crossed).toMatchObject({ recorded: true, sku: "live_alerts", listCents: 79 });
    await pool.query("UPDATE branches SET timezone = 'America/Toronto' WHERE id = $1", [branch]);
    const now = new Date("2026-12-08T18:00:00Z");
    const month = await recordLiveAlertsMonth(pool, handle.db, scope, { clientId, period: "2026-12", now }, workflowEnv);
    const old = await recordLiveAlertsMonth(pool, handle.db, scope, { clientId, period: "2026-01", now }, workflowEnv);
    expect(old).toMatchObject({ recorded: false, reason: "period" });
    expect(month).toMatchObject({ recorded: true, sku: "live_alerts", listCents: 79 });
    const flags = await setLiveAlertsEnabled(pool, handle.db, scope, clientId, false);
    const keptAt = await pool.query<{ live_alerts_enabled_at: Date | null }>(
      "SELECT live_alerts_enabled_at FROM kyc_client_tiers WHERE legal_entity_id = $1 AND client_id = $2",
      [entity, clientId],
    );
    expect(keptAt.rows[0]?.live_alerts_enabled_at).toEqual(enabledAt.rows[0]?.live_alerts_enabled_at);
    expect(flags.liveAlertsEnabled).toBe(false);
    expect(flags.businessRelationship).toBe(true);
    expect(requiredRescreen(flags)).toEqual({ runs: true, chargedCents: 0, canDecline: false });
    let ran = 0;
    const plan = await onListChange(flags, async () => {
      ran += 1;
      return { matched: true };
    });
    expect(ran).toBe(1);
    expect(plan.matchRaisedInApp).toBe(true);
    expect(plan.storedInHistory).toBe(false);
    await storeListChange(pool, scope, clientId, plan);
    expect(await alertHistoryCount(pool, entity, clientId)).toBe(0);
    expect(await monitoringLogCount(pool, entity, clientId)).toBe(1);
    const on = { ...flags, liveAlertsEnabled: true };
    const delivered = await onListChange(on, async () => ({ matched: true }));
    await storeListChange(pool, scope, clientId, delivered, { optIn: false, source: null });
    expect(await alertHistoryCount(pool, entity, clientId)).toBe(1);
    expect(await monitoringLogCount(pool, entity, clientId)).toBe(2);
    expect(delivered.chargedCents).toBe(0);
    expect(delivered.newsDelivered).toBe(false);
  });

  it("keeps an expired Plus label from downgrading the check record", async () => {
    const clientId = `client-plus-label-${randomUUID().slice(0, 8)}`;
    const plusId = `idc-plus-${randomUUID().slice(0, 8)}`;
    const twinId = `idc-twin-${randomUUID().slice(0, 8)}`;
    await pool.query(
      `INSERT INTO idv_check_records
        (record_id, tenant_id, legal_entity_id, branch_id, client_id, tier, method, result, staff_id, sku, plus_label_until, occupation)
       VALUES ($1,$2,$3,$4,$5,'3','id_and_selfie','pass','kyc.owner','verified_plus','2020-01-01','Clerk')`,
      [plusId, shop, entity, branch, clientId],
    );
    await pool.query(
      `INSERT INTO idv_check_records
        (record_id, tenant_id, legal_entity_id, branch_id, client_id, tier, method, result, staff_id)
       VALUES ($1,$2,$3,$4,$5,'3','id_and_selfie','pass','kyc.owner')`,
      [twinId, shop, entity, branch, clientId],
    );
    await expect(pool.query("UPDATE idv_check_records SET sku = 'basic' WHERE record_id = $1", [plusId])).rejects.toThrow(/append-only/);
    const rows = await pool.query<{ record_id: string; sku: string | null; result: string; method: string }>(
      "SELECT record_id, sku, result, method FROM idv_check_records WHERE record_id IN ($1, $2)",
      [plusId, twinId],
    );
    const plus = rows.rows.find((row) => row.record_id === plusId);
    const twin = rows.rows.find((row) => row.record_id === twinId);
    expect(plus?.sku).toBe("verified_plus");
    expect(plus?.result).toBe("pass");
    expect(twin?.sku).toBeNull();
    const standingFrom = (row: { result: string; method: string }) => idFileStanding({
      result: row.result,
      method: row.method,
      maskedNumber: "••09",
      withinFiveYears: true,
      documentExpired: false,
      sameShop: true,
    });
    expect(standingFrom(plus!)).toEqual(standingFrom(twin!));
    expect(standingFrom(plus!).onFile).toBe(true);
  });

  it("refuses another shop's balance and an update of a charge", async () => {
    const mine = await poolBalance(pool, entity);
    await buyPack(pool, handle.db, otherScope, "pack_1", randomUUID(), workflowEnv);
    expect((await poolBalance(pool, entity)).balanceCents).toBe(mine.balanceCents);
    await expect(pool.query("UPDATE kyc_charges SET charged_cents = 0 WHERE legal_entity_id = $1", [entity])).rejects.toThrow(/append-only/);
    await expect(pool.query("DELETE FROM kyc_pack_purchases WHERE legal_entity_id = $1", [entity])).rejects.toThrow(/append-only/);
  });

  it("answers the mix for a balance the shop names in cents", async () => {
    const mix = await app.inject({ method: "GET", url: "/api/kyc/mix?cents=32890", cookies: tellerCookie });
    expect(mix.statusCode).toBe(200);
    expect(mix.json().exampleMix).toMatchObject({ basic: 110, verified: 47, verified_plus: 21 });
    const bare = await app.inject({ method: "GET", url: "/api/kyc/mix", cookies: tellerCookie });
    expect(bare.statusCode).toBe(200);
    const quote = await app.inject({ method: "GET", url: "/api/kyc/quote", cookies: tellerCookie });
    expect(quote.statusCode).toBe(200);
    const packs = await app.inject({ method: "GET", url: "/api/kyc/packs", cookies: tellerCookie });
    expect(packs.statusCode).toBe(403);
  });

  it("keeps the pool from going negative when two charges race", async () => {
    const race = `tnt-kyc-race-${randomUUID().slice(0, 8)}`;
    const raceEntity = `le-${race}`;
    const raceBranch = `br-${race}`;
    await handle.db.insert(schema.tenants).values({ id: race, name: race, plan: "trial", isTestShop: true });
    await handle.db.insert(schema.legalEntities).values({ id: raceEntity, tenantId: race, name: race });
    await handle.db.insert(schema.branches).values({ id: raceBranch, tenantId: race, legalEntityId: raceEntity, name: "Race" });
    const raceScope: ShopScope = { tenantId: race, legalEntityId: raceEntity, branchId: raceBranch, staffId: "kyc.race", userId: `${race}:owner` };
    const purchase = `kpack_${randomUUID()}`;
    await pool.query(
      `INSERT INTO kyc_pack_purchases
        (purchase_id, tenant_id, legal_entity_id, pack_code, cash_cents, credit_cents, catalog_version, purchased_by, idempotency_key)
       VALUES ($1,$2,$3,'pack_1',299,299,1,'kyc.race',$4)`,
      [purchase, race, raceEntity, randomUUID()],
    );
    await pool.query(
      `INSERT INTO kyc_pack_pool_ledger
        (entry_id, tenant_id, legal_entity_id, entry_type, amount_cents, pack_code, purchase_id)
       VALUES ($1,$2,$3,'grant',299,'pack_1',$4)`,
      [`kpool_${randomUUID()}`, race, raceEntity, purchase],
    );
    const [left, right] = await Promise.all([charge(raceScope, "basic"), charge(raceScope, "basic")]);
    expect(left.recorded && right.recorded).toBe(true);
    const packCents = (left.recorded ? left.packCents : 0) + (right.recorded ? right.packCents : 0);
    expect(packCents).toBe(299);
    expect((await poolBalance(pool, raceEntity)).balanceCents).toBe(0);
  });

  it("does not record a test shop when the process is live", async () => {
    const live = `tnt-kyc-live-${randomUUID().slice(0, 8)}`;
    const liveEntity = `le-${live}`;
    const liveBranch = `br-${live}`;
    await handle.db.insert(schema.tenants).values({ id: live, name: live, plan: "trial", isTestShop: true });
    await handle.db.insert(schema.legalEntities).values({ id: liveEntity, tenantId: live, name: live });
    await handle.db.insert(schema.branches).values({ id: liveBranch, tenantId: live, legalEntityId: liveEntity, name: "Live" });
    const liveScope: ShopScope = { tenantId: live, legalEntityId: liveEntity, branchId: liveBranch, staffId: "kyc.live", userId: `${live}:owner` };
    const liveEnv = {
      DIDIT_DOC_WORKFLOW_ID: "11111111-1111-4111-8111-111111111111",
      RENDER_EXTERNAL_HOSTNAME: "www.currencydeskos.com",
    } as NodeJS.ProcessEnv;
    const bought = await buyPack(pool, handle.db, liveScope, "pack_1", randomUUID(), liveEnv);
    expect(bought).toMatchObject({ recorded: false, reason: "real_shop", fresh: false });
    expect(await purchaseCount(pool, liveEntity)).toBe(0);
    const recordId = await passCheck(liveScope, "basic");
    const charged = await recordChargeForRecord(pool, handle.db, liveScope, recordId, {}, liveEnv);
    expect(charged).toEqual({ recorded: false, reason: "real_shop", chargeId: null });
    expect(await chargeCount(pool, liveEntity)).toBe(0);
  });

  it("checks the client belongs to this shop and caps the id at 80 characters", async () => {
    const clientId = `cli-${randomUUID()}`;
    await pool.query(
      `INSERT INTO desk_clients (client_id, tenant_id, legal_entity_id, display_name) VALUES ($1,$2,$3,'A client')`,
      [clientId, shop, entity],
    );
    const ok = await app.inject({ method: "GET", url: `/api/kyc/clients/${clientId}/tier`, cookies: ownerCookie });
    expect(ok.statusCode).toBe(200);
    const missing = await app.inject({ method: "GET", url: "/api/kyc/clients/missing-client/tier", cookies: ownerCookie });
    expect(missing.statusCode).toBe(404);
    const longId = "c".repeat(81);
    const longTier = await app.inject({ method: "GET", url: `/api/kyc/clients/${longId}/tier`, cookies: ownerCookie });
    expect(longTier.statusCode).toBe(400);
    const longAlerts = await app.inject({
      method: "POST", url: `/api/kyc/clients/${longId}/live-alerts`, cookies: ownerCookie, payload: { enabled: true },
    });
    expect(longAlerts.statusCode).toBe(400);
    const missingMonth = await app.inject({
      method: "POST", url: "/api/kyc/clients/missing-client/live-alerts/month", cookies: ownerCookie,
      payload: { period: "2026-12" },
    });
    expect(missingMonth.statusCode).toBe(404);
  });

  it("returns 200 and the stored pack when the same key is repeated", async () => {
    const key = randomUUID();
    const first = await app.inject({
      method: "POST", url: "/api/kyc/packs", cookies: ownerCookie,
      headers: { "idempotency-key": key }, payload: { pack: "pack_1" },
    });
    expect(first.statusCode).toBe(201);
    expect(first.json().pack).toBe("pack_1");
    const again = await app.inject({
      method: "POST", url: "/api/kyc/packs", cookies: ownerCookie,
      headers: { "idempotency-key": key }, payload: { pack: "pack_1" },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().pack).toBe("pack_1");
    expect(again.json().purchaseId).toBe(first.json().purchaseId);
    const other = await app.inject({
      method: "POST", url: "/api/kyc/packs", cookies: ownerCookie,
      headers: { "idempotency-key": key }, payload: { pack: "pack_2" },
    });
    expect(other.statusCode).toBe(409);
    expect(other.json()).toEqual({ error: "conflict" });
  });

  it("writes the pack audit with the purchase and fills a missing audit on replay", async () => {
    const key = randomUUID();
    const before = await purchaseCount(pool, entity);
    const bought = await buyPack(pool, handle.db, scope, "pack_1", key, workflowEnv);
    expect(bought.fresh).toBe(true);
    const audits = () => pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM audit_events
        WHERE tenant_id = $1 AND action = 'kyc.pack_purchased' AND detail->>'purchaseId' = $2`,
      [shop, bought.purchaseId],
    );
    expect(Number((await audits()).rows[0]?.n)).toBe(1);
    await pool.query(
      `DELETE FROM audit_events WHERE tenant_id = $1 AND action = 'kyc.pack_purchased' AND detail->>'purchaseId' = $2`,
      [shop, bought.purchaseId],
    );
    const replay = await buyPack(pool, handle.db, scope, "pack_1", key, workflowEnv);
    expect(replay).toMatchObject({ fresh: false, pack: "pack_1", purchaseId: bought.purchaseId });
    expect(Number((await audits()).rows[0]?.n)).toBe(1);
    expect(await purchaseCount(pool, entity)).toBe(before + 1);
    await expect(buyPack(pool, handle.db, scope, "pack_2", key, workflowEnv)).rejects.toMatchObject({ code: "conflict", status: 409 });
  });
});
