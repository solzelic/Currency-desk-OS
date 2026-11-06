/* ============================================================
   Demo seed — mirrors the STAFF list in os-src/cdos-base.jsx
   (Yorkville Desk, till-01, j.masri / r.haddad / a.singh) so the
   two sides agree on day one.
   Idempotent: safe to run repeatedly. Passwords are per-employee
   and managed in-app (Settings → Employees); the seed password is
   only the FIRST-BOOT bootstrap for a brand-new database and never
   touches existing accounts.
   ============================================================ */
import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { seedWalkthrough } from "./onboarding/walkthrough.js";
import { createDb, schema } from "./db/index.js";
import { audit } from "./audit.js";
import { hashPassword } from "./auth/password.js";
import { revokeAllSessions } from "./auth/sessions.js";
import { isStagingRuntime } from "./auth/staging-runtime.js";
import { ensureDefaultChequeSchedule } from "./state/default-cheque-schedule.js";

export const DEMO = {
  tenantId: "tnt-yorkfx",
  legalEntityId: "le-yorkfx-canada",
  branchId: "br-yorkville",
  workspaceId: "ws-yorkville-till-01",
  // first-boot bootstrap password for a brand-new database only —
  // SEED_PASSWORD env if set, "yorkville" for local dev. Once accounts
  // exist their passwords are individual and this value is ignored.
  password: process.env.SEED_PASSWORD ?? "yorkville",
};

export async function seed(db: Awaited<ReturnType<typeof createDb>>["db"]) {
  const passwordHash = await hashPassword(DEMO.password);

  // the rehearsal application, always present so onboarding can be practised
  await seedWalkthrough(db);

  await db.insert(schema.tenants).values({ id: DEMO.tenantId, name: "York FX", siteSlug: "yorkfx" }).onConflictDoNothing();
  await ensureDefaultChequeSchedule(db, DEMO.tenantId);
  // existing databases predate the hosted-site column — claim the slug once
  await db
    .update(schema.tenants)
    .set({ siteSlug: "yorkfx" })
    .where(and(eq(schema.tenants.id, DEMO.tenantId), isNull(schema.tenants.siteSlug)));
  await db
    .insert(schema.legalEntities)
    .values({ id: DEMO.legalEntityId, tenantId: DEMO.tenantId, name: "York Currency Exchange Inc.", msbNumber: "M12345678", jurisdiction: "FINTRAC", homeCurrency: "CAD", jurisdictionPackId: "pack-ca-v1", jurisdictionPackVersion: 1 })
    .onConflictDoNothing();
  await db
    .insert(schema.branches)
    .values({ id: DEMO.branchId, tenantId: DEMO.tenantId, legalEntityId: DEMO.legalEntityId, name: "Yorkville Desk", province: "ON" })
    .onConflictDoNothing();
  await db
    .insert(schema.workspaces)
    .values({ id: DEMO.workspaceId, tenantId: DEMO.tenantId, legalEntityId: DEMO.legalEntityId, branchId: DEMO.branchId, tillId: "till-01" })
    .onConflictDoNothing();

  const staff = [
    // matches the prototype's demo directory (cdos-os.jsx employees)
    { staffId: "j.masri", name: "J. Masri", role: "administrator" as const },
    { staffId: "r.haddad", name: "R. Haddad", role: "branch_manager" as const },
    { staffId: "a.singh", name: "A. Singh", role: "supervisor" as const },
    { staffId: "m.costa", name: "M. Costa", role: "teller" as const },
    { staffId: "s.iqbal", name: "S. Iqbal", role: "teller" as const },
  ];
  /* seed() runs on production. These two are not in that list.
     There is no host at boot, so the flag alone decides. Same
     first-create insert: an existing password is left alone. */
  const stagingStaff = process.env.STAGING === "1" ? [
    { staffId: "c.adebayo", name: "C. Adebayo", role: "compliance_officer" as const },
    { staffId: "l.berg", name: "L. Berg", role: "auditor" as const },
  ] : [];
  // initial rate board publication — factory rates from the prototype's
  // converter (yorkfx-converter.js CUR list). perCad = units per 1 CAD;
  // the board stores mid = CAD per 1 unit, so mid = 1 / perCad.
  const perCad: Record<string, number> = {
    USD: 0.7331, EUR: 0.6798, GBP: 0.5779, CHF: 0.6512, AUD: 1.119, JPY: 109.9,
    CNY: 5.284, INR: 60.31, AED: 2.6926, PHP: 41.15, MXN: 12.42, KRW: 982.4,
    HKD: 5.731, SGD: 0.9912, NZD: 1.2204, HUF: 262.3, TWD: 23.45, DKK: 5.071,
    ILS: 2.701, SEK: 7.842, NOK: 7.815, ZAR: 13.48, BRL: 3.951, THB: 26.38,
    PLN: 2.931, TRY: 23.82, SAR: 2.749, PKR: 204.3,
  };
  const existingBoard = await db.select({ id: schema.rateBoards.id }).from(schema.rateBoards).limit(1);
  if (existingBoard.length === 0) {
    const boardRows: Record<string, { mid: number; show: boolean }> = {};
    for (const [code, units] of Object.entries(perCad)) {
      boardRows[code] = { mid: Number((1 / units).toPrecision(6)), show: true };
    }
    await db.insert(schema.rateBoards).values({
      id: "seed-board-v1",
      tenantId: DEMO.tenantId,
      legalEntityId: DEMO.legalEntityId,
      branchId: DEMO.branchId,
      buyMargin: "0.015",
      sellMargin: "0.015",
      boardRows,
      boardOrder: ["CAD", ...Object.keys(perCad)],
      publishedBy: "seed",
    });
  }

  /* Staging accounts must not inherit the yorkville fallback.
     No SEED_PASSWORD means a random secret nobody is told, and
     password sign-in for those two is off. Production staff
     keep the existing first-boot password. */
  let stagingPasswordHash = passwordHash;
  if (stagingStaff.length > 0 && !process.env.SEED_PASSWORD) {
    stagingPasswordHash = await hashPassword(randomBytes(32).toString("base64url"));
    console.log("Password sign-in is off for staging staff.");
  }
  const insertStaff = async (
    s: { staffId: string; name: string; role: (typeof staff)[number]["role"] | (typeof stagingStaff)[number]["role"] },
    hash: string,
  ) => {
    await db
      .insert(schema.staffUsers)
      .values({
        id: `${DEMO.tenantId}:${s.staffId}`,
        tenantId: DEMO.tenantId,
        legalEntityId: DEMO.legalEntityId,
        branchId: DEMO.branchId,
        staffId: s.staffId,
        name: s.name,
        role: s.role,
        authorizedBranchIds: [DEMO.branchId],
        passwordHash: hash,
      })
      // per-employee credentials: never touch an existing account — passwords
      // are set and reset in-app by managers, not by the environment
      .onConflictDoNothing();
  };
  for (const s of staff) await insertStaff(s, passwordHash);
  for (const s of stagingStaff) await insertStaff(s, stagingPasswordHash);

  /* One role per person. Jakob is the Owner, and only when this
     process is a staging host with STAGING exactly "1". The insert
     does not touch a row that already exists. j.masri stays, with
     the same id and password, and cannot sign in. */
  if (!isStagingRuntime(undefined)) return;
  await insertStaff({ staffId: "j.subotic", name: "Jakob Subotic", role: "administrator" }, stagingPasswordHash);
  const masriId = `${DEMO.tenantId}:j.masri`;
  const masri = await db.select().from(schema.staffUsers).where(eq(schema.staffUsers.id, masriId)).limit(1).then((rows) => rows[0]);
  if (!masri?.active) return;
  await db.update(schema.staffUsers).set({ active: false }).where(and(eq(schema.staffUsers.id, masriId), eq(schema.staffUsers.active, true)));
  await revokeAllSessions(db, masriId);
  await audit(db, {
    tenantId: masri.tenantId,
    legalEntityId: masri.legalEntityId,
    branchId: masri.branchId,
    actorId: "system",
    action: "staff.deactivated",
    detail: { staffId: "j.masri", reason: "staging_owner" },
  });
}

// CLI: npm run seed
if (process.argv[1] && process.argv[1].endsWith("seed.ts")) {
  const handle = await createDb();
  await seed(handle.db);
  console.log("seeded demo tenant (password: %s)", DEMO.password);
  await handle.close();
}

/* A test shop. Transfers are off for a real shop until transfer records
   are kept on the server (CD-111, GitHub #599), and on for a test shop:
   the staging demo and the staging door's shops (server/src/staging),
   and the shops of a test harness (the seam server, the server tests),
   which call this. Production never does: seed() leaves the flag alone. */
export async function markTestShop(
  db: Awaited<ReturnType<typeof createDb>>["db"],
  tenantId: string = DEMO.tenantId,
  on = true,
): Promise<void> {
  await db.update(schema.tenants).set({ isTestShop: on }).where(eq(schema.tenants.id, tenantId));
}
