import assert from "node:assert";
import {
  readyCeiling, isSuspectSleep, usualWeek, plannedLow, gatesOf, isGate, gateLabel, raceResult,
  planZone, zoneOfRun, isHardRun, longRunKm, dailyKm, weekKm, completeWeeks,
  median, mondayOf, addDays,
} from "./season-rules.js";

// ── ready-for ceiling: Garmin's level, nothing else ─────────────────────────
assert.equal(readyCeiling({ status: "Prime" }), 5);
assert.equal(readyCeiling({ status: "High" }), 4);
assert.equal(readyCeiling({ status: "Moderate" }), 3);
assert.equal(readyCeiling({ status: "Low" }), 2);
assert.equal(readyCeiling({ status: "POOR" }), 1);
// a calibrating watch has no level; the sync's score label is not one
for (const r of [null, undefined, {}, { status: "Primed" }, { status: "Ready" }, { status: "" }, { status: 70 }]) {
  assert.equal(readyCeiling(r), null, JSON.stringify(r));
}
// the level field decides: a score label "Low" (score under 35) is not the level Low
assert.equal(readyCeiling({ status: "Low", level: null }), null, "calibrating watch, score label Low: no bracket");
assert.equal(readyCeiling({ status: "Low", level: "Low" }), 2);
assert.equal(readyCeiling({ status: "Strained", level: null }), null);
assert.equal(readyCeiling({ status: "High", level: "Poor" }), 1, "the level wins over the status");

// ── suspect sleep: under three hours ────────────────────────────────────────
assert.equal(isSuspectSleep(2.2), true, "Max's 2.2 h night");
assert.equal(isSuspectSleep(0), true);
assert.equal(isSuspectSleep(3), false, "the edge is exclusive");
assert.equal(isSuspectSleep(7.6), false);
assert.equal(isSuspectSleep(null), false, "an absent night is absent, not suspect");
assert.equal(isSuspectSleep(NaN), false);

// ── usual-week band: interquartile of the complete weeks ────────────────────
const u = usualWeek([10, 20, 30, 40, 50]);
assert.deepEqual(u, { lo: 20, mid: 30, hi: 40, weeks: 5 });
assert.equal(usualWeek([0, 0, 0, 0, 0, 0]), null, "a year of empty weeks is an account with no runs yet");
assert.deepEqual(usualWeek([0, 0, 30, 0, 30, 20, null]), { lo: 15, mid: 25, hi: 30, weeks: 4 },
  "the weeks before the first run do not count; a zero week after it does");
assert.equal(usualWeek([12, 14, 15]), null, "three weeks is not a usual yet");
assert.equal(usualWeek(null), null);

// ── planned-low: under 60 % of the median of the plan's previous 8 weeks ─────
// Felix's taper: Wk 9 asks 12 km after Wk 1-8
assert.equal(plannedLow(12, [18, 24, 28, 32, 28, 35, 40, 28]), true, "a taper week reads as planned");
assert.equal(plannedLow(28, [18, 24, 28, 32, 28, 35, 40]), false, "a step-back week is not a cut");
// Max's return: Wk 20 asks 6.2 km after Wk 12-19, with five weeks of nothing run
assert.equal(plannedLow(6.2, [10.3, 13.1, 14.5, 13.2, 11.5, 19.5, 20.5, 21.5], [10.4, 3.7, 12.7, 4.2, 0, 0, 0, 0]), true,
  "the return weeks the plan cut read as planned, though the runs were near zero");
assert.equal(plannedLow(9.5, [14.5, 13.2, 11.5, 19.5, 20.5, 21.5, 6.2, 6.5]), false, "the rebuild climbs out of it");
// the first plan week has no earlier weeks: the weeks actually run decide
assert.equal(plannedLow(12, [], [28, 34, 30, 40, 27, 35, 28, 32]), true, "no earlier plan week: against what was run");
assert.equal(plannedLow(5, [], [0, 0, 0]), false, "no running is no usual to be under");
assert.equal(plannedLow(5, []), false);
assert.equal(plannedLow(null, [30, 30]), false);
assert.equal(plannedLow(11, [50, 50, 50, 10, 10, 10, 10, 20, 20, 20]), false, "only the last eight weeks count");

// ── gates: tests, time trials, benchmarks ───────────────────────────────────
assert.ok(isGate("5K Benchmark") && isGate("10K TIME TRIAL") && isGate("5K Time Trial") && isGate("TT · 10 km"));
assert.ok(!isGate("Easy + Strides · pre-TT"), "the day before a test is not one");
assert.ok(!isGate("Tempo Run") && !isGate("Ankle Check · Walk") && !isGate(undefined));
assert.equal(gateLabel("10K TIME TRIAL"), "10K");
assert.equal(gateLabel("5 km test"), "5K");
assert.equal(gateLabel("Half benchmark"), "Half");
assert.equal(gateLabel("Threshold test"), "Test");
assert.deepEqual(gatesOf([
  { days: [{ date: "2026-09-18", title: "Easy + Strides · pre-TT" }, { date: "2026-09-20", title: "10K TIME TRIAL" }] },
  { days: null }, null,
  { days: [{ date: "2027-01-16", title: "5K Benchmark" }, { date: "bad", title: "5K test" }] },
]), [
  { date: "2026-09-20", title: "10K TIME TRIAL", label: "10K" },
  { date: "2027-01-16", title: "5K Benchmark", label: "5K" },
]);
assert.deepEqual(gatesOf(undefined), []);

// ── race result: a run on race day of at least 90 % of the distance ─────────
const race = { date: "2026-10-18", distanceKm: 21.1 };
assert.equal(raceResult(race, [{ date: "2026-10-18", km: 5.2 }]), null, "a relay leg is not a result");
assert.equal(raceResult(race, [{ date: "2026-10-17", km: 21.1 }]), null, "the wrong day is not a result");
const run = { date: "2026-10-18", km: 21.2, time: "2:01:10" };
assert.equal(raceResult(race, [{ date: "2026-10-18", km: 2.1 }, run]), run);
assert.equal(raceResult(race, [{ date: "2026-10-18", km: 18.99 }]).km, 18.99, "90 % is inclusive");
assert.equal(raceResult({ date: "2026-10-18" }, [run]), null, "no distance, no result");
assert.equal(raceResult(null, [run]), null);

// ── intensity ───────────────────────────────────────────────────────────────
assert.equal(planZone({ kind: "run", zone: "Z2" }), 2);
assert.equal(planZone({ kind: "run", zone: "Z3–Z4" }), 4, "the hardest part counts");
assert.equal(planZone({ kind: "run", zone: "Race" }), 5);
assert.equal(planZone({ kind: "run", title: "RACE — Filderstadt", load: "Hard" }), 5);
assert.equal(planZone({ kind: "run", title: "Race-Pace Tune-up", zone: "Z3" }), 3, "race pace is not the race");
assert.equal(planZone({ kind: "run", load: "Hard" }), 4);
assert.equal(planZone({ kind: "run" }), 2);
assert.equal(planZone({ kind: "strength", load: "Hard" }), null, "only runs carry a zone");
const floors = [126, 140, 154, 168, 183];
assert.equal(zoneOfRun({ detail: { zoneMin: [5, 4, 18, 11, 6] } }, floors), 4, "the hardest zone with a fifth of the time");
assert.equal(zoneOfRun({ hr: 160, detail: {} }, floors), 3, "else the average heart rate's step");
assert.equal(zoneOfRun({ hr: 160 }, null), null, "no floors: nothing claimed");
assert.equal(zoneOfRun({ detail: { zoneMin: [0, 0, 0, 0, 0] } }, floors), null);

// ── hard and long ───────────────────────────────────────────────────────────
assert.ok(isHardRun({ detail: { zoneMin: [5, 4, 18, 11, 6] } }));
assert.ok(!isHardRun({ detail: { zoneMin: [3, 11, 14, 0, 0] } }));
assert.ok(!isHardRun({}));
assert.equal(longRunKm([8, 4, 11, 8.6, 7.4]), 10, "Felix: a 10 km run is long");
assert.ok(Math.abs(longRunKm([4, 4.3, 3.7, 7.1]) - 6.225) < 1e-9, "Max: 1.5x his median run");
assert.equal(longRunKm([]), 10);

// ── the daily series and weeks ──────────────────────────────────────────────
assert.equal(median([3, 1, 2]), 2);
assert.equal(median([]), null);
assert.equal(mondayOf("2026-12-02"), "2026-11-30");
assert.equal(mondayOf("2026-11-30"), "2026-11-30");
assert.equal(mondayOf("2026-12-06"), "2026-11-30");
assert.equal(addDays("2026-03-28", 2), "2026-03-30", "a DST weekend is still two days");
const km = Array.from({ length: 21 }, (_, i) => i);          // 2026-11-12 … 2026-12-02
const on = dailyKm(km, "2026-12-02");
assert.equal(on("2026-12-02"), 20);
assert.equal(on("2026-11-12"), 0);
assert.equal(on("2026-11-11"), null, "before the series");
assert.equal(on("2026-12-03"), null, "after the sync");
assert.equal(weekKm(on, "2026-11-30", "2026-12-02"), 18 + 19 + 20, "this week so far");
assert.equal(weekKm(on, "2026-11-09", null), 0 + 1 + 2 + 3, "a week the series starts inside");
assert.equal(weekKm(on, "2026-11-09", null, true), null, "a partial week is not a whole one");
assert.deepEqual(completeWeeks(on, "2026-12-02", 3), [null, 4 + 5 + 6 + 7 + 8 + 9 + 10, 11 + 12 + 13 + 14 + 15 + 16 + 17]);
assert.equal(dailyKm(null, "2026-12-02")("2026-12-02"), null);

console.log("test_season_rules: ok");
