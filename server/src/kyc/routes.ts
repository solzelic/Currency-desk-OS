/* Prices, pack purchases, and recorded charges. The body cannot
   name a price. Owners and managers buy packs. A teller cannot. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { hasBackendPermission } from "../auth/permissions.js";
import { resolveSession, SESSION_COOKIE, type SessionUser } from "../auth/sessions.js";
import type { Db } from "../db/index.js";
import { ledgerPoolFor } from "../ledger/routes.js";
import { CATALOG_VERSION, catalogItem, catalogView, itemAvailable, packByCode, wholeChecksForBalance } from "./catalog.js";
import { KycRefused, buyPack, poolBalance, readClientTier, recordChargeForRecord, recordLiveAlertsMonth, setLiveAlertsEnabled, splitAgainstBalance, type ShopScope } from "./money.js";
import { liveAlertsSku, recheckDecision } from "./policy.js";

const MONEY_KEYS = new Set(["price", "amount", "discount", "rate", "total"]);

export function namesAPrice(value: unknown): boolean {
  if (Array.isArray(value)) return value.some((entry) => namesAPrice(entry));
  if (!value || typeof value !== "object") return false;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (MONEY_KEYS.has(key.toLowerCase())) return true;
    if (namesAPrice(child)) return true;
  }
  return false;
}

const packBody = z.object({ pack: z.enum(["pack_1", "pack_2", "pack_3"]) }).strict();
const chargeBody = z.object({
  recordId: z.string().min(1).max(80),
  sku: z.string().min(1).max(80).optional(),
  clientId: z.string().min(1).max(80).optional(),
  outcome: z.string().min(1).max(40).optional(),
}).strict();
const alertsBody = z.object({ enabled: z.boolean() }).strict();
const monthBody = z.object({ period: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }).strict();
const recheckBody = z.object({
  earlierRecordOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  samePerson: z.boolean(),
  detailsUnchanged: z.boolean(),
  noDoubts: z.boolean(),
  nameChanged: z.boolean(),
  earlierIdExpired: z.boolean(),
}).strict();

const BUYERS = new Set(["administrator", "branch_manager"]);
const READERS = new Set(["administrator", "branch_manager", "compliance_officer"]);

async function clientForShop(
  pool: NonNullable<ReturnType<typeof ledgerPoolFor>>,
  user: SessionUser,
  clientId: string,
): Promise<"ok" | "invalid" | "missing"> {
  if (clientId.length < 1 || clientId.length > 80) return "invalid";
  const found = await pool.query(
    "SELECT 1 FROM desk_clients WHERE client_id = $1 AND legal_entity_id = $2 AND tenant_id = $3 LIMIT 1",
    [clientId, user.legalEntityId, user.tenantId],
  );
  return (found.rowCount ?? 0) > 0 ? "ok" : "missing";
}

function scopeOf(user: SessionUser): ShopScope {
  return {
    tenantId: user.tenantId,
    legalEntityId: user.legalEntityId,
    branchId: user.branchId,
    staffId: user.staffId,
    userId: user.id,
  };
}

function idempotencyKey(req: FastifyRequest): string {
  const raw = req.headers["idempotency-key"];
  return typeof raw === "string" ? raw.trim() : "";
}

export function registerKycRoutes(app: FastifyInstance, db: Db) {
  const pool = ledgerPoolFor(app);
  if (!pool) return;

  async function userOf(req: { cookies: Record<string, string | undefined> }): Promise<SessionUser | null> {
    return resolveSession(db, req.cookies[SESSION_COOKIE]);
  }

  function refused(error: unknown, reply: { code: (n: number) => { send: (b: unknown) => unknown } }) {
    if (error instanceof KycRefused) return reply.code(error.status).send({ error: error.code });
    throw error;
  }

  app.get("/api/kyc/catalog", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    return catalogView();
  });

  app.get("/api/kyc/mix", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (namesAPrice(req.query)) return reply.code(400).send({ error: "price_not_accepted" });
    const cents = z.object({ cents: z.coerce.number().int().nonnegative().max(1_000_000_000_000).optional() }).safeParse(req.query ?? {});
    const amount = cents.success && cents.data.cents !== undefined ? cents.data.cents : 0;
    return { cents: amount, exampleMix: wholeChecksForBalance(amount) };
  });

  app.get("/api/kyc/quote", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (namesAPrice(req.query)) return reply.code(400).send({ error: "price_not_accepted" });
    const parsed = z.object({ sku: z.string().min(1).max(80).optional() }).safeParse(req.query ?? {});
    const sku = parsed.success ? parsed.data.sku : undefined;
    const item = sku ? catalogItem(sku) : undefined;
    if (!item) {
      return { sku: null, listCents: null, currency: "CAD", catalogVersion: CATALOG_VERSION, available: false, packCents: 0, chargedCents: 0 };
    }
    const balanceCents = READERS.has(user.role) ? (await poolBalance(pool, user.legalEntityId)).balanceCents : 0;
    const split = splitAgainstBalance(item.listCents, balanceCents);
    return {
      sku: item.code,
      listCents: item.listCents,
      currency: item.currency,
      catalogVersion: CATALOG_VERSION,
      available: itemAvailable(item),
      packCents: READERS.has(user.role) ? split.packCents : 0,
      chargedCents: item.listCents - (READERS.has(user.role) ? split.packCents : 0),
      funding: split.funding,
    };
  });

  app.get("/api/kyc/packs", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!READERS.has(user.role)) return reply.code(403).send({ error: "forbidden" });
    return poolBalance(pool, user.legalEntityId);
  });

  app.post("/api/kyc/packs", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!BUYERS.has(user.role)) return reply.code(403).send({ error: "forbidden" });
    if (namesAPrice(req.body)) return reply.code(400).send({ error: "price_not_accepted" });
    const parsed = packBody.safeParse(req.body);
    const key = idempotencyKey(req);
    if (!parsed.success || !packByCode(parsed.data.pack) || !key) return reply.code(400).send({ error: "invalid_request" });
    try {
      const result = await buyPack(pool, db, scopeOf(user), parsed.data.pack, key);
      const { fresh, ...body } = result;
      return reply.code(fresh ? 201 : 200).send(body);
    } catch (error) {
      return refused(error, reply);
    }
  });

  app.post("/api/kyc/charges", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!hasBackendPermission(user.role, "customer:write")) return reply.code(403).send({ error: "forbidden" });
    if (namesAPrice(req.body)) return reply.code(400).send({ error: "price_not_accepted" });
    const parsed = chargeBody.safeParse(req.body);
    if (!parsed.success) return reply.code(200).send({ recorded: false, reason: "invalid_request", chargeId: null });
    const result = await recordChargeForRecord(pool, db, scopeOf(user), parsed.data.recordId, {
      sku: parsed.data.sku,
      clientId: parsed.data.clientId,
      outcome: parsed.data.outcome,
    });
    if (!result.recorded && result.reason === "conflict") return reply.code(409).send({ error: "conflict" });
    return reply.code(200).send(result);
  });

  app.get("/api/kyc/clients/:clientId/tier", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!READERS.has(user.role)) return reply.code(403).send({ error: "forbidden" });
    const clientId = (req.params as { clientId?: string }).clientId ?? "";
    const known = await clientForShop(pool, user, clientId);
    if (known === "invalid") return reply.code(400).send({ error: "invalid_request" });
    if (known === "missing") return reply.code(404).send({ error: "not_found" });
    const flags = await readClientTier(pool, user.legalEntityId, clientId);
    const sku = liveAlertsSku(flags);
    return { ...flags, liveAlertsSku: sku, liveAlertsListCents: sku ? catalogItem(sku)!.listCents : null };
  });

  app.post("/api/kyc/clients/:clientId/live-alerts", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!BUYERS.has(user.role)) return reply.code(403).send({ error: "forbidden" });
    if (namesAPrice(req.body)) return reply.code(400).send({ error: "price_not_accepted" });
    const clientId = (req.params as { clientId?: string }).clientId ?? "";
    const known = await clientForShop(pool, user, clientId);
    if (known === "invalid") return reply.code(400).send({ error: "invalid_request" });
    if (known === "missing") return reply.code(404).send({ error: "not_found" });
    const parsed = alertsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      return await setLiveAlertsEnabled(pool, db, scopeOf(user), clientId, parsed.data.enabled);
    } catch (error) {
      return refused(error, reply);
    }
  });

  app.post("/api/kyc/clients/:clientId/live-alerts/month", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!BUYERS.has(user.role)) return reply.code(403).send({ error: "forbidden" });
    if (namesAPrice(req.body)) return reply.code(400).send({ error: "price_not_accepted" });
    const clientId = (req.params as { clientId?: string }).clientId ?? "";
    const known = await clientForShop(pool, user, clientId);
    if (known === "invalid") return reply.code(400).send({ error: "invalid_request" });
    if (known === "missing") return reply.code(404).send({ error: "not_found" });
    const parsed = monthBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      const result = await recordLiveAlertsMonth(pool, db, scopeOf(user), { clientId, period: parsed.data.period });
      return reply.code(result.recorded ? 201 : 200).send(result);
    } catch (error) {
      return refused(error, reply);
    }
  });

  app.post("/api/kyc/recheck-decision", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (namesAPrice(req.body)) return reply.code(400).send({ error: "price_not_accepted" });
    const parsed = recheckBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    return recheckDecision(parsed.data);
  });
}
