# coach-loop Specification

## Purpose
Deterministic plan-compliance loop between the coach-owned training plan and the activity archive: fail-soft plan ingestion, append-only plan snapshots, coarse reasoned scoring, an independent `compliance` block in the data contract, a nightly coach briefing, and a `/coach` ritual with a validated write contract.

## Requirements

### Requirement: The sync reads the coach-owned plan fail-soft
The sync SHALL obtain the plan as JSON by running a short-lived node child
process that imports the live `plan-data.js` and prints `planData`, invoked
with a kill-timeout and a minimal environment allow-list. Any failure — nonzero
exit, timeout, or unparseable output — SHALL skip the compliance and briefing
steps for that sync with a warning, and SHALL NOT affect `garmin-data.js`
generation or any other sync step.

#### Scenario: A valid plan is ingested
- **WHEN** the nightly sync runs against a well-formed `plan-data.js`
- **THEN** the plan is available to the compliance step as parsed JSON matching
  the file's `planData` export

#### Scenario: A broken plan cannot break the sync
- **WHEN** the plan file throws on import, loops forever, or prints garbage
- **THEN** the sync logs a warning, emits `garmin-data.js` without a
  `compliance` block, and exits successfully

### Requirement: Plan snapshots are banked append-only and content-deduped
The sync SHALL store a snapshot of the plan (raw-text SHA-256, first-seen
date, and the dumped JSON) in a `plan_snapshots` table, inserting a new row
only when the hash is unseen. Compliance rows SHALL reference the snapshot
current at their scoring time, and no later plan edit SHALL change which
snapshot an already-scored day references.

#### Scenario: An unchanged plan adds no rows
- **WHEN** two consecutive syncs run against a byte-identical plan
- **THEN** `plan_snapshots` gains exactly one row across both syncs

#### Scenario: A plan edit cannot rewrite scored history
- **WHEN** a day is scored against snapshot A and the plan is edited afterwards
- **THEN** subsequent syncs bank snapshot B for new scoring while the already-
  scored day still references snapshot A

### Requirement: Actual activities are matched to planned days from plan intent
The compliance engine SHALL match archived activities to planned days per
scored week: same date and kind first (the largest-distance actual takes a
contested slot). A hybrid day — a cross or strength day carrying planned
running km — SHALL be scored on its run component, with same-day activities
of the day's own kind absorbed silently. At week close, missed run slots
SHALL be paired with same-week leftover runs globally by date proximity
(ties: earlier actual, then earlier planned day) and marked `swapped`, scored
against the planned day's targets; a run under half the slot's planned km
SHALL never pair. Remaining actual runs SHALL be `unplanned` (leftover
non-run activities are not reported); planned days past their date without a
match SHALL be `missed` (provisional until week close); future days SHALL be
`pending`. Session intent (kind, load, zone, km) SHALL always come from the
plan snapshot, never derived from the activity.

#### Scenario: A hybrid day is scored on its run component
- **WHEN** a "Spin + Easy Run" cross day with 4 planned km matches a 3.9 km
  run and a same-day indoor-cycling activity
- **THEN** the day scores `done` against the run, and the cycling activity is
  absorbed without producing an unplanned row

#### Scenario: A same-day run is matched
- **WHEN** a 16 km run is archived on a date whose snapshot plans a 16 km long run
- **THEN** the day's compliance row is `done`, carrying planned and actual values

#### Scenario: A day swap is recognized at week close
- **WHEN** a week closes with Friday's planned threshold unrun and an unplanned
  quality run archived on Saturday
- **THEN** Friday's row becomes `swapped`, scored against Friday's targets, and
  Saturday's run is consumed by the swap

#### Scenario: An extra run is unplanned, a skipped day is missed
- **WHEN** a week closes containing one run with no planned counterpart and one
  planned run-day with no activity at all
- **THEN** the former is reported `unplanned` and the latter `missed`

### Requirement: Scoring is coarse, reasoned, and leaves judgment to the coach
Matched runs SHALL be scored from structured plan fields only: distance ratio
≥ 85% of planned km with consistent intensity → `done`; ratio ≥ 50% or
inconsistent intensity → `partial` with a machine-readable reason (`distance`
or `intensity`); ratio < 50% → `missed`. Intensity SHALL be checked only for
Easy/Moderate-intent runs (average HR above 85% of max HR → inconsistent);
Hard-intent runs SHALL be scored on distance alone. Strength and cross days
SHALL be `done` on presence of a matching activity and `missed` on absence,
never `partial`.

#### Scenario: A properly easy run is done
- **WHEN** a planned 5 km Easy run matches a 5.1 km actual at 74% of max HR
- **THEN** the row scores `done`

#### Scenario: An easy day run too hard is flagged, not judged
- **WHEN** a planned Easy run matches an actual at 88% of max HR
- **THEN** the row scores `partial` with reason `intensity`, and the briefing
  presents the flag alongside temperature and drift for the coach to judge

#### Scenario: Quality sessions are not rep-policed
- **WHEN** a planned Hard 8 km threshold session matches an 8 km actual run
  entirely in Z5
- **THEN** the row scores `done` — intensity is not evaluated for Hard intent

### Requirement: Compliance is versioned and recomputable against original snapshots
Compliance rows SHALL carry a `compliance_version`. Each sync SHALL recompute
the open week and the most recently closed week idempotently; older weeks
SHALL be recomputed only when the version bumps, and any recomputation SHALL
score each day against the snapshot it originally referenced.

#### Scenario: Nightly recomputation is idempotent
- **WHEN** the sync runs twice with no new activities and no plan change
- **THEN** the compliance rows are unchanged after the second run

#### Scenario: A version bump preserves historical intent
- **WHEN** `compliance_version` is increased and the next sync runs
- **THEN** all rows are rescored using each day's originally-referenced
  snapshot, not the current plan

### Requirement: The data contract gains an independent compliance block
`garmin-data.js` SHALL gain a top-level `compliance` block — version, per-day
rows (date, planned kind/km/load/title, status, reason, actual km/pace/HR when
matched) and per-week aggregates (planned vs actual km, runs done/planned)
covering the plan block's range up to today — emitted all-or-nothing in a fail
domain independent of `insights`: a plan failure SHALL drop `compliance` while
`insights` survives, and an archive/metrics failure SHALL drop `insights`
while `compliance` survives. `validate_data.py` SHALL validate the block's
shape when present.

#### Scenario: Fail domains are independent
- **WHEN** the metrics engine raises while the plan ingests cleanly
- **THEN** the emitted file carries `compliance` without `insights`, and both
  the sync and contract validation succeed

### Requirement: A coach briefing is generated deterministically every sync
After `garmin-data.js` is written, the sync SHALL render `coach-briefing.md`
into the data directory via temp-file-and-rename, from already-computed inputs
in a fixed section order: days-to-race and current-week arithmetic; per-day
plan-vs-actual for the closing and open weeks (with temperature and drift
alongside intensity flags); records and best efforts; the trajectory triple
(Riegel vs Garmin vs goal) with closing rate; efficiency and cadence tails
with sample-size caveats; today's readiness; the coach-log tail; and profile
constants. Briefing failure SHALL NOT affect `garmin-data.js` or the sync's
exit status.

#### Scenario: The briefing contains the ritual's inputs
- **WHEN** a sync completes with archive, metrics, and plan all healthy
- **THEN** `coach-briefing.md` exists with every fixed section populated from
  the same numbers the contract file carries

#### Scenario: Briefing failure is invisible to the dashboard
- **WHEN** briefing rendering raises after `garmin-data.js` was written
- **THEN** the contract file is untouched and the sync exits successfully with
  a warning

### Requirement: The briefing carries staleness notes and integrity warnings
The briefing SHALL include plan-staleness notes — quality-session pace targets
parsed defensively from the plan's pace strings and compared against
fitness-implied paces (best rolling-12-week 10k effort for threshold intent,
the race goal pace for goal-pace intent), with unparseable strings skipped
silently — and plan-integrity warnings for `days: null` on future weeks and
week-header km that disagree with the week's day sum.

#### Scenario: A stale threshold target is noted
- **WHEN** the plan's threshold target is slower than the fitness-implied
  threshold pace by more than the tolerance
- **THEN** the briefing carries a staleness note naming the session, the
  target, and the implied pace

#### Scenario: An undetailed future week is a warning
- **WHEN** a future week in the current snapshot has `days: null`
- **THEN** the briefing carries a plan-integrity warning naming that week

### Requirement: The /coach skill enforces the ritual's write contract
The repository SHALL provide a `/coach` skill (one adaptive prompt, no modes)
that reads `coach-briefing.md` and the live plan, and when editing the plan:
validates the complete new plan text with the existing plan validator before
any write, writes only the canonical plan file (resolved symlink at home, or
instructs the `plan:push` flow away), preserves the week-km invariant, and
appends a dated `coach.log` entry describing every adjustment. The skill SHALL
NOT write the plan when validation fails and SHALL NOT modify `garmin-data.js`.

#### Scenario: An edit is validated then logged
- **WHEN** a `/coach` session adjusts a future session's pace target
- **THEN** the new plan text passes validation before the file is written, and
  the plan's `coach.log` gains a dated entry describing the change

#### Scenario: A failing validation blocks the write
- **WHEN** an edit would produce a plan the validator rejects
- **THEN** the live plan file is left byte-identical and the session surfaces
  the validation error instead

### Requirement: The briefing carries a deterministic Block report
`coach-briefing.md` SHALL include a "Block report" section rendered from the
same lens document the dashboard consumes (passed in, never recomputed):
the block's headline numbers (week N of M, percent executed, km done vs
planned, quality hit rate, EF and cadence deltas, goal-gap trend, records)
plus factually-stated judgment hooks — behind-plan volume, EF stalling or
regressing, undetailed future weeks. The section SHALL state numbers only;
judgment stays with the `/coach` ritual. When no lens exists the briefing
SHALL omit the section and remain otherwise complete.

#### Scenario: Briefing and dashboard agree
- **WHEN** a sync writes both `garmin-data.js` and `coach-briefing.md`
- **THEN** the Block report's numbers are identical to the dashboard's `blockLens.current` values

#### Scenario: Null metrics stay honest in prose
- **WHEN** the EF delta is `null` for insufficient baseline
- **THEN** the Block report says so explicitly rather than omitting or inventing the line

#### Scenario: No lens, intact briefing
- **WHEN** the sync runs with no plan snapshots
- **THEN** the briefing is written without a Block report section and all existing sections are unchanged

### Requirement: The /coach ritual reads the Block report
The `/coach` skill documentation SHALL direct the ritual to read the Block
report as the block-level state of record before adjusting the plan, alongside
the existing week tables and staleness notes.

#### Scenario: Ritual grounded in the lens
- **WHEN** `/coach` is invoked during an active block
- **THEN** the skill's reading list includes the Block report section and the ritual's reasoning references its numbers

### Requirement: The plan's structured prescriptions are parsed, and everything else is refused
A pure parser SHALL extract at most one prescription per planned day from its
`segments[].val` strings: a rep set (count, rep distance or duration, optional
pace band, optional zone) or a steady pace target. Strings outside this
grammar SHALL be refused — the day then keeps distance-only scoring, and the
system SHALL NOT guess. Every distinct `val` string in the live plan SHALL be
pinned by a fixture to its parsed shape or to explicit refusal, and a test
SHALL fail when the live plan introduces a string the fixture does not pin.

#### Scenario: A rep set with a pace band parses
- **WHEN** a day's segment reads `4×1 km @ 5:25–5:35`
- **THEN** the prescription is a rep set with count 4, rep distance 1000 m,
  and the band 5:25–5:35

#### Scenario: An embedded rep set parses out of a hybrid day
- **WHEN** a day's segment reads `3 km easy · 3×400 m @ 5:41 inside`
- **THEN** the prescription is the 3×400 m rep set (single pace widened to a
  symmetric band)

#### Scenario: Prose is refused, not guessed
- **WHEN** a day's segments carry only prose or unsupported forms (HR bands,
  race-km rows)
- **THEN** no prescription is produced and the day's scoring is unchanged

### Requirement: Quality days carry a rep-level verdict that never changes their status
The compliance row SHALL carry a verdict object, for a matched run day whose
prescription parsed and whose activity holds an interval document, recording
the planned text, prescribed vs found rep counts, the in-band count (pace
sets), or the zone agreement (zone sets), or target-vs-actual pace (steady
targets), worded as counts and bands — judgment stays with the coach. The
verdict SHALL be an annotation only: the day's `status` and `reason` SHALL be
byte-identical with and without a parseable prescription. When the activity
has no interval document, the verdict SHALL say so rather than guess.
Compliance versioning SHALL bump so existing scoreable weeks gain verdicts by
rescore.

#### Scenario: A completed set is annotated
- **WHEN** the plan prescribed `4×1 km @ 5:25–5:35` and the run's interval
  document found 4 reps of which 3 lie inside the band
- **THEN** the row's verdict reads counts and band (e.g. `4/4 reps, 3 inside
  5:25–5:35`) and the day's status is what distance/intensity scoring alone
  decides

#### Scenario: A bailed set is visible without a status change
- **WHEN** the prescription expected 4 reps and the document found 2
- **THEN** the verdict records `2/4` while `status`/`reason` are unchanged
  from distance-only scoring

#### Scenario: The briefing speaks the verdict
- **WHEN** the briefing renders a compliance section containing an annotated
  quality day
- **THEN** the day's line carries the verdict sentence

### Requirement: Coach copy splits by reader
The `/coach` skill SHALL rewrite `coach.athleteNote` in every session. The note is written to the athlete in the second person, in at most three sentences and 320 characters, in plain words, with no coined labels and no all-caps prose. Each athlete reads their own dashboard, so the note SHALL never describe the athlete in the third person. Every new `coach.log` entry SHALL carry a `line` of at most 100 characters that says what changed, beside its full `text`.

#### Scenario: The athlete reads a note written to them
- **WHEN** a `/coach` session ends on Max's instance
- **THEN** `coach.athleteNote` addresses Max as "you" in at most three
  sentences, and the full reasoning stays in the log entry's `text`

#### Scenario: A plan change gets one line
- **WHEN** a `/coach` session moves a long run
- **THEN** the new log entry's `text` records the change and its reason, and
  its `line` states the change alone, for example "Long run moved to
  Saturday, cut to 14 km."

### Requirement: The coach rules untrusted recordings out through the plan
The `/coach` skill SHALL direct the coach to exclude a bad recording from records by adding `{ activityId, reason }` to the plan's `dataExclusions`, and to restore it by removing the entry. The skill SHALL never edit the archive to do so.

#### Scenario: An artefact record is excluded through the plan
- **WHEN** the coach decides a record came from a Health Connect artefact
- **THEN** the session adds the run's id and the reason to `dataExclusions`,
  validates and writes the plan, and leaves the archive untouched

### Requirement: An open season runs the whole coach pass
A plan with no race and an empty block SHALL run the shared coach pass without error on both producers: derive, assemble and brief. Compliance SHALL be omitted because there is nothing to score. Insights and the block lens SHALL assemble as usual. The briefing SHALL state the open season and SHALL raise no plan-integrity warning for the missing race.

#### Scenario: The pass runs with no race
- **WHEN** the sync runs against a plan with `race: null` and `block: []`
- **THEN** `garmin-data.js` carries `insights` and no `compliance`, and the
  sync exits successfully

#### Scenario: The briefing says there is no race
- **WHEN** the briefing renders against an open-season plan
- **THEN** its race section reads "no goal race set: open season" and its
  plan-integrity section carries no race-date warning
