// test_cockpit_marks.mjs — the week's day marks against a STUB React: a day's
// other sessions are tiles below the baseline (the column bar) or after the
// run (the row bar), never on a zone fill; a week without sessions draws
// exactly what it drew before.
import assert from "node:assert";
import { dayBar, dayHBar } from "./cockpit-marks.js";

const R = { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat().filter((c) => c != null) }) };
const all = (node, pred, out = []) => {
  if (!node || typeof node !== "object") return out;
  if (pred(node)) out.push(node);
  for (const c of node.children || []) all(c, pred, out);
  return out;
};
const isTile = (n) => n.type === "rect" && /^var\(--kind/.test(String(n.props.fill || ""));
const isZone = (n) => n.type === "rect" && /^var\(--z\d\)$/.test(String(n.props.fill || ""));
const S = (kind, min) => ({ date: "2026-12-01", kind, type: kind === "cross" ? "indoor_cycling" : "strength_training", min, hr: 116 });

// ── the column bar: tiles under the baseline, the svg grows to hold them ────
{
  const H = 72, top = 2, base = top + H;
  const day = { done: 6, plan: 0, zone: 2, zones: [0, 30, 0, 0, 0], sessions: [S("strength", 59)] };
  const el = dayBar(R, day, 10, H, false, 1);
  const tiles = all(el, isTile);
  assert.strictEqual(tiles.length, 1, "one tile for one session");
  assert.strictEqual(tiles[0].props.fill, "var(--kindStrength)");
  assert.ok(tiles[0].props.y > base, "the tile sits below the baseline");
  assert.strictEqual(tiles[0].props.y, base + 2);
  assert.strictEqual(tiles[0].props.height, 9);
  for (const z of all(el, isZone)) assert.ok(z.props.y + z.props.height <= base, "every zone fill ends on the baseline");
  assert.strictEqual(el.props.height, base + 11, "the svg grows by one tile row");
  assert.strictEqual(el.props.viewBox, `0 0 30 ${base + 11}`);

  // more sessions than rows: the longest ones, in the order the model gives
  const two = dayBar(R, { done: 0, plan: 0, sessions: [S("cross", 45), S("strength", 30), S("strength", 20)] }, 10, H, false, 2);
  assert.deepStrictEqual(all(two, isTile).map((t) => [t.props.fill, t.props.y]),
    [["var(--kindCross)", base + 2], ["var(--kindStrength)", base + 13]], "two rows, 2 px apart");
  assert.strictEqual(two.props.height, base + 22);

  // a day with only a session loses the empty-day dash
  const only = dayBar(R, { done: 0, plan: 0, sessions: [S("strength", 59)] }, 10, H, false, 1);
  assert.strictEqual(all(only, isTile).length, 1);
  assert.strictEqual(all(only, (n) => n.type === "line").length, 0, "no dash under a session");

  // a strip with tile rows keeps every column the same height, sessions or not
  const empty = dayBar(R, { done: 0, plan: 0, sessions: [] }, 10, H, false, 1);
  assert.strictEqual(empty.props.height, base + 11);
  assert.strictEqual(all(empty, (n) => n.type === "line").length, 1, "an empty day keeps its dash");
}

// ── without sessions the column bar is what it was ─────────────────────────
{
  const days = [
    { done: 0, plan: 0 },
    { done: 0, plan: 0, doneOther: true },
    { done: 6, plan: 8, zone: 2, zones: [5, 20, 10, 2, 0] },
    { done: 0, plan: 8, zone: 4, missed: true },
    { done: 21.2, plan: 21.1, zone: 3, race: true },
  ];
  for (const d of days) {
    assert.strictEqual(JSON.stringify(dayBar(R, { ...d, sessions: [] }, 22, 72, true, 0)), JSON.stringify(dayBar(R, d, 22, 72, true)),
      "no sessions, no tile rows: the same marks " + JSON.stringify(d));
  }
}

// ── the row bar: a tile where the tick sits, or after the run with a gap ────
{
  const W = 48, maxKm = 10;
  const rest = dayHBar(R, { done: 0, plan: 0, day: { kind: "rest" }, sessions: [S("strength", 59)] }, maxKm, W);
  const t = all(rest, isTile);
  assert.strictEqual(t.length, 1);
  assert.strictEqual(t[0].props.x, 0, "a session-only day: the tile where the tick sat");
  assert.strictEqual(all(rest, (n) => n.type === "line").length, 0, "and no tick");

  const ran = dayHBar(R, { done: 6, plan: 0, zone: 2, day: { kind: "run" }, sessions: [S("cross", 45)] }, maxKm, W);
  const runEnd = Math.max(...all(ran, isZone).map((z) => z.props.x + z.props.width));
  const rt = all(ran, isTile);
  assert.strictEqual(rt.length, 1);
  assert.ok(rt[0].props.x >= runEnd + 3, `the tile keeps off the run (${rt[0].props.x} vs ${runEnd})`);

  const planned = dayHBar(R, { done: 3, plan: 8, zone: 2, day: { kind: "run" }, sessions: [S("strength", 30), S("strength", 20)] }, maxKm, W);
  const pt = all(planned, isTile);
  assert.strictEqual(pt.length, 2, "two tiles at most, side by side");
  assert.ok(pt[0].props.x >= 8 / maxKm * W + 3, "after the plan outline, the longer mark");
  assert.ok(Math.abs(pt[1].props.x - pt[0].props.x - 12) < 0.01, "10 px tiles, 2 px apart");

  // the longest run of the week: two tiles still end inside the 26 px the agenda keeps free past W
  const full = dayHBar(R, { done: maxKm, plan: maxKm, zone: 2, day: { kind: "run" }, sessions: [S("strength", 30), S("cross", 20)] }, maxKm, W);
  const ft = all(full, isTile);
  assert.ok(ft[1].props.x + ft[1].props.width <= W + 26, `the tiles stay inside the row's tile room (${ft[1].props.x + ft[1].props.width})`);

  const ticked = dayHBar(R, { done: 0, plan: 0, day: { kind: "strength" }, doneOther: true, sessions: [] }, maxKm, W);
  assert.strictEqual(all(ticked, isTile).length, 0);
  assert.strictEqual(all(ticked, (n) => n.type === "line")[0].props.stroke, "var(--ink)",
    "a done plan day with nothing in the telemetry keeps its ink tick");
}

console.log("test_cockpit_marks: ok");
