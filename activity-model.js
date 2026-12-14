// activity-model.js — the session page's view model (activity-detail).
//
// Pure: no DOM, no fetch. Input is the API's activity response, its `detail`
// (the sync's session document, kind "session") and the stored streams. Every
// number shown comes from Garmin; this module only picks, labels and formats.
// An absent value stays absent — nothing is rendered as 0 or "—".
import { sessionLabel } from "./sport-kinds.js";

const has = (v) => v != null && v !== "";
const pretty = (key) => {
  const s = String(key || "").replace(/_/g, " ").trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : "";
};

const TYPE_NAMES = { hiit: "HIIT", e_sport: "E-sport" };

// The page title. Extends the cockpit's sessionLabel with a prettified
// fallback, so a type the cockpit does not draw still reads as itself.
export function typeLabel(type, cockpitKind) {
  if (type === "indoor_cycling") return "Indoor bike";
  const label = sessionLabel({ kind: cockpitKind, type });
  if (label !== "Other") return label;
  return TYPE_NAMES[type] || pretty(type) || "Other";
}

// Four numbers chosen by what the session has: a route's distance, else
// power, else HR. Indoors the distance is a trainer's or a machine's guess,
// not a route, so it never leads there.
const INDOOR = /indoor|virtual|treadmill/;
export function facts(doc, type) {
  if (!doc) return [];
  const d = doc;
  const fixed = (v, n) => (has(v) ? Number(v).toFixed(n) : null);
  const plain = (v) => (has(v) ? String(v) : null);
  let rows;
  if (has(d.distanceM) && !INDOOR.test(String(type || ""))) {
    rows = [["km", fixed(d.distanceM / 1000, 1)], ["Ø km/h", has(d.avgSpeed) ? fixed(d.avgSpeed * 3.6, 1) : null],
      ["Ø bpm", plain(d.avgHr)], ["↑ m", plain(d.elevGain)]];
  } else if (has(d.powerAvg)) {
    rows = [["Ø W", plain(d.powerAvg)], ["NP W", plain(d.powerNorm)], ["Ø bpm", plain(d.avgHr)], ["kcal", plain(d.kcal)]];
  } else {
    rows = [["Ø bpm", plain(d.avgHr)], ["max bpm", plain(d.maxHr)], ["kcal", plain(d.kcal)], ["TE", fixed(d.teAerobic, 1)]];
  }
  return rows.filter(([, v]) => v != null).map(([k, v]) => ({ k, v }));
}

// Garmin's own floors for this session (bpm, Z1..Z5), or null.
const floorsOf = (doc) => {
  const lo = doc && doc.zoneLo;
  return Array.isArray(lo) && lo.length === 5 && lo.every(Number.isFinite) ? lo : null;
};

// The bpm a zone covers on those floors; z 0 is the time below them.
const zoneRange = (z, lo) => {
  if (!lo) return null;
  if (z === 0) return "under " + lo[0] + " bpm";
  if (z === 5) return lo[4] + "+ bpm";
  return lo[z - 1] + "–" + (lo[z] - 1) + " bpm";
};

// Time in zones including the time below Z1; 0-minute segments drop out.
export function zoneBar(doc) {
  if (!doc || !Array.isArray(doc.zoneMin)) return null;
  const lo = floorsOf(doc);
  const segs = [{ z: 0, label: "below zones", min: doc.underZ1Min, range: zoneRange(0, lo) }];
  doc.zoneMin.forEach((min, i) => segs.push({ z: i + 1, label: "Z" + (i + 1), min, range: zoneRange(i + 1, lo) }));
  return segs.filter((s) => Number.isFinite(s.min) && s.min > 0);
}

// The heart-rate chart's bands: the floors Garmin counted this session's time
// in zones on, Z5 up to the athlete's max. No floors from Garmin, no bands —
// another sport's zones would draw edges this session was never counted on.
export function zoneSpans(doc, top) {
  const lo = floorsOf(doc);
  if (!lo) return null;
  const roof = Number.isFinite(top) && top > lo[4] ? top : lo[4] + 15;
  return lo.map((v, k) => ({ z: k + 1, lo: v, hi: k < 4 ? lo[k + 1] : roof }));
}

// The zone one heart-rate reading falls in, on those floors.
export function zoneOf(hr, zoneLo) {
  if (!Number.isFinite(hr) || hr <= 0 || !Array.isArray(zoneLo) || zoneLo.length !== 5) return null;
  if (hr < zoneLo[0]) return "below zones";
  let z = 1;
  for (let k = 1; k < 5; k++) if (hr >= zoneLo[k]) z = k + 1;
  return "Z" + z;
}

const EXERCISES = {
  HIP_RAISE: "Hip raise", DEADLIFT: "Deadlift", SHRUG: "Shrug", SQUAT: "Squat",
  BENCH_PRESS: "Bench press", ROW: "Row", PULL_UP: "Pull-up", PLANK: "Plank", LUNGE: "Lunge",
  CURL: "Curl", TRICEPS_EXTENSION: "Triceps extension", SIT_UP: "Sit-up", PUSH_UP: "Push-up",
  LATERAL_RAISE: "Lateral raise", FLYE: "Fly",
};

// Garmin's exercise keys, readable. The subcategory is the more precise name.
export function exerciseName(category, subCategory) {
  if (has(subCategory) && subCategory !== category) return pretty(subCategory);
  if (!has(category) || category === "UNKNOWN") return "Not named";
  return EXERCISES[category] || pretty(category);
}

const clock = (s) => {
  const t = Math.round(s), h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const mm = String(m).padStart(h ? 2 : 1, "0"), ss = String(sec).padStart(2, "0");
  return h ? h + ":" + mm + ":" + ss : mm + ":" + ss;
};
const unit = (u) => (v) => v + " " + u;
const kmh = (v) => (v * 3.6).toFixed(1) + " km/h";
const signed = (v) => (v > 0 ? "+" + v : v < 0 ? "−" + Math.abs(v) : "0");

// The session document's fields, in the design's table order, labelled.
const FIELDS = [
  ["durationS", "Duration", clock], ["movingS", "Moving time", clock],
  ["kcal", "Calories", unit("kcal")], ["restKcal", "Resting calories", unit("kcal")],
  ["avgHr", "Avg heart rate", unit("bpm")], ["maxHr", "Max heart rate", unit("bpm")],
  ["underZ1Min", "Below zones", unit("min")],
  ["teAerobic", "Aerobic training effect", String], ["teAnaerobic", "Anaerobic training effect", String],
  ["teLabel", "Training effect", pretty], ["load", "Training load", String],
  ["modMin", "Moderate intensity", unit("min")], ["vigMin", "Vigorous intensity", unit("min")],
  ["sweatMl", "Sweat (est.)", unit("ml")], ["bbDelta", "Body battery", signed],
  ["respAvg", "Avg respiration", unit("brpm")], ["respMin", "Min respiration", unit("brpm")],
  ["respMax", "Max respiration", unit("brpm")],
  ["stressAvg", "Avg stress", String], ["stressMax", "Max stress", String],
  ["distanceM", "Distance", (v) => (v / 1000).toFixed(2) + " km"],
  ["avgSpeed", "Avg speed", kmh], ["maxSpeed", "Max speed", kmh],
  ["elevGain", "Elevation gain", unit("m")], ["elevLoss", "Elevation loss", unit("m")],
  ["elevMin", "Min elevation", unit("m")], ["elevMax", "Max elevation", unit("m")],
  ["tempMin", "Min temperature", unit("°C")], ["tempMax", "Max temperature", unit("°C")],
  ["stepsAvg", "Avg cadence", unit("spm")], ["stepsMax", "Max cadence", unit("spm")],
  ["bikeCadAvg", "Avg bike cadence", unit("rpm")], ["bikeCadMax", "Max bike cadence", unit("rpm")],
  ["powerAvg", "Avg power", unit("W")], ["powerMax", "Max power", unit("W")],
  ["powerNorm", "Normalized power", unit("W")], ["power20Min", "Best 20 min power", unit("W")],
  ["tss", "Training stress score", String], ["if", "Intensity factor", String],
  ["strokes", "Strokes", String], ["swolf", "Swolf", String],
  ["strokesPerLength", "Strokes per length", String], ["poolLengthM", "Pool length", unit("m")],
  ["lengths", "Lengths", String], ["strokeDistM", "Stroke distance", unit("m")],
  ["sets", "Sets", String], ["activeSets", "Active sets", String], ["reps", "Reps", String],
  ["vo2max", "VO₂ max", String], ["laps", "Laps", String],
];
// drawn elsewhere on the page, so not repeated in the list
const DRAWN = new Set(["kind", "cockpitKind", "exercises", "powerCurve", "zoneMin", "powerZoneMin", "more"]);

// Every field the document holds: the named ones first, then any field this
// page does not know yet, then Garmin's own extra summary values (`more`).
export function fieldRows(doc) {
  if (!doc) return [];
  const rows = [];
  const known = new Set(FIELDS.map(([key]) => key));
  for (const [key, label, fmt] of FIELDS) if (has(doc[key])) rows.push({ k: label, v: fmt(doc[key]) });
  for (const [key, v] of Object.entries(doc)) {
    if (!known.has(key) && !DRAWN.has(key) && has(v) && typeof v !== "object") rows.push({ k: key, v: String(v) });
  }
  const more = doc.more && typeof doc.more === "object" ? doc.more : {};
  for (const key of Object.keys(more).sort()) if (has(more[key])) rows.push({ k: key, v: String(more[key]) });
  return rows;
}

const TRACKS = [
  ["hr", "Heart rate", "bpm"], ["v", "Speed", "km/h"], ["cad", "Cadence", "spm"],
  ["bcad", "Bike cadence", "rpm"], ["scad", "Swim cadence", "spm"], ["pwr", "Power", "W"],
  ["elev", "Elevation", "m"], ["vs", "Vertical speed", "m/s"], ["kcal", "Calories", "kcal/min"],
  ["bb", "Body battery", ""], ["resp", "Respiration", "brpm"], ["stress", "Stress", ""],
  ["temp", "Temperature", "°C"], ["res", "Resistance", ""], ["gap", "Grade-adjusted speed", "km/h"],
  ["pc", "Performance condition", ""],
];
const AXES = new Set(["t", "d", "lat", "lon", "extra"]);
const toKmh = (values) => values.map((x) => (x == null ? null : Math.round(x * 36) / 10));

// One chart track per stream the watch recorded: the known columns in a fixed
// order, any other column under its own key, then `extra` (unknown Garmin
// metrics) sorted. t/d are axes and lat/lon are the map.
// A stream holds a reading when one sample is neither null nor 0: a watch
// with no strap or no sensor writes 0 every second (0 bpm, 0 W), and that is
// nothing recorded, not a value.
export function recorded(values) {
  return Array.isArray(values) && values.some((x) => x != null && x !== 0);
}

export function streamTracks(streams) {
  if (!streams || typeof streams !== "object") return [];
  const out = [];
  const known = new Set(TRACKS.map(([key]) => key));
  const usable = recorded;
  for (const [key, label, u] of TRACKS) {
    if (!usable(streams[key])) continue;
    const values = key === "v" || key === "gap" ? toKmh(streams[key]) : streams[key];
    out.push({ key, label, unit: u, values });
  }
  for (const key of Object.keys(streams).sort()) {
    if (!known.has(key) && !AXES.has(key) && usable(streams[key])) out.push({ key, label: key, unit: "", values: streams[key] });
  }
  const extra = streams.extra && typeof streams.extra === "object" ? streams.extra : {};
  for (const key of Object.keys(extra).sort()) {
    if (usable(extra[key])) out.push({ key, label: key, unit: "", values: extra[key] });
  }
  return out;
}

// How fresh the athlete began that day: the API's `day` plus body battery
// from the session's own bb stream (first → last reading).
export function freshRows(day, bb) {
  const d = day || {};
  const rows = [];
  const sleep = [has(d.sleepHours) ? d.sleepHours + " h" : null, has(d.sleepScore) ? "score " + d.sleepScore : null]
    .filter(Boolean);
  if (sleep.length) rows.push({ k: "Sleep", v: sleep.join(" · ") });
  const hrv = [has(d.hrvLastNight) ? d.hrvLastNight + " ms" : null,
    has(d.hrvStatus) ? String(d.hrvStatus).replace(/_/g, " ").toLowerCase() : null].filter(Boolean);
  if (hrv.length) rows.push({ k: "HRV", v: hrv.join(" · ") });
  if (has(d.restingHr)) rows.push({ k: "Resting HR", v: d.restingHr + " bpm" });
  const readings = Array.isArray(bb) ? bb.filter((x) => x != null) : [];
  if (readings.length) rows.push({ k: "Body battery", v: readings[0] + " → " + readings[readings.length - 1] });
  return rows;
}

// What the session did to the athlete, in Garmin's words and numbers.
export function effectRows(doc) {
  if (!doc) return [];
  const rows = [];
  const join = (parts) => parts.filter(Boolean).join(" · ");
  const te = join([has(doc.teAerobic) ? Number(doc.teAerobic).toFixed(1) + " aerobic" : null,
    has(doc.teAnaerobic) ? Number(doc.teAnaerobic).toFixed(1) + " anaerobic" : null,
    has(doc.teLabel) ? pretty(doc.teLabel) : null]);
  if (te) rows.push({ k: "Training effect", v: te });
  if (has(doc.load)) rows.push({ k: "Load", v: String(doc.load) });
  const im = join([doc.modMin ? doc.modMin + " moderate" : null, doc.vigMin ? doc.vigMin + " vigorous" : null]);
  if (im) rows.push({ k: "Intensity minutes", v: im });
  const kc = join([has(doc.kcal) ? doc.kcal + " kcal" : null, has(doc.restKcal) ? doc.restKcal + " resting" : null]);
  if (kc) rows.push({ k: "Calories", v: kc });
  if (has(doc.sweatMl)) rows.push({ k: "Sweat (est.)", v: doc.sweatMl + " ml" });
  if (has(doc.bbDelta)) rows.push({ k: "Body battery", v: signed(doc.bbDelta) });
  return rows;
}

const count = (n, one, many) => (n ? n + " " + (n === 1 ? one : many) : "");

// The strength block: the watch's totals and, when it recorded them, one row
// per exercise. null when the watch counted nothing.
export function setsModel(doc) {
  if (!doc) return null;
  const ex = Array.isArray(doc.exercises) ? doc.exercises : [];
  if (!doc.sets && !doc.reps && !ex.length) return null;
  const totals = [count(doc.sets, "set", "sets"), count(doc.reps, "rep", "reps")].filter(Boolean).join(" · ");
  return {
    total: (totals || "Exercises") + " — counted by the watch",
    rows: ex.map((e) => ({ name: exerciseName(e.category, e.subCategory),
      sets: count(e.sets, "set", "sets"), reps: count(e.reps, "rep", "reps") })),
  };
}

const SWIM = [["poolLengthM", "Pool length", unit("m")], ["lengths", "Lengths", String],
  ["strokes", "Strokes", String], ["swolf", "Swolf", String],
  ["strokesPerLength", "Strokes per length", String], ["strokeDistM", "Stroke distance", unit("m")]];
export function swimRows(doc) {
  if (!doc) return [];
  return SWIM.filter(([key]) => has(doc[key])).map(([key, k, fmt]) => ({ k, v: fmt(doc[key]) }));
}

// Garmin names a session "<place> <type>" ("Stuttgart Radfahren") or just its
// type ("Indoor Cycling"); such a name says nothing the title does not.
const GENERIC = ["radfahren", "gehen", "wandern", "laufen", "schwimmen", "freiwasserschwimmen",
  "schwimmbad", "multisport", "krafttraining", "crosstrainer", "rudern", "cardio", "hiit",
  "cycling", "indoor cycling", "walking", "hiking", "swimming", "open water swimming",
  "pool swim", "strength", "strength training", "elliptical", "rowing", "indoor rowing",
  "stair stepper", "breathwork", "yoga", "pilates", "other", "workout", "indoor-radfahren"];
export function displayName(name) {
  const n = String(name || "").trim();
  if (!n) return null;
  const low = n.toLowerCase();
  return GENERIC.some((g) => low === g || low.endsWith(" " + g)) ? null : n;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const minutes = (s) => {
  const m = Math.round(s / 60), h = Math.floor(m / 60);
  return h ? h + " h" + (m % 60 ? " " + (m % 60) + " min" : "") : m + " min";
};

// "Fri 11 Dec 2026 · 18:05 · 49 min · Training 🙂" — local wall time as Garmin
// stored it, the name only when it is the athlete's own.
export function subtitle(act) {
  const parts = [];
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String((act && act.startTimeLocal) || ""));
  if (m) {
    const date = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    parts.push(DAYS[date.getUTCDay()] + " " + +m[3] + " " + MONTHS[+m[2] - 1] + " " + m[1], m[4] + ":" + m[5]);
  }
  if (act && Number.isFinite(act.durationS) && act.durationS > 0) parts.push(minutes(act.durationS));
  const name = displayName(act && act.name);
  if (name) parts.push(name);
  return parts.join(" · ");
}
