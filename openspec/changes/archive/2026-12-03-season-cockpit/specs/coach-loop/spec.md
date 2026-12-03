## ADDED Requirements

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
