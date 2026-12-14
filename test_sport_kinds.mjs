// test_sport_kinds.mjs — the other-sport vocabulary the cockpit draws with:
// each kind's label and fill, a session's card line, and the per-day index
// that skips anything malformed.
import assert from "node:assert";
import { KINDS, isRunType, kindFill, sessionLabel, sessionLine, sessionsByDate } from "./sport-kinds.js";

const S = (date, kind, min, type, hr = 120) => ({ date, kind, type, min, hr });

assert.deepEqual(KINDS, ["strength", "cross", "other"]);

// labels: strength and bike by kind, other by its Garmin type
assert.equal(sessionLabel(S("2026-12-01", "strength", 59, "strength_training")), "Strength");
assert.equal(sessionLabel(S("2026-12-01", "cross", 45, "indoor_cycling")), "Bike");
assert.equal(sessionLabel(S("2026-12-01", "other", 120, "hiking")), "Hike");
assert.equal(sessionLabel(S("2026-12-01", "other", 30, "lap_swimming")), "Swim");
assert.equal(sessionLabel(S("2026-12-01", "other", 30, "open_water_swimming")), "Swim");
assert.equal(sessionLabel(S("2026-12-01", "other", 82, "multi_sport")), "Multisport");
assert.equal(sessionLabel(S("2026-12-11", "other", 45, "elliptical")), "Elliptical");
assert.equal(sessionLabel(S("2026-12-11", "other", 20, "indoor_rowing")), "Rowing");
assert.equal(sessionLabel(S("2026-12-11", "other", 15, "stair_climbing")), "Stepper");
assert.equal(sessionLabel(S("2026-12-01", "other", 40, "yoga")), "Other");

// a session's line: label · minutes · bpm, the bpm only when known
assert.equal(sessionLine(S("2026-12-01", "strength", 59, "strength_training", 116)), "Strength · 59 min · 116 bpm");
assert.equal(sessionLine(S("2026-12-01", "cross", 45, "indoor_cycling", null)), "Bike · 45 min");

// fills: one theme token per kind, nothing for anything else
assert.equal(kindFill("strength"), "var(--kindStrength)");
assert.equal(kindFill("cross"), "var(--kindCross)");
assert.equal(kindFill("other"), "var(--kindOther)");
assert.equal(kindFill("run"), undefined);
assert.equal(kindFill("constructor"), undefined, "no prototype key passes for a kind");
assert.equal(kindFill(undefined), undefined);

// the index: valid entries in from…to only, each day longest first
const ok = S("2026-12-01", "strength", 30, "strength_training");
const idx = sessionsByDate([
  ok,
  S("2026-12-01", "cross", 45, "indoor_cycling"),
  { ...ok, date: "x" },
  { ...ok, kind: "run" },
  { ...ok, min: "59" },
  { ...ok, min: 4 },
  { ...ok, type: "" },
  { ...ok, hr: "116" },
  null,
  S("2026-11-01", "strength", 50, "strength_training"),   // before from
  S("2026-12-04", "strength", 50, "strength_training"),   // after to
  S("2026-11-02", "other", 120, "hiking", null),          // the first day
  S("2026-12-03", "other", 20, "lap_swimming"),           // the last day
], "2026-11-02", "2026-12-03");
assert.deepEqual([...idx.keys()].sort(), ["2026-11-02", "2026-12-01", "2026-12-03"]);
assert.deepEqual(idx.get("2026-12-01").map((s) => [s.kind, s.min]), [["cross", 45], ["strength", 30]], "longest first");
assert.equal(idx.get("2026-11-02")[0].hr, null);
assert.equal(sessionsByDate(undefined, "2026-11-02", "2026-12-03").size, 0, "absent is empty");
assert.equal(sessionsByDate({ date: "2026-12-01" }, "2026-11-02", "2026-12-03").size, 0, "not a list is empty");

// activity-detail: a session that names its activity keeps the id; one
// without an id gets no key, and a malformed id costs the entry
const withId = sessionsByDate([{ date: "2026-12-11", kind: "other", type: "elliptical", min: 45, hr: 155, id: 77 }], "2026-12-01", "2026-12-31");
assert.equal(withId.get("2026-12-11")[0].id, 77);
const noId = sessionsByDate([S("2026-12-11", "other", 45, "elliptical", 155)], "2026-12-01", "2026-12-31");
assert.ok(!("id" in noId.get("2026-12-11")[0]), "no id, no key");
assert.equal(sessionsByDate([{ ...S("2026-12-11", "other", 45, "elliptical"), id: "77" }], "2026-12-01", "2026-12-31").size, 0);

// isRunType mirrors activity_archive._RUN_TYPE_SQL: contains "run", not "cycling"
for (const t of ["running", "treadmill_running", "trail_running"]) assert.equal(isRunType(t), true, t);
for (const t of ["cycling", "indoor_cycling", "strength_training", "elliptical", undefined, null, ""]) {
  assert.equal(isRunType(t), false, String(t));
}

console.log("test_sport_kinds: ok");
