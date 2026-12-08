import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const script = path.resolve(import.meta.dirname, "../../scripts/check-public-claims.mjs");

function probe(html: string, rel = ""): { ok: boolean; out: string } {
  try {
    const args = [script, "--probe", html];
    if (rel) args.push(rel);
    const out = execFileSync(process.execPath, args, { encoding: "utf8" });
    return { ok: true, out };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return { ok: false, out: `${failed.stdout ?? ""}\n${failed.stderr ?? ""}` };
  }
}

describe("public marketing claims", () => {
  it("served pages do not repeat banned claims", () => {
    const out = execFileSync(process.execPath, [script], { encoding: "utf8" });
    expect(out).toMatch(/^ok /);
  });

  it("does not claim a midnight reset or a calendar-day window on a public page", () => {
    const root = path.resolve(import.meta.dirname, "../..");
    const pages = readdirSync(path.join(root, "web")).filter((name) => name.endsWith(".html")).map((name) => path.join("web", name));
    const help = readdirSync(path.join(root, "os-src")).filter((name) => name.endsWith(".jsx") || name.endsWith(".js")).sort().map((name) => path.join("os-src", name));
    help.push("web/app/os.js");
    expect(pages.length).toBeGreaterThan(0);
    expect(help.length).toBeGreaterThan(1);
    const midnight = probe("Cash received is added across a static 24 hours that starts at midnight in the branch time zone. Not a rolling day.");
    expect(midnight.ok).toBe(false);
    expect(midnight.out).toMatch(/static 24 hours/);
    expect(probe("Cash received is added from midnight in the branch time zone.").ok).toBe(false);
    expect(probe("Static window").ok).toBe(false);
    expect(probe("The total resets at midnight.").ok).toBe(false);
    expect(probe("Cash is added on a calendar-day window.").ok).toBe(false);
    expect(probe("Cash is added per calendar day.").ok).toBe(false);
    expect(probe("CASH IS ADDED PER CALENDAR DAY.").ok).toBe(false);
    expect(probe("each calendar day and the count resets at 12:00 am.").ok).toBe(false);
    expect(probe("Each calendar day and the count resets at 12:00 A.M.").ok).toBe(false);
    expect(probe("The count resets each day.").ok).toBe(false);
    expect(probe("Cash is added each day.").ok).toBe(false);
    expect(probe("Open the desk each day.").ok).toBe(true);
    expect(probe("Cash received is added over the rolling 24 hours before each deal. The total does not reset at midnight.").ok).toBe(true);
    expect(probe("The total never resets at midnight.").ok).toBe(true);
    expect(probe("Counts the business day, ending at midnight shop time.").ok).toBe(true);
    expect(probe("LCTR within 15 calendar days.", "web/compliance.html").ok).toBe(true);
    expect(probe("24-hour rule").ok).toBe(true);
    expect(probe("SMR within 24 hours for terrorism financing", "web/compliance.html").ok).toBe(true);
    const banned = [
      /midnight in the branch time zone/,
      /starts at midnight/,
      /from midnight/,
      /static 24 hours/,
      /static window/,
      /not a rolling day/,
      /calendar-?day window/,
      /(?<!\b(?:does not|never) )reset(?:s)? at midnight/,
      /\bcalendar day\b/,
      /\bmid[\s-]?night\b/,
      /\b12(?::00)?\s*a\.?\s*m\.?\b/,
    ];
    const hits: string[] = [];
    for (const rel of [...pages, ...help]) {
      let text = readFileSync(path.join(root, rel), "utf8");
      if (rel.endsWith(".jsx") || rel.endsWith(".js")) {
        text = text.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:])\/\/.*$/gm, "$1");
      }
      text = text
        .toLowerCase()
        .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
        .replace(/\s+/g, " ")
        .replace(/\bdoes not reset at midnight\b/g, " ")
        .replace(/\bnever resets at midnight\b/g, " ")
        .replace(/\bnever reset at midnight\b/g, " ")
        .replace(/\bending at midnight shop time\b/g, " ");
      for (const pattern of banned) {
        const found = text.match(pattern);
        if (found) hits.push(`${rel}: ${found[0]}`);
      }
      const eachDay = /\beach day\b/g;
      const context = /\b(?:resets?|aggregat\w*|added|totals?)\b/;
      for (const match of text.matchAll(eachDay)) {
        const from = Math.max(0, match.index - 80);
        const to = Math.min(text.length, match.index + match[0].length + 80);
        if (context.test(text.slice(from, to))) hits.push(`${rel}: each day`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("flags a non-breaking space between desks and claimed", () => {
    const result = probe("desks&nbsp;claimed");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/desks claimed/);
  });

  it("flags a line break between desks and claimed", () => {
    const result = probe("desks\nclaimed");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/desks claimed/);
  });

  it("flags a tag between report and ready", () => {
    const result = probe("Report <b>ready</b>");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/Report ready/);
  });

  it("flags uppercase EFTR next to LIVE", () => {
    const result = probe("EFTR LIVE");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/EFTR next to Live/);
  });

  it("does not treat the word structuring as an STR", () => {
    const result = probe("STRUCTURING stays on the worksheet");
    expect(result.ok).toBe(true);
  });

  it("flags a dotted OFAC", () => {
    const result = probe("O.F.A.C. list");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/OFAC/);
  });

  it("flags a dotted U.N. sanctions list", () => {
    const result = probe("U.N. sanctions list");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/UN sanctions/);
  });

  it("flags OSFI", () => {
    const result = probe("checked with OSFI");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/OSFI/);
  });

  it("flags a singular real shop", () => {
    const result = probe("a real shop");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/real shop/);
  });

  it("flags a zero-width space inside real shops", () => {
    const result = probe("real&#8203;shops");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/real shop/);
  });

  it("flags a soft hyphen inside real shops", () => {
    const result = probe("real&shy;shops");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/real shop/);
  });

  it("flags a soft hyphen inside OFAC", () => {
    const result = probe("O&shy;FAC");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/OFAC/);
  });

  it("flags a soft hyphen inside sanctions", () => {
    const result = probe("sanc&shy;tions");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/sanctions/);
  });

  it("flags sanctions screening when it is not the honest negation", () => {
    const result = probe("sanctions screening included");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/sanctions screening/);
  });

  it("allows the honest sentence that sanctions screening is not connected", () => {
    const result = probe("Sanctions screening is not connected");
    expect(result.ok).toBe(true);
  });

  it("flags screened against", () => {
    const result = probe("screened against a list");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/screened against/);
  });

  it("flags most popular", () => {
    const result = probe("Most popular");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/most popular/);
  });

  it("flags most chosen", () => {
    const result = probe("Most chosen");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/most chosen/);
  });

  it("flags billed separately", () => {
    const result = probe("billed separately per file");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/billed separately/);
  });

  it("flags a UN list", () => {
    const result = probe("checked on the UN list");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/UN list/);
  });

  it("flags a United Nations list", () => {
    const result = probe("the United Nations list");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/United Nations list/);
  });

  it("flags best protection", () => {
    const result = probe("Best protection");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/best protection/);
  });

  it("flags in seconds, including a zero-width split", () => {
    const result = probe("serve a customer in&#8203;seconds");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/in seconds/);
  });

  it("flags in N seconds, including a soft hyphen", () => {
    const result = probe("done in 4&shy;seconds");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/in N seconds/);
  });

  it("flags in N minutes, including a soft hyphen", () => {
    const result = probe("ready in 4&shy;minutes");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/in N minutes/);
  });

  it("flags a minutes duration, including a zero-width split", () => {
    const result = probe("wait 15&#8203;minutes");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/minutes/);
  });

  it("flags a few minutes", () => {
    const result = probe("within a few minutes");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/minutes/);
  });

  it("flags N seconds, including a written number", () => {
    const result = probe("ninety seconds");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/N seconds/);
  });

  it("flags same afternoon, including a zero-width split", () => {
    const result = probe("live the same&#8203;afternoon");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/same afternoon/);
  });

  it("flags same day, including a dotted split", () => {
    const result = probe("usually the s.a.m.e day");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/same day/);
  });

  it("flags about a week, including a soft hyphen", () => {
    const result = probe("about a&shy;week");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/about a week/);
  });

  it("flags within a week, including an entity split", () => {
    const result = probe("within&#8203;a week");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/within a week/);
  });

  it("flags an N-minute compound, including a hyphen entity", () => {
    const result = probe("a 10&#45;minute setup");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/N-minute/);
  });

  it("flags same-day, including a hyphen entity", () => {
    const result = probe("same&#45;day answers");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/same-day/);
  });

  it("flags a fortnight, including a zero-width split", () => {
    const result = probe("within a fort&#8203;night");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/fortnight/);
  });

  it("flags within N hours, including a zero-width split", () => {
    const result = probe("ready within 24&#8203;hours");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/within N hours/);
  });

  it("flags in N hours, including a soft hyphen", () => {
    const result = probe("back in 2&shy;hours");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/in N hours/);
  });

  it("flags 24/7, including a slash entity", () => {
    const result = probe("open 24&#47;7");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/24\/7/);
  });

  it("flags real-time, including a hyphen entity", () => {
    const result = probe("real&#45;time rates");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/real-time/);
  });

  it("flags live rates, including a soft hyphen", () => {
    const result = probe("live&shy;rates on the board");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/live rates/);
  });

  it("flags same-day, ten-minute and real-time when the hyphen is a dash variant", () => {
    const dashes = ["&#8208;", "&#8209;", "&#8210;", "&#8211;", "&#8212;", "&#8213;", "&#8722;"];
    for (const dash of dashes) {
      const result = probe(`same${dash}day setup, a ten${dash}minute wait, real${dash}time rates`);
      expect(result.ok).toBe(false);
      expect(result.out).toMatch(/same-day/);
      expect(result.out).toMatch(/N-minute/);
      expect(result.out).toMatch(/real-time/);
    }
  });

  it("flags 48h and Nh, including a zero-width split", () => {
    const result = probe("ready within 48&#8203;h");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/Nh/);
  });

  it("flags N hrs, including a soft hyphen", () => {
    const result = probe("back in 2&shy;hrs");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/N hrs/);
  });

  it("flags under N hours, including a zero-width split", () => {
    const result = probe("in under 2&#8203;hours");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/under N hours/);
  });

  it("flags replying today, including a soft hyphen", () => {
    const result = probe("replying&shy;today");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/replying today/);
  });

  it("flags live rates in a meta description", () => {
    const result = probe('<meta name="description" content="live rates, till and ledger">');
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/live rates/);
  });

  it("allows the product name Live rate board and still flags live rates", () => {
    expect(probe("Live rate board").ok).toBe(true);
    expect(probe("Every plan includes the live rate board.").ok).toBe(true);
    const rates = probe("the live rate board shows live rates");
    expect(rates.ok).toBe(false);
    expect(rates.out).toMatch(/live rates/);
  });

  it("flags handling real work, see it live, and a live board", () => {
    const work = probe("The service is live and handling real work");
    expect(work.ok).toBe(false);
    expect(work.out).toMatch(/handling real work/);
    const demo = probe("See it&shy;live");
    expect(demo.ok).toBe(false);
    expect(demo.out).toMatch(/see it live/);
    const board = probe("A live&#8203;board, built from market rates");
    expect(board.ok).toBe(false);
    expect(board.out).toMatch(/live board/);
    expect(probe("Live rate board").ok).toBe(true);
    expect(probe("Every plan includes the live rate board.").ok).toBe(true);
  });

  it("allows an exact regulator deadline only on the compliance and FAQ pages", () => {
    const line = "SMR within 24 hours for terrorism financing. LCTR within 15 calendar days. SAR within 30 days. A worksheet within 3 business days.";
    expect(probe(line).ok).toBe(false);
    expect(probe(line, "web/index.html").ok).toBe(false);
    expect(probe(line, "web/compliance.html").ok).toBe(true);
    expect(probe(line, "web/faq.html").ok).toBe(true);
  });

  it("does not let a longer sentence borrow the SMR clause", () => {
    const line = "We file your SMR within 24 hours";
    expect(probe(line).ok).toBe(false);
    expect(probe(line, "web/compliance.html").ok).toBe(false);
    expect(probe(line, "web/faq.html").ok).toBe(false);
  });

  it("keeps the SMR clause only when it is the whole clause on the compliance and FAQ pages", () => {
    const clause = "SMR within 24 hours for terrorism financing";
    expect(probe(clause, "web/compliance.html").ok).toBe(true);
    expect(probe(clause, "web/faq.html").ok).toBe(true);
    expect(probe(clause, "web/index.html").ok).toBe(false);
    expect(probe("We file your SMR within 24 hours for terrorism financing", "web/compliance.html").ok).toBe(false);
    expect(probe("SMR within 24 hours, guaranteed", "web/compliance.html").ok).toBe(false);
  });

  it("flags 48-hour, less than an hour, overnight, always current, and plenty of shops", () => {
    expect(probe("a 48-hour setup").out).toMatch(/48-hour/);
    expect(probe("ready in less than an hour").out).toMatch(/less than an hour/);
    expect(probe("set up overnight").out).toMatch(/overnight/);
    expect(probe("the board is always current").out).toMatch(/always current/);
    expect(probe("plenty of shops run on it").out).toMatch(/plenty of shops/);
    expect(probe("24-hour rule").ok).toBe(true);
    expect(probe("not an hour with a calculator").ok).toBe(true);
  });

  it("flags a hyphen entity, a thin space, and a fullwidth dash", () => {
    expect(probe("same&hyphen;day setup").out).toMatch(/same-day/);
    expect(probe("live&thinsp;rates on the board").out).toMatch(/live rates/);
    expect(probe("real\uFF0Dtime rates").out).toMatch(/real-time/);
    expect(probe("a 48&dash;hour setup").out).toMatch(/48-hour/);
    expect(probe("ready within&ensp;2 hours").out).toMatch(/within N hours/);
    expect(probe("ready within&#8194;2 hours").out).toMatch(/within N hours/);
    expect(probe("ready within&emsp;2 hours").out).toMatch(/within N hours/);
    expect(probe("ready within&#8195;2 hours").out).toMatch(/within N hours/);
    expect(probe("ready within&hairsp;2 hours").out).toMatch(/within N hours/);
    expect(probe("ready within&#8202;2 hours").out).toMatch(/within N hours/);
  });

  it("flags live-rates in the body and in a meta description", () => {
    expect(probe("see the live-rates").out).toMatch(/live rates/);
    expect(probe("see the live&#8209;rates").out).toMatch(/live rates/);
    expect(probe('<meta name="description" content="live-rates">').out).toMatch(/live rates/);
    expect(probe('<meta name="description" content="live&#8209;rates">').out).toMatch(/live rates/);
  });

  it("flags a 2-hour setup, within the hour, next-day, reply today, and a moving board", () => {
    expect(probe("a 2-hour setup").out).toMatch(/N-hour/);
    expect(probe("within the hour").out).toMatch(/within the hour/);
    expect(probe("next-day answers").out).toMatch(/next-day/);
    expect(probe("We reply today").out).toMatch(/reply today/);
    expect(probe("live rate boards everywhere").out).toMatch(/live rate boards/);
    const moving = probe("Live rate board rates move as the market moves");
    expect(moving.ok).toBe(false);
    expect(moving.out).toMatch(/as the market moves/);
    expect(probe("Live rate board").ok).toBe(true);
    expect(probe("24-hour rule").ok).toBe(true);
  });

  it("allows only the exact 24-hour rule name, and flags the other hour shapes", () => {
    expect(probe("a 24-hour setup").ok).toBe(false);
    expect(probe("24-hour onboarding").ok).toBe(false);
    expect(probe("24-hour rule").ok).toBe(true);
    expect(probe("24-hour aggregation rule").ok).toBe(true);
    expect(probe("a 48 hour setup").out).toMatch(/N hour/);
    expect(probe("a 2 hour wait").out).toMatch(/N hour/);
    expect(probe("a two-hour wait").out).toMatch(/two-hour/);
    expect(probe("less than two hours").out).toMatch(/less than an hour/);
    expect(probe("set up over-night").out).toMatch(/overnight/);
    expect(probe("Replies today").out).toMatch(/replies today/);
    const borrowed = "SMR within 24 hours for terrorism financing, guaranteed.";
    expect(probe(borrowed, "web/compliance.html").ok).toBe(false);
    expect(probe(borrowed, "web/faq.html").ok).toBe(false);
    expect(probe("SMR within 24 hours for terrorism financing, otherwise 3 business days", "web/compliance.html").ok).toBe(true);
  });

  it("flags every second beside the Live rate board name", () => {
    expect(probe("Live rate board").ok).toBe(true);
    const line = probe("Live rate board, updated every second");
    expect(line.ok).toBe(false);
    expect(line.out).toMatch(/every second/);
  });

  it("flags an unquoted meta attribute", () => {
    const result = probe("<meta name=description content=live rates>");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/live rates/);
  });

  it("flags a tag inside a word", () => {
    const result = probe("li<b>ve rates</b> on the board");
    expect(result.ok).toBe(false);
    expect(result.out).toMatch(/live rates/);
  });

  it("does not let a later report name allow a deadline", () => {
    for (const line of ["Onboard within 2 hours, STR ready.", "in 2 hours (CTR included)"]) {
      expect(probe(line).ok).toBe(false);
      expect(probe(line, "web/compliance.html").ok).toBe(false);
      expect(probe(line, "web/faq.html").ok).toBe(false);
    }
  });

  it("allows the moment a deal is written and an untimed launch", () => {
    const result = probe("the second it happens. a second shop. an on-site launch week. We have not timed it.");
    expect(result.ok).toBe(true);
  });

  it("flags the false claims removed from the public pages", () => {
    const gap = [
      "the desk records what happened",
      "CBUAE rulebook",
      "Clients & KYC",
      "rulebook loads first",
    ].filter((claim) => probe(claim).ok);
    expect(gap, "checker still allows removed claims").toEqual([]);
    const removed = ["the desk records what happened", "CBUAE rulebook", "Clients & KYC", "rulebook loads first", "the desk tells you when that is", "A small walk-in exchange is not the same as a large one", "being able to show declines is exactly what a regulator expects", "The desk carries the rules with you", "same screens, different thresholds", "The nine things on the desk today", "the next nine will come the same way", "Only you and the staff you name", "We hold it as a custodian, not an owner", "the people you nominate", "the messages you send clients through the desk", "staff who need it to do their job and is logged", "without anyone managing it", "a five-year-old ticket", "Moving your recordkeeping is not a reportable event", "your public board, clients and your ledger anywhere", "standard formats your accountant and regulator already read", "a full export, not a locked door", "a shared view across them", "a phone hotspot keeps you trading through an outage", "maps your regulator's obligations", "Your registration decides which obligations load", "The same four steps run in every jurisdiction", "We read your licence", "Green badge, good for a year", "Deep file behind the badge for scrutiny", "Maintained with the desk", "Maintained to the CBUAE rulebook", "Kept in line with the AMLO", "others support analytics and can be declined", "mapped for nine more jurisdictions", "get a straight answer back", "an AI assistant that watches the numbers with you", "the copilot that watches your numbers", "get an answer, not a spreadsheet", "Spots patterns you would never have looked for", "A short daily read on how the desk is doing", "Service providers we rely on are Render, for hosting", "The database is Neon.", "Listed in the pack. A licence class is not tracked.", "Listed in the pack. A licence is not tracked.", "Due diligence at HK$120,000.", "occasional-transaction threshold", "AI assistant", "If you need everything at once, ask us.", "6-year records", "C&ED licensed", "PS Act class", "We rely on our contracts with these providers to require a level of protection", "retained for the statutory retention period that applies to your business"];
    for (const claim of removed) expect(probe(claim).ok, claim).toBe(false);
    expect(probe("The AI assistant is coming soon, not included yet.").ok).toBe(true); expect(probe("The AI assistant is not connected.").ok).toBe(true); expect(probe("The database is hosted by Neon [Neon region: to confirm].").ok).toBe(true); expect(probe("Sanctions screening is not connected either.").ok).toBe(true);
    const web = path.resolve(import.meta.dirname, "../../web");
    const faq = readFileSync(path.join(web, "faq.html"), "utf8");
    const home = readFileSync(path.join(web, "index.html"), "utf8");
    const compliance = readFileSync(path.join(web, "compliance.html"), "utf8");
    const legal = readFileSync(path.join(web, "legal.html"), "utf8");
    const singapore = compliance.slice(compliance.indexOf("country:'Singapore'"), compliance.indexOf("country:'Hong Kong'"));
    const hongKong = compliance.slice(compliance.indexOf("country:'Hong Kong'"));
    expect(faq).toContain("Outside Canada the desk is not live."); expect(faq).toContain("These dates are plans, not commitments."); expect(faq).not.toContain("nine things on the desk today"); expect(faq).not.toContain("as a custodian, not an owner"); expect(home).toContain("The AI assistant is coming soon, not included yet."); expect(home).not.toContain("mapped for nine more jurisdictions"); expect(home).not.toContain("'AI assistant'"); expect(compliance).toContain("No Hong Kong pack is built."); expect(compliance).toContain("Money changing CDD"); expect(compliance).not.toContain("good for a year"); expect(compliance).not.toContain("We read your licence"); expect(singapore).not.toContain("Listed in the pack"); expect(hongKong).not.toContain("Listed in the pack"); expect(hongKong).not.toContain("Due diligence at HK$120,000."); expect(faq).toContain("[Neon region: to confirm]"); expect(legal).toContain("[Neon region: to confirm]"); expect(legal).toContain("[Data processing terms with Render and Neon: to confirm]."); expect(home).toContain("It then files it against their name so a returned cheque is never a mystery."); expect(compliance).toContain("No Singapore pack is built."); expect(legal).toContain("The desk does not delete records on a schedule while your account is open."); expect(faq).not.toContain("If you need everything at once, ask us."); expect(home).toContain("HK$8,000 or more (Sch. 2, s.13 and s.3(1A))"); expect(home).toContain("5-year records"); expect(home).not.toContain("6-year records"); expect(home).not.toContain("PS Act class"); expect(home).toContain("spec:'Not tracked'"); expect(legal).toContain("When a visitor asks for a quote on a shop's public page, the desk stores their phone number, and their name if they give one."); expect(legal).toContain("We use the number only for that quote and its confirmation. We do not send marketing to it."); expect(legal).toContain("Cloudflare, to deliver and protect the website. It sees visitors' IP addresses and requests."); expect(legal).toContain("If texting is configured, the quote is sent to that number by text, or by WhatsApp when a WhatsApp sender is set."); expect(legal).not.toContain("Texting is not connected, so the desk does not send messages to your clients."); expect(faq).toContain("The desk gives you a worksheet to prepare a suspicious transaction report. It never sends it. A person at your business decides and files it with FINTRAC."); expect(faq).not.toContain("The desk does not draft or send a suspicious transaction report."); expect(faq).not.toContain("A shared view across several locations is not built yet."); expect(home).toContain("Worksheet only, you file it."); expect(home).not.toContain("Not drafted or sent"); expect(home).not.toContain("Clients & KYC"); expect(legal).not.toContain("messages you send clients through the desk"); expect(legal).not.toContain("support analytics and can be declined");
    expect(home).toContain("A quote can be texted to the number given, only for that quote, when texting is set up."); expect(home).not.toContain("Texting is not connected yet"); expect(faq).not.toContain("Texting is not connected yet"); expect(faq).toContain("If texting is not set up, no message is sent."); expect(faq).not.toContain("Can I text clients without giving out my number?"); expect(faq).toContain("Can my public page text a quote to a visitor?"); expect(home).not.toContain("ready for pickup"); expect(home).not.toContain("No message bubble."); expect(home).not.toContain("Your quote: 500 USD at 1.3712. Held for 30 minutes."); expect(home).not.toContain("text bubble"); expect(home).not.toContain(["site", "web", "2"].join("-")); expect(home).not.toContain(["gc", "web", "2"].join("-")); expect(probe("Held for 30 minutes.").ok).toBe(true); expect(probe("ready in 30 minutes").ok).toBe(false);
  }, 20000);

  it("keeps a message bubble and a texting picture out of the story", () => {
    const home = readFileSync(path.join(path.resolve(import.meta.dirname, "../../web"), "index.html"), "utf8");
    const story = home.slice(home.indexOf("storyDefs()"), home.indexOf("\n  state ="));
    const srcs = [...story.matchAll(/src:'([^']+)'/g)].map((m) => m[1]);
    expect(srcs).toEqual(["/web/assets/site-web-1.jpg", "/web/assets/site-web-3.jpg", "/web/assets/site-web-4.jpg", "/web/assets/site-web-5.jpg"]);
    expect(story).not.toMatch(/bubble|texting|THE QUOTE/i);
    expect([...story.matchAll(/caption:'([^']+)'/g)].map((m) => m[1])).toEqual(["They find you online.", "They walk in.", "Shows the code.", "Everyone\\u2019s a regular."]);
    expect([...story.matchAll(/kicker:'([^']+)'/g)].map((m) => JSON.parse(`"${m[1]}"`))).toEqual(["01 · THE WEBSITE", "02 · THE VISIT", "03 · THE CODE", "04 · THE DEAL"]);
    expect(home).toContain("const N = this.storyDefs().length");
    expect(home).toContain("(this.state.panel + dir + n) % n");
    expect(home).not.toMatch(/const N = \d/);
  });

  it("flags the quote sentence and the four claims only the page test caught", () => {
    const missed = [
      "Texting is not connected yet. The desk does not send a message.",
      "Texting is not connected, so the desk does not send messages to your clients.",
      "The desk does not draft or send a suspicious transaction report.",
      "A shared view across several locations is not built yet.",
      "Not drafted or sent", "Can I text clients without giving out my number?", "Your USD is ready for pickup.",
    ];
    expect(missed.filter((claim) => probe(claim).ok), "checker still allows these").toEqual([]);
  });

  it("keeps Worksheet only, you file it at 4.5 to 1 on the phone page", () => {
    const html = readFileSync(path.join(path.resolve(import.meta.dirname, "../../web"), "mobile.html"), "utf8");
    const token = html.match(/font-size: 10\.5px; color: var\(--([a-z]+)\)/)?.[1] ?? "";
    const fg = html.match(new RegExp(`--${token}:\\s*(#[0-9A-Fa-f]{6})`))?.[1] ?? "";
    const bg = html.match(/--panel:\s*(#[0-9A-Fa-f]{6})/)?.[1] ?? "";
    const lum = (hex: string) => [0, 1, 2].reduce((sum, n) => {
      const c = parseInt(hex.slice(1 + n * 2, 3 + n * 2), 16) / 255;
      const lin = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return sum + [0.2126, 0.7152, 0.0722][n]! * lin;
    }, 0);
    expect(fg && bg, `${token} ${fg} on ${bg}`).toBeTruthy();
    expect((Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the public rule label at 12px and 4.5 to 1", () => {
    const lum = (hex: string) => [0, 1, 2].reduce((sum, n) => {
      const c = parseInt(hex.slice(1 + n * 2, 3 + n * 2), 16) / 255;
      const lin = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return sum + [0.2126, 0.7152, 0.0722][n]! * lin;
    }, 0);
    const ratio = (fg: string, bg: string) => (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
    const root = path.resolve(import.meta.dirname, "../..");
    const rule = /\.cd-rule-meta\s*\{[^}]*font-size:\s*12px;[^}]*color:\s*var\(--mute\)/;
    const site = readFileSync(path.join(root, "design/site/CurrencyDesk Site.dc.html"), "utf8");
    const complianceSrc = readFileSync(path.join(root, "design/site/CurrencyDesk Compliance.dc.html"), "utf8");
    expect(site).toMatch(rule);
    expect(complianceSrc).toMatch(rule);
    const mute = site.match(/--mute:\s*(#[0-9A-Fa-f]{6})/)?.[1] ?? "";
    const complianceMute = complianceSrc.match(/--mute:\s*(#[0-9A-Fa-f]{6})/)?.[1] ?? "";
    expect(mute).toBe(complianceMute);
    expect(ratio(mute, "#FFFFFF"), `${mute} on the white card`).toBeGreaterThanOrEqual(4.5);
    expect(site).not.toMatch(/prefers-color-scheme/);
    expect(complianceSrc).not.toMatch(/prefers-color-scheme/);
    const home = readFileSync(path.join(root, "web/index.html"), "utf8");
    const compliance = readFileSync(path.join(root, "web/compliance.html"), "utf8");
    const faq = readFileSync(path.join(root, "web/faq.html"), "utf8");
    expect(home).toContain('class="cd-rule-meta"');
    expect(compliance).toContain('class="cd-rule-meta"');
    expect(home).not.toContain("font-size:10px;color:var(--mute)");
    expect(compliance).not.toContain("font-size: 9.5px; letter-spacing: 0.07em; text-transform: uppercase; color: var(--faint);");
    expect(compliance).toContain('class="cd-rule-meta" style="letter-spacing: 0.07em; text-transform: uppercase;"');
    expect(compliance).toContain("font-size: 14px; font-weight: 600;");
    expect(faq).not.toContain("cd-rule-meta");
    expect(faq).toContain('font-size: 9.5px; letter-spacing: 0.16em; text-transform: uppercase; color: var(--faint); margin-top: 4px;">Answers');
  });

  it("keeps a one-row pill clear of the 44px watermark", () => {
    const src = readFileSync(path.resolve(import.meta.dirname, "../../design/site/CurrencyDesk Site.dc.html"), "utf8");
    const pad = Number(src.match(/padding-right:' \+ \(tall \? '12' : '(\d+)'\)/)?.[1]);
    const icon = Number(src.match(/bigIcon: this\.ic\(ico, tall \? 76 : (\d+)/)?.[1]);
    expect(pad, "flat row does not reserve a side for the watermark").toBeGreaterThanOrEqual(icon + 16);
  });
});
