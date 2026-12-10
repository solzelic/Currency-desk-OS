/* Deals on hold, kept by the server (CD-317, CD-318).

   The New deal pop-up puts a started deal on hold when the person leaves
   it. The desk keeps the open form in its tab; this keeps the record, so
   a hold survives a reload, shows the person what they left, and ends by
   itself when the shop's keep time runs out.

   What is kept is what the deal was: the customer if one was chosen, the
   type, the two currencies and the amount as typed. It is not a quote and
   holds no rate: picking a deal up re-prices it the way any new deal is
   priced (the coded rate lock, Decisions log 10 Dec). A held deal posts
   nothing and moves no till cash.

   GET    /api/held-deals            this person's open holds, and the keep time
   POST   /api/held-deals            hold a deal (quote:create), at most eight open
   DELETE /api/held-deals/:id        end a hold: picked_up, dropped or posted
   PUT    /api/held-deals/settings   the keep time (the owner only)

   A hold belongs to the person who made it: nobody else lists or ends it.
   Every hold, end and change of keep time is in the audit log. */
import type { FastifyInstance } from "fastify";
import { and, eq, gt, isNull, lte, or } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { hasBackendPermission } from "../auth/permissions.js";
import { schema } from "../db/index.js";
import type { Db } from "../db/index.js";
import { resolveSession, SESSION_COOKIE } from "../auth/sessions.js";

export const HELD_DEAL_MAX_OPEN = 8;
export const HELD_DEAL_KEEP_DEFAULT = 1440;
export const HELD_DEAL_KEEP_CHOICES = [1440, 4320, 10080, 20160, 43200] as const;

const dealBody = z.object({
  customer: z.string().trim().max(200).optional(),
  deal: z.object({
    type: z.string().trim().min(1).max(60),
    from: z.string().regex(/^[A-Z]{3}$/).optional(),
    to: z.string().regex(/^[A-Z]{3}$/).optional(),
    /* The amount as typed, kept as text: it is a label, never money. */
    amount: z.string().trim().max(32).regex(/^[0-9][0-9,]*(\.[0-9]+)?$/).optional(),
  }).strict(),
}).strict();

const endBody = z.object({ reason: z.enum(["picked_up", "dropped", "posted"]) }).strict();
const settingsBody = z.object({ keepMinutes: z.union(HELD_DEAL_KEEP_CHOICES.map((m) => z.literal(m)) as unknown as [z.ZodLiteral<number>, z.ZodLiteral<number>, ...z.ZodLiteral<number>[]]) }).strict();

type Row = typeof schema.heldDeals.$inferSelect;
function toJson(row: Row) {
  return {
    id: row.id,
    customer: row.customer ?? null,
    deal: row.deal,
    heldAt: row.heldAt.getTime(),
    expiresAt: row.expiresAt ? row.expiresAt.getTime() : null,
  };
}

export function registerHeldDealRoutes(app: FastifyInstance, db: Db) {
  const keepOf = async (legalEntityId: string) => {
    const row = (await db.select({ keep: schema.legalEntities.heldDealKeepMinutes }).from(schema.legalEntities)
      .where(eq(schema.legalEntities.id, legalEntityId)).limit(1))[0];
    return row?.keep ?? HELD_DEAL_KEEP_DEFAULT;
  };
  const openFor = (who: { tenantId: string; branchId: string; staffId: string }, now: Date) => and(
    eq(schema.heldDeals.tenantId, who.tenantId),
    eq(schema.heldDeals.branchId, who.branchId),
    eq(schema.heldDeals.heldBy, who.staffId),
    isNull(schema.heldDeals.releasedAt),
    or(isNull(schema.heldDeals.expiresAt), gt(schema.heldDeals.expiresAt, now)),
  );

  /* A hold whose keep time has run out is ended the next time its owner's
     list is read or a hold is added, and the end is logged with no actor:
     the keep time ended it, not a person. The update only takes rows that
     are still open, so two reads at once log each end once. */
  const endExpired = async (who: { tenantId: string; legalEntityId: string; branchId: string; staffId: string }, now: Date) => {
    const ended = await db.update(schema.heldDeals)
      .set({ releasedAt: now, releaseReason: "expired" })
      .where(and(
        eq(schema.heldDeals.tenantId, who.tenantId),
        eq(schema.heldDeals.branchId, who.branchId),
        eq(schema.heldDeals.heldBy, who.staffId),
        isNull(schema.heldDeals.releasedAt),
        lte(schema.heldDeals.expiresAt, now),
      ))
      .returning();
    for (const e of ended) {
      await db.insert(schema.auditEvents).values({
        id: randomUUID(), tenantId: who.tenantId, legalEntityId: who.legalEntityId, branchId: who.branchId, actorId: null,
        action: "deal.release", detail: { heldDealId: e.id, reason: "expired", expiredAt: e.expiresAt ? e.expiresAt.toISOString() : null },
      });
    }
  };

  app.get("/api/held-deals", async (req, reply) => {
    const who = await resolveSession(db, req.cookies[SESSION_COOKIE]);
    if (!who) return reply.code(401).send({ error: "unauthenticated" });
    await endExpired(who, new Date());
    const rows = await db.select().from(schema.heldDeals).where(openFor(who, new Date())).orderBy(schema.heldDeals.heldAt);
    return { deals: rows.map(toJson), keepMinutes: await keepOf(who.legalEntityId), max: HELD_DEAL_MAX_OPEN };
  });

  app.post("/api/held-deals", async (req, reply) => {
    const who = await resolveSession(db, req.cookies[SESSION_COOKIE]);
    if (!who) return reply.code(401).send({ error: "unauthenticated" });
    if (!hasBackendPermission(who.role, "quote:create")) {
      return reply.code(403).send({ error: "permission_denied", detail: "quote:create required" });
    }
    const parsed = dealBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", detail: parsed.error.issues[0]?.message });
    const now = new Date();
    await endExpired(who, now);
    const open = await db.select({ id: schema.heldDeals.id }).from(schema.heldDeals).where(openFor(who, now));
    if (open.length >= HELD_DEAL_MAX_OPEN) {
      return reply.code(409).send({ error: "too_many_held", detail: `At most ${HELD_DEAL_MAX_OPEN} deals can wait at once. Pick one up or drop one first.` });
    }
    const keep = await keepOf(who.legalEntityId);
    const row = {
      id: randomUUID(),
      tenantId: who.tenantId,
      legalEntityId: who.legalEntityId,
      branchId: who.branchId,
      heldBy: who.staffId,
      customer: parsed.data.customer || null,
      deal: parsed.data.deal,
      heldAt: now,
      expiresAt: new Date(now.getTime() + keep * 60000),
    };
    await db.insert(schema.heldDeals).values(row);
    await db.insert(schema.auditEvents).values({
      id: randomUUID(), tenantId: who.tenantId, legalEntityId: who.legalEntityId, branchId: who.branchId, actorId: who.id,
      action: "deal.hold", detail: { heldDealId: row.id, customer: row.customer, type: parsed.data.deal.type, keepMinutes: keep },
    });
    return reply.code(201).send({ deal: toJson({ ...row, releasedAt: null, releasedBy: null, releaseReason: null }) });
  });

  app.delete("/api/held-deals/:id", async (req, reply) => {
    const who = await resolveSession(db, req.cookies[SESSION_COOKIE]);
    if (!who) return reply.code(401).send({ error: "unauthenticated" });
    const parsed = endBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", detail: parsed.error.issues[0]?.message });
    const id = (req.params as { id: string }).id;
    const row = (await db.select().from(schema.heldDeals).where(and(eq(schema.heldDeals.id, id), openFor(who, new Date()))).limit(1))[0];
    /* Another person's hold, an ended one and an expired one all read the same: not found. */
    if (!row) return reply.code(404).send({ error: "not_found" });
    await db.update(schema.heldDeals).set({ releasedAt: new Date(), releasedBy: who.staffId, releaseReason: parsed.data.reason })
      .where(and(eq(schema.heldDeals.id, id), isNull(schema.heldDeals.releasedAt)));
    await db.insert(schema.auditEvents).values({
      id: randomUUID(), tenantId: who.tenantId, legalEntityId: who.legalEntityId, branchId: who.branchId, actorId: who.id,
      action: "deal.release", detail: { heldDealId: id, reason: parsed.data.reason },
    });
    return { ok: true };
  });

  app.put("/api/held-deals/settings", async (req, reply) => {
    const who = await resolveSession(db, req.cookies[SESSION_COOKIE]);
    if (!who) return reply.code(401).send({ error: "unauthenticated" });
    if (who.role !== "administrator") return reply.code(403).send({ error: "permission_denied", detail: "the owner sets how long a held deal is kept" });
    const parsed = settingsBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", detail: parsed.error.issues[0]?.message });
    const old = await keepOf(who.legalEntityId);
    await db.update(schema.legalEntities).set({ heldDealKeepMinutes: parsed.data.keepMinutes }).where(eq(schema.legalEntities.id, who.legalEntityId));
    await db.insert(schema.auditEvents).values({
      id: randomUUID(), tenantId: who.tenantId, legalEntityId: who.legalEntityId, branchId: who.branchId, actorId: who.id,
      action: "deals.keep", detail: { old, new: parsed.data.keepMinutes },
    });
    return { keepMinutes: parsed.data.keepMinutes };
  });
}
