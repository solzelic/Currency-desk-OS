import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrations, runMigrations, type Migration } from "../src/db/migrations.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;

/* The Bank of Canada migrations were 090, 091 and 093 on their branch.
   Staging took 090 to 092 first, so they are 095, 096 and 097, and the
   record sorts after the rate it reads. */
describe("the Bank of Canada migrations sort after staging's and in their own order", () => {
  it("lists 095, 096 and 097 after 092, in that order", () => {
    const ids = migrations.map(([id]) => id);
    for (const gone of ["090_boc_daily_rates", "091_canada_threshold_rate", "093_boc_threshold_record"]) expect(ids).not.toContain(gone);
    const ordered = [...ids].sort((left, right) => left.localeCompare(right));
    const lock = ordered.indexOf("092_session_desk_lock");
    const daily = ordered.indexOf("095_boc_daily_rates");
    const rate = ordered.indexOf("096_canada_threshold_rate");
    const record = ordered.indexOf("097_boc_threshold_record");
    expect(lock).toBeGreaterThan(-1);
    expect(daily).toBeGreaterThan(lock);
    expect(rate).toBeGreaterThan(daily);
    expect(record).toBeGreaterThan(rate);
  });
});
let pool: pg.Pool;
const first: Migration = ["test_001_first", "tests/fixtures/migrations/001_first.sql"];
const second: Migration = ["test_002_second", "tests/fixtures/migrations/002_second.sql"];

postgres("tracked PostgreSQL migrations", () => {
  beforeAll(async () => {
    pool = new pg.Pool({ connectionString: url });
    /* No migrations: this only makes the runner's own table, so the
       cleanup below works on a database no other file has opened. */
    await runMigrations(pool, []);
  });
  afterAll(() => pool.end());
  beforeEach(async () => {
    await pool.query("DROP TABLE IF EXISTS migration_fixture_partial,migration_fixture_second,migration_fixture_first CASCADE");
    await pool.query("DELETE FROM schema_migrations WHERE migration_id LIKE 'test_%'");
  });

  it("applies a fresh migration set once in deterministic identifier order and safely reruns", async () => {
    await runMigrations(pool, [second, first]);
    expect((await pool.query("SELECT migration_id FROM schema_migrations WHERE migration_id LIKE 'test_%' ORDER BY migration_id")).rows.map((row) => row.migration_id)).toEqual(["test_001_first", "test_002_second"]);
    await runMigrations(pool, [first, second]);
    expect((await pool.query("SELECT count(*) FROM schema_migrations WHERE migration_id LIKE 'test_%'")).rows[0].count).toBe("2");
  });

  /* The runner sorts by id and skips an id it has already recorded,
     so an earlier file that arrives after a later one still applies.
     039 is on main. 040 follows it. These two fixtures stand in for
     that order. */
  it("applies an earlier migration that arrives after a later one has already run", async () => {
    await runMigrations(pool, [second]);
    await runMigrations(pool, [first, second]);
    expect(
      (await pool.query(
        "SELECT migration_id FROM schema_migrations WHERE migration_id LIKE 'test_%' ORDER BY migration_id",
      )).rows.map((row) => row.migration_id),
    ).toEqual(["test_001_first", "test_002_second"]);
    expect(
      (await pool.query("SELECT to_regclass('migration_fixture_first') AS name")).rows[0].name,
    ).toBe("migration_fixture_first");
    expect(
      (await pool.query("SELECT to_regclass('migration_fixture_second') AS name")).rows[0].name,
    ).toBe("migration_fixture_second");
  });

  it("fails loudly on checksum drift", async () => {
    await runMigrations(pool, [first, second]);
    await expect(runMigrations(pool, [first, ["test_002_second", "tests/fixtures/migrations/002_second_changed.sql"]])).rejects.toThrow("Migration checksum drift: test_002_second");
  });

  it("rolls back a partially failing migration and does not record it", async () => {
    await expect(runMigrations(pool, [["test_003_partial", "tests/fixtures/migrations/003_partial_failure.sql"]])).rejects.toThrow();
    expect((await pool.query("SELECT to_regclass('migration_fixture_partial') AS table_name")).rows[0].table_name).toBeNull();
    expect((await pool.query("SELECT count(*) FROM schema_migrations WHERE migration_id='test_003_partial'")).rows[0].count).toBe("0");
  });
});
