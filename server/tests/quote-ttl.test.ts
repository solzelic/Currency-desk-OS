/* A quote can be posted for 1 to 300 seconds, 60 by default (CD-56, #547; CD-211). */
import { describe, expect, it } from "vitest";
import { quoteTtlSeconds } from "../src/quotes/ttl.js";

const ttl = (value?: string) => quoteTtlSeconds(value === undefined ? {} : { QUOTE_TTL_SECONDS: value });

describe("quote life", () => {
  it("is 60 seconds when nothing is set", () => {
    expect(ttl()).toBe(60);
    expect(ttl("")).toBe(60);
    expect(ttl("   ")).toBe(60);
  });

  it("takes a whole number of seconds from 1 to 300", () => {
    expect(ttl("1")).toBe(1);
    expect(ttl("45")).toBe(45);
    expect(ttl(" 120 ")).toBe(120);
    expect(ttl("300")).toBe(300);
  });

  it("falls back to 60 for anything else", () => {
    for (const value of ["0", "-5", "301", "3600", "86400", "45.5", "1e3", "abc", "60s", "Infinity", "NaN"]) {
      expect(ttl(value), value).toBe(60);
    }
  });
});
