/* ============================================================
   The desk's own audit trail, read back.
     GET /api/audit-trail?limit=&before=   → events, newest first

   The server has always written two trails. `audit_events` takes the
   sign-ins, staff, PIN, settings, rate and billing acts. The ledger's
   `ledger_audit_events` takes every posted or reversed deal, till
   handover and policy change, and a trigger keeps it append-only.
   Nothing a shop could open ever read either of them: the Audit Trail
   screen showed twelve sample rows and whatever the browser had noted
   since the page loaded.

   WHO SEES WHAT
   - `audit:view` reads every event on the branches the person is
     authorized for. An administrator also reads the events that belong
     to the business and no branch.
   - Anyone else signed in reads their own events and nothing more.
   - The business is the boundary. No event from another tenant or
     another legal entity is ever selected.

   WHAT IS SENT
   The stored `detail` holds whatever the writer found useful, which
   includes email addresses, IP addresses and browser strings. None of
   that is sent. A row carries a short line built from the keys in
   DETAIL_KEYS and nothing else from `detail`.
   ============================================================ */
import type { FastifyInstance } from "fastify";
import { and, eq, sql } from "drizzle-orm";
import { schema } from "../db/index.js";
import type { Db } from "../db/index.js";
import { hasBackendPermission } from "../auth/permissions.js";
import { resolveSession, SESSION_COOKIE } from "../auth/sessions.js";
import { ledgerPoolFor } from "../ledger/routes.js";

export const AUDIT_TRAIL_DEFAULT_LIMIT = 200;
export const AUDIT_TRAIL_MAX_LIMIT = 500;

/* The keys of `detail` a reader may see, in the order they are shown.
   A key that is not here is never sent. */
const DETAIL_KEYS = [
  "staffId", "role", "branchName",
  /* CD-14: a deal's fee change, against that deal: the deal, who made
     it, who changed the fee, the fee from and to with the discount, and
     what the post was told. Each value is written as words. */
  "transactionRef", "dealBy", "feeChangedBy", "feeChange", "feeWarning", "feeApprovedBy",
  "reason", "via", "kind", "provider",
  "plan", "status", "factor", "currencies", "count", "was", "now",
] as const;

/* What a person calls each act. An action that is not here is shown by
   its stored name with the dots and underscores taken out. */
const LABELS: Record<string, string> = {
  "auth.login": "Signed in",
  "auth.logout": "Signed out",
  "auth.login_failed": "Sign-in failed",
  "auth.login_unlocked": "Sign-in unlocked",
  "auth.mfa_failed": "Authenticator code refused",
  "auth.password_changed": "Password changed",
  "auth.password_change_failed": "Password change refused",
  "auth.reset_requested": "Password reset requested",
  "auth.reset_completed": "Password reset completed",
  "auth.switch": "Switched till",
  "credential.added": "Sign-in method added",
  "staff.created": "Employee added",
  "staff.deactivated": "Employee deactivated",
  "staff.password_reset": "Employee password reset",
  "staff.pin_reset": "Employee PIN reset",
  "pin.set": "PIN set",
  "pin.failed": "PIN refused",
  "pin.self_reset": "PIN reset by its owner",
  "pin.reset_failed": "PIN reset refused",
  "rates.publish": "Rates published",
  "rates.auto_publish": "Rates published automatically",
  "rates.lock": "Rate locked",
  "branch.created": "Location opened",
  "till.created": "Till added",
  "tenant.created": "Business created",
  "tenant.site_config_changed": "Public site changed",
  "tenant.site_domain_changed": "Public site address changed",
  "settings.cheque_fee_changed": "Cheque fee changed",
  "settings.pricing_changed": "Pricing changed",
  "billing.checkout_started": "Billing checkout started",
  "idv.check_started": "ID check started",
  "admin.password_reset": "Password reset by CurrencyDesk support",
  "admin.pin_reset": "PIN reset by CurrencyDesk support",
  "client.create": "Client file opened",
  "client.update": "Client file changed",
  "client.rename": "Client renamed",
  "client.alias.add": "Client alias added",
  "client.document.add": "ID document added",
  "client.document.update": "ID document changed",
  "client.document.remove": "ID document removed",
  "client.document.scan.remove": "ID scan removed",
  "client.document.view": "ID document viewed",
  "client.file.add": "Client file added",
  "client.file.rename": "Client file renamed",
  "client.file.remove": "Client file removed",
  "client.file.view": "Client file viewed",
  "client.photograph.set": "Client photograph replaced",
  "transaction.post": "Transaction posted",
  "transaction.reverse": "Transaction reversed",
  "till.opening_balances": "Opening balances set",
  "till.session.handover": "Till handed over",
  "till.handover.refused": "Till handover refused",
  "cost_method.change": "Cost method changed",
  "compliance.thresholds.change": "Reporting thresholds changed",
  "compliance.location.change": "Compliance location changed",
  "desk.currencies.change": "Currencies changed",
  "desk.id_types.change": "Accepted ID types changed",
  "deal.margin_below_floor": "Deal posted below the margin floor",
  "deal.fee_changed": "Deal fee changed",
  "deal.fee_change_refused": "Deal fee change refused, for compliance review",
};

export function auditLabel(action: string): string {
  const known = LABELS[action];
  if (known) return known;
  const words = action.replace(/[._]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : "Event";
}

/* One short line from the allowed keys. Only plain values are read, and
   a long one is cut, so a writer that later stores something large
   under an allowed key still cannot push it through here. */
export function auditDetailLine(detail: unknown): string {
  if (!detail || typeof detail !== "object" || Array.isArray(detail)) return "";
  const record = detail as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of DETAIL_KEYS) {
    const value = record[key];
    let text: string | null = null;
    if (typeof value === "string") text = value;
    else if (typeof value === "number" || typeof value === "boolean") text = String(value);
    else if (Array.isArray(value) && value.every((v) => typeof v === "string")) text = value.join(", ");
    if (text === null || text === "") continue;
    parts.push(text.length > 80 ? `${text.slice(0, 79)}…` : text);
  }
  return parts.join(" · ");
}

/* The ledger's trail stores what the act was done to and a sentence of
   why. Both can hold an internal id (cli_…, tx_…, till_session_…) that
   means nothing at a counter, and a set of balances stored as JSON.
   The line keeps the words, drops the internal ids and writes balances
   the way a person would. */
const INTERNAL_ID = /^[a-z][a-z_]*_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export function ledgerDetailLine(target: string | null, reason: string | null): string {
  const parts: string[] = [];
  for (const raw of [target ?? "", ...(reason ?? "").split(" · ")]) {
    let part = raw.trim();
    if (!part || INTERNAL_ID.test(part) || parts.includes(part)) continue;
    if (part.startsWith("{") && part.endsWith("}")) {
      const parsed = safeJson(part);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const pairs = Object.entries(parsed as Record<string, unknown>).filter(([, v]) => typeof v === "string" || typeof v === "number");
        if (pairs.length) part = pairs.map(([k, v]) => `${k} ${v}`).join(", ");
      }
    }
    parts.push(part);
  }
  const line = parts.join(" · ");
  return line.length > 200 ? `${line.slice(0, 199)}…` : line;
}

type Cursor = { ms: number; id: string };

/* The cursor is the last row's time to the millisecond and its id. */
function readCursor(raw: string | undefined): Cursor | null | "invalid" {
  if (raw === undefined || raw === "") return null;
  const match = /^(\d{1,16})_([A-Za-z0-9:_-]{1,128})$/.exec(raw);
  if (!match) return "invalid";
  const ms = Number(match[1]);
  return Number.isSafeInteger(ms) ? { ms, id: match[2]! } : "invalid";
}

type Row = { id: string; at: Date; actorId: string | null; action: string; branchId: string; detail: string; source: "desk" | "ledger" };

const byNewest = (a: Row, b: Row) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);

export function registerAuditTrailRoutes(app: FastifyInstance, db: Db) {
  app.get<{ Querystring: { limit?: string; before?: string } }>("/api/audit-trail", async (req, reply) => {
    const who = await resolveSession(db, req.cookies[SESSION_COOKIE]);
    if (!who) return reply.code(401).send({ error: "unauthenticated" });

    const asked = Number(req.query.limit ?? AUDIT_TRAIL_DEFAULT_LIMIT);
    if (!Number.isInteger(asked) || asked < 1) return reply.code(400).send({ error: "invalid_request" });
    const limit = Math.min(asked, AUDIT_TRAIL_MAX_LIMIT);
    const cursor = readCursor(req.query.before);
    if (cursor === "invalid") return reply.code(400).send({ error: "invalid_request" });

    const everyone = hasBackendPermission(who.role, "audit:view");
    /* Events of the business that hang off no branch (its creation, its
       billing) are the owner's to read. */
    const wholeBusiness = everyone && who.role === "administrator";
    const branches = who.authorizedBranchIds.length ? who.authorizedBranchIds : [who.branchId];
    const cursorAt = cursor ? new Date(cursor.ms) : null;

    const branchList = sql.join(branches.map((b) => sql`${b}`), sql`, `);
    const deskScope = wholeBusiness
      ? sql`TRUE`
      : everyone
        ? sql`branch_id IN (${branchList})`
        : sql`actor_id = ${who.id}`;
    const deskPage = cursorAt
      ? sql`AND at < ${cursorAt.toISOString()}::timestamptz + interval '1 millisecond'
            AND (date_trunc('milliseconds', at), id) < (${cursorAt.toISOString()}::timestamptz, ${cursor!.id})`
      : sql``;
    const deskRows = await db.execute(sql`
      SELECT id, actor_id, action, branch_id, detail, date_trunc('milliseconds', at) AS at
        FROM audit_events
       WHERE tenant_id = ${who.tenantId} AND legal_entity_id = ${who.legalEntityId}
         AND ${deskScope} ${deskPage}
       ORDER BY date_trunc('milliseconds', at) DESC, id DESC
       LIMIT ${limit + 1}
    `);
    const rows: Row[] = (deskRows.rows as { id: string; actor_id: string | null; action: string; branch_id: string; detail: unknown; at: string | Date }[]).map((r) => ({
      id: r.id,
      at: new Date(r.at),
      actorId: r.actor_id,
      action: r.action,
      branchId: r.branch_id,
      detail: auditDetailLine(typeof r.detail === "string" ? safeJson(r.detail) : r.detail),
      source: "desk",
    }));

    /* The ledger's trail exists only where the ledger does. */
    const pool = ledgerPoolFor(app);
    if (pool) {
      const params: unknown[] = [who.tenantId, who.legalEntityId];
      let scope: string;
      if (wholeBusiness) scope = "TRUE";
      else if (everyone) { params.push(branches); scope = `a.branch_id = ANY($${params.length}::text[])`; }
      else { params.push(who.id); scope = `a.actor_id = $${params.length}`; }
      let page = "";
      if (cursorAt) {
        params.push(cursorAt.toISOString(), cursor!.id);
        page = `AND a.created_at < $${params.length - 1}::timestamptz + interval '1 millisecond'
                AND (date_trunc('milliseconds', a.created_at), a.event_id) < ($${params.length - 1}::timestamptz, $${params.length})`;
      }
      /* A client's file is named in these rows. They are read by whoever
         may open a client's file, and by nobody else. */
      const clientRows = hasBackendPermission(who.role, "customer:view") ? "" : "AND a.action NOT LIKE 'client.%'";
      params.push(limit + 1);
      /* A deal is shown by the reference printed on its receipt, not by
         its internal id. The join stays inside the same business. */
      const ledgerRows = await pool.query(
        `SELECT a.event_id, a.actor_id, a.action, a.branch_id, COALESCE(t.transaction_ref, a.target_id) AS target_id, a.reason,
                date_trunc('milliseconds', a.created_at) AS at
           FROM ledger_audit_events a
           LEFT JOIN ledger_transactions t
             ON a.action LIKE 'transaction.%' AND t.transaction_id = a.target_id
            AND t.tenant_id = a.tenant_id AND t.legal_entity_id = a.legal_entity_id
          WHERE a.tenant_id = $1 AND a.legal_entity_id = $2 AND ${scope} ${clientRows} ${page}
          ORDER BY date_trunc('milliseconds', a.created_at) DESC, a.event_id DESC
          LIMIT $${params.length}`,
        params,
      );
      for (const r of ledgerRows.rows as { event_id: string; actor_id: string; action: string; branch_id: string; target_id: string; reason: string | null; at: Date }[]) {
        rows.push({
          id: r.event_id,
          at: new Date(r.at),
          actorId: r.actor_id,
          action: r.action,
          branchId: r.branch_id,
          detail: ledgerDetailLine(r.target_id, r.reason),
          source: "ledger",
        });
      }
    }

    rows.sort(byNewest);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    const more = rows.length > limit && last !== undefined;

    /* Names for the people on this page. Somebody who has left still has
       a row; an actor who is not this business's staff is CurrencyDesk's
       own support, or the system. */
    const staff = await db
      .select({ id: schema.staffUsers.id, staffId: schema.staffUsers.staffId, name: schema.staffUsers.name })
      .from(schema.staffUsers)
      .where(and(eq(schema.staffUsers.tenantId, who.tenantId), eq(schema.staffUsers.legalEntityId, who.legalEntityId)));
    const names = new Map<string, string>();
    for (const s of staff) { names.set(s.id, s.name); names.set(s.staffId, s.name); }
    const nameOf = (row: Row) => {
      if (row.actorId && names.has(row.actorId)) return names.get(row.actorId)!;
      return row.action.startsWith("admin.") ? "CurrencyDesk support" : "System";
    };

    return reply.send({
      scope: wholeBusiness ? "business" : everyone ? "branches" : "own",
      events: page.map((row) => ({
        id: `${row.source}:${row.id}`,
        at: row.at.toISOString(),
        actor: nameOf(row),
        action: row.action,
        label: auditLabel(row.action),
        detail: row.detail,
        branchId: row.branchId,
        source: row.source,
      })),
      nextBefore: more ? `${last!.at.getTime()}_${last!.id}` : null,
    });
  });
}

function safeJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}
