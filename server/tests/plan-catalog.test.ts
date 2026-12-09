/* The subscription price list is one file. The old Basic 199 / Pro 499 /
   Premium 749 list must not come back beside it. A KYC check tier named
   Basic is a different list and is not scanned here. */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PLANS } from "../src/onboarding/flow.js";

const catalog = createRequire(import.meta.url)("../../shared/plan-catalog.js") as {
  currency: string;
  annualOff: number;
  setupFeeUsd: number;
  plans: { id: string; design: string; name: string; monthlyUsd: number }[];
  label(id: string): string;
  chargeUsd(monthlyUsd: number, cycle: string): number;
  annualCents(monthlyUsd: number): number;
  monthlyCents(id: string): number | null;
};

const root = resolve(process.cwd(), "..");

describe("subscription price list", () => {
  it("is Rates 299, Full System 599 and AI Bundle 749 US dollars", () => {
    expect(catalog.currency).toBe("USD");
    expect(catalog.annualOff).toBe(0.1);
    expect(catalog.setupFeeUsd).toBe(0);
    expect(catalog.plans.map((p) => [p.id, p.design, p.name, p.monthlyUsd])).toEqual([
      ["basic", "rates", "Rates", 299],
      ["pro", "full", "Full System", 599],
      ["premium", "ai", "AI Bundle", 749],
    ]);
    expect(catalog.label("pro")).toBe("Full System");
    expect(catalog.monthlyCents("pro")).toBe(59900);
    expect(catalog.monthlyCents("basic")).toBe(29900);
    expect(catalog.monthlyCents("premium")).toBe(74900);
    expect(catalog.chargeUsd(599, "monthly")).toBe(599);
    expect(catalog.chargeUsd(599, "annual").toFixed(2)).toBe("6469.20");
    expect(catalog.chargeUsd(299, "annual").toFixed(2)).toBe("3229.20");
    expect(catalog.chargeUsd(749, "annual").toFixed(2)).toBe("8089.20");
  });

  it("prices a year in rounded cents, not 599 times 12 times 0.9", () => {
    expect(catalog.annualCents(599)).toBe(646920);
    expect(catalog.annualCents(299)).toBe(322920);
    expect(catalog.annualCents(749)).toBe(808920);
    expect(catalog.chargeUsd(599, "annual").toFixed(2)).toBe("6469.20");
    expect(catalog.chargeUsd(299, "annual").toFixed(2)).toBe("3229.20");
    expect(catalog.chargeUsd(749, "annual").toFixed(2)).toBe("8089.20");
  });

  it("is what the onboarding plan step quotes", () => {
    expect(PLANS).toEqual([
      { value: "rates", label: "Rates", monthly: 299 },
      { value: "full", label: "Full System", monthly: 599 },
      { value: "ai", label: "AI Bundle", monthly: 749 },
    ]);
  });

  it("keeps the old Basic 199 / Pro 499 / Premium 749 list out of the desk and the server", () => {
    const files = [
      "shared/plan-catalog.js",
      "os-src/cdos-os.jsx",
      "os-src/cdos-settings.jsx",
      "os-src/cdos-apps.jsx",
      "os-src/cdos-telegraph.jsx",
      "admin.html",
      "server/src/routes/admin.ts",
      "server/src/onboarding/flow.ts",
      "web/app/os.js",
      "web/app/admin.js",
    ];
    for (const file of files) {
      const text = readFileSync(resolve(root, file), "utf8");
      expect(text, file).not.toMatch(/price:\s*199\b/);
      expect(text, file).not.toMatch(/price:\s*499\b/);
      expect(text, file).not.toMatch(/monthly:\s*499\b/);
      expect(text, file).not.toMatch(/\bpro:\s*49900\b/);
      expect(text, file).not.toMatch(/name:\s*'Basic'/);
      expect(text, file).not.toMatch(/name:\s*'Pro'/);
      expect(text, file).not.toMatch(/name:\s*'Premium'/);
      expect(text, file).not.toContain("Basic · $199");
      expect(text, file).not.toContain("Pro · $499");
      expect(text, file).not.toContain("Premium · $749");
      expect(text, file).not.toContain(">Basic</option>");
      expect(text, file).not.toContain(">Pro</option>");
      expect(text, file).not.toContain(">Premium</option>");
      expect(text, file).not.toContain("even Basic");
    }
    expect(catalog.plans.map((p) => p.monthlyUsd)).not.toEqual(expect.arrayContaining([199, 499]));
    expect(catalog.plans.map((p) => p.name)).not.toEqual(expect.arrayContaining(["Basic", "Pro", "Premium"]));
  });

  it("is the file the desk, the panel and the server all load", () => {
    const shell = readFileSync(resolve(root, "CurrencyDesk OS.html"), "utf8");
    const admin = readFileSync(resolve(root, "admin.html"), "utf8");
    const app = readFileSync(resolve(root, "server/src/app.ts"), "utf8");
    const bundle = readFileSync(resolve(root, "web/app/os.js"), "utf8");
    const panel = readFileSync(resolve(root, "web/app/admin.html"), "utf8");
    expect(shell.indexOf('src="shared/plan-catalog.js"')).toBeGreaterThan(-1);
    expect(shell.indexOf('src="shared/plan-catalog.js"')).toBeLessThan(shell.indexOf('src="os-src/cdos-os.jsx"'));
    expect(admin).toContain('src="/shared/plan-catalog.js"');
    expect(app).toContain('file === "/shared/plan-catalog.js"');
    expect(bundle).toContain("---- shared/plan-catalog.js ----");
    expect(bundle).toContain("monthlyUsd: 599");
    expect(panel).toContain('src="/shared/plan-catalog.js"');
  });
});
