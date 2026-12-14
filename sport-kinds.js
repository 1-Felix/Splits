// sport-kinds.js — the other-sport vocabulary: strength, bike and other days.
//
// The sync's `otherSessions` carries one entry per non-run session,
// { date, kind: "strength" | "cross" | "other", type: <Garmin typeKey>, min, hr, id? }.
// `id`, the Garmin activityId, links the session to /activity/:id; telemetry
// from before 2026-12-14 has none.
// `cross` is the plan's word; it is only ever cycling, so the page says "Bike".
// Each kind wears one muted theme token (topbar.js kindStrength/kindCross/
// kindOther), never a zone, a series or a status colour.

export const KINDS = ["strength", "cross", "other"];

// A Garmin typeKey that is a run — the mirror of activity_archive._RUN_TYPE_SQL
// (contains "run", not "cycling"). Everything else gets /activity/:id.
export const isRunType = (type) => {
  const t = String(type || "");
  return t.includes("run") && !t.includes("cycling");
};

const FILL = new Map([["strength", "var(--kindStrength)"], ["cross", "var(--kindCross)"], ["other", "var(--kindOther)"]]);
export const kindFill = (kind) => FILL.get(kind);

export function sessionLabel(s) {
  if (s.kind === "strength") return "Strength";
  if (s.kind === "cross") return "Bike";
  const t = String(s.type || "");
  if (t === "hiking") return "Hike";
  if (t.includes("swimming")) return "Swim";
  if (t === "multi_sport") return "Multisport";
  if (t === "elliptical") return "Elliptical";
  if (t === "indoor_rowing") return "Rowing";
  if (t === "stair_climbing") return "Stepper";
  return "Other";
}

// "Strength · 59 min · 116 bpm" — the bpm only when the watch had it
export const sessionLine = (s) =>
  sessionLabel(s) + " · " + s.min + " min" + (Number.isFinite(s.hr) ? " · " + s.hr + " bpm" : "");

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const valid = (s) => !!s && typeof s === "object" && ISO.test(s.date || "") && FILL.has(s.kind)
  && typeof s.type === "string" && s.type !== "" && Number.isInteger(s.min) && s.min >= 5
  && (s.hr == null || Number.isInteger(s.hr)) && (s.id == null || Number.isInteger(s.id));

// The sessions of each day from…to (inclusive), longest first. Anything
// malformed is skipped, so one bad entry never costs a day its other sessions.
export function sessionsByDate(list, from, to) {
  const idx = new Map();
  for (const s of Array.isArray(list) ? list : []) {
    if (!valid(s) || s.date < from || s.date > to) continue;
    const day = { date: s.date, kind: s.kind, type: s.type, min: s.min, hr: s.hr == null ? null : s.hr };
    if (s.id != null) day.id = s.id;
    if (idx.has(s.date)) idx.get(s.date).push(day);
    else idx.set(s.date, [day]);
  }
  for (const day of idx.values()) day.sort((a, b) => b.min - a.min);
  return idx;
}
