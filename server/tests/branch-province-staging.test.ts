/* The owner's free-text region becomes a branch province only on staging.
   Live provisioning leaves the column unset. */
import { describe, expect, it } from "vitest";
import { provinceOnOpen } from "../src/onboarding/provision.js";

const setup = { address: { region: "ON" } };

describe("branch province on open", () => {
  it("copies the region only when this process is the staging runtime", () => {
    expect(provinceOnOpen(setup, {})).toBeNull();
    expect(provinceOnOpen(setup, { STAGING: "1", RENDER_EXTERNAL_HOSTNAME: "currencydeskos.com" })).toBeNull();
    expect(provinceOnOpen(setup, { STAGING: "1", RENDER_EXTERNAL_HOSTNAME: "www.currencydeskos.com" })).toBeNull();
    expect(provinceOnOpen(setup, {
      STAGING: "1",
      RENDER_EXTERNAL_HOSTNAME: "staging.currencydeskos.com",
    })).toBe("ON");
  });
});
