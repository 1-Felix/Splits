## MODIFIED Requirements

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

## ADDED Requirements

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
