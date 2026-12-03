// test_intensity.mjs — a heart rate lands on the right step of the z1..z5 ramp.
import assert from "node:assert";
import { zoneFloors, hrZoneOf, zoneColor } from "./intensity.js";

// the watch's own bounds win when all five are present
const watch = {
  profile: { maxHR: 199 },
  hrZones: [
    { z: 3, lo: 155, hi: 169 }, { z: 1, lo: 126, hi: 139 }, { z: 5, lo: 184, hi: 199 },
    { z: 2, lo: 140, hi: 154 }, { z: 4, lo: 170, hi: 183 },
  ],
};
const floors = zoneFloors(watch);
assert.deepStrictEqual(floors, [126, 140, 155, 170, 184], "floors come back Z1 first, whatever order they arrive in");

assert.strictEqual(hrZoneOf(150, floors), 2, "150 bpm is Z2 on 126/140/155/170/184");
assert.strictEqual(hrZoneOf(155, floors), 3, "a zone's floor belongs to that zone");
assert.strictEqual(hrZoneOf(154, floors), 2, "one beat under the floor does not");
assert.strictEqual(hrZoneOf(199, floors), 5, "max HR is Z5");
assert.strictEqual(hrZoneOf(230, floors), 5, "above the top zone is still Z5");
assert.strictEqual(hrZoneOf(98, floors), 1, "below Z1's floor is the lightest step, not off the ramp");

// no heart rate, no colour claim
for (const hr of [null, undefined, 0, -3, NaN, "150"]) {
  assert.strictEqual(hrZoneOf(hr, floors), null, `hr ${String(hr)} has no zone`);
}
assert.strictEqual(hrZoneOf(150, null), null, "no floors, no zone");

// telemetry without bounds falls back to the %maxHR bands the HR track shades
assert.deepStrictEqual(zoneFloors({ profile: { maxHR: 190 }, hrZones: [{ z: 1, min: 95 }] }),
  [95, 114, 133, 152, 171], "minutes-only zones fall back to %maxHR");
assert.deepStrictEqual(zoneFloors({ profile: { maxHR: 200 } }), [100, 120, 140, 160, 180]);
assert.strictEqual(zoneFloors({}), null, "no zones and no max HR: nothing to place a heart rate in");
assert.strictEqual(zoneFloors(null), null);

assert.strictEqual(zoneColor(4), "var(--z4)", "a step wears its ramp token");
assert.strictEqual(zoneColor(null), "var(--faint)", "no step is drawn in faint ink");

console.log("ALL PASS");
