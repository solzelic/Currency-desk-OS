/* CD-14: the server owns the deal fee (GitHub #457).

   The server prices the fee from the owner's settings (defaultFee,
   feeTiers) when a deal is quoted. Staff may still charge another fee;
   the quote and the posted deal keep both, and every change is in the
   audit trail against that deal. A cut past the owner's line
   (feeDiscountWarnPct, default 50%) warns ("warn", the default) or needs
   a supervisor's PIN at the same till ("approve", a CD-140 step-up token
   bound to the quote). On a Canadian desk the 3,000 and 10,000 lines and
   the 24-hour total count the cash handed over, fee included, and a fee
   cut may never carry a deal under a line it reaches at the shop's fee.

   Setup is the guardrails suite's: the demo desk on pack-ca-v1, a till,
   and a board with USD at 1.4 and 2% buy and 3% sell margins. */
import pg from "pg";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createDb, type DbHandle } from "../src/db/index.js";
import { staffUsers } from "../src/db/schema.js";
import { clearPinAttempts, hashPin } from "../src/routes/pin.js";
import { auditDetailLine, auditLabel } from "../src/routes/audit-trail.js";
import { DEMO, seed } from "../src/seed.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
let pool: pg.Pool, app: FastifyInstance, handle: DbHandle;
const idOf = (staffId: string) => `${DEMO.tenantId}:${staffId}`;
const REFUSED = "This fee cannot be changed. Ask a supervisor.";

const deal = (inputAmount: string, extra: Record<string, unknown> = {}) => ({
  customerId: "customer-demo",
  from: "CAD",
  to: "USD",
  inputAmount,
  direction: "customer_buy_foreign",
  ...extra,
});
const postBody = (overrides: Record<string, unknown> = {}) => ({
  idempotencyKey: `fee-${Date.now()}-${Math.random()}`,
  purpose: "Personal travel",
  sourceOfFunds: "Employment income",
  ...overrides,
});
async function cookie(staffId = "m.costa") {
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { staffId, password: DEMO.password } });
  return { cdos_session: login.cookies.find((c) => c.name === "cdos_session")!.value };
}
async function reset() {
  await pool.query(
    "TRUNCATE ledger_vault_balances,ledger_vault_movements,ledger_cost_lot_consumption,ledger_cost_lots,ledger_cost_events,quote_events,quote_overrides,quotes,ledger_operational_cash_movements,ledger_till_counts,ledger_till_count_batches,ledger_till_sessions,ledger_audit_events,ledger_reversal_entries,ledger_reversals,ledger_till_movements,ledger_journal_entries,ledger_transactions,ledger_idempotency,ledger_till_balances,ledger_rates,ledger_customers,ledger_principals,rate_boards,market_rates CASCADE",
  );
  await pool.query("DELETE FROM boc_daily_rates");
  const s = [DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId, DEMO.workspaceId, "till-01"];
  await pool.query("INSERT INTO tenants (id,name) VALUES ($1,'York FX') ON CONFLICT DO NOTHING", [s[0]]);
  await pool.query(
    `INSERT INTO legal_entities
       (id,tenant_id,name,home_currency,jurisdiction_pack_id,jurisdiction_pack_version)
     VALUES ($1,$2,'York FX Canada','CAD','pack-ca-v1',1)
     ON CONFLICT (id) DO UPDATE
       SET home_currency='CAD', jurisdiction_pack_id='pack-ca-v1', jurisdiction_pack_version=1, id_threshold=NULL`,
    [s[1], s[0]],
  );
  await pool.query("INSERT INTO branches (id,tenant_id,legal_entity_id,name) VALUES ($1,$2,$3,'Yorkville') ON CONFLICT DO NOTHING", [s[2], s[0], s[1]]);
  await pool.query(
    "INSERT INTO ledger_principals VALUES ($1||':m.costa',$1,$2,$3,$4,$5,'teller','[\"br-yorkville\"]'),($1||':r.haddad',$1,$2,$3,$4,$5,'branch_manager','[\"br-yorkville\"]')",
    s,
  );
  await pool.query("INSERT INTO ledger_customers VALUES ('customer-demo',$1,$2,$3,$4,'Demo Customer','Normal','verified')", s.slice(0, 4));
  for (const [c, v] of [["CAD", 50000], ["USD", 20000]])
    await pool.query("INSERT INTO ledger_till_balances VALUES ($1,$2,$3,$4,$5,$6,$7)", [...s, c, v]);
  await pool.query(
    `INSERT INTO ledger_till_sessions
      (session_id,tenant_id,legal_entity_id,branch_id,workspace_id,till_id,
       session_number,business_date,status,opened_by,opened_at)
     VALUES ('session-1',$1,$2,$3,$4,$5,1,current_date,'open',$1||':m.costa',now())`,
    s,
  );
  await pool.query("INSERT INTO market_rates (id,provider,mids,fetched_at) VALUES ('snap-1','test','{\"USD\":1.4}',now())");
  await pool.query(
    'INSERT INTO rate_boards (id,tenant_id,legal_entity_id,branch_id,buy_margin,sell_margin,board_rows,market_snapshot_id,published_at) VALUES (\'board-1\',$1,$2,$3,0.02,0.03,\'{"USD":{"mid":1.4,"show":true}}\',\'snap-1\',now())',
    s.slice(0, 3),
  );
}
const settings = async (value: unknown) => {
  await pool.query(
    "INSERT INTO tenant_state (tenant_id,state) VALUES ($1,$2) ON CONFLICT (tenant_id) DO UPDATE SET state=EXCLUDED.state",
    [DEMO.tenantId, JSON.stringify({ cdos_settings: value })],
  );
};
const quote = async (payload: Record<string, unknown>, staffId = "m.costa") => {
  const made = await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(staffId), payload });
  expect(made.statusCode, made.body).toBe(201);
  return made.json();
};
const post = async (quoteId: string, extra: Record<string, unknown> = {}, staffId = "m.costa") =>
  app.inject({ method: "POST", url: `/api/quotes/${quoteId}/post`, cookies: await cookie(staffId), payload: postBody(extra) });
const audits = async (action: string) =>
  (await pool.query("SELECT actor_id, detail, at FROM audit_events WHERE tenant_id=$1 AND action=$2 ORDER BY at", [DEMO.tenantId, action])).rows;
const posted = async (quoteId: string) =>
  (await pool.query(
    "SELECT fee_cad::text AS fee, pricing_fee_cad::text AS pricing, fee_changed_by, fee_changed_at, fee_change_reason, fee_warning_accepted, fee_approved_by, cash_in_home::text AS cash FROM ledger_transactions WHERE quote_id=$1",
    [quoteId],
  )).rows[0];
/* A supervisor's (or anyone's) PIN typed at the teller's till, as the
   keypad asks for it: a step-up token for this quote. */
const approval = async (staffId: string, quoteId: string) => {
  await handle.db.update(staffUsers).set({ pinHash: await hashPin("2468"), pinMustChange: false }).where(eq(staffUsers.id, idOf(staffId)));
  clearPinAttempts(idOf(staffId));
  const res = await app.inject({
    method: "POST", url: "/api/staff/pin/verify", cookies: await cookie("m.costa"),
    payload: { staffId, pin: "2468", action: "deal.fee.approve", target: quoteId },
  });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().token as string;
};

postgres("the deal fee is the server's", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    const real = await createDb();
    await real.close();
    delete process.env.DATABASE_URL;
    process.env.PGLITE_MEMORY = "1";
    process.env.LEDGER_DATABASE_URL = url;
    pool = new pg.Pool({ connectionString: url });
    handle = await createDb();
    await seed(handle.db);
    /* seed() adds the auditor and the compliance officer only on staging
       (STAGING=1), so this suite adds them itself, from the teller's row. */
    for (const [staffId, name, role] of [["l.berg", "L. Berg", "auditor"], ["c.adebayo", "C. Adebayo", "compliance_officer"]] as const) {
      await handle.db.execute(sql`
        INSERT INTO staff_users (id, tenant_id, legal_entity_id, branch_id, staff_id, name, role, authorized_branch_ids, password_hash, active)
        SELECT ${DEMO.tenantId} || ':' || ${staffId}, tenant_id, legal_entity_id, branch_id, ${staffId}, ${name}, ${role}::staff_role, authorized_branch_ids, password_hash, true
          FROM staff_users WHERE staff_id = 'm.costa'
        ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, active = true
      `);
    }
    app = await buildApp(handle.db);
  });
  afterAll(async () => {
    await pool.query("DELETE FROM tenant_state WHERE tenant_id=$1", [DEMO.tenantId]);
    await pool.query("DELETE FROM audit_events WHERE tenant_id=$1 AND action LIKE 'deal.fee%'", [DEMO.tenantId]);
    await app.close();
    await handle.close();
    await pool.end();
    delete process.env.LEDGER_DATABASE_URL;
  });
  beforeEach(async () => {
    await reset();
    await pool.query("DELETE FROM tenant_state WHERE tenant_id=$1", [DEMO.tenantId]);
    await pool.query("DELETE FROM audit_events WHERE tenant_id=$1 AND action LIKE 'deal.fee%'", [DEMO.tenantId]);
  });

  it("prices the fee on the server, from the default and the tiers", async () => {
    await settings({ defaultFee: 3, feeTiers: [{ over: 2000, fee: 7 }] });
    const c = await cookie();
    const small = await app.inject({ method: "POST", url: "/api/quotes/preview", cookies: c, payload: { from: "CAD", to: "USD", inputAmount: "1000.00", direction: "customer_buy_foreign" } });
    expect(small.statusCode, small.body).toBe(200);
    expect(small.json()).toMatchObject({ pricingFeeCad: "3.00", feeCad: "3.00", fee: { needs: "none", changed: false } });
    const big = await app.inject({ method: "POST", url: "/api/quotes/preview", cookies: c, payload: { from: "CAD", to: "USD", inputAmount: "2500.00", direction: "customer_buy_foreign" } });
    expect(big.json()).toMatchObject({ pricingFeeCad: "7.00", feeCad: "7.00" });

    const made = await quote(deal("1000.00"));
    expect(made).toMatchObject({ feeCad: "3.00", pricingFeeCad: "3.00", inputWithFee: "1003.00", fee: { needs: "none", changed: false } });
    const res = await post(made.quoteId);
    expect(res.statusCode, res.body).toBe(201);
    expect(await posted(made.quoteId)).toMatchObject({ fee: "3.00", pricing: "3.00", fee_changed_by: null, fee_changed_at: null, fee_warning_accepted: false });
    expect(await audits("deal.fee_changed")).toEqual([]);
  });

  it("stores a fee the teller typed as the fee charged, and puts the change in the audit trail", async () => {
    await settings({ defaultFee: 3 });
    const made = await quote(deal("1000.00", { feeCad: "2.00", feeReason: "Regular customer" }));
    expect(made).toMatchObject({ feeCad: "2.00", pricingFeeCad: "3.00", feeChangeReason: "Regular customer", fee: { needs: "none", changed: true, discountPct: "33.33" } });
    const res = await post(made.quoteId);
    expect(res.statusCode, res.body).toBe(201);
    const row = await posted(made.quoteId);
    expect(row).toMatchObject({ fee: "2.00", pricing: "3.00", fee_changed_by: idOf("m.costa"), fee_change_reason: "Regular customer" });
    expect(row.fee_changed_at).toBeInstanceOf(Date);
    const [logged] = await audits("deal.fee_changed");
    expect(logged.actor_id).toBe(idOf("m.costa"));
    expect(logged.detail).toMatchObject({
      quoteId: made.quoteId,
      transactionRef: res.json().transactionRef,
      dealById: idOf("m.costa"),
      changedById: idOf("m.costa"),
      pricingFee: "3.00",
      chargedFee: "2.00",
      discountPct: "33.33",
    });
    /* As the Audit Trail tool shows it. */
    expect(auditLabel("deal.fee_changed")).toBe("Deal fee changed");
    const line = auditDetailLine(logged.detail);
    expect(line).toContain(res.json().transactionRef);
    expect(line).toContain("Deal by m.costa");
    expect(line).toContain("Fee changed by m.costa");
    expect(line).toContain("Fee 3.00 to 2.00, 33.33% off");
    expect(line).toContain("Regular customer");
  });

  it("in warn mode, posts a cut past the line and records that the warning was accepted", async () => {
    await settings({ defaultFee: 10 });
    const made = await quote(deal("1000.00", { feeCad: "1.00" }));
    expect(made.fee).toMatchObject({ needs: "warn", mode: "warn", discountPct: "90.00", warnPct: "50" });
    const res = await post(made.quoteId, { feeWarningAccepted: true });
    expect(res.statusCode, res.body).toBe(201);
    expect(await posted(made.quoteId)).toMatchObject({ fee: "1.00", pricing: "10.00", fee_warning_accepted: true, fee_approved_by: null });
    const [logged] = await audits("deal.fee_changed");
    expect(logged.detail).toMatchObject({ warningAccepted: true, discountPct: "90.00" });
    expect(auditDetailLine(logged.detail)).toContain("Discount warning accepted");
  });

  it("in approve mode, refuses a cut past the line without a supervisor's approval", async () => {
    await settings({ defaultFee: 10, feeDiscountApproval: "approve" });
    const made = await quote(deal("1000.00", { feeCad: "1.00" }));
    expect(made.fee).toMatchObject({ needs: "approve", mode: "approve" });
    const bare = await post(made.quoteId);
    expect(bare.statusCode).toBe(422);
    expect(bare.json().code).toBe("FEE_APPROVAL_REQUIRED");
    const forged = await post(made.quoteId, { feeApprovalToken: "f".repeat(64) });
    expect(forged.statusCode).toBe(422);
    expect(forged.json().code).toBe("FEE_APPROVAL_REFUSED");
    expect(await posted(made.quoteId)).toBeUndefined();
    expect(await audits("deal.fee_changed")).toEqual([]);
  });

  /* A trainee is a teller on the server (onboarding/provision.ts). */
  it.each(["s.iqbal", "l.berg", "c.adebayo"])("in approve mode, refuses a token from %s (teller, auditor, compliance officer)", async (staffId) => {
    await settings({ defaultFee: 10, feeDiscountApproval: "approve" });
    const made = await quote(deal("1000.00", { feeCad: "1.00" }));
    const token = await approval(staffId, made.quoteId);
    const res = await post(made.quoteId, { feeApprovalToken: token });
    expect(res.statusCode, res.body).toBe(422);
    expect(res.json().code).toBe("FEE_APPROVAL_REFUSED");
    expect(await posted(made.quoteId)).toBeUndefined();
  });

  it("in approve mode, posts with a supervisor's PIN for this quote, and names them", async () => {
    await settings({ defaultFee: 10, feeDiscountApproval: "approve" });
    const other = await quote(deal("500.00", { feeCad: "1.00" }));
    const made = await quote(deal("1000.00", { feeCad: "1.00" }));
    /* A token for another quote is not this approval. */
    const elsewhere = await approval("a.singh", other.quoteId);
    const wrong = await post(made.quoteId, { feeApprovalToken: elsewhere });
    expect(wrong.json().code).toBe("FEE_APPROVAL_REFUSED");
    const token = await approval("a.singh", made.quoteId);
    const res = await post(made.quoteId, { feeApprovalToken: token });
    expect(res.statusCode, res.body).toBe(201);
    expect(await posted(made.quoteId)).toMatchObject({ fee: "1.00", pricing: "10.00", fee_approved_by: "a.singh" });
    const [logged] = await audits("deal.fee_changed");
    expect(logged.detail).toMatchObject({ approvedById: "a.singh" });
    expect(auditDetailLine(logged.detail)).toContain("Approved by a.singh");
    /* Spent: the same token does not approve twice. */
    const again = await quote(deal("1000.00", { feeCad: "1.00" }));
    expect((await post(again.quoteId, { feeApprovalToken: token })).json().code).toBe("FEE_APPROVAL_REFUSED");
  });

  it("never warns when the fee is raised", async () => {
    await settings({ defaultFee: 3, feeDiscountWarnPct: 0, feeDiscountApproval: "approve" });
    const made = await quote(deal("1000.00", { feeCad: "25.00" }));
    expect(made.fee).toMatchObject({ needs: "none", changed: true, discountPct: "0.00" });
    const res = await post(made.quoteId);
    expect(res.statusCode, res.body).toBe(201);
    expect(await posted(made.quoteId)).toMatchObject({ fee: "25.00", pricing: "3.00", fee_warning_accepted: false, fee_approved_by: null });
    const [logged] = await audits("deal.fee_changed");
    expect(logged.detail).toMatchObject({ pricingFee: "3.00", chargedFee: "25.00", discountPct: "0.00" });
  });

  it("counts the fee toward the 3,000 identification line", async () => {
    await pool.query("UPDATE ledger_customers SET id_status='missing' WHERE customer_id='customer-demo'");
    /* CAD 2,998 and a CAD 3.00 fee is CAD 3,001 handed over. */
    const over = await quote(deal("2998.00", { feeCad: "3.00" }));
    const refused = await post(over.quoteId);
    expect(refused.statusCode).toBe(422);
    expect(refused.json().code).toBe("COMPLIANCE_BLOCKED");
    expect(await posted(over.quoteId)).toBeUndefined();
    /* CAD 2,998 and CAD 1.00 is CAD 2,999: under the line. */
    const under = await quote(deal("2998.00", { feeCad: "1.00" }));
    const res = await post(under.quoteId);
    expect(res.statusCode, res.body).toBe(201);
    expect((await posted(under.quoteId)).cash).toBe("2999.00");
  });

  it("counts the fee toward the 10,000 large cash line and the 24-hour total", async () => {
    const made = await quote(deal("9998.00", { feeCad: "3.00" }));
    const res = await post(made.quoteId);
    expect(res.statusCode, res.body).toBe(201);
    /* cash_in_home is what the large cash report and the 24-hour total
       read back. */
    expect((await posted(made.quoteId)).cash).toBe("10001.00");
  });

  it("refuses a fee cut that would carry a deal under the 3,000 line, and logs it for compliance review", async () => {
    await settings({ defaultFee: 3 });
    /* At the shop's fee this deal is CAD 3,001; with no fee, CAD 2,998. */
    const made = await quote(deal("2998.00", { feeCad: "0.00" }));
    const res = await post(made.quoteId, { feeWarningAccepted: true });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "FEE_BELOW_LINE", message: REFUSED });
    expect(await posted(made.quoteId)).toBeUndefined();
    const [logged] = await audits("deal.fee_change_refused");
    expect(logged.detail).toMatchObject({ quoteId: made.quoteId, line: "id", pricingFee: "3.00", chargedFee: "0.00", review: "compliance" });
    expect(auditLabel("deal.fee_change_refused")).toMatch(/compliance review/);
    /* A smaller cut that stays over the line posts. */
    const kept = await quote(deal("2998.00", { feeCad: "2.00" }));
    expect((await post(kept.quoteId)).statusCode).toBe(201);
  });

  it("refuses a fee cut that would carry a deal under the 10,000 line", async () => {
    await settings({ defaultFee: 3 });
    const made = await quote(deal("9998.00", { feeCad: "1.00" }));
    const res = await post(made.quoteId);
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "FEE_BELOW_LINE", message: REFUSED });
    expect((await audits("deal.fee_change_refused"))[0].detail).toMatchObject({ line: "report" });
  });

  it("refuses a fee cut that would carry the 24-hour total under 10,000", async () => {
    await settings({ defaultFee: 3 });
    const first = await quote(deal("5000.00"));
    expect((await post(first.quoteId)).statusCode).toBe(201);
    /* 5,003 already today. At the shop's fee this deal is 4,998, so the
       day is 10,001; with no fee it is 4,995, and the day 9,998. */
    const made = await quote(deal("4995.00", { feeCad: "0.00" }));
    const res = await post(made.quoteId, { feeWarningAccepted: true });
    expect(res.statusCode).toBe(422);
    expect(res.json()).toMatchObject({ code: "FEE_BELOW_LINE", message: REFUSED });
    expect((await audits("deal.fee_change_refused"))[0].detail).toMatchObject({ line: "rolling" });
  });

  it("lets a raised fee carry a deal over a line", async () => {
    const made = await quote(deal("2998.00", { feeCad: "5.00" }));
    const res = await post(made.quoteId);
    expect(res.statusCode, res.body).toBe(201);
    expect((await posted(made.quoteId)).cash).toBe("3003.00");
  });
});
