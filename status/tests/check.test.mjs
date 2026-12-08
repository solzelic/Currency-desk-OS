/* The status check's arithmetic: what one answer means, and how a round of
   answers changes the summary the status page reads. No network. */
import test from "node:test";
import assert from "node:assert/strict";
import { applyCheck, classify, emptySummary, overall, KEEP_DAYS } from "../check.mjs";

const targets = {
  slowMs: 4000,
  components: [
    { id: "api", path: "/api/health", expect: { status: 200, json: { ok: true } } },
    { id: "website", path: "/", expect: { status: 200, text: "CurrencyDesk" } },
    { id: "database", path: "/api/status", expect: { status: 200, jsonPath: "components.database", equals: "up" }, missingIs: "unknown" },
  ],
};
const [api, website, database] = targets.components;
const up = { state: "up", why: "", ms: 120 };
const down = { state: "down", why: "HTTP 503", ms: 90 };
const at = (minute) => new Date(Date.UTC(2026, 11, 8, 10, minute)).toISOString();

test("a good answer is up, and a late one is slow", () => {
  assert.equal(classify(api, { status: 200, body: '{"ok":true}', ms: 150 }, 4000).state, "up");
  assert.equal(classify(api, { status: 200, body: '{"ok":true}', ms: 4500 }, 4000).state, "slow");
});

test("a wrong status, a wrong body, or no answer is down", () => {
  assert.equal(classify(api, { status: 503, body: "", ms: 80 }, 4000).state, "down");
  assert.equal(classify(api, { status: 200, body: '{"ok":false}', ms: 80 }, 4000).state, "down");
  assert.equal(classify(api, { status: 200, body: "<html>", ms: 80 }, 4000).state, "down");
  assert.equal(classify(website, { status: 200, body: "<title>Something else</title>", ms: 80 }, 4000).state, "down");
  assert.equal(classify(api, { error: "ECONNREFUSED", ms: 10 }, 4000).state, "down");
});

test("a component the live version does not report yet is unknown, not down", () => {
  assert.equal(classify(database, { status: 404, body: "", ms: 60 }, 4000).state, "unknown");
  assert.equal(classify(database, { status: 200, body: '{"components":{}}', ms: 60 }, 4000).state, "unknown");
  assert.equal(classify(database, { status: 200, body: '{"components":{"database":"up"}}', ms: 60 }, 4000).state, "up");
  assert.equal(classify(database, { status: 200, body: '{"components":{"database":"unknown"}}', ms: 60 }, 4000).state, "unknown");
  assert.equal(classify(database, { status: 200, body: '{"components":{"database":"down"}}', ms: 60 }, 4000).state, "down");
  assert.equal(classify(database, { status: 200, body: '{"components":{"database":"stale"}}', ms: 60 }, 4000).state, "slow");
});

test("one failed check is counted against the day but opens no incident", () => {
  let s = applyCheck(emptySummary(), at(0), targets, { api: up, website: up });
  s = applyCheck(s, at(5), targets, { api: down, website: up });
  assert.equal(s.components.api.status, "up");
  assert.equal(s.days["2026-12-08"].api.fail, 1);
  assert.equal(s.incidents.length, 0);
  s = applyCheck(s, at(10), targets, { api: up, website: up });
  assert.equal(s.components.api.fails, 0);
  assert.equal(s.incidents.length, 0);
});

test("two failed checks in a row open an incident that starts at the first, and a good check closes it", () => {
  let s = applyCheck(emptySummary(), at(0), targets, { api: up, website: up });
  s = applyCheck(s, at(5), targets, { api: down, website: up });
  s = applyCheck(s, at(10), targets, { api: down, website: up });
  assert.equal(s.components.api.status, "down");
  assert.equal(s.incidents.length, 1);
  assert.equal(s.incidents[0].start, at(5));
  assert.equal(s.incidents[0].end, null);
  s = applyCheck(s, at(15), targets, { api: down, website: up });
  assert.equal(s.incidents.length, 1, "still the same incident");
  assert.equal(s.incidents[0].failedChecks, 3);
  s = applyCheck(s, at(20), targets, { api: up, website: up });
  assert.equal(s.components.api.status, "up");
  assert.equal(s.incidents[0].end, at(20));
});

test("the one sentence for the whole service", () => {
  let s = applyCheck(emptySummary(), at(0), targets, { api: up, website: up, database: { state: "unknown", why: "", ms: 50 } });
  assert.equal(overall(s, targets), "up", "an unknown component is left out");
  s = applyCheck(s, at(5), targets, { api: up, website: { state: "slow", why: "", ms: 5000 } });
  assert.equal(overall(s, targets), "degraded");
  s = applyCheck(s, at(10), targets, { api: up, website: down });
  s = applyCheck(s, at(15), targets, { api: up, website: down });
  assert.equal(overall(s, targets), "partial");
  s = applyCheck(s, at(20), targets, { api: down, website: down });
  s = applyCheck(s, at(25), targets, { api: down, website: down });
  assert.equal(overall(s, targets), "down");
  assert.equal(overall(emptySummary(), targets), "unknown");
});

test("days older than the window are forgotten, and so is a component no longer checked", () => {
  const old = new Date(Date.parse(at(0)) - (KEEP_DAYS + 2) * 86400000).toISOString();
  let s = applyCheck(emptySummary(), old, { ...targets, components: [...targets.components, { id: "gone", path: "/x", expect: { status: 200 } }] }, { api: up, gone: up });
  assert.ok(s.days[old.slice(0, 10)]);
  assert.ok(s.components.gone);
  s = applyCheck(s, at(0), targets, { api: up });
  assert.equal(s.days[old.slice(0, 10)], undefined);
  assert.equal(s.components.gone, undefined);
});

test("the summary given in is not changed", () => {
  const first = applyCheck(emptySummary(), at(0), targets, { api: up });
  const copy = JSON.stringify(first);
  applyCheck(first, at(5), targets, { api: down });
  assert.equal(JSON.stringify(first), copy);
});
