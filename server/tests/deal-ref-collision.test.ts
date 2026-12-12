/* A CD- reference is the branch's day and six hex characters, unique
   across every shop. When two deals drew the same six characters on
   the same day, the second post failed with a 500 (the simulated shop
   hit "CD-261212-2b7e08 already exists" on day 3). A taken name is
   now drawn again before the deal is written. */
import { describe, expect, it } from "vitest";
import { freeTransactionRef } from "../src/ledger/branch-day.js";

function fakeClient(taken: Set<string>) {
  const asked: string[] = [];
  return {
    asked,
    query: async (_sql: string, params: unknown[]) => {
      const ref = String(params[0]);
      asked.push(ref);
      return { rowCount: taken.has(ref) ? 1 : 0, rows: [] };
    },
  };
}

describe("a deal reference never repeats one already written", () => {
  it("keeps the transaction id's own tail when that name is free", async () => {
    const client = fakeClient(new Set());
    const ref = await freeTransactionRef(client as never, "261212", "tx_00000000-0000-4000-8000-0000002b7e08");
    expect(ref).toBe("CD-261212-2b7e08");
    expect(client.asked).toEqual(["CD-261212-2b7e08"]);
  });

  it("draws a new name when the tail is taken that day", async () => {
    const client = fakeClient(new Set(["CD-261212-2b7e08"]));
    const draws = ["a1b2c3"];
    const ref = await freeTransactionRef(
      client as never,
      "261212",
      "tx_00000000-0000-4000-8000-0000002b7e08",
      () => draws.shift() ?? "ffffff",
    );
    expect(ref).toBe("CD-261212-a1b2c3");
    expect(client.asked).toEqual(["CD-261212-2b7e08", "CD-261212-a1b2c3"]);
  });

  it("keeps drawing past a second clash", async () => {
    const client = fakeClient(new Set(["CD-261212-2b7e08", "CD-261212-a1b2c3"]));
    const draws = ["a1b2c3", "d4e5f6"];
    const ref = await freeTransactionRef(
      client as never,
      "261212",
      "tx_00000000-0000-4000-8000-0000002b7e08",
      () => draws.shift() ?? "ffffff",
    );
    expect(ref).toBe("CD-261212-d4e5f6");
  });

  it("a fresh draw is six lowercase hex characters, the same shape as before", async () => {
    const client = fakeClient(new Set(["CD-261212-2b7e08"]));
    const ref = await freeTransactionRef(client as never, "261212", "tx_00000000-0000-4000-8000-0000002b7e08");
    expect(ref).toMatch(/^CD-261212-[0-9a-f]{6}$/);
    expect(ref).not.toBe("CD-261212-2b7e08");
  });

  it("stops with an error rather than loop for ever", async () => {
    const client = { query: async () => ({ rowCount: 1, rows: [] }) };
    await expect(
      freeTransactionRef(client as never, "261212", "tx_00000000-0000-4000-8000-0000002b7e08", () => "000000"),
    ).rejects.toThrow(/no free deal reference/);
  });
});
