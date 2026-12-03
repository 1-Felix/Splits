// cockpit-marks.js — the cockpit's small SVG marks as React elements.
//
// The grammar every mark follows: outline = the plan, fill = what you did,
// a missed plan is a dashed faint outline (never red); one intensity ramp
// var(--z1..z5), darker/stronger = harder; var(--accent) marks now and you,
// nothing else; an estimate is dashed, a suspect input dotted.
//
// Each builder takes React and plain numbers and returns an element sized to
// the width it is given (W, CSS px). The svg keeps that width as its viewBox
// and scales with its box, so a width that is slightly off never overflows.
// Labels are SVG <text> with a CSS class; their sizes live in the page CSS.
//
// What a mark holds beyond its label rides in a data-tip attribute (lines
// joined by "\n", the first a heading): cockpit-tip.js shows it on hover,
// tap or focus. Small marks get an invisible .ck-hit target the size of their
// column, drawn last so it sits on top.

import { zoneColor } from "./intensity.js";
import { kindFill } from "./sport-kinds.js";

// the shared ramp; a mark with no step keeps the page's faint fallback
const Z = (z) => (z >= 1 && z <= 5 ? zoneColor(z) : "var(--ck-faint)");
const r1 = (x) => Math.round(x * 10) / 10;
const fmtPace = (s) => Math.floor(s / 60) + ":" + String(Math.round(s % 60)).padStart(2, "0");
export const fmtTime = (sec) => {
  const s = Math.round(sec), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  return h ? h + ":" + String(m).padStart(2, "0") + ":" + String(ss).padStart(2, "0") : m + ":" + String(ss).padStart(2, "0");
};

function svg(R, W, H, cls, label, kids, tip) {
  return R.createElement("svg", {
    className: "ck-svg " + cls, viewBox: "0 0 " + r1(W) + " " + r1(H), width: "100%",
    preserveAspectRatio: "xMinYMin meet", role: "img", "aria-label": label, "data-tip": tip || undefined,
    style: { display: "block", height: "auto", maxWidth: r1(W) + "px", overflow: "visible" },
  }, ...kids);
}
const hit = (R, key, x, y, w, h, tip) => R.createElement("rect", { key, className: "ck-hit", x: r1(x), y: r1(y),
  width: r1(Math.max(1, w)), height: r1(Math.max(1, h)), "data-tip": tip });
const tipOf = (...lines) => lines.filter(Boolean).join("\n");

// A done bar split by the minutes it spent in each zone, easiest first (at the
// base, or the left), so the bar itself says how hard the day was. Without
// minutes it is one block in the day's zone.
function zoneFill(R, day, x, y, w, h, across) {
  const zm = Array.isArray(day.zones) ? day.zones : null, tot = zm ? zm.reduce((a, b) => a + b, 0) : 0;
  if (!tot) return [R.createElement("rect", { key: "d", x: r1(x), y: r1(y), width: r1(w), height: r1(h), fill: day.zone ? Z(day.zone) : "var(--sub)" })];
  const out = [];
  let at = across ? x : y + h;
  zm.forEach((m, i) => {
    if (!(m > 0)) return;
    const len = (across ? w : h) * (m / tot);
    out.push(across
      ? R.createElement("rect", { key: "d" + i, x: r1(at), y: r1(y), width: r1(len), height: r1(h), fill: Z(i + 1) })
      : R.createElement("rect", { key: "d" + i, x: r1(x), y: r1(at - len), width: r1(w), height: r1(len), fill: Z(i + 1) }));
    at += across ? len : -len;
  });
  return out;
}
const text = (R, x, y, t, cls, anchor) =>
  R.createElement("text", { x: r1(x), y: r1(y), className: cls, textAnchor: anchor || "start" }, t);
const CHAR = 6.4;   // px per character at the 11–12px label size, for collision only

// Place labels on up to two rows without overlap; returns { nodes, rows }.
function labelRows(R, labels, W, y1, y2) {
  const nodes = [];
  let end1 = -1e9, end2 = -1e9, rows = labels.length ? 1 : 0;
  for (const l of [...labels].sort((a, b) => a.x - b.x)) {
    const w = l.t.length * CHAR;
    let anchor = "middle", x = l.x, start = x - w / 2;
    if (start < 0) { anchor = "start"; x = 0; start = 0; }
    if (start + w > W) { anchor = "end"; x = W; start = W - w; }
    let y = y1;
    if (start < end1 + 6) {
      if (start < end2 + 6) continue;            // no room on either row: drop it
      y = y2; end2 = start + w; rows = 2;
    } else end1 = start + w;
    nodes.push(text(R, x, y, l.t, l.cls, anchor));
  }
  return { nodes, rows };
}

// ── season ribbon ────────────────────────────────────────────────────────────
// weeks: [{ mon, plan, done, now, flag, gate }] — bar height = km; outline =
// planned km, fill = run km; flags = races, dashed ticks = gates; the now week
// in accent; `future` dotted slots = the open season ahead.
export function ribbon(R, rb, W, big) {
  const weeks = rb.weeks || [], fut = rb.future || 0, n = weeks.length + fut;
  if (!weeks.length) return null;
  const gap = n > 30 ? 1.5 : n > 18 ? 2 : 3;
  const cw = Math.max(1, (W - gap * (n - 1)) / n);
  const top = 18, H = big ? 64 : 36, base = top + H;
  const maxKm = Math.max(1, ...weeks.map((w) => Math.max(w.plan || 0, w.done || 0)));
  const hOf = (km) => (km > 0 ? Math.max(2, (km / maxKm) * H) : 0);
  const kids = [], labels = [];
  weeks.forEach((w, i) => {
    const x = i * (cw + gap), cx = x + cw / 2, k = "w" + i;
    if (w.sel) {   // the week on show below, when it is not this one
      kids.push(R.createElement("rect", { key: k + "s", className: "ck-rb-sel", x: r1(x - gap / 2), y: top - 14, width: r1(cw + gap),
        height: base - top + 14 + 3, rx: 2, fill: "var(--ck-band-ink)", fillOpacity: 0.09 }));
      kids.push(R.createElement("rect", { key: k + "u", x: r1(x), y: base + 3, width: r1(cw), height: 2.5, fill: "var(--ck-band-ink)" }));
    }
    if (w.plan > 0) {
      const ph = hOf(w.plan);
      kids.push(R.createElement("rect", { key: k + "p", x: r1(x + 0.6), y: r1(base - ph + 0.6), width: r1(Math.max(0.5, cw - 1.2)),
        height: r1(Math.max(0.5, ph - 0.6)), fill: "none", stroke: w.now ? "var(--accent)" : "var(--ck-band-sub)", strokeWidth: 1.2 }));
    }
    if (w.done > 0) {
      const dh = hOf(w.done);
      kids.push(R.createElement("rect", { key: k + "d", x: r1(x), y: r1(base - dh), width: r1(cw), height: r1(dh),
        fill: w.now ? "var(--accent)" : "var(--ck-band-ink)" }));
    }
    if (w.now) {
      kids.push(R.createElement("path", { key: k + "n", d: `M${r1(cx - 4)} ${base + 10} L${r1(cx)} ${base + 4} L${r1(cx + 4)} ${base + 10} Z`, fill: "var(--accent)" }));
      if (!w.flag) labels.push({ x: cx, t: "now", cls: "ck-rb-now" });
    }
    if (w.flag) {
      kids.push(R.createElement("line", { key: k + "f", x1: r1(cx), y1: base, x2: r1(cx), y2: top - 14, stroke: "var(--ck-band-ink)", strokeWidth: 1.2 }));
      kids.push(R.createElement("path", { key: k + "g", d: `M${r1(cx)} ${top - 14} l8 3.5 l-8 3.5 Z`, fill: "var(--ck-band-ink)" }));
      labels.push({ x: cx, t: w.flag, cls: w.now ? "ck-rb-flag ck-rb-now" : "ck-rb-flag" });
    }
    if (w.gate) {
      kids.push(R.createElement("line", { key: k + "t", x1: r1(cx), y1: base, x2: r1(cx), y2: top - 6, stroke: "var(--ck-band-ink)",
        strokeWidth: 1.2, strokeDasharray: "2 2" }));
      labels.push({ x: cx, t: w.gate, cls: "ck-rb-gate" });
    }
  });
  weeks.forEach((w, i) => { if (w.tip) kids.push(hit(R, "h" + i, i * (cw + gap) - gap / 2, top - 14, cw + gap, base - top + 14, w.tip)); });
  if (fut) {
    const x0 = weeks.length * (cw + gap);
    kids.push(R.createElement("line", { key: "fut", x1: r1(x0), y1: base - 0.75, x2: r1(W), y2: base - 0.75, stroke: "var(--ck-band-sub)",
      strokeWidth: 1.5, strokeDasharray: "1.5 4", strokeLinecap: "round" }));
    if (rb.futureLabel) kids.push(text(R, W, base - 6, rb.futureLabel, "ck-rb-open", "end"));
  }
  const lr = labelRows(R, labels, W, base + 22, base + 36);
  return svg(R, W, base + (lr.rows === 2 ? 40 : lr.rows ? 26 : 12), "ck-ribbon", rb.label || "Weekly km this season", kids.concat(lr.nodes));
}

// ── the phone's week picker ──────────────────────────────────────────────────
// The ribbon's weeks again, small, under the week they pick: a box around the
// week on show, this week in the accent, the race flagged. Decoration only:
// the slider around it carries the role and the value.
export function weekTrack(R, weeks, W) {
  const n = weeks.length;
  if (!n) return null;
  const slot = W / n, gap = n > 30 ? 1.5 : 2, bw = Math.max(1, slot - gap);
  const top = 12, H = 24, base = top + H;
  const maxKm = Math.max(1, ...weeks.map((w) => Math.max(w.plan || 0, w.done || 0)));
  const hOf = (km) => (km > 0 ? Math.max(2, (km / maxKm) * H) : 0);
  const kids = [];
  const on = Math.max(0, weeks.findIndex((w) => w.sel) >= 0 ? weeks.findIndex((w) => w.sel) : weeks.findIndex((w) => w.now));
  const boxW = Math.max(slot + 4, 14), boxX = Math.min(W - boxW, Math.max(0, on * slot + slot / 2 - boxW / 2));
  kids.push(R.createElement("rect", { key: "box", className: "ck-wt-box", x: r1(boxX), y: 2, width: r1(boxW), height: base, rx: 3,
    fill: "var(--ink)", fillOpacity: 0.06, stroke: "var(--ink)", strokeWidth: 1.5 }));
  weeks.forEach((w, i) => {
    const x = i * slot + gap / 2, k = "t" + i;
    if (w.plan > 0) {
      const ph = hOf(w.plan);
      kids.push(R.createElement("rect", { key: k + "p", x: r1(x + 0.5), y: r1(base - ph + 0.5), width: r1(Math.max(0.5, bw - 1)),
        height: r1(Math.max(0.5, ph - 0.5)), fill: "none", stroke: w.now ? "var(--accent)" : "var(--ck-faint)", strokeWidth: 1 }));
    }
    if (w.done > 0) {
      const dh = hOf(w.done);
      kids.push(R.createElement("rect", { key: k + "d", x: r1(x), y: r1(base - dh), width: r1(bw), height: r1(dh), fill: w.now ? "var(--accent)" : "var(--sub)" }));
    }
    if (!w.plan && !w.done) kids.push(R.createElement("rect", { key: k + "z", x: r1(x), y: base - 1.5, width: r1(bw), height: 1.5, fill: "var(--line)" }));
    if (w.flag) {
      const cx = x + bw / 2, fd = cx > W - 8 ? -6 : 6;   // the last week's flag flies inward
      kids.push(R.createElement("line", { key: k + "f", x1: r1(cx), y1: base, x2: r1(cx), y2: 1, stroke: "var(--ink)", strokeWidth: 1.2 }));
      kids.push(R.createElement("path", { key: k + "g", d: `M${r1(cx)} 1 l${fd} 3 l${-fd} 3 Z`, fill: "var(--ink)" }));
    }
  });
  const nowI = weeks.findIndex((w) => w.now);
  if (nowI >= 0) {
    const cx = nowI * slot + slot / 2;
    kids.push(R.createElement("path", { key: "now", d: `M${r1(cx - 4)} ${base + 10} L${r1(cx)} ${base + 4} L${r1(cx + 4)} ${base + 10} Z`, fill: "var(--accent)" }));
  }
  return R.createElement("svg", { className: "ck-svg ck-wtrack", viewBox: `0 0 ${r1(W)} ${base + 10}`, width: "100%", "aria-hidden": "true",
    preserveAspectRatio: "none", style: { display: "block", height: base + 10 + "px", overflow: "visible" } }, ...kids);
}

// A day's other sessions (strength, bike, other) are flat tiles in their
// kind's colour, never on a zone fill: under the column bar's baseline, or
// after the row bar's run marks.
const tile = (R, key, x, y, w, h, s) => R.createElement("rect", { key, className: "ck-tile", x: r1(x), y: r1(y),
  width: r1(w), height: r1(h), rx: 2, fill: kindFill(s.kind) });
const TILE = 9, TILE_GAP = 2;

// ── one day's bar (week strip and race week) ─────────────────────────────────
// day: { plan, done, zone, missed, race, sessions } on a shared scale maxKm.
// `tileRows` (the strip's most sessions on one day, at most 2) adds room under
// the baseline so every column of the strip keeps one height.
export function dayBar(R, day, maxKm, H, flagRoom, tileRows = 0) {
  const W = 30, top = flagRoom ? 18 : 2, base = top + H;
  const sessions = (day.sessions || []).slice(0, tileRows);
  const hOf = (km) => Math.max(5, (km / maxKm) * H);
  const kids = [];
  if (day.plan > 0) {
    const ph = hOf(day.plan);
    kids.push(R.createElement("rect", { key: "p", x: 1, y: r1(base - ph + 1), width: W - 2, height: r1(ph - 2), fill: "none",
      stroke: day.missed ? "var(--ck-faint)" : Z(day.zone), strokeWidth: 2, strokeDasharray: day.missed ? "3 3" : undefined }));
  }
  if (day.done > 0) {
    const dh = hOf(day.done);
    kids.push(...zoneFill(R, day, 0, base - dh, W, dh, false));
  }
  if (day.race) {
    const ft = base - hOf(day.plan || day.done || 0) - 3;
    kids.push(R.createElement("line", { key: "fl", x1: W / 2, y1: r1(ft), x2: W / 2, y2: r1(ft - 14), stroke: "var(--ink)", strokeWidth: 1.2 }));
    kids.push(R.createElement("path", { key: "fg", d: `M${W / 2} ${r1(ft - 14)} l8 3.5 l-8 3.5 Z`, fill: "var(--ink)" }));
  }
  if (!day.plan && !day.done && !(day.sessions || []).length) {
    kids.push(R.createElement("line", { key: "b", x1: 7, y1: base - 1, x2: W - 7, y2: base - 1,
      stroke: day.doneOther ? "var(--ink)" : "var(--ck-faint)", strokeWidth: 2 }));
  }
  sessions.forEach((s, i) => kids.push(tile(R, "s" + i, 0, base + TILE_GAP + i * (TILE + TILE_GAP), W, TILE, s)));
  const SH = base + tileRows * (TILE + TILE_GAP);
  return R.createElement("svg", { className: "ck-daybar", viewBox: `0 0 ${W} ${SH}`, width: W, height: SH,
    "aria-hidden": "true", style: { display: "block", overflow: "visible" } }, ...kids);
}

// ── one day's bar lying down (the planned week's rows) ──────────────────────
// The same marks as dayBar on a shared scale: outline the plan, fill what was
// run, dash a miss; a day with no km is a short tick, ink once done. Other
// sessions are up to two square tiles where the tick sits, or 4 px after the
// run marks: up to 26 px past W, which the page's .has-tiles agenda keeps free.
export function dayHBar(R, day, maxKm, W) {
  const H = 10, wOf = (km) => Math.max(5, (km / maxKm) * W);
  const kids = [];
  if (day.plan > 0) {
    kids.push(R.createElement("rect", { key: "p", x: 1, y: 1, width: r1(wOf(day.plan) - 2), height: H - 2, fill: "none",
      stroke: day.missed ? "var(--ck-faint)" : Z(day.zone), strokeWidth: 2, strokeDasharray: day.missed ? "3 3" : undefined }));
  }
  if (day.done > 0) kids.push(...zoneFill(R, day, 0, 0, wOf(day.done), H, true));
  const sessions = (day.sessions || []).slice(0, 2);
  if (!day.plan && !day.done && day.day && !sessions.length) {
    kids.push(R.createElement("line", { key: "t", x1: 0, y1: H / 2, x2: 10, y2: H / 2,
      stroke: day.doneOther ? "var(--ink)" : "var(--ck-faint)", strokeWidth: 2 }));
  }
  const x0 = day.plan || day.done ? Math.max(day.plan ? wOf(day.plan) : 0, day.done ? wOf(day.done) : 0) + 4 : 0;
  sessions.forEach((s, i) => kids.push(tile(R, "s" + i, x0 + i * (H + 2), 0, H, H, s)));
  if (day.race) {
    const x = r1(Math.min(W - 9, wOf(day.plan || day.done || 0) + 4));
    kids.push(R.createElement("line", { key: "fl", x1: x, y1: H, x2: x, y2: -4, stroke: "var(--ink)", strokeWidth: 1.2 }));
    kids.push(R.createElement("path", { key: "fg", d: `M${x} -4 l8 3.5 l-8 3.5 Z`, fill: "var(--ink)" }));
  }
  return R.createElement("svg", { className: "ck-dayhbar", viewBox: `0 0 ${W} ${H}`, width: W, height: H,
    "aria-hidden": "true", style: { display: "block", overflow: "visible" } }, ...kids);
}

// ── intensity scale with the ready-for bracket ───────────────────────────────
// Z1..Z5 on the one ramp, each with its bpm when the athlete's zones are known;
// the accent bracket spans what today's readiness supports; a triangle marks
// the planned session's zone.
const bpmOf = (b) => (b.hi ? b.lo + "–" + b.hi : b.lo + "+");
export function zScale(R, sc, W) {
  const gap = 3, sw = (W - gap * 4) / 5, y = 22, hh = 12;
  const bands = Array.isArray(sc.zones) && sc.zones.length === 5 ? sc.zones : null;
  const lead = sc.planned ? 24 : 16, H = y + hh + lead + (bands ? 17 : 4);
  const kids = [], hits = [];
  for (let z = 1; z <= 5; z++) {
    const x = (z - 1) * (sw + gap);
    const on = sc.ceiling == null || z <= sc.ceiling;
    kids.push(R.createElement("rect", { key: "z" + z, x: r1(x), y, width: r1(sw), height: hh, fill: Z(z), opacity: on ? 1 : 0.2 }));
    const planned = sc.planned === z;
    if (planned) {
      kids.push(R.createElement("path", { key: "pm", d: `M${r1(x + sw / 2 - 5)} ${y + hh + 10} L${r1(x + sw / 2)} ${y + hh + 4} L${r1(x + sw / 2 + 5)} ${y + hh + 10} Z`, fill: "var(--ink)" }));
    }
    kids.push(text(R, x + sw / 2, y + hh + lead, "Z" + z, planned ? "ck-zs-l ck-zs-plan" : on ? "ck-zs-l ck-zs-on" : "ck-zs-l", "middle"));
    const b = bands && bands[z - 1];
    if (b) kids.push(text(R, x + sw / 2, y + hh + lead + 14, bpmOf(b), on ? "ck-zs-bpm ck-zs-on" : "ck-zs-bpm", "middle"));
    hits.push(hit(R, "h" + z, x - gap / 2, y - 2, sw + gap, H - y + 2, tipOf(
      "Z" + z + (b ? " · " + b.name : ""), b ? bpmOf(b) + " bpm" : null,
      planned ? "today's session" : null, on ? null : "above today's readiness")));
  }
  if (sc.ceiling != null) {
    const x1 = sc.ceiling * (sw + gap) - gap;
    kids.push(R.createElement("path", { key: "br", d: `M0 ${y - 3} V${y - 8} H${r1(x1)} V${y - 3}`, fill: "none", stroke: "var(--accent)", strokeWidth: 2 }));
    kids.push(text(R, 0, y - 12, "ready for", "ck-zs-b"));
    const top = bands && bands[sc.ceiling - 1];
    hits.push(hit(R, "hb", 0, 0, x1, y - 2, tipOf("Ready for Z1–Z" + sc.ceiling + (top && top.hi ? ", up to " + top.hi + " bpm" : ""), sc.ready)));
  }
  const label = (sc.ceiling != null ? "Ready for zone 1 to " + sc.ceiling : "Intensity zones")
    + (sc.planned ? ", planned zone " + sc.planned : "")
    + (bands ? "; " + bands.map((b) => "zone " + b.z + " " + bpmOf(b)).join(", ") + " bpm" : "");
  return svg(R, W, H, "ck-zscale", label, kids.concat(hits));
}

// ── per-km split bars ────────────────────────────────────────────────────────
// Height = speed (taller = faster) on a scale of at least 60 s/km, colour =
// the km's HR zone; an optional dashed plan pace line across every km.
export function splitBars(R, splits, W, H, opts = {}) {
  const sp = (splits || []).filter((s) => s && s.pace > 0);
  if (!sp.length) return null;
  const n = sp.length, gap = n > 14 ? 2 : 4, bw = (W - gap * (n - 1)) / n;
  const paces = sp.map((s) => s.pace).concat(opts.planPace ? [opts.planPace] : []);
  let fast = Math.min(...paces) - 15, slow = Math.max(...paces) + 15;
  if (slow - fast < 60) { const mid = (slow + fast) / 2; fast = mid - 30; slow = mid + 30; }
  const top = 16;
  const yOf = (p) => top + ((Math.min(p, slow) - fast) / (slow - fast)) * (H - top - 4);
  const kids = [], hits = [];
  const labelAll = n <= 8;
  sp.forEach((s, i) => {
    const x = i * (bw + gap), y = yOf(s.pace);
    kids.push(R.createElement("rect", { key: "s" + i, x: r1(x), y: r1(y), width: r1(bw), height: r1(H - y), fill: Z(s.zone) }));
    if (labelAll) kids.push(text(R, x + bw / 2, y - 4, fmtPace(s.pace), "ck-sp-l", "middle"));
    hits.push(hit(R, "h" + i, x - gap / 2, 0, bw + gap, H, tipOf("km " + (s.km || i + 1),
      fmtPace(s.pace) + " /km" + (s.hr ? " · HR " + s.hr : "") + (s.zone ? " · Z" + s.zone : ""))));
  });
  if (!labelAll) {
    const fast = Math.min(...sp.map((s) => s.pace)), slow = Math.max(...sp.map((s) => s.pace));
    kids.push(text(R, 0, H + 13, "fastest " + fmtPace(fast), "ck-sp-l", "start"));
    kids.push(text(R, W, H + 13, "slowest " + fmtPace(slow), "ck-sp-l", "end"));
  }
  if (opts.planPace) {
    const py = yOf(opts.planPace);
    kids.push(R.createElement("line", { key: "pl0", x1: 0, y1: r1(py), x2: r1(W), y2: r1(py), stroke: "var(--bg)", strokeWidth: 4 }));
    kids.push(R.createElement("line", { key: "pl1", x1: 0, y1: r1(py), x2: r1(W), y2: r1(py), stroke: "var(--ink)", strokeWidth: 2, strokeDasharray: "6 3" }));
    kids.push(text(R, W, py - 6, "plan " + fmtPace(opts.planPace), "ck-sp-plan", "end"));
  }
  return svg(R, W, labelAll ? H : H + 16, "ck-splits", opts.label || "Pace per km", kids.concat(hits));
}

// ── plan against done ────────────────────────────────────────────────────────
export function planBar(R, p, W) {
  const max = Math.max(p.plan || 0, p.done || 0) * 1.02 || 1, H = 14;
  const kids = [];
  if (p.done > 0) kids.push(R.createElement("rect", { key: "d", x: 0, y: 3, width: r1((p.done / max) * W), height: H - 6, fill: Z(p.zone) }));
  if (p.plan > 0) kids.push(R.createElement("rect", { key: "p", x: 1, y: 1, width: r1((p.plan / max) * W - 2), height: H - 2, fill: "none", stroke: "var(--ink)", strokeWidth: 1.5 }));
  return svg(R, W, H, "ck-plandone", p.label || "Planned against done", kids, p.label);
}

// ── 14 nights, last night in accent; a suspect night is a dotted outline ─────
export function nights(R, values, W, H, opts = {}) {
  const vs = (values || []).filter((v) => typeof v === "number" && Number.isFinite(v));
  if (vs.length < 2) return null;
  const n = vs.length, gap = 2, bw = (W - gap * (n - 1)) / n;
  const mx = Math.max(...vs), mn = opts.zero ? 0 : Math.min(...vs) * 0.85;
  const hits = vs.map((v, i) => hit(R, "h" + i, i * (bw + gap) - gap / 2, 0, bw + gap, H,
    tipOf(i === n - 1 ? "last night" : n - i + " nights ago", r1(v) + (opts.unit ? " " + opts.unit : "") + (i === n - 1 && opts.suspect ? " · suspect" : ""))));
  const kids = vs.map((v, i) => {
    const h = Math.max(2, ((v - mn) / ((mx - mn) || 1)) * H), last = i === n - 1;
    if (last && opts.suspect) {
      return R.createElement("rect", { key: i, x: r1(i * (bw + gap) + 0.6), y: r1(H - h + 0.6), width: r1(bw - 1.2), height: r1(Math.max(1, h - 1.2)),
        fill: "none", stroke: "var(--accent)", strokeWidth: 1.2, strokeDasharray: "1.2 1.8" });
    }
    return R.createElement("rect", { key: i, x: r1(i * (bw + gap)), y: r1(H - h), width: r1(bw), height: r1(h),
      fill: last ? "var(--accent)" : "var(--ck-faint)", opacity: last ? 1 : 0.5 });
  });
  return svg(R, W, H, "ck-nights", opts.label || "Last nights", kids.concat(hits));
}

// ── this week against the usual week ─────────────────────────────────────────
export function usualBar(R, u, W) {
  const H = 14, max = Math.max(u.hi * 1.3, u.week || 0, 1);
  const x = (km) => (km / max) * W;
  const kids = [
    R.createElement("rect", { key: "t", x: 0, y: 6, width: W, height: 2, fill: "var(--line)" }),
    R.createElement("rect", { key: "u", x: r1(x(u.lo)), y: 0, width: r1(Math.max(2, x(u.hi) - x(u.lo))), height: H, fill: "var(--line)" }),
  ];
  if (u.week > 0) kids.push(R.createElement("rect", { key: "w", x: 0, y: 3, width: r1(Math.max(2, x(u.week))), height: H - 6, fill: "var(--accent)" }));
  return svg(R, W, H, "ck-usual", "This week " + r1(u.week || 0) + " km against your usual " + Math.round(u.lo) + " to " + Math.round(u.hi) + " km", kids,
    tipOf("This week · " + r1(u.week || 0) + " km", "your usual week " + Math.round(u.lo) + "–" + Math.round(u.hi) + " km",
      u.weeks ? "the middle half of your last " + u.weeks + " weeks" : null));
}

// ── where you stand: one pace axis, faster to the right ──────────────────────
// rows: [{ dist, km, pb, now, est, goal }] in seconds over the distance. PB =
// a record dot; now = an accent ring (dashed when it is an estimate); goal = a
// flag.
export function paceAxis(R, rows, W) {
  const rs = rows.filter((r) => r.pb || r.now || r.goal);
  if (!rs.length) return null;
  const per = (r, sec) => sec / r.km;
  const all = [];
  for (const r of rs) for (const s of [r.pb, r.now, r.goal]) if (s) all.push(per(r, s));
  let fast = Math.floor((Math.min(...all) - 8) / 30) * 30, slow = Math.ceil((Math.max(...all) + 8) / 30) * 30;
  if (slow - fast < 90) slow = fast + 90;
  const L = 66, Rt = W - 6, rowH = 50, y0 = 6, Hh = rs.length * rowH;
  const X = (p) => L + ((slow - p) / (slow - fast)) * (Rt - L);
  const kids = [];
  for (let t = fast; t <= slow; t += 30) {
    const x = X(t);
    kids.push(R.createElement("line", { key: "g" + t, x1: r1(x), y1: y0, x2: r1(x), y2: y0 + Hh - 6, stroke: "var(--line)", strokeWidth: 1 }));
    if (Rt - x > 44 && x - L > 4) kids.push(text(R, x, y0 + Hh + 8, fmtPace(t), "ck-st-ax", "middle"));
  }
  kids.push(text(R, L - 8, y0 + Hh + 8, "per km", "ck-st-ax", "end"));
  kids.push(text(R, Rt, y0 + Hh + 8, "faster", "ck-st-ax ck-st-f", "end"));
  const hits = [], links = [];
  const mark = (key, x, cy, lines, href) => {
    if (!href) { hits.push(R.createElement("circle", { key, className: "ck-hit", cx: r1(x), cy, r: 12, "data-tip": tipOf(...lines) })); return; }
    // a PB is a run: its mark is a link to it, drawn over every other target,
    // and the link carries the card so focusing it shows the card too
    // a finger-sized target (46 px: the svg may render a little scaled down),
    // and a ring that shows on hover and focus
    links.push(R.createElement("a", { key, href, className: "ck-runmark", "data-tip": tipOf(...lines, "open the run →"),
      "aria-label": lines.slice(0, 2).join(", ") + ", open the run" },
      R.createElement("circle", { key: "r", className: "ck-runmark-ring", cx: r1(x), cy, r: 9 }),
      R.createElement("circle", { key: "h", className: "ck-hit", cx: r1(x), cy, r: 23 })));
  };
  rs.forEach((r, i) => {
    const cy = y0 + i * rowH + 26, k = "r" + i;
    kids.push(text(R, 0, cy + 5, r.dist, "ck-st-d"));
    kids.push(R.createElement("line", { key: k + "l", x1: L, y1: cy, x2: Rt, y2: cy, stroke: "var(--ck-faint)", strokeWidth: 1 }));
    const above = [], below = [], flags = [];
    // marks closer than their targets are wide would hide one another: the PB's
    // card holds them instead (a link's target is wider, so it reaches further)
    const pbX = r.pb ? X(per(r, r.pb)) : null, near = r.href ? 36 : 24;
    const pbLines = r.pb ? [r.dist + " PB", fmtTime(r.pb) + " · " + fmtPace(per(r, r.pb)) + " /km", r.pbOn] : null;
    const folds = (x) => pbX != null && Math.abs(x - pbX) < near;
    if (r.goal) {
      const x = X(per(r, r.goal));
      flags.push([x - 3, x + 11]);                                           // the pole and its pennant
      kids.push(R.createElement("line", { key: k + "gl", x1: r1(x), y1: cy + 8, x2: r1(x), y2: cy - 15, stroke: "var(--ink)", strokeWidth: 1.5 }));
      kids.push(R.createElement("path", { key: k + "gf", d: `M${r1(x)} ${cy - 15} l8 3.5 l-8 3.5 Z`, fill: "var(--ink)" }));
      below.push({ x, t: "goal " + fmtTime(r.goal), cls: "ck-st-goal" });   // under the line, clear of the flag
      if (folds(x)) pbLines.push(r.dist + " goal " + fmtTime(r.goal));
      else mark(k + "hg", x, cy - 4, [r.dist + " goal", fmtTime(r.goal) + " · " + fmtPace(per(r, r.goal)) + " /km"]);
    }
    if (r.pb) {
      kids.push(R.createElement("circle", { key: k + "pb", cx: r1(pbX), cy, r: 5, fill: "var(--ck-record)" }));
      below.push({ x: pbX, t: "PB " + fmtTime(r.pb), cls: "ck-st-pb" });
    }
    if (r.now) {
      const x = X(per(r, r.now));
      kids.push(R.createElement("circle", { key: k + "nw", cx: r1(x), cy, r: 7.5, fill: "none", stroke: "var(--accent)", strokeWidth: 2,
        strokeDasharray: r.est ? "3 2.5" : undefined }));
      above.push({ x, t: fmtTime(r.now) + (r.est ? " est." : ""), cls: "ck-st-now" });
      const nowLines = [r.dist + (r.est ? " estimate" : " now"), fmtTime(r.now) + " · " + fmtPace(per(r, r.now)) + " /km",
        r.est ? "from your half prediction" : "Garmin's prediction"];
      if (folds(x)) pbLines.push(nowLines[0] + " " + fmtTime(r.now));
      else mark(k + "hn", x, cy, nowLines);
    }
    if (r.pb) mark(k + "hp", pbX, cy, pbLines, r.href);
    // right to left so no label runs off the edge, into its neighbour or
    // through the goal flag (a label that would cross the flag steps beside it)
    const place = (arr, y, avoid = []) => {
      arr.sort((a, b) => b.x - a.x);
      let limit = W;
      const out = [];
      for (const a of arr) {
        const w = a.t.length * CHAR;
        let end = Math.min(a.x + w / 2, limit);
        for (const [f0, f1] of avoid) {
          if (end - w < f1 && end > f0) end = f1 + w <= limit ? f1 + w : f0;
        }
        out.push({ ...a, st: end - w });
        limit = end - w - 8;
      }
      const minSt = out.length ? Math.min(...out.map((o) => o.st)) : 0;
      const shift = minSt < L - 4 ? L - 4 - minSt : 0;
      for (const o of out) kids.push(text(R, o.st + shift, y, o.t, o.cls));
    };
    place(above, cy - 13, flags);
    place(below, cy + 21);
  });
  return svg(R, W, y0 + Hh + 12, "ck-stand", "Race times: personal bests against what you could run now", kids.concat(hits, links));
}
