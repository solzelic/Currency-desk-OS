import Decimal from "decimal.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createDb, type DbHandle } from "../src/db/index.js";
import {
  LedgerError,
  LedgerService,
  type FrozenQuote,
  type LedgerActor,
} from "../src/ledger/service.js";
import { DEMO, seed } from "../src/seed.js";
import { financialState } from "./financial-state.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
let pool: pg.Pool, app: FastifyInstance, handle: DbHandle;
const body = {
  customerId: "customer-demo",
  from: "CAD",
  to: "USD",
  inputAmount: "1000.00",
  feeCad: "4.00",
  direction: "customer_buy_foreign",
};
const postBody = (idempotencyKey: string, overrides: Record<string, unknown> = {}) => ({
  idempotencyKey,
  purpose: "Personal travel",
  sourceOfFunds: "Employment income",
  ...overrides,
});
async function cookie(staffId = "m.costa") {
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    payload: { staffId, password: DEMO.password },
  });
  return {
    cdos_session: login.cookies.find((c) => c.name === "cdos_session")!.value,
  };
}
async function reset() {
  await pool.query(
    "TRUNCATE ledger_vault_balances,ledger_vault_movements,ledger_cost_lot_consumption,ledger_cost_lots,ledger_cost_events,quote_events,quote_overrides,quotes,ledger_operational_cash_movements,ledger_till_counts,ledger_till_count_batches,ledger_till_sessions,ledger_audit_events,ledger_reversal_entries,ledger_reversals,ledger_till_movements,ledger_journal_entries,ledger_transactions,ledger_idempotency,ledger_till_balances,ledger_rates,ledger_customers,ledger_principals,rate_boards,market_rates CASCADE",
  );
  const s = [
    DEMO.tenantId,
    DEMO.legalEntityId,
    DEMO.branchId,
    DEMO.workspaceId,
    "till-01",
  ];
  await pool.query(
    "INSERT INTO tenants (id,name) VALUES ($1,'York FX') ON CONFLICT DO NOTHING",
    [s[0]],
  );
  /* This desk is the Canadian demo. It has to name that pack. A missing
     pack is not filled in with Canada's rules. */
  await pool.query(
    `INSERT INTO legal_entities
       (id,tenant_id,name,home_currency,jurisdiction_pack_id,jurisdiction_pack_version)
     VALUES ($1,$2,'York FX Canada','CAD','pack-ca-v1',1)
     ON CONFLICT (id) DO UPDATE
       SET home_currency='CAD',
           jurisdiction_pack_id='pack-ca-v1',
           jurisdiction_pack_version=1`,
    [s[1], s[0]],
  );
  await pool.query(
    "INSERT INTO branches (id,tenant_id,legal_entity_id,name) VALUES ($1,$2,$3,'Yorkville') ON CONFLICT DO NOTHING",
    [s[2], s[0], s[1]],
  );
  await pool.query(
    "INSERT INTO ledger_principals VALUES ($1||':m.costa',$1,$2,$3,$4,$5,'teller','[\"br-yorkville\"]'),($1||':r.haddad',$1,$2,$3,$4,$5,'branch_manager','[\"br-yorkville\"]')",
    s,
  );
  await pool.query(
    "INSERT INTO ledger_customers VALUES ('customer-demo',$1,$2,$3,$4,'Demo Customer','Normal','verified')",
    s.slice(0, 4),
  );
  for (const [c, v] of [
    ["CAD", 25000],
    ["USD", 12000],
    ["EUR", 7000],
    ["GBP", 3500],
  ])
    await pool.query(
      "INSERT INTO ledger_till_balances VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [...s, c, v],
    );
  await pool.query(
    `INSERT INTO ledger_till_sessions
      (session_id,tenant_id,legal_entity_id,branch_id,workspace_id,till_id,
       session_number,business_date,status,opened_by,opened_at)
     VALUES ('session-1',$1,$2,$3,$4,$5,1,current_date,'open',$1||':m.costa',now())`,
    s,
  );
  await pool.query(
    "INSERT INTO market_rates (id,provider,mids,fetched_at) VALUES ('snap-1','test','{\"USD\":1.4,\"EUR\":1.5,\"GBP\":1.7}',now())",
  );
  await pool.query(
    'INSERT INTO rate_boards (id,tenant_id,legal_entity_id,branch_id,buy_margin,sell_margin,board_rows,market_snapshot_id,published_at) VALUES (\'board-1\',$1,$2,$3,0.02,0.03,\'{"USD":{"mid":1.4,"show":true},"EUR":{"mid":1.5,"show":true},"GBP":{"mid":1.7,"show":true}}\',\'snap-1\',now())',
    s.slice(0, 3),
  );
}
postgres("quote service against real PostgreSQL", () => {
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
    app = await buildApp(handle.db);
  });
  afterAll(async () => {
    /* The isolation test opens a second branch on the demo desk. */
    await pool.query("DELETE FROM rate_boards WHERE branch_id='br-quote-isolation'");
    await pool.query("DELETE FROM branches WHERE id='br-quote-isolation'");
    await app.close();
    await handle.close();
    await pool.end();
    delete process.env.LEDGER_DATABASE_URL;
  });
  beforeEach(reset);
  afterEach(() => {
    delete process.env.RATES_SYNC;
    delete process.env.RATE_BOARD_MAX_AGE_SECONDS;
  });
  /* The quote door used to be a four-way enum after the ledger dropped
     that ceiling. Every assertion here fails against
     `z.enum(["CAD","USD","EUR","GBP"])` — that is the point. Pair and
     desk-set rules still live in the service; this is only the shape. */
  it("quotes a peso the four-currency enum refused at the door", async () => {
    await pool.query(
      `UPDATE rate_boards
          SET board_rows = board_rows || '{"PHP":{"mid":0.024,"show":true},"MXN":{"mid":0.075,"show":true}}'::jsonb
        WHERE id='board-1'`,
    );
    const php = await app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: { ...body, to: "PHP" },
    });
    expect(php.statusCode).toBe(201);
    expect(php.json().from).toBe("CAD");
    expect(php.json().to).toBe("PHP");
    expect(php.json().buyOrSellSide).toBe("we_sell");

    const mxn = await app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: { ...body, to: "mxn" },
    });
    expect(mxn.statusCode).toBe(201);
    expect(mxn.json().to).toBe("MXN");
  });
  it("rejects something that is not a currency code, at the route", async () => {
    for (const to of ["PESOS", "US", "123", "php1", ""]) {
      const refused = await app.inject({
        method: "POST",
        url: "/api/quotes",
        cookies: await cookie(),
        payload: { ...body, to },
      });
      expect(refused.statusCode, `${JSON.stringify(to)} should be 400`).toBe(400);
      expect(refused.json().code).toBe("INVALID_REQUEST");
    }
  });
  it("still refuses a currency the ledger's columns cannot hold", async () => {
    const refused = await app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: { ...body, to: "KWD" },
    });
    expect(refused.statusCode).toBe(422);
    expect(refused.json().code).toBe("UNSUPPORTED_CURRENCY");
    expect(refused.json().message).toMatch(/three decimal places/i);
  });
  it("a preview writes no row", async () => {
    const names = await pool.query("SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1");
    const count = async () => {
      const out: Record<string, string> = {};
      for (const row of names.rows) {
        const id = '"' + String(row.name).replace(/"/g, '""') + '"';
        out[String(row.name)] = (await pool.query(`SELECT count(*)::text AS n FROM ${id}`)).rows[0].n;
      }
      return out;
    };
    const before = await count();
    const preview = await app.inject({ method: "POST", url: "/api/quotes/preview", cookies: await cookie(), payload: { from: "CAD", to: "USD", inputAmount: "1000.00", feeCad: "0.00", direction: "customer_buy_foreign" } });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().quoteId).toBeUndefined();
    expect(await count()).toEqual(before);
  });
  /* #631. The screen takes the value for the dollar lines from here
     and does not work one out from the board. */
  it("a preview says what the cash is worth for the dollar lines, at the Bank of Canada's rate", async () => {
    const ask = async (from: string, to: string, inputAmount: string, direction: string) => {
      const res = await app.inject({ method: "POST", url: "/api/quotes/preview", cookies: await cookie(), payload: { from, to, inputAmount, feeCad: "0.00", direction } });
      expect(res.statusCode, res.body).toBe(200);
      return res.json() as { marketMid: string; outputAmount: string; threshold: { home: string | null; overEveryLine: boolean; source: string | null; stale: boolean; rateDate: string | null } | null };
    };
    await pool.query("DELETE FROM boc_daily_rates WHERE currency = 'USD'");
    await pool.query("DELETE FROM boc_feed");
    try {
      // the bank publishes nothing for the currency: the board mid, and it says so
      const board = await ask("USD", "CAD", "1000.00", "customer_sell_foreign");
      expect(board.threshold).toMatchObject({ source: "no_boc", stale: false, overEveryLine: false });
      expect(Number(board.threshold!.home)).toBeCloseTo(1000 * Number(board.marketMid), 2);

      // the bank's rate is on file: the lines are measured at it, and the price does not move
      await pool.query(`INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit) VALUES (
        (CASE WHEN (timezone('America/Toronto', now()))::time >= time '16:30'
              THEN (timezone('America/Toronto', now()))::date
              ELSE (timezone('America/Toronto', now()))::date - 1 END), 'USD', 1.9000)`);
      const bank = await ask("USD", "CAD", "1000.00", "customer_sell_foreign");
      expect(bank.threshold).toMatchObject({ home: "1900.00", source: "boc", stale: false, overEveryLine: false });
      expect(bank.threshold!.rateDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(bank.outputAmount).toBe(board.outputAmount);

      // dollars in, foreign out: the identification figure is the higher leg.
      // USD paid out at the bank's 1.9000 is above the CAD 1,000 handed over.
      const dollars = await ask("CAD", "USD", "1000.00", "customer_buy_foreign");
      expect(dollars.threshold).toMatchObject({ source: "boc", stale: false, overEveryLine: false });
      expect(Number(dollars.threshold!.home)).toBeGreaterThan(1000);
    } finally {
      await pool.query("DELETE FROM boc_daily_rates WHERE currency = 'USD'");
    }
  });
  /* #631, on the path the real till takes: a frozen quote, then a post. */
  it("posts a frozen quote with the lines measured at the Bank of Canada's rate, and the price at the board", async () => {
    const bankRate = async (value: string | null) => {
      await pool.query("DELETE FROM boc_daily_rates WHERE currency = 'USD'");
      if (value) await pool.query(`INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit) VALUES (
        (CASE WHEN (timezone('America/Toronto', now()))::time >= time '16:30'
              THEN (timezone('America/Toronto', now()))::date
              ELSE (timezone('America/Toronto', now()))::date - 1 END), 'USD', $1)`, [value]);
    };
    const quote = async () => {
      const res = await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: { ...body, from: "USD", to: "CAD", inputAmount: "1000.00", feeCad: "0.00", direction: "customer_sell_foreign" } });
      expect(res.statusCode, res.body).toBe(201);
      return res.json() as { quoteId: string; outputAmount: string; marketMid: string };
    };
    const post = async (quoteId: string, key: string) => app.inject({ method: "POST", url: `/api/quotes/${quoteId}/post`, cookies: await cookie(), payload: postBody(key) });
    try {
      // USD 1,000 is well under CAD 3,000 on the board. At a bank rate of 3.2000 it is CAD 3,200.
      await bankRate("3.2000");
      await pool.query("UPDATE ledger_customers SET id_status='missing' WHERE customer_id='customer-demo'");
      const refusedQuote = await quote();
      expect(Number(refusedQuote.outputAmount)).toBeLessThan(3000);
      const refused = await post(refusedQuote.quoteId, "boc-quote-unidentified");
      expect(refused.statusCode, refused.body).toBeGreaterThanOrEqual(400);
      expect(refused.json().code).toBe("COMPLIANCE_BLOCKED");
      expect((await pool.query("SELECT count(*)::int AS n FROM ledger_transactions WHERE quote_id=$1", [refusedQuote.quoteId])).rows[0].n).toBe(0);

      // identified: it posts, the price is the board's, the stored line value is the bank's
      await pool.query("UPDATE ledger_customers SET id_status='verified' WHERE customer_id='customer-demo'");
      const made = await quote();
      const posted = await post(made.quoteId, "boc-quote-identified");
      expect(posted.statusCode, posted.body).toBe(201);
      const row = (await pool.query(
        "SELECT output_amount::text AS out, cash_in_home::text AS cash, compliance_threshold_rate::text AS rate, compliance_threshold_rate_source AS source, compliance_threshold_rate_stale AS stale, compliance_threshold_rate_date::text AS day FROM ledger_transactions WHERE quote_id=$1",
        [made.quoteId],
      )).rows[0];
      expect(new Decimal(row.out).eq(made.outputAmount)).toBe(true);
      expect(new Decimal(row.cash).toFixed(2)).toBe("3200.00");
      expect(new Decimal(row.rate).toFixed(4)).toBe("3.2000");
      expect(row).toMatchObject({ source: "boc", stale: false });
      expect(row.day).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      // no bank rate: the board mid, named as such, and the same figure the quote froze
      await bankRate(null);
      const boardQuote = await quote();
      const boardPosted = await post(boardQuote.quoteId, "boc-quote-board");
      expect(boardPosted.statusCode, boardPosted.body).toBe(201);
      const boardRow = (await pool.query("SELECT cash_in_home::text AS cash, compliance_threshold_rate_source AS source, compliance_threshold_rate_date AS day FROM ledger_transactions WHERE quote_id=$1", [boardQuote.quoteId])).rows[0];
      expect(boardRow).toMatchObject({ source: "no_boc" });
      expect(boardRow.day).not.toBeNull();
      expect(new Decimal(boardRow.cash).toFixed(2)).toBe(new Decimal(1000).mul(boardQuote.marketMid).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2));
    } finally {
      await bankRate(null);
      await pool.query("UPDATE ledger_customers SET id_status='verified' WHERE customer_id='customer-demo'");
    }
  });
  it("creates a customer-buy quote using We Sell with board and snapshot lineage", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    const q = res.json();
    expect(q.buyOrSellSide).toBe("we_sell");
    expect(q.rateBoardPublicationId).toBe("board-1");
    expect(q.marketSnapshotId).toBe("snap-1");
    expect(q.customerRate).toBe("0.692857142857");
    expect(q.outputAmount).toBe("692.86");
  });
  it("refuses a mismatched direction in cashier words", async () => {
    const quote = await app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: { ...body, direction: "customer_sell_foreign" },
    });
    expect(quote.statusCode).toBe(400);
    const message = String(quote.json().message ?? "");
    expect(message).not.toContain("direction and currencies disagree");
    expect(message).not.toContain("negative spread");
    expect(message).toMatch(/currency pair/);
  });
  it("quotes and posts whole yen and won, and refuses cents", async () => {
    await pool.query(
      `UPDATE rate_boards
          SET board_rows = board_rows || '{"JPY":{"mid":0.009276,"show":true},"KRW":{"mid":0.00098,"show":true}}'::jsonb
        WHERE id='board-1'`,
    );
    for (const code of ["JPY", "KRW"]) {
      await pool.query(
        "INSERT INTO ledger_till_balances VALUES ($1,$2,$3,$4,$5,$6,500000)",
        [DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId, DEMO.workspaceId, "till-01", code],
      );
    }
    const whole = async (to: string, mid: string) => {
      const quoted = await app.inject({
        method: "POST",
        url: "/api/quotes",
        cookies: await cookie(),
        payload: { ...body, to, inputAmount: "100.00", feeCad: "0.00" },
      });
      expect(quoted.statusCode, quoted.body).toBe(201);
      const q = quoted.json();
      const raw = new Decimal(100).mul(new Decimal(1).div(mid).mul("0.97"));
      const want = raw.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
      expect(new Decimal(q.outputAmount).eq(want)).toBe(true);
      const posted = await app.inject({
        method: "POST",
        url: `/api/quotes/${q.quoteId}/post`,
        cookies: await cookie(),
        payload: postBody(`whole-${to}`),
      });
      expect(posted.statusCode, posted.body).toBe(201);
      expect(new Decimal(posted.json().outputAmount).eq(want)).toBe(true);
      expect(posted.json().receipt.lines).toContain(`Received: ${want.toFixed(0)} ${to}`);
      const row = await pool.query(
        "SELECT output_amount FROM ledger_transactions WHERE quote_id=$1",
        [q.quoteId],
      );
      expect(new Decimal(row.rows[0].output_amount).eq(want)).toBe(true);
    };
    await whole("JPY", "0.009276");
    await whole("KRW", "0.00098");
    const refused = await app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: {
        ...body,
        from: "JPY",
        to: "CAD",
        inputAmount: "10000.55",
        feeCad: "0.00",
        direction: "customer_sell_foreign",
      },
    });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toMatch(/no minor unit/);
  });
  describe("fractional JPY route refusal (#553)", () => {
    beforeEach(async () => {
      await pool.query(
        `UPDATE rate_boards SET board_rows = board_rows ||
          '{"JPY":{"mid":0.01,"show":true}}'::jsonb WHERE id='board-1'`,
      );
      await pool.query(
        "INSERT INTO ledger_till_balances VALUES ($1,$2,$3,$4,'till-01','JPY',200000)",
        [DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId, DEMO.workspaceId],
      );
    });

    const sellYen = {
      ...body, from: "JPY", to: "CAD", inputAmount: "1500",
      feeCad: "0.00", direction: "customer_sell_foreign",
    };

    it("returns 400 without financial writes when quote creation receives JPY 1500.7", async () => {
      const cookies = await cookie();
      const before = await financialState(pool);
      expect(before.ledger_till_balances).not.toHaveLength(0);
      const refused = await app.inject({
        method: "POST", url: "/api/quotes", cookies,
        payload: { ...sellYen, inputAmount: "1500.7" },
      });
      expect(refused.statusCode, refused.body).toBe(400);
      expect(refused.json().code).toBe("INVALID_REQUEST");
      expect(refused.json().message).toBe(
        "Amount is not a whole number of JPY. JPY has no minor unit.",
      );
      expect(await financialState(pool)).toEqual(before);

      const whole = await app.inject({
        method: "POST", url: "/api/quotes", cookies, payload: sellYen,
      });
      expect(whole.statusCode, whole.body).toBe(201);
      const saved = await pool.query(
        "SELECT input_amount,status FROM quotes WHERE quote_id=$1", [whole.json().quoteId],
      );
      expect(saved.rows).toEqual([{ input_amount: "1500.00", status: "active" }]);
    });

    it.each([
      { direction: "customer_sell_foreign", column: "input_amount", field: "Amount", request: sellYen },
      { direction: "customer_buy_foreign", column: "output_amount", field: "Payout",
        request: { ...body, to: "JPY", inputAmount: "15.46", feeCad: "0.00" } },
    ])("returns 400 without financial writes for frozen $direction JPY 1500.7", async ({ column, field, request }) => {
      const cookies = await cookie();
      const created = await app.inject({ method: "POST", url: "/api/quotes", cookies, payload: request });
      expect(created.statusCode, created.body).toBe(201);
      const validId = created.json().quoteId;
      const original = await pool.query("SELECT * FROM quotes WHERE quote_id=$1", [validId]);
      expect(original.rows[0][column]).toBe("1500.00");

      /* The HTTP post accepts a quote ID, not amounts. Exercise the ledger's
         independent frozen-term guard with a persisted legacy/bad quote.
         Clone a real quote and change ONLY its ID and the JPY amount. INSERT
         keeps the immutability trigger enabled; no valid quote is rewritten. */
      const invalidId = `${validId}-fractional`;
      await pool.query(
        `INSERT INTO quotes SELECT (jsonb_populate_record(NULL::quotes,
          to_jsonb(q) || $2::jsonb)).* FROM quotes q WHERE quote_id=$1`,
        [validId, JSON.stringify({ quote_id: invalidId, [column]: "1500.7" })],
      );
      const before = await financialState(pool);
      const refused = await app.inject({
        method: "POST", url: `/api/quotes/${invalidId}/post`, cookies,
        payload: postBody(`fractional-${column}`),
      });
      expect(refused.statusCode, refused.body).toBe(400);
      expect(refused.json().code).toBe("INVALID_REQUEST");
      expect(refused.json().message).toBe(
        `${field} is not a whole number of JPY. JPY has no minor unit.`,
      );
      expect(await financialState(pool)).toEqual(before);

      // Same session, customer, board, till and terms, with whole JPY.
      const whole = await app.inject({
        method: "POST", url: `/api/quotes/${validId}/post`, cookies,
        payload: postBody(`fractional-${column}`),
      });
      expect(whole.statusCode, whole.body).toBe(201);
      const saved = await pool.query(
        "SELECT input_amount,output_amount FROM ledger_transactions WHERE quote_id=$1", [validId],
      );
      expect(saved.rows).toHaveLength(1);
      expect(saved.rows[0][column]).toBe("1500.00");
      const posted = await pool.query("SELECT status FROM quotes WHERE quote_id=$1", [validId]);
      expect(posted.rows).toEqual([{ status: "posted" }]);
    });
  });

  it("creates a customer-sell quote using We Buy and preserves old board terms", async () => {
    const created = await app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: {
        ...body,
        from: "USD",
        to: "CAD",
        direction: "customer_sell_foreign",
      },
    });
    const q = created.json();
    expect(q.buyOrSellSide).toBe("we_buy");
    expect(q.customerRate).toBe("1.372000000000");
    await pool.query(
      'INSERT INTO rate_boards (id,tenant_id,legal_entity_id,branch_id,buy_margin,sell_margin,board_rows,published_at) VALUES (\'board-2\',$1,$2,$3,0.1,0.1,\'{"USD":{"mid":2.0,"show":true}}\',now())',
      [DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId],
    );
    const old = await app.inject({
      method: "GET",
      url: `/api/quotes/${q.quoteId}`,
      cookies: await cookie(),
    });
    expect(old.json().customerRate).toBe("1.372000000000");
  });
  it("never makes a quote that lasts past 300 seconds, whatever QUOTE_TTL_SECONDS says (CD-56)", async () => {
    await reset();
    const before = process.env.QUOTE_TTL_SECONDS;
    process.env.QUOTE_TTL_SECONDS = "3600";
    try {
      const made = await app.inject({
        method: "POST", url: "/api/quotes", cookies: await cookie(), payload: { ...body, inputAmount: "321.00" },
      });
      expect(made.statusCode, made.body).toBe(201);
      const life = new Date(made.json().expiresAt).getTime() - Date.now();
      expect(life).toBeGreaterThan(50_000);
      expect(life).toBeLessThanOrEqual(60_000);
    } finally {
      if (before === undefined) delete process.env.QUOTE_TTL_SECONDS;
      else process.env.QUOTE_TTL_SECONDS = before;
    }
  });
  it("rejects stale, expired, cancelled, malformed, and wrong-workspace quote requests", async () => {
    /* Two days, not one hour. The quote cap is 70 minutes (see
       `boardMaxAgeSeconds`), so an hour is inside it and two days is
       not. `rate-staleness.test.ts` holds the window itself. */
    await pool.query(
      "UPDATE rate_boards SET published_at=now()-interval '2 days'",
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/quotes",
          cookies: await cookie(),
          payload: body,
        })
      ).statusCode,
    ).toBe(422);
    await reset();
    const made = (
      await app.inject({
        method: "POST",
        url: "/api/quotes",
        cookies: await cookie(),
        payload: body,
      })
    ).json();
    await pool.query(
      "UPDATE quotes SET expires_at=now()-interval '1 second' WHERE quote_id=$1",
      [made.quoteId],
    );
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/quotes/${made.quoteId}/post`,
          cookies: await cookie(),
          payload: postBody("expired"),
        })
      ).statusCode,
    ).toBe(422);
    const cancelled = (
      await app.inject({
        method: "POST",
        url: "/api/quotes",
        cookies: await cookie(),
        payload: { ...body, inputAmount: "999.00" },
      })
    ).json();
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/quotes/${cancelled.quoteId}/cancel`,
          cookies: await cookie(),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/quotes/${cancelled.quoteId}/post`,
          cookies: await cookie(),
          payload: postBody("cancelled"),
        })
      ).statusCode,
    ).toBe(422);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/quotes",
          cookies: await cookie(),
          payload: { ...body, inputAmount: "1e3" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: "/api/quotes",
          cookies: await cookie(),
          headers: { "x-workspace-id": "wrong" },
          payload: body,
        })
      ).statusCode,
    ).toBe(403);
  });
  it("requires override authority and preserves original terms", async () => {
    const made = (
      await app.inject({
        method: "POST",
        url: "/api/quotes",
        cookies: await cookie(),
        payload: body,
      })
    ).json();
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/quotes/${made.quoteId}/override`,
          cookies: await cookie(),
          payload: { customerRate: "0.69", reason: "" },
        })
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/quotes/${made.quoteId}/override`,
          cookies: await cookie(),
          payload: { customerRate: "0.69", reason: "Manager approved" },
        })
      ).statusCode,
    ).toBe(403);
    const manager = await cookie("r.haddad");
    const over = await app.inject({
      method: "POST",
      url: `/api/quotes/${made.quoteId}/override`,
      cookies: manager,
      payload: { customerRate: "0.69", reason: "Manager approved" },
    });
    expect(over.statusCode).toBe(200);
    expect(over.json().override.customerRate).toBe("0.690000000000");
    expect(
      (
        await pool.query("SELECT customer_rate FROM quotes WHERE quote_id=$1", [
          made.quoteId,
        ])
      ).rows[0].customer_rate,
    ).toBe(made.customerRate);
    expect(
      (
        await app.inject({
          method: "POST",
          url: `/api/quotes/${made.quoteId}/override`,
          cookies: manager,
          payload: { customerRate: "0.2", reason: "Too much" },
        })
      ).statusCode,
    ).toBe(422);
  });
  it("posts exactly one ledger transaction from frozen quote terms", async () => {
    const made = (
      await app.inject({
        method: "POST",
        url: "/api/quotes",
        cookies: await cookie(),
        payload: body,
      })
    ).json();
    const first = await app.inject({
      method: "POST",
      url: `/api/quotes/${made.quoteId}/post`,
      cookies: await cookie(),
      payload: postBody("quote-post", {
        thirdParty: true,
        thirdPartyName: "Jane Beneficial Owner",
      }),
    });
    const second = await app.inject({
      method: "POST",
      url: `/api/quotes/${made.quoteId}/post`,
      cookies: await cookie(),
      payload: postBody("quote-post"),
    });
    expect(first.statusCode).toBe(201);
    expect(second.json().transactionId).toBe(first.json().transactionId);
    const tx = await pool.query(
      "SELECT output_amount,rate,fee_cad,spread_cad,quote_id,market_mid,rate_board_publication_id,market_snapshot_id,rate_source_type,quote_override_id,purpose,source_of_funds,third_party,third_party_name,compliance_captured_by,compliance_captured_at,jurisdiction_pack_id,jurisdiction_pack_version,home_currency FROM ledger_transactions WHERE transaction_id=$1",
      [first.json().transactionId],
    );
    expect(tx.rowCount).toBe(1);
    expect(tx.rows[0]).toMatchObject({
      output_amount: made.outputAmount,
      rate: made.customerRate,
      fee_cad: made.feeCad,
      spread_cad: made.spreadCad,
      quote_id: made.quoteId,
      market_mid: made.marketMid,
      rate_board_publication_id: made.rateBoardPublicationId,
      market_snapshot_id: made.marketSnapshotId,
      rate_source_type: made.rateSourceType,
      quote_override_id: null,
      purpose: "Personal travel",
      source_of_funds: "Employment income",
      third_party: true,
      third_party_name: "Jane Beneficial Owner",
      compliance_captured_by: `${DEMO.tenantId}:m.costa`,
      jurisdiction_pack_id: "pack-ca-v1",
      jurisdiction_pack_version: 1,
      home_currency: "CAD",
    });
    expect(tx.rows[0].compliance_captured_at).toBeInstanceOf(Date);
    expect(
      (
        await pool.query(
          "SELECT count(*) FROM ledger_till_movements WHERE transaction_id=$1",
          [first.json().transactionId],
        )
      ).rows[0].count,
    ).toBe("3");
    expect(first.json().receipt.lines.join(" ")).toContain(made.outputAmount);
  });
  it("atomically deduplicates simultaneous quote posts", async () => {
    const made = (await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: body })).json();
    const cookies = await cookie();
    const responses = await Promise.all(["same-key", "same-key"].map((idempotencyKey) => app.inject({ method: "POST", url: `/api/quotes/${made.quoteId}/post`, cookies, payload: postBody(idempotencyKey) })));
    expect([201, 409]).toContain(responses[0]!.statusCode);
    expect([201, 409]).toContain(responses[1]!.statusCode);
    expect((await pool.query("SELECT count(*) FROM ledger_transactions")).rows[0].count).toBe("1");
    expect((await pool.query("SELECT count(*) FROM ledger_journal_entries")).rows[0].count).toBe("5");
    expect((await pool.query("SELECT count(*) FROM ledger_till_movements")).rows[0].count).toBe("3");
    expect((await pool.query("SELECT count(*) FROM ledger_audit_events")).rows[0].count).toBe("1");
    const quote = await pool.query("SELECT status,posted_transaction_id FROM quotes WHERE quote_id=$1", [made.quoteId]);
    expect(quote.rows[0]).toMatchObject({ status: "posted" });
    expect(quote.rows[0].posted_transaction_id).toBeTruthy();
  });
  it("requires bounded compliance facts and idempotency never mutates them", async () => {
    const made = (await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: body })).json();
    for (const payload of [
      { idempotencyKey: "missing-purpose", sourceOfFunds: "Employment income" },
      postBody("blank-purpose", { purpose: "   " }),
      postBody("long-purpose", { purpose: "p".repeat(501) }),
      { idempotencyKey: "missing-source", purpose: "Personal travel" },
      postBody("blank-source", { sourceOfFunds: "   " }),
      postBody("long-source", { sourceOfFunds: "s".repeat(501) }),
    ]) {
      const response = await app.inject({ method: "POST", url: `/api/quotes/${made.quoteId}/post`, cookies: await cookie(), payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe("INVALID_REQUEST");
    }
    const first = await app.inject({ method: "POST", url: `/api/quotes/${made.quoteId}/post`, cookies: await cookie(), payload: postBody("facts") });
    const retry = await app.inject({ method: "POST", url: `/api/quotes/${made.quoteId}/post`, cookies: await cookie(), payload: postBody("facts", { purpose: "Different purpose", sourceOfFunds: "Different funds" }) });
    expect(retry.json().transactionId).toBe(first.json().transactionId);
    expect((await pool.query("SELECT purpose,source_of_funds FROM ledger_transactions WHERE transaction_id=$1", [first.json().transactionId])).rows[0]).toEqual({ purpose: "Personal travel", source_of_funds: "Employment income" });
  });
  /* This used to be called "the Canadian pilot pairs" and asserted that
     USD/EUR was refused. That was the pilot's limitation written down as a
     rule: a customer with dollars who wants euros is ordinary business, and
     whether a desk may do it in one deal is now the pack's answer. What is
     still enforced is that the stated direction agrees with the currencies. */
  it("takes the shape of a deal from the currencies and the desk's home currency", async () => {
    for (const valid of [
      { from: "CAD", to: "USD", direction: "customer_buy_foreign" },
      { from: "USD", to: "CAD", direction: "customer_sell_foreign" },
      { from: "CAD", to: "EUR", direction: "customer_buy_foreign" },
      { from: "EUR", to: "CAD", direction: "customer_sell_foreign" },
      { from: "USD", to: "EUR", direction: "customer_cross" },
      { from: "GBP", to: "USD", direction: "customer_cross" },
    ]) {
      expect((await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: { ...body, ...valid } })).statusCode).toBe(201);
    }
    const same = await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: { ...body, from: "CAD", to: "CAD", direction: "customer_buy_foreign" } });
    expect(same.statusCode).toBe(422);
    expect(same.json().code).toBe("UNSUPPORTED_CURRENCY_PAIR");
    for (const invalidDirection of [
      { from: "USD", to: "CAD", direction: "customer_buy_foreign" },
      { from: "CAD", to: "USD", direction: "customer_sell_foreign" },
      { from: "USD", to: "EUR", direction: "customer_buy_foreign" },
      { from: "CAD", to: "USD", direction: "customer_cross" },
    ]) {
      const response = await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: { ...body, ...invalidDirection } });
      expect(response.statusCode).toBe(400);
      expect(response.json().code).toBe("INVALID_REQUEST");
    }
  });
  it("rejects each tampered frozen financial or lineage field while accepting normalized decimals", async () => {
    const actor: LedgerActor = {
      userId: `${DEMO.tenantId}:m.costa`, tenantId: DEMO.tenantId, legalEntityId: DEMO.legalEntityId,
      branchId: DEMO.branchId, workspaceId: DEMO.workspaceId, tillId: "till-01", role: "teller", authorizedBranchIds: [DEMO.branchId],
    };
    const service = new LedgerService(pool);
    const fields: Array<[keyof FrozenQuote, string | null]> = [
      ["customerId", "other-customer"], ["from", "USD"], ["to", "EUR"], ["inputAmount", "1001.00"],
      ["outputAmount", "1.00"], ["marketMid", "1.500000000000"], ["customerRate", "0.600000000000"],
      ["feeCad", "5.00"], ["spreadCad", "31.00"], ["rateBoardPublicationId", "other-board"], ["marketSnapshotId", "other-snapshot"],
    ];
    for (const [field, changed] of fields) {
      const made = (await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: { ...body, inputAmount: `${1000 + fields.indexOf([field, changed])}.00` } })).json();
      const quote: FrozenQuote = {
        quoteId: made.quoteId, customerId: made.customerId ?? body.customerId, from: made.from, to: made.to,
        inputAmount: made.inputAmount, outputAmount: made.outputAmount, marketMid: made.marketMid, customerRate: made.customerRate,
        feeCad: made.feeCad, spreadCad: made.spreadCad, rateBoardPublicationId: made.rateBoardPublicationId,
        marketSnapshotId: made.marketSnapshotId, rateSourceType: made.rateSourceType, quoteOverrideId: null,
        purpose: "Personal travel", sourceOfFunds: "Employment income",
      };
      await expect(service.postFrozenQuote(actor, { ...quote, [field]: changed } as FrozenQuote, `tampered-${field}`)).rejects.toMatchObject({ code: "QUOTE_MISMATCH" });
    }
    const made = (await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: body })).json();
    const normalized: FrozenQuote = {
      quoteId: made.quoteId, customerId: body.customerId, from: made.from, to: made.to, inputAmount: "1000", outputAmount: made.outputAmount,
      marketMid: `${made.marketMid}0`, customerRate: `${made.customerRate}0`, feeCad: "4", spreadCad: made.spreadCad,
      rateBoardPublicationId: made.rateBoardPublicationId, marketSnapshotId: made.marketSnapshotId, rateSourceType: made.rateSourceType,
      quoteOverrideId: null, purpose: "Personal travel", sourceOfFunds: "Employment income",
    };
    await expect(service.postFrozenQuote(actor, normalized, "normalized")).resolves.toMatchObject({ quoteId: made.quoteId });
    expect((await pool.query("SELECT count(*) FROM ledger_transactions WHERE quote_id=$1", [made.quoteId])).rows[0].count).toBe("1");
  });
  it("keeps active quote lineage immutable and isolates branch publications, snapshots and quotes", async () => {
    await pool.query("INSERT INTO branches (id,tenant_id,legal_entity_id,name) VALUES ('br-quote-isolation',$1,$2,'Quote isolation branch') ON CONFLICT (id) DO NOTHING", [DEMO.tenantId, DEMO.legalEntityId]);
    await pool.query("INSERT INTO market_rates (id,provider,mids,fetched_at) VALUES ('snap-other','test','{\"USD\":1.9}',now())");
    await pool.query("INSERT INTO rate_boards (id,tenant_id,legal_entity_id,branch_id,buy_margin,sell_margin,board_rows,market_snapshot_id,published_at) VALUES ('board-other',$1,$2,'br-quote-isolation',0.02,0.03,'{\"USD\":{\"mid\":1.9,\"show\":true}}','snap-other',now()) ON CONFLICT (id) DO NOTHING", [DEMO.tenantId, DEMO.legalEntityId]);
    const made = (await app.inject({ method: "POST", url: "/api/quotes", cookies: await cookie(), payload: body })).json();
    await expect(pool.query("UPDATE quotes SET market_snapshot_id='snap-other' WHERE quote_id=$1", [made.quoteId])).rejects.toThrow("activated quote terms are immutable");
    const actor: LedgerActor = { userId: `${DEMO.tenantId}:m.costa`, tenantId: DEMO.tenantId, legalEntityId: DEMO.legalEntityId, branchId: DEMO.branchId, workspaceId: DEMO.workspaceId, tillId: "till-01", role: "teller", authorizedBranchIds: [DEMO.branchId] };
    const frozen: FrozenQuote = { quoteId: made.quoteId, customerId: body.customerId, from: made.from, to: made.to, inputAmount: made.inputAmount, outputAmount: made.outputAmount, marketMid: made.marketMid, customerRate: made.customerRate, feeCad: made.feeCad, spreadCad: made.spreadCad, rateBoardPublicationId: "board-other", marketSnapshotId: "snap-other", rateSourceType: "market_sync", quoteOverrideId: null, purpose: "Personal travel", sourceOfFunds: "Employment income" };
    await expect(new LedgerService(pool).postFrozenQuote(actor, frozen, "other-publication")).rejects.toMatchObject({ code: "QUOTE_MISMATCH" });
    await expect(new LedgerService(pool).postFrozenQuote({ ...actor, branchId: "br-quote-isolation", workspaceId: "ws-other", tillId: "till-other", authorizedBranchIds: ["br-quote-isolation"] }, { ...frozen, rateBoardPublicationId: made.rateBoardPublicationId, marketSnapshotId: made.marketSnapshotId }, "other-branch")).rejects.toMatchObject({ code: "SCOPE_DENIED" });
    expect((await pool.query("SELECT count(*) FROM ledger_transactions WHERE quote_id=$1", [made.quoteId])).rows[0].count).toBe("0");
  });

  async function quoteOn(publishedBy: string, age: string) {
    process.env.RATES_SYNC = "off";
    await pool.query(
      `UPDATE rate_boards
          SET published_by=$1,
              market_snapshot_id=NULL,
              published_at=now() - $2::interval
        WHERE id='board-1'`,
      [publishedBy, age],
    );
    return app.inject({
      method: "POST",
      url: "/api/quotes",
      cookies: await cookie(),
      payload: body,
    });
  }

  it("refuses a provisioning board at 71 minutes when sync is off", async () => {
    const refused = await quoteOn("system:provisioning", "71 minutes");
    expect(refused.statusCode).toBe(422);
    expect(refused.json().code).toBe("RATE_PUBLICATION_STALE");
  });

  it("refuses a seed board at 71 minutes when sync is off", async () => {
    const refused = await quoteOn("seed", "71 minutes");
    expect(refused.statusCode).toBe(422);
    expect(refused.json().code).toBe("RATE_PUBLICATION_STALE");
  });

  it("accepts a staff board at 71 minutes when sync is off", async () => {
    const quoted = await quoteOn("m.costa", "71 minutes");
    expect(quoted.statusCode).toBe(201);
  });

  it("refuses a staff board at 12 hours 1 minute when sync is off", async () => {
    const refused = await quoteOn("m.costa", "12 hours 1 minute");
    expect(refused.statusCode).toBe(422);
    expect(refused.json().code).toBe("RATE_PUBLICATION_STALE");
  });

  it("refuses a staff board at 3 hours when the manual cap is 3600 seconds", async () => {
    process.env.RATE_BOARD_MAX_AGE_SECONDS = "3600";
    const refused = await quoteOn("m.costa", "3 hours");
    expect(refused.statusCode).toBe(422);
    expect(refused.json().code).toBe("RATE_PUBLICATION_STALE");
  });

  it("keeps the 12 hour staff cap when the manual age cannot be raised", async () => {
    for (const raw of ["1e12", "NaN", "-5"]) {
      process.env.RATE_BOARD_MAX_AGE_SECONDS = raw;
      const quoted = await quoteOn("m.costa", "3 hours");
      expect(quoted.statusCode, raw).toBe(201);
      const refused = await quoteOn("m.costa", "12 hours 1 minute");
      expect(refused.statusCode, raw).toBe(422);
      expect(refused.json().code).toBe("RATE_PUBLICATION_STALE");
    }
  });
});
