// season.js — where the athlete is in the season, derived from the plan and today's date.
//
// Pure and DOM-free: the cockpit and the progress page import it, and test_season.mjs
// drives it in node. The phase is derived on every render from the live date, never
// stored, so a race that ends flips the dashboard without anyone editing the plan.
//
//   open      no goal race: none set, or the last one ended more than DEBRIEF_DAYS ago
//   building  a goal race more than RACE_WEEK_DAYS away
//   raceWeek  the seven days that end on race day: 0..RACE_WEEK_DAYS days away
//   raceDone  the race was 1..DEBRIEF_DAYS days ago: the debrief window

export const RACE_WEEK_DAYS = 6;
export const DEBRIEF_DAYS = 14;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dayNum = (iso) => Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) / 86400000;
export const daysBetween = (fromIso, toIso) => dayNum(toIso) - dayNum(fromIso);

function currentWeek(block, today) {
  const weeks = Array.isArray(block) ? block : [];
  const index = weeks.findIndex((w) => w && ISO.test(w.mon || "") && ISO.test(w.sun || "")
    && today >= w.mon && today <= w.sun);
  if (index < 0) return null;
  const w = weeks[index];
  return { index, of: weeks.length, wk: w.wk, phase: w.phase || null, mon: w.mon, sun: w.sun };
}

export function seasonOf(data, today) {
  const race = data && data.race && ISO.test(data.race.date || "") ? data.race : null;
  const block = (data && data.block) || [];
  const week = currentWeek(block, today);

  if (!race) return { phase: "open", race: null, lastRace: null, daysToRace: null, daysSinceRace: null, week };

  const d = daysBetween(today, race.date);
  if (d > RACE_WEEK_DAYS) return { phase: "building", race, lastRace: null, daysToRace: d, daysSinceRace: null, week };
  if (d >= 0) return { phase: "raceWeek", race, lastRace: null, daysToRace: d, daysSinceRace: null, week };
  if (-d <= DEBRIEF_DAYS) return { phase: "raceDone", race, lastRace: race, daysToRace: null, daysSinceRace: -d, week };
  return { phase: "open", race: null, lastRace: race, daysToRace: null, daysSinceRace: -d, week };
}
