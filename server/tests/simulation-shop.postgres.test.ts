/* Simulated shops (CD-323), first slice. One test shop runs one planned
   day through the real quote and post routes. Then the books must
   reconcile (every journal balanced, the till equal to its opening plus
   its movements) and the structuring watch must name the planted
   customer and nobody else. Runs in its own database, like the other
   Postgres suites, and the shop is a test shop. */
import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.js";
import { createDb, type DbHandle } from "../src/db/index.js";
import { DEMO, markTestShop, seed } from "../src/seed.js";
import { CANADA_SHOP, SIM_PREFIX, WATCH_WINDOW_DAYS, planDay, planRun, seededRandom } from "../src/simulation/generate.js";
import { dealsWithoutJournal, tillExpected, tillGaps, unbalancedDeals } from "../src/simulation/check.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
const scope = [DEMO.tenantId, DEMO.legalEntityId, DEMO.branchId, DEMO.workspaceId];
const simScope = {
  tenantId: DEMO.tenantId,
  legalEntityId: DEMO.legalEntityId,
  branchId: DEMO.branchId,
  workspaceId: DEMO.workspaceId,
  tillId: "till-01",
};
const OPENING: Record<string, string> = { CAD: "400000.00", USD: "150000.00", EUR: "150000.00", GBP: "150000.00" };
const SEED = 323;
/* A seed of its own, so the run's customers never share a key with the single day above. */
const RUN_SEED = 3230;
/* And one for the days that close and open the till. */
const SHIFT_SEED = 3231;

describe("simulated day plan", () => {
  it("plans the same day from the same seed", () => {
    expect(planDay(SEED, 0)).toEqual(planDay(SEED, 0));
    expect(planDay(SEED, 1)).not.toEqual(planDay(SEED, 0));
  });

  it("marks every simulated customer", () => {
    for (let day = 0; day < 20; day += 1) {
      for (const customer of planDay(SEED, day).customers) expect(customer.name.startsWith(SIM_PREFIX)).toBe(true);
    }
  });

  it("keeps normal customers well under the line and puts each plant over it", () => {
    for (let day = 0; day < 50; day += 1) {
      const plan = planDay(SEED, day);
      const home = new Map<string, number>();
      for (const deal of plan.deals) {
        if (deal.plant) continue;
        const value = Number(deal.inputAmount) * (deal.direction === "customer_buy_foreign" ? 1 : 2);
        home.set(deal.customerKey, (home.get(deal.customerKey) ?? 0) + value);
      }
      for (const total of home.values()) expect(total).toBeLessThan(CANADA_SHOP.reportingLine / 3 + 0.01);
      expect(plan.plants).toHaveLength(CANADA_SHOP.structuringPlantsPerDay);
      for (const plant of plan.plants) {
        const mine = plan.deals.filter((deal) => deal.customerKey === plant.customerKey);
        expect(mine).toHaveLength(plant.dealCount);
        for (const deal of mine) {
          expect(Number(deal.inputAmount)).toBeLessThan(3000);
          expect(deal.inputAmount).toMatch(/^\d+\.\d{2}$/);
        }
        expect(Number(plant.totalHome)).toBeGreaterThanOrEqual(CANADA_SHOP.reportingLine);
      }
    }
  });

  it("plans a ten-day run that tests the watch window from both sides", () => {
    const run = planRun(SEED);
    expect(planRun(SEED)).toEqual(run);
    expect(run.days.map((day) => day.daysAgo)).toEqual([9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
    const keys = new Set(run.customers.map((customer) => customer.key));
    expect(keys.size).toBe(run.customers.length);
    for (const customer of run.customers) expect(customer.name.startsWith(SIM_PREFIX)).toBe(true);
    const spread = run.expectNamed.find((plant) => plant.customerKey.endsWith("-run-spread"))!;
    const spreadDays = run.days.filter((day) => day.deals.some((deal) => deal.customerKey === spread.customerKey));
    expect(spreadDays.every((day) => day.daysAgo < WATCH_WINDOW_DAYS)).toBe(true);
    expect(spreadDays.length).toBe(spread.dealCount);
    const edge = run.expectNotNamed.find((key) => key.endsWith("-run-edge"))!;
    const edgeInside = run.days.filter((day) => day.daysAgo < WATCH_WINDOW_DAYS)
      .flatMap((day) => day.deals).filter((deal) => deal.customerKey === edge);
    expect(edgeInside).toHaveLength(1);
    expect(run.expectNamed).toHaveLength(1 + WATCH_WINDOW_DAYS);
    expect(run.expectNotNamed).toHaveLength(1 + 10 - WATCH_WINDOW_DAYS);
  });

  it("gives the same numbers on every run", () => {
    const a = seededRandom(7);
    const b = seededRandom(7);
    for (let i = 0; i < 100; i += 1) expect(a()).toBe(b());
  });
});

postgres("a simulated shop's day", () => {
  let pool: pg.Pool;
  let handle: DbHandle;
  let app: FastifyInstance;
  let maintenance: pg.Pool;
  let created = false;
  const databaseName = `cdos_simulation_${randomUUID().replaceAll("-", "")}`;
  const sessions = new Map<string, Record<string, string>>();

  const cookie = async (staffId: string) => {
    const known = sessions.get(staffId);
    if (known) return known;
    const login = await app.inject({
      method: "POST", url: "/api/auth/login",
      payload: { staffId, password: DEMO.password },
    });
    const session = login.cookies.find((item) => item.name === "cdos_session");
    if (!session) throw new Error(`${staffId} login ${login.statusCode} ${login.body}`);
    const jar = { cdos_session: session.value };
    sessions.set(staffId, jar);
    return jar;
  };

  beforeAll(async () => {
    maintenance = new pg.Pool({ connectionString: url });
    await maintenance.query(`CREATE DATABASE ${databaseName}`);
    created = true;
    const isolated = new URL(url!);
    isolated.pathname = `/${databaseName}`;
    const isolatedUrl = isolated.toString();
    process.env.DATABASE_URL = isolatedUrl;
    const real = await createDb();
    await real.close();
    delete process.env.DATABASE_URL;
    process.env.PGLITE_MEMORY = "1";
    process.env.LEDGER_DATABASE_URL = isolatedUrl;
    pool = new pg.Pool({ connectionString: isolatedUrl });
    handle = await createDb();
    await seed(handle.db);
    await markTestShop(handle.db);
    app = await buildApp(handle.db);
    await desk();
  });

  afterAll(async () => {
    const failures: unknown[] = [];
    for (const close of [() => app?.close(), () => handle?.close(), () => pool?.end()]) {
      try { await close(); } catch (error) { failures.push(error); }
    }
    try {
      if (created) await maintenance.query(`DROP DATABASE ${databaseName}`);
    } catch (error) { failures.push(error); }
    finally {
      await maintenance?.end();
      delete process.env.DATABASE_URL;
      delete process.env.LEDGER_DATABASE_URL;
      delete process.env.PGLITE_MEMORY;
    }
    if (failures.length) throw new AggregateError(failures, "Simulation test database cleanup failed");
  });

  async function desk() {
    const s = scope;
    await pool.query("INSERT INTO tenants (id,name) VALUES ($1,'York FX') ON CONFLICT DO NOTHING", [s[0]]);
    await pool.query(
      `INSERT INTO legal_entities (id,tenant_id,name,home_currency,jurisdiction_pack_id,jurisdiction_pack_version)
       VALUES ($1,$2,'York FX Canada','CAD','pack-ca-v1',1)
       ON CONFLICT (id) DO UPDATE SET home_currency='CAD', jurisdiction_pack_id='pack-ca-v1', jurisdiction_pack_version=1`,
      [s[1], s[0]],
    );
    await pool.query(
      "INSERT INTO branches (id,tenant_id,legal_entity_id,name) VALUES ($1,$2,$3,'Yorkville') ON CONFLICT DO NOTHING",
      [s[2], s[0], s[1]],
    );
    await pool.query(
      "INSERT INTO ledger_principals VALUES ($1||':m.costa',$1,$2,$3,$4,$5,'teller','[\"br-yorkville\"]'),($1||':j.masri',$1,$2,$3,$4,$5,'administrator','[\"br-yorkville\"]') ON CONFLICT DO NOTHING",
      [...s, "till-01"],
    );
    await pool.query(
      "DELETE FROM ledger_till_balances WHERE tenant_id=$1 AND legal_entity_id=$2 AND branch_id=$3 AND workspace_id=$4 AND till_id='till-01'",
      s,
    );
    for (const [currency, amount] of Object.entries(OPENING)) {
      await pool.query(
        "INSERT INTO ledger_till_balances VALUES ($1,$2,$3,$4,'till-01',$5,$6)",
        [...s, currency, amount],
      );
    }
    await pool.query(
      `INSERT INTO ledger_till_sessions
        (session_id,tenant_id,legal_entity_id,branch_id,workspace_id,till_id,session_number,business_date,status,opened_by,opened_at)
       VALUES ('session-sim',$1,$2,$3,$4,'till-01',1,current_date,'open',$1||':m.costa',now())
       ON CONFLICT DO NOTHING`,
      s,
    );
    await pool.query(
      `INSERT INTO market_rates (id,provider,mids,fetched_at)
       VALUES ('snap-sim','test','{"USD":1.4,"EUR":1.5,"GBP":1.75}',now()) ON CONFLICT DO NOTHING`,
    );
    await pool.query(
      `INSERT INTO rate_boards (id,tenant_id,legal_entity_id,branch_id,buy_margin,sell_margin,board_rows,market_snapshot_id,published_at)
       VALUES ('board-sim',$1,$2,$3,0.02,0.03,
               '{"USD":{"mid":1.4,"show":true},"EUR":{"mid":1.5,"show":true},"GBP":{"mid":1.75,"show":true}}',
               'snap-sim',now())
       ON CONFLICT DO NOTHING`,
      s.slice(0, 3),
    );
    await pool.query(
      "UPDATE legal_entities SET compliance_officer_staff_id = 'j.masri' WHERE id = $1",
      [DEMO.legalEntityId],
    );
  }

  it("posts the whole day, reconciles, and catches the planted structuring", async () => {
    const plan = planDay(SEED, 0);
    for (const customer of plan.customers) {
      await pool.query(
        `INSERT INTO ledger_customers (customer_id,tenant_id,legal_entity_id,branch_id,workspace_id,name,risk,id_status)
         VALUES ($1,$2,$3,$4,$5,$6,'Normal','verified')`,
        [customer.key, ...scope, customer.name],
      );
    }

    const teller = await cookie("m.costa");
    const refused: string[] = [];
    for (const [index, deal] of plan.deals.entries()) {
      const made = await app.inject({
        method: "POST", url: "/api/quotes", cookies: teller,
        payload: {
          customerId: deal.customerKey, from: deal.from, to: deal.to,
          inputAmount: deal.inputAmount, feeCad: "0.00", direction: deal.direction,
        },
      });
      if (made.statusCode !== 201) {
        refused.push(`quote ${index} ${made.statusCode} ${made.body}`);
        continue;
      }
      const posted = await app.inject({
        method: "POST", url: `/api/quotes/${made.json().quoteId}/post`, cookies: teller,
        payload: {
          idempotencyKey: `sim-${SEED}-0-${index}`,
          purpose: "Personal travel", sourceOfFunds: "Employment income",
        },
      });
      if (posted.statusCode >= 300) refused.push(`post ${index} ${posted.statusCode} ${posted.body}`);
    }
    expect(refused).toEqual([]);

    const count = await pool.query(
      "SELECT count(*)::int AS n FROM ledger_transactions WHERE tenant_id = $1 AND customer_id LIKE $2",
      [DEMO.tenantId, `sim-${SEED}-0-%`],
    );
    expect(count.rows[0].n).toBe(plan.deals.length);

    expect(await dealsWithoutJournal(pool, simScope)).toEqual([]);
    expect(await unbalancedDeals(pool, simScope)).toEqual([]);
    expect(await tillGaps(pool, simScope, OPENING)).toEqual([]);

    const owner = await cookie("j.masri");
    const watch = await app.inject({ method: "GET", url: "/api/ledger/structuring-watch", cookies: owner });
    expect(watch.statusCode, watch.body).toBe(200);
    const flagged = (watch.json().items as Array<{ customerId: string; count: number }>)
      .filter((item) => item.customerId.startsWith(`sim-${SEED}-0-`));
    expect(flagged.map((item) => item.customerId).sort()).toEqual(plan.plants.map((plant) => plant.customerKey).sort());
    for (const plant of plan.plants) {
      expect(flagged.find((item) => item.customerId === plant.customerKey)?.count).toBe(plant.dealCount);
    }
  }, 120_000);

  /* Ten days, oldest first. Each day's deals go through the real routes,
     then that day is moved back in time, in this test's own database, so
     the watch sees a real ten-day history. The deal rows refuse updates,
     so the trigger is off only for that one statement, as the other
     ledger suites do for their own clean-up. */
  it("runs ten days and the watch keeps to its seven-day window", async () => {
    const run = planRun(RUN_SEED);
    for (const customer of run.customers) {
      await pool.query(
        `INSERT INTO ledger_customers (customer_id,tenant_id,legal_entity_id,branch_id,workspace_id,name,risk,id_status)
         VALUES ($1,$2,$3,$4,$5,$6,'Normal','verified')`,
        [customer.key, ...scope, customer.name],
      );
    }
    const teller = await cookie("m.costa");
    const refused: string[] = [];
    let posted = 0;
    for (const day of run.days) {
      for (const [index, deal] of day.deals.entries()) {
        const made = await app.inject({
          method: "POST", url: "/api/quotes", cookies: teller,
          payload: {
            customerId: deal.customerKey, from: deal.from, to: deal.to,
            inputAmount: deal.inputAmount, feeCad: "0.00", direction: deal.direction,
          },
        });
        if (made.statusCode !== 201) {
          refused.push(`day ${day.daysAgo} quote ${index} ${made.statusCode} ${made.body}`);
          continue;
        }
        const post = await app.inject({
          method: "POST", url: `/api/quotes/${made.json().quoteId}/post`, cookies: teller,
          payload: {
            idempotencyKey: `sim-${RUN_SEED}-${day.daysAgo}-${index}`,
            purpose: "Personal travel", sourceOfFunds: "Employment income",
          },
        });
        if (post.statusCode >= 300) refused.push(`day ${day.daysAgo} post ${index} ${post.statusCode} ${post.body}`);
        else posted += 1;
      }
      await pool.query("ALTER TABLE ledger_transactions DISABLE TRIGGER ledger_tx_immutable");
      try {
        await pool.query(
          `WITH today AS (
             SELECT transaction_id, row_number() OVER (ORDER BY posted_at) AS n
               FROM ledger_transactions
              WHERE tenant_id = $1 AND customer_id LIKE $2 AND posted_at > now() - interval '1 day'
           )
           UPDATE ledger_transactions t
              SET posted_at = now() - make_interval(days => $3::int, hours => 1, mins => today.n::int)
             FROM today WHERE t.transaction_id = today.transaction_id`,
          [DEMO.tenantId, `sim-${RUN_SEED}-%`, day.daysAgo],
        );
      } finally {
        await pool.query("ALTER TABLE ledger_transactions ENABLE TRIGGER ledger_tx_immutable");
      }
    }
    expect(refused).toEqual([]);
    expect(posted).toBe(run.days.reduce((sum, day) => sum + day.deals.length, 0));

    const ages = await pool.query(
      `SELECT count(*) FILTER (WHERE posted_at >= now() - make_interval(days => $3::int))::int AS inside,
              count(*)::int AS total
         FROM ledger_transactions WHERE tenant_id = $1 AND customer_id LIKE $2`,
      [DEMO.tenantId, `sim-${RUN_SEED}-%`, WATCH_WINDOW_DAYS],
    );
    const inside = run.days.filter((day) => day.daysAgo < WATCH_WINDOW_DAYS).reduce((sum, day) => sum + day.deals.length, 0);
    expect(ages.rows[0]).toEqual({ inside, total: posted });

    expect(await dealsWithoutJournal(pool, simScope)).toEqual([]);
    expect(await unbalancedDeals(pool, simScope)).toEqual([]);
    expect(await tillGaps(pool, simScope, OPENING)).toEqual([]);

    const owner = await cookie("j.masri");
    const watch = await app.inject({ method: "GET", url: "/api/ledger/structuring-watch", cookies: owner });
    expect(watch.statusCode, watch.body).toBe(200);
    const flagged = (watch.json().items as Array<{ customerId: string; count: number; total: string }>)
      .filter((item) => item.customerId.startsWith(`sim-${RUN_SEED}-`));
    expect(flagged.map((item) => item.customerId).sort())
      .toEqual(run.expectNamed.map((plant) => plant.customerKey).sort());
    for (const plant of run.expectNamed) {
      const item = flagged.find((found) => found.customerId === plant.customerKey)!;
      expect(item.count).toBe(plant.dealCount);
      expect(item.total).toBe(plant.totalHome);
    }
    for (const key of run.expectNotNamed) expect(flagged.some((item) => item.customerId === key)).toBe(false);
  }, 600_000);
  /* Third slice. The till is closed at night and opened in the morning
     through the real routes, three days running. The harness counts
     the drawer as the deals left it, so every close is exact and the
     next day opens on that figure. A count taken before a later deal
     is refused, and the session stays open until it is counted again. */
  it("closes the till each night on an exact count and opens it each morning", async () => {
    const teller = await cookie("m.costa");
    const owner = await cookie("j.masri");
    const refused: string[] = [];

    const postDeal = async (deal: { customerKey: string; from: string; to: string; inputAmount: string; direction: string }, key: string) => {
      const made = await app.inject({
        method: "POST", url: "/api/quotes", cookies: teller,
        payload: { customerId: deal.customerKey, from: deal.from, to: deal.to, inputAmount: deal.inputAmount, feeCad: "0.00", direction: deal.direction },
      });
      if (made.statusCode !== 201) { refused.push(`quote ${key} ${made.statusCode} ${made.body}`); return; }
      const posted = await app.inject({
        method: "POST", url: `/api/quotes/${made.json().quoteId}/post`, cookies: teller,
        payload: { idempotencyKey: key, purpose: "Personal travel", sourceOfFunds: "Employment income" },
      });
      if (posted.statusCode >= 300) refused.push(`post ${key} ${posted.statusCode} ${posted.body}`);
    };
    const drawer = async () => Object.fromEntries(
      [...(await tillExpected(pool, simScope, OPENING)).entries()].map(([currency, amount]) => [currency, amount.toFixed(2)]),
    );
    const session = async () => {
      /* The desk reads both halves together, as the drawer screen does:
         the session from one route, the mark the count is taken against
         from the other. */
      const [read, held] = await Promise.all([
        app.inject({ method: "GET", url: "/api/ledger/till-session", cookies: owner }),
        app.inject({ method: "GET", url: "/api/ledger/till-balances", cookies: owner }),
      ]);
      expect(read.statusCode, read.body).toBe(200);
      expect(held.statusCode, held.body).toBe(200);
      const mark = held.json().balanceGeneration;
      expect(mark).toBeDefined();
      return {
        session: read.json().session as { sessionId: string; status: string; sessionNumber: number } | null,
        balanceGeneration: String(mark),
      };
    };

    for (let day = 0; day < 3; day += 1) {
      const plan = planDay(SHIFT_SEED, day);
      for (const customer of plan.customers) {
        await pool.query(
          `INSERT INTO ledger_customers (customer_id,tenant_id,legal_entity_id,branch_id,workspace_id,name,risk,id_status)
           VALUES ($1,$2,$3,$4,$5,$6,'Normal','verified')`,
          [customer.key, ...scope, customer.name],
        );
      }
      for (const [index, deal] of plan.deals.entries()) await postDeal(deal, `sim-${SHIFT_SEED}-${day}-${index}`);
      expect(refused).toEqual([]);

      const before = await session();
      expect(before.session?.status).toBe("open");
      const counts = await drawer();

      if (day === 1) {
        /* One more customer comes in after the count. */
        const late = plan.deals.find((deal) => !deal.plant)!;
        await postDeal(late, `sim-${SHIFT_SEED}-${day}-late`);
        expect(refused).toEqual([]);
        const stale = await app.inject({
          method: "POST", url: `/api/ledger/till-sessions/${before.session!.sessionId}/close`, cookies: owner,
          payload: { idempotencyKey: `sim-close-${SHIFT_SEED}-${day}-stale`, counts, balanceGeneration: before.balanceGeneration },
        });
        expect(stale.statusCode, stale.body).toBeGreaterThanOrEqual(400);
        expect(stale.json().code).toBe("TILL_COUNT_STALE");
        expect((await session()).session?.status).toBe("open");
      }

      const fresh = await session();
      const recount = await drawer();
      const closed = await app.inject({
        method: "POST", url: `/api/ledger/till-sessions/${fresh.session!.sessionId}/close`, cookies: owner,
        payload: { idempotencyKey: `sim-close-${SHIFT_SEED}-${day}`, counts: recount, balanceGeneration: fresh.balanceGeneration, note: `Simulated close, day ${day + 1}` },
      });
      expect(closed.statusCode, closed.body).toBe(200);
      expect(closed.json().session?.status).toBe("closed");

      const variances = await pool.query(
        `SELECT c.currency, c.variance_amount::text AS variance
           FROM ledger_till_counts c JOIN ledger_till_count_batches b ON b.batch_id = c.batch_id
          WHERE b.session_id = $1 AND b.count_kind = 'close'`,
        [fresh.session!.sessionId],
      );
      expect(variances.rows.length).toBe(Object.keys(recount).length);
      for (const row of variances.rows) expect(Number(row.variance), row.currency).toBe(0);
      expect(await tillGaps(pool, simScope, OPENING)).toEqual([]);

      const opened = await app.inject({ method: "POST", url: "/api/ledger/till-sessions/open", cookies: teller });
      expect(opened.statusCode, opened.body).toBe(201);
      const next = opened.json() as { session: { sessionId: string; status: string; sessionNumber: number } };
      expect(next.session.status).toBe("open");
      expect(next.session.sessionNumber).toBe(fresh.session!.sessionNumber + 1);
      /* The morning teller holds the till, so the book shows to them. */
      const morning = await app.inject({ method: "GET", url: "/api/ledger/till-balances", cookies: teller });
      expect(morning.statusCode, morning.body).toBe(200);
      const book = morning.json().balances as Record<string, string>;
      for (const [currency, amount] of Object.entries(recount)) expect(Number(book[currency]), currency).toBe(Number(amount));
    }

    expect(await dealsWithoutJournal(pool, simScope)).toEqual([]);
    expect(await unbalancedDeals(pool, simScope)).toEqual([]);
  }, 600_000);
});
