/* ============================================================
   The Bank of Canada's daily rate, on file by date (CD-146, GitHub
   #631, slice 1 of the CTO's fix).

   PCMLTFR s.125: the 3,000 and 10,000 CAD lines are measured at the
   Bank of Canada's published rate, not the shop's board rate. Nothing
   in this product knew that rate. This is the source: the bank's Valet
   feed (group FX_RATES_DAILY, Canadian dollars per one unit), pulled on
   a timer and stored by date, and one reader the gate will use. The
   gate itself is the next slice; nothing reads this table yet.

   The reader answers the latest published rate for a currency, which
   is the rate in effect (Compliance, 3 Nov), and says when that rate is
   older than the last business day in Toronto: the feed failed, or the
   bank stopped publishing that currency. A rate for the dollar itself
   is one. A book not kept in dollars has no Bank of Canada rate.
   ============================================================ */
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/index.js";
import { bocHomePerUnit } from "../src/ledger/boc-daily.js";
import { parseValetDaily, syncBocDailyRates, type BocPull } from "../src/rates/boc.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
let pool: pg.Pool, handle: DbHandle;

/* The feed's shape, cut down: one row per date, one value per series.
   The rouble stopped in 2019, so its latest row is years old. */
const VALET = {
  terms: { url: "https://www.bankofcanada.ca/terms/" },
  seriesDetail: {
    FXUSDCAD: { label: "USD/CAD", description: "Daily average exchange rate of the US dollar in Canadian dollars." },
    FXEURCAD: { label: "EUR/CAD", description: "Daily average exchange rate of the euro in Canadian dollars." },
    FXRUBCAD: { label: "RUB/CAD", description: "Daily average exchange rate of the Russian rouble in Canadian dollars." },
  },
  observations: [
    { d: "2019-12-31", FXRUBCAD: { v: "0.02090" } },
    { d: "2026-11-04", FXUSDCAD: { v: "1.3952" }, FXEURCAD: { v: "1.6048" } },
    { d: "2026-11-05", FXUSDCAD: { v: "1.3977" }, FXEURCAD: { v: "" }, FXZZZCAD: { v: "9" } },
  ],
};

const todayToronto = async () => String((await pool.query("SELECT (timezone('America/Toronto', now()))::date::text AS d")).rows[0].d);
const daysAgo = async (n: number) => String((await pool.query("SELECT ((timezone('America/Toronto', now()))::date - $1::int)::text AS d", [n])).rows[0].d);
const readAt = async (unit: string, at: Date, home = "CAD") => {
  const client = await pool.connect();
  try { return await bocHomePerUnit(client, unit, home, at); } finally { client.release(); }
};
const read = (unit: string, home = "CAD") => readAt(unit, new Date(), home);

postgres("the Bank of Canada daily rate", () => {
  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    process.env.LEDGER_DATABASE_URL = url;
    handle = await createDb();
    pool = new pg.Pool({ connectionString: url });
  });
  afterAll(async () => { await handle.close(); await pool.end(); });
  beforeEach(async () => {
    await pool.query("DELETE FROM boc_daily_rates");
    await pool.query("DELETE FROM boc_series");
    await pool.query("DELETE FROM boc_feed");
  });

  it("reads the feed into one row per date and currency, and skips what is not a rate", () => {
    const rows = parseValetDaily(VALET);
    expect(rows).toEqual([
      { rateDate: "2019-12-31", currency: "RUB", cadPerUnit: "0.02090" },
      { rateDate: "2026-11-04", currency: "USD", cadPerUnit: "1.3952" },
      { rateDate: "2026-11-04", currency: "EUR", cadPerUnit: "1.6048" },
      { rateDate: "2026-11-05", currency: "USD", cadPerUnit: "1.3977" },
      { rateDate: "2026-11-05", currency: "ZZZ", cadPerUnit: "9" },
    ]);
  });

  it("stores the pull by date, once per date and currency, and a second pull updates rather than doubles", async () => {
    const pull: BocPull = { fetchedAt: new Date(), rows: parseValetDaily(VALET) };
    const first = await syncBocDailyRates(pool, async () => pull);
    expect(first).toMatchObject({ ok: true, stored: 5, dateGap: true });
    const again = await syncBocDailyRates(pool, async () => ({ ...pull, rows: [{ rateDate: "2026-11-05", currency: "USD", cadPerUnit: "1.4000" }] }));
    expect(again).toMatchObject({ ok: true, stored: 1 });
    const stored = await pool.query("SELECT rate_date::text AS d, currency, cad_per_unit::text AS r FROM boc_daily_rates ORDER BY rate_date, currency");
    expect(stored.rowCount).toBe(5);
    expect(stored.rows.find((r) => r.d === "2026-11-05" && r.currency === "USD")?.r).toBe("1.400000000000");
  });

  it("a failed pull is reported, not thrown, and stores nothing", async () => {
    const failed = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(failed).toMatchObject({ ok: false });
    expect(failed.detail).toBe("pull_failed");
    expect(failed.alert).toBe(true);
    const again = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(again.alert).toBe(false);
    await pool.query("UPDATE boc_feed SET alerted_at = now() - interval '25 hours' WHERE id = 1");
    const reminder = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(reminder.alert).toBe(true);
    const capped = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(capped.alert).toBe(false);
    expect((await pool.query("SELECT count(*)::int AS n FROM boc_daily_rates")).rows[0].n).toBe(0);
  });

  it("emails again at once when a failed pull recovers and fails, and when the state becomes a date gap", async () => {
    const today = await daysAgo(0);
    const failed = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(failed.alert).toBe(true);
    const recovered = await syncBocDailyRates(pool, async () => ({
      fetchedAt: new Date(),
      rows: [{ rateDate: today, currency: "USD", cadPerUnit: "1.2000" }],
    }));
    expect(recovered).toMatchObject({ ok: true, alert: false, dateGap: false });
    const again = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(again.alert).toBe(true);
    await pool.query("DELETE FROM boc_daily_rates");
    await pool.query("DELETE FROM boc_feed");
    const down = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(down.alert).toBe(true);
    const gap = await syncBocDailyRates(pool, async () => ({
      fetchedAt: new Date(),
      rows: [{ rateDate: "2026-11-05", currency: "USD", cadPerUnit: "1.2000" }],
    }));
    expect(gap).toMatchObject({ ok: true, dateGap: true, alert: true });
  });

  it("answers the latest published rate, in dollars per unit, with its date", async () => {
    const inEffect = String((await pool.query(
      `SELECT (CASE WHEN (timezone('America/Toronto', now()))::time >= time '16:30'
                THEN (timezone('America/Toronto', now()))::date
                ELSE (timezone('America/Toronto', now()))::date - 1 END)::text AS d`,
    )).rows[0].d);
    const earlier = String((await pool.query("SELECT ($1::date - 1)::text AS d", [inEffect])).rows[0].d);
    await pool.query("INSERT INTO boc_daily_rates (rate_date,currency,cad_per_unit,fetched_at) VALUES ($1,'USD',1.3952,now()),($2,'USD',1.3977,now())", [earlier, inEffect]);
    const usd = await read("usd");
    expect(usd).not.toBeNull();
    expect(usd!.status).toBe("rate");
    expect(usd!.rate!.toFixed(4)).toBe("1.3977");
    expect(usd!.rateDate).toBe(inEffect);
    expect(usd!.late).toBe(false);
  });

  it("says when the rate on file is older than the last business day, and still answers it", async () => {
    const old = await daysAgo(10);
    await pool.query("INSERT INTO boc_daily_rates (rate_date,currency,cad_per_unit,fetched_at) VALUES ($1,'EUR',1.6048,now())", [old]);
    const eur = await read("EUR");
    expect(eur).not.toBeNull();
    expect(eur!.status).toBe("rate");
    expect(eur!.rate!.toFixed(4)).toBe("1.6048");
    expect(eur!.late).toBe(true);
  });

  it("has no rate for a currency the bank does not publish, for a book not kept in dollars, and one for the dollar itself", async () => {
    const today = await todayToronto();
    await pool.query("INSERT INTO boc_daily_rates (rate_date,currency,cad_per_unit,fetched_at) VALUES ($1,'USD',1.3977,now())", [today]);
    expect((await read("PHP"))!.status).toBe("never_published");
    expect(await read("USD", "GBP")).toBeNull();
    const cad = await read("CAD");
    expect(cad!.rate!.toFixed(1)).toBe("1.0");
    expect(cad!.late).toBe(false);
  });

  it("uses the latest rate published at or before the deal time", async () => {
    await pool.query(
      `INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit, fetched_at)
       VALUES ('2026-12-07','USD',1.3900,now()), ('2026-12-08','USD',1.4100,now())`,
    );
    const morning = await readAt("USD", new Date("2026-12-08T15:00:00.000Z"));
    expect(morning!.rateDate).toBe("2026-12-07");
    const evening = await readAt("USD", new Date("2026-12-08T22:00:00.000Z"));
    expect(evening!.rateDate).toBe("2026-12-08");
  });

  it("does not call the Christmas gap stale, and does call 6 days stale", async () => {
    await pool.query(
      `INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit, fetched_at) VALUES ('2026-12-24','USD',1.4000,now())`,
    );
    const holiday = await readAt("USD", new Date("2026-12-29T15:00:00.000Z"));
    expect(holiday!.late).toBe(false);
    expect(holiday!.rateDate).toBe("2026-12-24");
    const later = await readAt("USD", new Date("2026-12-30T15:00:00.000Z"));
    expect(later!.late).toBe(true);
  });

  it("keeps the last good rate when a pull fails, and flags it", async () => {
    const today = String((await pool.query(
      `SELECT (CASE WHEN (timezone('America/Toronto', now()))::time >= time '16:30'
                THEN (timezone('America/Toronto', now()))::date
                ELSE (timezone('America/Toronto', now()))::date - 1 END)::text AS d`,
    )).rows[0].d);
    await pool.query(
      `INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit, fetched_at) VALUES ($1,'USD',1.3977,now())`,
      [today],
    );
    await pool.query(
      `INSERT INTO boc_feed (id, last_fetched_at, last_ok, newest_rate_date) VALUES (1, now(), true, $1)
       ON CONFLICT (id) DO UPDATE SET last_ok = true, newest_rate_date = EXCLUDED.newest_rate_date`,
      [today],
    );
    const failed = await syncBocDailyRates(pool, async () => { throw new Error("valet is down"); });
    expect(failed.ok).toBe(false);
    const still = await pool.query("SELECT cad_per_unit::text AS r FROM boc_daily_rates WHERE currency = 'USD'");
    expect(still.rows[0].r).toBe("1.397700000000");
    const usd = await read("USD");
    expect(usd!.status).toBe("rate");
    expect(usd!.late).toBe(true);
    expect(usd!.rate!.toFixed(4)).toBe("1.3977");
  });

  it("marks a series dropped from the pull and clears it when a new rate appears", async () => {
    const pull = {
      fetchedAt: new Date("2026-12-08T22:00:00.000Z"),
      rows: [
        { rateDate: "2026-12-07", currency: "USD", cadPerUnit: "1.4000" },
        { rateDate: "2026-04-30", currency: "RUB", cadPerUnit: "0.01819" },
        { rateDate: "2019-12-31", currency: "VND", cadPerUnit: "0.000056" },
      ],
    };
    const stored = await syncBocDailyRates(pool, async () => pull);
    expect(stored.ok).toBe(true);
    const flags = await pool.query("SELECT currency, dropped FROM boc_series ORDER BY currency");
    expect(flags.rows.find((r) => r.currency === "RUB")?.dropped).toBe(true);
    expect(flags.rows.find((r) => r.currency === "VND")?.dropped).toBe(true);
    expect(flags.rows.find((r) => r.currency === "USD")?.dropped).toBe(false);
    const rub = await readAt("RUB", new Date("2026-12-08T22:00:00.000Z"));
    expect(rub!.status).toBe("dropped");
    await syncBocDailyRates(pool, async () => ({
      fetchedAt: new Date("2026-12-08T22:00:00.000Z"),
      rows: [
        { rateDate: "2026-12-07", currency: "USD", cadPerUnit: "1.4000" },
        { rateDate: "2026-12-07", currency: "RUB", cadPerUnit: "0.02000" },
      ],
    }));
    const resumed = await readAt("RUB", new Date("2026-12-08T22:00:00.000Z"));
    expect(resumed!.status).toBe("rate");
    expect(resumed!.rate!.toFixed(2)).toBe("0.02");
  });

  it("fails the whole pull on a bad date, an exponent, or a rate that jumps more than 25 percent", async () => {
    expect(() => parseValetDaily({ observations: [{ d: "2026-02-31", FXUSDCAD: { v: "1.2000" } }] })).toThrow("pull_failed");
    expect(() => parseValetDaily({ observations: [{ d: "2026-11-05", FXUSDCAD: { v: "1.2e1" } }] }, "2026-12-08")).toThrow("pull_failed");
    expect(() => parseValetDaily({ observations: [{ d: "2099-01-01", FXUSDCAD: { v: "1.2000" } }] }, "2026-12-08")).toThrow("pull_failed");
    const day = "2026-11-05";
    await pool.query("INSERT INTO boc_daily_rates (rate_date, currency, cad_per_unit) VALUES ($1,'USD',1.0000)", [day]);
    const jumped = await syncBocDailyRates(pool, async () => ({
      fetchedAt: new Date("2026-11-05T22:00:00.000Z"),
      rows: [{ rateDate: day, currency: "USD", cadPerUnit: "1.3000" }],
    }));
    expect(jumped).toMatchObject({ ok: false, stored: 0, detail: "pull_failed" });
    expect((await pool.query("SELECT cad_per_unit::text AS r FROM boc_daily_rates WHERE currency='USD'")).rows[0].r).toBe("1.000000000000");
    const held = await syncBocDailyRates(pool, async () => ({
      fetchedAt: new Date("2026-11-05T22:00:00.000Z"),
      rows: [{ rateDate: day, currency: "USD", cadPerUnit: "1.2500" }],
    }));
    expect(held.ok).toBe(true);
  });
});
