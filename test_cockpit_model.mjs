// test_cockpit_model.mjs — what the cockpit shows in each season phase, in node.
//
// One synthetic athlete with a three-week block to a half marathon, read at
// dates that put it in every phase; plus the shapes a real instance can have
// (no race, an empty block, no data at all, a relay leg on race day).
import assert from "node:assert";
import { cockpitModel, shortRace, parseTime } from "./cockpit-model.js";

const DAY = 86400000;
const iso = (d) => new Date(d).toISOString().slice(0, 10);
const back = (end, n) => iso(Date.parse(end + "T00:00:00Z") - n * DAY);
const run = (date, km, extra = {}) => ({ date, type: "Run", km, time: "40:00", pace: 360, hr: 150, cad: 166,
  detail: { splits: Array.from({ length: Math.round(km) }, (_, i) => ({ km: i + 1, pace: 350 + i, hr: 140 + i * 3 })),
    hrSeries: [130, 150], driftBpm: 4, zoneMin: [5, 20, 10, 2, 0], tempC: 18, te: 3.1 }, ...extra });
const day = (date, dow, kind, title, km = 0, more = {}) => ({ day: dow, date, kind, title, load: "Easy", km, detail: title + " detail", ...more });

let athlete = function (over = {}) {
  const SYNC = "2026-08-12";
  return {
    today: SYNC,
    profile: { name: "Testa" },
    race: { name: "Lakeside Half Marathon", location: "Lakeside", date: "2026-08-09", distanceKm: 21.1,
            goalTime: "1:59:59", goalPaceSecPerKm: 341 },
    block: [
      { wk: "Wk 1", mon: "2026-07-20", sun: "2026-07-26", phase: "Build", km: 40, days: null },
      { wk: "Wk 2", mon: "2026-07-27", sun: "2026-08-02", phase: "Peak", km: 42, days: [
        day("2026-07-27", "Mon", "rest", "Rest"),
        day("2026-07-28", "Tue", "run", "Easy + Strides · pre-TT", 6, { zone: "Z2", pace: "6:10" }),
        day("2026-07-29", "Wed", "run", "5K Time Trial", 8, { zone: "Z4–Z5", load: "Hard" }),
        day("2026-07-30", "Thu", "strength", "Strength · Legs"),
        day("2026-07-31", "Fri", "run", "Easy Run", 6, { zone: "Z2" }),
        day("2026-08-01", "Sat", "cross", "Easy Bike", 0, { detail: "45 min easy spin" }),
        day("2026-08-02", "Sun", "run", "Long Run", 18, { zone: "Z2" }),
      ] },
      { wk: "Wk 3", mon: "2026-08-03", sun: "2026-08-09", phase: "Race", km: 12, days: [
        day("2026-08-03", "Mon", "rest", "Rest"),
        day("2026-08-04", "Tue", "run", "Race-Pace Tune-up", 6, { zone: "Z3", pace: "5:41" }),
        day("2026-08-05", "Wed", "rest", "Rest"),
        day("2026-08-06", "Thu", "run", "Easy Opener", 4, { zone: "Z2" }),
        day("2026-08-07", "Fri", "rest", "Rest"),
        day("2026-08-08", "Sat", "run", "Shakeout", 2, { zone: "Z1" }),
        day("2026-08-09", "Sun", "run", "RACE — Lakeside Half Marathon", 21.1, { zone: "Race", load: "Hard" }),
      ] },
    ],
    readiness: { score: 70, status: "Moderate", hrv: 60, restingHR: 50, sleepHours: 7.1, trainingLoad: 300, loadStatus: "Productive" },
    history: { sleep: Array.from({ length: 14 }, (_, i) => ({ hours: 7 + (i % 3) * 0.3, hrv: 55 + i })) },
    // a run every other day, a long one every Sunday-ish, the whole year to the sync day
    heatmapKm: Array.from({ length: 365 }, (_, i) => (i % 7 === 0 ? 16 : i % 2 ? 7 : 0)),
    hrZones: [{ z: 1, lo: 110, hi: 130 }, { z: 2, lo: 130, hi: 145 }, { z: 3, lo: 145, hi: 160 }, { z: 4, lo: 160, hi: 175 }, { z: 5, lo: 175, hi: 195 }],
    predictions: { fiveK: "24:30", tenK: "51:00", halfNow: "1:55:00" },
    insights: { bestEfforts: { allTime: {
      fiveK: { sec: 1500, date: "2026-07-29", activityId: 11 }, tenK: { sec: 3200, date: "2026-06-01", activityId: 12 },
      half: { sec: 7110, date: "2026-08-09", activityId: 99 } } } },
    recentRuns: [
      run("2026-08-12", 6),                                     // the sync day: later than some readings
      run("2026-08-11", 5),
      run("2026-08-09", 21.2, { time: "1:58:30", pace: 337, hr: 165 }),
      run("2026-08-06", 4),
    ],
    compliance: { days: [
      { date: "2026-07-29", plannedKind: "run", plannedKm: 8, title: "5K Time Trial", status: "done", actualKm: 8.4, actualPaceS: 330, actualHr: 170 },
      { date: "2026-07-29", plannedKind: null, plannedKm: null, title: null, status: "unplanned", actualKm: 3, actualPaceS: 420, actualHr: 130 },
      { date: "2026-07-28", plannedKind: "run", plannedKm: 6, title: "Easy + Strides · pre-TT", status: "missed" },
    ] },
    blockLens: { past: [{ raceName: "Lakeside Half Marathon", raceDate: "2026-08-09", weeksTotal: 3, percentExecuted: 80, kmPlanned: 90, kmActual: 85 }] },
    coach: { headline: "Three weeks to the half. Hold the pace.", note: "Long note. More.", athleteNote: "Keep the long run easy and sleep early this week.",
      log: [
        { date: "2026-07-20", text: "Block written. Three weeks to Lakeside." },
        { date: "2026-08-02", text: "Long run cut to 16 km. You were tired.", line: "Long run cut to 16 km" },
        { date: "2026-07-27", text: "TT moved to Wednesday! Fresher legs." },
        { date: "2026-08-20", text: "A change written ahead of its day." },
        { date: "2026-07-25", text: "Strides added." },
      ] },
    ...over,
  };
}
// the day the plan says was missed has no km in the daily series either
const athleteBase = athlete;
athlete = (over) => {
  const d = athleteBase(over);
  if (Array.isArray(d.heatmapKm)) d.heatmapKm[364 - 15] = 0;      // 2026-07-28
  return d;
};

// no string anywhere in what the page draws may read NaN / undefined / null
function clean(model, label) {
  const walk = (v, path) => {
    if (typeof v === "string") assert.ok(!/\b(NaN|undefined|null)\b/.test(v), `${label}: ${path} = "${v}"`);
    else if (typeof v === "number") assert.ok(Number.isFinite(v), `${label}: ${path} = ${v}`);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, path + "[" + i + "]"));
    else if (v && typeof v === "object") for (const k of Object.keys(v)) if (k !== "day" && k !== "season") walk(v[k], path + "." + k);
  };
  walk(model, "model");
}

// ── building ────────────────────────────────────────────────────────────────
{
  const m = cockpitModel(athlete(), "2026-07-29");
  clean(m, "building");
  assert.equal(m.phase, "building");
  assert.equal(m.strip.word, "Building");
  assert.deepEqual(m.strip.facts, [["Week", "2 of 3"], ["Phase", "Peak"]]);
  assert.deepEqual(m.strip.count, { n: 11, unit: "days", label: "Lakeside, 9 Aug" });
  const wk = m.strip.ribbon.weeks;
  assert.equal(wk[0].mon, "2026-07-20", "the ribbon starts with the block");
  assert.equal(wk[wk.length - 1].flag, "Race", "the race week carries the flag");
  assert.deepEqual(wk.filter((w) => w.gate).map((w) => [w.mon, w.gate]), [["2026-07-27", "5K"]], "one gate: the TT, not the day before it");
  assert.deepEqual(wk.filter((w) => w.now).map((w) => w.mon), ["2026-07-27"]);
  assert.equal(m.strip.ribbon.future, 0, "a season with a goal has no open future");
  assert.equal(m.today.kind, "plan");
  assert.equal(m.today.title, "5K Time Trial");
  assert.equal(m.today.zone, 5, "Z4–Z5: the hardest part counts");
  assert.equal(m.today.ceiling, 3, "Moderate readiness: ready for Z3");
  assert.equal(m.week.mode, "plan");
  assert.equal(m.week.days.length, 7);
  const tue = m.week.days[1], wed = m.week.days[2];
  assert.ok(tue.missed, "a missed plan day is marked missed (drawn dashed, never red)");
  assert.equal(wed.done, 11.4, "a planned and an extra run on one day: both count");
  assert.ok(wed.today);
  assert.equal(wed.title, "5K Time Trial", "a planned day is named by its session");
  assert.equal(wed.size, "11.4 km", "a day run states what was run");
  assert.equal(tue.size, tue.plan + " km", "a missed day states what was planned");
  assert.ok(wed.detail && Array.isArray(wed.detail.segments), "a planned day carries what opens under it");
  assert.equal(m.today.detail.segments.length, wed.detail.segments.length, "today's details are the same day's");
  assert.deepEqual(m.today.zones[1], { z: 2, name: "Endurance", lo: 130, hi: 145 }, "the zone scale knows each zone's bpm");
  assert.deepEqual(wed.tip.split("\n").slice(0, 2), ["Wed 29 Jul · today", "5K Time Trial · 8 km planned"],
    "a day's card names the date and the plan");
  assert.ok(/missed$/.test(tue.tip), "and a miss");
  const gateWk = wk.find((w) => w.gate);
  assert.deepEqual(gateWk.tip.split("\n"), ["Wk 2 · 27 Jul – 2 Aug", gateWk.done + " km of 42 planned", "Peak", "5K Time Trial"],
    "a ribbon week's card: dates, km against the plan, phase, the gate's session");
  assert.equal(m.year.cells.length, 365, "the year: one cell a day");
  assert.equal(m.year.cells[364].date, "2026-08-12", "ending on the sync day");
  assert.equal(m.year.cells[0].date, back("2026-08-12", 364));
  assert.deepEqual([m.year.cells[364].lvl, m.year.cells[363].lvl, m.year.cells[362].lvl], [4, 2, 0], "16 km, 7 km, rest");
  // the shades are this athlete's own: a year of short runs uses the whole ramp
  const shortYear = (kms) => cockpitModel({ ...athlete(), heatmapKm: kms }, "2026-07-29").year.cells.map((c) => c.lvl);
  assert.deepEqual(shortYear([0, 2, 3, 4, 5]), [0, 1, 2, 3, 4], "2–5 km runs span every shade");
  assert.deepEqual(shortYear([4, 4, 4, 0]), [3, 3, 3, 0], "equal runs sit mid-ramp");
  assert.deepEqual(shortYear([5, 0]), [3, 0], "a lone run too");
  assert.equal(m.year.runDays, m.year.cells.filter((c) => c.km > 0).length);
  assert.equal(m.last.plan.label, "5K Time Trial", "the planned entry judges the day, not the extra run");
  assert.deepEqual(m.stand.rows.map((r) => [r.dist, r.goal]), [["5K", null], ["10K", null], ["Half", 7199], ["Marathon", null]],
    "the goal sits on its own distance only");
  const mar = m.stand.rows[3];
  assert.ok(mar.est && mar.now === Math.round(6900 * Math.pow(2, 1.06)), "the marathon is a dashed Riegel estimate from the half");
  assert.equal(m.countdown, null);
  assert.equal(m.debrief, null);
  assert.equal(m.open, null);
}

// ── any week of the ribbon can be on show ───────────────────────────────────
{
  const at = (weekMon) => cockpitModel(athlete(), "2026-07-29", { weekMon });
  const sel = (m) => m.strip.ribbon.weeks.filter((w) => w.sel).map((w) => w.mon);
  const home = at(null);
  assert.deepEqual([home.week.nav.title, home.week.nav.when, home.week.nav.home], ["This week", "Wk 2 · 27 Jul – 2 Aug", true]);
  assert.deepEqual([home.week.nav.prev, home.week.nav.next], ["2026-07-20", "2026-08-03"], "the arrows step to the ribbon's neighbours");
  assert.deepEqual(sel(home), [], "this week needs no second mark on the ribbon");

  const next = at("2026-08-03");
  clean(next, "next week");
  assert.deepEqual([next.week.nav.title, next.week.nav.when, next.week.nav.next], ["Next week", "Wk 3 · 3–9 Aug · 12 km planned", null],
    "a later week: how far ahead, its dates and its planned km; the ribbon's last week ends the way on");
  assert.equal(next.week.mode, "plan");
  assert.equal(next.week.days[6].title, "RACE — Lakeside Half Marathon", "it shows its own sessions");
  assert.ok(next.week.days[6].detail, "which open in place");
  assert.deepEqual(sel(next), ["2026-08-03"], "the ribbon marks the week on show");
  assert.equal(next.today.title, "5K Time Trial", "today stays today");

  const prev = at("2026-07-20");
  assert.equal(prev.week.nav.title, "Last week");
  assert.equal(prev.week.nav.prev, null, "the ribbon's first week ends the way back");
  assert.ok(/^Wk 1 · 20–26 Jul · [\d.]+ of 40 km$/.test(prev.week.nav.when), "a past week: what was run of the plan — " + prev.week.nav.when);

  assert.equal(at("2026-07-27").week.nav.home, true, "picking this week is this week");
  assert.equal(at("2026-09-07").week.nav.home, true, "a week off the ribbon falls back to this week");
  assert.equal(at("2026-07-21").week.nav.home, true, "so does a day that is no Monday");
}
{
  const at = (weekMon) => cockpitModel(athlete(), "2026-09-15", { weekMon });
  const home = at(null).week;
  assert.deepEqual([home.mode, home.nav.title, home.nav.when, home.nav.next], ["rolling", "Last 7 days", "", null],
    "the open season: the last seven days, and nothing ahead to step to");
  const last = at("2026-09-07").week;
  assert.deepEqual([last.mode, last.nav.title, last.days[0].date, last.days[6].date], ["days", "Last week", "2026-09-07", "2026-09-13"],
    "a week back is a calendar week");
  const race = at("2026-08-03").week;
  assert.deepEqual([race.mode, race.nav.title, race.wk], ["plan", "6 weeks ago", "Wk 3"], "a block week in the past shows its plan");
  assert.equal(at("2026-09-21").week.nav.home, true, "the open future cannot be picked");
}

// ── race week ───────────────────────────────────────────────────────────────
{
  const m = cockpitModel(athlete(), "2026-08-05");
  clean(m, "raceWeek");
  assert.equal(m.phase, "raceWeek");
  assert.equal(m.strip.count, null, "in race week the countdown is the hero, not the strip");
  assert.deepEqual(m.strip.facts, [["Week", "3 of 3"], ["Race", "Lakeside"]]);
  assert.equal(m.countdown.n, 4);
  assert.equal(m.countdown.goal, "1:59:59");
  assert.equal(m.countdown.goalPace, "5:41");
  assert.equal(m.countdown.days.length, 7);
  assert.ok(m.countdown.days[6].race && m.countdown.days[6].zone === 5, "race day: flagged, the strongest mark");
  assert.equal(m.countdown.days[1].zone, 3, "race pace is not the race");
  assert.equal(m.week, null, "the race week is drawn in the hero");
  assert.equal(m.today.title, "Rest");
  assert.equal(m.ready.loadStatus, "planned low", "a taper week relabels Garmin's load status");
  assert.equal(cockpitModel(athlete(), "2026-08-09").countdown.n, 0, "race day");
}

// ── race done, with a result ────────────────────────────────────────────────
{
  const m = cockpitModel(athlete(), "2026-08-11");
  clean(m, "raceDone");
  assert.equal(m.phase, "raceDone");
  assert.equal(m.debrief.kind, "result");
  assert.equal(m.debrief.time, "1:58:30");
  assert.equal(m.debrief.goal, "1:59:59");
  assert.ok(m.debrief.pb, "the half best effort was set on race day");
  assert.equal(m.debrief.planPace, 341);
  assert.equal(m.debrief.splits.length, 21);
  assert.equal(m.last.date, "Tue 11 Aug", "the last run is the one after the race; a run after today is not shown");
  assert.ok(m.stand.rows.every((r) => r.goal == null), "no goal flag once the race is run");
  // everything that stands for a run knows which run: a PB its id, the rest
  // their date for the page's archive lookup
  assert.deepEqual(m.stand.rows.map((r) => r.pbId), ["11", "12", "99", null], "a PB carries the run that set it");
  assert.equal(m.debrief.iso, "2026-08-09");
  assert.equal(m.last.iso, "2026-08-11");
  assert.ok(m.runs.length && m.runs.every((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.iso)), "every recent run carries its date");
  assert.deepEqual(m.strip.facts, [["Race", "Lakeside, Sun 9 Aug"], ["Block", "3 weeks"]]);
  assert.equal(m.strip.ribbon.future, 4);
  assert.ok(m.runs.every((r) => r.date !== "12 Aug"), "recent runs stop at today");
  const mon = m.week.days.find((d) => d.date === "2026-08-11");
  assert.deepEqual(mon.zones, [5, 20, 10, 2, 0], "a run day's bar is split by its minutes in each zone");
  assert.deepEqual(m.last.splits[0], { pace: 350, zone: 2, hr: 140, km: 1 }, "a split carries its heart rate for its card");
  assert.match(mon.tip, /^Tue 11 Aug · today\n5 km · 6:00 \/km · HR 150\nZ1 5 · Z2 20 · Z3 10 · Z4 2 min$/);
}

// ── race done, no result (a relay leg) ──────────────────────────────────────
{
  const d = athlete();
  d.recentRuns = d.recentRuns.map((r) => (r.date === "2026-08-09" ? { ...r, km: 5.2, time: "24:10" } : r));
  const m = cockpitModel(d, "2026-08-10");
  clean(m, "raceDone/relay");
  assert.equal(m.debrief.kind, "block", "5.2 km of a 21.1 km race is no result");
  assert.equal(m.debrief.title, "Lakeside block");
  assert.deepEqual(m.debrief.facts, [["Weeks", "3"], ["Sessions done", "80%"], ["Km run", "85", "of 90"], ["Race day", "5.2 km"]]);
  assert.equal(m.last, null, "race day is the hero; it is not repeated as the last run");
}

// ── open ────────────────────────────────────────────────────────────────────
{
  const m = cockpitModel(athlete(), "2026-09-15");
  clean(m, "open");
  assert.equal(m.phase, "open");
  assert.equal(m.strip.word, "Open");
  assert.equal(m.strip.count, null, "no goal: no countdown");
  assert.deepEqual(m.strip.facts, [["Last race", "Lakeside, 9 Aug"]]);
  assert.equal(m.strip.ribbon.weeks.length, 26);
  assert.equal(m.strip.ribbon.future, 8, "the open season ahead is drawn");
  assert.equal(m.strip.ribbon.futureLabel, "open");
  assert.ok(m.stand.rows.every((r) => r.goal == null), "no goal anywhere");
  assert.equal(m.today.kind, "free");
  assert.equal(m.today.title, "Free day");
  assert.ok(m.open && m.open.usual && m.open.usual.lo <= m.open.usual.hi, "your usual week, from the complete weeks");
  assert.equal(m.week.mode, "rolling");
  assert.equal(m.open.longAgo, 34, "days past the last sync are no data, not rest: the 16 km on the sync day still counts");
  assert.equal(m.countdown, null);
  assert.equal(m.debrief, null);
}

// ── no race at all, an empty block ──────────────────────────────────────────
{
  const m = cockpitModel(athlete({ race: null, block: [], blockLens: null }), "2026-08-12");
  clean(m, "no race");
  assert.equal(m.phase, "open");
  assert.deepEqual(m.strip.facts, [], "no race and no last race: nothing claimed");
  assert.equal(m.strip.count, null);
  assert.ok(m.strip.ribbon.weeks.every((w) => !w.flag && !w.gate));
  assert.equal(m.today.title, "Free day");
  assert.equal(m.week.mode, "rolling");
  assert.equal(m.open.hardAgo, null, "no run in the list had ten minutes at Z4–Z5");
  assert.equal(m.open.longAgo, 0, "a 16 km day today is a long run");
  const m2 = cockpitModel(athlete({ race: undefined }), "2026-07-29");
  assert.equal(m2.phase, "open");
  assert.equal(m2.week.mode, "plan", "a plan week with no race still shows its days");
}

// ── nothing at all ──────────────────────────────────────────────────────────
{
  const m = cockpitModel({}, "2026-08-01");
  clean(m, "empty");
  assert.equal(m.phase, "open");
  assert.equal(m.ready, null);
  assert.equal(m.last, null);
  assert.equal(m.stand, null);
  assert.equal(m.coach, null);
  assert.deepEqual(m.runs, []);
  assert.equal(m.open.usual, null, "no history is not a usual week yet");
  assert.doesNotThrow(() => cockpitModel(null, "2026-08-01"));
}

// ── coach ───────────────────────────────────────────────────────────────────
{
  const m = cockpitModel(athlete(), "2026-08-05");
  assert.equal(m.coach.note, "Keep the long run easy and sleep early this week.", "the athlete's own note first");
  assert.deepEqual(m.coach.changes, [
    { date: "2 Aug", line: "Long run cut to 16 km" },
    { date: "27 Jul", line: "TT moved to Wednesday!" },
    { date: "25 Jul", line: "Strides added." },
  ], "three changes, newest first, the authored line else the first sentence, none dated after today");
  assert.equal(m.coach.total, 5);
  assert.equal(m.coach.date, "2 Aug");
  assert.equal(m.coach.clamp, false, "the athlete's note shows whole");
  assert.equal(m.coach.hasFull, false, "and the coach's prose does not sit behind it");
  const d = athlete();
  delete d.coach.athleteNote;
  const f = cockpitModel(d, "2026-08-05").coach;
  assert.equal(f.note, "Three weeks to the half. Hold the pace.", "else the headline");
  assert.equal(f.clamp, true, "clamped");
  assert.equal(f.hasFull, true, "with the coach's note one tap away");
}

// ── readiness: doubt is drawn ───────────────────────────────────────────────
{
  const d = athlete({ readiness: { score: 32, status: "Low", hrv: 87, sleepHours: 2.2, trainingLoad: 12, loadStatus: "Detraining" } });
  const r = cockpitModel(d, "2026-07-29").ready;
  assert.ok(r.suspect, "2.2 h of sleep is suspect");
  assert.equal(r.rhr, null, "a watch without resting HR shows none");
  assert.equal(r.ceiling, 2);
  assert.equal(r.loadStatus, "Detraining", "a full plan week is not planned low");
  assert.equal(cockpitModel(athlete({ readiness: null }), "2026-07-29").ready, null);
  assert.equal(cockpitModel(athlete({ readiness: { score: 60, status: "Primed" } }), "2026-07-29").today.ceiling, null,
    "a calibrating watch's score label is no readiness level: no bracket");
}

// ── one PB source, and bad data excluded ────────────────────────────────────
{
  const rows = cockpitModel(athlete({ dataExclusions: [99, { activityId: 11 }] }), "2026-07-29").stand.rows;
  assert.equal(rows.find((r) => r.dist === "Half").pb, null);
  assert.equal(rows.find((r) => r.dist === "5K").pb, null);
  assert.equal(rows.find((r) => r.dist === "10K").pb, 3200);
  const legacy = athlete({ personalBests: { half: { time: "2:30:00" } }, insights: {} });
  assert.ok(cockpitModel(legacy, "2026-07-29").stand.rows.every((r) => r.pb == null), "personalBests is never read for display");
}

// ── other sessions: strength, bike and other days in the year and the week ──
{
  const S = (date, kind, min, type = kind === "cross" ? "indoor_cycling" : kind === "strength" ? "strength_training" : "hiking", hr = 120) =>
    ({ date, kind, type, min, hr });
  const withS = (list) => cockpitModel(athlete({ otherSessions: list }), "2026-08-12");
  const plain = cockpitModel(athlete(), "2026-08-12");
  const m = withS([S("2026-08-12", "strength", 59), S("2026-08-10", "cross", 45), S("2026-08-10", "strength", 30),
                   S("2026-08-04", "cross", 40), { date: "bad" }, S("2027-01-01", "strength", 50),
                   { ...S("2026-08-11", "strength", 40), min: "40" }, { ...S("2026-08-11", "run", 40) }]);
  clean(m, "other sessions");
  const cell = (iso) => m.year.cells.find((c) => c.date === iso);
  assert.deepEqual(m.year.cells.map((c) => [c.date, c.km, c.lvl]), plain.year.cells.map((c) => [c.date, c.km, c.lvl]), "run shades never move");
  assert.equal(m.year.km, plain.year.km); assert.equal(m.year.runDays, plain.year.runDays);
  assert.equal(cell("2026-08-12").kind, "strength");
  assert.equal(cell("2026-08-10").kind, "cross", "the kind with the most minutes leads");
  assert.deepEqual(cell("2026-08-10").sessions.map((s) => s.kind), ["cross", "strength"]);
  assert.deepEqual(m.year.days, { strength: 2, cross: 2, other: 0 });
  assert.equal(cell("2026-08-11").kind, null, "malformed entries are skipped"); assert.deepEqual(cell("2026-08-11").sessions, []);
  assert.deepEqual(plain.year.days, { strength: 0, cross: 0, other: 0 });
  assert.deepEqual(cockpitModel(athlete({ otherSessions: [] }), "2026-08-12").year, plain.year, "empty = absent");
  assert.deepEqual(cockpitModel(athlete({ otherSessions: [] }), "2026-08-12").week, plain.week, "empty = absent, the week too");
  // minutes summed per kind: two short lifts outweigh one longer ride
  const summed = withS([S("2026-08-10", "strength", 30), S("2026-08-10", "strength", 30), S("2026-08-10", "cross", 45)]);
  assert.equal(summed.year.cells.find((c) => c.date === "2026-08-10").kind, "strength");
  // the week: this week's days carry their sessions, a browsed week carries its own
  const d12 = m.week.days.find((d) => d.date === "2026-08-12");
  assert.deepEqual(d12.sessions.map((s) => s.kind), ["strength"]);
  assert.ok(d12.tip.includes("Strength · 59 min · 120 bpm"));
  assert.equal(d12.word, "16", "a day with a run keeps its km");
  const d10 = m.week.days.find((d) => d.date === "2026-08-10");   // index 362: run-free in this fixture
  assert.ok(!/no run/.test(d10.tip), "a day with a session is not a day without anything");
  assert.deepEqual(d10.tip.split("\n").slice(1), ["Bike · 45 min · 120 bpm", "Strength · 30 min · 120 bpm"]);
  assert.deepEqual([d10.word, d10.title, d10.size], ["45′", "Bike", "45 min"], "an unplanned day names its longest session");
  const browsed = cockpitModel(athlete({ otherSessions: [S("2026-08-04", "cross", 40)] }), "2026-08-12", { weekMon: "2026-08-03" });
  assert.equal(browsed.week.nav.home, false, "2026-08-03 is a browsed week, not the home week");
  assert.deepEqual(browsed.week.days.find((d) => d.date === "2026-08-04").sessions.map((s) => s.kind), ["cross"]);
  // a planned rest day with a session keeps the plan's title and borrows the session's size
  const rest = cockpitModel(athlete({ otherSessions: [S("2026-07-27", "strength", 59)] }), "2026-07-29").week.days[0];
  assert.deepEqual([rest.title, rest.size, rest.sessions.length], ["Rest", "59 min", 1]);
  // the race week: a planned run day with a lift and no run keeps the plan's km as its label
  const rw = cockpitModel(athlete({ otherSessions: [S("2026-08-04", "strength", 45)] }), "2026-08-05");
  const tue = rw.countdown.days.find((d) => d.date === "2026-08-04");
  assert.deepEqual([tue.done, tue.plan, tue.sessions.length], [0, 6, 1]);
  assert.equal(tue.word, "6", "a lift never stands in for the planned km");
  // a day after today has no sessions yet, even if the telemetry ran ahead
  const ahead = cockpitModel(athlete({ otherSessions: [S("2026-07-30", "strength", 59)] }), "2026-07-29").week.days[3];
  assert.deepEqual([ahead.date, ahead.sessions], ["2026-07-30", []]);
}

// ── helpers ─────────────────────────────────────────────────────────────────
assert.equal(shortRace("Filderstadt-Halbmarathon"), "Filderstadt");
assert.equal(shortRace("Semi-Marathon Côte Indigo"), "Côte Indigo");
assert.equal(shortRace("Allgäu Panorama Halbmarathon"), "Allgäu Panorama");
assert.equal(shortRace("Marathon"), "Marathon");
assert.equal(parseTime("1:57:02"), 7022);
assert.equal(parseTime("23:33"), 1413);
assert.equal(parseTime(null), null);
assert.equal(back("2026-08-12", 1), "2026-08-11");

console.log("test_cockpit_model: ok");
