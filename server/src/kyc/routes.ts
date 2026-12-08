/* Prices, pack purchases, and recorded charges. The body cannot
   name a price. Owners and managers buy packs. A teller cannot. */

import type { FastifyInstance } from "fastify";
import pg from "pg";
import { z } from "zod";
import { hasBackendPermission } from "../auth/permissions.js";
import { resolveSession, SESSION_COOKIE, type SessionUser } from "../auth/sessions.js";
import type { Db } from "../db/index.js";
import { CATALOG_VERSION, catalogItem, catalogView, itemAvailable, packByCode, wholeChecksForBalance } from "./catalog.js";
import { KycRefused, buyPack, poolBalance, readClientTier, recordCheckCharge, recordLiveAlertsMonth, setLiveAlertsEnabled, splitAgainstBalance, writeTierFlags, type ShopScope } from "./money.js";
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
  sku: z.string().min(1).max(80),
  clientId: z.string().min(1).max(80),
  outcome: z.string().min(1).max(40),
  recordId: z.string().min(1).max(80).optional(),
  inquiryId: z.string().min(1).max(80).optional(),
}).strict();
const flagsBody = z.object({
  businessRelationship: z.boolean(),
  highRisk: z.boolean(),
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

function scopeOf(user: SessionUser): ShopScope {
  return {
    tenantId: user.tenantId,
    legalEntityId: user.legalEntityId,
    branchId: user.branchId,
    staffId: user.staffId,
  };
}

export function registerKycRoutes(app: FastifyInstance, db: Db, databaseUrl: string) {
  const pool = new pg.Pool({ connectionString: databaseUrl });
  app.addHook("onClose", async () => { await pool.end(); });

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
    const cents = z.object({ cents: z.coerce.number().int().nonnegative().max(1_000_000_000_000) }).safeParse(req.query);
    if (!cents.success) return reply.code(400).send({ error: "invalid_request" });
    return { cents: cents.data.cents, exampleMix: wholeChecksForBalance(cents.data.cents) };
  });

  app.get("/api/kyc/quote", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (namesAPrice(req.query)) return reply.code(400).send({ error: "price_not_accepted" });
    const parsed = z.object({ sku: z.string().min(1).max(80) }).safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    const item = catalogItem(parsed.data.sku);
    if (!item) return reply.code(400).send({ error: "unknown_sku" });
    const { balanceCents } = await poolBalance(pool, user.legalEntityId);
    const split = splitAgainstBalance(item.listCents, balanceCents);
    return {
      sku: item.code,
      listCents: item.listCents,
      currency: item.currency,
      catalogVersion: CATALOG_VERSION,
      available: itemAvailable(item),
      packCents: split.packCents,
      chargedCents: split.chargedCents,
      funding: split.funding,
    };
  });

  app.get("/api/kyc/packs", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    return poolBalance(pool, user.legalEntityId);
  });

  app.post("/api/kyc/packs", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!BUYERS.has(user.role)) return reply.code(403).send({ error: "forbidden" });
    if (namesAPrice(req.body)) return reply.code(400).send({ error: "price_not_accepted" });
    const parsed = packBody.safeParse(req.body);
    if (!parsed.success || !packByCode(parsed.data.pack)) return reply.code(400).send({ error: "invalid_request" });
    try {
      const result = await buyPack(pool, scopeOf(user), parsed.data.pack);
      return reply.code(result.recorded ? 201 : 200).send(result);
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
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    const { recordId, inquiryId } = parsed.data;
    if ((recordId ? 1 : 0) + (inquiryId ? 1 : 0) !== 1) return reply.code(400).send({ error: "invalid_request" });
    try {
      const result = await recordCheckCharge(pool, scopeOf(user), {
        clientId: parsed.data.clientId,
        sku: parsed.data.sku,
        outcome: parsed.data.outcome,
        ref: recordId ? { recordId } : { inquiryId: inquiryId! },
      });
      return reply.code(result.recorded ? 201 : 200).send(result);
    } catch (error) {
      return refused(error, reply);
    }
  });

  app.put("/api/kyc/clients/:clientId/tier-flags", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    if (!BUYERS.has(user.role)) return reply.code(403).send({ error: "forbidden" });
    if (namesAPrice(req.body)) return reply.code(400).send({ error: "price_not_accepted" });
    const clientId = (req.params as { clientId?: string }).clientId ?? "";
    const parsed = flagsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      return await writeTierFlags(pool, scopeOf(user), clientId, parsed.data);
    } catch (error) {
      return refused(error, reply);
    }
  });

  app.get("/api/kyc/clients/:clientId/tier", async (req, reply) => {
    const user = await userOf(req);
    if (!user) return reply.code(401).send({ error: "AUTHENTICATION_REQUIRED" });
    const clientId = (req.params as { clientId?: string }).clientId ?? "";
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
    const parsed = alertsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      return await setLiveAlertsEnabled(pool, scopeOf(user), clientId, parsed.data.enabled);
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
    const parsed = monthBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    try {
      const result = await recordLiveAlertsMonth(pool, scopeOf(user), { clientId, period: parsed.data.period });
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
