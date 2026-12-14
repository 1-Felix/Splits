// test_activity_page.mjs — the /activity/:id page end to end (activity-detail).
//
// Boots serve.mjs over a fixture archive of sessions (strength with and
// without exercises, an indoor ride with power, an outdoor ride with a map, an
// elliptical, an unknown type with an unknown stream, a treadmill run and a
// session not yet distilled) and drives a real browser.
import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { chromium } from "playwright";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = 8198 + (Number(process.env.SPLITS_TEST_PORT_OFFSET) || 0);  // offset: parallel worktrees
const B = "http://localhost:" + PORT;

const seq = (n, f) => Array.from({ length: n }, (_, i) => f(i));
const N = 300;
const T = seq(N, (i) => i * 10);

// the outdoor ride reuses test_run_page's GPS track and its stored map rect
// (compute_tile_rect's real output for these coordinates: z16, 3×3 tiles)
const GPS = {
  t: T, d: seq(N, (i) => Math.round(i * 40.1)),
  hr: seq(N, (i) => 112 + Math.round(8 * Math.sin(i / 30))),
  v: seq(N, (i) => +(4 + 0.6 * Math.sin(i / 20)).toFixed(2)),
  elev: seq(N, (i) => +(420 + 15 * Math.sin(i / 60)).toFixed(1)),
  lat: seq(N, (i) => +(47.37 + 0.004 * Math.sin(i / 45)).toFixed(5)),
  lon: seq(N, (i) => +(8.53 + 0.006 * (i / N)).toFixed(5)),
};

const DOCS = {
  901: { kind: "session", cockpitKind: "strength", durationS: 2940, avgHr: 101, maxHr: 140, kcal: 239,
    restKcal: 80, teAerobic: 0.7, zoneMin: [7, 0, 0, 0, 0], underZ1Min: 42, sets: 18, reps: 162,
    zoneLo: [115, 142, 158, 168, 177],
    sweatMl: 450, exercises: [
      { category: "HIP_RAISE", subCategory: "BARBELL_HIP_THRUST_WITH_BENCH", sets: 1, reps: 10 },
      { category: "UNKNOWN", sets: 3, reps: 60 }] },
  902: { kind: "session", cockpitKind: "strength", durationS: 1800, avgHr: 95, sets: 12, reps: 96 },
  // a trainer reports distance too (the real rides do): power must still lead
  903: { kind: "session", cockpitKind: "cross", durationS: 3600, avgHr: 138, maxHr: 170, kcal: 667,
    distanceM: 22693, avgSpeed: 7.03,
    powerAvg: 180, powerNorm: 196, powerMax: 610, teAerobic: 3.7, teAnaerobic: 2.1, teLabel: "TEMPO",
    load: 164.8, zoneMin: [4, 12, 27, 7, 1], underZ1Min: 9,
    powerCurve: [[1, 520], [5, 410], [60, 300], [300, 240], [1200, 200]], powerZoneMin: [2, 20, 15, 5, 0] },
  904: { kind: "session", cockpitKind: "cross", durationS: 3000, avgHr: 115, distanceM: 12030,
    avgSpeed: 4.01, elevGain: 37, zoneMin: [8, 1, 0, 0, 0], underZ1Min: 41, powerZoneMin: [30, 12, 0, 0, 0] },
  905: { kind: "session", cockpitKind: "other", durationS: 2700, avgHr: 155, maxHr: 177, kcal: 547,
    teAerobic: 4.6, teAnaerobic: 1.0, load: 119, zoneMin: [0, 3, 24, 18, 0], underZ1Min: 0, stepsAvg: 140 },
  906: { kind: "session", durationS: 1200, avgHr: 90, more: { fooCount: 7 } },
  // no strap: no heart rate at all; power zones recorded but no power curve
  908: { kind: "session", cockpitKind: "cross", durationS: 3240, powerAvg: 130, powerNorm: 140, kcal: 507,
    distanceM: 22693, powerZoneMin: [57, 0, 0, 0, 0] },
};
const STREAMS = {
  901: { t: T, hr: seq(N, (i) => 95 + Math.round(30 * Math.sin(i / 12))) },
  903: { t: T, d: seq(N, () => 0), hr: seq(N, (i) => 130 + (i % 20)), pwr: seq(N, (i) => 150 + (i % 60)),
    bcad: seq(N, (i) => 85 + (i % 7)) },
  904: GPS,
  905: { t: T, hr: seq(N, (i) => 150 + (i % 12)), cad: seq(N, (i) => 138 + (i % 5)),
    bb: seq(N, (i) => (i < 5 ? null : 62 - Math.floor(i / 12))), kcal: seq(N, (i) => +(11 + (i % 3) / 10).toFixed(1)) },
  906: { t: T, hr: seq(N, () => 90), extra: { directFooBar: seq(N, (i) => i % 9) } },
  908: { t: T, hr: seq(N, () => 0), pwr: seq(N, (i) => 120 + (i % 20)), res: seq(N, () => 0) },
};

function makeArchive(dir) {
  const db = new DatabaseSync(join(dir, "activity-archive.db"));
  db.exec(`CREATE TABLE activities (
    activity_id INTEGER PRIMARY KEY, start_time_local TEXT NOT NULL, type_key TEXT,
    name TEXT, distance_m REAL, duration_s REAL, avg_hr INTEGER, max_hr INTEGER,
    avg_cadence REAL, elevation_gain_m REAL, summary_json TEXT NOT NULL,
    detail_json TEXT, detail_fetched_at TEXT, first_seen_at TEXT NOT NULL,
    updated_at TEXT NOT NULL, detail_distilled_json TEXT, detail_streams_json TEXT)`);
  const ins = db.prepare(`INSERT INTO activities (activity_id, start_time_local, type_key, name,
      distance_m, duration_s, avg_hr, max_hr, summary_json, detail_json, first_seen_at, updated_at,
      detail_distilled_json, detail_streams_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}', '{}', 'x', 'x', ?, ?)`);
  const row = (id, start, type, name, dist, dur, hr, max) => ins.run(id, start, type, name, dist, dur, hr, max,
    DOCS[id] ? JSON.stringify(DOCS[id]) : null, STREAMS[id] ? JSON.stringify(STREAMS[id]) : null);
  row(901, "2026-12-11 14:42:00", "strength_training", "Training 🙂", null, 2940, 101, 140);
  row(902, "2026-12-10 18:00:00", "strength_training", "Workout", null, 1800, 95, 120);
  row(903, "2026-12-09 19:00:00", "indoor_cycling", "Indoor Cycling", null, 3600, 138, 170);
  row(904, "2026-07-12 10:42:00", "cycling", "Stuttgart Radfahren", 12030, 3000, 115, 142);
  row(905, "2026-12-11 16:38:00", "elliptical", "Elliptical", null, 2700, 155, 177);
  row(906, "2026-12-08 12:00:00", "other", "Something new", null, 1200, 90, 100);
  row(907, "2026-12-07 07:00:00", "treadmill_running", "Belt Miles", 6000, 2100, 151, 160);
  row(908, "2026-09-18 07:04:00", "indoor_cycling", "Indoor-Radfahren", 22693, 3240, null, null);
  row(910, "2026-12-06 18:00:00", "strength_training", "Gym", null, 3300, 104, 133);
  db.exec(`CREATE TABLE map_tiles (
    z INTEGER NOT NULL, x INTEGER NOT NULL, y INTEGER NOT NULL,
    png BLOB NOT NULL, fetched_at TEXT NOT NULL, PRIMARY KEY (z, x, y))`);
  db.exec(`CREATE TABLE activity_maps (
    activity_id INTEGER PRIMARY KEY, z INTEGER NOT NULL,
    x0 INTEGER NOT NULL, y0 INTEGER NOT NULL, x1 INTEGER NOT NULL, y1 INTEGER NOT NULL,
    crop_x REAL NOT NULL, crop_y REAL NOT NULL, crop_size REAL NOT NULL, updated_at TEXT NOT NULL)`);
  db.prepare(`INSERT INTO activity_maps VALUES (904, 16, 34320, 22950, 34322, 22952,
    8785955.1, 5875295.98, 638.57, 'x')`).run();
  const PNG1 = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64");
  const tins = db.prepare("INSERT INTO map_tiles (z, x, y, png, fetched_at) VALUES (?, ?, ?, ?, 'x')");
  for (let x = 34320; x <= 34322; x++) for (let y = 22950; y <= 22952; y++) tins.run(16, x, y, PNG1);
  db.exec(`CREATE TABLE daily_wellness (
    date TEXT PRIMARY KEY, resting_hr INTEGER, hrv INTEGER, sleep_hours REAL,
    raw_json TEXT NOT NULL, updated_at TEXT NOT NULL, sleep_score INTEGER,
    hrv_last_night INTEGER, hrv_weekly_avg INTEGER, hrv_status TEXT)`);
  db.prepare(`INSERT INTO daily_wellness VALUES ('2026-12-11', 48, 60, 7.4, '{}', 'x', 81, 62, 58, 'BALANCED')`).run();
  db.close();
}

function startServer(port, env) {
  const child = spawn(process.execPath, ["serve.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(port), SYNC_ON_BOOT: "off", SYNC_AT: "off", ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  child.errRef = () => err;
  return child;
}

async function waitReady(base, errRef) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(base + "/api/status"); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server not ready\n" + (errRef ? errRef() : ""));
}

const dataDir = await mkdtemp(join(tmpdir(), "splits-activitypage-"));
makeArchive(dataDir);
await writeFile(join(dataDir, "garmin-data.js"),
  "export const garminData = " + JSON.stringify({
    today: "2026-12-14",
    profile: { name: "Testa", maxHR: 190 },
    recentRuns: [], hrZones: [], predictions: {}, history: {},
    heatmapKm: Array.from({ length: 365 }, () => 0),
  }) + ";\nexport default garminData;\n");
await writeFile(join(dataDir, "plan-data.js"), "export const planData = {};\nexport default planData;\n");
const server = startServer(PORT, { SPLITS_DATA_DIR: dataDir });

const text = (page, sel) => page.locator(sel).first().innerText();

let browser;
let failed = false;
let step = "boot";
try {
  await waitReady(B, server.errRef);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 1400 } });
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(step + ": " + String(e)));
  const open = async (id, ready = "h1.act-title") => {
    step = "activity " + id;
    await page.goto(B + "/activity/" + id, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(ready, { timeout: 15000 });
  };

  // ── 901: strength with exercises, HR streams and a wellness row ────────────
  await open(901, ".act-sets");
  assert.strictEqual((await text(page, "h1")).trim(), "Strength");
  assert.match(await text(page, ".act-sub"), /Fri 11 Dec 2026 · 14:42 · 49 min · Training 🙂/);
  const sets901 = await text(page, ".act-sets");
  assert.ok(sets901.includes("18 sets · 162 reps"), sets901);
  assert.ok(sets901.includes("Not named") && sets901.includes("Barbell hip thrust with bench"), sets901);
  assert.strictEqual(await page.locator(".act-sets .act-ex").count(), 2, "one row per exercise");
  await page.waitForSelector("#act-hr svg[data-chart]", { timeout: 15000 });
  // the bands are the edges Garmin counted this session on, not the run's
  assert.ok((await text(page, "#act-hr")).includes("bands are the zones Garmin counted this session on"));
  assert.ok(await page.locator('#act-hr svg path[style*="--z1"]').count() >= 1, "a Z1 band from Garmin's 115 floor");
  // the heart-rate card reads under the pointer, like the stack below it
  const hrBox = await page.locator("#act-hr svg[data-chart]").boundingBox();
  await page.mouse.move(hrBox.x + hrBox.width * 0.4, hrBox.y + hrBox.height / 2);
  await page.mouse.move(hrBox.x + hrBox.width * 0.5, hrBox.y + hrBox.height / 2, { steps: 3 });
  await page.waitForFunction(() => [...document.querySelectorAll("#act-hr svg[data-chart] line")]
    .some((l) => l.getAttribute("stroke-dasharray") === "3 3"), null, { timeout: 5000 });
  const hrRead = await text(page, "#act-hr .chart-readout--live");
  assert.match(hrRead, /\d+ bpm/, hrRead);
  assert.match(hrRead, /Z1|below zones/, "the reading names its zone: " + hrRead);
  assert.strictEqual(await page.locator("#act-all .chart-readout--live").count(), 0, "one live reading at a time");
  await page.mouse.move(5, 5);
  // time in zones: the time below Z1 is not a second Z1, and a zone reads on hover
  const zones901 = await text(page, "#act-zones");
  assert.ok(zones901.includes("below zones") && !zones901.includes("under Z1"), zones901);
  await page.locator("#act-zones .act-zchip").nth(1).hover();
  assert.strictEqual((await text(page, "#act-zones .act-zread")).trim(), "Z1 · 115–141 bpm · 7′");
  await page.locator("#act-zones .act-zbar i").first().hover();
  assert.strictEqual((await text(page, "#act-zones .act-zread")).trim(), "below zones · under 115 bpm · 42′");
  await page.mouse.move(5, 5);
  await page.waitForFunction(() => (document.querySelector("#act-fresh") || {}).innerText?.includes("7.4 h"),
    null, { timeout: 15000 });
  assert.ok((await text(page, "#act-effect")).includes("450 ml"), "estimated sweat in the effect block");

  // ── 902: strength without exercises and without streams (Review Focus 1) ──
  await open(902, ".act-sets");
  assert.ok((await text(page, ".act-sets")).includes("12 sets · 96 reps"));
  assert.strictEqual(await page.locator(".act-sets .act-ex").count(), 0, "no exercises → no exercise rows");
  await page.waitForTimeout(300);
  assert.strictEqual(await page.locator("#act-hr").count(), 0, "no HR stream → no HR card");
  assert.strictEqual(await page.locator("#act-fresh").count(), 0, "no day, no bb → no freshness block");

  // ── 903: indoor ride with power ────────────────────────────────────────────
  await open(903, "#act-type svg[data-chart]");
  const facts903 = await text(page, ".act-facts");
  assert.ok(facts903.includes("Ø W") && facts903.includes("NP W"), facts903);
  assert.strictEqual((await text(page, "h1")).trim(), "Indoor bike");
  assert.ok((await text(page, "#act-type")).includes("20 min"), "the power curve names its durations");

  // ── 908: no strap — no heart rate anywhere; power zones without a curve ───
  await open(908, "#act-all svg[data-chart]");
  assert.ok((await text(page, ".act-facts")).includes("Ø W"), "power leads over the trainer's km");
  assert.strictEqual(await page.locator("#act-hr").count(), 0, "0 bpm all session is no heart rate");
  assert.strictEqual(await page.locator("#act-zones").count(), 0, "and no time in zones");
  assert.ok((await text(page, "#act-type")).includes("Time in power zones"), "power zones show without a curve");
  const labels908 = await page.locator("#act-all .act-track-label").allInnerTexts();
  assert.deepStrictEqual(labels908, ["Power"], "zero-only streams are not drawn: " + labels908);

  // ── 904: outdoor ride with a stored map ────────────────────────────────────
  await open(904, '#act-type image[href*="api/archive/tiles/"]');
  assert.ok((await text(page, ".act-facts")).includes("km/h"));
  assert.ok(!(await text(page, ".act-sub")).includes("Radfahren"), "Garmin's generic name is not repeated");
  assert.ok((await text(page, "#act-type")).includes("Time in power zones"), "a route with a power meter keeps its power zones");

  // ── 905: elliptical with bb and calorie streams ────────────────────────────
  await open(905, "#act-zones");
  assert.strictEqual((await text(page, "h1")).trim(), "Elliptical");
  const zones905 = await text(page, "#act-zones");
  for (const z of ["Z2", "Z3", "Z4"]) assert.ok(zones905.includes(z), z + " in " + zones905);
  assert.ok(!zones905.includes("below zones"), "0-minute segments drop out");
  assert.strictEqual(await page.locator('#act-hr svg path[style*="--z"]').count(), 0,
    "no edges from Garmin: no bands, never another sport's");
  assert.ok(!(await text(page, "#act-hr")).includes("bands"), "and no claim of bands");
  await page.locator("#act-zones .act-zchip").first().hover();
  assert.strictEqual((await text(page, "#act-zones .act-zread")).trim(), "Z2 · 3′", "no edges: zone and minutes");
  await page.mouse.move(5, 5);
  await page.waitForFunction(() => (document.querySelector("#act-fresh") || {}).innerText?.includes("→"),
    null, { timeout: 15000 });
  assert.ok((await text(page, "#act-fresh")).includes("62 → 38"));

  // ── everything the watch recorded: one track per stream, one crosshair ─────
  await page.waitForSelector("#act-all svg[data-chart]", { timeout: 15000 });
  const labels905 = await page.locator("#act-all .act-track-label").allInnerTexts();
  for (const l of ["Heart rate", "Body battery", "Calories"]) assert.ok(labels905.includes(l), l + " in " + labels905);
  assert.ok((await text(page, "#act-all")).includes("Everything the watch recorded"));
  const tracks905 = labels905.length;
  const first = await page.locator("#act-all svg[data-chart]").first().boundingBox();
  await page.mouse.move(first.x + first.width * 0.3, first.y + first.height / 2);
  await page.mouse.move(first.x + first.width * 0.5, first.y + first.height / 2, { steps: 3 });
  await page.waitForFunction((n) =>
    [...document.querySelectorAll("#act-all svg[data-chart] line")]
      .filter((l) => l.getAttribute("stroke-dasharray") === "3 3").length >= n, tracks905, { timeout: 5000 });
  const cross = await page.evaluate(() => ({
    xs: [...document.querySelectorAll("#act-all svg[data-chart] line")]
      .filter((l) => l.getAttribute("stroke-dasharray") === "3 3").map((l) => l.getAttribute("x1")),
    cells: document.querySelectorAll("#act-all .chart-readout--live .ro-k").length,
  }));
  assert.strictEqual(new Set(cross.xs).size, 1, "one x shared by every track: " + cross.xs.join(","));
  assert.strictEqual(cross.cells, tracks905 + 1, "the readout names the time and one value per track");

  // ── every theme renders the page ───────────────────────────────────────────
  const swatches = page.locator("button.theme-swatch");
  assert.strictEqual(await swatches.count(), 3);
  for (let i = 0; i < 3; i++) {
    step = "theme " + i;
    await swatches.nth(i).click();
    await page.waitForFunction((k) => document.querySelectorAll("button.theme-swatch")[k].getAttribute("aria-pressed") === "true",
      i, { timeout: 5000 });
    assert.ok(await page.locator("#act-all").isVisible(), "#act-all visible in theme " + i);
  }
  await swatches.nth(0).click();

  // ── 906: an unknown stream and an unknown field still show ────────────────
  await open(906, "#act-all svg[data-chart]");
  assert.ok((await page.locator("#act-all .act-track-label").allInnerTexts()).includes("directFooBar"));
  assert.ok((await text(page, ".act-fields")).includes("fooCount"), "the doc's more key is listed");

  // ── 907: a treadmill run opened here goes to the run page (Review Focus 5) ─
  step = "redirect";
  await page.goto(B + "/activity/907", { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/run\/907$/, { timeout: 15000 });

  // ── 910: not distilled yet ─────────────────────────────────────────────────
  await open(910);
  assert.ok((await page.evaluate(() => document.body.innerText))
    .includes("This session isn’t processed yet — the next sync adds its details."));
  assert.match(await text(page, ".act-sub"), /Sun 6 Dec 2026/);

  // ── archive offline: the API answers 503 ───────────────────────────────────
  step = "offline";
  await page.route(/\/api\/archive\/activities\/\d+/, (r) => r.fulfill({ status: 503, json: { error: "archive unavailable" } }));
  await page.goto(B + "/activity/901", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("Archive offline"), null, { timeout: 15000 });
  assert.strictEqual(await page.locator("h1.act-title").count(), 0, "offline: no page pretends to be there");
  await page.unroute(/\/api\/archive\/activities\/\d+/);

  // ── unknown id ─────────────────────────────────────────────────────────────
  step = "unknown";
  await page.goto(B + "/activity/999", { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => document.body.innerText.includes("Unknown activity"), null, { timeout: 15000 });

  // ── phone: nothing scrolls sideways ───────────────────────────────────────
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [id, ready] of [[901, ".act-sets"], [904, "#act-all svg[data-chart]"], [906, "#act-all svg[data-chart]"]]) {
    await open(id, ready);
    await page.waitForTimeout(200);
    const sw = await page.evaluate(() => document.scrollingElement.scrollWidth);
    assert.ok(sw <= 390, "activity " + id + " at 390px: no sideways scroll (scrollWidth=" + sw + ")");
  }
  step = "phone zones";
  await open(901, "#act-zones");
  const chip = await page.locator("#act-zones .act-zchip").first().boundingBox();
  assert.ok(chip.height >= 44, "a zone chip is a thumb's target on a phone: " + chip.height);
  await page.locator("#act-zones .act-zchip").nth(1).click();
  assert.strictEqual((await text(page, "#act-zones .act-zread")).trim(), "Z1 · 115–141 bpm · 7′", "a tap reads the zone");

  assert.strictEqual(pageErrors.length, 0, "no uncaught page errors: " + JSON.stringify(pageErrors));
  console.log("ALL PASS");
} catch (e) {
  failed = true;
  console.error("FAIL at " + step + ":", e.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill();
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
