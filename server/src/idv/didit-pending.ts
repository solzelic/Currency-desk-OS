/* A Didit webhook is retried twice, over about five minutes. After that
   a check that is still open asks Didit for the decision. A check that
   is still open a day later is expired, so it stops counting toward the
   shop's limit. The decision body is not stored and not logged. */
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { DIDIT_BACKUP_AFTER_MS, DIDIT_STALE_AFTER_MS, finishDiditWebhook } from "./didit-webhook.js";
import type { IdvResult } from "./provider.js";
import { applyDiditDecision, diditConfigured, fetchDiditDecision, type DiditDecisionRead } from "./providers/didit.js";
import { inquiryPhase, type InquiryPhase } from "./store.js";

export { DIDIT_BACKUP_AFTER_MS, DIDIT_STALE_AFTER_MS };

const RECHECK_GAP_MS = 60 * 1000;
const inFlight = new Set<string>();
const lastFetchAt = new Map<string, number>();

function attestReady(row: OpenRow): boolean {
  return row.check_method === "counter_id_scan" && row.status === "in progress" && row.id_scan_passed === true;
}

function openStatus(status: string): boolean {
  return status === "starting" || status === "in progress" || status === "needs review";
}

type OpenRow = {
  reference_id: string;
  provider_ref: string;
  check_method: string | null;
  status: string;
  client_id: string | null;
  created_at: Date | string;
  id_scan_passed: boolean | null;
};

function methodOf(value: string | null): string {
  if (value === "counter_id_scan" || value === "counter_full") return value;
  return "id_and_selfie";
}

function ageMs(created: Date | string, now: number): number {
  const at = created instanceof Date ? created.getTime() : Date.parse(String(created));
  if (!Number.isFinite(at)) return 0;
  return now - at;
}

function expiredResult(sessionId: string, referenceId: string): IdvResult {
  return {
    eventId: `didit:${sessionId}:Expired`,
    provider: "didit",
    providerRef: sessionId,
    referenceId,
    outcome: "expired",
    idPassed: false,
    idFeaturesPresent: true,
    livenessFeaturesPresent: true,
    faceFeaturesPresent: true,
    checksPassed: false,
  };
}

function fromDecision(sessionId: string, referenceId: string, read: DiditDecisionRead, method: string): IdvResult {
  const status = read.status ?? "In Progress";
  const base: IdvResult = {
    eventId: `didit:${sessionId}:${status}`,
    provider: "didit",
    providerRef: sessionId,
    referenceId,
    outcome: "pending",
    inquiryStatus: "in progress",
  };
  return applyDiditDecision(base, read, method);
}

const TERMINAL = new Set(["Approved", "Declined", "In Review", "Abandoned", "Expired", "Kyc Expired"]);

async function loadOpen(db: Db, referenceOrSession: string): Promise<OpenRow | null> {
  const found = await db.execute(sql`
    SELECT reference_id, provider_ref, check_method, status, client_id, created_at, id_scan_passed
      FROM idv_inquiries
     WHERE provider = 'didit'
       AND (provider_ref = ${referenceOrSession} OR reference_id = ${referenceOrSession})
     LIMIT 1
  `);
  return (found.rows[0] as OpenRow | undefined) ?? null;
}

/* One open Didit check. A terminal decision is recorded. Past a day with
   no terminal decision, the check expires. Younger than the backup window,
   it is left for the webhook. */
async function expireInquiry(
  db: Db,
  row: OpenRow,
  env: NodeJS.ProcessEnv,
  deps: { fetch?: typeof fetch },
): Promise<"expired" | "left"> {
  const saved = await finishDiditWebhook(db, expiredResult(row.provider_ref, row.reference_id), env, { fetch: deps.fetch });
  return saved === "refused" ? "left" : "expired";
}

export async function reconcileDiditInquiry(
  db: Db,
  referenceOrSession: string,
  env: NodeJS.ProcessEnv,
  deps: { fetch?: typeof fetch; now?: number } = {},
): Promise<"fetched" | "expired" | "left" | "skipped"> {
  if (inFlight.has(referenceOrSession)) return "left";
  inFlight.add(referenceOrSession);
  let also = "";
  try {
    const row = await loadOpen(db, referenceOrSession);
    if (!row) return "skipped";
    also = row.reference_id;
    if (also !== referenceOrSession) {
      if (inFlight.has(also)) return "left";
      inFlight.add(also);
    }
    if (!openStatus(row.status)) return "skipped";
    const now = deps.now ?? Date.now();
    const age = ageMs(row.created_at, now);
    if (attestReady(row)) {
      if (age < DIDIT_STALE_AFTER_MS) return "skipped";
      return expireInquiry(db, row, env, deps);
    }
    if (age < DIDIT_BACKUP_AFTER_MS) return "left";
    const last = lastFetchAt.get(row.reference_id) ?? 0;
    if (now - last < RECHECK_GAP_MS) return "left";
    lastFetchAt.set(row.reference_id, now);
    const method = methodOf(row.check_method);
    const read = await fetchDiditDecision({ sessionId: row.provider_ref, env, fetchImpl: deps.fetch });
    if (read?.status === "Approved" && age >= DIDIT_STALE_AFTER_MS) {
      return expireInquiry(db, row, env, deps);
    }
    if (read?.status && TERMINAL.has(read.status)) {
      await finishDiditWebhook(db, fromDecision(row.provider_ref, row.reference_id, read, method), env, { fetch: deps.fetch });
      return "fetched";
    }
    if (age >= DIDIT_STALE_AFTER_MS || row.status === "needs review" && age >= DIDIT_STALE_AFTER_MS) {
      return expireInquiry(db, row, env, deps);
    }
    return "left";
  } finally {
    inFlight.delete(referenceOrSession);
    if (also) inFlight.delete(also);
  }
}

export async function reconcilePendingDidit(
  db: Db,
  env: NodeJS.ProcessEnv = process.env,
  deps: { fetch?: typeof fetch; now?: number } = {},
): Promise<number> {
  if (!diditConfigured(env)) return 0;
  const now = deps.now ?? Date.now();
  const cutoff = new Date(now - DIDIT_BACKUP_AFTER_MS).toISOString();
  const staleCutoff = new Date(now - DIDIT_STALE_AFTER_MS).toISOString();
  const bucket = String(Math.floor(now / 60_000));
  const found = await db.execute(sql`
    SELECT reference_id
      FROM idv_inquiries
     WHERE provider = 'didit'
       AND status IN ('starting', 'in progress', 'needs review')
       AND created_at < ${cutoff}::timestamptz
       AND NOT (
         check_method = 'counter_id_scan'
         AND id_scan_passed IS TRUE
         AND status = 'in progress'
         AND created_at >= ${staleCutoff}::timestamptz
       )
     ORDER BY md5(reference_id || ${bucket})
     LIMIT 20
  `);
  let n = 0;
  for (const row of found.rows as Array<{ reference_id?: string }>) {
    if (typeof row.reference_id !== "string") continue;
    const outcome = await reconcileDiditInquiry(db, row.reference_id, env, { ...deps, now });
    if (outcome === "fetched" || outcome === "expired") n += 1;
  }
  return n;
}

export type InquiryStatusBody = {
  status: string;
  phase: InquiryPhase;
  result: string | null;
  recordId: string | null;
  method: string | null;
  idScanPassed: boolean;
  line: string | null;
};

const PHASE_LINE: Record<Exclude<InquiryPhase, "waiting" | "attest" | "passed">, string> = {
  declined: "Check not passed. Check the ID at the counter.",
  review: "This needs review. A supervisor will help.",
  expired: "This ID check expired.",
  incomplete: "Method not completed. Check the ID at the counter.",
  cancelled: "This ID check was cancelled.",
};

export async function readInquiryStatus(
  db: Db,
  shopId: string,
  inquiryId: string,
): Promise<InquiryStatusBody | null> {
  const found = await db.execute(sql`
    SELECT i.status, i.check_method, i.id_scan_passed, i.provider_ref,
           r.result, r.record_id
      FROM idv_inquiries i
      LEFT JOIN idv_check_records r
        ON r.legal_entity_id = i.shop_id
       AND r.persona_inquiry_id = i.provider_ref
       AND (i.client_id IS NULL OR r.client_id = i.client_id)
     WHERE i.shop_id = ${shopId}
       AND (i.provider_ref = ${inquiryId} OR i.reference_id = ${inquiryId})
     ORDER BY r.verified_at DESC NULLS LAST
     LIMIT 1
  `);
  const row = found.rows[0] as {
    status?: string; check_method?: string | null; id_scan_passed?: boolean | null;
    result?: string | null; record_id?: string | null;
  } | undefined;
  if (!row || typeof row.status !== "string") return null;
  const result = typeof row.result === "string" ? row.result : null;
  const method = typeof row.check_method === "string" ? row.check_method : null;
  const phase = inquiryPhase({
    status: row.status,
    method,
    idScanPassed: row.id_scan_passed === true,
    result,
  });
  const line = phase === "waiting" || phase === "attest" || phase === "passed" ? null : PHASE_LINE[phase];
  return {
    status: row.status,
    phase,
    result,
    recordId: typeof row.record_id === "string" ? row.record_id : null,
    method,
    idScanPassed: row.id_scan_passed === true,
    line,
  };
}

export function startDiditPendingSweep(db: Db, env: NodeJS.ProcessEnv = process.env): () => void {
  if (!diditConfigured(env)) return () => {};
  const timer = setInterval(() => {
    void reconcilePendingDidit(db, env).catch(() => undefined);
  }, 60_000);
  timer.unref?.();
  return () => clearInterval(timer);
}
