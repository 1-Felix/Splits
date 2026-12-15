# live-dashboard Specification

## Purpose
TBD - created by archiving change selfhost-dashboard-sync. Update Purpose after archive.

## Requirements

### Requirement: Date-driven views follow the live clock
The dashboard SHALL compute a live "display-today" from the viewer's current local date and use it to derive the season phase, the countdown while a race is set, today's planned day, the week shown, and the current week on the season ribbon, rather than the date baked into telemetry at sync time.

#### Scenario: Countdown reflects the real date, not the last sync
- **WHEN** the dashboard is opened on a date later than the last sync date, before the race
- **THEN** the countdown is computed from the current local date and shows the correct number of days remaining

#### Scenario: Current day highlights without a manual edit
- **WHEN** the local date matches one of the plan week's dates
- **THEN** that day is marked today from its date, with no hand-edited `status` required

#### Scenario: Current training-block week highlights by date
- **WHEN** the local date falls within a block week's Monday–Sunday range
- **THEN** that week is marked now on the season ribbon and the weeks before it are drawn as past

#### Scenario: The season moves on by itself
- **WHEN** the local date passes the race by more than 14 days
- **THEN** the cockpit reads the open season with no edit to the plan

### Requirement: Time-of-day greeting
The dashboard SHALL display a greeting that reflects the viewer's local time of day (e.g., morning/afternoon/evening).

#### Scenario: Greeting matches the local time
- **WHEN** the dashboard renders at a given local time of day
- **THEN** the greeting corresponds to that part of the day

### Requirement: Telemetry stays anchored to the last sync with a freshness indicator
Telemetry-bound views (the activity heatmap and recent runs) SHALL remain anchored to the last sync date rather than the live clock, and the dashboard SHALL display when the data was last synced. When the live date has advanced beyond the last sync, the dashboard SHALL indicate that the telemetry is stale.

#### Scenario: Heatmap edge and sync caption
- **WHEN** the dashboard renders telemetry
- **THEN** the heatmap and recent runs reflect the last sync, and a "synced · <date>" caption is shown

#### Scenario: Staleness is surfaced
- **WHEN** the live date is later than the last sync date
- **THEN** the dashboard shows a staleness indication prompting a re-sync

### Requirement: Midnight rollover for an open page
When the dashboard is left open across a date boundary, it SHALL update its date-driven views to the new date without requiring a manual reload.

#### Scenario: Day boundary crossed while open
- **WHEN** the local date changes while the dashboard remains open
- **THEN** the countdown, current-day highlight, and block highlight update to the new date

### Requirement: Planned workouts expand to a structured detail view
A planned day SHALL open its detail in place, directly under the week row, today's session or the race-week day that was activated, one day at a time; a second activation SHALL close it. A run day SHALL present its segments together with how the day went when compliance data exists. Non-run days SHALL show their title and descriptive detail. Opening a day SHALL be operable by keyboard.

#### Scenario: Expanding a quality run shows its segments and pace
- **WHEN** the viewer activates today's time-trial day in the week
- **THEN** the day opens under its row with its segments and its status, such as "done: 8.4 km", and no sheet opens

#### Scenario: Expanding a second day collapses the first
- **WHEN** one day is open and the viewer activates a different day
- **THEN** the first closes and only the newly activated day is open

#### Scenario: A non-run day expands without a pace breakdown
- **WHEN** the viewer activates a strength or cross-training day
- **THEN** the sheet shows its title and descriptive detail and no running pace breakdown

#### Scenario: Detail is keyboard operable
- **WHEN** a planned day has focus and the viewer activates it by keyboard
- **THEN** the sheet opens with focus inside it, and Escape closes it

### Requirement: Target pace is a first-class, always-visible field
Today's session SHALL show its target pace (and its zone when defined) as its own field without opening it. Days without a defined target pace SHALL omit the pace rather than show an empty or misleading value.

#### Scenario: Pace is visible without expanding the card
- **WHEN** today's run defines a target pace
- **THEN** the hero (or, in race week and race done, the today row) shows that pace as a distinct field

#### Scenario: Days without a target pace omit the indicator
- **WHEN** today is a strength session or a free day
- **THEN** no pace field is shown

### Requirement: Recent records are surfaced as a feed
The dashboard SHALL render the records feed from `insights.recordsFeed` as a
compact, humanized list (distance, new time, previous time, date), newest
first.

#### Scenario: A fallen record is announced
- **WHEN** `insights.recordsFeed` contains an entry for the 5k
- **THEN** the feed shows a humanized line naming the distance, the new time,
  the previous best, and when it fell

#### Scenario: A quiet period has a calm empty state
- **WHEN** `insights.recordsFeed` is an empty array
- **THEN** the feed area renders a neutral empty state and no error or broken
  layout

### Requirement: Progress trends render as monthly charts
The dashboard SHALL render the efficiency (pace at reference HR) and cadence
(cadence at reference pace) monthly series as two charts built through the chart
engine, carrying labelled axes, the domain policy declared for each metric, and a
rolling-median reference band. Null months SHALL render as gaps, not as zero or
interpolated points. Each point's `inBandMin` sample weight SHALL be encoded in
its mark, with points beneath the declared floor rendering hollow and excluded
from the line.

#### Scenario: Trends render with honest gaps
- **WHEN** `insights.efficiency.monthly` contains null months between valid
  points
- **THEN** the chart shows a visible gap for those months and continuous lines
  only across consecutive valid points

#### Scenario: Hovering reveals the numbers
- **WHEN** the user hovers (or focuses) a month with a valid point
- **THEN** the month and its value (pace or cadence) are shown, consistent
  with the existing chart hover behavior

#### Scenario: The numbers are legible without hovering
- **WHEN** either trend chart renders
- **THEN** its y axis shows tick labels in pace or cadence units and its x axis
  shows month labels

#### Scenario: Confidence is visible
- **WHEN** two months carry `inBandMin` values of 21 and 338
- **THEN** their marks differ in size, and the reader can see which point rests
  on more evidence

### Requirement: Charts state their scale honestly
No chart SHALL scale its y domain to the data's extent alone. Each chart SHALL
declare a domain policy — minimum span, zero-anchor, or forced goal inclusion —
so the rendered amplitude of a change corresponds to its magnitude. Area fills
SHALL be used only where the filled quantity is meaningful (volume, load), and
SHALL NOT be drawn beneath rate or level metrics such as pace, cadence, VO₂ max,
HRV, or predicted time.

#### Scenario: A small VO₂ change looks small
- **WHEN** VO₂ max varies by 3.6 points across the plotted range
- **THEN** the resolved domain spans at least the metric's declared minimum and
  the series does not sweep the full plot height

#### Scenario: Pace carries no area fill
- **WHEN** the average-pace chart renders
- **THEN** the region beneath the pace line is unfilled

### Requirement: Sleep and heart-rate variability are separate charts
Sleep duration and heart-rate variability SHALL NOT share one plotting frame.
Each SHALL render as its own chart with its own labelled axis; the HRV chart
SHALL draw the personal baseline band that makes a nightly reading interpretable.

#### Scenario: Two measures, two frames
- **WHEN** the sleep and HRV surfaces render
- **THEN** each occupies its own chart with its own y axis, and neither shares a
  frame with a second scale

#### Scenario: A nightly HRV reading is interpretable
- **WHEN** the HRV chart renders
- **THEN** the personal baseline band renders behind the series, and a night
  outside the band is visibly outside it

### Requirement: Insight surfaces degrade gracefully when absent
All insight surfaces SHALL render nothing — with no errors and no layout
breakage — when the `insights` block is missing from the data file, keeping
the dashboard fully functional against pre-engine data.

#### Scenario: Pre-engine data file
- **WHEN** the dashboard loads a `garmin-data.js` without an `insights` block
- **THEN** the prediction card, records feed, and progress charts sections
  show none of the new surfaces and the rest of the page behaves exactly as
  before this change

### Requirement: Days carry compliance marks
The dashboard SHALL mark each day that has a compliance row with its status in the plan grammar: done kilometres as a fill inside the plan outline, a missed day as a dashed outline in the faint colour, never red. The status SHALL also be named for assistive technology and in the day's sheet, where a `partial` day SHALL name its reason (distance or intensity).

#### Scenario: A completed day is visibly done
- **WHEN** the data file's `compliance.days` marks a rendered date `done`
- **THEN** that day's bar is filled within its plan outline

#### Scenario: A partial day explains itself
- **WHEN** a rendered date is marked `partial` with reason `intensity`
- **THEN** the day's sheet names intensity as the reason

### Requirement: Block week rows show plan-vs-actual aggregates
The dashboard SHALL show, on each block week row that has compliance data, the
week's actual running volume against its planned km and the sessions completed
against sessions planned, without disturbing the existing row layout for weeks
that have no compliance data.

#### Scenario: A closed week reads at a glance
- **WHEN** `compliance.weeks` carries a closed week with 32.4 actual of 32
  planned km and 4 of 4 runs done
- **THEN** that week's row shows the volume and session aggregates

### Requirement: Compliance surfaces degrade gracefully when absent
All compliance surfaces SHALL render nothing — no errors, no layout breakage,
no placeholder noise — when the `compliance` block is missing from the data
file, keeping the dashboard fully functional against pre-coach-loop data.

#### Scenario: Pre-coach-loop data file
- **WHEN** the dashboard loads a `garmin-data.js` without a `compliance` block
- **THEN** day cards and week rows render exactly as before this change

### Requirement: The dashboard is a multi-page shell with a shared topbar
The dashboard SHALL be served as multiple pages behind clean routes — the
cockpit at `/` and the progress page at `/progress` — each page carrying the
shared topbar: navigation with the current page marked, the theme picker, the
sync pill, and the greeting. Topbar behavior SHALL be implemented once in a
shared module; adding a page SHALL NOT require changes to existing pages.
The previous entry URL SHALL continue to serve the cockpit.

#### Scenario: Navigating between pages
- **WHEN** the viewer activates the Progress link in the cockpit's topbar
- **THEN** the progress page loads with the same topbar, and its navigation
  marks Progress as current

#### Scenario: The old entry URL keeps working
- **WHEN** a client requests the original dashboard file path
- **THEN** the cockpit is served as before

#### Scenario: Sync pill works from any page
- **WHEN** the viewer triggers a sync from the progress page's topbar
- **THEN** the sync starts and the pill reflects its state, identical to
  cockpit behavior

### Requirement: The chosen theme persists across pages and reloads
The viewer's theme choice SHALL persist in browser storage and apply on every
page from first paint. A viewer who has never chosen a theme SHALL get the
default theme.

#### Scenario: Theme survives navigation
- **WHEN** the viewer picks a theme on the cockpit and navigates to `/progress`
- **THEN** the progress page renders in the chosen theme with no flash of the
  default theme

#### Scenario: Theme survives a reload
- **WHEN** the viewer reloads any page after picking a theme
- **THEN** the page renders in the chosen theme

### Requirement: The cockpit renders complete without any API
The cockpit page SHALL render its full content from static files alone, served by the application's own origin. No cockpit surface SHALL require an API response to display, and no cockpit surface SHALL require a request to any third-party origin. API-dependent surfaces belong to non-cockpit pages. (The sync pill enriches with `/api/status` but the page SHALL be complete without it.)

#### Scenario: Cockpit under total API failure
- **WHEN** every `/api/*` route fails while static files serve
- **THEN** the cockpit renders all of its sections with correct data from the static files

#### Scenario: Cockpit with every third-party origin unreachable
- **WHEN** every request to an origin other than the serving origin is aborted
- **THEN** the cockpit renders the season strip, today, readiness, the last run, where you stand, the week, the coach note and recent runs, and the browser console reports no errors

### Requirement: Pages load no third-party origins
Every page SHALL load its scripts, styles, fonts, and any other subresource from
the serving origin only. The client runtime (React), the typefaces, and any
future client library SHALL be vendored into the repository and served by the
application. No page source SHALL contain an absolute `http://` or `https://`
subresource URL.

#### Scenario: The progress page under an origin block
- **WHEN** every non-same-origin request is aborted and `/progress` is loaded
- **THEN** the page renders, and its same-origin archive-API requests still
  succeed

#### Scenario: A reintroduced CDN reference fails at the source
- **WHEN** a page template or stylesheet gains an absolute third-party
  subresource URL
- **THEN** the test suite fails, naming the file and the URL

### Requirement: The vendored React version is pinned and its constraint recorded
The application SHALL pre-populate `window.React` and `window.ReactDOM` from
vendored UMD builds before the dc-runtime boots, so the runtime's CDN fallback
is never taken. The vendored version SHALL be React 18.3.1 — the last release
published as a UMD build — and the reason SHALL be recorded beside the script
tags, because a routine version bump would otherwise leave the page blank.

#### Scenario: The runtime short-circuits its CDN loader
- **WHEN** a page boots with the vendored React scripts present
- **THEN** the dc-runtime detects both globals and issues no request to any CDN

#### Scenario: The dc-runtime remains unmodified
- **WHEN** the vendoring is in place
- **THEN** `support.js` is byte-identical to the generated artifact it ships as

### Requirement: The cockpit is scoped to now
The cockpit SHALL comprise the season strip, the phase hero, today, readiness, the last run, where you stand, the week, the year of training days, the coach note with up to three plan changes, and recent runs with their splits. It SHALL NOT carry the race trajectory, heart-rate zones, sleep, HRV or resting-HR charts, the training-block rail, KPI tiles, weekly volume, the monthly chart grid or the records feed; those render on the progress page.

#### Scenario: Long-game sections are on the progress page, not the cockpit
- **WHEN** the cockpit renders
- **THEN** it contains no trajectory, zone, sleep, HRV, resting-HR, block-rail or KPI section, and those render on `/progress`

#### Scenario: Everything the cockpit keeps behaves as before
- **WHEN** the viewer activates a recent run that carries detail
- **THEN** its splits, zone minutes and heart-rate drift open in place, and activating it again closes them

### Requirement: Heatmap day cells click through to their runs
Heatmap cells for days with recorded distance SHALL resolve their runs on
activation via the archive listing endpoint: exactly one run SHALL navigate
directly to its `/run/<activityId>` page; several SHALL present a minimal
chooser naming each run; an unavailable archive SHALL surface an inline
offline indication without breaking the cell or the page. Zero-distance cells
SHALL remain inert. The cockpit's rendering SHALL remain complete without any
API — no request SHALL be issued before a cell is activated.

#### Scenario: A single-run day navigates directly
- **WHEN** the viewer activates a heatmap cell for a day holding exactly one
  running activity
- **THEN** the browser navigates to that run's page

#### Scenario: A multi-run day offers a chooser
- **WHEN** the viewer activates a cell for a day holding two running
  activities
- **THEN** a chooser names both and activating an entry navigates to that
  run's page

#### Scenario: The cockpit stays static before activation
- **WHEN** the cockpit renders and the viewer hovers heatmap cells without
  activating any
- **THEN** no archive API request is made and the page is complete

#### Scenario: An offline archive degrades at the cell
- **WHEN** the viewer activates a cell while the archive API returns 503
- **THEN** an inline offline indication appears and the heatmap and page
  remain fully functional

### Requirement: The readiness card displays its score and status
The readiness section SHALL render its numeric score and its status label as visible text at every width. The value is the section's headline.

#### Scenario: The score is visible
- **WHEN** the cockpit is rendered at any width and readiness data is present
- **THEN** the readiness score and its status label are rendered as visible, non-zero-sized text

#### Scenario: Absent readiness stays honest
- **WHEN** readiness data is absent
- **THEN** the readiness section is not rendered, and nothing on the page reads NaN, null or undefined

### Requirement: Coach long-form content is summarised, with the whole available in one activation
The cockpit SHALL show the coach's `athleteNote`, or the `headline` when there is none, clamped to two lines, and at most three plan changes, newest first, each one line: the entry's `line`, or else its first sentence. Plan changes dated after today SHALL wait for their day. The full note and every plan change SHALL be one activation away in the sheet. No coach content is removed.

#### Scenario: The cockpit is not dominated by coach text
- **WHEN** the cockpit is rendered at 390px with a long note and a deep log
- **THEN** the note is at most two lines, at most three plan changes show one line each, and the document is at most three viewport heights

#### Scenario: The athlete's own note leads
- **WHEN** the plan carries `coach.athleteNote`
- **THEN** the cockpit shows it, not the headline

#### Scenario: The headline stands in
- **WHEN** the plan carries no `coach.athleteNote`
- **THEN** the cockpit shows the headline

#### Scenario: The full text is one activation away
- **WHEN** the viewer activates "Full note" or "All plan changes (N)"
- **THEN** the sheet presents the complete note as paragraphs, or all N plan changes

### Requirement: Coach prose renders as paragraphs
Coach prose SHALL be rendered as discrete paragraphs rather than as a single unbroken block of text.

#### Scenario: Paragraph structure exists
- **WHEN** a coach note containing multiple entries or separated passages is rendered, at any width
- **THEN** it renders as multiple paragraph elements rather than one continuous text node

### Requirement: The cockpit is composed for a phone
On a phone the cockpit SHALL be one reading order whose first screen, above the tab bar, holds the season strip, today, readiness with its score and the last run's numbers. The whole cockpit SHALL fit in three phone screens in every season phase. From 1100 px the strip SHALL run across the page with the sections in three columns beneath it; between the phone tier and 1100 px, two columns.

#### Scenario: Today is answered first
- **WHEN** the cockpit is opened at 390 × 844 in any season phase
- **THEN** the first screen carries the phase, today, the readiness score and the last run's numbers

#### Scenario: Block weeks stay comparable
- **WHEN** the season strip renders at 390px during a block
- **THEN** the ribbon draws the block's weeks side by side in one strip, so every week is visible at once

#### Scenario: Three screens at most
- **WHEN** the cockpit is opened at 390 × 844
- **THEN** its scroll height is at most three viewport heights

#### Scenario: Wide screens
- **WHEN** the cockpit is opened at 1440 px
- **THEN** the strip spans the page and three columns each carry at least one section, with no horizontal overflow

### Requirement: The cockpit composes itself from the season phase
The cockpit SHALL read the season phase from `seasonOf(data, displayToday)` on every render and SHALL NOT read the plan's `race` directly. The plan's `race` MAY be absent or null and its `block` MAY be empty. The hero SHALL follow the phase: today in the open season and while building, the countdown in race week, the debrief once the race is run.

#### Scenario: No race and no block
- **WHEN** the plan carries `race: null` and an empty `block`
- **THEN** the cockpit renders an open season with every section and no error, and nothing on the page names a race

#### Scenario: A race passed long ago
- **WHEN** the live date is more than 14 days after the plan's race
- **THEN** the cockpit shows the open season, not a negative countdown and not the block's last week

#### Scenario: Building leads with today's session
- **WHEN** the live date falls in a block week before race week
- **THEN** the hero is today's planned session, with its size, target and zone

#### Scenario: Race week takes the hero
- **WHEN** the live date is within the seven days that end on race day
- **THEN** the hero is the countdown with those seven days drawn, today among them, and today is a one-line row beneath it

### Requirement: A season strip heads the cockpit
The cockpit SHALL open with a strip carrying the phase word (Open, Building, Race week, Race done), its facts, and a ribbon of weeks: plan as an outline, done kilometres as a fill, the current week marked now in the accent, races flagged, gate weeks ticked, and the open season ahead dotted. A gate SHALL be a session titled test, TT, time trial or benchmark, and not a pre-test. The countdown SHALL sit on the strip only while building.

#### Scenario: Building shows where you are
- **WHEN** the live date falls in week 2 of a 3-week block ending in a race 11 days away
- **THEN** the strip reads "Building", "Week 2 of 3", the block phase and "11 days", and the ribbon flags the race and ticks the time-trial week

#### Scenario: The open season ahead is drawn
- **WHEN** the cockpit renders in the open phase
- **THEN** the ribbon ends in a dotted line labelled "open"

#### Scenario: An easy day before a test is not a gate
- **WHEN** a session is titled "Easy + Strides · pre-TT"
- **THEN** its week carries no gate tick for it

### Requirement: An open season has no countdown, no goal and no red
Having no goal SHALL read as a normal state. In the open phase the cockpit SHALL show no countdown, no goal value or goal mark, no placeholder dash where a goal would be, and no red anywhere, neither the warning colour nor a red hue.

#### Scenario: Open season
- **WHEN** the cockpit renders in the open phase
- **THEN** no element shows a countdown, the text contains no "goal", and no computed colour on the page is red

### Requirement: Race done is a debrief
For 14 days after the race the hero SHALL be the debrief. A race-day run of at least 90 % of the race distance is the result, shown with its splits against the plan's race pace. Without one, the hero SHALL summarise the block and say what race day was, grading no result. Race day SHALL NOT repeat as the last run.

#### Scenario: A half run in full
- **WHEN** the race was a half marathon and race day holds a 21.2 km run in 1:58:30
- **THEN** the debrief shows 1:58:30, the goal, pace and heart rate, and the kilometre splits against a dashed line named "plan 5:41"

#### Scenario: A PB on race day
- **WHEN** the half marathon's best effort was set on race day
- **THEN** the result carries the PB mark

#### Scenario: A relay leg
- **WHEN** race day holds 5.2 km for a 21.1 km race
- **THEN** the hero is the block summary with "Race day 5.2 km", and no time is graded

### Requirement: Where you stand compares your best, your now and your goal
The cockpit SHALL place, for 5K, 10K, half and marathon on one pace axis, the best effort from `insights.bestEfforts` (minus the plan's `dataExclusions`), the current prediction, and, while building or in race week, the goal on the race's own distance only. The marathon's current value SHALL be a Riegel estimate from the half prediction with exponent 1.06, drawn dashed and labelled "est.". `personalBests` SHALL NOT be read for display.

#### Scenario: The goal sits on its distance
- **WHEN** the race is a half marathon with a goal
- **THEN** only the half row carries the goal flag

#### Scenario: An excluded effort is not a best
- **WHEN** the plan's `dataExclusions` names the activity behind the 5K best effort
- **THEN** the 5K row shows no best from that activity

### Requirement: The week is drawn in the plan grammar
The cockpit SHALL show seven days: the current plan week when it carries days, otherwise the last seven days. Each day SHALL draw its plan as an outline in its intensity zone and its done kilometres as a fill; a missed day SHALL be a dashed outline in the faint colour and never red; today SHALL be marked in the accent. A day with a plan SHALL be a button of at least 44 px that opens the day in place, under it. In race week the week is the hero's and is not repeated.

#### Scenario: A missed run is not an alarm
- **WHEN** a planned run day has passed with no kilometres
- **THEN** its outline is dashed in the faint colour and labelled missed for assistive technology

### Requirement: Any week of the season ribbon can be shown
The week section SHALL show any week of the season ribbon, picked with arrows, on the ribbon itself on a wide screen, or with a slider of the ribbon's weeks on a phone, and SHALL come back to this week in one activation. The week on show SHALL be marked on the ribbon and SHALL name how far it is from this week, its dates and its kilometres.

#### Scenario: Looking ahead
- **WHEN** the athlete presses the next-week arrow
- **THEN** the section reads "Next week" with the week's number, dates and planned kilometres, lists that week's sessions, each opening in place, marks the week on the ribbon and offers "Today" to come back

#### Scenario: The ribbon picks on a wide screen
- **WHEN** a pointer presses or drags along the season ribbon
- **THEN** the week under it is shown

#### Scenario: A slider picks on a phone
- **WHEN** a finger taps or drags along the slider in the week section
- **THEN** the week under it is shown; the slider takes arrow, Home and End keys and names the week for assistive technology, the arrows are at least 44 px, and a tap on the top ribbon still only shows its card

#### Scenario: The ribbon's ends
- **WHEN** the week shown is the ribbon's first or last
- **THEN** the arrow that way is disabled, and in the open season nothing ahead of this week can be picked

#### Scenario: A past week in the open season
- **WHEN** a week before this one is picked in the open season
- **THEN** it is a calendar week, Monday to Sunday, of the runs done, or the block week's plan when it was one

### Requirement: A plan week names its sessions
A plan week SHALL list its days as rows, each naming its session and its size: the kilometres run, else the kilometres or minutes planned.

#### Scenario: The week names its sessions
- **WHEN** the current plan week carries days
- **THEN** each day is a row with its session's title and size, and its plan and done kilometres drawn as a bar on the week's shared scale

### Requirement: Readiness names its ceiling and its doubts
The readiness section SHALL translate the status into the hardest zone it supports (prime Z5, high Z4, moderate Z3, low Z2, poor Z1), drawn as a "ready for" bracket over the zone scale with today's planned zone marked. A night under 3 hours of sleep SHALL be drawn dotted and tagged "suspect". A plan week under 60 % of the median of the plan's previous 8 weeks (the weeks actually run when the plan has none) SHALL read "planned low". A missing measure SHALL be omitted.

#### Scenario: A calibrating watch draws no bracket
- **WHEN** the sync writes `readiness.level` as null because the watch is still calibrating, even with a status of "Low"
- **THEN** the zone scale shows no "ready for" bracket

#### Scenario: Two hours of sleep is doubted, not believed
- **WHEN** last night's sleep reads 2.2 hours
- **THEN** that night is drawn as a dotted outline and the measure carries the "suspect" tag

#### Scenario: A taper is not detraining
- **WHEN** the race week plans 12 km and the plan's previous weeks have a median of 28 km
- **THEN** the load status reads "planned low"

#### Scenario: A return from injury is not detraining
- **WHEN** the plan's return week asks 6.2 km after weeks planned at a median of 13.9 km, and almost nothing was run for five weeks
- **THEN** the load status reads "planned low"

#### Scenario: A watch without resting HR
- **WHEN** readiness carries no resting HR
- **THEN** no resting-HR measure and no stray "bpm" render

### Requirement: The open season measures this week against your usual week
In the open phase the hero SHALL show this week's kilometres against your usual week: the interquartile band of the 26 complete weeks before this one, counted from the first week with a run, or "collecting data" under four such weeks. It SHALL show the days since your last hard run (10 minutes or more in Z4 and Z5) and your last long run (at least the smaller of 10 km and 1.5 times your median run day).

#### Scenario: A new account
- **WHEN** the daily kilometres hold no run in the last 26 complete weeks
- **THEN** this week shows "collecting data" and no usual band

#### Scenario: Days past the last sync are no data
- **WHEN** the live date is 34 days after the last sync and the sync day held a long run
- **THEN** the last long run reads 34 days ago, not nothing

### Requirement: The year of training days stays on the cockpit
The cockpit SHALL draw the last 52 weeks as one cell a day, with the total distance and the number of run days beside it. A run day's shade SHALL be its rank among the athlete's own run days in the window, in quarters, ties sharing the middle of their rank. On a phone it SHALL follow the week, wrapped into stacked bands of weeks that fit the screen, today last, and nothing in it SHALL scroll sideways or clip the day card; on a desk it SHALL run across the page under the columns.

#### Scenario: The year on a desk
- **WHEN** the cockpit renders at 1440 px with `heatmapKm`
- **THEN** a "Last 52 weeks" row spans the page below the three columns, its cells drawn at the width they are shown at, and today's cell wears the accent

#### Scenario: The year on a phone
- **WHEN** the cockpit renders at 390 px
- **THEN** the year follows the week as two bands of half a year, every day on screen without scrolling sideways, and the page stays within three screens

#### Scenario: A day's card on a phone
- **WHEN** a day near either edge of the phone's year is tapped
- **THEN** its card shows whole on the screen, clipped by nothing

#### Scenario: A year of short runs
- **WHEN** an athlete's run days are 2, 3, 4 and 5 km
- **THEN** they take the four shades from lightest to darkest, as 6, 9, 14 and 20 km runs would for another athlete

#### Scenario: Equal runs
- **WHEN** every run day is 4 km
- **THEN** every run day takes the third shade, not the lightest or the darkest

### Requirement: Other sessions colour the year
When the telemetry carries `otherSessions` (strength, bike and other-sport sessions in the window, each `{date, kind, type, min, hr}` with kind `strength`, `cross` or `other`, plus `id` — the archived activity — when the session is one), the year SHALL draw a day with a session and no run flat in the colour of its kind with the most minutes, and SHALL split a day with a run and a session on its diagonal, the run's shade upper left. Shades, distance and run days SHALL come from runs alone.

#### Scenario: A strength day
- **WHEN** a day with no run carries a 59-minute strength session at 116 bpm
- **THEN** its cell is drawn in the strength colour, its card reads "Strength · 59 min · 116 bpm", and pinning it offers no run

#### Scenario: A run and a ride on one day
- **WHEN** a 7 km run day also carries a 45-minute indoor ride
- **THEN** the cell's upper-left half keeps the run's shade, its lower-right half is the bike colour, the whole cell stays one target, and the card lists the run's km, then the ride

#### Scenario: No sessions in the telemetry
- **WHEN** `otherSessions` is absent or empty
- **THEN** the year renders as it did before: run shades only, Distance and Run days, no further counts or swatches

### Requirement: The year counts strength and bike days
Beside the run days the year SHALL count strength days and bike days, each with its swatch, whenever there are any; other sports SHALL get a swatch in the key and no count. A day's card SHALL list each session as its label, minutes and, when known, bpm, and only a run day SHALL offer its runs.

#### Scenario: Two rides and no lifts
- **WHEN** the year holds two indoor rides and no strength session
- **THEN** "Bike 2" stands beside the run days with the bike swatch, and no Strength count is shown

### Requirement: A session day opens its sessions
When the archive is available, a year day with no run whose sessions name their
archived activities SHALL offer "view this day →": one such session opens its
`/activity/<id>` page, several offer a chooser of their pages in the year
section. A run day SHALL keep looking up its runs. A session without an `id`,
and every session when the archive is unavailable, SHALL offer nothing. In an
opened day of the week a session with an `id` SHALL be a link to its page, and
a run-free day of the week holding such a session SHALL open like a run day,
listing its sessions as links and offering no run.

#### Scenario: One session
- **WHEN** a run-free day holds one elliptical session with an id and the
  viewer activates "view this day →"
- **THEN** the browser opens that session's page

#### Scenario: Two sessions
- **WHEN** a run-free day holds two sessions with ids
- **THEN** activating "view this day →" lists both, each linking to its page

#### Scenario: A lift on a run-free day of the week
- **WHEN** the week shows a day with no run and one strength session with an id
- **THEN** that day opens under its name with the session linking to its page
  and no run link

#### Scenario: A run day with a lift
- **WHEN** a day holds a run and a strength session
- **THEN** "view this day →" looks up the day's runs as before

#### Scenario: No id, no link
- **WHEN** a day's only session carries no id
- **THEN** its card offers no "view this day →"

#### Scenario: A lift in the week
- **WHEN** the viewer opens a past day whose strength session has an id
- **THEN** the session's line links to its page

### Requirement: The cockpit's marks answer a pointer, a tap and the keyboard
Every cockpit mark that stands for more than its label SHALL carry a card with what it holds. The card SHALL show on hover and on keyboard focus, SHALL never leave the screen, and SHALL hide when the pointer leaves or the page scrolls.

#### Scenario: What the cards hold
- **WHEN** the viewer points at a ribbon week, a day, a zone, a night, a split, a pace-axis mark or the usual-week bar
- **THEN** the card holds, in turn: the week's dates, km against the plan, phase, race or gate; the day's plan, each run's km, pace and heart rate and its minutes per zone; the zone's name and bpm; the night's value; the split's pace, heart rate and zone; the mark's time, pace and date or source; the usual band and how it is measured

#### Scenario: Hovering a day
- **WHEN** the pointer rests on a day of the week that holds a run
- **THEN** one card names the day, the run's km, pace and heart rate and its minutes in each zone, and the day is highlighted

#### Scenario: A tap is a tap
- **WHEN** a finger taps a mark that is not inside a button
- **THEN** its card shows, and a second tap or a tap elsewhere puts it away
- **AND** a tap on a planned day's bar opens the day in place and shows no card over it

### Requirement: Whatever stands for a run leads to it
A run day's bar SHALL open the run in place, as an opened recent run shows it. When the archive is present, every mark that stands for a run SHALL lead to its page: a PB by the run that set it; an opened run day, the last run, an opened recent run and the race result by their date, looked up only when asked. One run SHALL open; several SHALL be listed in the section that asked. Without an archive nothing SHALL be a link.

#### Scenario: A run day's bar
- **WHEN** the viewer clicks the bar of a past day with a run
- **THEN** the run opens under the week, with its line, splits, minutes per zone and an Open run link, and nothing is fetched

#### Scenario: Open run
- **WHEN** the viewer follows Open run on a day with one run
- **THEN** that run's page opens, and the archive was asked about that day alone

#### Scenario: A PB
- **WHEN** the viewer clicks the 5K PB on Where you stand
- **THEN** the run that set it opens, with no lookup

#### Scenario: A day of two runs
- **WHEN** the viewer opens the race result and race day holds two runs
- **THEN** both are listed under the result, and nothing opens on its own

#### Scenario: No archive
- **WHEN** the instance has no archive
- **THEN** a run day still opens what the page holds, and no PB, day or row offers a link

### Requirement: A click on the year draws no ring
A click or a tap on the year grid SHALL focus it, so its arrow keys work from there, and SHALL draw no focus ring; the keyboard SHALL still draw one.

#### Scenario: Clicking a day
- **WHEN** the viewer clicks a day of the year
- **THEN** its card shows, no ring is drawn, and the arrow keys walk on from that day

### Requirement: A run day's bar shows how hard it was
A day bar SHALL split what was run by the minutes the day's runs spent in each heart-rate zone, easiest at the base (or the left, lying down), on the one intensity ramp; a day without zone minutes SHALL keep one fill in its zone.

#### Scenario: A mixed run
- **WHEN** a day's run spent 5, 20, 10 and 2 minutes in zones 1 to 4
- **THEN** its bar is four stacked fills in z1, z2, z3 and z4, each as tall as its share of the minutes

### Requirement: A day's other sessions sit below the baseline
A day's strength, bike and other-sport sessions SHALL be flat tiles in their kind's colour that never touch a zone fill: under a column bar's baseline, at most two, every column of the week growing alike so the labels stay level; in a plan row where the empty-day tick sat, or after the run marks with a gap. A week without sessions SHALL draw exactly as before.

#### Scenario: The open week
- **WHEN** the last seven days hold a 45-minute ride on a day without a run
- **THEN** that column shows a bike tile under the baseline and the label "45′" in place of the empty-day dash, and every label of the week stays on one line

#### Scenario: A plan-week row
- **WHEN** the plan's rest day carries a 59-minute strength session
- **THEN** its row keeps the title "Rest", shows "59 min", draws a strength tile where the empty-day tick sat, and its label names "Strength 59 min"

#### Scenario: A bike under a run never touches a zone fill
- **WHEN** a day with a run's zone fills also carries a ride
- **THEN** the ride's tile sits below the baseline, or after the run in a row, with a gap from every zone fill

### Requirement: The zone scale states each zone's bpm
When the athlete's zones are known, the zone scale under today SHALL print each zone's heart-rate range under its name, and the ready-for bracket's card SHALL name the top bpm it allows.

#### Scenario: Zones from the watch
- **WHEN** `hrZones` carries five zones with `lo` and `hi`
- **THEN** each zone shows its range ("130–145") under "Z2", at no less than 11 px on a phone
