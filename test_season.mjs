import assert from "node:assert";
import { seasonOf, daysBetween, RACE_WEEK_DAYS, DEBRIEF_DAYS } from "./season.js";

const race = { name: "Filderstadt-Halbmarathon", date: "2026-10-18", distanceKm: 21.1, goalTime: "1:59:59" };
const block = [
  { wk: "Wk 1", mon: "2026-08-17", sun: "2026-08-23", phase: "Re-entry" },
  { wk: "Wk 9", mon: "2026-10-12", sun: "2026-10-18", phase: "Race" },
];

assert.equal(daysBetween("2026-10-18", "2026-12-02"), 45);
assert.equal(daysBetween("2026-03-28", "2026-03-30"), 2, "a DST weekend is still two days");

// no race at all is a normal season, not an error
for (const data of [{}, { race: null }, { race: {} }, { race: { name: "x", date: "" } }, null]) {
  const s = seasonOf(data, "2026-12-02");
  assert.equal(s.phase, "open");
  assert.equal(s.race, null);
  assert.equal(s.daysToRace, null);
}

// building: more than a week out, with the current block week
let s = seasonOf({ race, block }, "2026-08-20");
assert.equal(s.phase, "building");
assert.equal(s.daysToRace, 59);
assert.deepEqual(s.week, { index: 0, of: 2, wk: "Wk 1", phase: "Re-entry", mon: "2026-08-17", sun: "2026-08-23" });

// between block weeks (or before the block) there is no current week, never a guessed one
assert.equal(seasonOf({ race, block }, "2026-09-01").week, null);
assert.equal(seasonOf({ race, block }, "2026-08-01").week, null);

// race week: the seven days that end on race day, and race day is daysToRace 0
assert.equal(RACE_WEEK_DAYS, 6);
s = seasonOf({ race, block }, "2026-10-11");
assert.equal(s.phase, "building", "a week out is still the plan's week, not race week");
assert.equal(seasonOf({ race, block: [...block, { wk: "Wk 8", mon: "2026-10-05", sun: "2026-10-11" }] }, "2026-10-11").week.wk, "Wk 8",
  "and that week stays current");
assert.equal(seasonOf({ race, block }, "2026-10-12").phase, "raceWeek");
assert.equal(seasonOf({ race, block }, "2026-10-12").daysToRace, RACE_WEEK_DAYS);
s = seasonOf({ race, block }, "2026-10-18");
assert.equal(s.phase, "raceWeek");
assert.equal(s.daysToRace, 0);
assert.equal(s.week.wk, "Wk 9");

// race done: the debrief window, then the season opens again
s = seasonOf({ race, block }, "2026-10-19");
assert.equal(s.phase, "raceDone");
assert.equal(s.daysSinceRace, 1);
assert.equal(s.lastRace, race);
assert.equal(seasonOf({ race, block }, "2026-11-01").phase, "raceDone");
assert.equal(seasonOf({ race, block }, "2026-11-01").daysSinceRace, DEBRIEF_DAYS);

// 45 days after the race: open, no countdown, the block is history
s = seasonOf({ race, block }, "2026-12-02");
assert.equal(s.phase, "open");
assert.equal(s.race, null);
assert.equal(s.daysToRace, null);
assert.equal(s.lastRace, race);
assert.equal(s.daysSinceRace, 45);
assert.equal(s.week, null);

console.log("test_season: ok");
