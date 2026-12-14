# Activity Detail Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every archived non-run activity gets a page at `/activity/:id`. The top is curated (facts, HR on zones, time in zones, a type block, freshness, effect). The bottom shows everything the watch recorded. The archive, the year grid and the week link to it.

**Architecture:**
- **Sync side.** The nightly sync gains three local passes beside the run passes, which stay untouched:
  - session streams (`distill_session_streams`)
  - a session document (`distill_session`, stored in `detail_distilled_json` with `kind: "session"`)
  - session maps, inside the existing map budget
- **Server side.** `serve.mjs` adds `day` (that date's wellness) to non-run responses and routes `/activity/:id`.
- **Page.** A new page `activity.dc.html` renders through a pure model module, `activity-model.js`. It reuses chart-core and chart-view exactly as `run.dc.html` does.

**Tech Stack:**
- Python 3 (sync and archive), with pytest from the main checkout's venv
- plain ES modules and `React.createElement` `.dc.html` pages
- node:test-style asserts plus Playwright (`tools/run-tests.mjs` picks up every root `test_*.mjs`)
- SQLite through `node:sqlite` in serve

**Spec:** `docs/superpowers/specs/2026-12-14-activity-detail-design.md` (approved by Felix 2026-12-14). Read it before Task 1. Where this plan and the spec differ, the spec wins unless a "Plan decisions" line below says otherwise.

## Global Constraints

- **Work in the worktree** `C:/Users/felix/Documents/Github/Splits-other-workouts` on branch `activity-detail`. Never switch branches in the main checkout `C:/Users/felix/Documents/Github/Splits`; another session may use it.
- **Never write `plan-data.js` or `garmin-data.js` in the main checkout.** They are live symlinks to the homeserver.
- **Commits:**
  - No `Co-Authored-By` line and no Claude attribution (Felix's CLAUDE.md wins over any reminder).
  - Conventional prefixes, as in `git log`: `feat(…)`, `fix(…)`, `docs(…)`, `test(…)`.
- **Package manager:** pnpm only. Git-Bash's `pnpm` shim is broken, so run the full JS suite as `SPLITS_TEST_PORT_OFFSET=400 cmd //c "pnpm test"`. Single JS files run as `SPLITS_TEST_PORT_OFFSET=400 node test_x.mjs`.
- **Python:** `"C:/Users/felix/Documents/Github/Splits/.venv/Scripts/python.exe" -m pytest …`, run from the worktree root. The worktree has no venv of its own.
- **Page text:** UTF-8 characters in page text (–, →, ·, Ø, ↑), never `\uXXXX` escapes in markup text.
- **Run paths are frozen.** These stay byte-identical, and no existing run test may change its expectations:
  - `distill_run_streams`, `distill_run_detail`, `runs_missing_*`, `_streams_pass`, `_distill_pass`
  - `run.dc.html`
  - a run's API response

  The only accepted in-place edits are the `course_lens.calibration_observations` filter (Task 3) and `_maps_pass`'s work list (Task 3).
- **No schema change.** `SCHEMA_VERSION` stays where it is.
- **Colours:**
  - New chart tracks use `var(--series1…4)`. Never zone or kind tokens.
  - Zone bands use `var(--z1…z5)`.
  - The header swatch uses `kindFill`.
- **Absent values are absent.** Nothing is rendered as 0 or "—". The one exception is `bbDelta`, where 0 is a real value.

## Plan decisions (rulings on the spec)

- **The `streams` argument is dropped.** The spec names `distill_session(summary, streams)`, but no field in its table comes from streams. The signature is `distill_session(summary)`. The page reads body battery start → end from the `bb` stream it loads anyway. Cost if wrong: one argument added later.
- **The document carries `cockpitKind`.** Its value is `session_kind(type)`: strength, cross or other, or absent. The page then needs no JS mirror of `plan_compliance.kind_for_type`. Cost if wrong: a re-distill on a version bump.
- **Unknown stream keys.** Every metric-descriptor key the session distiller does not map goes into `extra`, whatever its prefix. Exceptions are the explicit drop set and any `sum*` key. This is wider than the spec's "`direct*`" and serves its anti-goal "nothing present is hidden". Cost if wrong: an odd extra track.
- **The `more` ignore rule.** It is a predicate, not a list: a key that ends in `Id` or `Timestamp`, contains `Latitude` or `Longitude`, or is consumed by a mapped field. The spec's examples are IDs, owner and device fields, timestamps and coordinates. A key-name rule catches new ones Garmin adds.

## Review Focus

These are the input classes most likely to bite and least covered by the happy-path tests. Each has a test in the owning task.

1. **A session whose raw detail has no `activityDetailMetrics`, or no `sumDuration`.** Example: a 2023 strength start with an empty payload. Expected: no streams; the document still exists; the page renders the top without HR or tracks and shows no error. (Tasks 1, 2, 7)
2. **A day where two sessions and a run share the date.** Expected: the year cell opens the run (one-run rule). The week lists every session as its own link. The chooser on a session-only day with 2 sessions lists both. (Task 9)
3. **Old telemetry without `id`.** Expected: the validator passes; year cells and week lines render exactly as today, with no link and no drill. (Tasks 4, 9)
4. **The API on an archive without `daily_wellness`, or with only the v1 columns.** Serve opens the archive read-only and never migrates. Expected: no `day`, no 500. (Task 5)
5. **A run id opened at `/activity/:id`, including `treadmill_running` and `trail_running`.** Expected: `location.replace` to `/run/:id`, with no session render in between. (Task 7)

## Files

| File | Responsibility | Task |
|---|---|---|
| `sync_garmin.py` | `distill_session_streams`, `distill_session`, `SESSION_DISTILL_VERSION`, session passes, maps work list, telemetry `id`, verify lines | 1–4 |
| `activity_archive.py` | `sessions_missing_streams`, `sessions_missing_distilled`, `sessions_missing_maps`, `sessions_coverage`, `maps_coverage` session counts | 1–3 |
| `course_lens.py` | run filter in `calibration_observations` | 3 |
| `validate_data.py` | optional `id` on `otherSessions` | 4 |
| `sport-kinds.js` | `id` carried by `sessionsByDate`; `isRunType` | 4, 5 |
| `serve.mjs` | `day` on non-runs; `/activity/:id` route | 5 |
| `activity-model.js` (new) | pure view model: labels, facts, zone bar, exercise names, field rows, stream track list, fresh rows | 6 |
| `activity.dc.html` (new) | the page | 7, 8 |
| `archive.dc.html`, `Running Dashboard.dc.html`, `cockpit-view.js` | entry points | 9 |
| `openspec/specs/*/spec.md` | spec deltas, edited in place as on 2026-12-03 | 10 |
| `test_session_detail.py` (new) | Tasks 1–3 Python tests | 1–3 |
| `test_activity_model.mjs`, `test_activity_page.mjs` (new) | model and page tests (port `8176`) | 6–8 |

---

### Task 1: Session streams

**Files:**
- Modify: `sync_garmin.py`
  - after `distill_run_streams` (~line 621)
  - `archive_step` (~1347)
  - `verify_archive` (~2008)
- Modify: `activity_archive.py`, after `runs_missing_streams` (~1485)
- Create: `test_session_detail.py`

**Interfaces:**
- Produces: `sync_garmin.distill_session_streams(det: dict | None) -> dict | None`. Returns the run column set plus these columns:

  | key | Garmin key | rounding |
  |---|---|---|
  | `kcal` | `directCaloriesBurnRate` | 1 |
  | `bb` | `directBodyBattery` | 0 |
  | `resp` | `directRespirationRate` | 1 |
  | `stress` | `directCurrentStress` | 0 |
  | `temp` | `directAirTemperature` | 1 |
  | `res` | `directResistance` | 0 |
  | `bcad` | `directBikeCadence` | 0 |
  | `scad` | `directSwimCadence` | 0 |
  | `vs` | `directVerticalSpeed` | 2 |

  It also returns an optional `extra: {garminKey: [values]}`, with ints kept and floats rounded to 2.
  - Dropped: `directTimestamp`, `directRunCadence`, `directFractionalCadence`, and every unmapped `sum*` key.
  - All-null columns are omitted, as on the run side.
  - Returns None without `t`. `d` is optional.
- Produces: `activity_archive.sessions_missing_streams(conn) -> list[int]`. It lists activities that are non-run (`NOT {_RUN_TYPE_SQL}`), not shelf (`NOT ({shelf_clause('a')})`), have `detail_json` and have no `detail_streams_json`. Oldest first.
- Produces: `sync_garmin._session_streams_pass(conn) -> int`. `archive_step` calls it right after `_streams_pass`, and its log line gains `, N sessions streamed`.

- [ ] **Step 1: Write the failing tests** in `test_session_detail.py`. Build archive rows the way `test_activity_archive.py::test_streams_pass_recovery_and_ratchet` (~line 945) does. A raw detail is `{"metricDescriptors":[{"key":K,"metricsIndex":i},…],"activityDetailMetrics":[{"metrics":[…]},…]}`.
  - `test_session_streams_known_columns`: a payload with `sumDuration`, `directHeartRate`, `directCaloriesBurnRate`, `directBodyBattery`, `directRespirationRate` and no `sumDistance` yields keys exactly `{"t","hr","kcal","bb","resp"}`. Assert `kcal` is rounded to 1 dp and `bb` to int.
  - `test_session_streams_extra_and_drops`: an extra descriptor `directFooBar` lands in `out["extra"]["directFooBar"]`. `directTimestamp`, `directRunCadence`, `directFractionalCadence` and `sumElapsedDuration` appear nowhere in the output.
  - `test_session_streams_need_t`: a payload without `sumDuration` → None. `{}` → None. A payload without `activityDetailMetrics` → None.
  - `test_sessions_missing_streams_excludes_runs_and_shelf`: rows `running`, `treadmill_running`, `strength_training`, `cycling`, and a shelf row (its summary carries `sessionUid`) of type `strength_training`, all with detail. The list is exactly `[strength id, cycling id]`, ordered by start time.
  - `test_session_pass_leaves_runs_byte_identical`: one run and one strength session, both with detail. Run `_streams_pass`, then snapshot the run row's `detail_streams_json` and `detail_distilled_json`. Run `_session_streams_pass` twice. The run row is unchanged. The session row has streams. The second pass returns 0.
- [ ] **Step 2: Run them and watch them fail**
  Run: `"C:/Users/felix/Documents/Github/Splits/.venv/Scripts/python.exe" -m pytest test_session_detail.py -q`
  Expected: FAIL. The functions are not defined.
- [ ] **Step 3: Implement the three interfaces above.** `distill_session_streams` is a new function with its own `_SESSION_STREAM_COLUMNS = _STREAM_COLUMNS + (…)` table. Do not refactor `distill_run_streams`.
- [ ] **Step 4: Add a coverage line to verify.**
  - `activity_archive.sessions_coverage(conn) -> {"detailed": int, "streamed": int, "distilled": int}`. It counts non-run, non-shelf rows; `distilled` counts rows whose `detail_distilled_json` has `"kind":"session"` (use `json_extract`).
  - `verify_archive` logs `  sessions   : {streamed}/{detailed} streamed, {distilled} documents` right after the `streams` line. It is not ratcheted.
  - Test `test_sessions_coverage_counts`.
- [ ] **Step 5: Run and pass**
  Run: the pytest command for `test_session_detail.py`, then the whole Python suite (`… -m pytest -q`).
  Expected: all pass. The suite count is up by the new tests only.
- [ ] **Step 6: Commit** `feat(archive): sessions get chart streams from their stored detail`

### Task 2: The session document

**Files:**
- Modify: `sync_garmin.py`
  - new constants and `distill_session` near `GARMIN_DISTILL_VERSION` (~1328)
  - `distill_step` (~1372)
- Modify: `activity_archive.py`, after `runs_missing_distilled`
- Test: `test_session_detail.py`

**Interfaces:**
- Produces: `SESSION_DISTILL_VERSION = 1`.
- Produces: `distill_session(summary: dict) -> dict | None`. Returns None for an empty summary. Otherwise it returns a dict that always has `"kind": "session"`, plus each field below only when Garmin gave a non-null, non-zero value (`bbDelta` keeps 0).
  - **Rounding:** int unless noted; `(1)` and `(2)` mean decimal places.

  | field | source in summary |
  |---|---|
  | `cockpitKind` | `session_kind(activityType.typeKey)` |
  | `durationS` | `duration` |
  | `movingS` | `movingDuration` |
  | `kcal` | `calories` |
  | `restKcal` | `bmrCalories` |
  | `avgHr` | `averageHR` |
  | `maxHr` | `maxHR` |
  | `zoneMin` | `[ceil(hrTimeInZone_k/60) for k in 1..5]`, with a missing k counted as 0. Present when any `hrTimeInZone_k` key is present. |
  | `underZ1Min` | `max(0, round(durationS/60) - sum(zoneMin))`. Present with `zoneMin` and `durationS`, even when 0. |
  | `teAerobic` (1) | `aerobicTrainingEffect` |
  | `teAnaerobic` (1) | `anaerobicTrainingEffect` |
  | `teLabel` (str) | `trainingEffectLabel` |
  | `load` (1) | `activityTrainingLoad` |
  | `modMin` | `moderateIntensityMinutes` |
  | `vigMin` | `vigorousIntensityMinutes` |
  | `sweatMl` | `waterEstimated` |
  | `bbDelta` | `differenceBodyBattery` |
  | `respAvg` (1) | `avgRespirationRate` |
  | `respMin` (1) | `minRespirationRate` |
  | `respMax` (1) | `maxRespirationRate` |
  | `stressAvg` | `avgStress` |
  | `stressMax` | `maxStress` |
  | `distanceM` | `distance` |
  | `avgSpeed` (2) | `averageSpeed` |
  | `maxSpeed` (2) | `maxSpeed` |
  | `elevGain` | `elevationGain` |
  | `elevLoss` | `elevationLoss` |
  | `elevMin` (1) | `minElevation` |
  | `elevMax` (1) | `maxElevation` |
  | `tempMin` (1) | `minTemperature` |
  | `tempMax` (1) | `maxTemperature` |
  | `stepsAvg` | `averageRunningCadenceInStepsPerMinute`, unchanged, never doubled |
  | `stepsMax` | `maxRunningCadenceInStepsPerMinute`, unchanged, never doubled |
  | `bikeCadAvg` | `averageBikingCadenceInRevPerMinute` |
  | `bikeCadMax` | `maxBikingCadenceInRevPerMinute` |
  | `powerAvg` | `avgPower` |
  | `powerMax` | `maxPower` |
  | `powerNorm` | `normPower` |
  | `power20Min` | `max20MinPower` |
  | `tss` (1) | `trainingStressScore` |
  | `if` (2) | `intensityFactor` |
  | `powerCurve` | `[[N, round(maxAvgPower_N)], …]`, sorted by N |
  | `powerZoneMin` | `[ceil(powerTimeInZone_k/60)]`, built like `zoneMin` |
  | `strokes` | `strokes` |
  | `swolf` | `averageSwolf` |
  | `strokesPerLength` (1) | `avgStrokes` |
  | `poolLengthM` (1) | `poolLength` (see Step 3) |
  | `lengths` | `activeLengths` |
  | `strokeDistM` (2) | `avgStrokeDistance` |
  | `sets` | `totalSets` |
  | `activeSets` | `activeSets` |
  | `reps` | `totalReps` |
  | `exercises` | `[{"category", "subCategory", "sets", "reps"}]` from `summarizedExerciseSets`, in Garmin's order. `subCategory` and `reps` are omitted when null. |
  | `vo2max` | `vO2MaxValue` |
  | `laps` | `lapCount`, only when > 1 |
  | `more` | `{key: value}` for every other numeric summary value (int or float, not bool, non-zero) that the ignore predicate does not drop. Floats are rounded to 2. |

  - **The ignore predicate:** the key ends in `Id` or `Timestamp`; or contains `Latitude` or `Longitude`; or is a source above, including every `hrTimeInZone_*`, `powerTimeInZone_*` and `maxAvgPower_*`.
- Produces: `activity_archive.sessions_missing_distilled(conn, version: int) -> list[int]`. Same filter as `sessions_missing_streams`, but with `(detail_distilled_json IS NULL OR distilled_version IS NULL OR distilled_version < ?)`. Oldest first.
- Produces: `sync_garmin._session_distill_pass(conn) -> int`. It writes through `activity_archive.write_distilled(conn, aid, doc, version=SESSION_DISTILL_VERSION)`. `distill_step` calls it after `_distill_pass` and logs `✓ distilled N sessions (session v1)` when N > 0.

- [ ] **Step 1: Write the failing tests.**
  - `test_session_doc_strength`: a summary with `duration=2940`, `averageHR=101`, `maxHR=140`, `calories=239`, `hrTimeInZone_1=420`, `totalSets=18`, `totalReps=162`, and `summarizedExerciseSets=[{"category":"HIP_RAISE","subCategory":"BARBELL_HIP_THRUST_WITH_BENCH","reps":10,"sets":1},{"category":"UNKNOWN","subCategory":None,"reps":60,"sets":3}]`. Real shape, taken from Felix's 11 Dec session. Expect:
    - `zoneMin == [7,0,0,0,0]`
    - `underZ1Min == 42`
    - `sets == 18` and `reps == 162`
    - `exercises[1] == {"category":"UNKNOWN","sets":3,"reps":60}`
    - `cockpitKind == "strength"`
    - `"distanceM" not in doc`
  - `test_session_doc_absent_is_absent`: `aerobicTrainingEffect=0.0`, `distance=None` and `differenceBodyBattery=0` give a doc without `teAerobic` or `distanceM`, and with `bbDelta == 0`.
  - `test_session_doc_power_curve`: `maxAvgPower_5=410.4`, `maxAvgPower_1=520`, `maxAvgPower_60=300` → `powerCurve == [[1,520],[5,410],[60,300]]`. None of those keys appear in `more`.
  - `test_session_doc_more_and_ignore`: `ownerId`, `deviceId`, `beginTimestamp`, `startLatitude` and `endLongitude` stay out of `more`. `avgStrideLength=1.234` appears as `more["avgStrideLength"] == 1.23`. `maxDoubleCadence=150` appears. A bool and a string are skipped.
  - `test_session_steps_not_doubled`: `averageRunningCadenceInStepsPerMinute=70.0` → `stepsAvg == 70`.
  - `test_session_distill_pass_idempotent_and_runs_untouched`: a run and a session. Run `_distill_pass` and snapshot the run row. Run `_session_distill_pass` twice; it returns `1` then `0`. The run row is unchanged. The session's `distilled_version == 1`.
  - `test_session_doc_survives_empty_detail` (Review Focus 1): a session whose `detail_json` is `{}` still gets a document from the pass.
- [ ] **Step 2: Run and watch them fail.** Use the pytest command from Task 1. Expected: FAIL, because the names are not defined.
- [ ] **Step 3: Implement.** Before relying on `poolLength`, check its unit on the local archive's `lap_swimming` row (`C:/Users/felix/Documents/Github/Splits/activity-archive.db`, opened read-only).
  - If Garmin gives centimetres (e.g. `2500.0`), divide by 100.
  - Write the finding as a one-line comment on that field.
  - Check the `summarizedExerciseSets` entry key names (`sets`, `reps`) on the same archive.
- [ ] **Step 4: Run and pass.** Run `test_session_detail.py`, then the whole Python suite. Expected: all pass.
- [ ] **Step 5: Commit** `feat(archive): every session gets a document of what Garmin measured`

### Task 3: Session maps; course lens reads runs only

**Files:**
- Modify: `activity_archive.py`
  - after `runs_missing_maps` (~1639)
  - `maps_coverage` (~1651)
- Modify: `sync_garmin.py`
  - `_maps_pass` (~1844)
  - `run_maps_backfill` (~1900)
  - `verify_archive` maps line (~2012)
  - `archive_step` log wording
- Modify: `course_lens.py:346-348`
- Test: `test_session_detail.py`, plus one test in `test_course_lens.py`

**Interfaces:**
- Produces: `activity_archive.sessions_missing_maps(conn) -> list[int]`. It is `runs_missing_maps` with `NOT {_RUN_TYPE_SQL}` and not-shelf in place of the run clause.
- Changes: `_maps_pass(conn, limit)`. The work list becomes `runs_missing_maps(conn) + sessions_missing_maps(conn)`, runs first, and only then is it cut to `limit`. The budget is still `MAPS_PER_SYNC = 10`.
- Changes: `maps_coverage(conn)` keeps every existing key. `mapped` now counts only map rows of runs (join on `activities` with the run clause). It adds `streamed_sessions` and `mapped_sessions`.
- Changes: `calibration_observations` uses `FROM activities a WHERE a.detail_streams_json IS NOT NULL AND {activity_archive._RUN_TYPE_SQL}`.

- [ ] **Step 1: Write the failing tests.**
  - `test_sessions_missing_maps_lists_gps_sessions_only`: a cycling session with `lat` in its streams, a strength session without `lat`, and a GPS run. The session list is `[cycling id]`.
  - `test_maps_budget_runs_first`: 12 GPS runs and 3 GPS sessions, all mapless. Monkeypatch `activity_archive.ensure_activity_map` to record ids and return `"skipped"`. `_maps_pass(conn, limit=10)` touches exactly the 10 oldest run ids. With 8 runs, it touches 8 runs and then the 2 oldest sessions.
  - `test_maps_coverage_splits_runs_and_sessions`: one run map row and one session map row give `mapped == 1` and `mapped_sessions == 1`.
  - In `test_course_lens.py`, `test_calibration_ignores_session_streams`: an archive with one `cycling` row whose streams carry `d`, `v`, `gap`, `elev` (≥ 60 samples) and no run. `calibration_observations(conn) == []`.
- [ ] **Step 2: Run and watch them fail.**
  Run: `… -m pytest test_session_detail.py test_course_lens.py -q`
  Expected: the new tests FAIL. The calibration test fails because it returns observations.
- [ ] **Step 3: Implement.** Logs:
  - `archive_step`: `, N mapped`.
  - `verify_archive`: `  maps       : {mapped}/{streamed_runs} GPS-streamed runs, {mapped_sessions}/{streamed_sessions} GPS sessions, {tiles} tiles (… MB)`.
  - `run_maps_backfill`: count both lists in its first log line.
- [ ] **Step 4: Run and pass.** Run the whole Python suite. Expected: all pass, and the existing maps and course tests pass unchanged.
- [ ] **Step 5: Commit** `feat(archive): outdoor sessions get basemaps inside the nightly map budget; course calibration reads runs only`

### Task 4: Sessions carry their activity id

**Files:**
- Modify: `sync_garmin.py:659-676` (`fetch_other_sessions`)
- Modify: `validate_data.py:264-295`
- Modify: `sport-kinds.js:31-48`
- Test: `test_other_sessions.py`, `test_validate_data.py`, `test_sport_kinds.mjs`

**Interfaces:**
- Produces: an `otherSessions` entry `{date, kind, type, min, hr, id}`, where `id` is `a["activityId"]` when it is an int. Without one, the key is absent.
- Produces: `sessionsByDate` day entries that carry `id` when the input has an integer `id`. Otherwise the key is absent, so the existing deepEqual fixtures hold.
- `valid(s)` in `sport-kinds.js` also accepts `s.id == null || Number.isInteger(s.id)`.

- [ ] **Step 1: Write the failing tests.**
  - `test_other_sessions.py`: an act with `activityId: 21_700_000_001` yields `out[0]["id"] == 21700000001`.
  - `test_validate_data.py`:
    - an entry with `"id": 5` passes
    - an entry without `id` passes (Review Focus 3)
    - `"id": "5"` fails
    - `"id": True` fails
    - an unknown key `"foo"` still fails
  - `test_sport_kinds.mjs`: `sessionsByDate([{date:"2026-12-11",kind:"other",type:"elliptical",min:45,hr:155,id:77}], …)` gives a day entry with `id === 77`. Without `id`, the entry has no `id` key (`!("id" in e)`).
- [ ] **Step 2: Run and watch them fail.**
  Run: `… -m pytest test_other_sessions.py test_validate_data.py -q` and `SPLITS_TEST_PORT_OFFSET=400 node test_sport_kinds.mjs`
  Expected: the new asserts FAIL.
- [ ] **Step 3: Implement.** The validator's key check becomes `set(s) in (_SESSION_KEYS, _SESSION_KEYS | {"id"})`. `id` must be an int (not a bool) and greater than 0.
- [ ] **Step 4: Run and pass.** Run the Python suite and the full JS suite. Expected: all pass. The cockpit model tests are unchanged.
- [ ] **Step 5: Commit** `feat(sync): each other session names its activity`

### Task 5: The API's `day` and the `/activity/:id` route

**Files:**
- Modify: `serve.mjs`
  - `getArchiveActivity` (~451-540)
  - the route (~937)
- Modify: `sport-kinds.js`, adding `isRunType`
- Test: `test_archive_api.mjs`, `test_sport_kinds.mjs`

**Interfaces:**
- Produces: `export const isRunType = (type) => { const t = String(type || ""); return t.includes("run") && !t.includes("cycling"); }` in `sport-kinds.js`. It mirrors `_RUN_TYPE_SQL`.
- Produces: for a non-run activity (`!isRunType(r.type_key)`), the response gains `day: {sleepScore, sleepHours, restingHr, hrvLastNight, hrvWeeklyAvg, hrvStatus}`.
  - **Query:** `SELECT * FROM daily_wellness WHERE date = ?` on `start_time_local.slice(0, 10)`, inside a try/catch. `SELECT *` follows the plan-card precedent: serve never migrates, so a missing column must not throw (Review Focus 4).
  - **Mapping:** `sleep_score` → `sleepScore`, `sleep_hours` → `sleepHours`, `resting_hr` → `restingHr`, `hrv_last_night` → `hrvLastNight`, `hrv_weekly_avg` → `hrvWeeklyAvg`, `hrv_status` → `hrvStatus`.
  - **Absent stays absent:** null keys are omitted, and `day` itself is omitted when nothing is left. Run responses never get `day`.
- Produces: the route `/^\/activity\/\d+$/` → `/activity.dc.html`. A placeholder `activity.dc.html` lets this task's test serve it; Task 7 replaces its body. It is a minimal valid page carrying `<title>Activity</title>`, modelled on `run.dc.html`'s head.

- [ ] **Step 1: Write the failing tests** in `test_archive_api.mjs`, extending its fixture.
  - Add a `daily_wellness` table holding the v1 and v5 columns. Add a row for `2025-06-01` (the date of strength fixture 30) with `sleep_score 81`, `sleep_hours 7.4`, `resting_hr 48`, `hrv_last_night 62`, `hrv_weekly_avg 58`, `hrv_status 'BALANCED'`. Add a row for a run's date as well.
  - **Strength 30:** `day` deep-equals `{sleepScore:81,sleepHours:7.4,restingHr:48,hrvLastNight:62,hrvWeeklyAvg:58,hrvStatus:"BALANCED"}`.
  - **The run on the wellness date:** `!("day" in body)`.
  - **A second server** on an archive whose `daily_wellness` has only `date, resting_hr, hrv, sleep_hours, raw_json, updated_at`: strength 30 answers 200 with `day == {restingHr:…, sleepHours:…}`.
  - **The existing "no raw marker" assertion** still passes on 30.
  - **`GET /activity/30`** → 200, `text/html`, and the body contains `<title>Activity`.
  - In `test_sport_kinds.mjs`, `isRunType`:
    - "running", "treadmill_running" and "trail_running" are true
    - "cycling", "indoor_cycling" and "strength_training" are false
    - `undefined` is false
- [ ] **Step 2: Run and watch them fail.**
  Run: `SPLITS_TEST_PORT_OFFSET=400 node test_archive_api.mjs`
  Expected: FAIL on `day`.
- [ ] **Step 3: Implement.** `serve.mjs` imports `isRunType` from `./sport-kinds.js`. Check that `node serve.mjs` boots: `test_archive_api` does this.
- [ ] **Step 4: Run and pass.** Run the full JS suite. Expected: all pass. `test_offline.mjs` is untouched until Task 7.
- [ ] **Step 5: Commit** `feat(api): a session's response carries that day's sleep and HRV; /activity/:id is routed`

### Task 6: `activity-model.js`, the page's pure view model

**Files:**
- Create: `activity-model.js`
- Create: `test_activity_model.mjs`

**Interfaces.** Everything below is exported and pure: no DOM, no fetch. The Task 2 document is called `doc`.
- **`typeLabel(type, cockpitKind)`**
  - `indoor_cycling` → "Indoor bike" (checked first).
  - Otherwise returns `sessionLabel({kind: cockpitKind, type})`.
  - When that returns "Other", it returns the prettified type instead: underscores become spaces and the first letter is upper-case. "indoor_cardio" → "Indoor cardio"; "other" → "Other".
  - `cycling` keeps "Bike".
- **`facts(doc)`** returns up to 4 `{k, v}`.
  - Rule A (`distanceM` present): `km` (`(distanceM/1000).toFixed(1)`), `Ø km/h` (`avgSpeed*3.6`, 1 dp), `Ø bpm`, `↑ m` (`elevGain`).
  - Rule B (otherwise, `powerAvg` present): `Ø W`, `NP W`, `Ø bpm`, `kcal`.
  - Rule C (otherwise): `Ø bpm`, `max bpm`, `kcal`, `TE` (`teAerobic`).
  - A fact whose value is absent is dropped. The row is never padded.
- **`zoneBar(doc)`** returns `null` without `zoneMin`. Otherwise it returns `[{z:0,label:"under Z1",min:underZ1Min}, {z:1,label:"Z1",min}, … {z:5,…}]` with 0-minute segments removed.
- **`exerciseName(category, subCategory)`**
  - "UNKNOWN", or a missing category → "Not named".
  - A small map covers Felix's real categories: `HIP_RAISE` → "Hip raise", `DEADLIFT` → "Deadlift", `SHRUG` → "Shrug", `SQUAT` → "Squat", `BENCH_PRESS` → "Bench press", `ROW` → "Row", `PULL_UP` → "Pull-up", `PLANK` → "Plank", `LUNGE` → "Lunge", `CURL` → "Curl".
  - For a subcategory, prettify it; if it starts with the category's words, strip them. `BARBELL_HIP_THRUST_WITH_BENCH` → "Barbell hip thrust with bench". A subcategory, when present, wins over the category.
- **`fieldRows(doc)`** returns `[{k, v}]`. Each present known field comes first, in the spec table's order, with its label and unit (e.g. `{k:"Sweat (est.)", v:"450 ml"}`). Then come the `more` entries, key = Garmin key and value as stored, sorted by key. `kind`, `cockpitKind`, `exercises`, `powerCurve`, `zoneMin` and `powerZoneMin` are excluded, because they are drawn elsewhere.
- **`streamTracks(streams)`** returns `[{key, label, unit, values}]`:
  - every present column except `t`, `d`, `lat` and `lon`
  - in the order `hr, v, cad, bcad, scad, pwr, elev, vs, kcal, bb, resp, stress, temp, res, gap, pc`
  - then every `extra` key, sorted, with label = the Garmin key and unit ""
  - `v` is shown as km/h (values ×3.6, 1 dp), with label "Speed"
- **`freshRows(day, bb)`** returns `[{k, v}]`:
  - sleep: "7.4 h · score 81"
  - HRV: "62 ms · balanced"
  - resting HR: "48 bpm"
  - body battery: "62 → 38", the first and last non-null `bb` sample
  - Each row only when its data exists. `[]` when nothing exists.

- [ ] **Step 1: Write the failing tests** in `test_activity_model.mjs` (same harness style as `test_sport_kinds.mjs`). Cover:
  - each function's cases listed above
  - `facts` with distance and with power, plus a strength doc missing `kcal` → 3 facts
  - `streamTracks({t:[…],hr:[…],extra:{directFooBar:[…]}})` → keys `["hr","directFooBar"]`
  - `freshRows(undefined, undefined)` → `[]`
- [ ] **Step 2: Run and watch them fail.**
  Run: `node test_activity_model.mjs`
  Expected: FAIL (module not found).
- [ ] **Step 3: Implement.** It imports `sessionLabel` from `./sport-kinds.js`.
- [ ] **Step 4: Run and pass.** Run the same command and the full JS suite. Expected: all pass.
- [ ] **Step 5: Commit** `feat(activity): a pure view model for a session's page`

### Task 7: The page, top part

**Files:**
- Replace: `activity.dc.html`
- Modify: `test_offline.mjs:303-305`, adding `"activity.dc.html"` and `"activity-model.js"`
- Modify: `test_mobile_pages.mjs:64-71`, adding `["activity", "/activity/" + SESSION_ID, ".card"]` and a session row to its fixture
- Modify: `tools/style-audit.mjs`, adding `/activity/<newest session>` next to the run entry (~345, ~378)
- Create: `test_activity_page.mjs` (port `8176`, same harness as `test_run_page.mjs`)

**Interfaces:**
- Consumes:
  - `GET ./api/archive/activities/:id` → `{type, name, startTimeLocal, durationS, avgHr, maxHr, detail (Task 2 doc), map?, day?}`
  - `GET …/:id/streams`
  - Task 6's functions
  - `zoneFloors` from `intensity.js`
  - the athlete data from `running-data.js`
  - chart-core and chart-view exactly as `run.dc.html:320-324` loads them
- **The page structure** copies `run.dc.html`: base href, topbar, theme, app-shell scroller, `location.pathname` id parsing with `/^\/activity\/(\d+)$/`, and the offline, unknown-id and archive-down states.
- **Redirect:** if `isRunType(body.type)`, call `window.location.replace('./run/' + id)` before setting any page state.
- **Top cards, in the spec's order:**
  1. Header (`h1` label + swatch + subtitle).
  2. `.facts` row.
  3. `#act-hr`: the HR track built like the run page's `tr-hr` def. Its spans use `zoneFloors(D)` as the edges: band k spans floors[k-1] to floors[k], and Z5 runs to `maxHr || floors[4] + 15`.
  4. `#act-zones`: the zone bar (`.act-zbar` with one `i` per segment and a text label of minutes per segment).
  5. `#act-type`, the first block that applies:
     - Map: run's trace with tiles, plus speed and elevation tracks.
     - Sets (`.act-sets`): the line "18 sets · 162 reps — counted by the watch", plus a table when `exercises` exist.
     - Power: curve as a line over log-seconds, plus a power-zone bar.
     - Swim stats.
  6. `#act-fresh`, absent when `freshRows` is `[]`.
  7. `#act-effect`.

- [ ] **Step 1: Write the failing tests** in `test_activity_page.mjs`. The fixture archive's schema is copied from `test_run_page.mjs`'s `makeArchive`, plus the `daily_wellness` table from Task 5. Use these fixture rows:
  - **901 strength:** doc with 2 exercises (one UNKNOWN), HR streams, `day`
  - **902 strength:** doc with `sets` and `reps` only, no exercises, no streams (Review Focus 1)
  - **903 indoor_cycling:** doc with `powerCurve` and `powerAvg`, `pwr` and `bcad` streams
  - **904 cycling:** doc with `distanceM`, GPS streams, an `activity_maps` row and tiles (copy run 8's map rows)
  - **905 elliptical:** `zoneMin [0,3,24,18,0]`, `cad`, `bb` and `kcal` streams
  - **906 other:** streams with `extra: {directFooBar: […]}`
  - **907 treadmill_running:** a run
  - **910 strength:** doc whose `detail` is null (not yet distilled)

  Assertions, with a fresh `pageerror` collector per page, asserted empty:
  - **901:** `h1` text "Strength"; `.act-sets` contains "18 sets · 162 reps" and "Not named"; `#act-fresh` contains "7.4 h"; `#act-zones` contains "under Z1".
  - **902:** renders; `.act-sets` has the totals line and no table; no `#act-hr`.
  - **903:** facts contain "Ø W" and "NP W"; `#act-type` has the power curve chart.
  - **904:** `#act-type` has `image` tile elements (`href*="api/archive/tiles/"`); facts contain "km/h".
  - **905:** `h1` "Elliptical"; `#act-zones` labels "Z2", "Z3", "Z4"; `#act-fresh` contains "→".
  - **907:** `page.waitForURL(/\/run\/907$/)`.
  - **910:** renders the header from the summary row and the note "This session isn't processed yet — the next sync adds its details."
  - **Unknown id 999:** the same not-found state as the run page.
- [ ] **Step 2: Run and watch them fail.**
  Run: `SPLITS_TEST_PORT_OFFSET=400 node test_activity_page.mjs`
  Expected: FAIL, because the placeholder page has no content.
- [ ] **Step 3: Implement `activity.dc.html`.** Card markup and CSS classes come from `dashboard.css`'s existing `.card` vocabulary. Any new CSS goes in `dashboard.css` under an `/* activity page */` block, prefixed `.act-`.
- [ ] **Step 4: Run and pass.** Run `test_activity_page.mjs`, `test_offline.mjs`, `test_mobile_pages.mjs`, then the full JS suite and `cmd //c "pnpm test:layout"`. Expected: all pass, and the layout audit reports no new overflow on `/activity`.
- [ ] **Step 5: Commit** `feat(activity): a page for every session — facts, heart rate on zones, sets, route, freshness`

### Task 8: The page, "Everything the watch recorded"

**Files:**
- Modify: `activity.dc.html`
- Modify: `test_activity_page.mjs`

**Interfaces:**
- Consumes: `streamTracks` and `fieldRows` from Task 6.
- Produces:
  - **`#act-all`** holds the heading "Everything the watch recorded".
  - **The track stack** is one track per `streamTracks` entry, built with `cc.multiTrackSpec` and a shared crosshair on a time axis. It reuses the run page's crosshair handlers and readout pattern (`run.dc.html:557-585`), with the readout listing every track's value at the index.
  - **HR** is drawn here again, with no bands.
  - **Colours** cycle `var(--series1)`…`var(--series4)` in order.
  - **`.act-fields`** is a two-column `dl` of `fieldRows`.

- [ ] **Step 1: Write the failing tests.**
  - **906:** `#act-all` contains a track labelled `directFooBar`. `.act-fields` lists that doc's `more` key.
  - **905:** track labels include "Body battery", "Calories" and "Heart rate".
  - **Crosshair:** hovering the first track at 50% width moves the crosshair on every track. Assert the readout row shows one value per track.
  - **Phone:** at 390×844, `document.scrollingElement.scrollWidth <= 390` on 901, 904 and 906.
  - **Themes:** set each of the three themes (`paper`, then the two others `topbar.js` lists) on 905. There are no page errors, and `#act-all` is visible.
- [ ] **Step 2: Run and watch them fail.** Run: `SPLITS_TEST_PORT_OFFSET=400 node test_activity_page.mjs`. Expected: FAIL on `#act-all`.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run and pass.** Run the page test, the full JS suite and `pnpm test:layout`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(activity): everything the watch recorded, every stream and every value`

### Task 9: Entry points

**Files:**
- Modify: `archive.dc.html:410-440`
- Modify: `Running Dashboard.dc.html:395-436, 474-476`
- Modify: `cockpit-view.js:85-87`
- Test: `test_archive_page.mjs`, `test_cockpit_page.mjs`

**Interfaces:**
- **Archive rows.** Rows with `type === 'running'` are unchanged. Every other row is a link to `./activity/<activityId>`, using the same element and class the run rows use. The compare toggle stays run-only.
- **Year drill.** `drill[i]` becomes:
  - `c.km > 0` → today's `lookupDay` entry, unchanged.
  - Otherwise, with `const withId = sessions.filter((s) => Number.isInteger(s.id))`:
    - one → `{label: 'view this day →', action: () => { window.location.href = './activity/' + withId[0].id; }}`
    - several → `{label: 'view this day →', action: () => this.setState({ dayDrill: { from: 'year', key: i, date: c.date, label, state: 'sessions', sessions: withId } }) }`
    - none → `null`
  - All of these only when `this.state.archiveAvail !== false`.
- **`renderDayDrill`** gains a `'sessions'` state. It uses the chooser markup (`.ck-yd-runs`) with one `a.heat-run.ck-yd-run` per session, `href './activity/' + s.id`, text `sessionLine(s)`, and the sub line `label + ' · ' + n + ' sessions'`.
- **Week.** In `sessionLines`, an entry with an integer `id` and `o.archive` renders its line inside `h("a", { href: "./activity/" + s.id, className: "ck-dt-line ck-num ck-sslink" }, …)`. Without either, it stays the plain `p`.

- [ ] **Step 1: Write the failing tests.**
  - **`test_archive_page.mjs`:** the fixture's strength row has an `a[href$="/activity/<id>"]`. Run rows keep `/run/` links and compare checkboxes.
  - **`test_cockpit_page.mjs`:** extend its fixture's `otherSessions`. Cover:
    - a session-only day with one `id`: activating "view this day →" lands on `/activity/<id>`
    - a session-only day with two ids: the chooser lists 2 links
    - a day with run km and a session: the drill calls the existing run lookup (assert the request URL contains `type=running`)
    - a day whose session has no `id`: no drill label (Review Focus 3)
    - an opened past week day with a session that has an id: an `a.ck-sslink` with that href
- [ ] **Step 2: Run and watch them fail.**
  Run: `SPLITS_TEST_PORT_OFFSET=400 node test_cockpit_page.mjs` and `… node test_archive_page.mjs`
  Expected: FAIL on the new asserts.
- [ ] **Step 3: Implement.** Add CSS for `.ck-sslink`: inherits colour, underline on hover and focus only, and a focus ring like `.ck-runlink`.
- [ ] **Step 4: Run and pass.** Run the full JS suite and `pnpm test:layout`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(cockpit): sessions open their page from the year, the week and the archive`

### Task 10: Specs

**Files:**
- Modify:
  - `openspec/specs/archive-api/spec.md`
  - `archive-browser/spec.md`
  - `activity-archive/spec.md`
  - `live-dashboard/spec.md`
  - `run-detail/spec.md` (only if it claims to cover all activities)
- Create: `openspec/specs/activity-detail/spec.md`

- [ ] **Step 1: Write the deltas** as the spec's "Specs touched" table lists them. Use each file's own Requirement/Scenario style (read one requirement first).
  - **The new `activity-detail` spec** states the page's top order, the bottom guarantee, the run redirect, the absent-is-absent rule and the entry points.
  - **`archive-api`:**
    - Rewrite the single-activity `detail` requirement: runs get the run shape; non-runs get the session document.
    - Add the `day` requirement.
    - Keep "SHALL NOT expose raw summary_json/detail_json" unchanged.
- [ ] **Step 2: Check that every scenario you wrote is covered by a test from Tasks 1–9.** For each one, name the test in your task report.
- [ ] **Step 3: Commit** `docs(spec): sessions have a page; the archive distils them; the cockpit links to them`

### Task 11: Real data, hand-off

**Files:** none in the repo. Screenshots go to `C:/Users/felix/AppData/Local/Temp/claude/s/576062088141/scratchpad/activity/`.

- [ ] **Step 1: Copy both NUC archives read-only** using the consistent-snapshot recipe in memory `activity-archive-status.md`. Use `sqlite3 … ".backup"` inside the container and `docker cp` out. Never write to the NUC.
- [ ] **Step 2: Run the session passes on the copies.**
  - Copy the worktree's `sync_garmin.py` logic into a scratch script, or call `_session_streams_pass`, `_session_distill_pass` and `sessions_missing_maps` with `DATA_DIR` pointed at the copy.
  - Record counts: sessions streamed, documents, GPS sessions.
  - Expected: about 429 + 6 documents. Check that the run rows' `detail_streams_json` hashes are unchanged before and after.
- [ ] **Step 3: Serve each copy** with `SPLITS_DATA_DIR=<copy dir> node serve.mjs` on a free port and take phone and desktop screenshots of:
  - Felix's strength on 2026-12-11
  - one outdoor ride (2026-07-12)
  - one indoor ride
  - Max's elliptical on 2026-12-11

  Confirm there are no page errors and the numbers match the mockup's real values: HR 101/140, 239 kcal, 18 sets; elliptical 155/177, 547 kcal, TE 4.6.
- [ ] **Step 4: Report** to Felix with the screenshot paths. Merge, push and deploy only on his explicit go.

---

## Self-review

- **Spec coverage:**
  - streams → T1; document → T2; maps and course lens → T3; telemetry id → T4
  - API `day` and route → T5; page top → T6 and T7; page bottom → T8
  - entry points → T9; specs → T10; real-data screenshots → T11
  - invalidation needs no code (spec)
  - deployment needs no code (no schema change)
- **Interfaces:** consistent across tasks.
  - `cockpitKind` is produced by T2 and consumed by T6 and T7.
  - `isRunType` is produced by T5 and consumed by T7.
  - `id` is produced by T4 and consumed by T9.
  - `sessions_missing_*` is produced by T1–T3.
- **Review Focus:** each line has its test, in T1/T2/T7, T9, T4/T9, T5 and T7 respectively.
