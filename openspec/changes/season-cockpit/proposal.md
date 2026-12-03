# Season cockpit: a dashboard that knows where you are

## Why

A review on 2026-12-02 captured all six pages for both instances at 1440 and 390 px from live
data. Five findings, all accepted by Felix:

1. **No season state.** Felix's race was 2026-10-18. On 2026-12-02 the cockpit still read
   "Next race, -45 days", pinned "this week" to the block's last week (Oct 12), and showed the
   Sep 20 coach note. `Running Dashboard.dc.html` counts down with no past-race branch and falls
   back to the block's last week once today is past it.
2. **Today is buried.** The phone cockpit is 7.5 screens (Felix) and 6.8 (Max). Max's today
   card started 1,636 px down an 844 px screen, below the race card, readiness, coach card and
   four KPI tiles.
3. **The coach's log is the athlete's page.** "Plan adjustments" rendered every `coach.log`
   entry in full: two phone screens per entry, engineering notes, and on Max's instance text
   about Max in the third person with instructions to Felix. Max reads his own dashboard.
4. **Untrusted numbers are not marked.** Max's records wall listed a 5K the coach log itself
   calls a Health Connect artefact; his VO2 and cadence cards drew flat lines over three months.
5. **Generic look.** One neon accent is the brand, every data series and the "good" color;
   identical card grid; glyphs with no legend.

Felix's rules for the redesign: having no goal is a normal, alive state and never reads as a
failure; minimal prose, because this is a dashboard; think big.

## What changes

- **A season phase** (`season.js`, pure): open, building, race week, race done. Derived from
  the plan and the live date on every render. The cockpit composes itself per phase.
- **A today-first cockpit.** The first phone screen answers: where am I in the season, what is
  today, how did the last run go, am I ready. The whole cockpit fits in three phone screens.
- **The open phase has its own hero**: what you could race now across 5K, 10K, half and
  marathon, and where fitness is heading. No countdown, no goal placeholders.
- **Race done is a debrief**: result against goal and the per-km race against the plan.
- **Sections move to Progress**: race trajectory, HR zones, sleep, HRV, resting HR and the full
  block rail. The year of run days stays on the cockpit.
- **Marks carry their detail**: every cockpit mark answers hover, focus and a tap with a card;
  day bars show their minutes per zone; the zone scale shows each zone's bpm.
- **Coach copy splits by reader**: `coach.athleteNote` (short, second person) is what the
  athlete sees; `coach.log[].line` gives each plan change one line; the full log stays the
  coach's record, one tap away.
- **Data trust**: a coach-owned `dataExclusions` list in the plan that the nightly sync honours
  for records, best efforts and trajectory anchors; charts too thin to read show a collecting
  state instead of a flat line.
- **A new visual language** (tokens in `topbar.js` THEMES): one intensity scale reused
  everywhere, accent reserved for now and you, monospace only in tables.

## Impact

- Pages: cockpit (rewritten composition), progress (hosts moved sections), all pages (tokens).
- Plan contract: `race` may be absent or null and `block` may be empty when no race is set;
  new optional `coach.athleteNote`, `coach.log[].line`, `dataExclusions`.
- Sync: `insight_metrics` and the briefing honour `dataExclusions`.
- `/coach` skill: writes `athleteNote` and log `line`s.
- Tests that pinned the old composition by design are rewritten: `test_cockpit_page.mjs`,
  `test_offline.mjs` hero checks, `test_mobile_pages.mjs` cockpit section, style-audit tracks.
- Carries the real-phone check deferred from make-mobile-native (10.7).
