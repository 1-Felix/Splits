// activity-model.js — the session page's pure view model (activity-detail).
// Plain asserts, no DOM, no server.
import assert from "node:assert";
import {
  typeLabel, facts, zoneBar, exerciseName, fieldRows, streamTracks, freshRows,
  displayName, subtitle, effectRows, setsModel, swimRows, recorded, zoneSpans, zoneOf,
} from "./activity-model.js";

// ── typeLabel ────────────────────────────────────────────────────────────────
assert.equal(typeLabel("indoor_cycling", "cross"), "Indoor bike", "checked before the cockpit's Bike");
assert.equal(typeLabel("cycling", "cross"), "Bike");
assert.equal(typeLabel("strength_training", "strength"), "Strength");
assert.equal(typeLabel("elliptical", "other"), "Elliptical");
assert.equal(typeLabel("lap_swimming", "other"), "Swim");
assert.equal(typeLabel("indoor_cardio", undefined), "Indoor cardio");
assert.equal(typeLabel("walking", undefined), "Walking");
assert.equal(typeLabel("other", undefined), "Other");
assert.equal(typeLabel("hiit", undefined), "HIIT");
assert.equal(typeLabel(undefined, undefined), "Other");

// ── facts ────────────────────────────────────────────────────────────────────
const strength = { kind: "session", cockpitKind: "strength", durationS: 2940, avgHr: 101, maxHr: 140,
  kcal: 239, teAerobic: 1.4, zoneMin: [7, 0, 0, 0, 0], underZ1Min: 42, sets: 18, reps: 162 };
assert.deepEqual(facts(strength), [
  { k: "Ø bpm", v: "101" }, { k: "max bpm", v: "140" }, { k: "kcal", v: "239" }, { k: "TE", v: "1.4" }]);
const { kcal, ...noKcal } = strength;
assert.equal(facts(noKcal).length, 3, "an absent fact is dropped, never padded");
assert.deepEqual(facts({ distanceM: 7076, avgSpeed: 4.06, avgHr: 115, elevGain: 37, powerAvg: 150 }), [
  { k: "km", v: "7.1" }, { k: "Ø km/h", v: "14.6" }, { k: "Ø bpm", v: "115" }, { k: "↑ m", v: "37" }],
  "distance wins over power");
assert.deepEqual(facts({ powerAvg: 180, powerNorm: 196, avgHr: 138, kcal: 667 }), [
  { k: "Ø W", v: "180" }, { k: "NP W", v: "196" }, { k: "Ø bpm", v: "138" }, { k: "kcal", v: "667" }]);
assert.deepEqual(facts(null), []);
// final review #1: a trainer's distance is no route — power wins indoors
// (real ride 23461106215: 22.7 trainer km, 130 W, 140 NP, no strap)
assert.deepEqual(facts({ distanceM: 22693, avgSpeed: 7.03, powerAvg: 130, powerNorm: 140, kcal: 507 }, "indoor_cycling"), [
  { k: "Ø W", v: "130" }, { k: "NP W", v: "140" }, { k: "kcal", v: "507" }]);
assert.deepEqual(facts({ distanceM: 1500, avgSpeed: 0.25, avgHr: 124, maxHr: 150, kcal: 90 }, "virtual_ride").map((f) => f.k),
  ["Ø bpm", "max bpm", "kcal"], "indoor distance without power falls to heart rate");
assert.equal(facts({ distanceM: 7076, avgSpeed: 4.06, powerAvg: 150 }, "cycling")[0].k, "km", "outdoors the route still leads");

// ── zoneBar ──────────────────────────────────────────────────────────────────
assert.equal(zoneBar({ avgHr: 100 }), null);
assert.deepEqual(zoneBar(strength), [
  { z: 0, label: "below zones", min: 42, range: null }, { z: 1, label: "Z1", min: 7, range: null }],
  "the time under Z1 is not a second Z1");
assert.deepEqual(zoneBar({ zoneMin: [0, 3, 24, 18, 0], underZ1Min: 0 }).map((s) => s.label), ["Z2", "Z3", "Z4"]);
const edged = { ...strength, zoneMin: [7, 2, 1, 1, 1], zoneLo: [115, 142, 158, 168, 177] };
assert.deepEqual(zoneBar(edged).map((s) => s.range), [
  "under 115 bpm", "115–141 bpm", "142–157 bpm", "158–167 bpm", "168–176 bpm", "177+ bpm"],
  "each segment names the bpm Garmin counted it on");

// ── zoneSpans / zoneOf: the bands and the zone of one reading ────────────────
assert.equal(zoneSpans(strength, 197), null, "no edges from Garmin, no bands");
assert.deepEqual(zoneSpans(edged, 197), [
  { z: 1, lo: 115, hi: 142 }, { z: 2, lo: 142, hi: 158 }, { z: 3, lo: 158, hi: 168 },
  { z: 4, lo: 168, hi: 177 }, { z: 5, lo: 177, hi: 197 }]);
assert.equal(zoneSpans(edged, null).at(-1).hi, 192, "no max on file: Z5 gets 15 bpm of headroom");
assert.equal(zoneOf(131, edged.zoneLo), "Z1");
assert.equal(zoneOf(142, edged.zoneLo), "Z2", "a floor belongs to its own zone");
assert.equal(zoneOf(190, edged.zoneLo), "Z5");
assert.equal(zoneOf(98, edged.zoneLo), "below zones");
assert.equal(zoneOf(131, undefined), null);
assert.equal(zoneOf(null, edged.zoneLo), null);

// ── exerciseName ─────────────────────────────────────────────────────────────
assert.equal(exerciseName("UNKNOWN"), "Not named");
assert.equal(exerciseName(undefined, undefined), "Not named");
assert.equal(exerciseName("HIP_RAISE"), "Hip raise");
assert.equal(exerciseName("PULL_UP"), "Pull-up");
assert.equal(exerciseName("TRICEPS_EXTENSION"), "Triceps extension");
assert.equal(exerciseName("BATTLE_ROPE"), "Battle rope", "anything else is prettified");
assert.equal(exerciseName("HIP_RAISE", "BARBELL_HIP_THRUST_WITH_BENCH"), "Barbell hip thrust with bench",
  "a subcategory wins over its category");
assert.equal(exerciseName("PUSH_UP", "PUSH_UP"), "Push-up", "a subcategory that repeats the category reads as it");

// ── fieldRows ────────────────────────────────────────────────────────────────
const rows = fieldRows({ ...strength, sweatMl: 450, bbDelta: 0, exercises: [{ category: "UNKNOWN" }],
  more: { steps: 20652, avgStrideLength: 83.95 } });
assert.deepEqual(rows.slice(0, 3), [
  { k: "Duration", v: "49:00" }, { k: "Calories", v: "239 kcal" }, { k: "Avg heart rate", v: "101 bpm" }]);
assert.ok(rows.some((r) => r.k === "Sweat (est.)" && r.v === "450 ml"));
assert.ok(rows.some((r) => r.k === "Body battery" && r.v === "0"), "bbDelta 0 is a real reading");
assert.deepEqual(rows.slice(-2), [{ k: "avgStrideLength", v: "83.95" }, { k: "steps", v: "20652" }],
  "more last, under its Garmin key, sorted");
for (const r of rows) assert.ok(!["kind", "cockpitKind", "exercises", "zoneMin"].includes(r.k), r.k);
assert.ok(rows.some((r) => r.k === "Below zones" && r.v === "42 min"));
assert.ok(!fieldRows(edged).some((r) => r.k === "zoneLo"), "the edges are drawn, not listed");
assert.deepEqual(fieldRows(null), []);

// ── streamTracks ─────────────────────────────────────────────────────────────
const t = [0, 1, 2];
assert.deepEqual(streamTracks({ t, hr: [100, 101, 102], extra: { directFooBar: [1, 2, 3] } }).map((x) => x.key),
  ["hr", "directFooBar"]);
const tracks = streamTracks({ t, d: [0, 1, 2], lat: [1, 1, 1], lon: [2, 2, 2], bb: [62, 61, 60],
  v: [2.5, null, 3], kcal: [5, 6, 7], hr: [100, 101, 102], extra: { zeta: [1, 1, 1], alpha: [0, 0, 1] } });
assert.deepEqual(tracks.map((x) => x.key), ["hr", "v", "kcal", "bb", "alpha", "zeta"],
  "fixed order, then extra sorted; t, d, lat and lon are not tracks");
const speed = tracks.find((x) => x.key === "v");
assert.equal(speed.label, "Speed");
assert.equal(speed.unit, "km/h");
assert.deepEqual(speed.values, [9, null, 10.8]);
assert.equal(tracks.find((x) => x.key === "alpha").label, "alpha");
assert.equal(tracks.find((x) => x.key === "alpha").unit, "");
assert.deepEqual(tracks.filter((x) => ["hr", "kcal", "bb"].includes(x.key)).map((x) => x.label),
  ["Heart rate", "Calories", "Body battery"]);
assert.deepEqual(streamTracks(null), []);

// ── freshRows ────────────────────────────────────────────────────────────────
assert.deepEqual(freshRows(undefined, undefined), []);
assert.deepEqual(freshRows({ sleepScore: 81, sleepHours: 7.4, restingHr: 48, hrvLastNight: 62,
  hrvStatus: "BALANCED" }, [null, 62, 50, 38, null]), [
  { k: "Sleep", v: "7.4 h · score 81" }, { k: "HRV", v: "62 ms · balanced" },
  { k: "Resting HR", v: "48 bpm" }, { k: "Body battery", v: "62 → 38" }]);
assert.deepEqual(freshRows({ sleepHours: 7.1, restingHr: 49 }, undefined), [
  { k: "Sleep", v: "7.1 h" }, { k: "Resting HR", v: "49 bpm" }]);
assert.deepEqual(freshRows(undefined, [null, null]), [], "an all-null bb stream is no reading");

// ── displayName + subtitle ───────────────────────────────────────────────────
assert.equal(displayName("Leinfelden-Echterdingen Radfahren"), null, "Garmin's place + type name");
assert.equal(displayName("Indoor Cycling"), null);
assert.equal(displayName("Schwimmbad"), null);
// the real archives' other defaults (Task 11): 107 lifts are just "Workout"
assert.equal(displayName("Workout"), null);
assert.equal(displayName("Indoor-Radfahren"), null);
assert.equal(displayName("Crosstrainer"), null);
assert.equal(displayName("Gaming - VALORANT"), "Gaming - VALORANT");
assert.equal(displayName("Training 🙂"), "Training 🙂");
assert.equal(displayName("Zur Oma"), "Zur Oma");
assert.equal(displayName(""), null);
assert.equal(subtitle({ startTimeLocal: "2026-12-11 18:05:00", durationS: 2940, name: "Training 🙂" }),
  "Fri 11 Dec 2026 · 18:05 · 49 min · Training 🙂");
assert.equal(subtitle({ startTimeLocal: "2026-07-12 09:30:00", durationS: 5400, name: "Stuttgart Radfahren" }),
  "Sun 12 Jul 2026 · 09:30 · 1 h 30 min");

// ── effectRows ───────────────────────────────────────────────────────────────
assert.deepEqual(effectRows({ teAerobic: 3.7, teAnaerobic: 2.1, teLabel: "AEROBIC_BASE", load: 164.8,
  modMin: 5, vigMin: 45, kcal: 667, restKcal: 127, sweatMl: 1141, bbDelta: -12 }), [
  { k: "Training effect", v: "3.7 aerobic · 2.1 anaerobic · Aerobic base" },
  { k: "Load", v: "164.8" }, { k: "Intensity minutes", v: "5 moderate · 45 vigorous" },
  { k: "Calories", v: "667 kcal · 127 resting" }, { k: "Sweat (est.)", v: "1141 ml" },
  { k: "Body battery", v: "−12" }]);
assert.deepEqual(effectRows({ vigMin: 3, bbDelta: 0 }), [
  { k: "Intensity minutes", v: "3 vigorous" }, { k: "Body battery", v: "0" }]);
assert.deepEqual(effectRows(null), []);

// ── setsModel ────────────────────────────────────────────────────────────────
assert.deepEqual(setsModel(strength), { total: "18 sets · 162 reps — counted by the watch", rows: [] });
assert.deepEqual(setsModel({ sets: 1, exercises: [{ category: "UNKNOWN", sets: 1 },
  { category: "SQUAT", subCategory: "GOBLET_SQUAT", sets: 3, reps: 1 }] }), {
  total: "1 set — counted by the watch", rows: [
    { name: "Not named", sets: "1 set", reps: "" }, { name: "Goblet squat", sets: "3 sets", reps: "1 rep" }] });
assert.equal(setsModel({ avgHr: 100 }), null, "nothing counted → no sets block");
assert.equal(setsModel(null), null);

// ── swimRows ─────────────────────────────────────────────────────────────────
assert.deepEqual(swimRows({ poolLengthM: 50, lengths: 9, strokes: 115, swolf: 50, strokesPerLength: 12.8 }), [
  { k: "Pool length", v: "50 m" }, { k: "Lengths", v: "9" }, { k: "Strokes", v: "115" },
  { k: "Swolf", v: "50" }, { k: "Strokes per length", v: "12.8" }]);
assert.deepEqual(swimRows({ avgHr: 120 }), []);

// final review #2: a stream of nothing but zeros is no sensor, not a reading
assert.equal(recorded([0, 0, null]), false);
assert.equal(recorded([null, null]), false);
assert.equal(recorded([0, 3]), true);
assert.deepEqual(streamTracks({ t: [0, 1, 2], hr: [0, 0, 0], res: [0, 0, null], bb: [5, 4, 3],
  extra: { directFoo: [0, 0, 0] } }).map((t) => t.key), ["bb"]);

console.log("test_activity_model: ok");
