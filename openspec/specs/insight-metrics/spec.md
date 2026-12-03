# insight-metrics Specification

## Purpose
Versioned, self-healing derived-metrics engine over the activity archive — per-run best efforts and reference-band aggregates, monthly progress series, outdoor-only records, and a Riegel-vs-Garmin race trajectory — assembled fail-soft into an additive `insights` block in `garmin-data.js`.

## Requirements

### Requirement: Per-run metrics are extracted once and versioned
The sync SHALL compute derived metrics (best efforts and reference-band
aggregates) exactly once per archived run per algorithm version, storing one
`run_metrics` row keyed by the activity id and stamped with the engine's
`METRICS_VERSION`. Changing any algorithm parameter SHALL bump the version, and
rows at a stale version SHALL be recomputed automatically by a subsequent sync
with no manual intervention.

#### Scenario: A new run gains metrics on the next sync
- **WHEN** a run is archived with its detail payload and a sync runs
- **THEN** a `run_metrics` row exists for it at the current `METRICS_VERSION`
  with its best efforts and reference-band aggregates

#### Scenario: A version bump self-heals
- **WHEN** `METRICS_VERSION` is increased and the next sync runs
- **THEN** all rows at the older version are recomputed at the new version
  without any flag, migration step, or data loss in the raw tables

#### Scenario: A run without detail is skipped, not failed
- **WHEN** an archived run has no detail payload yet
- **THEN** no `run_metrics` row is written and the sync succeeds; the row
  appears on a later sync once the detail top-up archives the payload

### Requirement: Best efforts are elapsed-time in-run fastest efforts
For each run with streams, the engine SHALL compute the fastest 1 km, 1 mile,
5 km, 10 km, and half-marathon efforts as the minimum **elapsed** time over any
contiguous window of the run covering the target distance, interpolating window
edges at the exact distance. Distances longer than the run SHALL yield NULL,
never an extrapolated value.

#### Scenario: Fastest 5k inside a longer run
- **WHEN** a 16 km run's streams are processed
- **THEN** `best_5k_s` is the minimum elapsed time over any contiguous ~5000 m
  window, at most marginally above the true value given stream resolution

#### Scenario: A pause counts against the effort
- **WHEN** the fastest candidate window contains a recording pause
- **THEN** the elapsed time includes the paused wall-clock time, so the stored
  effort is race-honest

#### Scenario: Run shorter than the target distance
- **WHEN** a 4 km run is processed
- **THEN** `best_5k_s`, `best_10k_s`, and `best_half_s` are NULL

#### Scenario: Cross-validation against Garmin's own splits
- **WHEN** an archived run carries a Garmin `fastestSplit_*` value for a
  distance
- **THEN** the engine's corresponding best effort agrees within the documented
  tolerance (test-enforced against real archived runs)

### Requirement: Progress series pool stream samples at reference bands
The engine SHALL build monthly progress series by pooling stream samples
across all runs of a month — not by classifying whole runs. Pace at reference
HR SHALL be the time-weighted grade-adjusted pace of samples inside the HR
band (after a warm-up cutoff and above a walking speed floor); cadence at
reference pace SHALL be the time-weighted cadence of samples inside the pace
band. Months with less in-band time than a minimum threshold SHALL yield null
points rather than noisy ones. Treadmill runs SHALL contribute to both pools.

#### Scenario: A month with sufficient in-band data gets a point
- **WHEN** the runs of a month contain at least the threshold of in-band time
- **THEN** the series carries one point for that month computed from the
  pooled time-weighted sums stored per run

#### Scenario: A sparse month yields a gap
- **WHEN** a month's runs contain less than the threshold of in-band time
- **THEN** that month's value is null and no point is fabricated

#### Scenario: Treadmill runs feed the trends
- **WHEN** a treadmill run has samples inside a reference band
- **THEN** those samples contribute to the monthly pools like any outdoor run

### Requirement: Records are outdoor-only and computed as a progression
A record-eligible effort SHALL come from a non-treadmill run that the plan's
`dataExclusions` does not name. A record event SHALL be a record-eligible run
whose best effort at a distance beats the best effort of every earlier
record-eligible run at that distance. The engine SHALL expose all-time and
last-90-days best efforts per distance and a newest-first feed of recent
record events with old and new times.

#### Scenario: A record falls
- **WHEN** a new outdoor run's best 5k beats every earlier outdoor run's best 5k
- **THEN** the records feed gains an entry with the date, distance, previous
  best, and new best, and the all-time table reflects the new best

#### Scenario: A treadmill effort cannot set a record
- **WHEN** a treadmill run produces the fastest 1k ever recorded
- **THEN** the records feed and best-efforts tables are unchanged, while the
  run still contributes to the monthly trend pools

#### Scenario: An excluded effort cannot set a record
- **WHEN** the coach excludes the run holding the fastest 5k ever recorded
- **THEN** the all-time table shows the next-best 5k, and the records feed
  shows the record that the excluded run had hidden

### Requirement: The race trajectory tracks Riegel against Garmin weekly
The engine SHALL produce a weekly series from the first qualifying effort to
the current week: a Riegel half-marathon prediction anchored on the best
outdoor 10 km effort within the trailing 84 days (null when no such effort
exists — never substituted from shorter distances), and Garmin's banked
half-marathon prediction as of that week. Each week with a non-null Riegel
value SHALL carry its anchoring effort's activity id (`anchorId`), so the
dashboard can link the prediction to the run that demonstrated it; weeks with
a null Riegel value SHALL carry no anchor. The existing `predictions.trend`
field SHALL carry a verdict (closing / opening / flat, with a rate) derived
from the recent Riegel trend against the goal.

#### Scenario: A week with a recent 10k effort gets a Riegel point
- **WHEN** an outdoor run in the trailing 84 days contains a 10 km best effort
- **THEN** that week's `riegelSec` is the Riegel projection (exponent 1.06) of
  the fastest such effort

#### Scenario: No recent 10k means an honest gap
- **WHEN** no outdoor 10 km effort exists in a week's trailing 84 days
- **THEN** that week's `riegelSec` is null rather than an estimate from a
  shorter distance

#### Scenario: The anchoring run is identified
- **WHEN** a week's `riegelSec` is non-null
- **THEN** that week carries the `anchorId` of the run holding the anchoring
  10 km effort, and a week with a null `riegelSec` carries no `anchorId`

#### Scenario: The trend placeholder is finally filled
- **WHEN** the sync assembles insights with at least ~4 recent weekly Riegel
  points
- **THEN** `predictions.trend` is a non-empty verdict string reflecting whether
  the gap to the goal is closing, opening, or flat

### Requirement: Garmin predictor history is banked and backfilled
Each sync SHALL upsert today's race predictions into the archive from the
predictor document the sync already fetches. When the predictions table is
empty, the sync SHALL backfill daily predictor history back to the account
start automatically, inside the same fail-soft wrapper, requiring no manual
step. Loss of the history endpoint SHALL degrade to bank-on-sync only.

#### Scenario: A normal sync banks today's prediction
- **WHEN** a sync fetches the race predictor document
- **THEN** a row for today exists in `race_predictions` with the promoted
  times and the raw payload

#### Scenario: First sync after deploy backfills history
- **WHEN** a sync runs and `race_predictions` is empty
- **THEN** daily predictor history is backfilled to the account start and the
  trajectory's Garmin line covers past weeks

#### Scenario: Backfill failure does not break the sync
- **WHEN** the history endpoint fails or disappears
- **THEN** the sync completes normally, today's row is still banked when
  available, and the Garmin line simply starts where data exists

### Requirement: Metrics are fail-soft and never block telemetry
All metrics work (extraction, banking, assembly) SHALL run inside the sync's
fail-soft pattern: any failure is a logged warning, the sync exit code is
unaffected, and `garmin-data.js` is still written with all pre-existing keys.
A failed insights assembly SHALL omit the `insights` block entirely rather
than emit a partial one.

#### Scenario: Engine failure leaves telemetry intact
- **WHEN** the metrics step raises on a corrupt stream or locked database
- **THEN** `garmin-data.js` is written with all existing keys, the sync exits
  zero, and a warning is logged

#### Scenario: No partial insights block
- **WHEN** series assembly fails midway
- **THEN** the emitted `garmin-data.js` has no `insights` key at all

### Requirement: Insights surface additively in the data contract
The sync SHALL emit the assembled metrics as one additive `insights` block in
`garmin-data.js` (efficiency and cadence monthly series with their reference
bands, best efforts, records feed, weekly trajectory with the goal, and the
metrics version), leaving every existing key untouched. Data validation SHALL
treat the block as optional but SHALL shape-check it when present.

#### Scenario: A successful sync emits the block
- **WHEN** a sync completes with a populated archive
- **THEN** `garmin-data.js` contains an `insights` block with efficiency,
  cadence, bestEfforts, recordsFeed, trajectory, and metricsVersion, and all
  previously existing keys are byte-for-byte semantically unchanged

#### Scenario: A pre-engine data file stays valid
- **WHEN** validation runs against a `garmin-data.js` without `insights`
- **THEN** validation passes

#### Scenario: A malformed block is caught
- **WHEN** validation runs against a file whose `insights` block is missing
  required members or has wrong types
- **THEN** validation fails naming the offending member

### Requirement: Metrics coverage is verifiable
The archive verification mode SHALL report metrics coverage (runs with detail
vs `run_metrics` rows at the current version), predictor-history bounds, and
assembled series extents, and SHALL exit non-zero when coverage regresses.

#### Scenario: Healthy coverage report
- **WHEN** verification runs after a completed sync
- **THEN** it reports run-metrics coverage equal to detail coverage, the
  `race_predictions` date bounds, and the series' month/week counts

#### Scenario: A coverage regression is caught
- **WHEN** `run_metrics` rows remain at a stale version after a completed sync
- **THEN** verification exits non-zero naming the regression

### Requirement: Best efforts are sliced by calendar year
The engine SHALL emit per-calendar-year best-effort tables into the `insights`
block (`bestEfforts.byYear`) for the same distances as the existing tables,
applying the same outdoor-only records policy in the same single place, and
carrying each effort's activity id and date so the dashboard can link a record
to its run.

#### Scenario: Each year with qualifying runs gets a table
- **WHEN** the archive holds outdoor runs with metrics in 2024, 2025, and 2026
- **THEN** `bestEfforts.byYear` carries one table per year, each entry with
  the effort time, its date, and its activity id

#### Scenario: Treadmill efforts do not enter year tables
- **WHEN** a treadmill run holds the fastest 1 km of a year
- **THEN** that year's 1 km entry reflects the fastest outdoor effort instead

#### Scenario: A distance never covered in a year is null
- **WHEN** a year contains no run covering a distance (e.g. no half-marathon
  effort in 2024)
- **THEN** that year's entry for the distance is null, never extrapolated

### Requirement: Year-over-year monthly aggregates are emitted
The engine SHALL emit `insights.yoy`: for each calendar year in the archive,
monthly running totals over promoted columns — distance, run count, and
average pace — derived at sync time. Months with no runs SHALL carry zero
count/distance and a null pace. The series SHALL cover only months up to the
sync date.

#### Scenario: Aggregates match the archive
- **WHEN** the engine assembles `insights.yoy`
- **THEN** each month's distance and run count equal the archive's sums over
  running activities for that month

#### Scenario: An empty month is honest
- **WHEN** a month within a covered year has no runs
- **THEN** that month carries zero distance, zero count, and a null pace

### Requirement: The new insight members are validated like the rest of the block
Data validation SHALL shape-check `bestEfforts.byYear`, `yoy`, and the
trajectory's per-week `anchorId` when present, and data files written before
these members existed SHALL remain valid.

#### Scenario: A malformed byYear member is caught
- **WHEN** validation runs against an `insights` block whose `byYear` has a
  wrong type or missing fields
- **THEN** validation fails naming the offending member

#### Scenario: A malformed anchorId is caught
- **WHEN** validation runs against a trajectory whose `anchorId` is present
  with a non-numeric type
- **THEN** validation fails naming the offending member

#### Scenario: A pre-3a insights block stays valid
- **WHEN** validation runs against an `insights` block without `byYear`/`yoy`
  or without `anchorId` on trajectory weeks
- **THEN** validation passes

### Requirement: Per-run in-band display values are stored columns
The engine SHALL compute and store, in each run's `run_metrics` row, the run's
own reference-band display values: pace at reference HR
(`refhr_pace_s_per_km`, from the run's in-band time over its in-band distance)
and cadence at reference pace (`refpace_cadence_spm`, from the run's
time-weighted in-band cadence). A run with no in-band distance or time SHALL
store NULL for the respective value, never zero or an extrapolation. These
columns SHALL be introduced with a `METRICS_VERSION` bump so the existing
self-heal recomputes every row with no manual step.

#### Scenario: A run with in-band samples stores its own values
- **WHEN** a run with samples inside the HR band is extracted at the new
  version
- **THEN** its row stores the run's in-band pace consistent with its stored
  time and distance aggregates

#### Scenario: A run outside the bands stays honest
- **WHEN** a run with zero in-band time is extracted
- **THEN** its per-run display values are NULL and its aggregate columns are
  zero, so a consumer can distinguish "no evidence" from "slow"

#### Scenario: The bump self-heals existing rows
- **WHEN** the first sync runs after deploying the new version
- **THEN** every `run_metrics` row is recomputed at the new version carrying
  the new columns, with no flag or migration step

### Requirement: The coach's data exclusions are honoured wherever a record is read
The archive SHALL define record eligibility in one place, and every reader of records SHALL use it: the best-effort tables, the records feed, the trajectory anchors, the block lens's records, and the briefing's best-10k fitness. The next-best effort SHALL take an excluded run's place. An excluded run SHALL keep its archive and `run_metrics` rows and stay on `/archive`. Both producers SHALL get this from the one shared coach pass.

#### Scenario: The excluded run appears nowhere in insights
- **WHEN** a sync runs against a plan that excludes the run holding the
  all-time 5k and 10k
- **THEN** the `insights` block names that run nowhere, and every best-effort
  table, the records feed and the trajectory anchors show the next-best efforts

#### Scenario: An excluded run never anchors
- **WHEN** the coach excludes the run holding the fastest 10 km effort in a
  week's trailing window
- **THEN** that week anchors on the next-best 10 km effort in the window, or
  has a null Riegel value when there is none

#### Scenario: The briefing reads the same trusted efforts
- **WHEN** the briefing renders after a sync that excluded the fastest 10k
- **THEN** its Block report records, its best efforts and its plan-staleness
  pace all come from the next-best efforts

### Requirement: The exclusion list is mirrored and its changes take effect everywhere
Every sync that reads the plan SHALL mirror its `dataExclusions` into the archive, replacing the previous list. A night on which the plan cannot be read SHALL keep the last list. A change to the list SHALL re-derive every block lens document once, frozen past blocks included, and an unchanged list SHALL leave frozen blocks frozen.

#### Scenario: A frozen past block re-derives
- **WHEN** the coach excludes a run that set a record inside a completed,
  frozen block
- **THEN** the next sync re-derives that block's document without the run, and
  a later sync with an unchanged list leaves it frozen again

#### Scenario: Removing an exclusion restores the record
- **WHEN** the coach removes an entry from `dataExclusions`
- **THEN** the next sync counts that run again wherever it holds a record

#### Scenario: An unreadable plan keeps the last list
- **WHEN** the plan fails to load on a night after it excluded a run
- **THEN** the insights assembled that night still leave the run out

### Requirement: The trajectory goal is the plan's or none
`trajectory.goalSec` SHALL be the goal parsed from the plan's `race.goalTime`. When the plan has no race, has no readable goal, or cannot be read, `goalSec` SHALL be null and the weekly Riegel series SHALL still be emitted. The engine SHALL NOT substitute a constant goal.

#### Scenario: No goal, no goal line
- **WHEN** the plan has no race, or its `goalTime` does not parse
- **THEN** `trajectory.goalSec` is null and the weekly Riegel series is still
  emitted

#### Scenario: Validation accepts a null goal
- **WHEN** `validate_data.py` checks an `insights` block whose
  `trajectory.goalSec` is null
- **THEN** validation passes, while a non-numeric, non-null goal still fails
