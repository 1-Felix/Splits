// test_year_fit.mjs — the year grid always fits the width it is shown at:
// it wraps its weeks into stacked bands rather than scrolling sideways, so
// nothing hides off the edge and no scroller clips the day card (Felix,
// 2026-12-15: "weird scroll bar behaviour … tooltips cropped").
import assert from "node:assert";
import { yearFit } from "./cockpit-view.js";

const eq = (cols, room, mode, want) =>
  assert.deepStrictEqual(yearFit(cols, room, mode), want, `${mode} ${room}px, ${cols} weeks`);

// a phone: two bands of half a year, at about today's 13px pitch
eq(53, 358, "phone", { bands: 2, per: 27, P: 13 });       // 390 wide
eq(53, 328, "phone", { bands: 2, per: 27, P: 12 });       // 360 wide
eq(53, 396, "phone", { bands: 2, per: 27, P: 14 });       // 430 wide
eq(53, 288, "phone", { bands: 3, per: 18, P: 15 });       // 320 wide: a third band before a cell gets fiddly
// wider screens keep one band, as before
eq(53, 707, "tablet", { bands: 1, per: 53, P: 13 });
eq(53, 978, "desk", { bands: 1, per: 53, P: 18 });
eq(53, 1300, "desk", { bands: 1, per: 53, P: 20 });       // the 20px cap
eq(53, 500, "desk", { bands: 2, per: 27, P: 18 });        // narrow: wraps instead of overflowing

// whatever the width, the bands hold every week and never exceed the room
for (const mode of ["phone", "tablet", "desk"]) {
  for (const cols of [53, 54]) {
    for (let room = 240; room <= 1800; room += 7) {
      const f = yearFit(cols, room, mode);
      assert.ok(f.bands * f.per >= cols, `${mode} ${room}: every week has a band ${JSON.stringify(f)}`);
      assert.ok(f.per * f.P + 4 <= room, `${mode} ${room}: the grid fits its room ${JSON.stringify(f)}`);
      assert.ok(f.P >= (mode === "phone" ? 12 : 11), `${mode} ${room}: cells stay readable ${JSON.stringify(f)}`);
    }
  }
}

console.log("test_year_fit: ok");
