#!/usr/bin/env node
/* ============================================================
   The status check.

   Run by .github/workflows/status.yml every five minutes, on GitHub's
   machines. That is the point of it: it asks from outside our own
   server, so the status page can say the desk is down when the desk
   cannot say anything at all.

   It asks each address in targets.json once (and once more after a
   failure, so one dropped connection is not an outage), then folds the
   answers into summary.json, the single file the status page reads.

   No dependencies. Node 20 or later.

   Usage:  node status/check.mjs <data-dir>
   ============================================================ */
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

export const KEEP_DAYS = 90;
export const KEEP_LATENCY = 288;      // one day of five-minute checks
export const KEEP_INCIDENTS = 60;
/* A component is called down after two failed checks in a row. One
   failure on its own is counted against the day but opens no incident. */
export const FAILS_TO_OPEN = 2;

export const dayOf = (iso) => iso.slice(0, 10);

/* What one answer means: "up", "slow", "down" or "unknown". */
export function classify(component, answer, slowMs) {
  const want = component.expect ?? {};
  if (answer.error) return { state: "down", why: answer.error };
  if (component.missingIs && answer.status === 404) return { state: component.missingIs, why: "not reported by this version" };
  if (want.status !== undefined && answer.status !== want.status) return { state: "down", why: `HTTP ${answer.status}` };
  if (want.text !== undefined && !(answer.body ?? "").includes(want.text)) return { state: "down", why: "page did not contain what it should" };
  if (want.json !== undefined || want.jsonPath !== undefined) {
    let parsed;
    try { parsed = JSON.parse(answer.body ?? ""); } catch { return { state: "down", why: "answer was not JSON" }; }
    for (const [key, value] of Object.entries(want.json ?? {})) {
      if (parsed?.[key] !== value) return { state: "down", why: `${key} was not ${JSON.stringify(value)}` };
    }
    if (want.jsonPath !== undefined) {
      const found = want.jsonPath.split(".").reduce((at, key) => (at == null ? undefined : at[key]), parsed);
      if (found === undefined) return { state: component.missingIs ?? "down", why: `${want.jsonPath} not reported` };
      /* The server says so itself when it has seen nothing yet. */
      if (found === "unknown") return { state: "unknown", why: `${want.jsonPath} not known yet` };
      if (found === "degraded" || found === "stale") return { state: "slow", why: `${want.jsonPath} is ${found}` };
      if (found !== want.equals) return { state: "down", why: `${want.jsonPath} is ${String(found).slice(0, 40)}` };
    }
  }
  if (answer.ms > slowMs) return { state: "slow", why: `answered in ${answer.ms} ms` };
  return { state: "up", why: "" };
}

export function emptySummary() {
  return { v: 1, updated: null, interval: 300, components: {}, days: {}, latency: {}, incidents: [] };
}

/* Fold one round of results into the summary. Pure: no clock, no network.
   `results` is { [componentId]: { state, why, ms } }. */
export function applyCheck(summary, nowIso, targets, results) {
  const next = structuredClone(summary ?? emptySummary());
  next.updated = nowIso;
  const day = dayOf(nowIso);
  next.days[day] ??= {};
  const known = new Set(targets.components.map((c) => c.id));

  for (const component of targets.components) {
    const result = results[component.id];
    if (!result) continue;
    const tally = (next.days[day][component.id] ??= { ok: 0, slow: 0, fail: 0, unknown: 0 });
    tally[result.state === "up" ? "ok" : result.state === "down" ? "fail" : result.state] += 1;

    const before = next.components[component.id] ?? { status: "unknown", since: nowIso, fails: 0 };
    const fails = result.state === "down" ? before.fails + 1 : 0;
    /* Up, slow and unknown are taken at once. Down waits for the second
       failure in a row, and until then the component keeps what it had. */
    let status = result.state === "slow" ? "degraded" : result.state;
    if (result.state === "down" && fails < FAILS_TO_OPEN) status = before.status === "unknown" ? "up" : before.status;
    /* When the failures began, kept so an incident starts at the first
       failed check, not at the second one that confirmed it. */
    const failSince = fails === 0 ? null : (before.failSince ?? nowIso);
    next.components[component.id] = {
      status,
      since: status === before.status ? before.since : nowIso,
      fails,
      failSince,
      ms: result.ms ?? null,
      why: result.state === "up" ? "" : result.why,
    };

    if (typeof result.ms === "number" && result.state !== "unknown") {
      const samples = (next.latency[component.id] ??= []);
      samples.push([Math.floor(Date.parse(nowIso) / 60000), result.ms]);
      if (samples.length > KEEP_LATENCY) samples.splice(0, samples.length - KEEP_LATENCY);
    }

    const open = next.incidents.find((i) => i.component === component.id && i.end === null);
    if (status === "down" && before.status !== "down" && !open) {
      next.incidents.unshift({
        id: `${component.id}-${nowIso.replace(/[-:]/g, "").slice(0, 13)}`,
        component: component.id,
        start: failSince ?? nowIso,
        end: null,
        failedChecks: fails,
        lastError: result.why,
      });
    } else if (open && result.state === "down") {
      open.failedChecks += 1;
      open.lastError = result.why;
    } else if (open && result.state !== "down") {
      open.end = nowIso;
    }
  }

  /* Forget what is too old, and anything about a component no longer checked. */
  const cutoff = dayOf(new Date(Date.parse(nowIso) - KEEP_DAYS * 86400000).toISOString());
  for (const key of Object.keys(next.days)) if (key < cutoff) delete next.days[key];
  for (const id of Object.keys(next.components)) if (!known.has(id)) delete next.components[id];
  for (const id of Object.keys(next.latency)) if (!known.has(id)) delete next.latency[id];
  next.incidents = next.incidents.slice(0, KEEP_INCIDENTS);
  return next;
}

/* One sentence for the whole service. "unknown" components are left out. */
export function overall(summary, targets) {
  const states = targets.components.map((c) => summary.components[c.id]?.status ?? "unknown").filter((s) => s !== "unknown");
  if (states.length === 0) return "unknown";
  if (summary.components.api?.status === "down" || states.every((s) => s === "down")) return "down";
  if (states.includes("down")) return "partial";
  if (states.includes("degraded")) return "degraded";
  return "up";
}

async function ask(url, timeoutMs) {
  const started = Date.now();
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
      headers: { "user-agent": "CurrencyDesk-status-check (+https://www.currencydeskos.com)", accept: "text/html,application/json" },
    });
    const body = (await response.text()).slice(0, 200000);
    return { status: response.status, body, ms: Date.now() - started };
  } catch (cause) {
    const name = cause?.name === "TimeoutError" ? `no answer in ${timeoutMs} ms` : (cause?.cause?.code ?? cause?.message ?? "could not connect");
    return { error: String(name).slice(0, 80), ms: Date.now() - started };
  }
}

async function main() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const dataDir = process.argv[2];
  if (!dataDir) { console.error("usage: node status/check.mjs <data-dir>"); process.exit(2); }
  const targets = JSON.parse(await readFile(path.join(here, "targets.json"), "utf8"));
  const file = path.join(dataDir, "summary.json");
  let summary;
  try { summary = JSON.parse(await readFile(file, "utf8")); } catch { summary = emptySummary(); }

  /* Two components may read the same address. Ask each address once. */
  const answers = new Map();
  for (const component of targets.components) {
    const url = targets.site + component.path;
    if (!answers.has(url)) {
      let answer = await ask(url, targets.timeoutMs);
      if (classify(component, answer, targets.slowMs).state === "down") {
        await new Promise((done) => setTimeout(done, 3000));
        answer = await ask(url, targets.timeoutMs);
      }
      answers.set(url, answer);
    }
  }
  const results = {};
  for (const component of targets.components) {
    const answer = answers.get(targets.site + component.path);
    results[component.id] = { ...classify(component, answer, targets.slowMs), ms: answer.ms };
    console.log(`${component.id.padEnd(11)} ${results[component.id].state.padEnd(8)} ${String(answer.ms).padStart(5)} ms  ${results[component.id].why}`);
  }

  const next = applyCheck(summary, new Date().toISOString(), targets, results);
  next.overall = overall(next, targets);
  next.names = Object.fromEntries(targets.components.map((c) => [c.id, { name: c.name, group: c.group, about: c.about }]));
  next.order = targets.components.map((c) => c.id);
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, JSON.stringify(next) + "\n");
  console.log(`overall: ${next.overall}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
