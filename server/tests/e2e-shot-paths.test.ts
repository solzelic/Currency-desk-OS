/* Browser test screenshots go to the run's own output folder, never a
   path that exists on one machine only (CD-98, #586; CD-205). */
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const e2e = resolve(__dirname, "../../tests/e2e");

describe("browser test screenshots", () => {
  it("are not written to a machine-only folder", () => {
    for (const file of readdirSync(e2e).filter((name) => /\.(ts|js|mjs)$/.test(name))) {
      expect(readFileSync(resolve(e2e, file), "utf8"), file).not.toContain("/opt/cursor");
    }
  });

  it("are uploaded on a green run as well as a red one", () => {
    const workflow = readFileSync(resolve(__dirname, "../../.github/workflows/browser.yml"), "utf8");
    const upload = workflow.slice(workflow.indexOf("actions/upload-artifact"));
    expect(upload.slice(0, 200)).not.toContain("if: failure()");
    expect(workflow).toMatch(/if: always\(\)\n\s+with:\n\s+name: playwright-report/);
  });
});
