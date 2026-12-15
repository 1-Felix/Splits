// test_cockpit_page.mjs — the season cockpit in a real browser, one season
// phase at a time (season-cockpit). Boots serve.mjs over a fixture data dir
// and pins the browser clock to dates that put one synthetic athlete in every
// phase: building, race week, race done (with a result and with a relay leg),
// open, and no race at all. For each it asserts the composition (what the
// strip, the hero and the sections say), the phone contract (the first screen
// answers state / today / readiness / last run; the whole is at most three
// screens; no overflow) and the wide one (the strip across, three filled
// columns), and Felix's rules: no goal means no countdown, no goal mark and no
// red; no NaN / undefined / null in the text. Then the interactions: a plan
// day opens in place, the plan changes open in the sheet, a run opens its
// splits; the marks answer a mouse, a finger and the year grid's keys; and the
// cockpit renders complete with every /api/* route failing.
import assert from "node:assert";
import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = 8191 + (Number(process.env.SPLITS_TEST_PORT_OFFSET) || 0);  // offset: parallel worktrees
const B = "http://localhost:" + PORT;
const PHONE = { width: 390, height: 844 };
const WIDE = { width: 1440, height: 900 };

// ── fixture: a three-week block to a half on 2026-08-09, synced 2026-08-12 ──
const SYNC = "2026-08-12";
const run = (date, km, extra = {}) => ({ date, type: "Run", km, time: "40:00", pace: 360, hr: 150, cad: 166,
  detail: { splits: Array.from({ length: Math.round(km) }, (_, i) => ({ km: i + 1, pace: 350 + (i % 4) * 6, hr: 140 + i * 2 })),
    hrSeries: [130, 140, 150], driftBpm: 4, zoneMin: [5, 20, 10, 2, 0], tempC: 18, te: 3.1 }, ...extra });
const day = (date, dow, kind, title, km = 0, more = {}) => ({ day: dow, date, kind, title, load: "Easy", km,
  detail: title + " — the coach's detail text.", ...more });

const TELEMETRY = {
  today: SYNC,
  profile: { name: "Testa", maxHR: 195, restingHR: 50 },
  readiness: { score: 70, status: "Moderate", hrv: 60, restingHR: 50, sleepHours: 7.1, trainingLoad: 300, loadStatus: "Productive" },
  history: { sleep: Array.from({ length: 14 }, (_, i) => ({ hours: 7 + (i % 3) * 0.3, hrv: 55 + i })) },
  // a run every other day and a long one weekly, the whole year to the sync day
  heatmapKm: Array.from({ length: 365 }, (_, i) => (i % 7 === 0 ? 16 : i % 2 ? 7 : 0)),
  hrZones: [{ z: 1, label: "Recovery", min: 30, lo: 110, hi: 130 }, { z: 2, label: "Endurance", min: 60, lo: 130, hi: 145 },
    { z: 3, label: "Tempo", min: 20, lo: 145, hi: 160 }, { z: 4, label: "Threshold", min: 8, lo: 160, hi: 175 },
    { z: 5, label: "VO2 max", min: 2, lo: 175, hi: 195 }],
  predictions: { fiveK: "24:30", tenK: "51:00", halfNow: "1:55:00", halfGoal: "1:59:59", trend: "flat" },
  insights: { bestEfforts: { allTime: {
    fiveK: { sec: 1500, date: "2026-07-29", activityId: 11 }, tenK: { sec: 3200, date: "2026-06-01", activityId: 12 },
    half: { sec: 7110, date: "2026-08-09", activityId: 99 } } },
    trajectory: { goalSec: null, weekly: [] } },
  recentRuns: [
    run("2026-08-12", 6), run("2026-08-11", 5),
    run("2026-08-09", 21.2, { time: "1:58:30", pace: 337, hr: 165 }),
    run("2026-08-06", 4), run("2026-08-04", 6), run("2026-08-02", 16),
  ],
  compliance: { days: [
    { date: "2026-07-29", wk: "Wk 2", plannedKind: "run", plannedKm: 8, title: "5K Time Trial", status: "done", actualKm: 8.4, actualPaceS: 330, actualHr: 170 },
    { date: "2026-07-28", wk: "Wk 2", plannedKind: "run", plannedKm: 6, title: "Easy + Strides · pre-TT", status: "missed" },
  ], weeks: [] },
  blockLens: { past: [{ raceName: "Lakeside Half Marathon", raceDate: "2026-08-09", weeksTotal: 3, percentExecuted: 80, kmPlanned: 90, kmActual: 85 }] },
  otherSessions: [
    { date: "2026-07-27", kind: "strength", type: "strength_training", min: 59, hr: 116 },  // Wk 2's planned rest day
    { date: "2026-08-03", kind: "other", type: "hiking", min: 120, hr: null },              // a run day too → split; in the race week
    { date: "2026-08-10", kind: "cross", type: "indoor_cycling", min: 45, hr: 140 },        // run-free (index 362)
    { date: "2026-08-11", kind: "strength", type: "strength_training", min: 59, hr: 116, id: 7111 },  // a run day too → split
    // activity-detail: sessions that name their archived activity
    { date: "2026-07-23", kind: "other", type: "rowing", min: 20, hr: 130, id: 7061 },       // run-free, two sessions (index 344)
    { date: "2026-07-23", kind: "other", type: "elliptical", min: 25, hr: 140, id: 7062 },
    { date: "2026-07-25", kind: "other", type: "elliptical", min: 40, hr: 150, id: 7080 },   // run-free, one session (index 346)
  ],
};
TELEMETRY.heatmapKm[364 - 15] = 0;      // 2026-07-28, the missed day

const PLAN = {
  race: { name: "Lakeside Half Marathon", location: "Lakeside", date: "2026-08-09", distanceKm: 21.1,
          goalTime: "1:59:59", goalPaceSecPerKm: 341 },
  block: [
    { wk: "Wk 1", label: "Jul 20", mon: "2026-07-20", sun: "2026-07-26", phase: "Build", km: 40, long: "16 km", focus: "", days: null },
    { wk: "Wk 2", label: "Jul 27", mon: "2026-07-27", sun: "2026-08-02", phase: "Peak", km: 42, long: "18 km", focus: "", days: [
      day("2026-07-27", "Mon", "rest", "Rest"),
      day("2026-07-28", "Tue", "run", "Easy + Strides · pre-TT", 6, { zone: "Z2", pace: "6:10" }),
      day("2026-07-29", "Wed", "run", "5K Time Trial", 8, { zone: "Z4–Z5", load: "Hard",
        segments: [{ label: "Warm-up", val: "2 km easy" }, { label: "Time trial", val: "5 km all out" }] }),
      day("2026-07-30", "Thu", "strength", "Strength · Legs"),
      day("2026-07-31", "Fri", "run", "Easy Run", 6, { zone: "Z2" }),
      day("2026-08-01", "Sat", "cross", "Easy Bike", 0),
      day("2026-08-02", "Sun", "run", "Long Run", 18, { zone: "Z2" }),
    ] },
    { wk: "Wk 3", label: "Aug 3", mon: "2026-08-03", sun: "2026-08-09", phase: "Race", km: 12, long: "Race", focus: "", days: [
      day("2026-08-03", "Mon", "rest", "Rest"),
      day("2026-08-04", "Tue", "run", "Race-Pace Tune-up", 6, { zone: "Z3", pace: "5:41" }),
      day("2026-08-05", "Wed", "rest", "Rest"),
      day("2026-08-06", "Thu", "run", "Easy Opener", 4, { zone: "Z2" }),
      day("2026-08-07", "Fri", "rest", "Rest"),
      day("2026-08-08", "Sat", "run", "Shakeout", 2, { zone: "Z1" }),
      day("2026-08-09", "Sun", "run", "Race day — Lakeside", 21.1, { zone: "Race", load: "Hard" }),
    ] },
  ],
  coach: { headline: "Three weeks to the half. Hold the pace.", note: "First paragraph of the long note.\n\nSecond paragraph.",
    athleteNote: "Keep the long run easy and sleep early this week.", focus: [],
    log: [
      { date: "2026-07-20", text: "Block written. Three weeks to Lakeside." },
      { date: "2026-08-02", text: "Long run cut to 16 km. You were tired.", line: "Long run cut to 16 km" },
      { date: "2026-07-27", text: "Time trial moved to Wednesday. Fresher legs." },
      { date: "2026-07-25", text: "Strides added." },
      { date: "2026-07-22", text: "Easy days capped at Z2." },
    ] },
};

const write = (dir, telemetry, plan) => Promise.all([
  writeFile(join(dir, "garmin-data.js"), "export const garminData = " + JSON.stringify(telemetry) + ";\n"),
  writeFile(join(dir, "plan-data.js"), "export const planData = " + JSON.stringify(plan) + ";\n"),
]);

function startServer(dataDir) {
  const child = spawn(process.execPath, ["serve.mjs"], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), SYNC_ON_BOOT: "off", SYNC_AT: "off",
           SPLITS_DATA_DIR: dataDir, SPLITS_ARCHIVE_DIR: dataDir },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let err = "";
  child.stderr.on("data", (d) => (err += d));
  child.errRef = () => err;
  return child;
}
async function waitReady(errRef) {
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(B + "/api/status"); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("server not ready\n" + (errRef ? errRef() : ""));
}

// Open the cockpit with the browser clock fixed at `date` (08:00 local).
async function openAt(browser, date, viewport, errs, touch, prep) {
  const ctx = await browser.newContext({ viewport, hasTouch: !!touch, isMobile: !!touch });
  const page = await ctx.newPage();
  if (prep) await prep(page);
  page.on("console", (m) => { if (m.type() === "error") errs.push(date + " " + viewport.width + ": " + m.text()); });
  page.on("pageerror", (e) => errs.push(date + " " + viewport.width + ": " + String(e)));
  await page.clock.setFixedTime(new Date(date + "T08:00:00"));
  await page.goto(B + "/", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#ck-strip", { timeout: 20000 });
  await page.waitForTimeout(150);
  return { ctx, page };
}

// What every phase owes, at both widths.
async function contract(page, label, wide) {
  // CK_SHOT_DIR=<dir>: keep a picture of every phase checked, for review
  if (process.env.CK_SHOT_DIR) await page.screenshot({ path: join(process.env.CK_SHOT_DIR, label.replace(/\W+/g, "-") + ".png"), fullPage: true });
  const m = await page.evaluate(() => {
    const main = document.querySelector("#cockpit");
    const root = document.querySelector(".app-root");
    const tab = document.querySelector("nav.tabbar");
    const box = (sel) => { const el = document.querySelector(sel); return el ? el.getBoundingClientRect() : null; };
    const r = (b) => b && { top: Math.round(b.top), bottom: Math.round(b.bottom), width: Math.round(b.width) };
    return {
      text: main ? main.innerText : "",
      h1: document.querySelectorAll("h1").length,
      sw: Math.max(document.documentElement.scrollWidth, root ? root.scrollWidth : 0),
      sh: Math.max(document.documentElement.scrollHeight, root ? root.scrollHeight : 0),
      tabTop: tab && getComputedStyle(tab).display !== "none" ? Math.round(tab.getBoundingClientRect().top) : innerHeight,
      strip: r(box('[data-section="strip"]')), today: r(box('[data-section="today"]')),
      ready: r(box('[data-section="ready"]')), last: r(box('[data-section="last"]')),
      lastNums: r(box("#ck-last .ck-lr-nums")), readyScore: r(box("#ck-ready .ck-rd-score")),
      shell: r(box(".page-shell")),
      cols: [...document.querySelectorAll(".ck-col")].map((c) => ({ n: c.querySelectorAll(":scope > section").length })),
    };
  });
  const vw = wide ? WIDE.width : PHONE.width, vh = wide ? WIDE.height : PHONE.height;
  assert.ok(m.sw <= vw + 1, `${label}: no horizontal overflow (scrollWidth ${m.sw})`);
  assert.strictEqual(m.h1, 1, `${label}: one h1 (the top bar's)`);
  assert.ok(!/\b(NaN|undefined|null)\b/.test(m.text), `${label}: no NaN / undefined / null in the text`);
  if (!wide) {
    assert.ok(m.sh <= 3 * vh, `${label}: at most three phone screens (${(m.sh / vh).toFixed(2)})`);
    for (const k of ["strip", "today", "ready", "last"]) {
      if (k === "last" && !m.last) continue;              // after the race, race day is the hero
      assert.ok(m[k] && m[k].top < m.tabTop, `${label}: ${k} starts on the first screen (top ${m[k] && m[k].top}, tab bar ${m.tabTop})`);
    }
    assert.ok(m.readyScore.bottom <= m.tabTop, `${label}: the readiness score is on the first screen`);
    if (m.lastNums) assert.ok(m.lastNums.bottom <= m.tabTop, `${label}: the last run's numbers are on the first screen (${m.lastNums.bottom} vs ${m.tabTop})`);
    assert.strictEqual(m.cols.length, 0, `${label}: one reading order on a phone`);
  } else {
    assert.strictEqual(m.cols.length, 3, `${label}: three columns`);
    assert.ok(m.cols.every((c) => c.n >= 1), `${label}: every column carries a section ${JSON.stringify(m.cols)}`);
    assert.ok(Math.abs(m.strip.width - m.shell.width) <= 1, `${label}: the strip runs across the page`);
  }
  return m;
}

// Felix's rule: red appears nowhere — not as the warning colour, not as a hue.
async function reds(page) {
  return page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--warn)";
    document.querySelector("#cockpit").appendChild(probe);
    const warn = getComputedStyle(probe).color;
    probe.remove();
    const isRed = (c) => {
      const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/.exec(c);
      if (!m || (m[4] != null && +m[4] === 0)) return false;
      if (c === warn) return true;
      const [r, g, b] = [+m[1] / 255, +m[2] / 255, +m[3] / 255];
      const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
      if (d === 0) return false;
      const s = d / (1 - Math.abs(2 * l - 1));
      let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h = (h * 60 + 360) % 360;
      return (h < 12 || h > 345) && s > 0.5 && l > 0.25 && l < 0.75;
    };
    const out = [];
    for (const el of document.querySelectorAll("#cockpit, #cockpit *")) {
      const cs = getComputedStyle(el);
      const svgShape = el instanceof SVGElement && el.tagName !== "svg" && el.tagName !== "text";
      for (const p of ["color", "background-color", "fill", "stroke", "border-top-color", "border-bottom-color"]) {
        if ((p === "fill" || p === "stroke") && !svgShape && el.tagName !== "text") continue;
        if (p.startsWith("border") && parseFloat(cs.getPropertyValue(p.replace("color", "width"))) === 0) continue;
        if (p === "color" && !(el.textContent || "").trim()) continue;
        const v = cs.getPropertyValue(p);
        if (isRed(v)) out.push(el.tagName.toLowerCase() + "." + (el.getAttribute("class") || "") + " " + p + "=" + v);
      }
    }
    return out;
  });
}

const dataDir = await mkdtemp(join(tmpdir(), "splits-cockpitpage-"));
await write(dataDir, TELEMETRY, PLAN);
const server = startServer(dataDir);
let browser;
let failed = false;
let step = "boot";
const errs = [];
try {
  await waitReady(server.errRef);
  browser = await chromium.launch();

  // ── building: Wed 2026-07-29, the time-trial day ──────────────────────────
  step = "building";
  for (const vp of [PHONE, WIDE]) {
    const { ctx, page } = await openAt(browser, "2026-07-29", vp, errs);
    const label = "building @" + vp.width;
    assert.strictEqual(await page.getAttribute("#cockpit", "data-phase"), "building", label);
    assert.strictEqual((await page.textContent("#ck-strip .ck-state")).trim(), "Building");
    assert.match(await page.innerText("#ck-strip"), /Week\s+2 of 3/, label + ": the plan week");
    assert.match(await page.innerText("#ck-strip .ck-count"), /11\s+days/, label + ": the countdown sits on the strip");
    const rb = await page.textContent("#ck-strip svg");
    assert.match(rb, /Race/, label + ": the race flag");
    assert.match(rb, /5K/, label + ": the gate tick");
    assert.match(await page.innerText("#ck-hero"), /5K Time Trial/, label + ": the hero is today's session");
    assert.strictEqual(await page.getAttribute("#ck-hero", "data-section"), "today");
    assert.strictEqual(await page.locator("#ck-hero svg.ck-zscale").count(), 1, label + ": the ready-for scale");
    assert.strictEqual(await page.locator("#ck-week .ck-day").count(), 7, label + ": a week of seven days");
    assert.match(await page.innerText("#ck-week"), /5K Time Trial/, label + ": the week names its sessions");
    // a lift on the planned rest day: the plan's name, the lift's size, a tile where the tick sat
    const restRow = page.locator("#ck-week .ck-ag-row").first();
    assert.strictEqual((await restRow.locator(".ck-ag-t").innerText()).trim(), "Rest", label + ": the rest day keeps its name");
    assert.strictEqual((await restRow.locator(".ck-ag-s").innerText()).trim(), "59 min", label + ": and shows the lift's minutes");
    assert.strictEqual(await restRow.locator("svg.ck-dayhbar rect.ck-tile").count(), 1, label + ": a tile for the lift");
    assert.strictEqual(await restRow.locator("svg.ck-dayhbar line").count(), 0, label + ": no empty-day tick under it");
    assert.match(await restRow.getAttribute("aria-label"), /Strength 59 min/, label + ": the row names the lift");
    const clear = await page.evaluate(() => [...document.querySelectorAll("#ck-week .ck-ag-row")].every((row) => {
      const t = row.querySelector(".ck-ag-t").getBoundingClientRect();
      return [...row.querySelectorAll("rect.ck-tile")].every((r) => r.getBoundingClientRect().right <= t.left);
    }));
    assert.ok(clear, label + ": no tile runs into a row's title");
    assert.strictEqual(await page.locator("#ck-week .ck-agenda.has-tiles").count(), 0,
      label + ": a lift on a day without a run needs no room after the bar, so the titles stay put");
    const stand = await page.textContent("#ck-stand svg");
    assert.match(stand, /goal 1:59:59/, label + ": the goal on its distance");
    assert.match(stand, /est\./, label + ": the marathon is an estimate");
    await contract(page, label, vp === WIDE);
    await ctx.close();
  }

  // ── race week: Wed 2026-08-05 ─────────────────────────────────────────────
  step = "race week";
  for (const vp of [PHONE, WIDE]) {
    const { ctx, page } = await openAt(browser, "2026-08-05", vp, errs);
    const label = "race week @" + vp.width;
    assert.strictEqual(await page.getAttribute("#cockpit", "data-phase"), "raceWeek", label);
    assert.strictEqual(await page.locator("#ck-strip .ck-count").count(), 0, label + ": the countdown leaves the strip");
    const hero = await page.innerText("#ck-hero");
    assert.match(hero, /4\s*days/, label + ": the countdown is the hero");
    assert.match(hero, /Goal\s+1:59:59/, label + ": the goal");
    assert.strictEqual(await page.locator("#ck-hero .ck-day").count(), 7, label + ": the race week, drawn");
    assert.strictEqual(await page.locator("#ck-week").count(), 0, label + ": no second week strip");
    assert.match(await page.innerText('[data-section="today"]'), /Rest/, label + ": today, as a row");
    assert.match(await page.innerText("#ck-ready"), /planned low/, label + ": a taper week's load is planned low");
    assert.strictEqual(await page.locator("#ck-hero svg.ck-daybar rect.ck-tile").count(), 1, label + ": Monday's hike, under its run");
    const tops = await page.locator("#ck-hero .ck-d-word").evaluateAll((ws) => ws.map((w) => Math.round(w.getBoundingClientRect().top)));
    assert.strictEqual(new Set(tops).size, 1, label + ": the race week's labels stay level " + JSON.stringify(tops));
    await contract(page, label, vp === WIDE);
    await ctx.close();
  }
  {
    const { ctx, page } = await openAt(browser, "2026-08-09", PHONE, errs);
    assert.match(await page.innerText("#ck-hero"), /Race day/, "race day says so instead of a zero");
    await ctx.close();
  }

  // ── race done, with a result: Tue 2026-08-11 ──────────────────────────────
  step = "race done";
  for (const vp of [PHONE, WIDE]) {
    const { ctx, page } = await openAt(browser, "2026-08-11", vp, errs);
    const label = "race done @" + vp.width;
    assert.strictEqual(await page.getAttribute("#cockpit", "data-phase"), "raceDone", label);
    const hero = await page.innerText("#ck-hero");
    assert.match(hero, /1:58:30/, label + ": the result");
    assert.match(hero, /PB/, label + ": a PB set on race day is marked");
    assert.strictEqual(await page.locator("#ck-hero svg.ck-splits").count(), 1, label + ": the splits against the plan");
    assert.match(await page.textContent("#ck-hero svg.ck-splits"), /plan 5:41/, label + ": the plan pace line is named");
    assert.ok(!/goal/.test(await page.textContent("#ck-stand svg")), label + ": no goal flag once the race is run");
    await contract(page, label, vp === WIDE);
    await ctx.close();
  }

  // ── open: 2026-09-15, five weeks after the race ───────────────────────────
  step = "open";
  for (const vp of [PHONE, WIDE]) {
    const { ctx, page } = await openAt(browser, "2026-09-15", vp, errs);
    const label = "open @" + vp.width;
    assert.strictEqual(await page.getAttribute("#cockpit", "data-phase"), "open", label);
    assert.strictEqual((await page.textContent("#ck-strip .ck-state")).trim(), "Open");
    assert.strictEqual(await page.locator(".ck-count, .ck-cd-n").count(), 0, label + ": no countdown");
    const m = await contract(page, label, vp === WIDE);
    assert.ok(!/goal/i.test(await page.textContent("#cockpit")), label + ": no goal anywhere");
    assert.ok(!/—/.test(m.text), label + ": no dash where a goal would be");
    assert.match(await page.textContent("#ck-strip svg"), /open/, label + ": the open season ahead");
    assert.match(m.text, /Free day/, label);
    assert.match(m.text, /your usual week/, label);
    assert.deepStrictEqual(await reds(page), [], label + ": no red");
    await ctx.close();
  }

  // ── interactions (phone): the sheet and the run drill ─────────────────────
  step = "interactions";
  {
    const { ctx, page } = await openAt(browser, "2026-07-29", PHONE, errs);
    const closeSheet = async () => {
      await page.keyboard.press("Escape");
      await page.waitForSelector(".sheet[role='dialog']", { state: "detached", timeout: 5000 });
    };
    const todayRow = page.locator("#ck-week button.ck-day[aria-current='date']");
    assert.match(await todayRow.innerText(), /5K Time Trial/);
    await todayRow.click();
    assert.strictEqual(await todayRow.getAttribute("aria-expanded"), "true", "a plan day opens in place");
    const opened = await page.innerText("#ck-week .ck-detail");
    assert.match(opened, /Time trial/, "with its segments");
    assert.match(opened, /Status\s+done: 8.4 km/, "and how it went");
    assert.strictEqual(await page.locator(".sheet").count(), 0, "not in a sheet");
    await todayRow.click();
    assert.strictEqual(await page.locator("#ck-week .ck-detail").count(), 0, "and closes again");
    const firstRow = page.locator("#ck-week button.ck-day").first();
    await firstRow.click();
    await todayRow.click();
    assert.strictEqual(await page.locator("#ck-week .ck-detail").count(), 1, "one day is open at a time");
    assert.strictEqual(await firstRow.getAttribute("aria-expanded"), "false", "opening a second day closes the first");
    await todayRow.click();

    await page.click("#ck-hero .ck-link");
    assert.match(await page.innerText("#ck-hero .ck-detail"), /Time trial/, "today's session details open in the hero");
    await page.click("#ck-hero .ck-link");
    assert.strictEqual(await page.locator("#ck-hero .ck-detail").count(), 0);

    assert.strictEqual((await page.textContent("#ck-coach .ck-note")).trim(), "Keep the long run easy and sleep early this week.",
      "the coach note is the athlete's note");
    assert.ok(await page.$eval("#ck-coach .ck-note", (e) => e.scrollHeight <= e.clientHeight + 1), "shown whole, never clamped");
    assert.strictEqual(await page.locator("#ck-coach button:has-text('Full note')").count(), 0,
      "the coach's own prose does not sit behind the athlete's note");

    const changes = await page.locator("#ck-coach .ck-changes li").allInnerTexts();
    assert.strictEqual(changes.length, 3, "three plan changes on the page");
    assert.match(changes[0], /Time trial moved to Wednesday\.$/, "newest first, the first sentence");
    assert.ok(!changes.some((c) => /Long run cut/.test(c)), "a change dated after today waits for its day");
    await page.click("#ck-coach button:has-text('All plan changes (5)')");
    await page.waitForSelector(".sheet[role='dialog']", { timeout: 5000 });
    assert.strictEqual(await page.locator(".sheet .sheet-log").count(), 5, "the sheet still shows every change");
    await closeSheet();
    await ctx.close();
  }
  {
    const { ctx, page } = await openAt(browser, "2026-08-12", PHONE, errs);
    const row = page.locator("#ck-runs button.ck-rt-row").first();
    assert.strictEqual(await row.getAttribute("aria-expanded"), "false");
    await row.click();
    await page.waitForSelector("#ck-runs .ck-rt-drill svg.ck-splits", { timeout: 5000 });
    assert.strictEqual(await row.getAttribute("aria-expanded"), "true", "a run opens its splits");
    assert.match(await page.innerText("#ck-runs .ck-rt-drill"), /HR 130 → 150/, "with its heart-rate drift");
    await row.click();
    assert.strictEqual(await page.locator("#ck-runs .ck-rt-drill").count(), 0, "and closes again");
    await ctx.close();
  }

  // ── the marks answer: a card on hover, on a tap, never over a button's tap ─
  step = "hover cards";
  {
    const { ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs);
    const card = () => page.evaluate(() => { const t = document.querySelector("#ck-tip"); return t && !t.hidden ? t.innerText : null; });
    const tue = page.locator("#ck-week .ck-day[data-tip^='Tue 11 Aug']");
    await tue.hover();
    const dayCard = await card();
    assert.match(dayCard || "", /Tue 11 Aug\n5 km · 6:00 \/km · HR 150\nZ1 5 · Z2 20 · Z3 10 · Z4 2 min/, "a day's card: its run and its zones");
    assert.deepStrictEqual(await tue.locator("svg.ck-daybar rect:not(.ck-tile)").evaluateAll((rs) => rs.map((r) => r.getAttribute("fill"))),
      ["var(--z1)", "var(--z2)", "var(--z3)", "var(--z4)"], "the bar itself is split by its minutes in each zone, easiest at the base");
    assert.match(dayCard || "", /Z4 2 min\nStrength · 59 min · 116 bpm/, "then the lift");
    // the week's other sessions: tiles under the baseline, labels level, the ride named by its minutes
    assert.strictEqual((await page.locator("#ck-week .ck-day[data-tip^='Mon 10 Aug'] .ck-d-word").innerText()).trim(), "45′",
      "a ride with no run is labelled by its minutes");
    const week = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const meet = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      const bars = [...document.querySelectorAll("#ck-week .ck-d-bar svg")];
      return {
        tiles: bars.reduce((n, s) => n + s.querySelectorAll("rect.ck-tile").length, 0),
        touch: bars.some((s) => [...s.querySelectorAll("rect.ck-tile")].some((t) =>
          [...s.querySelectorAll("rect:not(.ck-tile)")].some((z) => meet(box(t), box(z))))),
        tops: [...document.querySelectorAll("#ck-week .ck-d-word")].map((w) => Math.round(box(w).top)),
      };
    });
    assert.strictEqual(week.tiles, 2, "a tile per session this week: the ride and the lift");
    assert.ok(!week.touch, "no tile touches a run's zone fill");
    assert.strictEqual(new Set(week.tops).size, 1, "the week's labels stay level " + JSON.stringify(week.tops));
    await page.mouse.move(2, 2);
    assert.strictEqual(await card(), null, "leaving the marks hides the card");

    await page.locator("#ck-strip .ck-hit").last().hover();
    assert.match(await card() || "", /10 Aug – 16 Aug\n.* km/, "a ribbon week's card: its dates and km");
    const zone = page.locator(".ck-zscale .ck-hit").nth(1);
    await zone.hover();
    assert.match(await card() || "", /Z2 · Endurance\n130–145 bpm/, "a zone's card: its name and bpm");
    assert.match(await page.textContent(".ck-zscale"), /130–145/, "and the bpm sit under the zone, unhovered");

    assert.strictEqual(await page.locator("#ck-year rect[data-hb='heat']").count(), 365, "the year: one cell a day");
    assert.match(await page.textContent("#ck-year"), /Last 52 weeks/);
    await page.locator("#ck-year rect[data-hb='heat']").last().hover();
    await page.waitForSelector("#ck-year [data-card='heat']", { timeout: 5000 });
    assert.match(await page.innerText("#ck-year [data-card='heat']"), /Wed 12 Aug\n16.0 km/, "the year's card names the day and its km");
    await page.focus('#ck-year svg[aria-label^="Training days"]');
    await page.keyboard.press("ArrowUp");
    assert.match(await page.innerText("#ck-year [data-card='heat']"), /Wed 5 Aug/, "up walks back a week");
    // other sessions: counted with a swatch, their own colour, a split run day, a card that names them
    const facts = await page.textContent("#ck-year .ck-facts");
    assert.match(facts, /Strength\s*2/, "the year counts its strength days");
    assert.match(facts, /Bike\s*1/, "and its bike days");
    assert.match(await page.textContent("#ck-year .ck-yr-key"), /Other/, "an other-sport day gets a swatch in the key");
    assert.strictEqual(await page.locator("#ck-year .ck-yr-sw").count(), 3, "a swatch per fact and for Other");
    await page.keyboard.press("Escape");                    // the keys pinned a card; a hover moves only a free one
    await page.locator("#ck-year rect[data-hb='heat']").nth(362).hover();
    const rideCard = await page.innerText("#ck-year [data-card='heat']");
    assert.match(rideCard, /Mon 10 Aug\nBike · 45 min · 140 bpm/, "a ride's card names it: " + JSON.stringify(rideCard));
    assert.strictEqual(await page.locator("#ck-year [clip-path]").count(), 2, "two split days: a hike and a lift, each on a run day");
    const split = await page.evaluate(() => {
      const tri = document.querySelector('#ck-year [clip-path="url(#heat-split-363)"]');
      const probe = document.createElement("i");
      probe.style.color = "var(--kindStrength)";
      document.querySelector("#ck-year").appendChild(probe);
      const want = getComputedStyle(probe).color;
      probe.remove();
      return tri && [getComputedStyle(tri).fill, want];
    });
    assert.ok(split && split[0] === split[1], "the lift's half of 11 Aug wears the strength colour " + JSON.stringify(split));
    await page.locator("#ck-year rect[data-hb='heat']").nth(363).hover();
    assert.match(await page.innerText("#ck-year [data-card='heat']"), /Tue 11 Aug\n7.0 km\nStrength · 59 min · 116 bpm/,
      "a split day's card: the run, then the lift");
    await ctx.close();
  }
  {
    const { ctx, page } = await openAt(browser, "2026-08-12", PHONE, errs, true);
    const shown = () => page.evaluate(() => { const t = document.querySelector("#ck-tip"); return !!t && !t.hidden; });
    const rest = page.locator("#ck-week div.ck-day[data-tip]").first();
    await rest.tap();
    assert.ok(await shown(), "a tap on a day shows its card");
    await rest.tap();
    assert.ok(!(await shown()), "a second tap puts it away");
    const tue = page.locator("#ck-week button.ck-day[data-tip^='Tue 11 Aug']");
    await tue.tap();
    assert.strictEqual(await tue.getAttribute("aria-expanded"), "true", "a tap on a run day opens the run");
    assert.ok(!(await shown()), "with no card over it");
    assert.match(await page.innerText("#ck-week .ck-detail"), /Strength · 59 min · 116 bpm/, "the opened run day names the lift too");
    await ctx.close();
  }
  {
    const { ctx, page } = await openAt(browser, "2026-07-29", PHONE, errs, true);
    const row = page.locator("#ck-week button.ck-day[aria-current='date']");
    await row.locator(".ck-ag-bar").tap();
    assert.strictEqual(await row.getAttribute("aria-expanded"), "true", "a tap on a plan day's bar opens the day");
    assert.ok(await page.evaluate(() => { const t = document.querySelector("#ck-tip"); return !t || t.hidden; }),
      "and shows no card over it");
    // a phone has no hover: the opened rest day names the lift it carries
    await page.locator("#ck-week button.ck-ag-row").first().tap();
    const rest = await page.innerText("#ck-week .ck-detail");
    assert.match(rest, /Strength · 59 min · 116 bpm/, "a tap on the rest day names its lift: " + JSON.stringify(rest));
    assert.ok(!/No further detail/.test(rest), "a day with a lift is not a day with nothing in it");
    await ctx.close();
  }

  // ── whatever stands for a run leads to it; no archive, no link ─────────────
  step = "run links";
  {
    const { ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs);
    assert.strictEqual(await page.locator("#ck-stand a.ck-runmark").count(), 0, "no archive: a PB is no link");
    await page.locator("#ck-week button.ck-day.is-run[data-tip^='Tue 11 Aug']").click();
    assert.match(await page.innerText("#ck-week .ck-detail"), /5 km · 6:00 \/km · HR 150/, "no archive: a run day still opens what the page holds");
    assert.strictEqual(await page.locator(".ck-link, .ck-runlink").filter({ hasText: "Open run" }).count(), 0, "no archive: no Open run");
    assert.strictEqual(await page.locator("#ck-week a.ck-sslink").count(), 0, "no archive: a session is no link");
    await ctx.close();
  }
  {
    // the archive faked in the browser: one run on 11 and 12 Aug, two on race day
    const asked = [], urls = [];
    const archive = async (page) => {
      await page.route("**/api/status", (r) => r.fulfill({ json: { syncing: false, lastSync: null, lastResult: null, ingestFed: false, archive: true } }));
      await page.route(/\/activity\/\d+$/, (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>activity</title>" }));
      await page.route(/\/api\/archive\/activities\?/, (r) => {
        const from = new URL(r.request().url()).searchParams.get("from");
        asked.push(from);
        urls.push(r.request().url());
        const runs = { "2026-08-12": [{ activityId: 812, name: "Easy", distanceM: 6000 }],
          "2026-08-11": [{ activityId: 811, name: "Easy", distanceM: 5000 }],
          "2026-08-09": [{ activityId: 901, name: "Lakeside Half", distanceM: 21100 }, { activityId: 902, name: "Cool-down", distanceM: 1500 }] }[from] || [];
        return r.fulfill({ json: { activities: runs } });
      });
      await page.route(/\/run\/\d+$/, (r) => r.fulfill({ contentType: "text/html", body: "<!doctype html><title>run</title>" }));
    };
    const card = (page) => page.evaluate(() => { const t = document.querySelector("#ck-tip"); return t && !t.hidden ? t.innerText : null; });
    let { ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs, false, archive);
    await page.waitForSelector("#ck-stand a.ck-runmark", { timeout: 5000 });
    assert.deepStrictEqual(await page.locator("#ck-stand a.ck-runmark").evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
      ["./run/11", "./run/12", "./run/99"], "every PB links to the run that set it");
    await page.locator("#ck-stand a.ck-runmark").first().hover();
    assert.match(await card(page) || "", /^5K PB\n25:00[^]*open the run →$/, "the PB's card says where a click goes");
    assert.strictEqual(asked.length, 0, "nothing is looked up until a run is asked for");

    const tue = page.locator("#ck-week button.ck-day.is-run[data-tip^='Tue 11 Aug']");
    await tue.click();
    assert.strictEqual(await tue.getAttribute("aria-expanded"), "true", "a run day's bar opens the run in place");
    const panel = await page.innerText("#ck-week .ck-detail");
    assert.match(panel, /Tue 11 Aug\n+Run · 5 km · 6:00 \/km · HR 150/, "with its line");
    assert.deepStrictEqual(await page.locator("#ck-week .ck-detail a.ck-sslink").evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
      ["./activity/7111"], "the day's lift opens its own page");
    assert.strictEqual(await page.locator("#ck-week button.ck-day[data-tip^='Mon 10 Aug']").count(), 0,
      "a run-free day whose session names no activity opens nothing");
    assert.ok(await page.locator("#ck-week .ck-detail svg.ck-splits").count(), "and its splits");
    assert.strictEqual(await card(page), null, "the click put the day's card away");
    assert.strictEqual(asked.length, 0, "opening a run day looks nothing up");
    await page.locator("#ck-week .ck-runlink").click();
    await page.waitForURL(/\/run\/811$/, { timeout: 10000, waitUntil: "commit" });
    assert.deepStrictEqual(asked, ["2026-08-11"], "Open run looks up exactly its day and opens its one run");
    await ctx.close();

    step = "run links: last run";
    ({ ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs, false, archive));
    await page.locator("#ck-last .ck-link").filter({ hasText: "Open run" }).click();
    await page.waitForURL(/\/run\/812$/, { timeout: 10000, waitUntil: "commit" });
    await ctx.close();

    step = "run links: year";
    ({ ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs, false, archive));
    const yearCell = (i) => page.locator("#ck-year rect[data-hb='heat']").nth(i);
    await yearCell(363).click();
    await page.waitForFunction(() => document.querySelector("#ck-year [data-card='heat']")
      && document.querySelector("#ck-year [data-card='heat']").innerText.includes("view this day"), null, { timeout: 10000 });
    await yearCell(362).click();
    await page.waitForFunction(() => /Mon 10 Aug/.test((document.querySelector("#ck-year [data-card='heat']") || {}).innerText || ""), null, { timeout: 5000 });
    assert.ok(!(await page.innerText("#ck-year [data-card='heat']")).includes("view this day"), "a ride with no run opens nothing");
    await page.focus('#ck-year svg[aria-label^="Training days"]');
    await page.keyboard.press("ArrowLeft");
    assert.match(await page.innerText("#ck-year [data-card='heat']"), /Sun 9 Aug/, "the keys walk on across it");

    step = "session links: year, two sessions";
    await page.keyboard.press("Escape");                    // the keys pinned a card over the cells
    await yearCell(344).click();
    await page.locator("#ck-year button.pop-drill").click();
    await page.waitForSelector("#ck-year .ck-yd-run", { timeout: 5000 });
    assert.deepStrictEqual(await page.locator("#ck-year .ck-yd-run").evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
      ["./activity/7062", "./activity/7061"], "a day of two sessions offers both, longest first as everywhere");
    assert.match(await page.innerText("#ck-year .ck-yd"), /Thu 23 Jul · 2 sessions/);
    await page.locator("#ck-year .ck-yd-x").click();
    step = "session links: year, one session";
    await yearCell(346).click();
    await page.locator("#ck-year button.pop-drill").click();
    await page.waitForURL(/\/activity\/7080$/, { timeout: 10000, waitUntil: "commit" });
    await ctx.close();

    step = "session links: week, a run-free day";
    ({ ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs, false, async (p) => {
      await archive(p);
      // the same week, but Monday's ride names its archived activity
      await p.route(/garmin-data\.js(\?.*)?$/, async (r) => {
        const res = await r.fetch();
        const body = (await res.text()).replace('"type":"indoor_cycling","min":45,"hr":140}',
          '"type":"indoor_cycling","min":45,"hr":140,"id":7100}');
        await r.fulfill({ response: res, body });
      });
    }));
    const mon = page.locator("#ck-week button.ck-day[data-tip^='Mon 10 Aug']");
    await mon.click();
    assert.strictEqual(await mon.getAttribute("aria-expanded"), "true", "a run-free day with a linked session opens");
    assert.deepStrictEqual(await page.locator("#ck-week .ck-detail a.ck-sslink").evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
      ["./activity/7100"], "its session opens its own page");
    assert.match(await page.innerText("#ck-week .ck-detail"), /^Mon 10 Aug/, "under the day's name");
    assert.strictEqual(await page.locator("#ck-week .ck-detail .ck-runlink").count(), 0, "a day without a run offers no run");
    await page.locator("#ck-week .ck-detail a.ck-sslink").click();
    await page.waitForURL(/\/activity\/7100$/, { timeout: 10000, waitUntil: "commit" });
    await ctx.close();

    step = "run links: year, a run day with a session";
    ({ ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs, false, archive));
    const seen = urls.length;
    await page.locator("#ck-year rect[data-hb='heat']").nth(363).click();
    await page.locator("#ck-year button.pop-drill").click();
    await page.waitForURL(/\/run\/811$/, { timeout: 10000, waitUntil: "commit" });
    assert.ok(urls.slice(seen).some((u) => u.includes("type=running")), "a run day still looks up its run: " + urls.slice(seen));
    await ctx.close();

    // Felix, 2026-12-15: on a phone the year scrolled sideways inside its own
    // frame, and that frame cropped the day card. It wraps into two bands now.
    step = "the year on a phone: every day on screen, its card never clipped";
    ({ ctx, page } = await openAt(browser, "2026-08-12", PHONE, errs, true, archive));
    const yr = await page.evaluate(() => {
      const g = document.querySelector("#ck-year .ck-yr-grid"), gr = g.getBoundingClientRect();
      const cells = [...document.querySelectorAll("#ck-year rect[data-hb='heat']")].map((r) => r.getBoundingClientRect());
      return { scroller: !!g.closest(".scroller"), sw: g.scrollWidth, cw: g.clientWidth,
        inside: cells.every((c) => c.left >= gr.left - 0.5 && c.right <= gr.right + 0.5),
        rows: new Set(cells.map((c) => Math.round(c.top))).size };
    });
    assert.ok(!yr.scroller && yr.sw <= yr.cw, "the year never scrolls sideways on a phone: " + JSON.stringify(yr));
    assert.ok(yr.inside, "every day of the year is on screen");
    assert.strictEqual(yr.rows, 14, "two bands of seven weekdays");
    for (const k of [0, 4, 6, 26]) {                 // the lower band's Mondays, left edge to right edge
      const i = await page.evaluate((k) => {
        const b = [...document.querySelectorAll("#ck-year rect[data-hb='heat']")].map((r, i) => ({ i, r: r.getBoundingClientRect() }));
        const tops = [...new Set(b.map((x) => Math.round(x.r.top)))].sort((p, q) => p - q);
        const row = b.filter((x) => Math.round(x.r.top) === tops[7]).sort((p, q) => p.r.left - q.r.left);
        return row[Math.min(k, row.length - 1)].i;
      }, k);
      await page.locator("#ck-year rect[data-hb='heat']").nth(i).tap();
      const c = await page.evaluate(() => {
        const card = document.querySelector("#ck-year [data-card='heat']"), r = card.getBoundingClientRect();
        const clips = [];
        for (let el = card.parentElement; el && !el.classList.contains("page-shell"); el = el.parentElement) {
          const cs = getComputedStyle(el);
          if (cs.overflowX !== "visible" || cs.overflowY !== "visible") clips.push(el.className || el.tagName);
        }
        return { left: Math.round(r.left), right: Math.round(r.right), vw: innerWidth, clips, text: card.innerText.split("\n")[0] };
      });
      assert.ok(c.left >= 0 && c.right <= c.vw, "the day card stays on screen: " + JSON.stringify(c));
      assert.deepStrictEqual(c.clips, [], "nothing between the day card and the page clips it (" + c.text + ")");
    }
    await ctx.close();

    step = "run links: race day";
    ({ ctx, page } = await openAt(browser, "2026-08-12", PHONE, errs, true, archive));
    await page.locator("#ck-hero .ck-link").filter({ hasText: "Open run" }).tap();
    await page.waitForSelector("#ck-hero .ck-yd-run", { timeout: 10000 });
    assert.deepStrictEqual(await page.locator("#ck-hero .ck-yd-run").evaluateAll((as) => as.map((a) => a.getAttribute("href"))),
      ["./run/901", "./run/902"], "a day of two runs offers both, in the section that asked");
    assert.strictEqual(await page.locator("#ck-year .ck-yd").count(), 0, "and nowhere else");
    await page.locator("#ck-hero .ck-yd-x").tap();
    assert.strictEqual(await page.locator(".ck-yd").count(), 0, "the chooser dismisses");
    step = "session link on a phone";
    await page.locator("#ck-week button.ck-day[data-tip^='Tue 11 Aug']").tap();
    const ss = await page.locator("#ck-week a.ck-sslink").evaluate((a) => ({
      h: Math.round(a.getBoundingClientRect().height), line: getComputedStyle(a).textDecorationLine }));
    assert.ok(ss.h >= 44, "the session link meets the phone tap floor: " + ss.h + "px");
    assert.match(ss.line, /underline/, "and reads as a link without hover: " + ss.line);
    step = "run links: recent run";
    const row = page.locator("#ck-runs button").first();
    await row.tap();
    await page.locator("#ck-runs .ck-runlink").tap();
    await page.waitForURL(/\/run\/812$/, { timeout: 10000, waitUntil: "commit" });
    await ctx.close();
  }

  // ── any week of the ribbon: arrows, Today, the ribbon (desk), the slider (phone)
  step = "pick a week";
  {
    const title = (page) => page.innerText("#ck-week .ck-wk-title").then((t) => t.replace(/\s+/g, " ").trim());
    const { ctx, page } = await openAt(browser, "2026-07-29", WIDE, errs);
    const today = page.getByRole("button", { name: "Today", exact: true });
    const next = page.getByRole("button", { name: "Next week" });
    assert.strictEqual(await title(page), "This week Wk 2 · 27 Jul – 2 Aug");
    assert.strictEqual(await today.count(), 0, "on this week there is nothing to come back to");
    await next.click();
    assert.strictEqual(await title(page), "Next week Wk 3 · 3–9 Aug · 12 km planned");
    assert.match(await page.innerText("#ck-week"), /Shakeout[\s\S]*Race day — Lakeside/, "the week shows its own sessions");
    assert.strictEqual(await page.locator("#ck-strip .ck-rb-sel").count(), 1, "the ribbon marks the week on show");
    assert.ok(await next.isDisabled(), "the ribbon's last week ends the way on");
    await page.locator("#ck-week .ck-ag-row").last().click();
    assert.strictEqual(await page.locator("#ck-week .ck-ag-row").last().getAttribute("aria-expanded"), "true");
    assert.strictEqual(await page.locator("#ck-week .ck-detail").count(), 1, "a later day opens in place");
    await today.click();
    assert.strictEqual(await title(page), "This week Wk 2 · 27 Jul – 2 Aug", "Today comes back");
    assert.strictEqual(await page.locator("#ck-strip .ck-rb-sel").count(), 0);
    await page.locator("#ck-strip").scrollIntoViewIfNeeded();
    const rb = await page.locator("#ck-strip .ck-rb-pick svg").boundingBox();
    await page.mouse.click(rb.x + rb.width / 6, rb.y + rb.height / 2);
    assert.match(await title(page), /^Last week Wk 1 · 20–26 Jul/, "a click on the ribbon picks its week");
    assert.strictEqual(await page.locator("#ck-week .ck-wk-track").count(), 0, "a desk picks on the ribbon, no second one");
    await ctx.close();
  }
  {
    const title = (page) => page.innerText("#ck-week .ck-wk-title").then((t) => t.replace(/\s+/g, " ").trim());
    const { ctx, page } = await openAt(browser, "2026-07-29", PHONE, errs, true);
    const track = page.getByRole("slider", { name: "Week" });
    assert.strictEqual(await track.getAttribute("aria-valuenow"), "2");
    assert.strictEqual(await track.getAttribute("aria-valuemax"), "3");
    const b = await track.boundingBox();
    await track.tap({ position: { x: b.width - 4, y: b.height / 2 } });
    assert.strictEqual(await title(page), "Next week Wk 3 · 3–9 Aug · 12 km planned", "a tap on the slider picks its week");
    assert.strictEqual(await track.getAttribute("aria-valuetext"), "Next week, Wk 3 · 3–9 Aug · 12 km planned");
    await track.focus();
    await page.keyboard.press("Home");
    assert.match(await title(page), /^Last week/, "the slider takes keys too");
    for (const el of await page.locator("#ck-week .ck-wk-nav button").all()) {
      const r = await el.boundingBox();
      assert.ok(r.width >= 44 && r.height >= 44, "a phone's week buttons are thumb-sized: " + JSON.stringify(r));
    }
    const ribbon = await page.locator("#ck-strip svg.ck-ribbon").boundingBox();
    await page.touchscreen.tap(ribbon.x + ribbon.width - 4, ribbon.y + ribbon.height / 2);
    assert.match(await title(page), /^Last week/, "a phone's top ribbon only shows its card");
    await ctx.close();
  }

  // ── a click focuses the year (its keys work) but draws no ring ─────────────
  step = "year focus";
  {
    const { ctx, page } = await openAt(browser, "2026-08-12", WIDE, errs);
    await page.locator("#ck-year rect[data-hb='heat']").last().click();
    const ring = await page.evaluate(() => { const a = document.activeElement; return a.matches("svg.chart-svg") ? getComputedStyle(a).outlineStyle : "unfocused"; });
    assert.strictEqual(ring, "none", "a mouse focus draws no ring");
    await page.keyboard.press("ArrowLeft");
    assert.match(await page.innerText("#ck-year [data-card='heat']"), /Tue 11 Aug/, "the keys walk on from the click");
    await ctx.close();
  }

  // ── the cockpit renders complete with every /api/* route failing ──────────
  step = "no api";
  {
    const ctx = await browser.newContext({ viewport: PHONE });
    const page = await ctx.newPage();
    const pageErrs = [];
    page.on("pageerror", (e) => pageErrs.push(String(e)));
    await page.clock.setFixedTime(new Date("2026-08-12T08:00:00"));
    await page.route("**/api/**", (route) => route.abort());
    await page.goto(B + "/", { waitUntil: "domcontentloaded" });
    await page.waitForSelector("#ck-strip", { timeout: 20000 });
    for (const k of ["strip", "today", "ready", "last", "stand", "week", "coach", "runs"]) {
      assert.strictEqual(await page.locator(`[data-section="${k}"]`).count(), 1, `no API: the ${k} section renders`);
    }
    assert.deepStrictEqual(pageErrs, [], "no API: no page error");
    await ctx.close();
  }

  // ── a relay leg on race day: no result, the block instead ─────────────────
  step = "relay";
  {
    const t = JSON.parse(JSON.stringify(TELEMETRY));
    t.recentRuns = t.recentRuns.map((r) => (r.date === "2026-08-09" ? { ...r, km: 5.2, time: "24:10" } : r));
    await write(dataDir, t, PLAN);
    const { ctx, page } = await openAt(browser, "2026-08-10", PHONE, errs);
    const hero = await page.innerText("#ck-hero");
    assert.match(hero, /Lakeside block/, "relay: the block summary");
    assert.match(hero, /Sessions done\s*80%/, "relay: sessions done");
    assert.match(hero, /Race day\s*5.2 km/, "relay: what race day was");
    assert.ok(!/1:58|PB/.test(hero), "relay: no result is graded");
    await contract(page, "relay", false);
    await ctx.close();
  }

  // ── no race, no block, no athlete note ────────────────────────────────────
  step = "no race";
  {
    const plan = JSON.parse(JSON.stringify(PLAN));
    plan.race = null;
    plan.block = [];
    delete plan.coach.athleteNote;
    await write(dataDir, TELEMETRY, plan);
    for (const vp of [PHONE, WIDE]) {
      const { ctx, page } = await openAt(browser, "2026-08-12", vp, errs);
      const label = "no race @" + vp.width;
      assert.strictEqual(await page.getAttribute("#cockpit", "data-phase"), "open", label);
      const m = await contract(page, label, vp === WIDE);
      assert.ok(!/goal|Last race/i.test(m.text), label + ": nothing claims a race");
      assert.strictEqual(await page.locator(".ck-count, .ck-cd-n").count(), 0, label + ": no countdown");
      assert.strictEqual((await page.textContent("#ck-coach .ck-note")).trim(), "Three weeks to the half. Hold the pace.",
        label + ": without an athlete note, the headline");
      await page.click("#ck-coach button:has-text('Full note')");
      await page.waitForSelector(".sheet[role='dialog']", { timeout: 5000 });
      const full = await page.innerText(".sheet");
      assert.match(full, /Three weeks to the half/, label + ": the full note carries the headline");
      assert.match(full, /Second paragraph/, label + ": and every paragraph");
      await page.keyboard.press("Escape");
      await page.waitForSelector(".sheet[role='dialog']", { state: "detached", timeout: 5000 });
      assert.deepStrictEqual(await reds(page), [], label + ": no red");
      await ctx.close();
    }
  }

  assert.deepStrictEqual(errs, [], "no console errors and no page errors");
  console.log("ALL PASS");
} catch (e) {
  failed = true;
  console.error("FAIL at step '" + step + "':", e.message);
  if (errs.length) console.error("console:\n  " + errs.slice(0, 8).join("\n  "));
} finally {
  if (browser) await browser.close().catch(() => {});
  server.kill();
  await rm(dataDir, { recursive: true, force: true }).catch(() => {});
}
process.exit(failed ? 1 : 0);
