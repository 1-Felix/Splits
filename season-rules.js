// season-rules.js — the cockpit's named rules, pure and DOM-free.
//
// season.js says where the athlete is in the season; these say what the
// cockpit draws about it. Each rule is a small total function (any input in,
// a value or null out) so test_season_rules.mjs drives it in node, and the
// page never re-derives a threshold inline.

import { hrZoneOf } from "./intensity.js";

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86400000;
const dayNum = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / DAY_MS;
const isoOf = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export const addDays = (iso, n) => isoOf(dayNum(iso) + n);
export const mondayOf = (iso) => addDays(iso, -((new Date(dayNum(iso) * DAY_MS).getUTCDay() + 6) % 7));
const finite = (xs) => (Array.isArray(xs) ? xs : []).filter((x) => typeof x === "number" && Number.isFinite(x));

export function median(xs) {
  const s = finite(xs).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// linear interpolation between order statistics (the spreadsheet default)
function quantile(sorted, q) {
  const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// ── ready-for ceiling ─────────────────────────────────────────────────────────
// The hardest intensity zone today's Garmin readiness level supports. The sync
// writes Garmin's level into readiness.level, null while the watch calibrates;
// the status then holds a score label, and "Low" is both a label and a level,
// so the status is never read when the level field exists. Telemetry written
// before the field existed falls back to the status for its one night.
const LEVEL_CEILING = { prime: 5, high: 4, moderate: 3, low: 2, poor: 1 };
export function readyCeiling(readiness) {
  if (!readiness || typeof readiness !== "object") return null;
  const src = "level" in readiness ? readiness.level : readiness.status;
  const level = typeof src === "string" ? src.trim().toLowerCase() : "";
  return LEVEL_CEILING[level] || null;
}

// ── suspect sleep ─────────────────────────────────────────────────────────────
// A night under three hours is far more often a watch taken off than a night
// slept: drawn, but marked suspect.
export const SUSPECT_SLEEP_H = 3;
export const isSuspectSleep = (hours) => typeof hours === "number" && Number.isFinite(hours) && hours < SUSPECT_SLEEP_H;

// ── usual-week band ───────────────────────────────────────────────────────────
// The interquartile band of the athlete's complete weeks, oldest first (the
// cockpit passes the 26 before this one). It counts from the first week with a
// run: the empty weeks before it are an account that did not exist yet, not
// rest. A zero week after it is a real week. Fewer than four is not a usual yet.
export const USUAL_WEEKS = 26;
export const USUAL_MIN_WEEKS = 4;
export function usualWeek(weeklyKm) {
  const all = finite(weeklyKm);
  const first = all.findIndex((v) => v > 0);
  const s = (first < 0 ? [] : all.slice(first)).sort((a, b) => a - b);
  if (s.length < USUAL_MIN_WEEKS) return null;
  return { lo: quantile(s, 0.25), mid: quantile(s, 0.5), hi: quantile(s, 0.75), weeks: s.length };
}

// ── planned-low load ──────────────────────────────────────────────────────────
// Garmin reads a planned cut (a taper, a return from injury) as detraining. When
// this plan week asks for under 60 % of the median of the plan's previous eight
// weeks, the low load is the plan's doing and the cockpit says so. The plan's
// own weeks are the measure, not what was run: after an injury the runs are
// near zero, and the return weeks the plan cut on purpose would never read as
// cut. A plan with no earlier weeks falls back to the weeks actually run.
export const PLANNED_LOW_SHARE = 0.6;
export const PLANNED_LOW_WEEKS = 8;
export function plannedLow(plannedKm, trailingPlannedKm, trailingRunKm = []) {
  if (typeof plannedKm !== "number" || !Number.isFinite(plannedKm)) return false;
  const pick = (a) => finite(a).slice(-PLANNED_LOW_WEEKS);
  const planned = pick(trailingPlannedKm);
  const m = median(planned.some((v) => v > 0) ? planned : pick(trailingRunKm));
  return m != null && m > 0 && plannedKm < PLANNED_LOW_SHARE * m;
}

// ── gates ─────────────────────────────────────────────────────────────────────
// Block days that test the athlete: a time trial, a benchmark, a test. The day
// before one ("pre-TT") is not one.
const GATE = /\b(test|tt|time trial|benchmark)\b/i;
const PRE_GATE = /\bpre-(test|tt)\b/i;
export const isGate = (title) => typeof title === "string" && GATE.test(title) && !PRE_GATE.test(title);
export function gateLabel(title) {
  const km = /(\d+(?:[.,]\d+)?)\s*k(?:m)?\b/i.exec(title || "");
  if (km) return km[1].replace(",", ".") + "K";
  return /\bhalf\b/i.test(title || "") ? "Half" : "Test";
}
export function gatesOf(block) {
  const out = [];
  for (const w of Array.isArray(block) ? block : []) {
    for (const d of (w && Array.isArray(w.days)) ? w.days : []) {
      if (d && ISO.test(d.date || "") && isGate(d.title)) out.push({ date: d.date, title: d.title, label: gateLabel(d.title) });
    }
  }
  return out;
}

// ── race result ───────────────────────────────────────────────────────────────
// A run on race day covering at least 90 % of the race distance. Anything less
// (a relay leg, a DNF, a shakeout) is not a result, and the debrief says nothing
// rather than grading a run that was never the race.
export const RACE_RESULT_SHARE = 0.9;
export function raceResult(race, runs) {
  if (!race || !ISO.test(race.date || "") || !(race.distanceKm > 0)) return null;
  const min = RACE_RESULT_SHARE * race.distanceKm - 1e-9;   // 0.9 × 21.1 is 18.990000000000002 in floats
  let best = null;
  for (const r of Array.isArray(runs) ? runs : []) {
    if (r && r.date === race.date && typeof r.km === "number" && r.km >= min && (!best || r.km > best.km)) best = r;
  }
  return best;
}

// ── intensity ─────────────────────────────────────────────────────────────────
// One ramp, z1 (easy) to z5 (hard), for every mark that carries intensity.
const LOAD_ZONE = { easy: 2, moderate: 3, hard: 4 };
// A planned run's zone: its own "Z3–Z4" (the hardest part counts), a race is the
// strongest day, else its load. Days that are not runs carry no zone.
export function planZone(day) {
  if (!day || day.kind !== "run") return null;
  const z = String(day.zone || "");
  if (/race/i.test(z) || /^race(\s|$)/i.test(day.title || "")) return 5;   // not "Race-Pace Tune-up"
  const digits = z.match(/[1-5]/g);
  if (digits) return Math.max(...digits.map(Number));
  return LOAD_ZONE[String(day.load || "").toLowerCase()] || 2;
}
// A run's zone: the hardest zone holding at least a fifth of its time, else
// its average HR's step on the athlete's floors (intensity.js zoneFloors).
export function zoneOfRun(run, floors) {
  const zm = run && run.detail && Array.isArray(run.detail.zoneMin) ? run.detail.zoneMin : null;
  const tot = zm ? zm.reduce((a, b) => a + (b || 0), 0) : 0;
  if (tot > 0) {
    for (let i = zm.length - 1; i >= 0; i--) if ((zm[i] || 0) >= tot * 0.2) return i + 1;
  }
  return hrZoneOf(run && run.hr, floors);
}

// ── days since hard / long ────────────────────────────────────────────────────
// Hard: ten or more minutes at Z4–Z5. Long: at least 10 km, or 1.5× the
// athlete's median run day over the trailing 8 weeks, whichever is shorter (a
// 7 km run is long for someone whose runs are 4 km).
export const HARD_MIN = 10;
export const isHardRun = (run) => {
  const zm = run && run.detail && Array.isArray(run.detail.zoneMin) ? run.detail.zoneMin : null;
  return !!zm && (zm[3] || 0) + (zm[4] || 0) >= HARD_MIN;
};
export function longRunKm(runDayKm) {
  const m = median(finite(runDayKm).filter((k) => k > 0));
  return m == null ? 10 : Math.min(10, 1.5 * m);
}

// ── the daily km series ───────────────────────────────────────────────────────
// heatmapKm[i] is the km run on (syncDay − (len − 1 − i)). Returns a lookup
// date → km, or null for a day the series does not cover.
export function dailyKm(heatmapKm, syncDay) {
  const km = Array.isArray(heatmapKm) ? heatmapKm : [];
  if (!ISO.test(syncDay || "") || !km.length) return () => null;
  const end = dayNum(syncDay), start = end - (km.length - 1);
  return (iso) => {
    if (!ISO.test(iso || "")) return null;
    const n = dayNum(iso);
    if (n < start || n > end) return null;
    const v = km[n - start];
    return typeof v === "number" && Number.isFinite(v) ? v : 0;
  };
}
// km in the week starting `mon`, counting days up to `upTo`; null when the
// series covers none of those days (or, with `whole`, not all seven)
export function weekKm(kmOn, mon, upTo, whole = false) {
  let sum = 0, seen = 0;
  for (let i = 0; i < 7; i++) {
    const d = addDays(mon, i);
    if (upTo && d > upTo) break;
    const v = kmOn(d);
    if (v != null) { sum += v; seen++; }
  }
  if (!seen || (whole && seen < 7)) return null;
  return Math.round(sum * 10) / 10;
}
// the n complete weeks before today's week, oldest first, with null where the
// series does not reach
export function completeWeeks(kmOn, today, n) {
  const mon = mondayOf(today), out = [];
  for (let k = n; k >= 1; k--) out.push(weekKm(kmOn, addDays(mon, -7 * k), null, true));
  return out;
}
