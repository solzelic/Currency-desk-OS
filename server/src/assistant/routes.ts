/* CD-326. The desk assistant's server door.

   POST /api/assistant/messages  one question, answered from desk reads
   GET  /api/assistant/status    whether this person can use it, and why not

   Who may ask: a signed-in person on a Premium desk, through the same
   session and workspace check as the ledger. A teller is off for now;
   the owner gets a switch for that when Settings has an AI page.

   What is kept: one audit row per question with which reads it made,
   the outcome and the token counts. The question and answer text are not
   kept, because how long to keep them is the owner's decision.

   Spend: until the monthly AI credits land (they need their own table),
   a per-desk daily cap held in this server's memory stops a runaway
   bill. It resets when the server restarts. It is a guard, not the
   credit system. */

import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import type { Db } from "../db/index.js";
import { audit } from "../audit.js";
import { tenantPlan } from "../routes/tenant.js";
import type { LedgerActor } from "../ledger/service.js";
import { AssistantModelError, type AssistantModel } from "./client.js";
import { runAssistant } from "./loop.js";
import { deskTools, type DeskReads } from "./tools.js";

type Reply = { code(status: number): { send(value: unknown): unknown } };

export interface AssistantDependencies {
  db: Db;
  model: AssistantModel | null;
  actorOrReply(req: FastifyRequest, reply: Reply): Promise<LedgerActor | null>;
  reads: DeskReads;
  dailyCap?: number;
  now?: () => Date;
  log?: { warn(obj: unknown, msg?: string): void };
}

/* Roles that may ask today. A teller is left out until the owner can
   turn it on; the reads would still hide earnings from one. */
const ASKING_ROLES = new Set(["supervisor", "branch_manager", "administrator", "compliance_officer", "auditor"]);

const question = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(4000) }))
    .min(1)
    .max(20)
    .refine((list) => list[0]?.role === "user" && list[list.length - 1]?.role === "user", {
      message: "The conversation starts and ends with the person's question.",
    }),
});

export function dailyCapFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.ASSISTANT_DAILY_QUESTIONS);
  return Number.isInteger(value) && value > 0 ? value : 100;
}

export function registerAssistantRoutes(app: FastifyInstance, deps: AssistantDependencies) {
  const cap = deps.dailyCap ?? dailyCapFromEnv();
  const now = deps.now ?? (() => new Date());
  const asked = new Map<string, number>();

  async function refusal(actor: LedgerActor): Promise<{ status: number; code: string; message: string } | null> {
    if (!deps.model) {
      return { status: 503, code: "ASSISTANT_UNAVAILABLE", message: "The assistant is not set up on this server yet." };
    }
    if ((await tenantPlan(deps.db, actor.tenantId)) !== "premium") {
      return { status: 403, code: "PLAN_NOT_ENTITLED", message: "The assistant is part of the Premium plan." };
    }
    if (!ASKING_ROLES.has(actor.role)) {
      return { status: 403, code: "ASSISTANT_ROLE_OFF", message: "The assistant is not on for this role yet. The owner can turn it on." };
    }
    return null;
  }

  app.get("/api/assistant/status", async (req, reply) => {
    const actor = await deps.actorOrReply(req, reply);
    if (!actor) return;
    const no = await refusal(actor);
    return reply.send(no ? { available: false, code: no.code, message: no.message } : { available: true });
  });

  app.post("/api/assistant/messages", async (req, reply) => {
    const parsed = question.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ code: "INVALID_REQUEST" });
    const actor = await deps.actorOrReply(req, reply);
    if (!actor) return;
    const no = await refusal(actor);
    if (no) return reply.code(no.status).send({ code: no.code, message: no.message });

    const day = `${actor.tenantId}:${now().toISOString().slice(0, 10)}`;
    const count = asked.get(day) ?? 0;
    if (count >= cap) {
      return reply.code(429).send({ code: "ASSISTANT_DAILY_LIMIT", message: "The desk has used today's assistant questions. It opens again tomorrow." });
    }
    asked.set(day, count + 1);
    /* Old days are dropped as new ones come in, so the map stays small. */
    if (asked.size > 500) for (const key of asked.keys()) if (!key.endsWith(day.slice(-10))) asked.delete(key);

    const model = deps.model!;
    const record = (detail: Record<string, unknown>) =>
      audit(deps.db, {
        tenantId: actor.tenantId,
        legalEntityId: actor.legalEntityId,
        branchId: actor.branchId,
        actorId: actor.userId,
        action: "assistant.question",
        detail: { model: model.model, ...detail },
      });

    try {
      const zone = await deps.reads.zone(actor).catch(() => null);
      const context = [
        `The time now is ${now().toISOString()} (UTC).`,
        zone ? `This desk keeps its business days in the ${zone} time zone, so "today" starts at midnight there.` : "",
      ].filter(Boolean).join(" ");
      const result = await runAssistant(model, deskTools(actor, deps.reads), parsed.data.messages, context);
      await record({ outcome: result.outcome, reads: result.toolsUsed, inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens });
      return reply.send({ answer: result.answer, reads: result.toolsUsed, outcome: result.outcome });
    } catch (error) {
      if (!(error instanceof AssistantModelError)) throw error;
      deps.log?.warn({ status: error.status, message: error.message }, "assistant model failure");
      await record({ outcome: "model_error", status: error.status });
      return reply.code(502).send({ code: "ASSISTANT_MODEL_ERROR", message: "The assistant could not answer just now. Try again in a minute." });
    }
  });
}
