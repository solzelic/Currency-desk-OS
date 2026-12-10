/* A locked desk is locked on the server (CD-319).

   Lock desk used to be a screen in the browser. It held against a reload
   and a wrong PIN, but anyone with developer tools could remove it and the
   server went on serving the session. Now Lock desk marks the session
   (POST /api/desk/lock) and this hook, before every /api route, answers
   423 desk_locked while the mark is there.

   What stays open is exact, and for the same reason as the
   must-change-password gate beside it: a gate must not block the only
   calls that can lift it.
     - the PIN check, which clears the mark when the PIN is the session's
       own person's and is right;
     - switching to another person and signing out, which end the session;
     - "who am I", so a reload can show the lock screen instead of the desk;
     - Lock desk itself;
     - the sign-in doors and public routes the password gate already lets
       through, because they do not authorize from this cookie.
   Changing the password is not open: it is work done as the person, and
   the person has not proved they are back. */
import type { FastifyInstance } from "fastify";
import type { Db } from "../db/index.js";
import { deskLockOf, SESSION_COOKIE } from "./sessions.js";
import { skipsPasswordChangeGate } from "./password-change-gate.js";

const OPEN_WHILE_LOCKED = new Set([
  "POST /api/staff/pin/verify",
  "POST /api/auth/switch",
  "POST /api/auth/logout",
  "GET /api/auth/me",
  "POST /api/desk/lock",
]);

export function skipsDeskLockGate(method: string, url: string): boolean {
  const stop = url.search(/[?#]/);
  const path = stop === -1 ? url : url.slice(0, stop);
  const key = `${method.toUpperCase()} ${path}`;
  if (OPEN_WHILE_LOCKED.has(key)) return true;
  if (key === "POST /api/auth/change-password") return false;
  return skipsPasswordChangeGate(method, url);
}

export const DESK_LOCKED = {
  error: "desk_locked",
  detail: "The desk is locked. Your PIN unlocks it.",
} as const;

export function registerDeskLockGate(app: FastifyInstance, db: Db): void {
  app.addHook("onRequest", async (req, reply) => {
    const url = req.url ?? "/";
    if (!url.startsWith("/api/")) return;
    if (skipsDeskLockGate(req.method, url)) return;
    const token = req.cookies?.[SESSION_COOKIE];
    if (!token) return;
    if (!(await deskLockOf(db, token))) return;
    return reply.code(423).send(DESK_LOCKED);
  });
}
