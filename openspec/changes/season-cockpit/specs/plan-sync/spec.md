## ADDED Requirements

### Requirement: A plan may set no race
Plan validation SHALL accept a plan whose `race` is absent or null. That is an open season, a normal state. `block` SHALL always be an array, and it MAY be empty only when no race is set. Both validators SHALL apply this rule: the push validator in `plan-io.mjs` and the merged-data validator `validate_data.py`. Neither SHALL fail on a null race.

#### Scenario: An open season is pushed
- **WHEN** an authorized push submits a plan with `race: null` and `block: []`
- **THEN** the server writes it to the canonical `plan-data.js` and reports zero weeks

#### Scenario: A race without a block is rejected
- **WHEN** a plan sets a race and an empty `block`
- **THEN** validation fails naming `block`, and the live plan is left untouched

#### Scenario: The block stays an array
- **WHEN** a plan with no race omits `block` entirely
- **THEN** validation fails naming `block`

#### Scenario: The merged contract accepts a null race
- **WHEN** `validate_data.py` checks merged data whose `race` is null and whose `block` is empty
- **THEN** it reports no error for either key

### Requirement: The athlete-facing coach fields are validated
When present, `coach.athleteNote` SHALL be a string of at most 320 characters, and each `coach.log[].line` SHALL be a string of at most 100 characters. A missing or null field is absent and valid. Lengths SHALL count characters, not bytes. Both validators SHALL apply the same checks and name the offending member.

#### Scenario: Well-formed fields are accepted
- **WHEN** a plan carries a 320-character `athleteNote` and log entries with and without a `line`
- **THEN** validation passes

#### Scenario: An over-long log line is named
- **WHEN** the second `coach.log` entry carries a 101-character `line`
- **THEN** validation fails naming `coach.log[1].line`

### Requirement: The data exclusion list is validated
When present, `dataExclusions` SHALL be an array of `{ activityId, reason }`, where `activityId` is a positive integer and `reason` is a non-empty string. Both validators SHALL apply the same checks and name the offending entry, so a plan the push endpoint accepts never fails merged-data validation.

#### Scenario: A well-formed exclusion is accepted
- **WHEN** a plan excludes one activity by its integer id with a reason
- **THEN** validation passes

#### Scenario: A malformed exclusion is refused before it can reach the sync
- **WHEN** a push submits a plan whose first exclusion has a string `activityId`
- **THEN** the server responds 422 naming `dataExclusions[0].activityId`, and the canonical file is unchanged
