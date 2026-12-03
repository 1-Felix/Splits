// test_chart_view.mjs — renderChart against a STUB React (chart-engine 4.4).
// No react dependency: createElement returns a plain tree; the assertions walk
// it. This proves structure, ARIA and keyboard wiring; pixels stay covered by
// the Playwright style audit.
import assert from "node:assert";
import { renderChart, renderTrace } from "./chart-view.js";
import { buildSpec, POLICIES, monthKeyToDate } from "./chart-core.js";

const React = {
  createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat().filter((c) => c != null) }),
};

// depth-first collect of nodes matching a predicate (descends into strings too)
function collect(node, pred, out = []) {
  if (node == null || typeof node !== "object") return out;
  if (pred(node)) out.push(node);
  for (const c of node.children || []) collect(c, pred, out);
  return out;
}
const text = (node) => (node.children || []).filter((c) => typeof c === "string" || typeof c === "number").join("");

function demoSpec(overrides = {}) {
  const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
  const dates = months.map(monthKeyToDate);
  const values = [44.1, 44.4, null, 44.9, 45.2, 45.0];
  return buildSpec({
    id: "vo2", ariaLabel: "VO2 max, monthly. Arrow keys to inspect.",
    height: "130px",
    x: { kind: "time", dates },
    y: { policy: POLICIES.vo2 },
    series: [{ key: "vo2", name: "VO₂", color: "var(--series1)", values }],
    hoverPoints: values.map((v, i) => (v == null ? null : { i, aria: "month " + i, lines: [{ t: "m" + i, em: false }, { t: String(v), em: true }] })).filter(Boolean),
    hover: { index: null, onEnter: () => {}, onPin: () => {}, onKey: () => {}, onLeave: () => {} },
    ...overrides,
  });
}

// ── axis text nodes exist (labels are HTML overlays, crisp at any width) ─────
{
  const el = renderChart(demoSpec(), React);
  const yticks = collect(el, (n) => n.props.className === "chart-ytick");
  const xticks = collect(el, (n) => n.props.className === "chart-xtick");
  assert.ok(yticks.length >= 2, "y tick labels render");
  assert.ok(xticks.length >= 2, "x tick labels render");
  for (const t of [...yticks, ...xticks]) assert.ok(text(t).length > 0, "tick label carries text");
  // gridlines exist per y tick, at tick positions — not fixed-pixel decoration
  const grid = collect(el, (n) => n.type === "line" && n.props.stroke === "var(--grid)");
  assert.strictEqual(grid.length, yticks.length, "one gridline per y tick");
}

// ── a null month yields separate paths, never a bridge ───────────────────────
{
  const el = renderChart(demoSpec(), React);
  const seriesPaths = collect(el, (n) => n.type === "path" && n.props.style && n.props.style.stroke === "var(--series1)");
  assert.strictEqual(seriesPaths.length, 2, "the gap splits the line into two paths");
}

// ── legend appears only at ≥ 2 series, and its text wears ink tokens ─────────
{
  const one = renderChart(demoSpec(), React);
  assert.strictEqual(collect(one, (n) => n.props.className === "chart-legend").length, 0, "single series: no legend");

  const months = ["2026-01", "2026-02", "2026-03"];
  const dates = months.map(monthKeyToDate);
  const two = renderChart(buildSpec({
    id: "fit", ariaLabel: "Fitness and fatigue",
    x: { kind: "time", dates },
    y: { policy: POLICIES.fitnessFatigue },
    series: [
      { key: "ctl", name: "Fitness", color: "var(--series1)", values: [30, 32, 34] },
      { key: "atl", name: "Fatigue", color: "var(--series2)", values: [28, 35, 30] },
    ],
  }), React);
  const legends = collect(two, (n) => n.props.className === "chart-legend");
  assert.strictEqual(legends.length, 1, "two series: legend renders");
  const items = collect(two, (n) => n.props.className === "chart-legend-item");
  assert.strictEqual(items.length, 2);
  for (const it of items) {
    assert.ok(!(it.props.style && it.props.style.color), "legend text is not coloured with the series colour");
    const swatch = collect(it, (n) => n.props.style && n.props.style.background && String(n.props.style.background).startsWith("var(--series"));
    assert.strictEqual(swatch.length, 1, "identity is carried by the swatch beside the name");
  }
}

// ── ARIA + keyboard wiring (the inherited accessibility contract) ────────────
{
  const spec = demoSpec();
  const el = renderChart(spec, React);
  const svgs = collect(el, (n) => n.type === "svg");
  assert.strictEqual(svgs.length, 1);
  const svg = svgs[0];
  assert.strictEqual(svg.props.role, "img");
  assert.strictEqual(svg.props["aria-label"], "VO2 max, monthly. Arrow keys to inspect.");
  assert.strictEqual(svg.props.tabIndex, 0, "chart is focusable");
  assert.strictEqual(typeof svg.props.onKeyDown, "function", "arrow-key navigation is wired");
  assert.strictEqual(typeof svg.props.onMouseLeave, "function");
  assert.strictEqual(svg.props.className, "chart-svg", "focus outline hooks on .chart-svg");
  assert.strictEqual(svg.props["data-chart"], "trend", "audit hook present");

  // hover hit bands: one per hoverable point, with handlers and aria
  const bands = collect(el, (n) => n.props["data-hb"] === "vo2");
  assert.strictEqual(bands.length, 5, "one hit band per valid point");
  for (const b of bands) {
    assert.strictEqual(typeof b.props.onMouseEnter, "function");
    assert.strictEqual(typeof b.props.onClick, "function");
    assert.ok(b.props["aria-label"].startsWith("month"));
  }
}

// ── active hover renders crosshair, dot and the floating card ────────────────
{
  const spec = demoSpec({ hover: { index: 1, pinned: true, onEnter: () => {}, onPin: () => {}, onKey: () => {}, onLeave: () => {} } });
  const el = renderChart(spec, React);
  const cross = collect(el, (n) => n.type === "line" && n.props.strokeDasharray === "3 3" && n.props.style && n.props.style.pointerEvents === "none");
  assert.strictEqual(cross.length, 1, "crosshair renders at the hovered point");
  const cards = collect(el, (n) => n.props["data-card"] === "vo2");
  assert.strictEqual(cards.length, 1, "floating card renders");
  const rows = collect(cards[0], (n) => n.type === "div" && n.props.style && n.props.style.fontFamily);
  assert.strictEqual(rows.length, 2, "card carries the point's rows");
  assert.strictEqual(text(rows[1]), "44.4");
  assert.strictEqual(rows[1].props.style.fontWeight, "800", "emphasised row is bold ink");
}

// ── spark charts: no axis text, no legend, hover intact ──────────────────────
{
  const spec = buildSpec({
    id: "sp", ariaLabel: "splits", kind: "spark",
    frame: { w: 600, h: 30 }, height: "26px",
    x: { kind: "point", n: 4 },
    y: { policy: {} },
    series: [{ key: "s", name: "s", color: "var(--series1)", values: [300, 310, 305, 300] }],
    hoverPoints: [0, 1, 2, 3].map((i) => ({ i, aria: "km " + (i + 1), lines: [] })),
    hover: { index: null, onEnter: () => {}, onPin: () => {} },
  });
  const el = renderChart(spec, React);
  assert.strictEqual(collect(el, (n) => n.props.className === "chart-ytick").length, 0);
  assert.strictEqual(collect(el, (n) => n.props.className === "chart-xtick").length, 0);
  assert.strictEqual(collect(el, (n) => n.props.className === "chart-legend").length, 0);
  assert.strictEqual(collect(el, (n) => n.props["data-hb"] === "sp").length, 4);
  const svg = collect(el, (n) => n.type === "svg")[0];
  assert.strictEqual(svg.props["data-chart"], "spark");
  assert.strictEqual(svg.props.style.height, "26px");
}

// ── weighted dots render as HTML (round at any stretch), hollow below floor ──
{
  const months = ["2026-01", "2026-02", "2026-03", "2026-04"];
  const dates = months.map(monthKeyToDate);
  const spec = buildSpec({
    id: "eff", ariaLabel: "efficiency",
    x: { kind: "time", dates },
    y: { policy: POLICIES.efficiency },
    series: [{ key: "p", name: "Pace", color: "var(--series2)", values: [430, 425, 428, 420], marks: ["line", "dots"], weights: [120, 10, 200, 338] }],
  });
  const el = renderChart(spec, React);
  const dots = collect(el, (n) => n.type === "span" && n.props.style && n.props.style.borderRadius === "50%");
  assert.strictEqual(dots.length, 4, "one dot per point");
  const hollow = dots.filter((d) => d.props.style.background === "var(--panel)");
  assert.strictEqual(hollow.length, 1, "the below-floor point renders hollow");
  const sizes = new Set(dots.map((d) => d.props.style.width));
  assert.ok(sizes.size >= 2, "weights produce visibly different dot sizes");
}

// ── drill affordance (chart-drill 3.2/3.3): rendered + key ladder from the engine ──
{
  const months = ["2026-01", "2026-02", "2026-03", "2026-04"];
  const dates = months.map(monthKeyToDate);
  const values = [430, 425, 428, 420];
  const makeSpec = (hover, log) => buildSpec({
    id: "eff", ariaLabel: "efficiency",
    x: { kind: "time", dates },
    y: { policy: POLICIES.efficiency },
    series: [{ key: "p", name: "Pace", color: "var(--series2)", values }],
    hoverPoints: values.map((v, i) => ({ i, aria: "m" + i, lines: [{ t: "m" + i, em: true }] })),
    drill: values.map((_, i) => (i === 1 ? null : { label: "view evidence →", action: () => log.push("drill" + i) })),
    hover,
  });
  const key = (k) => ({ key: k, preventDefault: () => {}, stopPropagation: () => {} });

  // pinned on a drillable point: the card carries the visible affordance row,
  // the card is clickable, and Enter invokes the action (not a re-pin)
  {
    const log = [];
    const spec = makeSpec({ index: 0, pinned: true, drilled: false,
      onKey: (e) => log.push("pageKey:" + e.key), onDrillExit: () => log.push("exit") }, log);
    const el = renderChart(spec, React);
    const card = collect(el, (n) => n.props["data-card"] === "eff")[0];
    assert.ok(card, "pinned card renders");
    const aff = collect(card, (n) => text(n) === "view evidence →");
    assert.ok(aff.length >= 1, "the affordance row is visible on the card");
    assert.strictEqual(typeof card.props.onClick, "function", "the pinned card is clickable");
    // .pop ships pointer-events: none (hover cards must stay transparent to
    // the mouse) — a DRILL card must override it or every click lands on the
    // chart behind the card
    assert.strictEqual(card.props.style.pointerEvents, "auto",
      "a drillable card accepts the pointer (overrides .pop's pointer-events: none)");
    card.props.onClick({ stopPropagation: () => {} });
    assert.deepStrictEqual(log, ["drill0"], "card click invokes the point's action");

    const svg = collect(el, (n) => n.type === "svg")[0];
    svg.props.onKeyDown(key("Enter"));
    assert.deepStrictEqual(log, ["drill0", "drill0"], "Enter on the pinned point drills");
    // arrows still belong to the page handler
    svg.props.onKeyDown(key("ArrowRight"));
    assert.deepStrictEqual(log, ["drill0", "drill0", "pageKey:ArrowRight"]);
    // Escape while NOT drilled falls through to the page (dismiss ladder)
    svg.props.onKeyDown(key("Escape"));
    assert.deepStrictEqual(log[log.length - 1], "pageKey:Escape");
  }

  // drilled state: Escape steps back to the pinned reading, not all the way out
  {
    const log = [];
    const spec = makeSpec({ index: 0, pinned: true, drilled: true,
      onKey: (e) => log.push("pageKey:" + e.key), onDrillExit: () => log.push("exit") }, log);
    const svg = collect(renderChart(spec, React), (n) => n.type === "svg")[0];
    svg.props.onKeyDown(key("Escape"));
    assert.deepStrictEqual(log, ["exit"], "Escape while drilled exits the drill only");
  }

  // a pinned point whose descriptor yields no action is inert: no affordance,
  // Enter falls through to the page handler (today's re-pin semantics)
  {
    const log = [];
    const spec = makeSpec({ index: 1, pinned: true, drilled: false,
      onKey: (e) => log.push("pageKey:" + e.key) }, log);
    const el = renderChart(spec, React);
    const card = collect(el, (n) => n.props["data-card"] === "eff")[0];
    assert.strictEqual(collect(card, (n) => text(n) === "view evidence →").length, 0, "no affordance on a null point");
    assert.strictEqual(card.props.onClick, undefined, "null-point card is not clickable");
    assert.strictEqual(card.props.style.pointerEvents, undefined,
      "a non-drill card keeps .pop's pointer transparency");
    const svg = collect(el, (n) => n.type === "svg")[0];
    svg.props.onKeyDown(key("Enter"));
    assert.deepStrictEqual(log, ["pageKey:Enter"], "Enter on a null point keeps page semantics");
  }
}

// ── a chart without a descriptor is untouched (chart-drill 3.3) ──────────────
{
  const pageKey = () => {};
  const spec = demoSpec({ hover: { index: 1, pinned: true, onEnter: () => {}, onPin: () => {}, onKey: pageKey, onLeave: () => {} } });
  const el = renderChart(spec, React);
  const svg = collect(el, (n) => n.type === "svg")[0];
  assert.strictEqual(svg.props.onKeyDown, pageKey, "no descriptor → the page's key handler is wired UNWRAPPED");
  const card = collect(el, (n) => n.props["data-card"] === "vo2")[0];
  assert.strictEqual(card.props.onClick, undefined, "no descriptor → the card is not clickable");
}

// ── rules + annotations reach the DOM tree ────────────────────────────────────
{
  const months = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
  const dates = months.map(monthKeyToDate);
  const spec = buildSpec({
    id: "pace", ariaLabel: "pace",
    x: { kind: "time", dates },
    y: { policy: POLICIES.pace },
    series: [{ key: "p", name: "Pace", color: "var(--series2)", values: [430, 425, 428, 421, 419, 417] }],
    rules: [{ v: 341, label: "goal 5:41" }],
    annotations: [{ at: dates[2], label: "5K record" }],
  });
  const el = renderChart(spec, React);
  const rule = collect(el, (n) => n.type === "line" && n.props.strokeDasharray === "5 5");
  assert.strictEqual(rule.length, 1, "goal rule renders");
  const flags = collect(el, (n) => n.props.className === "chart-flag");
  assert.ok(flags.some((f) => text(f) === "5K record"), "annotation label renders");
  assert.ok(flags.some((f) => text(f) === "goal 5:41"), "rule label renders");
}

// ── renderTrace (route-basemap 4.3): optional tile layer behind the route ────
{
  const proj = { points: [[10, 10], [50, 50], null, [90, 40], [120, 60]], size: 300 };
  const tiles = [
    { href: "api/archive/tiles/15/17330/11341.png", px: -53.5, py: -10.25 },
    { href: "api/archive/tiles/15/17331/11341.png", px: 202.5, py: -10.25 },
  ];
  const el = renderTrace(proj, React, { w: 300, h: 300, pin: [50, 50], tiles });
  const svg = collect(el, (n) => n.type === "svg")[0];

  // the tile layer is ONE group, painted first, hookable by the dark treatment
  const layer = svg.children[0];
  assert.strictEqual(layer.type, "g", "tile layer paints before everything else");
  assert.ok(/trace-basemap/.test(layer.props.className || ""), "dark treatment hooks on .trace-basemap");
  assert.strictEqual(layer.props["aria-hidden"], "true", "the backdrop is decorative");
  const images = collect(layer, (n) => n.type === "image");
  assert.strictEqual(images.length, 2, "one <image> per tile");
  assert.strictEqual(images[0].props.href, tiles[0].href, "same-origin tile URL, verbatim");
  assert.strictEqual(images[0].props.x, -53.5);
  assert.strictEqual(images[0].props.y, -10.25);
  assert.strictEqual(images[0].props.width, 256);
  assert.strictEqual(images[0].props.height, 256);

  // the route is unaffected: gap still splits it, markers and pin still on top
  const paths = collect(svg, (n) => n.type === "path");
  assert.strictEqual(paths.length, 2, "null gap still splits the route over tiles");
  const circles = collect(svg, (n) => n.type === "circle");
  assert.strictEqual(circles.length, 3, "start, finish and pin all render");
  assert.ok(svg.children.indexOf(layer) < svg.children.findIndex((c) => c.type === "path"),
    "tiles behind the route in paint order");

  // no tiles passed → exactly today's output shape: no images, no layer group
  const bare = renderTrace(proj, React, { w: 300, h: 300 });
  assert.strictEqual(collect(bare, (n) => n.type === "image").length, 0, "no tiles → no images");
  assert.strictEqual(collect(bare, (n) => /trace-basemap/.test((n.props || {}).className || "")).length, 0,
    "no tiles → no basemap layer");
}

// ── rep bands (add-interval-lens): bands render BENEATH the marks — a rep
//    highlight must never hide the line it highlights. The brief's original
//    snippet asserted paint order via `svg.children.findIndex(c => c.props.
//    className === "series-line")` against a `findByTag` helper that doesn't
//    exist in this file, matched against a className chart-view never
//    emits — line paths carry the `data-series-line` attribute, not a class
//    (see chart-view.js). Both findIndex calls would silently return -1,
//    so `bandIdx < lineIdx` (0 < -1) is FALSE: the brief's snippet, taken
//    literally, fails even against a correct implementation — the opposite
//    failure mode from a vacuous pass, but broken all the same. Rewritten to
//    use this file's own `collect()` (which walks in real paint/document
//    order, including inside the <clipPath> <g> that stream tracks wrap
//    their marks in — a direct `.children` scan would miss it) and the
//    attribute chart-view really emits.
{
  const spec = buildSpec({
    id: "tr-pace", ariaLabel: "Pace", clipPlot: true,
    x: { kind: "linear", values: [0, 100, 200, 300, 400], fmt: (v) => v + "m" },
    y: { policy: {} },
    series: [{ key: "pace", name: "Pace", color: "var(--series1)", values: [300, 310, 305, 320, 300] }],
    repBands: [{ x0: 50, x1: 150, rep: 1 }],
  });
  const el = renderChart(spec, React);

  // one collect() call, one predicate matching either mark, walked in
  // document order — the FIRST match proves what paints first, positively
  const painted = collect(el, (n) =>
    n.props.className === "rep-band" ||
    (n.type === "path" && n.props["data-series-line"] === ""));
  assert.strictEqual(painted.length, 2, "exactly one band and one line-segment path render");
  assert.strictEqual(painted[0].props.className, "rep-band", "the band paints BEFORE the line it highlights");
  assert.strictEqual(painted[1].type, "path", "…and the series line follows it");

  // geometry reaches the DOM verbatim from the spec — real numbers, not a
  // stand-in: chart-view draws no geometry of its own (chart-core.js does)
  const band = collect(el, (n) => n.props.className === "rep-band")[0];
  const specBand = spec.repBands[0];
  assert.ok(specBand.width > 0, "fixture sanity: the spec actually carries a band");
  assert.strictEqual(band.props.x, specBand.x);
  assert.strictEqual(band.props.width, specBand.width);
  assert.strictEqual(band.props.y, spec.plot.y, "band spans the full plot height, not a data y");
  assert.strictEqual(band.props.height, spec.plot.h);
  assert.strictEqual(band.props.fill, "var(--panel2)", "a theme token, and not the accent (which means now and you)");
  assert.strictEqual(band.props["aria-hidden"], "true", "decorative — the crosshair/hover card announces the rep, not the band");
}

// ── no rep windows → no .rep-band nodes at all (absence is silent) ──────────
{
  const spec = buildSpec({
    id: "tr-hr", ariaLabel: "HR", clipPlot: true,
    x: { kind: "linear", values: [0, 100, 200], fmt: (v) => v + "s" },
    y: { policy: {} },
    series: [{ key: "hr", name: "HR", color: "var(--series2)", values: [140, 145, 150] }],
  });
  const el = renderChart(spec, React);
  assert.strictEqual(collect(el, (n) => n.props.className === "rep-band").length, 0,
    "no repBands on the descriptor → no band nodes rendered");
}

// ── a collecting state renders no chart at all (season-cockpit D7) ──────────
{
  const spec = buildSpec({
    id: "cad", ariaLabel: "Cadence", pointUnit: "months",
    x: { kind: "time", dates: ["2026-10", "2026-11", "2026-12"].map(monthKeyToDate) },
    y: { policy: POLICIES.cadence },
    series: [{ key: "cad", name: "Cadence", color: "var(--series1)", values: [151, 151, 151] }],
    hover: { index: null, onEnter: () => {}, onPin: () => {}, onKey: () => {}, onLeave: () => {} },
  });
  const el = renderChart(spec, React);
  assert.strictEqual(collect(el, (n) => n.type === "svg").length, 0, "no svg: nothing to read a line from");
  assert.strictEqual(el.props.role, "img");
  assert.strictEqual(el.props["aria-label"], "Cadence: collecting data, 3 of 4 months");
  const words = collect(el, (n) => typeof n.type === "string").map(text).join(" | ");
  assert.ok(words.includes("Collecting data") && words.includes("3 of 4 months"), words);
  const marks = collect(el, (n) => n.props["data-collected"] != null);
  assert.strictEqual(marks.length, 4, "one mark per point the policy needs");
  assert.deepStrictEqual(marks.map((m) => m.props["data-collected"]), ["1", "1", "1", "0"],
    "filled for the months that exist, open for the one still to come");
}

// ── a cell with a second fill is split on its diagonal, still one hit target ─
{
  const cell = (x, more) => ({ x, y: 0, w: 10, h: 10, rx: 2, fill: "var(--hm2)", onEnter: () => {}, onClick: () => {}, aria: "d" + x, ...more });
  const spec = buildSpec({
    id: "heat", kind: "cells", hoverMode: "cells", ariaLabel: "Training days",
    height: "12px", frame: { w: 30, h: 12, pad: { l: 0, r: 0, t: 0, b: 0 } },
    x: {}, y: {}, series: [],
    extraLayers: [{ kind: "cells", cells: [cell(0), cell(12, { fill2: "var(--kindStrength)", stroke: "var(--accent)" })] }],
    hoverPoints: [{ i: 0, x: 5, y: 5, dots: [], aria: "d0", lines: [] }, { i: 1, x: 17, y: 5, dots: [], aria: "d12", lines: [] }],
    hover: { index: null, onEnter: () => {}, onPin: () => {}, onKey: () => {}, onLeave: () => {} },
  });
  const svg = collect(renderChart(spec, React), (n) => n.type === "svg")[0];
  const kids = svg.children;
  assert.strictEqual(collect(svg, (n) => n.props["data-hb"] === "heat").length, 2, "one hit target per cell, split or not");
  const clipped = collect(svg, (n) => n.props.clipPath);
  assert.strictEqual(clipped.length, 1, "one clipped triangle");
  assert.strictEqual(clipped[0].props.style.fill, "var(--kindStrength)");
  assert.strictEqual(clipped[0].props.style.pointerEvents, "none", "the triangle never takes the pointer");
  assert.strictEqual(clipped[0].props["data-hb"], undefined);
  const clip = collect(svg, (n) => n.type === "clipPath")[0];
  assert.ok(clip && clipped[0].props.clipPath === "url(#" + clip.props.id + ")", "clipped to its own rounded cell");
  assert.strictEqual(clip.props.id, "heat-split-1");
  const at = kids.indexOf(clipped[0]);
  const ring = kids[at + 1];
  assert.ok(ring && ring.type === "rect" && ring.props.fill === "none" && ring.props.stroke === "var(--accent)"
    && ring.props.style.pointerEvents === "none", "the ring is drawn again over the triangle, whole");
  const plain = collect(svg, (n) => n.props["aria-label"] === "d0")[0];
  assert.strictEqual(kids[kids.indexOf(plain) + 1].props["aria-label"], "d12", "a plain cell draws nothing extra");
}

console.log("ALL PASS");
