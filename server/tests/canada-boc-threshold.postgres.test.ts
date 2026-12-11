/* The Canadian dollar lines at the Bank of Canada's rate (CD-146,
   GitHub #631), against a real PostgreSQL ledger.

   The fault: the 3,000 identification line, the 10,000 report line and
   the 24-hour total were measured at the shop's board mid. A board mid
   2% under the bank's rate values USD worth CAD 3,050 at CAD 2,989, and
   nobody is asked for identification.

   The desk here has a board that is 2% under the bank on US dollars:
     bank   1 USD = 1.4000 CAD
     board  1 USD = 1.3720 CAD   (units_per_cad 0.728862973761)
   USD 2,178.57 is CAD 3,050.00 at the bank and CAD 2,989.00 on the board.

   Every posting test here failed before the change: the first deal went
   through unidentified, and the stored figures were the board's. */
import pg from "pg";
import Decimal from "decimal.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/index.js";
import { runMigrations } from "../src/db/migrations.js";
import { resolvePack } from "../src/ledger/jurisdiction.js";
import { LedgerService, type LedgerActor } from "../src/ledger/service.js";
import { OVER_EVERY_LINE, canadaThresholdValue, decideCanadaThreshold, isCanadaPack, needsThresholdReview } from "../src/ledger/canada-threshold.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

/* Fresh desks on every run. A post is idempotent on its key and the
   24-hour total reads back what earlier deals stored, so a second run
   against the same database must not meet the first run's deals. */
const RUN = Math.random().toString(36).slice(2, 8);
const TENANT = "tnt-boc631";
const V1 = `le-boc631-v1-${RUN}`;
const V2 = `le-boc631-v2-${RUN}`;
const GB = `le-boc631-gb-${RUN}`;
const BOARD_USD_PER_CAD = "0.728862973761"; // 1 / 1.3720
const BOC_USD = "1.4000";

let handle: DbHandle;
let pool: pg.Pool;
let ledger: LedgerService;

const scopeOf = (entityId: string) => ({ tenantId: TENANT, legalEntityId: entityId, branchId: `br-${entityId}`, workspaceId: `ws-${entityId}`, tillId: `till-${entityId}` });
const tellerOf = (entityId: string): LedgerActor => ({ userId: `teller-${entityId}`, ...scopeOf(entityId), role: "teller", authorizedBranchIds: [`br-${entityId}`] });
const known = (entityId: string) => `known-${entityId}`;
const walkIn = (entityId: string, n = 1) => `walkin-${n}-${entityId}`;

async function desk(entityId: string, packId: string, version: number, home = "CAD") {
  const s = scopeOf(entityId);
  await pool.query(
    `INSERT INTO legal_entities (id, tenant_id, name, home_currency, jurisdiction_pack_id, jurisdiction_pack_version)
     VALUES ($1,$2,$1,$5,$3,$4) ON CONFLICT (id) DO NOTHING`,
    [entityId, TENANT, packId, version, home],
  );
  await pool.query(
    `INSERT INTO branches (id, tenant_id, legal_entity_id, name, timezone) VALUES ($1,$2,$3,'BoC test','America/Toronto') ON CONFLICT (id) DO NOTHING`,
    [s.branchId, TENANT, entityId],
  );
  await pool.query(
    `INSERT INTO ledger_principals (user_id, tenant_id, legal_entity_id, branch_id, workspace_id, till_id, role, authorized_branch_ids)
     VALUES ($1,$2,$3,$4,$5,$6,'teller',$7) ON CONFLICT DO NOTHING`,
    [`teller-${entityId}`, s.tenantId, s.legalEntityId, s.branchId, s.workspaceId, s.tillId, JSON.stringify([s.branchId])],
  );
  await pool.query(
    `INSERT INTO ledger_customers (customer_id, tenant_id, legal_entity_id, branch_id, workspace_id, name, risk, id_status) VALUES
       ($1,$2,$3,$4,$5,'Ada Known','normal','verified'),
       ($6,$2,$3,$4,$5,'Walk-in One','normal','missing'),
       ($7,$2,$3,$4,$5,'Walk-in Two','normal','missing'),
       ($8,$2,$3,$4,$5,'Walk-in Three','normal','missing')
     ON CONFLICT DO NOTHING`,
    [known(entityId), s.tenantId, s.legalEntityId, s.branchId, s.workspaceId, walkIn(entityId, 1), walkIn(entityId, 2), walkIn(entityId, 3)],
  );
  for (const [currency, perHome] of [[home, "1"], ["USD", home === "CAD" ? BOARD_USD_PER_CAD : "1.25"], ["EUR", "0.666666666667"], ["XOF", "440"]] as const) {
    if (currency === home && perHome !== "1") continue;
    await pool.query(
      `INSERT INTO ledger_rates (tenant_id, legal_entity_id, branch_id, workspace_id, currency, units_per_cad) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,
      [s.tenantId, s.legalEntityId, s.branchId, s.workspaceId, currency, perHome],
    );
    await pool.query(
      `INSERT INTO ledger_till_balances (tenant_id, legal_entity_id, branch_id, workspace_id, till_id, currency, available_amount) VALUES ($1,$2,$3,$4,$5,$6,10000000) ON CONFLICT DO NOTHING`,
      [s.tenantId, s.legalEntityId, s.branchId, s.workspaceId, s.tillId, currency],
    );
  }
  await pool.query(
    `INSERT INTO ledger_till_sessions (session_id, tenant_id, legal_entity_id, branch_id, workspace_id, till_id, session_number, business_date, status, opened_by, opened_at)
     VALUES ($1,$2,$3,$4,$5,$6,1,current_date,'open',$7,now()) ON CONFLICT DO NOTHING`,
    [`sess-${entityId}`, s.tenantId, s.legalEntityId, s.branchId, s.workspaceId, s.tillId, `teller-${entityId}`],
  );
}

/* A date whose 16:30 Toronto publication has already passed. Today's
   rate is not in effect before 16:30. */
const IN_EFFECT = `(CASE WHEN (timezone('America/Toronto', now()))::time >= time '16:30'
  THEN (timezone('America/Toronto', now()))::date
  ELSE (timezone('America/Toronto', now()))::date - 1 END)`;

/* The bank's rate for a currency. daysAgo 0 is the rate in effect now. */
async function bank(currency: string, cadPerUnit: string, daysAgo = 0) {
  await pool.query(
    `INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit, fetched_at)
     VALUES (${IN_EFFECT} - $3::int, $1, $2, now())
     ON CONFLICT (rate_date, currency) DO UPDATE SET cad_per_unit = EXCLUDED.cad_per_unit,
       fetched_at = now()`,
    [currency, cadPerUnit, daysAgo],
  );
}
const noBank = (currency: string) => pool.query("DELETE FROM boc_daily_rates WHERE currency = $1", [currency]);

let key = 0;
const sell = (entityId: string, customerId: string, from: string, inputAmount: string, extra: Partial<{ purpose: string; sourceOfFunds: string; to: string }> = {}) =>
  ledger.post(tellerOf(entityId), {
    idempotencyKey: `boc631-${entityId}-${++key}`,
    customerId,
    from,
    to: extra.to ?? "CAD",
    inputAmount,
    feeCad: "0.00",
    purpose: extra.purpose ?? "Travel",
    sourceOfFunds: extra.sourceOfFunds ?? "Salary",
  });
const stored = async (transactionId: string) =>
  (await pool.query(
    `SELECT input_amount::text, output_amount::text, rate::text, cash_in_home::text,
            compliance_threshold_rate::text AS t_rate, compliance_threshold_rate_source AS t_source,
            compliance_threshold_rate_date::text AS t_date, compliance_threshold_rate_stale AS t_stale,
            compliance_threshold_rate_at AS t_at, compliance_threshold_rate_reason AS t_reason,
            compliance_threshold_boc_rate::text AS boc_rate, compliance_threshold_boc_date::text AS boc_date,
            compliance_threshold_boc_home::text AS boc_home,
            compliance_threshold_board_rate::text AS board_rate, compliance_threshold_board_date::text AS board_date,
            compliance_threshold_board_home::text AS board_home
       FROM ledger_transactions WHERE transaction_id = $1`,
    [transactionId],
  )).rows[0] as Record<string, string | boolean | Date | null>;
const count = async (entityId: string) =>
  (await pool.query("SELECT count(*)::int AS n FROM ledger_transactions WHERE legal_entity_id = $1", [entityId])).rows[0].n as number;

describe("the decision, with no database", () => {
  const d = (v: string) => new Decimal(v);
  const boc = (rate: string, late = false) => ({ rate: d(rate), rateDate: "2026-12-07", rateAt: null, late });

  it("takes dollars as they are", () => {
    const v = decideCanadaThreshold(d("3000.00"), "CAD", null, null);
    expect(v).toMatchObject({ source: null, stale: false, overEveryLine: false });
    expect(v.home!.toFixed(2)).toBe("3000.00");
  });

  it("values foreign cash at the bank's rate, not the board's", () => {
    const v = decideCanadaThreshold(d("2178.57"), "USD", boc("1.4000"), d("1.3720"));
    expect(v.home!.toFixed(2)).toBe("3050.00");
    expect(v).toMatchObject({ source: "boc", stale: false, rateDate: "2026-12-07" });
    expect(v.rate!.toFixed(4)).toBe("1.4000");
  });

  it("uses the board mid, and says so, when the bank publishes no rate for the currency", () => {
    const v = decideCanadaThreshold(d("1000000"), "XOF", null, d("0.002272727273"));
    expect(v).toMatchObject({ source: "no_boc", stale: false, rateDate: null, reason: "never_published" });
    expect(v.home!.toFixed(2)).toBe("2272.73");
  });

  it("treats a deal with no bank rate and no board rate as over every line", () => {
    for (const board of [null, d("0"), d("-1")]) {
      const v = decideCanadaThreshold(d("5.00"), "XOF", null, board);
      expect(v).toMatchObject({ home: null, rate: null, source: "none", overEveryLine: true });
    }
    expect(OVER_EVERY_LINE.gt("1000000000000")).toBe(true);
  });

  it("never values foreign cash one for one", () => {
    // the old screen fell back to a rate of 1 when a rate was missing
    const v = decideCanadaThreshold(d("5000"), "XOF", null, null);
    expect(v.home).toBeNull();
    expect(v.overEveryLine).toBe(true);
  });

  it("uses the board mid when the bank's rate is late, and does not put the bank's date on it", () => {
    const late = decideCanadaThreshold(d("1000"), "USD", boc("1.4500", true), d("1.3720"), { boardDate: "2026-12-08" });
    expect(late).toMatchObject({ source: "boc_late", stale: true, rateDate: "2026-12-08" });
    expect(late.home!.toFixed(2)).toBe("1372.00");
    expect(late.bocDate).toBe("2026-12-07");
    expect(late.bocHome!.toFixed(2)).toBe("1450.00");
    expect(late.boardHome!.toFixed(2)).toBe("1372.00");
    // late and no board at all: the bank's last figure, flagged, so the deal is not blocked
    const alone = decideCanadaThreshold(d("1000"), "SAR", boc("0.3600", true), null);
    expect(alone).toMatchObject({ source: "boc_late", stale: true, overEveryLine: false });
  });

  it("flags a late Bank figure that would cross 10,000 when the board would not", () => {
    const line = d("10000");
    // USD 7,000 is CAD 10,150 at 1.45 and CAD 9,604 at 1.3720.
    const late = decideCanadaThreshold(d("7000"), "USD", boc("1.4500", true), d("1.3720"), { boardDate: "2026-12-08" });
    expect(needsThresholdReview(late, line)).toBe(true);
    const under = decideCanadaThreshold(d("1000"), "USD", boc("1.4500", true), d("1.3720"), { boardDate: "2026-12-08" });
    expect(needsThresholdReview(under, line)).toBe(false);
    const fresh = decideCanadaThreshold(d("7000"), "USD", boc("1.4500"), d("1.3720"), { boardDate: "2026-12-08" });
    expect(needsThresholdReview(fresh, line)).toBe(false);
  });
});

postgres("Canadian lines at the Bank of Canada rate", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    handle = await createDb();
    pool = new pg.Pool({ connectionString: url });
    await runMigrations(pool);
    ledger = new LedgerService(pool);
    await pool.query("INSERT INTO tenants (id, name) VALUES ($1, $1) ON CONFLICT DO NOTHING", [TENANT]);
    await desk(V1, "pack-ca-v1", 1);
    await desk(V2, "pack-ca-v2", 2);
    await desk(GB, "pack-gb-v1", 1, "GBP");
    await pool.query("DELETE FROM boc_daily_rates WHERE currency IN ('USD','EUR','XOF')");
    await pool.query("DELETE FROM boc_feed");
    await pool.query("DELETE FROM boc_series");
    await bank("USD", BOC_USD);
    await bank("EUR", "1.5300");
  });

  afterAll(async () => {
    await pool.query("DELETE FROM boc_daily_rates WHERE currency IN ('USD','EUR','XOF')");
    await handle.close();
    await pool.end();
    delete process.env.DATABASE_URL;
  });

  it("knows a Canadian pack from the rest", async () => {
    const client = await pool.connect();
    try {
      expect(isCanadaPack(await resolvePack(client, V1))).toBe(true);
      expect(isCanadaPack(await resolvePack(client, V2))).toBe(true);
      const gb = await resolvePack(client, GB);
      expect(isCanadaPack(gb)).toBe(false);
      expect(await canadaThresholdValue(client, gb, { currency: "USD", amount: new Decimal("100"), boardMid: new Decimal("0.8") })).toBeNull();
    } finally {
      client.release();
    }
  });

  /* Acceptance check 6: the 3,050 example. */
  for (const [name, entityId] of [["version 1", V1], ["version 2", V2]] as const) {
    it(`asks for identification on USD worth CAD 3,050 at the bank when the board says 2,989 (${name})`, async () => {
      const before = await count(entityId);
      await expect(sell(entityId, walkIn(entityId, 1), "USD", "2178.57")).rejects.toMatchObject({ code: "COMPLIANCE_BLOCKED" });
      expect(await count(entityId)).toBe(before);
      // just under the line at the bank's rate still trades: USD 2,142.85 is CAD 2,999.99
      await expect(sell(entityId, walkIn(entityId, 1), "USD", "2142.85")).resolves.toMatchObject({ transactionId: expect.any(String) });
    });
  }

  /* Acceptance checks 2 and 3: what is frozen on the deal, and the price. */
  it("freezes the bank's rate, date, source and stale flag on the deal, and leaves the price at the board rate", async () => {
    const posted = await sell(V2, known(V2), "USD", "1000.00");
    const row = await stored(posted.transactionId);
    // the price: the board's 1.3720, as before
    expect(new Decimal(String(row.output_amount)).toFixed(2)).toBe("1372.00");
    // the lines: the bank's 1.4000
    expect(new Decimal(String(row.cash_in_home)).toFixed(2)).toBe("1400.00");
    expect(new Decimal(String(row.t_rate)).toFixed(4)).toBe("1.4000");
    expect(row.t_source).toBe("boc");
    expect(row.t_stale).toBe(false);
    const inEffect = (await pool.query(`SELECT ${IN_EFFECT}::text AS d`)).rows[0].d;
    expect(row.t_date).toBe(inEffect);
    expect(row.boc_date).toBe(inEffect);
    expect(row.t_at).toBeInstanceOf(Date);
  });

  it("takes dollars paid in as they are, with nothing converted", async () => {
    const posted = await sell(V2, known(V2), "CAD", "500.00", { to: "USD" });
    const row = await stored(posted.transactionId);
    expect(new Decimal(String(row.cash_in_home)).toFixed(2)).toBe("500.00");
    expect(row.t_source).toBeNull();
    expect(row.t_stale).toBeNull();
    // identification uses the higher leg, and that rate is kept beside the dollars
    expect(row.boc_rate).not.toBeNull();
  });

  it("prices a cross through dollars at the bank's rate for the currency received", async () => {
    // EUR 1,000 for USD: the bank says 1.5300, the board says 1.5000
    const posted = await sell(V2, known(V2), "EUR", "1000.00", { to: "USD" });
    const row = await stored(posted.transactionId);
    expect(new Decimal(String(row.cash_in_home)).toFixed(2)).toBe("1530.00");
    expect(row.t_source).toBe("boc");
  });

  /* Acceptance check 7, the 10,000 line. */
  it("asks for purpose and source at CAD 10,000 by the bank's rate, where the board says under", async () => {
    // USD 7,150 is CAD 10,010.00 at the bank and CAD 9,809.80 on the board
    await expect(sell(V1, known(V1), "USD", "7150.00", { purpose: "", sourceOfFunds: "" })).rejects.toMatchObject({ code: "COMPLIANCE_BLOCKED" });
    // USD 7,100 is CAD 9,940.00 at the bank: under the line, nothing asked
    await expect(sell(V1, known(V1), "USD", "7100.00", { purpose: "", sourceOfFunds: "" })).resolves.toMatchObject({ transactionId: expect.any(String) });
  });

  /* Acceptance check 7, the 24-hour window. */
  it("adds the 24-hour total at the bank's rate", async () => {
    // Two receipts of USD 2,100 and one of USD 2,000 from one walk-in.
    // At the bank: 2,940 + 2,940 + 2,940 + ... each is under 3,000 on its own.
    // USD 2,100 is CAD 2,940.00 at the bank and CAD 2,881.20 on the board.
    const who = walkIn(V2, 2);
    await expect(sell(V2, who, "USD", "2100.00")).resolves.toBeTruthy();
    await expect(sell(V2, who, "USD", "2100.00")).resolves.toBeTruthy();
    await expect(sell(V2, who, "USD", "2100.00")).resolves.toBeTruthy();
    // CAD 8,820 so far at the bank (8,643.60 on the board). USD 850 more is
    // CAD 1,190 at the bank, total 10,010: identity is required. On the
    // board it is 1,166.20, total 9,809.80, and it went through.
    await expect(sell(V2, who, "USD", "850.00")).rejects.toMatchObject({ code: "COMPLIANCE_BLOCKED" });
    // USD 800 is CAD 1,120, total 9,940: still under.
    await expect(sell(V2, who, "USD", "800.00")).resolves.toBeTruthy();
  });

  /* Acceptance check 4. */
  it("uses the board mid with its own source when the bank publishes no rate for the currency", async () => {
    await noBank("XOF");
    // board: 440 XOF per CAD. XOF 1,000,000 is CAD 2,272.73
    const posted = await sell(V2, known(V2), "XOF", "1000000");
    const row = await stored(posted.transactionId);
    expect(row.t_source).toBe("no_boc");
    expect(row.t_reason).toBe("never_published");
    expect(row.t_stale).toBe(false);
    expect(row.boc_date).toBeNull();
    expect(new Decimal(String(row.cash_in_home)).toFixed(2)).toBe("2272.73");
    // and the line still binds at that figure: XOF 1,320,000 is CAD 3,000.00
    await expect(sell(V2, walkIn(V2, 3), "XOF", "1320000")).rejects.toMatchObject({ code: "COMPLIANCE_BLOCKED" });
  });

  it("uses the board mid for a rate 6 or more days old, and stores both rates and both dates", async () => {
    await noBank("USD");
    await bank("USD", "1.4500", 9); // nine days old: late. Higher than the board's 1.3720.
    try {
      const posted = await sell(V2, known(V2), "USD", "1000.00");
      const row = await stored(posted.transactionId);
      expect(row.t_stale).toBe(true);
      expect(row.t_source).toBe("boc_late");
      expect(new Decimal(String(row.cash_in_home)).toFixed(2)).toBe("1372.00");
      expect(new Decimal(String(row.boc_rate)).toFixed(4)).toBe("1.4500");
      expect(new Decimal(String(row.board_rate)).toFixed(4)).toBe("1.3720");
      expect(row.boc_date).not.toBe(row.t_date);
      expect(row.t_date).toBe(row.board_date);
      // USD 7,000 is over the identification line at the board, so the ticket has to be on file.
      await pool.query(
        `INSERT INTO desk_clients
           (client_id, tenant_id, legal_entity_id, display_name, address_line, occupation, date_of_birth)
         VALUES ('cli-boc-review', $1, $2, 'Ada Known', '14 Elm Street', 'Teacher', '1984-03-02')
         ON CONFLICT DO NOTHING`,
        [TENANT, V2],
      );
      await pool.query("UPDATE ledger_customers SET client_id = 'cli-boc-review' WHERE customer_id = $1", [known(V2)]);
      // USD 7,000 is CAD 10,150 at the late bank rate and CAD 9,604 on the board.
      const flagged = await sell(V2, known(V2), "USD", "7000.00");
      const flag = await pool.query(
        "SELECT compliance_threshold_review AS review FROM ledger_transactions WHERE transaction_id = $1",
        [flagged.transactionId],
      );
      expect(flag.rows[0].review).toBe(true);

      await noBank("USD");
      await bank("USD", "1.3000", 9); // late and lower than the board: still the board
      const second = await sell(V2, known(V2), "USD", "1000.00");
      const other = await stored(second.transactionId);
      expect(other.t_stale).toBe(true);
      expect(other.t_source).toBe("boc_late");
      expect(new Decimal(String(other.cash_in_home)).toFixed(2)).toBe("1372.00");
      expect(new Decimal(String(other.boc_home)).toFixed(2)).toBe("1300.00");
    } finally {
      await noBank("USD");
      await bank("USD", BOC_USD);
    }
  });

  it("values a dropped currency at the board mid, with no stale flag", async () => {
    const s = scopeOf(V2);
    await pool.query("DELETE FROM boc_daily_rates WHERE currency = 'RUB'");
    await pool.query("DELETE FROM boc_series WHERE currency = 'RUB'");
    await pool.query(
      `INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit, fetched_at) VALUES ('2026-04-30', 'RUB', 0.01819, now())`,
    );
    await pool.query(
      `INSERT INTO ledger_rates (tenant_id, legal_entity_id, branch_id, workspace_id, currency, units_per_cad)
       VALUES ($1,$2,$3,$4,'RUB',50) ON CONFLICT DO NOTHING`,
      [s.tenantId, s.legalEntityId, s.branchId, s.workspaceId],
    );
    await pool.query(
      `INSERT INTO ledger_till_balances (tenant_id, legal_entity_id, branch_id, workspace_id, till_id, currency, available_amount)
       VALUES ($1,$2,$3,$4,$5,'RUB',10000000) ON CONFLICT DO NOTHING`,
      [s.tenantId, s.legalEntityId, s.branchId, s.workspaceId, s.tillId],
    );
    try {
      const posted = await sell(V2, known(V2), "RUB", "1000.00");
      const row = await stored(posted.transactionId);
      expect(row.t_source).toBe("no_boc");
      expect(row.t_reason).toBe("dropped");
      expect(row.t_stale).toBe(false);
      expect(row.t_date).not.toBe("2026-04-30");
      expect(row.boc_date).toBe("2026-04-30");
    } finally {
      await pool.query("DELETE FROM boc_daily_rates WHERE currency = 'RUB'");
      await pool.query("DELETE FROM boc_series WHERE currency = 'RUB'");
    }
  });

  it("asks for identification when the outgoing leg reaches the line and the cash paid does not", async () => {
    // CAD 2,950 in is under 3,000. The USD paid out, at the bank's 1.4000, is over.
    await expect(sell(V1, walkIn(V1, 1), "CAD", "2950.00", { to: "USD" })).rejects.toMatchObject({ code: "COMPLIANCE_BLOCKED" });
  });

  it("leaves a desk that is not Canadian exactly as it was", async () => {
    // a sterling book on the United Kingdom pack: the bank's table is not read
    const posted = await sell(GB, known(GB), "USD", "100.00", { to: "GBP" });
    const row = await stored(posted.transactionId);
    expect(row.t_source).toBeNull();
    expect(row.t_date).toBeNull();
    expect(row.t_stale).toBeNull();
    expect(new Decimal(String(row.cash_in_home)).toFixed(2)).toBe("80.00");
  });
});
