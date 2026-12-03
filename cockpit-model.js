// cockpit-model.js — everything the cockpit shows, as plain data.
//
// cockpitModel(D, today, { weekMon }) reads the merged athlete data and the live
// local date (and the Monday of a week picked on the ribbon, if any) and
// returns what each section draws: numbers, labels and mark inputs, no
// DOM and no React. The page renders it; test_cockpit_model.mjs drives it in
// node. Absent data yields an absent section (null), never a dash.

import { seasonOf, daysBetween } from "./season.js";
import { zoneFloors, hrZoneOf } from "./intensity.js";
import {
  readyCeiling, isSuspectSleep, usualWeek, plannedLow, gatesOf, raceResult, planZone,
  zoneOfRun, isHardRun, longRunKm, dailyKm, weekKm, completeWeeks,
  addDays, mondayOf, USUAL_WEEKS, PLANNED_LOW_WEEKS,
} from "./season-rules.js";
import { KINDS, sessionLabel, sessionLine, sessionsByDate } from "./sport-kinds.js";
export { KINDS, kindFill, sessionLabel, sessionLine } from "./sport-kinds.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dateOf = (iso) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)));
export const dMon = (iso) => { const d = dateOf(iso); return d.getUTCDate() + " " + MON[d.getUTCMonth()]; };
export const wdMon = (iso) => DOW[dateOf(iso).getUTCDay()] + " " + dMon(iso);
const dMonY = (iso) => dMon(iso) + " " + iso.slice(0, 4);
// a week's dates, Monday to Sunday: "7–13 Dec", or "28 Dec – 3 Jan" across a month
const span = (mon) => {
  const a = dMon(mon), b = dMon(addDays(mon, 6));
  return a.split(" ")[1] === b.split(" ")[1] ? a.split(" ")[0] + "–" + b : a + " – " + b;
};
const dow = (iso) => DOW[dateOf(iso).getUTCDay()];
const num = (x) => typeof x === "number" && Number.isFinite(x);
const r1 = (x) => Math.round(x * 10) / 10;
export const fmtKm = (km) => String(r1(km));
export const fmtPace = (s) => Math.floor(s / 60) + ":" + String(Math.round(s % 60)).padStart(2, "0");
export function fmtTime(sec) {
  const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? h + ":" + String(m).padStart(2, "0") + ":" + String(ss).padStart(2, "0") : m + ":" + String(ss).padStart(2, "0");
}
export function parseTime(t) {
  if (num(t)) return t;
  const m = /^\s*(?:(\d+):)?(\d{1,2}):(\d{2})\s*$/.exec(String(t || ""));
  return m ? (+(m[1] || 0)) * 3600 + (+m[2]) * 60 + (+m[3]) : null;
}
// "Filderstadt-Halbmarathon" → "Filderstadt", "Semi-Marathon Côte Indigo" → "Côte Indigo"
export function shortRace(name) {
  const s = String(name || "")
    .replace(/[-\s]*(half[-\s]?marathon|halbmarathon|semi[-\s]?marathon|marathon|halfmarathon)[-\s]*/gi, " ")
    .replace(/\s+/g, " ").trim();
  return s || String(name || "").trim();
}
const agoText = (n) => (n <= 0 ? "today" : n === 1 ? "yesterday" : n + " days ago");
const firstSentence = (t) => {
  const s = String(t || "").replace(/\s+/g, " ").trim();
  const m = /^(.+?[.!?])(\s|$)/.exec(s);
  return m ? m[1] : s;
};

// the planned day on a date, wherever in the block it sits
function planDayOn(block, iso) {
  for (const w of block) for (const d of (w && Array.isArray(w.days)) ? w.days : []) if (d && d.date === iso) return d;
  return null;
}
// The five heart-rate zones with their names and bpm: the watch's own when the
// telemetry carries them, else the %maxHR floors intensity.js falls back to.
const ZONE_NAME = ["Recovery", "Endurance", "Tempo", "Threshold", "VO2 max"];
function zoneBands(data, floors) {
  const hz = (Array.isArray(data.hrZones) ? data.hrZones : [])
    .filter((z) => z && num(z.lo) && z.z >= 1 && z.z <= 5).sort((a, b) => a.z - b.z);
  if (hz.length === 5) return hz.map((z) => ({ z: z.z, name: String(z.label || ZONE_NAME[z.z - 1]), lo: z.lo, hi: num(z.hi) ? z.hi : null }));
  if (!floors) return null;
  const max = data.profile && num(data.profile.maxHR) ? data.profile.maxHR : null;
  return floors.map((lo, i) => ({ z: i + 1, name: ZONE_NAME[i], lo, hi: i < 4 ? floors[i + 1] : max }));
}
// minutes per zone over a day's runs, or null when no run carried them
function zoneMinutes(dayRuns) {
  const sum = [0, 0, 0, 0, 0];
  let any = false;
  for (const r of dayRuns) {
    const zm = r.detail && Array.isArray(r.detail.zoneMin) ? r.detail.zoneMin : null;
    if (!zm) continue;
    zm.slice(0, 5).forEach((m, i) => { if (num(m) && m > 0) { sum[i] += m; any = true; } });
  }
  return any ? sum : null;
}
const runLine = (km, pace, hr) => [num(km) && km > 0 ? fmtKm(km) + " km" : null, num(pace) ? fmtPace(pace) + " /km" : null,
  num(hr) ? "HR " + hr : null].filter(Boolean).join(" · ");

// "Côte Indigo, 25 Apr"; a race without a name is just its date
const named = (name, date) => (name ? name + ", " + date : date);

// A planned day's duration: its km for a run, else the minutes its text names.
function durationOf(day) {
  if (day.kind === "run" && num(day.km) && day.km > 0) return fmtKm(day.km) + " km";
  const m = /(~?\d+(?:–\d+)?)\s*min\b/.exec([day.detail, day.title].filter(Boolean).join(" "));
  return m ? m[1] + " min" : null;
}
function targetOf(day) {
  const pace = day.pace ? String(day.pace) : "";
  const parts = [];
  if (pace) parts.push(/\d:\d\d/.test(pace) ? pace + " /km" : pace);
  if (day.zone && !/race/i.test(day.zone)) parts.push(day.zone);
  return parts.join(" · ") || null;
}
// a day's word under its bar when it carries no km: its own title if short
const KIND_WORD = { strength: "Strength", cross: "Cross", rest: "Rest", run: "Run" };
function dayWord(day) {
  const head = String(day.title || "").split(" · ")[0].trim();
  return head && head.length <= 8 ? head : (KIND_WORD[day.kind] || "");
}

// What a planned day holds when it is opened: its steps, how it went, and the
// coach's words. c is the day's compliance entry, if the sync judged it.
const STATUS_WORD = { done: "done", swapped: "swapped, done on another day", partial: "partial", missed: "missed",
  rest: "rest", untracked: "not tracked" };
const REASON_WORD = { distance: "shorter than planned", duration: "shorter than the prescribed time",
  intensity: "ran too hard for the intent" };
export function dayDetail(day, c) {
  let status = null;
  if (c && c.plannedKind && STATUS_WORD[c.status]) {
    status = STATUS_WORD[c.status];
    if (c.reason) status += ", " + (REASON_WORD[c.reason] || c.reason);
    if (num(c.actualKm)) {
      status += ": " + c.actualKm + " km";
      if (num(c.actualS)) status += " · " + Math.round(c.actualS / 60) + " min";
      if (num(c.actualPaceS)) status += " @ " + fmtPace(c.actualPaceS) + "/km";
      if (num(c.actualHr)) status += " · HR " + c.actualHr;
    }
  }
  const text = (v) => (v ? String(v) : null);
  return {
    segments: (Array.isArray(day.segments) ? day.segments : []).filter(Boolean)
      .map((s) => ({ label: text(s.label) || "", val: text(s.val) || "", rest: text(s.rest) })),
    status, note: text(day.detail), extra: text(day.extra), fuel: text(day.fuel),
  };
}

export function cockpitModel(D, today, opts) {
  const data = D || {};
  const season = seasonOf(data, today);
  const block = Array.isArray(data.block) ? data.block : [];
  const comp = data.compliance || null;
  // a date can carry a planned entry and an unplanned extra run: the planned
  // one judges the day, the km of both count
  const compByDate = {}, compKm = {};
  for (const c of (comp && comp.days) || []) {
    if (!c || !c.date) continue;
    if (c.plannedKind || !compByDate[c.date]) compByDate[c.date] = c;
    if (num(c.actualKm)) compKm[c.date] = (compKm[c.date] || 0) + c.actualKm;
  }
  const runs = (Array.isArray(data.recentRuns) ? data.recentRuns : [])
    .filter((r) => r && ISO.test(r.date || "") && r.date <= today)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const syncDay = ISO.test(data.today || "") ? data.today : today;
  const kmAll = dailyKm(data.heatmapKm, syncDay);
  // strength, bike and other sessions by day, over the telemetry's year
  const sessionsOn = sessionsByDate(data.otherSessions, addDays(syncDay, -364), syncDay);
  const kmOn = (iso) => (iso > today ? null : kmAll(iso));
  const floors = zoneFloors(data);
  const splitOf = (s, i) => ({ pace: s.pace, zone: hrZoneOf(s.hr, floors), hr: num(s.hr) ? s.hr : null, km: num(s.km) ? s.km : i + 1 });
  const ceiling = readyCeiling(data.readiness);
  const race = season.race || season.lastRace;
  const raceShort = race ? shortRace(race.name) : null;

  // ── state strip ─────────────────────────────────────────────────────────────
  const WORD = { open: "Open", building: "Building", raceWeek: "Race week", raceDone: "Race done" };
  const facts = [];
  let count = null;
  if (season.phase === "open") {
    if (season.lastRace) facts.push(["Last race", named(shortRace(season.lastRace.name), dMon(season.lastRace.date))]);
  } else if (season.phase === "raceDone") {
    facts.push(["Race", named(raceShort, wdMon(race.date))]);
    if (block.length) facts.push(["Block", block.length + " weeks"]);
  } else {
    if (season.week) facts.push(["Week", (season.week.index + 1) + " of " + season.week.of]);
    if (season.week && season.week.phase && season.phase === "building") facts.push(["Phase", season.week.phase]);
    if (season.phase === "raceWeek") facts.push(["Race", raceShort]);
    if (season.phase === "building") count = { n: season.daysToRace, unit: season.daysToRace === 1 ? "day" : "days", label: named(raceShort, dMon(race.date)) };
  }

  // the ribbon: one bar per week, outline = planned km, fill = run km
  const nowMon = mondayOf(today);
  let from, to, future = 0;
  const blockMons = block.filter((w) => w && ISO.test(w.mon || "")).map((w) => w.mon);
  if (season.phase === "open" || !blockMons.length && season.phase !== "building" && season.phase !== "raceWeek") {
    from = addDays(nowMon, -7 * (USUAL_WEEKS - 1)); to = nowMon; future = 8;
  } else if (season.phase === "raceDone") {
    from = blockMons[0] < nowMon ? blockMons[0] : nowMon; to = nowMon; future = 4;
  } else {
    const raceMon = mondayOf(race.date);
    from = blockMons.length ? (blockMons[0] < nowMon ? blockMons[0] : nowMon) : addDays(nowMon, -7 * 11);
    to = blockMons.length && blockMons[blockMons.length - 1] > raceMon ? blockMons[blockMons.length - 1] : raceMon;
  }
  if (daysBetween(from, to) > 7 * 59) from = addDays(to, -7 * 59);     // never more than 60 bars
  const flags = {};
  if (race) flags[mondayOf(race.date)] = season.phase === "building" || season.phase === "raceWeek" ? "Race" : raceShort;
  const lens = data.blockLens || {};
  for (const b of Array.isArray(lens.past) ? lens.past : []) {
    if (b && ISO.test(b.raceDate || "") && !flags[mondayOf(b.raceDate)]) flags[mondayOf(b.raceDate)] = shortRace(b.raceName);
  }
  const gates = {}, gateTitle = {};
  for (const g of gatesOf(block)) { gates[mondayOf(g.date)] = g.label; gateTitle[mondayOf(g.date)] = g.title; }
  const weeks = [];
  for (let mon = from; mon <= to; mon = addDays(mon, 7)) {
    const bw = block.find((w) => w && w.mon === mon);
    const done = mon <= nowMon ? weekKm(kmOn, mon, today) : null;
    const plan = bw && num(bw.km) ? bw.km : 0;
    const flag = flags[mon] || null, gate = !flag && gates[mon] ? gates[mon] : null;
    const tip = [(bw && bw.wk ? bw.wk + " · " : "") + dMon(mon) + " – " + dMon(addDays(mon, 6))];
    if (mon <= nowMon) tip.push(fmtKm(done || 0) + " km" + (plan ? " of " + fmtKm(plan) + " planned" : ""));
    else if (plan) tip.push(fmtKm(plan) + " km planned");
    if (bw && bw.phase) tip.push(String(bw.phase));
    if (flag) tip.push((flag === "Race" ? raceShort : flag) + " race");
    if (gate) tip.push(gateTitle[mon]);
    weeks.push({ mon, plan, done: done || 0, now: mon === nowMon, flag, gate, tip: tip.join("\n") });
  }
  const strip = {
    phase: season.phase, word: WORD[season.phase], facts, count,
    ribbon: { weeks, future, futureLabel: future ? "open" : null,
      label: "Weekly km, " + dMon(from) + " to " + dMon(addDays(to, 6)) },
  };

  // ── today ───────────────────────────────────────────────────────────────────
  const pd = planDayOn(block, today);
  const todayM = pd
    ? { kind: "plan", title: pd.title || KIND_WORD[pd.kind] || "Planned", dur: durationOf(pd), target: targetOf(pd),
        zone: planZone(pd), steps: pd.kind !== "run" ? (pd.segments || []).map((s) => s && s.label).filter(Boolean).slice(0, 5) : [],
        day: pd, detail: dayDetail(pd, compByDate[today]), ceiling, zones: zoneBands(data, floors) }
    : { kind: "free", title: "Free day", dur: null, target: null, zone: null, steps: [], day: null, ceiling, zones: zoneBands(data, floors) };

  // ── the open season: this week against your usual week, and the last hard/long run
  let open = null;
  if (season.phase === "open") {
    const usual = usualWeek(completeWeeks(kmOn, today, USUAL_WEEKS));
    const week = weekKm(kmOn, nowMon, today) || 0;
    const hard = runs.find(isHardRun);
    const runDays = [];
    for (let i = 1; i <= 56; i++) { const v = kmOn(addDays(today, -i)); if (v) runDays.push(v); }
    const longKm = longRunKm(runDays);
    let longAgo = null;
    for (let i = 0; i <= 364; i++) {
      const v = kmOn(addDays(today, -i));
      if (v != null && v >= longKm) { longAgo = i; break; }     // a day past the last sync is no data, not a rest day
    }
    open = { week: r1(week), usual: usual && { lo: r1(usual.lo), hi: r1(usual.hi), mid: r1(usual.mid), weeks: usual.weeks },
      hardAgo: hard ? daysBetween(hard.date, today) : null, longAgo, longKm: r1(longKm) };
  }

  // ── a week of days, drawn: plan outline, done fill ──────────────────────────
  const dayCol = (iso, planned) => {
    const c = compByDate[iso];
    const past = iso < today, isToday = iso === today;
    const isRun = planned && planned.kind === "run";
    let done = 0;
    if (iso <= today) {
      if (compKm[iso] != null) done = compKm[iso];
      else { const v = kmOn(iso); done = v || 0; }
    }
    const dayRuns = runs.filter((r) => r.date === iso);
    const run = dayRuns[0];
    const zone = isRun ? planZone(planned) : (done > 0 ? (run ? zoneOfRun(run, floors) : null) : null);
    const plan = isRun && num(planned.km) ? planned.km : 0;
    const missed = !!(past && plan > 0 && c && c.status === "missed" && done === 0);
    const doneOther = !!(planned && !isRun && planned.kind !== "rest" && past && c && c.status === "done");
    const zones = done > 0 ? zoneMinutes(dayRuns) : null;
    const sessions = iso <= today ? sessionsOn.get(iso) || [] : [];
    // what the day holds, for its hover card: the plan, each run, the zones, each other session
    const tip = [wdMon(iso) + (isToday ? " · today" : "")];
    if (planned) {
      const size = plan ? fmtKm(plan) + " km planned" : isRun ? null : durationOf(planned);
      tip.push((planned.title || KIND_WORD[planned.kind] || "Planned") + (size ? " · " + size : ""));
    }
    if (dayRuns.length) for (const r of dayRuns) tip.push(runLine(r.km, r.pace, r.hr));
    else if (done > 0) tip.push(runLine(done, c && c.actualPaceS, c && c.actualHr));
    if (zones) tip.push(zones.map((m, i) => (m > 0 ? "Z" + (i + 1) + " " + Math.round(m) : null)).filter(Boolean).join(" · ") + " min");
    for (const s of sessions) tip.push(sessionLine(s));
    if (missed) tip.push("missed");
    else if (doneOther) tip.push("done");
    else if (!planned && !(done > 0) && !sessions.length) tip.push(iso > today ? "nothing planned" : isToday ? "no run yet" : "no run");
    return { date: iso, label: wdMon(iso), dow: dow(iso), dnum: +iso.slice(8, 10), plan, done: r1(done), zone, zones, missed, today: isToday, tip: tip.join("\n"),
      race: !!(race && iso === race.date && (season.phase === "building" || season.phase === "raceWeek" || season.phase === "raceDone")),
      doneOther, sessions,
      word: done > 0 ? fmtKm(done) : sessions.length ? sessions[0].min + "′" : plan > 0 ? fmtKm(plan) : planned ? dayWord(planned) : "",
      title: planned ? planned.title || KIND_WORD[planned.kind] || "Planned" : done > 0 ? "Run" : sessions.length ? sessionLabel(sessions[0]) : "",
      // a planned day keeps its own size; a sizeless plan (Rest) borrows the session's
      size: done > 0 ? fmtKm(done) + " km" : (planned && durationOf(planned)) || (sessions.length ? sessions[0].min + " min" : null),
      detail: planned ? dayDetail(planned, c) : null,
      day: planned || null };
  };
  const planWeek = season.week ? block[season.week.index] : null;
  const weekOf = (bw) => {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const iso = addDays(bw.mon, i);
      days.push(dayCol(iso, (bw.days || []).find((d) => d && d.date === iso) || null));
    }
    return days;
  };
  let week;
  if (planWeek && Array.isArray(planWeek.days) && planWeek.days.length) {
    week = { mode: "plan", wk: planWeek.wk || null, days: weekOf(planWeek) };
  } else if (planWeek) {
    week = { mode: "plan", wk: planWeek.wk || null, days: weekOf({ mon: planWeek.mon, days: [] }),
      plannedKm: num(planWeek.km) ? planWeek.km : null };
  } else {
    const days = [];
    for (let i = 6; i >= 0; i--) days.push(dayCol(addDays(today, -i), null));
    week = { mode: "rolling", wk: null, days };
  }

  // ── the week on show: this one, or any ribbon week picked ───────────────────
  // A picked week is one of the ribbon's bars; anything else (a stale pick, a
  // week the ribbon no longer holds) falls back to this week.
  const mons = weeks.map((w) => w.mon);
  const homeMon = week.mode === "plan" && planWeek && ISO.test(planWeek.mon || "") ? planWeek.mon : nowMon;
  const pick = opts && opts.weekMon;
  const selMon = pick && pick !== homeMon && mons.includes(pick) ? pick : homeMon;
  if (selMon !== homeMon) {
    const bw = block.find((w) => w && w.mon === selMon);
    week = bw
      ? { mode: "plan", wk: bw.wk || null, days: weekOf({ mon: selMon, days: Array.isArray(bw.days) ? bw.days : [] }) }
      : { mode: "days", wk: null, days: weekOf({ mon: selMon, days: [] }) };
  }
  week.max = Math.max(5, ...week.days.map((d) => Math.max(d.plan, d.done)));
  const at = mons.indexOf(selMon), ago = Math.round(daysBetween(nowMon, selMon) / 7);
  const rw = weeks[at];
  const kmText = !rw ? null : selMon > nowMon ? (rw.plan ? fmtKm(rw.plan) + " km planned" : null)
    : fmtKm(rw.done) + (rw.plan ? " of " + fmtKm(rw.plan) : "") + " km";
  week.nav = {
    mon: selMon, home: selMon === homeMon,
    prev: at > 0 ? mons[at - 1] : null, next: at >= 0 && at < mons.length - 1 ? mons[at + 1] : null,
    title: selMon === homeMon ? (week.mode === "rolling" ? "Last 7 days" : "This week")
      : ago === 1 ? "Next week" : ago === -1 ? "Last week" : ago > 0 ? "In " + ago + " weeks" : -ago + " weeks ago",
    when: [week.wk, selMon === homeMon && week.mode === "rolling" ? null : span(selMon), selMon === homeMon ? null : kmText].filter(Boolean).join(" · "),
  };
  for (const w of weeks) w.sel = w.mon === selMon && selMon !== homeMon;

  // ── race week: the countdown and the seven days that end on race day ────────
  // Not the race's calendar week: for a Saturday race, or on the Sunday six days
  // out, that week would leave today and the days already done out of the hero.
  let countdown = null;
  if (season.phase === "raceWeek") {
    const planDays = block.flatMap((w) => (w && Array.isArray(w.days) ? w.days : []));
    const days = [];
    for (let i = 6; i >= 0; i--) {
      const iso = addDays(race.date, -i);
      days.push(dayCol(iso, planDays.find((d) => d && d.date === iso) || null));
    }
    const goal = parseTime(race.goalTime);
    countdown = { n: season.daysToRace, race: race.name, date: wdMon(race.date),
      goal: goal ? fmtTime(goal) : null, goalPace: num(race.goalPaceSecPerKm) ? fmtPace(race.goalPaceSecPerKm) : null,
      days, max: Math.max(5, ...days.map((d) => Math.max(d.plan, d.done))) };
  }

  // ── race done: the result, or the block when there is none ─────────────────
  let debrief = null;
  let resultRun = null;
  if (season.phase === "raceDone") {
    const cands = runs.slice();
    const rc = compByDate[race.date];
    if (rc && compKm[race.date] != null) cands.push({ date: race.date, km: compKm[race.date], pace: rc.actualPaceS, hr: rc.actualHr, time: rc.actualS ? fmtTime(rc.actualS) : null });
    resultRun = raceResult(race, cands);
    if (resultRun) {
      const secs = parseTime(resultRun.time) || (num(resultRun.pace) ? resultRun.pace * resultRun.km : null);
      const be = data.insights && data.insights.bestEfforts && data.insights.bestEfforts.allTime;
      const key = Math.abs(race.distanceKm - 21.1) < 0.6 ? "half" : Math.abs(race.distanceKm - 10) < 0.3 ? "tenK" : Math.abs(race.distanceKm - 5) < 0.2 ? "fiveK" : null;
      const pb = !!(be && key && be[key] && be[key].date === race.date);
      const goal = parseTime(race.goalTime);
      const splits = (resultRun.detail && Array.isArray(resultRun.detail.splits) ? resultRun.detail.splits : [])
        .filter((s) => s && num(s.pace)).map(splitOf);
      debrief = { kind: "result", race: race.name, iso: race.date, date: wdMon(race.date), time: secs ? fmtTime(secs) : null,
        pace: num(resultRun.pace) ? fmtPace(resultRun.pace) : null, hr: num(resultRun.hr) ? resultRun.hr : null,
        goal: goal ? fmtTime(goal) : null, pb, splits, planPace: num(race.goalPaceSecPerKm) ? race.goalPaceSecPerKm : null };
    } else {
      const past = (Array.isArray(lens.past) ? lens.past : []).find((b) => b && b.raceDate === race.date);
      const cur = lens.current && lens.current.summary && lens.current.summary.raceDate === race.date ? lens.current.summary : null;
      const bl = past || cur;
      const facts2 = [];
      if (bl) {
        if (num(bl.weeksTotal)) facts2.push(["Weeks", String(bl.weeksTotal)]);
        if (num(bl.percentExecuted)) facts2.push(["Sessions done", bl.percentExecuted + "%"]);
        if (num(bl.kmActual)) facts2.push(["Km run", fmtKm(bl.kmActual), num(bl.kmPlanned) ? "of " + fmtKm(bl.kmPlanned) : null]);
      } else if (comp && Array.isArray(comp.weeks) && comp.weeks.length) {
        const ws = comp.weeks.filter((w) => w && w.sun <= today);
        const rp = ws.reduce((a, w) => a + (w.runsPlanned || 0), 0), rd = ws.reduce((a, w) => a + (w.runsDone || 0), 0);
        const kp = ws.reduce((a, w) => a + (w.plannedKm || 0), 0), ka = ws.reduce((a, w) => a + (w.actualKm || 0), 0);
        if (ws.length) facts2.push(["Weeks", String(ws.length)]);
        if (rp) facts2.push(["Sessions done", Math.round((rd / rp) * 100) + "%"]);
        if (ws.length) facts2.push(["Km run", fmtKm(ka), kp ? "of " + fmtKm(kp) : null]);
      }
      const raceDay = cands.filter((r) => r.date === race.date && num(r.km)).sort((a, b) => b.km - a.km)[0];
      if (raceDay) facts2.push(["Race day", fmtKm(raceDay.km) + " km"]);
      debrief = { kind: "block", race: race.name, title: raceShort + " block", date: wdMon(race.date), facts: facts2 };
    }
  }

  // ── readiness ───────────────────────────────────────────────────────────────
  let ready = null;
  const rd = data.readiness;
  if (rd && num(rd.score)) {
    const nights = (data.history && Array.isArray(data.history.sleep)) ? data.history.sleep : [];
    const trailingRun = completeWeeks(kmOn, today, PLANNED_LOW_WEEKS);
    const trailingPlan = season.week ? block.slice(Math.max(0, season.week.index - PLANNED_LOW_WEEKS), season.week.index).map((w) => w && w.km) : [];
    const low = !!(planWeek && num(planWeek.km) && plannedLow(planWeek.km, trailingPlan, trailingRun));
    ready = { score: rd.score, status: rd.status || null, ceiling,
      hrv: num(rd.hrv) ? rd.hrv : null, hrvSeries: nights.map((n) => n && n.hrv),
      sleep: num(rd.sleepHours) ? rd.sleepHours : null, sleepSeries: nights.map((n) => n && n.hours),
      suspect: isSuspectSleep(rd.sleepHours),
      rhr: num(rd.restingHR) ? rd.restingHR : null,
      load: num(rd.trainingLoad) ? rd.trainingLoad : null,
      loadStatus: low ? "planned low" : (rd.loadStatus || null), plannedLow: low };
  }

  // ── last run ────────────────────────────────────────────────────────────────
  let last = null;
  // the newest run: recentRuns carries detail, compliance reaches further back
  // (its actuals are the block's runs), so a later compliance day wins
  let lr = runs[0] || null;
  const compRun = ((comp && comp.days) || []).filter((c) => c && c.date <= today && num(c.actualKm) && c.actualKm > 0)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.plannedKind ? 1 : 0) - (a.plannedKind ? 1 : 0)))[0];
  if (compRun && (!lr || compRun.date > lr.date)) {
    lr = { date: compRun.date, km: compRun.actualKm, pace: compRun.actualPaceS, hr: compRun.actualHr, detail: null };
  }
  // after the race the hero is race day, so race day is not repeated as the last run
  if (lr && !(season.phase === "raceDone" && lr.date === race.date)) {
    const c = compByDate[lr.date];
    let plan = null;
    if (c && c.plannedKind === "run") {
      if (num(c.plannedS) && c.plannedS > 0 && num(c.actualS)) plan = { plan: Math.round(c.plannedS / 60), done: Math.round(c.actualS / 60), unit: "min", label: c.title || "Planned" };
      else if (num(c.plannedKm) && c.plannedKm > 0) plan = { plan: c.plannedKm, done: lr.km, unit: "km", label: c.title || "Planned" };
    }
    const splits = (lr.detail && Array.isArray(lr.detail.splits) ? lr.detail.splits : [])
      .filter((s) => s && num(s.pace)).map(splitOf);
    last = { iso: lr.date, date: wdMon(lr.date), ago: agoText(daysBetween(lr.date, today)), type: lr.type || null,
      km: num(lr.km) ? fmtKm(lr.km) : null, pace: num(lr.pace) ? fmtPace(lr.pace) : null, hr: num(lr.hr) ? lr.hr : null,
      zone: zoneOfRun(lr, floors), plan, splits };
  }

  // ── where you stand ─────────────────────────────────────────────────────────
  let stand = null;
  {
    const be = (data.insights && data.insights.bestEfforts && data.insights.bestEfforts.allTime) || {};
    const ex = new Set((Array.isArray(data.dataExclusions) ? data.dataExclusions : [])
      .map((x) => String(x && typeof x === "object" ? x.activityId : x)));
    const pbOf = (k) => (be[k] && num(be[k].sec) && !ex.has(String(be[k].activityId)) ? be[k].sec : null);
    const pbOn = (k) => (pbOf(k) && ISO.test(be[k].date || "") ? dMonY(be[k].date) : null);
    const pbId = (k) => (pbOf(k) && be[k].activityId != null ? String(be[k].activityId) : null);
    const pred = data.predictions || {};
    const halfNow = parseTime(pred.halfNow);
    const goalPhase = season.phase === "building" || season.phase === "raceWeek";
    const goal = goalPhase && race ? parseTime(race.goalTime) : null;
    const rows = [
      { dist: "5K", km: 5, pb: pbOf("fiveK"), pbOn: pbOn("fiveK"), pbId: pbId("fiveK"), now: parseTime(pred.fiveK), est: false },
      { dist: "10K", km: 10, pb: pbOf("tenK"), pbOn: pbOn("tenK"), pbId: pbId("tenK"), now: parseTime(pred.tenK), est: false },
      { dist: "Half", km: 21.0975, pb: pbOf("half"), pbOn: pbOn("half"), pbId: pbId("half"), now: halfNow, est: false },
      { dist: "Marathon", km: 42.195, pb: pbOf("marathon"), pbOn: pbOn("marathon"), pbId: pbId("marathon"), now: halfNow ? Math.round(halfNow * Math.pow(2, 1.06)) : null, est: true },
    ].map((r) => ({ ...r, goal: goal && race && Math.abs(race.distanceKm - r.km) < 0.6 ? goal : null }))
      .filter((r) => r.pb || r.now || r.goal);
    if (rows.length) stand = { rows };
  }

  // ── coach ───────────────────────────────────────────────────────────────────
  let coach = null;
  const C = data.coach;
  if (C && typeof C === "object") {
    const log = (Array.isArray(C.log) ? C.log : []).filter((l) => l && ISO.test(l.date || "") && l.date <= today)
      .slice().sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
    // The athlete's note is written for this screen (<= 320 chars, "you"), so it
    // shows whole and nothing sits behind it. Only the fallback, the coach's
    // headline, is clamped, with the coach's own note one tap away.
    const own = String(C.athleteNote || "").trim();
    const note = own || String(C.headline || "").trim();
    if (note || log.length) {
      coach = { note, clamp: !own, date: log.length ? dMon(log[0].date) : null, hasFull: !own && !!(C.note || C.headline),
        changes: log.slice(0, 3).map((l) => ({ date: dMon(l.date), line: String(l.line || firstSentence(l.text)) })),
        total: (Array.isArray(C.log) ? C.log : []).length };
    }
  }

  // ── recent runs ─────────────────────────────────────────────────────────────
  const recent = runs.map((r, i) => {
    const d = r.detail || null;
    return { i, iso: r.date, date: dMon(r.date), type: r.type || "Run", km: num(r.km) ? fmtKm(r.km) : "", time: r.time || "",
      pace: num(r.pace) ? fmtPace(r.pace) : "", hr: num(r.hr) ? String(r.hr) : "", zone: zoneOfRun(r, floors),
      detail: d && {
        splits: (Array.isArray(d.splits) ? d.splits : []).filter((s) => s && num(s.pace)).map(splitOf),
        zoneMin: Array.isArray(d.zoneMin) ? d.zoneMin.map((m) => (num(m) ? m : 0)) : null,
        drift: num(d.driftBpm) ? d.driftBpm : null, te: num(d.te) ? r1(d.te) : null,
        tempC: num(d.tempC) ? Math.round(d.tempC) : null,
        hrFrom: Array.isArray(d.hrSeries) && d.hrSeries.length ? d.hrSeries[0] : null,
        hrTo: Array.isArray(d.hrSeries) && d.hrSeries.length ? d.hrSeries[d.hrSeries.length - 1] : null,
      } };
  });

  // ── the year: one cell a day, the sync day last ─────────────────────────────
  let year = null;
  const hk = Array.isArray(data.heatmapKm) ? data.heatmapKm : [];
  if (hk.length) {
    const kms = hk.map((v) => (num(v) && v > 0 ? r1(v) : 0));
    // A run day's shade is its rank among this athlete's own run days, in
    // quarters (GitHub's way): a year of 3 km runs uses the whole ramp as
    // a year of 15 km runs does. Ties share the middle of their rank, so a
    // year of equal runs sits mid-ramp, not at either end.
    const runs = kms.filter((km) => km > 0).sort((a, b) => a - b);
    const rank = new Map();
    runs.forEach((km, i) => { if (!rank.has(km)) rank.set(km, (i + (runs.lastIndexOf(km) - i + 1) / 2) / runs.length); });
    // A day's other sessions colour it by the kind with the most minutes
    // (ties in KINDS order); they never touch the run shades above.
    const lead = (list) => {
      const mins = KINDS.map((k) => list.reduce((a, s) => a + (s.kind === k ? s.min : 0), 0));
      const top = Math.max(...mins);
      return top > 0 ? KINDS[mins.indexOf(top)] : null;
    };
    const cells = kms.map((km, i) => {
      const date = addDays(syncDay, i - (hk.length - 1)), sessions = sessionsOn.get(date) || [];
      return { date, km, lvl: km === 0 ? 0 : 1 + Math.min(3, Math.floor(4 * rank.get(km))), kind: lead(sessions), sessions };
    });
    const days = Object.fromEntries(KINDS.map((k) => [k, cells.filter((c) => c.sessions.some((s) => s.kind === k)).length]));
    year = { cells, today, km: Math.round(cells.reduce((a, x) => a + x.km, 0)), runDays: cells.filter((x) => x.km > 0).length, days };
  }

  return { phase: season.phase, season, strip, today: todayM, open, countdown, debrief, ready, last, stand,
    week: season.phase === "raceWeek" ? null : week, coach, runs: recent, year };
}
