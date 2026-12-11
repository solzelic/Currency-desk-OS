/* Migration 093 takes the secrets off onboarding rows saved before #574
   (#575, Security R37): the owner's password, the verify code, every card
   field and the backup card, at the top of answers and inside the old
   `__flow` blob. Every other key stays byte for byte, our own `__` keys
   included, and a row with no secret is not written at all. The runner
   skips an id it has already applied, so the SQL is run here. */
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type DbHandle } from "../src/db/index.js";
import { migrations } from "../src/db/migrations.js";

const url = process.env.TEST_DATABASE_URL;
const postgres = url ? describe : describe.skip;
const sql = readFileSync(new URL("../src/db/migrations/093_onboarding_scrub_secrets.sql", import.meta.url), "utf8");
const ids = ["enq-scrub-top", "enq-scrub-flow", "enq-scrub-clean", "enq-scrub-empty"];

describe("onboarding scrub migration registration", () => {
  it("registers 093 with the migration runner", () => {
    expect(migrations).toContainEqual(["093_onboarding_scrub_secrets", "src/db/migrations/093_onboarding_scrub_secrets.sql"]);
  });
});

postgres("onboarding secrets scrub", () => {
  let pool: pg.Pool;
  let handle: DbHandle;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    handle = await createDb();
    pool = new pg.Pool({ connectionString: url });
  });

  afterAll(async () => {
    if (pool) {
      await pool.query("DELETE FROM onboarding WHERE enquiry_id = ANY($1)", [ids]);
      await pool.end();
    }
    if (handle) await handle.close();
    delete process.env.DATABASE_URL;
  });

  it("removes every secret key, top level and in __flow, and leaves the rest", async () => {
    await pool.query("DELETE FROM onboarding WHERE enquiry_id = ANY($1)", [ids]);
    const clean = { operatingName: "Maple FX", city: "Toronto", __at: 4 };
    await pool.query(
      `INSERT INTO onboarding (enquiry_id, answers, updated_at) VALUES
        ('enq-scrub-top', $1::jsonb, '2026-10-01T00:00:00Z'),
        ('enq-scrub-flow', $2::jsonb, '2026-10-01T00:00:00Z'),
        ('enq-scrub-clean', $3::jsonb, '2026-10-01T00:00:00Z'),
        ('enq-scrub-empty', '{}'::jsonb, '2026-10-01T00:00:00Z')`,
      [
        JSON.stringify({
          ...clean, code: "654321", ownerPass: "hunter2", cardNum: "4242424242424242", cardCvc: "123",
          cardExp: "12/29", cardName: "Alex Roy", card2Num: "4000056655665556", backup: { num: "5555", cvc: "456" },
        }),
        JSON.stringify({ ...clean, __flow: { ownerPass: "hunter2", code: "111111", cardName: "Alex Roy", ownerName: "Alex Roy" } }),
        JSON.stringify(clean),
      ],
    );
    const cleanBefore = (await pool.query("SELECT answers::text AS a, xmin::text AS x FROM onboarding WHERE enquiry_id='enq-scrub-clean'")).rows[0];

    await pool.query(sql);
    const read = async (id: string) =>
      (await pool.query("SELECT answers FROM onboarding WHERE enquiry_id=$1", [id])).rows[0].answers as Record<string, unknown>;

    expect(await read("enq-scrub-top")).toEqual(clean);
    expect(await read("enq-scrub-flow")).toEqual({ ...clean, __flow: { ownerName: "Alex Roy" } });
    expect(await read("enq-scrub-empty")).toEqual({});
    const cleanAfter = (await pool.query("SELECT answers::text AS a, xmin::text AS x FROM onboarding WHERE enquiry_id='enq-scrub-clean'")).rows[0];
    expect(cleanAfter).toEqual(cleanBefore); // same bytes, and never rewritten

    for (const id of ids) expect(JSON.stringify(await read(id))).not.toMatch(/654321|hunter2|111111|4242424242424242|"cvc"/);

    const topBefore = (await pool.query("SELECT xmin::text AS x FROM onboarding WHERE enquiry_id='enq-scrub-top'")).rows[0];
    await pool.query(sql); // a second run changes nothing
    expect((await pool.query("SELECT xmin::text AS x FROM onboarding WHERE enquiry_id='enq-scrub-top'")).rows[0]).toEqual(topBefore);
  });
});
