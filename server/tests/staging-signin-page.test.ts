/* The login page renders no Enter as buttons unless quick sign-in
   is exactly enabled. The source has to call the shared helper with
   true, and only inside the quick branch. */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { renderStagingEnterButtons } = createRequire(import.meta.url)("../../os-src/staging-signin.js") as {
  renderStagingEnterButtons: (enabled: unknown) => string;
};

describe("login page render", () => {
  it("shows no enter buttons when staging sign-in is disabled", () => {
    for (const off of [false, undefined, null, 0, "1", { enabled: false }]) {
      const html = renderStagingEnterButtons(off);
      expect(html).toBe("");
      expect(html).not.toContain("Enter as");
      expect(html).not.toContain("<button");
    }
    const on = renderStagingEnterButtons(true);
    for (const label of ["Enter as Owner", "Enter as Manager", "Enter as Supervisor", "Enter as Compliance officer", "Enter as Teller", "Enter as Auditor"]) {
      expect(on).toContain(label);
    }
    expect(on).not.toMatch(/\u2014|\u2013/);
    const page = readFileSync(new URL("../../os-src/cdos-signin.jsx", import.meta.url), "utf8");
    expect(page).toContain("stagingEnterButtons(true)");
    expect(page).toContain("Staging only");
    expect(page).toContain("quick ?");
    const shell = readFileSync(new URL("../../os-src/cdos-os.jsx", import.meta.url), "utf8");
    expect(shell).toContain("Not you? Sign out");
    expect(shell).toContain("phone-more-signout");
    expect(shell).toContain("if (ENTRY.login) { applyRole(rec); setStage('held'); return; }");
    expect(shell).toContain("onSignOut={logout}");
    expect(shell).toContain(">Continue</button>");
    expect(shell).toContain(">Sign out</button>");
    const sheet = readFileSync(new URL("../../os-src/cdos-txmodal.jsx", import.meta.url), "utf8");
    expect(sheet).toContain("is-quoting");
    const css = readFileSync(new URL("../../os-src/york-os.css", import.meta.url), "utf8");
    expect(css).toContain(".cd-tx-overlay.is-quoting .cd-tx-actions");
    expect(css).toContain("client-file-overlay");
    expect(shell).toContain("fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', keepalive: true })");
    expect(shell).toContain("Lock desk");
    expect(shell).toContain("Close out the day");
    expect(css).toContain(".ledger-cards");
    expect(page.includes("height: 44, minHeight: 44") && page.includes("border: '1px solid var(--si-mute)'") && page.includes("cdos-staging-door") && readFileSync(new URL("../../os-src/cdos-os.jsx", import.meta.url), "utf8").includes("stagingDoor") && readFileSync(new URL("../../os-src/york-os.css", import.meta.url), "utf8").includes("font: 600 12px") && readFileSync(new URL("../../os-src/york-os.css", import.meta.url), "utf8").includes("body:has(#cdos-staging-banner) #lock")).toBe(true);
  });
});
