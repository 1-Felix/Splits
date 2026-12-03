# progress-views Specification

## Purpose
The long-game page of the dashboard: `/progress` renders the records wall, year-over-year comparison, and the relocated trend sections static-first, with archive-API drill-downs as the only network-dependent interaction.

## Requirements

### Requirement: A dedicated progress page exists at /progress
The dashboard SHALL serve a progress page at `/progress` as its own component
page, carrying the shared topbar (navigation, theme picker, sync pill) and the
active theme, and reflowing responsively at the established breakpoints
(desktop / tablet / phone).

#### Scenario: The page serves and matches the shell
- **WHEN** a viewer navigates to `/progress`
- **THEN** the page renders with the shared topbar, the viewer's persisted
  theme, and the navigation marking Progress as the current page

#### Scenario: The page reflows at the standard breakpoints
- **WHEN** the page renders at 1200, 768, and 390 px widths
- **THEN** the layout reflows per the responsive rules with no horizontal
  overflow

### Requirement: Records wall renders all-time, last-90-days, and by-year best efforts
The progress page SHALL render a records wall from the static `insights`
block: best efforts (1 km, 1 mile, 5 km, 10 km, half-marathon) for all-time,
the last 90 days, and each calendar year, each record showing its time and
date. The wall SHALL render entirely from static data — no API request is
required to display it.

#### Scenario: The wall renders without the archive API
- **WHEN** the progress page loads while the archive API is unavailable
- **THEN** the records wall renders fully from the `insights` block

#### Scenario: Distances without a qualifying effort stay honest
- **WHEN** a year or window has no qualifying effort at a distance
- **THEN** that cell renders an explicit empty state, never a fabricated or
  extrapolated time

### Requirement: Records click through to the run they fell in
Each record on the wall SHALL link to the run it was set in. Activating a record
SHALL navigate to that run's page (`/run/<activityId>`), where the run's streams,
splits, records, and plan comparison are presented in full. The inline
drill-down presentation is retired from the records wall.

#### Scenario: Opening a record's run
- **WHEN** the viewer activates a record whose run is only in the archive (not
  among the recent runs)
- **THEN** the browser navigates to that run's page and the run detail renders

#### Scenario: Click-through degrades honestly when the archive is offline
- **WHEN** the viewer activates a record while the archive API returns 503
- **THEN** the run page renders its chrome with an "archive offline" indication,
  and the progress page they left remains functional on return

### Requirement: Year-over-year comparison renders per-year monthly aggregates
The progress page SHALL render a year-over-year view from `insights.yoy`
comparing calendar years side by side on monthly distance, run count, and
average pace. Months without runs SHALL render as gaps or zeros per their
meaning (no runs = zero distance, no pace), and the current year SHALL show
only elapsed months.

#### Scenario: Years compare side by side
- **WHEN** the data file carries `insights.yoy` with multiple years
- **THEN** the view renders each year's monthly series in one comparable
  visualization, hover/focus revealing month values per the existing chart
  interaction pattern

#### Scenario: The current partial year stays honest
- **WHEN** the current year has months that have not yet occurred
- **THEN** those months render as not-yet rather than as zero-performance

### Requirement: The relocated long-game sections render on the progress page
The progress page SHALL render the sections moved off the cockpit — weekly
volume; fitness/fatigue; heart-rate zones; the chart grid of
VO₂ max, average pace, cadence, pace at reference HR, and cadence at reference
pace; sleep, HRV and resting HR; the race trajectory while a race is set; and
the records feed — with their established behavior preserved: chart
hover/crosshair interaction, keyboard navigation, and graceful absence when
their data keys are missing.

#### Scenario: Moved sections keep their behavior
- **WHEN** the progress page renders with a full data file
- **THEN** the relocated sections render with working hover cards and keyboard
  chart navigation, as they did on the single-page dashboard

#### Scenario: Missing insight data degrades as before
- **WHEN** the data file has no `insights` block
- **THEN** the insight-fed sections render nothing, without errors or layout
  breakage, and the remaining sections render normally

### Requirement: The progress page is static-first
The progress page SHALL render all of its views from static data files alone;
the archive API SHALL be required only for drill-down interactions — record
click-throughs and chart evidence panels. API unavailability MUST NOT blank
any statically-renderable content.

#### Scenario: Full render with the API down
- **WHEN** the progress page loads while archive endpoints return 503
- **THEN** the records wall, year-over-year view, and all relocated sections
  render fully; only drill-down interactions surface the offline state

#### Scenario: A drill against a down API degrades inside its panel
- **WHEN** the viewer drills a chart point while archive endpoints return 503
- **THEN** the panel shows the honest offline state with a retry, and every
  chart and section of the page remains fully usable

### Requirement: Progress charts offer scope controls where the data supports them
Each trend chart on the progress page SHALL offer a scope control that
re-derives its domain over the selected tail of its series, so a deviation
invisible across the full range becomes visible across a shorter one. A scope
option SHALL be offered only where the underlying series carries enough points to
honour it, and each chart SHALL state its actual span alongside its title.

#### Scenario: Narrowing the scope resolves a deviation
- **WHEN** the user selects a six-month scope on a thirty-month series
- **THEN** the chart re-derives its domain and its axes over the last six months
  only, and the subtitle states that span

#### Scenario: A chip is never offered beyond the data
- **WHEN** a series carries fewer points than a scope option requires
- **THEN** that option is not offered, and no chart implies a range it cannot
  render

### Requirement: Year-over-year bars share one domain
The year-over-year comparison SHALL plot every year against a single shared y
domain anchored at zero, so bar heights are comparable across years.

#### Scenario: Years are visually comparable
- **WHEN** the year-over-year chart renders three years of monthly volume
- **THEN** all years share one zero-anchored y domain, and a month's bar height
  is comparable to the same month in another year

### Requirement: Timeline charts carry annotations
Where a chart plots a timeline, it SHALL mark the events already present in the
data file — race day, and the dates on which records fell (`insights.recordsFeed`)
— as annotations that name what happened. Annotation flags SHALL be placed
without overlapping one another.

#### Scenario: A record is marked where it fell
- **WHEN** a timeline chart spans a date in `insights.recordsFeed`
- **THEN** an annotation marks that date and names the distance whose record fell

#### Scenario: Crowded annotations do not collide
- **WHEN** several annotations fall close together on the x axis
- **THEN** they are placed in separate lanes and remain individually legible

### Requirement: Aggregate progress charts drill to their evidence
The progress page's pooled monthly charts SHALL drill to the contribution
panel defined by the chart-drill capability — pace at reference HR and
cadence at reference pace — fed by the archive run-metrics endpoint for the
pinned month. The year-over-year monthly bars SHALL drill to the same panel
shell listing every run of the pinned month (fed by the existing listing
endpoint's date-range filter), without a didn't-count section — volume counts
every run. Panels SHALL render beneath their chart, one open at a time, with
focus moving into the panel on open and returning to the chart on close.

#### Scenario: A pooled month drills to its contribution split
- **WHEN** the viewer drills a pinned month on the pace-at-reference-HR chart
- **THEN** a panel opens beneath the chart showing that month's contributing
  runs (in-band minutes, per-run in-band pace, share) and its didn't-count
  disclosure, each run linking to its `/run/<activityId>` page

#### Scenario: A YoY month drills to all of its runs
- **WHEN** the viewer drills a pinned month on the year-over-year bars
- **THEN** the panel lists every running activity of that month and year with
  date, name, and distance — no didn't-count section — each linking to its run
  page

#### Scenario: Focus is managed across open and close
- **WHEN** the viewer drills a point via keyboard and then presses Escape
- **THEN** focus moves into the panel on open and returns to the chart with
  the pin intact on close

### Requirement: /progress hosts The Block section static-first
The `/progress` page SHALL include the "The Block" section (defined in the
`block-lens` capability) rendered static-first from `blockLens` in
`garmin-data.js`, with the archive API used only for past-block drill and the
block comparison's full documents. Absence of `blockLens` SHALL leave the rest
of `/progress` unaffected.

#### Scenario: Section present with a current block
- **WHEN** `/progress` loads and `blockLens.current` exists
- **THEN** The Block section renders between page load and any network activity, from static data alone

#### Scenario: Section absent without a lens
- **WHEN** `garmin-data.js` has no `blockLens`
- **THEN** `/progress` renders its existing sections with no Block section and no errors

### Requirement: Every record in the wall is reachable on a phone
Every cell of the records wall SHALL be reachable at phone widths.

Where the wall's grid cannot fit, it SHALL be re-composed — one unit per distance, with the by-year detail behind a disclosure — rather than clipped inside a scroller that hides most of it without saying so.

#### Scenario: No record is unreachable
- **WHEN** the records wall is rendered at 390px
- **THEN** every record it carries is reachable, and no record is hidden behind an undisclosed horizontal scroll

#### Scenario: Records remain navigable
- **WHEN** the viewer activates a record at 390px
- **THEN** the run it was set in opens, as it does on desktop

### Requirement: The training block's week rows fit their frame
A training-block week row SHALL contain its own content at every width, both collapsed and expanded.

#### Scenario: The block does not overflow the page
- **WHEN** the progress page is rendered at 360px and 390px, with a week collapsed and with a week expanded
- **THEN** the document does not scroll horizontally, and each week row's content stays within the row

#### Scenario: An expanded day keeps its result
- **WHEN** a training-block week is expanded at 390px
- **THEN** each day's planned workout, its actual result and its link to the run are all within the viewport

### Requirement: Per-day plan detail opens where it can be read
A training-block week's per-day detail SHALL open within the viewport below the phone breakpoint.

#### Scenario: Detail is not opened below the fold
- **WHEN** the viewer opens a week's detail at 390px
- **THEN** the detail's first row is within the viewport

### Requirement: The block's day marks are readable without a pointer
Per-day compliance marks SHALL convey which day they refer to, and their meaning, without requiring a hover.

The marks SHALL also be exposed to assistive technology rather than hidden from it.

#### Scenario: A mark identifies its day
- **WHEN** the week rows are read at 390px
- **THEN** each day mark's weekday is visible, and its status is available to a screen reader through the row's accessible name

### Requirement: Progress charts open at a scope a phone can read
A chart offering scope controls SHALL open at a scope whose point spacing is usable at the current width.

The widest scope SHALL remain available, and an explicit choice by the viewer SHALL be respected.

#### Scenario: The default scope suits the width
- **WHEN** a scoped chart is first rendered at 390px
- **THEN** it opens at a scope whose points are spaced widely enough to be individually inspectable, with the full-history scope still one activation away

### Requirement: The progress page reads the season, never the raw race
The progress page SHALL decide whether a goal race is in play from `seasonOf(data, today)`
(`season.js`), evaluated against the viewer's live date. No progress code SHALL read `D.race`
directly. An open season (no race, or the last one more than the debrief window ago) is a normal
state: no goal rule, no "vs goal" reading, no countdown and no empty card take its place.

#### Scenario: No race, no goal anywhere
- **WHEN** the plan's `race` is null and its `block` is empty
- **THEN** the page renders without errors, the pace chart carries no goal rule, no hover reading
  says "vs goal", no text reads NaN, null or undefined, and no Block section renders

#### Scenario: A race brings its goal rule
- **WHEN** the season has a race with a goal pace
- **THEN** the pace chart draws the goal rule at that pace and its hover readings state the gap to it

#### Scenario: A past race stays a fact on the timeline
- **WHEN** the season is open because the last race ended
- **THEN** that race still marks its day on the pace chart, as a record does

### Requirement: The race trajectory lives on the progress page while a race is set
The progress page SHALL render the half-marathon trajectory (demonstrated vs the watch's model,
with the gap between them) as its first section only while the season has a race AND
`insights.trajectory` holds at least two weeks with a demonstrated value. Otherwise the section
SHALL be absent: no heading, no empty card. A trajectory whose `goalSec` is null SHALL render its
two projections without a goal rule and without "vs goal" readings.

#### Scenario: Open season hides the trajectory
- **WHEN** the season is open and `insights.trajectory` has weeks
- **THEN** no trajectory card and no Race heading render

#### Scenario: A trajectory without a goal
- **WHEN** a race is set and `insights.trajectory.goalSec` is null
- **THEN** the trajectory renders both lines and no goal rule or goal words

### Requirement: The cockpit's long-range charts render on the progress page
The progress page SHALL render the charts the cockpit gives up (season-cockpit D4), in the order
race trajectory, the block, training load, fitness, recovery, records, year over year. Each card
SHALL hide when its data key is absent.

#### Scenario: The sections and what they hold
- **WHEN** the progress page renders with full data
- **THEN** training load holds weekly volume, fitness and fatigue, and heart-rate zones this week
- **AND** fitness holds VO₂ max, pace, cadence, pace at reference HR and cadence at reference pace
- **AND** recovery groups sleep, HRV and resting HR

#### Scenario: Zones and suspect sleep
- **WHEN** the heart-rate zone bars and the sleep chart render
- **THEN** the zone bars wear the z1..z5 intensity ramp
- **AND** a night under 3 hours is tagged suspect, drawn as a dotted outline and left out of the average

#### Scenario: The moved charts keep their behavior
- **WHEN** the progress page renders with `hrZones` and `history.sleep`
- **THEN** the zone rows, sleep and HRV cards render as they did on the cockpit

#### Scenario: A suspect night is named, not averaged
- **WHEN** one of fourteen nights reads 2.2 hours
- **THEN** the sleep card says "1 suspect", the night's reading is tagged suspect, and the average
  is computed over the other thirteen nights

### Requirement: A thin series shows a collecting state on the progress page
VO₂ max, cadence, pace at reference HR and cadence at reference pace SHALL render the chart
engine's collecting state below their policy's `minPoints`. While collecting, the card SHALL keep
the latest reading as its headline but drop the trend delta and the reference-band text, and a
scope control SHALL be offered only while the full series can draw.

#### Scenario: Three flat months collect instead of drawing
- **WHEN** VO₂ max holds three monthly values
- **THEN** the card shows "Collecting data" with three of four marks filled, no line and no delta

### Requirement: Records wear the record mark and have one source
The records wall and the records feed SHALL read only `insights.bestEfforts` and
`insights.recordsFeed`, with no client-side filtering, and SHALL NOT read `personalBests`. The
all-time column, the feed's distance marks and the block's record count SHALL use the `record`
token (falling back to ink while a theme lacks it); no other mark uses it.

#### Scenario: One source of bests
- **WHEN** `personalBests.half` disagrees with `insights.bestEfforts.allTime.half`
- **THEN** the wall shows the `insights.bestEfforts` value

### Requirement: The progress page speaks the season grammar
The progress page SHALL follow the shared grammar: outline is the plan and fill is what was done;
the accent marks only now; no good/warn colour judges a number; labels are sentence case; monospace
appears only in tables. Page CSS SHALL live in the page's `<helmet>` and read tokens through
`var(--token, fallback)`.

#### Scenario: Block days and weeks
- **WHEN** the block renders
- **THEN** a done day is an outline box filled on the z1..z5 ramp by its planned load, untracked work is dotted and a rest day is a flat mark
- **AND** the phase strip's weeks are outlines filled to the share of planned km that was run

#### Scenario: Where the accent appears
- **WHEN** the progress page renders
- **THEN** the accent marks only the current week and the active scope

#### Scenario: A missed day is not an alarm
- **WHEN** a block week holds missed days
- **THEN** each missed day is a dashed outline in the faint ink, and nothing on the row is red

### Requirement: A live block opens on the weeks around now
A live block with more than eight weeks SHALL list the three weeks before the current one, the
current week and the two after it, with one control that lists every week and back. A week opened
from the phase strip SHALL always be listed.

#### Scenario: A 40-week block fits a screen
- **WHEN** the current block has 40 weeks and today is in week 20
- **THEN** weeks 17 to 22 are listed with an "All 40 weeks" control below them
