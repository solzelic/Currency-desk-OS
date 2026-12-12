/* #835: in a client's file, Fix ID opens the Record the ID sheet. The
   file's backdrop closes the whole file on a click. The sheet is a
   portal, but React passes its clicks up the component tree, so if the
   sheet sits beside the file's panel instead of inside it, any click in
   the sheet (the ID number field, for one) closes the file and the
   sheet with it. The panel stops clicks, so the sheet must sit inside it. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const source = readFileSync(fileURLToPath(new URL("../../os-src/cdos-clients.jsx", import.meta.url)), "utf8");

function openDivsBetween(from: number, to: number) {
  const slice = source.slice(from, to);
  const opens = (slice.match(/<div\b[^>]*?(?<!\/)>/g) ?? []).length;
  const closes = (slice.match(/<\/div>/g) ?? []).length;
  return opens - closes;
}

describe("Record the ID sheet in a client's file (#835)", () => {
  const panel = source.indexOf('className="client-file');
  const sheet = source.indexOf("fixId && window.CDOS.RecordIdSheet");

  it("finds the file's panel and the sheet", () => {
    expect(panel).toBeGreaterThan(0);
    expect(sheet).toBeGreaterThan(panel);
  });

  it("the panel stops clicks from reaching the backdrop", () => {
    const panelTag = source.slice(source.lastIndexOf("<div", panel), source.indexOf(">", panel));
    expect(panelTag).toContain("onClick={e => e.stopPropagation()}");
  });

  it("renders the sheet inside the panel, not beside it", () => {
    const panelStart = source.lastIndexOf("<div", panel);
    expect(openDivsBetween(panelStart, sheet)).toBeGreaterThanOrEqual(1);
  });
});
