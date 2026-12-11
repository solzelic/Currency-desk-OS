/* Server errors, kept where somebody will see them.

   Before this, a request that failed with a 500 wrote one line to the
   host's log and nothing else. Nobody was told, and nothing counted how
   often it happened.

   WHAT IS KEPT, AND WHAT IS NOT
   An error's message can hold SQL and every bound value: an owner's
   email, a PIN hash, a CurrencyDesk ID (error-reason.ts). A request's URL
   holds client and document ids. Neither is stored or emailed. One
   failure is kept as:
     - the error's class name, and the SQLSTATE of a database failure;
     - the route as it was registered (/api/clients/:clientId), never
       the URL that was asked for;
     - the method and the status sent;
     - the places in our own code the stack passes through, as file,
       line and function name, with no message;
     - the deployed commit.
   That is enough to open the file at the line, and none of it is about
   a customer.

   The same failure is one row. It is counted, with when it was first and
   last seen, so a flood is a number and not ten thousand rows.

   SQLSTATE 57P01 (admin_shutdown) is not one of these. Postgres closed
   the connection: a Neon compute suspending after idle time, or pooled
   connections dropped when that database restarts. The query did not
   fail because of a bug in it. The row is not stored and nobody is
   emailed. The request still fails for the person who sent it. It is
   not run again. A write can commit and then lose the connection before
   the answer comes back, and posting that write a second time can move
   cash twice. */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { errorReason, isDatabaseError } from "../error-reason.js";
import { sendEmail } from "../email.js";
import { esc } from "../emails/design.js";
import { noteDatabase } from "./signals.js";

export type ErrorKind = "request" | "response" | "process" | "job";
export interface CapturedError {
  kind: ErrorKind;
  /** The registered route pattern, or the name of the job. */
  where: string;
  method?: string;
  status?: number;
  error?: unknown;
}
export interface ErrorGroup {
  fingerprint: string;
  kind: ErrorKind;
  name: string;
  sqlState: string | null;
  whereAt: string;
  method: string | null;
  status: number | null;
  frames: string[];
  count: number;
  firstSeen: string;
  lastSeen: string;
  lastCommit: string | null;
  resolvedAt: string | null;
}

const MAX_FRAMES = 8;
const serverRoot = new URL("../../", import.meta.url).pathname;

/* The lines of a stack that are places in code. The first line of a
   stack is the message and is never read. A frame is kept as
   "function (file:line)" with the path made relative; a frame that does
   not look like one is dropped whole. */
export function stackFrames(error: unknown): string[] {
  const stack = error instanceof Error && typeof error.stack === "string" ? error.stack : "";
  const frames: string[] = [];
  for (const line of stack.split("\n")) {
    const match = /^\s+at (?:(?:async )?([A-Za-z_$][\w$.<>]*(?: \[as [\w$]+\])?) \()?(?:file:\/\/)?(\/[^\s():]+):(\d+):\d+\)?$/.exec(line);
    if (!match) continue;
    const [, fn, file, lineNo] = match;
    if (!file || file.includes("/node_modules/")) continue;
    const short = file.startsWith(serverRoot) ? file.slice(serverRoot.length) : file.split("/").slice(-2).join("/");
    frames.push(`${fn ?? "(anonymous)"} (${short}:${lineNo})`);
    if (frames.length === MAX_FRAMES) break;
  }
  return frames;
}

const clean = (value: string, max: number) => value.replace(/[^\w\-./:*() ]/g, "").slice(0, max);

export function describe(captured: CapturedError): Omit<ErrorGroup, "count" | "firstSeen" | "lastSeen" | "lastCommit" | "resolvedAt"> {
  const reason = captured.error === undefined ? { name: captured.kind === "response" ? "ServerErrorResponse" : "Error" } : errorReason(captured.error);
  const frames = stackFrames(captured.error);
  const whereAt = clean(captured.where || "unknown", 160);
  const method = captured.method ? clean(captured.method.toUpperCase(), 10) : null;
  const status = typeof captured.status === "number" && Number.isInteger(captured.status) ? captured.status : null;
  const sqlState = "sqlState" in reason && reason.sqlState ? reason.sqlState : null;
  const fingerprint = createHash("sha256")
    .update([captured.kind, reason.name, sqlState ?? "", method ?? "", whereAt, frames[0] ?? "", status ?? ""].join("|"))
    .digest("hex")
    .slice(0, 20);
  return { fingerprint, kind: captured.kind, name: reason.name, sqlState, whereAt, method, status, frames };
}

export const deployedCommitShort = () => {
  const raw = process.env.RENDER_GIT_COMMIT ?? "";
  return /^[0-9a-f]{7,40}$/i.test(raw) ? raw.slice(0, 7) : null;
};

/* ---- telling somebody ------------------------------------------------- */

/* The same failure is emailed once, then at most once an hour while it
   keeps happening. No more than this many emails go out in any hour,
   whatever is failing, so an outage cannot bury the inbox it is trying
   to reach. Kept in memory: a restart may repeat one alert. */
export const ALERT_REPEAT_MS = 60 * 60_000;
export const ALERTS_PER_HOUR = 6;
const lastAlert = new Map<string, number>();
let alertTimes: number[] = [];

export function shouldAlert(fingerprint: string, now = Date.now()): boolean {
  const before = lastAlert.get(fingerprint);
  if (before !== undefined && now - before < ALERT_REPEAT_MS) return false;
  alertTimes = alertTimes.filter((t) => now - t < 60 * 60_000);
  if (alertTimes.length >= ALERTS_PER_HOUR) return false;
  lastAlert.set(fingerprint, now);
  alertTimes.push(now);
  if (lastAlert.size > 500) for (const [key, at] of lastAlert) if (now - at > ALERT_REPEAT_MS) lastAlert.delete(key);
  return true;
}
export function resetAlerts(): void {
  lastAlert.clear();
  alertTimes = [];
  saveRestsUntil = 0;
}

/* Who is told. ERROR_ALERT_EMAILS when set, otherwise the platform
   owners. An empty ERROR_ALERT_EMAILS turns alerts off. */
export function alertRecipients(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.ERROR_ALERT_EMAILS !== undefined ? env.ERROR_ALERT_EMAILS : env.PLATFORM_ADMIN_EMAILS ?? "";
  return raw.split(",").map((s) => s.trim()).filter((s) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s));
}

export function alertEmail(group: ReturnType<typeof describe>, count: number, environment: string, commit: string | null) {
  const what = `${group.name}${group.sqlState ? ` (SQLSTATE ${group.sqlState})` : ""}`;
  const at = `${group.method ? `${group.method} ` : ""}${group.whereAt}`;
  const subject = `[CurrencyDesk ${environment}] ${what} at ${at}`.slice(0, 180);
  const lines = [
    `${what}`,
    `Where: ${at}`,
    ...(group.status ? [`Status sent: ${group.status}`] : []),
    `Seen: ${count} time${count === 1 ? "" : "s"}`,
    `Environment: ${environment}${commit ? `, commit ${commit}` : ""}`,
    "",
    ...(group.frames.length ? ["In our code:", ...group.frames.map((f) => `  ${f}`)] : ["No stack was available."]),
    "",
    "The error's message and the request are not included, because they can hold customer data. The admin panel's Errors page lists every failure and how often.",
  ];
  const text = lines.join("\n");
  const html = `<pre style="font-family:ui-monospace,Menlo,monospace;font-size:13px;line-height:1.55;color:#17140F;white-space:pre-wrap">${esc(text)}</pre>`;
  return { subject, text, html };
}

/* ---- keeping it -------------------------------------------------------- */

const environmentName = () => (process.env.STAGING === "1" ? "staging" : process.env.NODE_ENV === "production" ? "live" : process.env.NODE_ENV ?? "development");

export const SAVE_REST_MS = 30_000;
let saveRestsUntil = 0;

/* Record one failure. Never throws: the thing that reports failures must
   not be a new way for a request to fail.

   Postgres closed this connection on an administrator's instruction.
   Neon sends 57P01 when a compute suspends or restarts. It is not an
   application defect, and it is not retried (see the note at the top). */
export const ADMIN_SHUTDOWN = "57P01";

export async function recordServerError(db: Db, captured: CapturedError, now = Date.now(), email = true): Promise<{ fingerprint: string; count: number | null; alerted: boolean }> {
  const group = describe(captured);
  const commit = deployedCommitShort();
  if (captured.error !== undefined && isDatabaseError(captured.error)) noteDatabase(false, now);
  if (group.sqlState === ADMIN_SHUTDOWN) return { fingerprint: group.fingerprint, count: null, alerted: false };
  let count: number | null = null;
  /* After a save fails, saving is not tried again for half a minute. A
     database that is down should not also be asked to record each of the
     requests it is failing. */
  if (now < saveRestsUntil) count = null;
  else try {
    const saved = await db.execute(sql`
      INSERT INTO server_errors (fingerprint, kind, name, sql_state, where_at, method, status, frames, count, first_seen, last_seen, last_commit)
      VALUES (${group.fingerprint}, ${group.kind}, ${group.name}, ${group.sqlState}, ${group.whereAt}, ${group.method}, ${group.status},
              ${JSON.stringify(group.frames)}::jsonb, 1, now(), now(), ${commit})
      ON CONFLICT (fingerprint) DO UPDATE
        SET count = server_errors.count + 1, last_seen = now(), last_commit = EXCLUDED.last_commit, resolved_at = NULL
      RETURNING count
    `);
    count = Number((saved.rows[0] as { count?: unknown } | undefined)?.count ?? 0) || null;
  } catch (failure) {
    saveRestsUntil = now + SAVE_REST_MS;
    /* The database is the likeliest thing to be broken when this runs.
       The alert below still goes out. */
    console.error(`[monitoring] could not save an error (${errorReason(failure).name}). ${group.name} at ${group.whereAt}.`);
  }
  let alerted = false;
  const to = email && (environmentName() === "live" || process.env.ERROR_ALERT_EMAILS !== undefined) ? alertRecipients() : [];
  if (to.length && shouldAlert(group.fingerprint, now)) {
    alerted = true;
    const mail = alertEmail(group, count ?? 1, environmentName(), commit);
    for (const address of to) {
      void sendEmail(address, mail.subject, { text: mail.text, html: mail.html }).catch(() => undefined);
    }
  }
  return { fingerprint: group.fingerprint, count, alerted };
}

export async function listServerErrors(db: Db, limit = 100): Promise<ErrorGroup[]> {
  const found = await db.execute(sql`
    SELECT fingerprint, kind, name, sql_state, where_at, method, status, frames, count, first_seen, last_seen, last_commit, resolved_at
      FROM server_errors
     ORDER BY (resolved_at IS NOT NULL), last_seen DESC
     LIMIT ${Math.min(500, Math.max(1, Math.trunc(limit)))}
  `);
  const iso = (value: unknown) => (value == null ? null : new Date(value as string | Date).toISOString());
  return (found.rows as Record<string, unknown>[]).map((r) => ({
    fingerprint: String(r.fingerprint),
    kind: r.kind as ErrorKind,
    name: String(r.name),
    sqlState: (r.sql_state as string | null) ?? null,
    whereAt: String(r.where_at),
    method: (r.method as string | null) ?? null,
    status: r.status == null ? null : Number(r.status),
    frames: Array.isArray(r.frames) ? (r.frames as string[]) : typeof r.frames === "string" ? (JSON.parse(r.frames) as string[]) : [],
    count: Number(r.count),
    firstSeen: iso(r.first_seen)!,
    lastSeen: iso(r.last_seen)!,
    lastCommit: (r.last_commit as string | null) ?? null,
    resolvedAt: iso(r.resolved_at),
  }));
}

/* Mark one failure as dealt with. If it happens again it comes back. */
export async function resolveServerError(db: Db, fingerprint: string): Promise<boolean> {
  if (!/^[0-9a-f]{20}$/.test(fingerprint)) return false;
  const done = await db.execute(sql`UPDATE server_errors SET resolved_at = now() WHERE fingerprint = ${fingerprint} AND resolved_at IS NULL RETURNING fingerprint`);
  return done.rows.length > 0;
}

export async function openServerErrorCount(db: Db, sinceMs: number): Promise<{ groups: number; times: number }> {
  const found = await db.execute(sql`
    SELECT count(*)::int AS groups, COALESCE(sum(count), 0)::int AS times
      FROM server_errors WHERE resolved_at IS NULL AND last_seen >= ${new Date(sinceMs).toISOString()}::timestamptz
  `);
  const row = (found.rows[0] ?? {}) as { groups?: unknown; times?: unknown };
  return { groups: Number(row.groups ?? 0), times: Number(row.times ?? 0) };
}
