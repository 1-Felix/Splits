# Design: season cockpit

## D1. The season phase is derived, never stored

`season.js` exports `seasonOf({race, block}, todayIso)` and returns one of four phases plus the
facts each phase needs (`daysToRace`, `daysSinceRace`, `lastRace`, the current block `week`).

| Phase | Rule |
|---|---|
| open | no race, a race without a valid ISO date, or a race more than 14 days past |
| building | race more than 6 days away |
| raceWeek | the seven days that end on race day (0 to 6 days away) |
| raceDone | race 1 to 14 days past |

The date is the live local date the page already computes (`displayToday`), so the phase moves
at midnight without a sync or a plan edit. Felix's cockpit becomes `open` on deploy.

The current week is only a week whose `mon..sun` contains today. Before, between or after the
block there is no current week. The old fallback that pinned the last week forever is deleted.

Alternatives rejected: a stored `season` field in the plan (two writers, goes stale exactly like
the countdown did); a phase per block week label (labels are free text the coach writes).

## D2. Open is a first-class phase

Felix's rule: no goal must stay alive and never read as failure. The open hero shows the
athlete's own rhythm: today (a free day, or the plan's day when a plan week covers today), this
week's km against their usual week (the 26-week interquartile band, counted from the first run),
and days since the last hard and the last long run. "Where you stand", shown in every phase,
holds what the athlete could race now: 5K, 10K and half from Garmin's predictions, the marathon
as a Riegel estimate from the half (exponent 1.06, dashed as an estimate), each next to its PB
from `insights.bestEfforts`. The fitness direction lives on /progress. No countdown, no dashes
where a goal would sit, no red.

*Amended during the build (2026-12-03):* the first draft put the race-now ladder and a fitness
direction in the open hero. The arena showed the ladder earns its place in every phase, and the
rhythm numbers answer the open-phase question ("what is normal for me now") better.

## D3. The first phone screen

In every phase, inside 390x844 minus the header and tab bar:

1. season line: phase, race and countdown (building, race week), result (race done), or the
   open-season label,
2. today: the planned session with its intensity, distance and target, or, with nothing
   planned, this week so far against the athlete's usual week,
3. last run: distance, pace, HR, and its verdict against the plan when one existed,
4. readiness: score, HRV, resting HR, sleep, load on one row.

The rest of the cockpit (the week, one named row a day; coach note, plan changes, fitness numbers, recent runs)
fits in two more screens: three phone screens in total.

## D4. What leaves the cockpit

Race trajectory, HR zones, sleep, HRV, resting HR and the full block rail move to Progress,
which already owns the long game. The cockpit keeps a compact block bar (weeks as segments, the
current one marked) in building and race week.

The year of run days stays (Felix, on review: "I want it on the main cockpit"). It is the week
zoomed out: on a phone it follows the week; on a desk it runs across the page under the columns,
its label column as wide as the strip's, so the page opens on the season and closes on the year.
It still draws through the chart engine, which brings its hover card, arrow keys and run-day
drill with it.

Its shades are the athlete's own (Felix, on review: Max's grid was almost all the lightest grey).
The old fixed steps (6, 9, 14 km) were Felix's distances: 44 of Max's 47 run days fell under 6 km.
A run day now takes its rank among that athlete's run days in the window, in quarters, as GitHub
does; the key already says only "less … more" and the card gives the km. The price is that a shade
means different km on the two pages, and drifts as an athlete's runs grow.

## D5. Coach copy splits by reader

- `coach.athleteNote`: optional string, written to the athlete in second person, at most three
  sentences and 320 characters, plain words. It is the only coach prose on the cockpit.
- `coach.log[].line`: optional string, at most 100 characters, one line per plan change.
- Without `athleteNote` the cockpit shows `coach.headline` clamped to two lines. Without a
  `line` a log entry shows its date and first sentence clamped to one line.
- The full note, focus list and log text stay one tap away in the existing sheet.

## D6. Data exclusions are coach-owned

`dataExclusions: [{ activityId, reason }]` in `plan-data.js`. The coach decides what is trusted,
and the plan is the coach's file. The nightly sync drops listed activities from records, best
efforts, the records feed and trajectory anchors, so the next-best effort takes the place of a
retired one. Activities stay in the archive and on `/archive`, unmarked as records.

## D7. Thin data shows a collecting state

A chart policy may declare `minPoints`. Below it, the card shows a collecting label and how much
data exists, instead of a flat line that reads as a measurement.

## D8. Visual language

Chosen from a three-way prototype bake-off (see `notes.md`). Tokens stay in `topbar.js` THEMES
so the look can change without touching templates. Rules that hold whatever the direction:
one intensity scale (easy to hard) reused in week days, splits, zones and the run page; accent
only for now and you; monospace only for tabular numbers; no all-caps prose.

## D10. Marks carry their detail, not more text

Felix, on review: the cockpit was static, and the zones and the week did not explain themselves
at a glance. The answer is depth in the marks, not sentences beside them:

- Every mark that stands for more than its label carries a card (`cockpit-tip.js`): a `data-tip`
  attribute on the mark, lines joined by a newline, the first a heading. One listener on the page
  root shows the one card on hover, focus or a tap, in the chart engine's `.pop` look, placed
  above the mark (below when there is no room) and kept on screen. Small marks get an invisible
  `.ck-hit` target the size of their column, so a 4 px sparkline bar is as easy to hit as a day.
- A tap inside a button is that button's action: a planned day opens in place, it shows no card.
- A day's done bar is split by its minutes per zone, easiest at the base, on the one ramp, so a
  planned easy run that went hard reads as a dark top inside an easy outline.
- The zone scale prints each zone's bpm under its name; the ready-for bracket's card names the
  top bpm it allows. These are labels a runner uses on the watch, not prose.
- The year grid keeps the chart engine's own card; both cards share one look.
- Whatever stands for a run leads to it (Felix: "clicking one of the bars … should go to the run").
  A run day's bar first opens the run in place (Felix's call on review: details under the chart,
  the full run one link away), the same view as an opened recent run, from data already on the
  page. A PB knows its activity id, so it is a plain link: its card is already the preview.
  Everything else knows only a date; the
  year grid's lazy archive lookup becomes the page's one `lookupDay(from, …)`: one run opens,
  several list in the section that asked (`from`), so the chooser appears where the finger was.
  Nothing is fetched until a run is asked for, and without an archive nothing is a link. The
  lookup draws nothing for its first half second: most lookups end in a navigation, and a
  loading line that flashes for 100 ms reads as a glitch.
- A click on a button or link puts the hover card away: it would cover what the click opened.
- A PB that sits under the "now" ring would be unreachable, so when the two are within 24 px one
  card holds both, and run links are drawn over every other target.
- A mouse focus on a chart draws no ring; only the keyboard does (`:focus:not(:focus-visible)`).

## D11. Weeks are picked where weeks are drawn

Felix, after go-live: the old dashboard let him pick a week to see what is coming, but its rail of
one card per week was fiddly, and the redesign had dropped picking. The season ribbon already draws
every week of the season, so it becomes the picker:

- On a wide screen, the ribbon itself: press or drag across it. The week on show gets a tinted
  column and an underline, apart from the accent that marks now.
- On a phone the ribbon sits two screens above the week and its bars are 8 px wide: too small to
  tap, and out of sight of what they change. The week section carries a small copy of it as a
  slider (tap or drag; arrow, Home and End keys). A tap on the top ribbon still only shows its card.
- Arrows step one week and stop at the ribbon's ends; "Today" comes back. The heading says how
  far ("Next week", "In 16 weeks", "3 weeks ago"), then the week, its dates and its km.
- The range is the ribbon's: the block to race day while building, the last half year in the open
  season, where past weeks are calendar weeks of runs. The open future has nothing to pick.
- A step slides the week in from the side it came from, unless reduced motion is asked for.

## D9. Plan contract widens, carefully

- `race` may be absent or null. When it is, `block` may be empty.
- `plan-io.mjs` CHECK_SCRIPT and `validate_data.py` accept those shapes and validate the new
  optional fields (types and length caps).
- Every reader of `D.race` on the cockpit and progress page goes through the season result
  instead of reading `D.race` directly.
