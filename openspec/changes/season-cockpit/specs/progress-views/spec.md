## ADDED Requirements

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
- **THEN** training load holds weekly volume, the running streak heatmap with its day drill, fitness and fatigue, and heart-rate zones this week
- **AND** fitness holds VO₂ max, pace, cadence, pace at reference HR and cadence at reference pace
- **AND** recovery groups sleep, HRV and resting HR

#### Scenario: Zones and suspect sleep
- **WHEN** the heart-rate zone bars and the sleep chart render
- **THEN** the zone bars wear the z1..z5 intensity ramp
- **AND** a night under 3 hours is tagged suspect, drawn as a dotted outline and left out of the average

#### Scenario: The moved charts keep their behavior
- **WHEN** the progress page renders with `heatmapKm`, `hrZones` and `history.sleep`
- **THEN** the heatmap, zone rows, sleep and HRV cards render, the heatmap's arrow-key navigation
  and run-day drill work as they did on the cockpit, and today's heatmap cell wears the accent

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
- **THEN** the accent marks only the current week, today's heatmap cell and the active scope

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

## MODIFIED Requirements

### Requirement: The relocated long-game sections render on the progress page
The progress page SHALL render the sections moved off the cockpit — weekly
volume; the streak heatmap; fitness/fatigue; heart-rate zones; the chart grid of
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
