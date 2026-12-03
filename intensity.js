// intensity.js — which step of the one intensity ramp (z1..z5) a heart rate is on.
//
// The ramp is the only colour that means "how hard" (visual-language: darker is
// harder), so a split, a rep and a planned-vs-done fill all take their step from
// here instead of each page guessing its own thresholds.

// The athlete's own zone floors, Z1 first: the watch's bounds when the
// telemetry carries them, else the %maxHR bands the run page's HR track shades.
// null when neither is known, so a caller can say nothing instead of guessing.
export function zoneFloors(data) {
  const zones = data && Array.isArray(data.hrZones) ? data.hrZones : [];
  const floors = zones
    .filter((z) => z && Number.isFinite(z.lo) && z.z >= 1 && z.z <= 5)
    .sort((a, b) => a.z - b.z)
    .map((z) => z.lo);
  if (floors.length === 5) return floors;
  const max = data && data.profile && data.profile.maxHR;
  return max > 0 ? [0.5, 0.6, 0.7, 0.8, 0.9].map((f) => Math.round(max * f)) : null;
}

// 1..5, or null with no heart rate or no floors. Below Z1's floor is still Z1:
// an easy jog is the ramp's lightest step, not off the ramp.
export function hrZoneOf(hr, floors) {
  if (!Number.isFinite(hr) || hr <= 0 || !floors || !floors.length) return null;
  let z = 1;
  for (let i = 1; i < floors.length; i++) if (hr >= floors[i]) z = i + 1;
  return z;
}

// The token a mark of that step wears. Without a step the mark is drawn in
// faint ink: present, but saying nothing about intensity.
export const zoneColor = (z) => (z ? "var(--z" + z + ")" : "var(--faint)");
