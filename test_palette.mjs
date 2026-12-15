// test_palette.mjs — palettes are validated by script, not by eye (chart-engine 6.3/6.4,
// season-cockpit D8).
//
// Runs the vendored validator (tools/validate-palette.mjs — the dataviz skill's
// six-checks script) over every theme's series palette and intensity ramp,
// against that theme's OWN panel surface. Also asserts the token contract and
// the visual-language rules the prototype judge caught by eye: z5 is the
// strongest mark (never the palest), z1 stays visible on its surface, the ramp
// never sits on the accent's hue, and the season band is never a zone colour.
import assert from "node:assert";
import { THEMES, DEFAULT_THEME } from "./topbar.js";
import { validate, validateOrdinal, contrast } from "./tools/validate-palette.mjs";

const MODE = { paper: "light", night: "dark", bands: "light" };
const CONTRACT = [
  "bg", "panel", "panel2", "ink", "sub", "faint", "line", "grid",
  "accent", "accent2", "accentFade", "good", "warn", "record",
  "band", "bandInk", "bandSub",
  "series1", "series2", "series3", "series4",
  "hm0", "hm1", "hm2", "hm3", "hm4",
  "z1", "z2", "z3", "z4", "z5", "mapFilter",
  "kindStrength", "kindCross", "kindOther",
];

// OKLCH hue and chroma of a hex colour (same maths as the validator's own)
function okLCh(hex) {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = parseInt(h.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  return { C: Math.hypot(A, B), h: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}
const hueGap = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
const HUE_APART = 40;   // "never on the accent's hue": the validator's own single-hue width

assert.strictEqual(DEFAULT_THEME, "paper", "paper is the default theme");
assert.deepStrictEqual(Object.keys(THEMES), ["paper", "night", "bands"], "the three themes, default first");

for (const [name, t] of Object.entries(THEMES)) {
  const mode = MODE[name];
  assert.ok(mode, `theme '${name}' has a declared mode in this test — add it`);
  const surface = t.panel;
  const norm = (c) => String(c).toLowerCase();

  // the token contract: every page reads only these, so every theme has all of them
  assert.deepStrictEqual(Object.keys(t).sort(), [...CONTRACT].sort(), `${name}: exactly the contract's tokens`);

  // series tokens exist and are a validated categorical palette
  const series = [t.series1, t.series2, t.series3, t.series4];
  for (const s of series) assert.ok(/^#[0-9a-fA-F]{6}$/.test(s || ""), `${name}: series tokens are hex`);
  const r = validate(series, { mode, surface });
  for (const [check, state, detail] of r.report) {
    assert.ok(state !== false && state !== "fail", `${name} series ${check}: ${detail}`);
  }

  // the intensity ramp is ordinal: one hue, monotone lightness, visible steps
  const zones = [t.z1, t.z2, t.z3, t.z4, t.z5];
  const rz = validateOrdinal(zones, { mode, surface });
  for (const [check, state, detail] of rz.report) {
    assert.ok(state !== false && state !== "fail", `${name} zones ${check}: ${detail}`);
  }
  // harder reads stronger: contrast against the surface rises z1 → z5, so z5
  // is the strongest mark on the page and never the palest
  const zc = zones.map((z) => contrast(z, surface));
  for (let i = 1; i < 5; i++) {
    assert.ok(zc[i] > zc[i - 1], `${name}: z${i + 1} stands out more than z${i} (${zc.map((c) => c.toFixed(2)).join(" < ")})`);
  }
  assert.ok(zc[0] >= 1.8, `${name}: z1 stays visible on its surface (${zc[0].toFixed(2)}:1)`);
  // the ramp is never on the accent's hue
  const accentHue = okLCh(t.accent).h;
  for (const [i, z] of zones.entries()) {
    const gap = hueGap(okLCh(z).h, accentHue);
    assert.ok(gap >= HUE_APART, `${name}: z${i + 1} ${z} sits ${gap.toFixed(0)}° from the accent's hue`);
  }
  // the season band is never a zone colour, and a chromatic band stays off the ramp's hue
  assert.ok(!zones.map(norm).includes(norm(t.band)), `${name}: the band is not a zone colour`);
  if (okLCh(t.band).C >= 0.05) {
    for (const [i, z] of zones.entries()) {
      assert.ok(hueGap(okLCh(z).h, okLCh(t.band).h) >= HUE_APART, `${name}: z${i + 1} keeps off the band's hue`);
    }
  }

  // token-role separation: a status colour is never a series colour, a zone
  // colour is never a series colour, the accent is never a series, and
  // series slots don't repeat
  const status = new Set([t.good, t.warn].map(norm));
  const zoneSet = new Set(zones.map(norm));
  for (const s of series.map(norm)) {
    assert.ok(!status.has(s), `${name}: series token ${s} reuses a status token`);
    assert.ok(!zoneSet.has(s), `${name}: series token ${s} reuses a zone token`);
    assert.notStrictEqual(s, norm(t.accent), `${name}: the accent is never a series`);
  }
  assert.strictEqual(new Set(series.map(norm)).size, 4, `${name}: series tokens are distinct`);

  // the original track defect, as a rule for every theme: accent !== warn
  assert.notStrictEqual(norm(t.accent), norm(t.warn), `${name}: accent must not double as warn`);

  // the three text levels, the accent's "now" value and a record mark read on
  // the page; the band's own two text levels read on the band
  for (const [role, c, min] of [["ink", t.ink, 7], ["sub", t.sub, 4.5], ["faint", t.faint, 3],
                                ["accent", t.accent, 3], ["record", t.record, 3]]) {
    assert.ok(contrast(c, t.bg) >= min, `${name}: ${role} ${c} >= ${min}:1 on bg (got ${contrast(c, t.bg).toFixed(2)})`);
  }
  assert.ok(contrast(t.bandInk, t.band) >= 7, `${name}: bandInk reads on the band`);
  assert.ok(contrast(t.bandSub, t.band) >= 4.5, `${name}: bandSub reads on the band`);

  // status text must be readable on the panel it annotates (icon+label pairing
  // still applies; this guards the label's ink)
  for (const [role, c] of [["good", t.good], ["warn", t.warn]]) {
    assert.ok(contrast(c, surface) >= 3, `${name}: ${role} ${c} >= 3:1 on panel (got ${contrast(c, surface).toFixed(2)})`);
  }

  // other-sport day marks (strength, bike, other): muted on purpose, so the
  // lightness band, chroma floor and panel contrast are not theirs to pass.
  // What binds: the three kinds stay apart for a colour-blind reader, none is
  // confusable with a run shade, and today's accent ring shows on a strength day
  const over = (c) => {                        // an rgba hm step composited over the panel, as drawn
    const m = String(c).match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
    if (!m) return c;
    const p = [1, 3, 5].map((i) => parseInt(surface.slice(i, i + 2), 16)), a = +m[4];
    return "#" + [1, 2, 3].map((i, k) => Math.round(+m[i] * a + p[k] * (1 - a)).toString(16).padStart(2, "0")).join("");
  };
  const kinds = [t.kindStrength, t.kindCross, t.kindOther];
  for (const k of kinds) assert.ok(/^#[0-9a-fA-F]{6}$/.test(k || ""), `${name}: kind tokens are hex`);
  const cvd = (pal) => validate(pal, { mode, surface, pairs: "all" }).report.find((r) => r[0] === "CVD separation");
  assert.strictEqual(cvd(kinds)[1], "pass", `${name} kinds apart for CVD (>=12): ${cvd(kinds)[2]}`);
  for (const k of kinds) for (const s of [t.hm0, t.hm1, t.hm2, t.hm3, t.hm4]) {
    assert.notStrictEqual(cvd([k, over(s)])[1], "fail", `${name} ${k} vs run shade ${s}: ${cvd([k, over(s)])[2]}`);
  }
  assert.ok(contrast(t.accent, t.kindStrength) >= 3, `${name}: today's ring shows on a strength day`);
  // other sessions (the gym's elliptical, rower, stepper) wear a clear colour,
  // not a greige: Max found the khaki unfriendly (2026-12-15)
  assert.ok(okLCh(t.kindOther).C >= 0.10, `${name}: kindOther ${t.kindOther} is a colour, not a greige (C ${okLCh(t.kindOther).C.toFixed(3)})`);
}

console.log("ALL PASS");
