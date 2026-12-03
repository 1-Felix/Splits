// test_progress_season.mjs — /progress reads the season, not the raw plan
// (season-cockpit D4/D7). Three instances, one browser clock:
//   A  no race, an empty block, thin series  → no goal anywhere, no trajectory
//      card (absent, not empty), VO₂/cadence/insight charts COLLECTING instead
//      of a flat line, the moved sections render, and no NaN/null/undefined;
//   B  a race set, a trajectory with a goal  → the trajectory card and the
//      goal rule on the pace chart appear;
//   C  a race set, a trajectory with NO goal (goalSec null) → the card shows
//      the projections without a goal rule.
import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = dirname(fileURLToPath(import.meta.url));
const OFF = Number(process.env.SPLITS_TEST_PORT_OFFSET) || 0;  // offset: parallel worktrees
const PORTS = { A: 8176 + OFF, B: 8177 + OFF, C: 8178 + OFF };
const TODAY = "2026-12-02";

const weekly = [
  { week: "2026-W44", riegelSec: 8200, garminSec: 7300, anchorId: 777 },
  { week: "2026-W45", riegelSec: null, garminSec: 7280 },
  { week: "2026-W46", riegelSec: 8100, garminSec: 7250, anchorId: 778 },
  { week: "2026-W47", riegelSec: 8068, garminSec: 7230, anchorId: 778 },
];
const base = () => ({
  today: TODAY,
  profile: { name: "Testa", maxHR: 199 },
  hrZones: [
    { z: 1, label: "Recovery", min: 30, lo: 126, hi: 140 }, { z: 2, label: "Endurance", min: 60, lo: 140, hi: 155 },
    { z: 3, label: "Tempo", min: 20, lo: 155, hi: 170 }, { z: 4, label: "Threshold", min: 5, lo: 170, hi: 184 },
    { z: 5, label: "VO2 max", min: 0, lo: 184, hi: 199 },
  ],
  predictions: { halfNow: "2:31:48", trend: "" },
  recentRuns: [],
  history: {
    vo2maxStartMonth: "2026-06",
    // thin: three Garmin months after a young account's leading nulls
    vo2max: [null, null, null, null, 43, 43, 43],
    paceSecPerKm: [470, 455, 450, 452, 447, 447, 447],
    cadenceSpm: [null, null, null, null, 151, 151, 151],
    weeklyKm: Array.from({ length: 26 }, (_, i) => (i % 4 === 0 ? 0 : 8 + (i % 5))),
    ctl: Array.from({ length: 26 }, (_, i) => 5 + i * 0.3),
    atl: Array.from({ length: 26 }, (_, i) => 4 + (i % 6)),
    // one 2.2 h night: a suspect reading (an unworn watch), not a sleep
    sleep: Array.from({ length: 14 }, (_, i) => ({ hours: i === 13 ? 2.2 : 7 + (i % 3) * 0.4, hrv: 80 + (i % 5) })),
  },
  heatmapKm: Array.from({ length: 365 }, (_, i) => (i % 3 === 0 ? 6.5 : 0)),
  insights: {
    metricsVersion: 2,
    efficiency: { refHrBand: [125, 145], monthly: [
      { month: "2026-09", paceSecPerKm: 480, inBandMin: 25 },
      { month: "2026-10", paceSecPerKm: 471, inBandMin: 14 },
      { month: "2026-11", paceSecPerKm: 466, inBandMin: 54 }] },
    cadence: { refPaceBand: [420, 480], monthly: [{ month: "2026-10", spm: 160, inBandMin: 30 }] },
    recordsFeed: [],
    bestEfforts: { allTime: { fiveK: { sec: 1731, date: "2026-10-05", activityId: 5 } }, last90d: {}, byYear: {} },
    trajectory: { goalSec: 8999, weekly },
    yoy: {},
  },
  blockLens: { current: null, past: [] },
});

const RACE = { name: "Côte Half", date: "2027-04-25", distanceKm: 21.1, goalTime: "2:29:59", goalPaceSecPerKm: 427 };
const noGoal = base();
noGoal.insights.trajectory.goalSec = null;
const INSTANCES = {
  A: { garmin: base(), plan: { race: null, block: [] } },
  B: { garmin: base(), plan: { race: RACE, block: [] } },
  C: { garmin: noGoal, plan: { race: RACE, block: [] } },
};

function startServer(port, dataDir) {
  const child = spawn(process.execPath, ["serve.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SYNC_ON_BOOT: "off", SYNC_AT: "off", SPLITS_DATA_DIR: dataDir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  child.errRef = () => err;
  return child;
}
async function waitReady(port, errRef) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`http://localhost:${port}/api/status`); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server not ready\n" + errRef());
}

const dirs = {}, servers = {};
for (const [k, inst] of Object.entries(INSTANCES)) {
  dirs[k] = await mkdtemp(join(tmpdir(), "splits-progseason-"));
  await writeFile(join(dirs[k], "garmin-data.js"), `export const garminData = ${JSON.stringify(inst.garmin, null, 1)};\n`);
  await writeFile(join(dirs[k], "plan-data.js"), `export const planData = ${JSON.stringify(inst.plan, null, 1)};\n`);
  servers[k] = startServer(PORTS[k], dirs[k]);
}

let browser;
let failed = false;
let step = "boot";
try {
  for (const k of Object.keys(INSTANCES)) await waitReady(PORTS[k], servers[k].errRef);
  browser = await chromium.launch();

  const open = async (k, viewport) => {
    const ctx = await browser.newContext({ viewport, isMobile: viewport.width < 700, hasTouch: viewport.width < 700 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
    await page.clock.install({ time: new Date(`${TODAY}T08:00:00`) });
    await page.goto(`http://localhost:${PORTS[k]}/progress`, { waitUntil: "domcontentloaded" });
    // the engine modules AND season.js have resolved once a chart svg exists
    await page.waitForFunction(() => document.querySelector("#sec-charts svg.chart-svg")
      && document.body.innerText.includes("Training load"), null, { timeout: 20000 });
    await page.clock.runFor(1500);
    return { ctx, page, errors };
  };

  // ── A: open season, empty block, thin series ──────────────────────────────
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    step = `A open season @${viewport.width}`;
    const { ctx, page, errors } = await open("A", viewport);
    const r = await page.evaluate(() => {
      const t = document.body.innerText;
      const charts = document.querySelector("#sec-charts");
      const sc = document.querySelector(".app-root") || document.documentElement;
      return {
        bad: (t.match(/\bNaN\b|\bundefined\b|\bnull\b/g) || []),
        traj: !!document.querySelector("#sec-traj"),
        raceHead: [...document.querySelectorAll(".section-head h2")].map((h) => h.textContent.trim()),
        goalInCharts: /goal/i.test(charts.innerText),
        collecting: [...document.querySelectorAll(".chart-collecting")].map((e) => e.getAttribute("aria-label")),
        heat: !!document.querySelector("#sec-heat svg"),
        zones: document.querySelectorAll("#card-zones .zone-row").length,
        body: (document.querySelector("#sec-body") || {}).innerText || "",
        block: !!document.querySelector("#block-section"),
        scrollW: Math.max(document.documentElement.scrollWidth, sc.scrollWidth),
        vw: document.documentElement.clientWidth,
      };
    });
    assert.deepStrictEqual(r.bad, [], "no NaN/null/undefined text on an open-season page");
    assert.ok(!r.traj && !r.raceHead.includes("Race"), "no race → no trajectory card and no Race heading (absent, not empty)");
    assert.ok(!r.goalInCharts, "no race → no goal rule and no goal words on the fitness charts");
    assert.ok(r.collecting.includes("VO₂ max: collecting data, 3 of 4 months"), "thin VO₂ max collects: " + JSON.stringify(r.collecting));
    assert.ok(r.collecting.includes("Cadence: collecting data, 3 of 4 months"), "thin cadence collects");
    assert.ok(r.collecting.some((l) => /^Pace at reference HR: collecting data, 2 of 3 months/.test(l)),
      "pace @ HR counts only confident months (25 and 54 min; 14 min is below the floor)");
    assert.ok(r.collecting.some((l) => /^Cadence at reference pace: collecting data, 1 of 3 months/.test(l)), "cadence @ pace collects");
    assert.ok(!r.heat, "the year grid lives on the cockpit, not here");
    assert.strictEqual(r.zones, 5, "the five HR-zone rows moved here");
    assert.ok(r.body.includes("Sleep") && r.body.includes("HRV overnight"), "sleep and HRV sit together as recovery");
    assert.ok(r.body.includes("1 suspect"), "the 2.2 h night is called suspect: " + r.body.slice(0, 120));
    assert.ok(r.body.includes("7.4"), "the suspect night stays out of the sleep average (7.0 with it)");
    assert.ok(!r.block, "an empty block lens renders no block section");
    assert.ok(r.scrollW <= r.vw + 1, `no horizontal overflow (${r.scrollW} > ${r.vw})`);
    assert.deepStrictEqual(errors, [], "no console errors: " + JSON.stringify(errors));
    await ctx.close();
  }

  // ── B: a race with a goal → trajectory card + goal rule ───────────────────
  step = "B race set";
  {
    const { ctx, page, errors } = await open("B", { width: 1440, height: 900 });
    await page.waitForFunction(() => !!document.querySelector("#sec-traj svg"), null, { timeout: 10000 });
    const r = await page.evaluate(() => ({
      traj: document.querySelector("#sec-traj").innerText,
      head: [...document.querySelectorAll(".section-head")].find((h) => h.querySelector("h2").textContent.trim() === "Race"),
      charts: document.querySelector("#sec-charts").innerText,
    }));
    assert.ok(r.head, "the Race section heads the page while a race is set");
    assert.ok(r.traj.includes("goal 2:29:59"), "the trajectory names its goal");
    assert.ok(r.charts.includes("goal 7:07"), "the pace chart carries the goal rule while a race is set");
    assert.deepStrictEqual(errors, [], "no console errors: " + JSON.stringify(errors));
    await ctx.close();
  }

  // ── C: a race but no goal time on the trajectory → no goal rule, no hole ──
  step = "C trajectory without a goal";
  {
    const { ctx, page, errors } = await open("C", { width: 1440, height: 900 });
    await page.waitForFunction(() => !!document.querySelector("#sec-traj svg"), null, { timeout: 10000 });
    const t = await page.evaluate(() => document.querySelector("#sec-traj").innerText);
    assert.ok(!/goal/i.test(t), "a null goalSec draws no goal rule and no goal words: " + t);
    assert.ok(!/\bNaN\b|\bnull\b|\bundefined\b/.test(t), "and no hole text");
    assert.deepStrictEqual(errors, [], "no console errors: " + JSON.stringify(errors));
    await ctx.close();
  }

  console.log("ALL PASS");
} catch (e) {
  failed = true;
  console.error(`FAIL at step '${step}': ${e.message}`);
} finally {
  if (browser) await browser.close();
  for (const s of Object.values(servers)) s.kill();
  for (const d of Object.values(dirs)) await rm(d, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
