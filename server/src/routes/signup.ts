/* ============================================================
   Signup — create a new desk (tenant) with email verification.
     POST /api/signup            { businessName, ownerName, email, password, slug }
       → holds a pending signup, emails a 6-digit code. No tenant yet.
     POST /api/signup/verify     { email, code }
       → on the right code, creates the tenant + owner and signs them in.
     POST /api/signup/resend     { email } → re-sends the code (throttled).

   The tenant is created ONLY after the email is verified, so abandoned
   signups leave no orphan shops. The owner is an administrator whose
   staff id is their email (email-as-identity).
   ============================================================ */
import type { FastifyInstance } from "fastify";
import { forgetClaimedCount } from "./early-access.js";
import { eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { schema } from "../db/index.js";
import type { Db } from "../db/index.js";
import { audit } from "../audit.js";
import { hashPassword } from "../auth/password.js";
import { checkPrivilegedPassword, privilegedPasswordBody } from "../auth/account-password.js";
import { createSession, SESSION_COOKIE } from "../auth/sessions.js";
import { sendEmail, makeCode, hashCode, codeMatches, verificationEmail } from "../email.js";
import { closeApplication, provisionDesk, slugTaken } from "../onboarding/provision.js";
import { isStagingFreshShop, STAGING_OWNER_DOMAIN } from "./staging-fresh-shop.js";
/* One list of reserved words and one address shape, shared with desk
   creation and the Early Access address check. */
import { isReservedSlug, slugShape } from "../onboarding/reserved-slugs.js";
import { tenantPlan } from "./tenant.js";

const CODE_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;

const emailShape = z.string().trim().toLowerCase().email().max(160);

// the guided-onboarding answers (all optional): regulator/country, home
// currency, MSB number + address, chosen plan, compliance ID threshold.
const onboardingShape = z
  .object({
    country: z.string().max(60).optional(),
    regulator: z.string().max(60).optional(),
    homeCurrency: z.string().max(8).optional(),
    msbNumber: z.string().max(60).optional(),
    address: z.string().max(160).optional(),
    city: z.string().max(80).optional(),
    region: z.string().max(40).optional(),
    postal: z.string().max(16).optional(),
    /* Both vocabularies land here — the API's tiers and the design's plan
       ids — so this takes the string and the creation path decides what it
       is worth. An unknown one becomes a trial, never a free upgrade. */
    plan: z.string().max(20).optional(),
    idThreshold: z.number().nonnegative().max(1_000_000).optional(),
  })
  .passthrough();

/* Who is allowed to open a desk.

   The site says early access, a first cohort, a hundred places — and until
   now anyone who found the wizard's URL could create a desk anyway, which
   made all of that decoration. A desk is created only for an address the
   operator has actually invited from the control panel.

   The invite is the gate, and pressing "invited" on an application is what
   opens it — no separate token to mint, expire or lose, and the applicant's
   own email address is the key. An address we already accepted can come back
   too: a signup abandoned halfway must not lock somebody out of their place.

   EARLY_ACCESS_OPEN=1 takes the gate off for general availability. Platform
   admins are unaffected — they create desks directly from the panel. */
async function usesSignupV21(db: Db, email: string): Promise<boolean> {
  const rows = await db.select({ cdId: schema.enquiries.cdId }).from(schema.enquiries)
    .where(sql`lower(${schema.enquiries.email}) = ${email.toLowerCase()}`);
  return rows.some((row) => !!row.cdId);
}

async function isInvited(db: Db, email: string): Promise<boolean> {
  if (await usesSignupV21(db, email)) return false;
  if (process.env.EARLY_ACCESS_OPEN === "1") return true;
  const rows = await db.select().from(schema.enquiries).where(eq(schema.enquiries.email, email));
  return rows.some((r) => r.kind === "early_access" && (r.status === "invited" || r.status === "accepted"));
}

const signupBody = z.object({
  businessName: z.string().trim().min(1).max(120),
  ownerName: z.string().trim().min(1).max(120),
  email: emailShape,
  password: z.string().min(8, "password: at least 8 characters").max(512),
  slug: slugShape,
  onboarding: onboardingShape.optional(),
});
const verifyBody = z.object({ email: emailShape, code: z.string().trim().min(4).max(10) });
const resendBody = z.object({ email: emailShape });

// simple abuse brakes (in-memory): an email/IP can't spam signup or codes
const recent = new Map<string, number[]>();
const SIGNUP_IP_MAX_DEFAULT = 8;

/* Eight signups from one address an hour, unless SIGNUP_IP_MAX says
   otherwise. The browser-seam job sets that variable. Render does not.
   Unset, blank, or not a positive whole number stays at eight. */
export function signupIpMax(): number {
  const raw = process.env.SIGNUP_IP_MAX;
  if (raw == null || raw.trim() === "") return SIGNUP_IP_MAX_DEFAULT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return SIGNUP_IP_MAX_DEFAULT;
  return parsed;
}

export function resetSignupThrottle(): void {
  recent.clear();
}

const allow = (key: string, max: number, windowMs = 60 * 60 * 1000): boolean => {
  const now = Date.now();
  const hits = (recent.get(key) ?? []).filter((t) => now - t < windowMs);
  if (hits.length >= max) return false;
  hits.push(now);
  recent.set(key, hits);
  return true;
};

async function emailInUse(db: Db, email: string): Promise<boolean> {
  const rows = await db.select({ id: schema.staffUsers.id }).from(schema.staffUsers).where(eq(schema.staffUsers.staffId, email)).limit(1);
  return rows.length > 0;
}

export function registerSignupRoutes(app: FastifyInstance, db: Db) {
  const cookieOpts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

  async function issueCode(email: string, businessName: string): Promise<void> {
    const code = makeCode();
    await db
      .update(schema.pendingSignups)
      .set({ codeHash: hashCode(code), attempts: 0, expiresAt: new Date(Date.now() + CODE_TTL_MS) })
      .where(eq(schema.pendingSignups.email, email));
    const mail = verificationEmail(code, businessName);
    await sendEmail(email, mail.subject, { text: mail.text, html: mail.html });
  }

  app.post("/api/signup", async (req, reply) => {
    const parsed = signupBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request", detail: parsed.error.issues[0]?.message });
    const b = parsed.data;
    /* A staging fresh shop is the only writer of this domain. Live
       must not hold one, and must not be handed a code in the body. */
    if (b.email.endsWith(STAGING_OWNER_DOMAIN)) return reply.code(400).send({ error: "invalid_request" });
    if (isReservedSlug(b.slug)) return reply.code(409).send({ error: "slug_reserved", detail: "That desk address is reserved — pick another." });
    if (!allow("signup-ip:" + req.ip, signupIpMax()) || !allow("signup-email:" + b.email, 4)) {
      return reply.code(429).send({ error: "slow_down", detail: "Too many attempts — try again in a bit." });
    }
    if (await slugTaken(db, b.slug, b.email)) return reply.code(409).send({ error: "slug_taken", detail: "That desk address is taken — pick another." });
    if (await emailInUse(db, b.email)) {
      // don't reveal account existence in an obvious way, but block the collision
      return reply.code(409).send({ error: "email_in_use", detail: "That email already has a desk — sign in instead." });
    }
    /* After the collision checks, so somebody who already has a desk is told
       to sign in rather than that they were never invited. */
    if (!(await isInvited(db, b.email))) {
      return reply.code(403).send({
        error: "not_invited",
        detail: "Early access is invite-only right now. Apply at /signup and we'll be in touch.",
      });
    }

    const refusedPassword = privilegedPasswordBody(await checkPrivilegedPassword(b.password));
    if (refusedPassword) return reply.code(422).send(refusedPassword);
    const passwordHash = await hashPassword(b.password);
    const row = {
      id: randomUUID(),
      email: b.email,
      businessName: b.businessName,
      ownerName: b.ownerName,
      passwordHash,
      slug: b.slug,
      onboarding: b.onboarding ?? null,
      codeHash: "", // set by issueCode
      attempts: 0,
      expiresAt: new Date(Date.now() + CODE_TTL_MS),
    };
    // one pending per email — replace any prior attempt
    await db.insert(schema.pendingSignups).values(row).onConflictDoUpdate({
      target: schema.pendingSignups.email,
      set: { businessName: row.businessName, ownerName: row.ownerName, passwordHash, slug: row.slug, onboarding: row.onboarding },
    });
    await issueCode(b.email, b.businessName);
    return reply.code(201).send({ ok: true, email: b.email });
  });

  app.post("/api/signup/resend", async (req, reply) => {
    const parsed = resendBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    if (!allow("resend:" + parsed.data.email, 4)) return reply.code(429).send({ error: "slow_down", detail: "Hold on — wait before requesting another code." });
    const rows = await db.select().from(schema.pendingSignups).where(eq(schema.pendingSignups.email, parsed.data.email)).limit(1);
    const p = rows[0];
    /* Resend would email, and in dev it would log, a code that staging
       already showed once. Leave the stored hash as it is. */
    if (p && !(await usesSignupV21(db, p.email)) && !p.email.endsWith(STAGING_OWNER_DOMAIN)) await issueCode(p.email, p.businessName);
    return { ok: true }; // uniform response — don't reveal whether a pending signup exists
  });

  app.post("/api/signup/verify", async (req, reply) => {
    const parsed = verifyBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_request" });
    const { email, code } = parsed.data;
    const rows = await db.select().from(schema.pendingSignups).where(eq(schema.pendingSignups.email, email)).limit(1);
    const p = rows[0];
    if (!p || await usesSignupV21(db, email)) return reply.code(404).send({ error: "no_pending", detail: "Start the signup again — we couldn't find it." });
    if (p.expiresAt.getTime() < Date.now()) return reply.code(410).send({ error: "expired", detail: "That code expired — request a new one." });
    if (p.attempts >= MAX_ATTEMPTS) return reply.code(429).send({ error: "too_many_attempts", detail: "Too many tries — request a new code." });
    if (!codeMatches(code, p.codeHash)) {
      await db.update(schema.pendingSignups).set({ attempts: p.attempts + 1 }).where(eq(schema.pendingSignups.email, email));
      return reply.code(401).send({ error: "wrong_code", detail: "That code isn't right — check the email and try again." });
    }

    // verified — create the tenant + owner. Guard against a race where the slug
    // got taken between signup and verify.
    if (await slugTaken(db, p.slug, email)) return reply.code(409).send({ error: "slug_taken", detail: "That desk address was just taken — pick another." });

    const onb = (p.onboarding ?? {}) as Record<string, unknown>;
    /* Both the tier names the API takes directly and the design's own plan
       ids arrive here, because both doors write pendingSignups. Anything we
       do not recognise stays on trial rather than silently granting a tier
       nobody paid for. */
    const planFromOnboarding = typeof onb.plan === "string" ? onb.plan : "";
    const chosenPlan = ["basic", "pro", "premium"].includes(planFromOnboarding)
      ? planFromOnboarding
      : ({ rates: "basic", full: "premium", ai: "premium" } as Record<string, string>)[planFromOnboarding] ?? "trial";
    /* A signup that did not name a regulator is not a Canadian desk.
       The column default is still FINTRAC; writing "" here is what
       keeps that default from labelling a country that has no pack.
       Dropping the column default is a later migration. */
    const regulator = typeof onb.regulator === "string" ? onb.regulator.trim() : "";
    const msbNumber = typeof onb.msbNumber === "string" ? onb.msbNumber : null;
    const stagingTestShop = isStagingFreshShop(email, p.slug, req.headers);

    forgetClaimedCount();
    const { tenantId, legalEntityId, branchId, ownerId } = await provisionDesk(
      db,
      {
        businessName: p.businessName,
        legalName: p.businessName,
        ownerName: p.ownerName,
        email,
        slug: p.slug,
        plan: chosenPlan,
        setup: (p.onboarding ?? {}) as Record<string, unknown>,
        msbNumber,
        regulator,
        team: [],
        isTestShop: stagingTestShop,
        mustChangePassword: stagingTestShop,
      },
      p.passwordHash,
      "signup",
    );
    if (stagingTestShop) {
      await audit(db, {
        tenantId, legalEntityId, branchId, actorId: ownerId,
        action: "staging.fresh_shop_created",
        detail: { slug: p.slug },
      });
    }
    await db.delete(schema.pendingSignups).where(eq(schema.pendingSignups.email, email));
    await closeApplication(db, { email }, tenantId, "signup", p.onboarding ?? {});

    const { token, expiresAt } = await createSession(db, ownerId);
    reply.setCookie(SESSION_COOKIE, token, { ...cookieOpts, expires: expiresAt });
    // the DB records the raw plan ('trial') for future billing; entitlement is
    // resolved by tenantPlan (trial → premium-level access during the trial)
    const plan = await tenantPlan(db, tenantId);
    return reply.code(201).send({
      user: { id: email, name: p.ownerName, role: "administrator", tenantId, legalEntityId, branchId, authorizedBranchIds: [branchId], mustChangePassword: stagingTestShop, plan },
      tenant: { id: tenantId, name: p.businessName, slug: p.slug, plan, setup: p.onboarding ?? null },
    });
  });
}
