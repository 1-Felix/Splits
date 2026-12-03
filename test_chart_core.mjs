// test_chart_core.mjs — pure geometry and policy, no DOM, no React (chart-engine 3.8).
import assert from "node:assert";
import { readFile } from "node:fs/promises";
import {
  resolveDomain, segmentNulls, bandFromSeries, rollingMean,
  confidenceRadius, isConfident, placeAnnotations, buildSpec,
  monthKeyToDate, isoWeekToDate, datesBackFrom, POLICIES, fmt,
  crosshairAt, projectTrack, projectTrackMercator, tileLayout, multiTrackSpec,
  frameScale, annotationExtent, sharedXScale, collectingState, FLAG_END_AT,
} from "./chart-core.js";
import { scaleLinear } from "./vendor/d3-lite.js";

// ── vendor surface (task 2.3): every symbol chart-core imports from the bundle
//    must be exported by the checked-in artifact — a stale d3-lite.js fails
//    HERE, not at runtime in a browser.
{
  const src = await readFile(new URL("./chart-core.js", import.meta.url), "utf8");
  const m = src.match(/import\s*\{([\s\S]*?)\}\s*from\s*["']\.\/vendor\/d3-lite\.js["']/);
  assert.ok(m, "chart-core.js imports from ./vendor/d3-lite.js");
  const imported = m[1].split(",").map((s) => s.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
  const bundle = await import("./vendor/d3-lite.js");
  for (const sym of imported) {
    assert.ok(sym in bundle, `vendor/d3-lite.js exports '${sym}' (re-run the esbuild recipe in vendor/README.md)`);
  }
}

// ── resolveDomain: minimum-span expansion (the anti-exaggeration rule) ────────
{
  // a 3.6-point VO₂ range yields a domain of at least the declared 5.0 span
  const vals = [43.6, 44.1, 44.9, 45.8, 46.4, 47.2];
  const d = resolveDomain(vals, POLICIES.vo2);
  assert.ok(d.max - d.min >= 5.0, `vo2 span ${d.max - d.min} >= 5.0`);
  // expansion is about the midpoint: data stays centered
  const mid = (d.max + d.min) / 2;
  assert.ok(mid > 44.5 && mid < 46.5, "expansion centered on the data midpoint");
  // and the data itself is inside the domain
  assert.ok(d.min <= 43.6 && d.max >= 47.2);
}

// ── resolveDomain: zero anchoring for magnitude metrics ───────────────────────
{
  const d = resolveDomain([18, 25, 31, 44], POLICIES.weeklyVolume);
  assert.strictEqual(d.min, 0, "weekly volume domain starts at zero");
  assert.ok(d.max >= 44);
}

// ── resolveDomain: forced goal inclusion ──────────────────────────────────────
{
  // every value far slower than the goal — the goal is still inside the domain
  const d = resolveDomain([420, 431, 445], POLICIES.pace, [341]);
  assert.ok(d.min < 341, `pace domain min ${d.min} < goal 341`);
  assert.ok(d.min < 341 - 0.5, "included goal is padded off the frame edge");
}

// ── resolveDomain: nice ticks with formatted labels ───────────────────────────
{
  const d = resolveDomain([43.6, 47.2], { tickCount: 4, fmt: fmt.int });
  assert.ok(d.ticks.length >= 2, "at least two ticks");
  for (const t of d.ticks) {
    assert.ok(t.v >= d.min - 1e-9 && t.v <= d.max + 1e-9, "tick inside domain");
    assert.strictEqual(typeof t.label, "string");
  }
  const vs = d.ticks.map((t) => t.v);
  assert.deepStrictEqual([...vs].sort((a, b) => a - b), vs, "ticks ascend");
}
{
  // time-valued y axis picks human steps (15/30/60 s), not decimal ones
  const d = resolveDomain([400, 470], POLICIES.pace);
  const step = d.ticks[1].v - d.ticks[0].v;
  assert.ok([15, 30, 60, 120].includes(step), `pace tick step ${step} is a time step`);
  assert.ok(/^\d+:\d{2}$/.test(d.ticks[0].label), "pace tick label is m:ss");
}
{
  // trajectory: goal always in frame, min span 15 min, h:mm labels
  const weekly = [8100, 8068, 8010];
  const d = resolveDomain(weekly, POLICIES.trajectory, [7199]);
  assert.ok(d.min < 7199, "goal inside the trajectory domain");
  assert.ok(d.max - d.min >= 900, "trajectory span >= 15 min");
  assert.ok(/^\d+:\d{2}$/.test(d.ticks[0].label), "trajectory labels are h:mm");
}

// ── resolveDomain: degenerate inputs ─────────────────────────────────────────
{
  assert.deepStrictEqual(resolveDomain([], {}), { min: 0, max: 1, ticks: [] });
  const d = resolveDomain([5, 5, 5], { tickCount: 3, fmt: fmt.int });
  assert.ok(d.max > d.min, "constant series still yields a real span");
}

// ── segmentNulls: a line never bridges a null ────────────────────────────────
{
  assert.deepStrictEqual(segmentNulls([1, 2, null, 3, 4]), [[1, 2], [3, 4]]);
  assert.deepStrictEqual(segmentNulls([null, 1, null]), [[1]]);
  assert.deepStrictEqual(segmentNulls([null, null]), []);
  assert.deepStrictEqual(segmentNulls([]), []);
  // object points: null-ness is the value, zero is NOT null
  assert.deepStrictEqual(
    segmentNulls([{ v: 0 }, { v: null }, { v: 2 }]),
    [[{ v: 0 }], [{ v: 2 }]]
  );
}

// ── bandFromSeries: median + IQR, clamped windows, no extrapolation ──────────
{
  const vals = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const b = bandFromSeries(vals, 4);        // half=2 → window [i-2, i+2]
  assert.strictEqual(b.mid.length, 10);
  // interior: window [2..6] → median 5, q1 4, q3 6
  assert.strictEqual(b.mid[4], 5);
  assert.strictEqual(b.lower[4], 4);
  assert.strictEqual(b.upper[4], 6);
  // left edge: window clamps to [0..2] = [1,2,3] — asymmetric, never extrapolated
  assert.strictEqual(b.mid[0], 2);
  assert.strictEqual(b.lower[0], 1.5);
  assert.strictEqual(b.upper[0], 2.5);
  // right edge clamps too
  assert.strictEqual(b.mid[9], 9);
  // band respects order: lower <= mid <= upper everywhere
  for (let i = 0; i < 10; i++) {
    assert.ok(b.lower[i] <= b.mid[i] && b.mid[i] <= b.upper[i]);
  }
}
{
  // nulls don't contribute; a window with fewer than 2 valid values has no band
  const b = bandFromSeries([null, 5, null], 2);
  assert.strictEqual(b.mid[0], null);
  assert.strictEqual(b.mid[1], null);
  const b2 = bandFromSeries([4, null, 6], 4);
  assert.strictEqual(b2.mid[1], 5, "median skips the null");
}
{
  const rm = rollingMean([2, 4, 6, 8], 2);   // half=1, centered
  assert.strictEqual(rm[0], 3);               // (2+4)/2 — clamped at the edge
  assert.strictEqual(rm[1], 4);               // (2+4+6)/3
}

// ── confidenceRadius: sqrt scale, monotone, clamped to [1.5, 4.5] ────────────
{
  const pol = POLICIES.efficiency.weights;   // floor 20, max 300
  const r21 = confidenceRadius(21, pol);
  const r120 = confidenceRadius(120, pol);
  const r338 = confidenceRadius(338, pol);
  assert.ok(r21 < r120 && r120 < r338, "radius is monotone in weight");
  assert.ok(r21 >= 1.5 && r338 <= 4.5, "radius clamped to [1.5, 4.5]");
  assert.strictEqual(confidenceRadius(0, pol), 1.5, "below-floor clamps to rMin");
  assert.strictEqual(confidenceRadius(10000, pol), 4.5, "huge weight clamps to rMax");
  assert.strictEqual(confidenceRadius(null, pol), 1.5, "null weight = minimum");
  // the floor decides hollow-vs-solid
  assert.strictEqual(isConfident(19, pol), false);
  assert.strictEqual(isConfident(21, pol), true);
  assert.strictEqual(isConfident(null, pol), false);
}

// ── placeAnnotations: collision-free lanes, deterministic ────────────────────
{
  const xs = (v) => v;                        // identity scale
  const a = placeAnnotations(
    [{ at: 300, label: "5K record" }, { at: 310, label: "race day" }, { at: 500, label: "10K record" }],
    xs, 600
  );
  assert.strictEqual(a.length, 3);
  assert.strictEqual(a[0].lane, 0);
  assert.strictEqual(a[1].lane, 1, "overlapping flags take separate lanes");
  assert.strictEqual(a[2].lane, 0, "distant flag reuses lane 0");
  // deterministic: same input, same output
  assert.deepStrictEqual(a, placeAnnotations(
    [{ at: 300, label: "5K record" }, { at: 310, label: "race day" }, { at: 500, label: "10K record" }],
    xs, 600
  ));
  // out-of-range annotations are dropped, not drawn at the edge
  const b = placeAnnotations([{ at: -50, label: "x" }, { at: 700, label: "y" }], xs, 600);
  assert.strictEqual(b.length, 0);
}

// ── x helpers ────────────────────────────────────────────────────────────────
{
  assert.strictEqual(monthKeyToDate("2024-02").toISOString().slice(0, 10), "2024-02-01");
  assert.strictEqual(isoWeekToDate("2025-W32").toISOString().slice(0, 10), "2025-08-04"); // Monday
  assert.strictEqual(isoWeekToDate("2026-W01").getUTCDay(), 1, "ISO weeks start Monday");
  const ds = datesBackFrom("2026-07-10", 3, 7);
  assert.strictEqual(ds.length, 3);
  assert.strictEqual(ds[2].toISOString().slice(0, 10), "2026-07-10");
  assert.strictEqual(ds[0].toISOString().slice(0, 10), "2026-06-26");
}

// ── buildSpec: the ChartSpec contract (design D6) ────────────────────────────
{
  const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
  const dates = months.map(monthKeyToDate);
  const values = [430, 425, null, 428, 420, 418];
  const weights = [120, 15, null, 200, 25, 338];
  const spec = buildSpec({
    id: "eff", ariaLabel: "Pace at reference heart rate",
    x: { kind: "time", dates },
    y: { policy: POLICIES.efficiency },
    series: [{ key: "pace", name: "Pace", color: "var(--series1)", values, marks: ["line", "dots"], weights }],
    hoverPoints: values.map((v, i) => (v == null ? null : { i, aria: "m" + i, lines: [{ t: "m" + i, em: true }] })).filter(Boolean),
    hover: { index: null },
  });

  // frame + axes
  assert.strictEqual(spec.kind, "trend");
  assert.ok(spec.y.ticks.length >= 2, "y ticks exist");
  assert.ok(spec.x.ticks.length >= 2, "x ticks exist");
  for (const t of spec.y.ticks) assert.ok(/^\d+:\d{2}$/.test(t.label), "pace y labels are m:ss");

  // the line layer breaks at the null AND at the below-floor points
  const line = spec.layers.find((l) => l.kind === "line" && l.color === "var(--series1)");
  assert.ok(line, "series line layer exists");
  // values with null at i=2 and below-floor at i=1 (15) and i=4 (25 is >= 20 → kept):
  // segments: [0], [3,4,5] → only runs of >1 point survive as paths
  assert.strictEqual(line.paths.length, 1, "one drawable segment (single points draw no path)");

  // dots: one per non-null value; below-floor points are hollow
  const dots = spec.layers.find((l) => l.kind === "dots");
  assert.strictEqual(dots.dots.length, 5, "one dot per valid point");
  const hollow = dots.dots.filter((d) => d.hollow);
  assert.strictEqual(hollow.length, 1, "exactly the below-floor point is hollow");
  // weighted radii differ (21 min vs 338 min must be visibly different)
  const rs = dots.dots.map((d) => d.r);
  assert.ok(Math.max(...rs) > Math.min(...rs), "dot radii encode the weight");

  // baseline band renders behind the series (layer order)
  const bandIdx = spec.layers.findIndex((l) => l.kind === "band" && l.role === "baseline");
  const lineIdx = spec.layers.indexOf(line);
  assert.ok(bandIdx !== -1 && bandIdx < lineIdx, "median band sits beneath the line");

  // single series → no legend
  assert.strictEqual(spec.legend, null);

  // hover: bands tile the full frame width (chart-hover.js geometry)
  assert.strictEqual(spec.hover.bands.length, 5);
  assert.strictEqual(spec.hover.bands[0].x, 0);
  const last = spec.hover.bands[4];
  assert.strictEqual(+(last.x + last.w).toFixed(0), 600);
  assert.strictEqual(spec.hover.card, null, "no card without a hover index");

  // a11y contract is present without per-chart code
  assert.strictEqual(spec.a11y.role, "img");
  assert.strictEqual(spec.a11y.label, "Pace at reference heart rate");
  assert.strictEqual(spec.a11y.keyboard, true);
}

{
  // two series → legend; ribbon between them; goal rule inside the domain
  const weeks = ["2026-W20", "2026-W21", "2026-W22", "2026-W23"];
  const dates = weeks.map(isoWeekToDate);
  const riegel = [8300, 8200, 8150, 8068];
  const garmin = [7500, 7450, 7400, 7270];
  const spec = buildSpec({
    id: "traj", ariaLabel: "Race trajectory",
    x: { kind: "time", dates },
    y: { policy: POLICIES.trajectory, include: [7199] },
    series: [
      { key: "riegel", name: "Demonstrated (Riegel)", color: "var(--series1)", values: riegel },
      { key: "garmin", name: "Garmin model", color: "var(--series2)", values: garmin },
    ],
    ribbon: ["riegel", "garmin"],
    rules: [{ v: 7199, label: "goal 1:59:59" }],
    hoverPoints: weeks.map((_, i) => ({ i, aria: "w" + i, lines: [] })),
    hover: { index: 1 },
  });
  assert.ok(spec.legend && spec.legend.length === 2, "two series carry a legend");
  assert.ok(spec.layers.some((l) => l.role === "ribbon"), "gap ribbon layer exists");
  const rule = spec.layers.find((l) => l.kind === "rule");
  assert.ok(rule, "goal rule layer exists");
  assert.ok(rule.y > spec.plot.y && rule.y < spec.plot.y + spec.plot.h + 1, "goal rule sits inside the plot");
  // active hover: card + crosshair + one dot per series
  assert.ok(spec.hover.card, "hover card present at index 1");
  assert.strictEqual(spec.hover.activeDots.length, 2, "one hover dot per series");
  assert.ok(spec.hover.cross && spec.hover.cross.x > 0);
}

{
  // bars: zero-anchored, absent months get no bar, band x-scale
  const dates = datesBackFrom("2026-07-10", 4, 7);
  const spec = buildSpec({
    id: "vol", ariaLabel: "Weekly volume",
    x: { kind: "band", dates },
    y: { policy: POLICIES.weeklyVolume },
    series: [{ key: "km", name: "km", color: "var(--series1)", values: [20, null, 30, 40], marks: ["bars"] }],
    hoverPoints: [{ i: 0 }, { i: 2 }, { i: 3 }].map((p) => ({ ...p, aria: "", lines: [] })),
  });
  const bars = spec.layers.find((l) => l.kind === "bars");
  assert.strictEqual(bars.bars.length, 3, "null week draws no bar");
  const y0 = Math.max(...bars.bars.map((b) => +(b.y + b.h).toFixed(0)));
  for (const b of bars.bars) assert.strictEqual(+(b.y + b.h).toFixed(0), y0, "all bars share the zero baseline");
  assert.strictEqual(spec.y.domain[0], 0);
}

{
  // spark charts carry no axes and no legend but keep hover geometry
  const spec = buildSpec({
    id: "sp", ariaLabel: "splits", kind: "spark",
    frame: { w: 600, h: 30 },
    x: { kind: "point", n: 5 },
    y: { policy: {} },
    series: [{ key: "s", name: "s", color: "var(--series1)", values: [300, 310, 305, 320, 300] }],
    hoverPoints: [0, 1, 2, 3, 4].map((i) => ({ i, aria: "", lines: [] })),
  });
  assert.strictEqual(spec.kind, "spark");
  assert.strictEqual(spec.y.ticks.length, 0);
  assert.strictEqual(spec.x.ticks.length, 0);
  assert.strictEqual(spec.legend, null);
  assert.strictEqual(spec.hover.bands.length, 5);
}

{
  // annotations land in the layer stack with collision-free lanes
  const dates = datesBackFrom("2026-07-10", 30, 7);
  const spec = buildSpec({
    id: "a", ariaLabel: "annotated",
    x: { kind: "time", dates },
    y: { policy: POLICIES.vo2 },
    series: [{ key: "v", name: "v", color: "var(--series1)", values: dates.map((_, i) => 44 + i * 0.05) }],
    annotations: [
      { at: dates[10], label: "5K record" },
      { at: dates[11], label: "10K record" },
      { at: dates[25], label: "race day" },
    ],
  });
  const ann = spec.layers.find((l) => l.kind === "annotations");
  assert.strictEqual(ann.flags.length, 3);
  assert.notStrictEqual(ann.flags[0].lane, ann.flags[1].lane, "adjacent flags separate lanes");
}

// ── drill descriptor (chart-drill 3.1): pure pass-through, no DOM ────────────
{
  const months = ["2026-01", "2026-02", "2026-03", "2026-04"];
  const dates = months.map(monthKeyToDate);
  const values = [430, 425, 428, 420];
  const actions = [];
  // per-hoverPoint entries; the null entry models a point with no evidence
  const drill = [
    { label: "view evidence →", action: () => actions.push(0) },
    null,
    { label: "view evidence →", action: () => actions.push(2) },
    { label: "view evidence →", action: () => actions.push(3) },
  ];
  const base = {
    id: "eff", ariaLabel: "efficiency",
    x: { kind: "time", dates },
    y: { policy: POLICIES.efficiency },
    series: [{ key: "p", name: "Pace", color: "var(--series2)", values }],
    hoverPoints: values.map((v, i) => ({ i, aria: "m" + i, lines: [{ t: "m" + i, em: true }] })),
    drill,
  };

  // pinned on a drillable point: the affordance row joins the card and the
  // action is exposed — the engine renders/announces, the PAGE acts
  const pinned = buildSpec({ ...base, hover: { index: 0, pinned: true, drilled: false } });
  assert.ok(pinned.hover.drillDeclared, "the spec knows a drill was declared");
  assert.ok(pinned.hover.drill, "active pinned point exposes its drill entry");
  assert.strictEqual(pinned.hover.drill.label, "view evidence →");
  const lastRow = pinned.hover.card.rows[pinned.hover.card.rows.length - 1];
  assert.strictEqual(lastRow.t, "view evidence →", "the card's last row is the affordance");
  assert.strictEqual(lastRow.drill, true, "…marked as the drill row");
  pinned.hover.drill.action();
  assert.deepStrictEqual(actions, [0], "the exposed action is the declared one");

  // merely hovered (not pinned): no affordance, no action — reading first
  const hovered = buildSpec({ ...base, hover: { index: 0, pinned: false } });
  assert.strictEqual(hovered.hover.drill, null, "hover without pin exposes no drill");
  assert.ok(!hovered.hover.card.rows.some((r) => r.drill), "no affordance row on a hover card");

  // a null entry (no action for this point) is inert even when pinned
  const nullPoint = buildSpec({ ...base, hover: { index: 1, pinned: true } });
  assert.strictEqual(nullPoint.hover.drill, null, "a point without an action carries none");
  assert.ok(!nullPoint.hover.card.rows.some((r) => r.drill), "…and no affordance row");

  // drilled state + exit handler thread through untouched
  const exits = [];
  const drilled = buildSpec({ ...base, hover: { index: 2, pinned: true, drilled: true, onDrillExit: () => exits.push(1) } });
  assert.strictEqual(drilled.hover.drilled, true);
  drilled.hover.onDrillExit();
  assert.deepStrictEqual(exits, [1]);

  // a chart WITHOUT a descriptor is byte-identical in the hover contract
  const { drill: _d, ...noDrillBase } = base;
  const plain = buildSpec({ ...noDrillBase, hover: { index: 0, pinned: true } });
  assert.strictEqual(plain.hover.drillDeclared, false);
  assert.strictEqual(plain.hover.drill, null);
  assert.deepStrictEqual(plain.hover.card.rows, [{ t: "m0", em: true }],
    "no descriptor → the pinned card rows are exactly the point's lines");
}

// ── crosshairAt (run-detail D3): bisection, clamped at both ends ─────────────
{
  const xs = Array.from({ length: 101 }, (_, i) => i * 10);   // 0..1000 m
  const scale = scaleLinear().domain([0, 1000]).range([0, 600]);
  assert.deepStrictEqual(crosshairAt(scale, xs, 300), { i: 50, x: 300 }, "midpoint maps to its sample");
  assert.deepStrictEqual(crosshairAt(scale, xs, 0), { i: 0, x: 0 }, "left edge");
  assert.deepStrictEqual(crosshairAt(scale, xs, 600), { i: 100, x: 600 }, "right edge");
  assert.strictEqual(crosshairAt(scale, xs, -75).i, 0, "beyond the left edge clamps");
  assert.strictEqual(crosshairAt(scale, xs, 999).i, 100, "beyond the right edge clamps");
  // nearest, not floor: 304px = 506.7m sits nearer sample 51 (510) than 50 (500)
  assert.strictEqual(crosshairAt(scale, xs, 304).i, 51);
  assert.strictEqual(crosshairAt(scale, [], 100), null, "no samples → null");
}

// ── projectTrack (run-detail D2): aspect preserved, lon-shift invariant ──────
{
  // a square on the ground at lat 47°: dLat = 0.01°, dLon = 0.01°/cos(47°)
  const k = 1 / Math.cos(47 * Math.PI / 180);
  const lat = [47.0, 47.01, 47.01, 47.0, 47.0];
  const lon = [8.0, 8.0, 8.0 + 0.01 * k, 8.0 + 0.01 * k, 8.0];
  const pr = projectTrack(lat, lon, 300, 300, 10);
  assert.ok(pr && pr.points.length === 5);
  const px = pr.points.map((p) => p[0]);
  const py = pr.points.map((p) => p[1]);
  const spanX = Math.max(...px) - Math.min(...px);
  const spanY = Math.max(...py) - Math.min(...py);
  assert.ok(Math.abs(spanX - spanY) < 1, `ground square projects square (x ${spanX} vs y ${spanY})`);
  // north is up: the higher latitude gets the SMALLER y
  assert.ok(pr.points[1][1] < pr.points[0][1], "north up");
  // translation in longitude changes nothing (same shape, same fit)
  const pr2 = projectTrack(lat, lon.map((v) => v + 3), 300, 300, 10);
  assert.deepStrictEqual(pr2.points, pr.points, "lon-shifted track projects identically");
  // null samples stay null (an honest gap in the polyline)
  const pr3 = projectTrack([47.0, null, 47.01], [8.0, 8.0, 8.01], 300, 300);
  assert.strictEqual(pr3.points[1], null);
  // fewer than two valid points is no track
  assert.strictEqual(projectTrack([47], [8], 300, 300), null);
}

// ── projectTrackMercator + tileLayout (route-basemap): tile alignment ────────
{
  // the anchor points every tile server agrees on — the same values pin the
  // Python side's merc_world_px in test_activity_archive.py
  const merc = (lat, lon, z) => {
    const world = 256 * 2 ** z;
    return [
      (lon + 180) / 360 * world,
      (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * world,
    ];
  };
  assert.deepStrictEqual(merc(0, 0, 0), [128, 128], "reference formula sanity");

  const z0map = { z: 0, x0: 0, y0: 0, x1: 0, y1: 0, cropX: 0, cropY: 0, cropSize: 256 };
  const pr = projectTrackMercator([0, 85.0511287798066], [0, -180], z0map);
  assert.ok(pr, "two valid fixes make a track");
  assert.deepStrictEqual(pr.points[0], [128, 128], "origin lands mid-tile at z0");
  assert.ok(Math.abs(pr.points[1][0]) < 1e-6 && Math.abs(pr.points[1][1]) < 1e-6,
    "top-left of the Mercator square lands at the tile corner");
  assert.strictEqual(pr.size, 256, "the viewport is the crop, square");

  // alignment by construction: at z15, every projected point equals the
  // reference world-pixel minus the crop origin
  const lat = [47.72, 47.725, null, 47.73];
  const lon = [10.30, 10.31, 10.31, 10.32];
  const m15 = { z: 15, cropX: 17330 * 256 + 53.5, cropY: 11341 * 256 + 10.25, cropSize: 700 };
  const pm = projectTrackMercator(lat, lon, m15);
  for (let i = 0; i < lat.length; i++) {
    if (lat[i] == null || lon[i] == null) {
      assert.strictEqual(pm.points[i], null, "null samples stay null");
      continue;
    }
    const [wx, wy] = merc(lat[i], lon[i], 15);
    assert.ok(Math.abs(pm.points[i][0] - (wx - m15.cropX)) < 0.01
           && Math.abs(pm.points[i][1] - (wy - m15.cropY)) < 0.01,
      `sample ${i} sits exactly where the tile math puts it`);
  }
  // shifting the crop origin shifts every point by exactly the opposite amount
  const pmShift = projectTrackMercator(lat, lon, { ...m15, cropX: m15.cropX + 100, cropY: m15.cropY + 50 });
  assert.ok(Math.abs(pmShift.points[0][0] - (pm.points[0][0] - 100)) < 1e-9
         && Math.abs(pmShift.points[0][1] - (pm.points[0][1] - 50)) < 1e-9,
    "crop origin is a pure translation");
  // fewer than two valid fixes is no track (same contract as projectTrack)
  assert.strictEqual(projectTrackMercator([47.72], [10.30], m15), null);
  assert.strictEqual(projectTrackMercator(null, null, m15), null);

  // tileLayout: every tile of the rect, placed relative to the crop origin
  const layout = tileLayout({ z: 15, x0: 17330, y0: 11341, x1: 17331, y1: 11341,
                              cropX: 17330 * 256 + 53.5, cropY: 11341 * 256 + 10.25, cropSize: 700 });
  assert.deepStrictEqual(layout, [
    { z: 15, x: 17330, y: 11341, px: -53.5, py: -10.25 },
    { z: 15, x: 17331, y: 11341, px: 202.5, py: -10.25 },
  ], "one entry per rect tile at its world position minus the crop origin");
}

// ── multiTrackSpec (run-detail D4): one x domain, n y domains ────────────────
{
  const t = Array.from({ length: 200 }, (_, i) => i * 5);      // shared seconds axis
  const hr = t.map((_, i) => 130 + (i % 40));
  const v = t.map((_, i) => 2.5 + (i % 10) / 20);
  const elev = t.map((_, i) => 400 + i / 10);
  const specs = multiTrackSpec([
    { id: "pace", ariaLabel: "Pace", series: [{ key: "v", name: "Pace", color: "var(--series1)", values: v }], policy: {} },
    { id: "hr", ariaLabel: "Heart rate", series: [{ key: "hr", name: "HR", color: "var(--series2)", values: hr }], policy: {},
      spans: [{ lo: 140, hi: 155, color: "var(--z2)" }] },
    { id: "elev", ariaLabel: "Elevation", series: [{ key: "e", name: "Elev", color: "var(--series3)", values: elev }], policy: {} },
  ], { values: t, fmt: (s) => s + "s", cross: { i: 100 } });

  assert.strictEqual(specs.length, 3);
  // the crosshair lands on the same x in every track — one index, every track
  const xsAt = specs.map((s) => s.hover.cross.x);
  assert.ok(xsAt.every((x) => Math.abs(x - xsAt[0]) < 0.01), "one crosshair x across the stack");
  assert.ok(specs.every((s) => s.hover.activeDots.length === 1), "each track pins its own sample");
  // each track resolves its own y domain
  assert.notDeepStrictEqual(specs[0].y.domain, specs[1].y.domain);
  assert.notDeepStrictEqual(specs[1].y.domain, specs[2].y.domain);
  // only the last track carries the x tick labels for the stack
  assert.strictEqual(specs[0].x.ticks.length, 0);
  assert.strictEqual(specs[1].x.ticks.length, 0);
  assert.ok(specs[2].x.ticks.length >= 2, "shared axis labels on the bottom track");
  assert.ok(specs[2].x.ticks[0].label.endsWith("s"), "shared axis uses the caller's format");
  // the zone span renders as a band layer beneath the HR series
  const span = specs[1].layers.find((l) => l.role === "span");
  assert.ok(span && span.fill === "var(--z2)", "zone band present with its zone colour");
}

// ── repBands (add-interval-lens): rep windows → px bands, clipped once ──────
// The descriptor is a linear (numeric) x-axis, same as the run page's stream
// tracks — the only x-kind repBands are meaningful against, since a window's
// x0/x1 are the track's own domain values (seconds or metres), not indices.
// The brief's original snippet used `xDomain: [0, 1000]` as a descriptor
// field and `baseDescriptor` as an undefined fixture; buildSpec has no such
// field — the x domain comes from `x.values`' own extent — so baseDescriptor
// is defined here with `x.values` spanning exactly [0, 1000] and the
// nonexistent `xDomain` key is dropped rather than cargo-culted in.
const baseDescriptor = {
  id: "tr-pace", ariaLabel: "Pace",
  x: { kind: "linear", values: [0, 1000], fmt: (v) => v + "m" },
  y: { policy: {} },
  series: [{ key: "pace", name: "Pace", color: "var(--series1)", values: [300, 320] }],
};
{
  // two windows become two ordered, positive-width bands
  const spec = buildSpec({
    ...baseDescriptor,
    repBands: [{ x0: 100, x1: 300, rep: 1 }, { x0: 400, x1: 600, rep: 2 }],
  });
  assert.equal(spec.repBands.length, 2);
  assert.ok(spec.repBands[0].width > 0, "a band has width");
  assert.ok(spec.repBands[0].x < spec.repBands[1].x, "bands keep their order");
  assert.equal(spec.repBands[0].rep, 1);
  // real numbers, not just "truthy": domain [0,1000] maps onto plot [44,590]
  // (default trend pad l:44 r:10, frame w:600), so rep 1's window [100,300]
  // resolves to x 98.6 / width 109.2 exactly — pinned so a future change to
  // either the scale or the clipping can't silently go unnoticed
  assert.ok(Math.abs(spec.repBands[0].x - 98.6) < 0.05, `rep1 x ${spec.repBands[0].x}`);
  assert.ok(Math.abs(spec.repBands[0].width - 109.2) < 0.05, `rep1 width ${spec.repBands[0].width}`);
}
{
  // no rep windows → no bands, and nothing else about the spec changes
  const spec = buildSpec({ ...baseDescriptor });
  assert.deepEqual(spec.repBands, []);
}
{
  // a band running past the domain is clipped, never drawn outside the plot.
  // (the brief's assertion compared against `spec.plot.width`, a property
  // that doesn't exist on ChartSpec's plot — it's `w`/`h` — which would
  // compare against NaN and always fail; fixed to the real property.)
  const spec = buildSpec({
    ...baseDescriptor,
    repBands: [{ x0: 900, x1: 5000, rep: 1 }],
  });
  assert.ok(spec.repBands[0].x + spec.repBands[0].width <= spec.plot.x + spec.plot.w + 0.01);
  // and it isn't clipped to NOTHING: the visible sliver from 900 to the
  // domain edge (1000) still has real, positive width
  assert.ok(spec.repBands[0].width > 0, "the visible sliver still renders");
}
{
  // a non-linear x-kind (band/time-of-month charts) carries no value→px
  // scale a numeric rep window could project through — repBands is empty
  // rather than throwing or silently misplacing bands
  const spec = buildSpec({
    id: "monthly", ariaLabel: "monthly",
    x: { kind: "band", n: 3 },
    y: { policy: {} },
    series: [{ key: "s", name: "s", color: "var(--series1)", values: [1, 2, 3] }],
    repBands: [{ x0: 0, x1: 1, rep: 1 }],
  });
  assert.deepEqual(spec.repBands, [], "non-linear x-kind: no crash, no misplaced band");
}

// ── repBands through multiTrackSpec (the run page's actual wiring): one
//    track's rep windows reach the ChartSpec exactly like any other field
//    the page threads through per-track (spans, policy, series) ───────────
{
  const t = Array.from({ length: 100 }, (_, i) => i * 5);   // shared seconds axis, 0..495
  const v = t.map(() => 3.0);
  const specs = multiTrackSpec([
    { id: "pace", ariaLabel: "Pace", series: [{ key: "v", name: "Pace", color: "var(--series1)", values: v }],
      policy: {}, repBands: [{ x0: 50, x1: 150, rep: 1 }, { x0: 200, x1: 300, rep: 2 }] },
  ], { values: t, fmt: (s) => s + "s" });
  assert.strictEqual(specs[0].repBands.length, 2, "the track's rep windows reach its ChartSpec");
  assert.strictEqual(specs[0].repBands[0].rep, 1);
  assert.strictEqual(specs[0].repBands[1].rep, 2);
}

// ── density decided against the RENDERED width (chart-engine D5) ────────────
// Every chart draws in a 600-unit frame that is then stretched to its card. The
// engine was already width-aware; it was simply being fed the constant 600 at
// every call site, so a 324px card and a 1066px card made identical decisions.
{
  assert.strictEqual(frameScale(600, undefined), 1, "no rendered width → nothing changes");
  assert.strictEqual(frameScale(600, 0), 1, "a zero width is not a width");
  assert.strictEqual(frameScale(600, 1066), 1,
    "a chart rendered WIDER than its frame is clamped at 1 — desktop cannot move");
  assert.ok(Math.abs(frameScale(600, 324) - 1.8519) < 1e-3, "600 units across 324 CSS px");

  const months = Array.from({ length: 30 }, (_, i) => monthKeyToDate("2024-" + String((i % 12) + 1).padStart(2, "0")));
  const desc = (cssW) => ({
    id: "t", kind: "trend",
    frame: { w: 600, h: 150, cssW },
    x: { kind: "time", dates: months },
    y: { policy: POLICIES.vo2 },
    series: [{ key: "v", name: "VO2", color: "var(--series1)", values: months.map((_, i) => 44 + i * 0.1) }],
  });

  const wide = buildSpec(desc(1066));
  const bare = buildSpec(desc(undefined));
  // DESKTOP IS UNCHANGED BY CONSTRUCTION, not by argument: the whole spec is
  // deep-equal to the one built without a rendered width at all.
  assert.deepStrictEqual(JSON.parse(JSON.stringify(wide.x.ticks)), JSON.parse(JSON.stringify(bare.x.ticks)),
    "a desktop-width chart emits exactly the ticks it did before this change");
  assert.deepStrictEqual(wide.frame.pad, bare.frame.pad, "and exactly the same gutter");
  assert.deepStrictEqual(wide.plot, bare.plot, "and exactly the same plot rect");

  const narrow = buildSpec(desc(324));
  assert.ok(narrow.x.ticks.length <= bare.x.ticks.length,
    `a 324px chart never asks for MORE ticks (${narrow.x.ticks.length} vs ${bare.x.ticks.length})`);
  assert.ok(narrow.x.ticks.length >= 2, "but never below two — an axis with one tick says nothing");

  // Explicit per-index labels thin DETERMINISTICALLY (a time scale snaps to
  // nice intervals, so its count can survive a narrower request) — this is the
  // year-over-year month row, the densest label row in the app.
  const labels = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const yoy = (cssW) => buildSpec({
    id: "y", kind: "trend",
    frame: { w: 600, h: 150, cssW },
    x: { kind: "band", n: 12, labels },
    y: { policy: POLICIES.yoy },
    series: [{ key: "v", name: "km", color: "var(--series1)", values: labels.map((_, i) => 40 + i), marks: ["bars"] }],
  });
  const yWide = yoy(1066), yBare = yoy(undefined), yNarrow = yoy(324);
  assert.strictEqual(yWide.x.ticks.length, yBare.x.ticks.length, "desktop label row unchanged");
  assert.strictEqual(yBare.x.ticks.length, 12, "all twelve months fit at desktop");
  assert.ok(yNarrow.x.ticks.length < 12,
    `a 324px month row thins itself (${yNarrow.x.ticks.length} of 12 labels)`);
  assert.ok(yNarrow.x.ticks.length >= 4, "and still says roughly where you are");

  // the y gutter is a constant CSS-PIXEL column: 44 units at k=1 renders as
  // 78 CSS px at 1066 and 23.8 at 324, against an 11px tick label
  assert.strictEqual(bare.frame.pad.l, 44, "the authored gutter is unchanged at desktop");
  const gutterCssPx = narrow.frame.pad.l / 600 * 324;
  assert.ok(Math.abs(gutterCssPx - 44) < 1, `the narrow chart's gutter is ~44 CSS px (got ${gutterCssPx.toFixed(1)})`);
  assert.ok(narrow.plot.w < bare.plot.w, "the PLOT gives up the width, not the label");
}

// ── the shared scale follows the same gutter, or the crosshair lies ──────────
{
  const xs = [0, 100, 200, 300];
  const deskRange = sharedXScale(xs, 600, 46, 10).range();
  assert.deepStrictEqual(deskRange, [46, 590], "unchanged without a rendered width");
  const narrowRange = sharedXScale(xs, 600, 46, 10, 324).range();
  const k = frameScale(600, 324);
  assert.ok(Math.abs(narrowRange[0] - 46 * k) < 1e-6 && Math.abs(narrowRange[1] - (600 - 10 * k)) < 1e-6,
    "the page bisects against exactly the plot the tracks drew");
}

// ── annotations are placed by their EXTENT, and crowding groups, never drops ──
{
  assert.ok(annotationExtent("race") < annotationExtent("half PB · Sonthofen"),
    "a longer label claims more room");
  const xs = scaleLinear().domain([0, 10]).range([0, 600]);
  const anns = [
    { at: 0, label: "start" }, { at: 5, label: "race" }, { at: 5.1, label: "half PB" },
    { at: 5.2, label: "10k PB" }, { at: 5.3, label: "5k PB" }, { at: 5.4, label: "1k PB" },
  ];
  const placed = placeAnnotations(anns, xs, 600);
  // nothing is silently lost: what cannot be separated becomes one honest mark
  const grouped = placed.filter((f) => f.grouped);
  assert.ok(grouped.length === 1, "the flags that could not be separated became one");
  assert.ok(/more$/.test(grouped[0].label), "and it says how many: " + grouped[0].label);
  const named = placed.filter((f) => !f.grouped).length + grouped[0].grouped.length;
  assert.strictEqual(named, anns.length, "every annotation is still accounted for");
  assert.ok(placed.every((f) => f.lane < 3), "lanes are still capped at three");

  // widely separated flags all place, none groups
  const spread = placeAnnotations(
    [{ at: 0, label: "a" }, { at: 5, label: "b" }, { at: 10, label: "c" }], xs, 600);
  assert.strictEqual(spread.length, 3);
  assert.ok(spread.every((f) => f.lane === 0), "room enough → one lane");
  assert.ok(spread.every((f) => !f.grouped), "and nothing is grouped");
}

// ── a shared legend is stated once per stack ────────────────────────────────
{
  const t = Array.from({ length: 20 }, (_, i) => i);
  const two = (name) => [
    { key: "a", name: "Run A", color: "var(--series1)", values: t.map(() => 1) },
    { key: "b", name: "Run B", color: "var(--series2)", values: t.map(() => 2) },
  ];
  const specs = multiTrackSpec([
    { id: "pace", ariaLabel: "pace", series: two(), policy: {} },
    { id: "hr", ariaLabel: "hr", series: two(), policy: {} },
    { id: "cad", ariaLabel: "cad", policy: {},
      series: [{ key: "a", name: "Run A", color: "var(--series1)", values: t.map(() => 3) }] },
    { id: "elev", ariaLabel: "elev", series: two(), policy: {} },
  ], { values: t, fmt: String });
  const withLegend = specs.filter((s) => s.legend);
  assert.strictEqual(withLegend.length, 1, "four tracks over the same two runs name them once");
  assert.strictEqual(withLegend[0].legend.length, 2, "and the one legend names both");
  assert.strictEqual(specs[2].legend, null, "a single-series track never had one anyway");

  // a track carrying a genuinely DIFFERENT cast still introduces it
  const mixed = multiTrackSpec([
    { id: "one", ariaLabel: "one", series: two(), policy: {} },
    { id: "two", ariaLabel: "two", policy: {}, series: [
      { key: "c", name: "Run C", color: "var(--series3)", values: t.map(() => 4) },
      { key: "d", name: "Run D", color: "var(--series4)", values: t.map(() => 5) },
    ] },
  ], { values: t, fmt: String });
  assert.strictEqual(mixed.filter((s) => s.legend).length, 2,
    "a different set of series is news, and says so");

  // once a legend is shown its names JOIN the stated roster: a third run that
  // streams only hr and cadence widens the cast on hr — and cadence, repeating
  // exactly that widened cast, stays silent instead of stating it again
  const three = [
    { key: "a", name: "Run A", color: "var(--series1)", values: t.map(() => 1) },
    { key: "b", name: "Run B", color: "var(--series2)", values: t.map(() => 2) },
    { key: "c", name: "Run C", color: "var(--series3)", values: t.map(() => 3) },
  ];
  const grown = multiTrackSpec([
    { id: "pace", ariaLabel: "pace", series: two(), policy: {} },     // A, B
    { id: "hr", ariaLabel: "hr", series: three, policy: {} },         // A, B, C — news
    { id: "cad", ariaLabel: "cad", series: three, policy: {} },       // repeat of hr's cast
    { id: "elev", ariaLabel: "elev", series: two(), policy: {} },     // subset again
  ], { values: t, fmt: String });
  assert.strictEqual(grown.filter((s) => s.legend).length, 2,
    "the widened cast is stated once, not once per track that carries it");
  assert.strictEqual(grown[2].legend, null, "cadence repeats hr's cast silently");
  assert.strictEqual(grown[3].legend, null, "a subset of the roster stays silent");
}

// ── thin series: a collecting state instead of a line (season-cockpit D7) ────
{
  // three equal months of VO2 (a young Garmin account): below the policy's
  // four readable points, the spec carries no line, no axes and no hover
  const dates = ["2026-10", "2026-11", "2026-12"].map(monthKeyToDate);
  const thin = buildSpec({
    id: "vo2", ariaLabel: "VO2 max, 3 months. Arrow keys to inspect.", pointUnit: "months",
    x: { kind: "time", dates },
    y: { policy: POLICIES.vo2 },
    series: [{ key: "vo2", name: "VO₂ max", color: "var(--series1)", values: [43, 43, 43] }],
    hoverPoints: [0, 1, 2].map((i) => ({ i, aria: "m" + i, lines: [{ t: "43", em: true }] })),
    hover: { index: 1, pinned: true },
  });
  assert.deepStrictEqual(thin.collecting, { have: 3, need: 4, unit: "months" });
  assert.strictEqual(thin.layers.length, 0, "no marks: a flat line would read as a measurement");
  assert.strictEqual(thin.y.ticks.length + thin.x.ticks.length, 0, "no axes to read a value off");
  assert.strictEqual(thin.legend, null);
  assert.strictEqual(thin.hover.card, null, "a pinned index on a collecting chart shows no reading");
  assert.strictEqual(thin.hover.points.length, 0);
  assert.strictEqual(thin.a11y.label, "VO₂ max: collecting data, 3 of 4 months");

  // one more month and the same chart draws its line, with no collecting state
  const enough = buildSpec({
    id: "vo2", ariaLabel: "VO2", pointUnit: "months",
    x: { kind: "time", dates: ["2026-09", ...["2026-10", "2026-11", "2026-12"]].map(monthKeyToDate) },
    y: { policy: POLICIES.vo2 },
    series: [{ key: "vo2", name: "VO₂ max", color: "var(--series1)", values: [42, 43, 43, 43] }],
  });
  assert.strictEqual(enough.collecting, null);
  assert.ok(enough.layers.some((l) => l.kind === "line" && !l.role && l.paths.length === 1), "the line is drawn");

  // nulls are not points: leading empty months do not count toward the line
  assert.deepStrictEqual(collectingState(
    [{ values: [null, null, null, null, 151, 151, 151] }], POLICIES.cadence), { have: 3, need: 4 });

  // a weighted series counts only months that clear the confidence floor —
  // four plotted months of which two carry ≥ 20 in-band minutes is two
  assert.deepStrictEqual(collectingState(
    [{ values: [532, 504, 461, 471], weights: [20, 15, 54, 14] }], POLICIES.efficiency), { have: 2, need: 3 });
  assert.strictEqual(collectingState(
    [{ values: [532, 504, 461], weights: [20, 25, 54] }], POLICIES.efficiency), null);

  // the richest series decides; a policy without minPoints never collects
  assert.strictEqual(collectingState([{ values: [1] }, { values: [1, 2, 3, 4] }], POLICIES.vo2), null);
  assert.strictEqual(collectingState([{ values: [7] }], POLICIES.pace), null);
  assert.strictEqual(buildSpec({ id: "p", x: { kind: "time", dates: [monthKeyToDate("2026-12")] },
    y: { policy: POLICIES.pace }, series: [{ key: "p", name: "Pace", values: [447] }] }).collecting, null,
    "a single pace month still renders as before");
}

// ── ribbonFill: the gap ribbon takes the page's fill, default unchanged ─────
{
  const dates = datesBackFrom("2026-07-10", 4, 7);
  const base = { id: "t", x: { kind: "time", dates }, y: { policy: POLICIES.trajectory },
    series: [{ key: "a", name: "A", values: [8000, 7990, 7980, 7970] }, { key: "b", name: "B", values: [7600, 7590, 7580, 7570] }],
    ribbon: ["a", "b"] };
  assert.strictEqual(buildSpec(base).layers.find((l) => l.role === "ribbon").fill, undefined);
  assert.strictEqual(buildSpec({ ...base, ribbonFill: "var(--line)" }).layers.find((l) => l.role === "ribbon").fill, "var(--line)");
}

// ── suspect bars: a flagged reading keeps its bar and is marked suspect ─────
{
  const dates = datesBackFrom("2026-12-02", 3, 1);
  const spec = buildSpec({ id: "s", x: { kind: "band", dates }, y: { policy: POLICIES.sleepHours },
    series: [{ key: "h", name: "Sleep", marks: ["bars"], values: [7.5, 2.2, 8], suspect: [false, true, false] }] });
  const bars = spec.layers.find((l) => l.kind === "bars").bars;
  assert.deepStrictEqual(bars.map((b) => b.suspect), [false, true, false], "only the flagged night is suspect");
  const plain = buildSpec({ id: "s", x: { kind: "band", dates }, y: { policy: POLICIES.sleepHours },
    series: [{ key: "h", name: "Sleep", marks: ["bars"], values: [7.5, 2.2, 8] }] });
  assert.ok(plain.layers.find((l) => l.kind === "bars").bars.every((b) => b.suspect === false), "no flags, no suspects");
}

// ── flags near the right edge read leftwards, and still never overlap ───────
{
  const xs = scaleLinear().domain([0, 30]).range([0, 600]);
  // Felix's 30-month pace chart: records cluster in the last four months
  const anns = [
    { at: 24, label: "3 PBs" }, { at: 25.3, label: "2 PBs" }, { at: 26.6, label: "10K PB" },
    { at: 27.6, label: "3 PBs" }, { at: 27.6, label: "race" }, { at: 27.8, label: "1K PB" },
  ];
  const placed = placeAnnotations(anns, xs, 600);
  const spanOf = (f) => {
    const ext = annotationExtent(f.label);
    return f.anchor === "end" ? [f.x - ext, f.x] : [f.x, f.x + ext];
  };
  for (const f of placed) assert.strictEqual(f.anchor, f.x > 600 * FLAG_END_AT ? "end" : "start", "placement decides the anchor");
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    const [p, q] = [placed[i], placed[j]];
    if (p.lane !== q.lane) continue;
    const [a, b] = [spanOf(p), spanOf(q)];
    assert.ok(!(a[0] < b[1] && b[0] < a[1]), `"${p.label}" and "${q.label}" overlap in lane ${p.lane}`);
  }
  const accounted = placed.reduce((n, f) => n + (f.grouped ? f.grouped.length : 1), 0);
  assert.strictEqual(accounted, anns.length, "every flag is drawn or named in a group");
  assert.ok(placed.every((f) => f.lane < 3), "lanes stay capped at three");
}

console.log("ALL PASS");
