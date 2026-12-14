# A detail page for workouts that aren't runs

Status: draft for approval · 2026-12-14 · follows `2026-12-03-other-workouts-design.md`

## Intent

Since 2026-12-03 the cockpit shows strength, bike and "other" sessions as coloured
days and tiles. You can't open them, though. Only runs have a detail page
(`/run/:id`). In the archive list, every other activity is a plain row with no link.

Felix and Max want to look at these sessions the way they look at runs: how hard
the session was, and what the watch actually recorded. Part of the point is
**discovery**: finding out what data the watches collect. So the page should show
everything that is there, not only a curated summary.

The raw data is already stored. Every archived Garmin activity holds its full raw
`get_activity_details` payload (`detail_json`) and its activity summary
(`summary_json`). An inventory on 2026-12-14 found:

- Felix: 429 non-run activities with detail.
- Max: 6 non-run activities with detail.

Only the step that turns raw detail into chart-ready streams runs for runs alone.
So does every page built on those streams.

## Goals

1. Every archived **non-run** activity with raw detail gets a page at
   `/activity/:id`. "Non-run" means the existing `_RUN_TYPE_SQL` is false.
   This covers strength, bike, elliptical, hikes, swims, walks, e-sport,
   breathwork and anything else.
2. The page has two parts:
   - **The top is curated**:
     - the numbers that matter for the type
     - the heart-rate curve on zone bands
     - time in zones, including the time *under* Z1
     - one type-specific block
     - a "how fresh were you" block for that day
   - **The bottom, "Everything the watch recorded", is generic**:
     - one chart track per stream the activity has, with a shared crosshair
     - a list of every known summary value that is present
     - a stream or value the watch did not record is simply absent
3. The page can be reached from three places:
   - the archive list (non-run rows become links)
   - the cockpit's year grid ("view this day →" now also on session-only days)
   - an opened day in the cockpit's week (each session line links to its page)

## Non-goals

- **Views across many sessions.** Strength HR over the year, bike km per month and
  similar trends are a separate, later project. Felix agreed to this on 2026-12-14.
- **Set-by-set timelines** (when each set happened, the rests between them). Garmin
  has them behind a separate exercise-sets call that the sync does not make. Weights
  are never recorded.
- Comparing non-run sessions (`/compare` stays runs-only).
- Plan compliance, the cockpit's colours, tiles or counts. None of these change.
- Editing or annotating sessions.

## Anti-goals

These would make the work a failure even if the page works.

- **The run page changes.** `/run/:id`, the run streams, the distilled run detail
  and every run-derived table (metrics, intervals, block lens, course lens) must
  render and compute exactly as before. A run's stored `detail_streams_json` and
  `detail_distilled_json` must stay byte-identical. Run code paths are extended
  beside, never edited in place, wherever that is possible.
  - **One in-place edit is accepted** (my call).
    `course_lens.calibration_observations` reads every row with
    `detail_streams_json` and has no run filter; it is the only such reader.
  - It gains the run-type filter, so session streams can never feed the course
    damping fit. On today's data nothing changes, because only runs have streams.
- **The page invents or smooths numbers.** Every value shown comes from Garmin's
  summary or detail, or is a plain sum or split of them, as with zones.
  - No estimates are computed.
  - A missing value is absent, never shown as 0.
- **The sync gets slower or flakier for the nightly run.**
  - The new passes are local (stored payloads in, no network), except the map step.
  - The map step reuses the existing paced tile fetching.
- **Discovery is the purpose, so nothing present is hidden.** If the watch recorded
  a stream this design does not know by name, it still appears in the generic part
  under its Garmin key.

## Approaches considered

1. **A separate page for non-run activities, built from the run page's building
   blocks (chosen by Felix).** It reuses the same chart engine, track stack, zone
   bands and basemap, and leaves the run page untouched. It costs a new page file
   and a second distiller.
2. **Extend the run page to adapt to the type.** This means fewer new files, but the
   run page is the most complex page in the project. Every branch for "not a run"
   risks the runs. Rejected.
3. **No page: expand the cockpit's day card or opened week day inline.** This is
   cheapest, but it has no room for a route map, a set table or the "everything
   recorded" part, so it fails the discovery goal. Rejected.

## Data and sync

### Streams for sessions

- **The distiller.** `distill_session_streams(det)` sits in `sync_garmin.py` beside
  `distill_run_streams`, which stays unchanged. It reshapes raw detail into the same
  columnar format, with these differences:
  - It knows **more columns**: the run set plus `kcal` (`directCaloriesBurnRate`),
    `bb` (`directBodyBattery`), `resp` (`directRespirationRate`), `stress`
    (`directCurrentStress`), `temp` (`directAirTemperature`), `res`
    (`directResistance`), `bcad` (`directBikeCadence`), `scad`
    (`directSwimCadence`) and `vs` (`directVerticalSpeed`). Rounding is per column,
    like `_STREAM_COLUMNS`.
  - **Unknown metric keys are kept too.** Every `direct*` metric the payload carries
    that is not in the known list goes into an `extra` object, keyed by its Garmin
    key. This is the discovery guarantee.
  - **Some keys are known and deliberately dropped,** exactly as the run
    distiller's comment lists them (my call):
    - `directTimestamp`: an epoch axis, not a measurement
    - `directRunCadence` and `directFractionalCadence`: folded into
      `directDoubleCadence`
    - the `sum*` axes and accumulators (`sumElapsedDuration`,
      `sumMovingDuration`, `sumAccumulatedPower`)
  - **Only `t` (`sumDuration`) is required.** Strength sessions can lack
    `sumDistance`, so `d` is optional here. A payload without `t` yields None.
- **The work list.** `sessions_missing_streams(conn)` in `activity_archive.py` lists
  non-run, non-shelf activities with `detail_json` and no `detail_streams_json`,
  oldest first. The existing streams pass runs it after the run list. Like the run
  list it is local, idempotent, writes through `write_streams`, and leaves raw
  payloads untouched.
- **Coverage.** The `--verify-archive` coverage report gains a sessions line, beside
  the existing streams line.

### The session document

- **The distiller.** `distill_session(summary, streams)` produces the page's
  document. It is stored in `detail_distilled_json` with
  `distilled_version = SESSION_DISTILL_VERSION`, a new constant starting at 1, so
  **no schema change**.
- **Shape.** The document carries `"kind": "session"` so no reader can mistake it
  for a run's.
- **Work list.** `sessions_missing_distilled(conn, version)` lists non-run, non-shelf
  activities with detail whose copy is missing or below the version. The pass runs
  after the run distillation pass.
- **Invalidation.** `invalidate_distilled` already resets every non-shelf row, so it
  covers sessions with no change.

Contents. A field is present only when Garmin gave a non-null value; zero counts as
absent except where noted.

| Group | Fields (source in `summary_json` unless noted) |
|---|---|
| core | `durationS` (duration), `movingS`, `kcal`, `restKcal` (bmrCalories), `avgHr`, `maxHr` |
| zones | `zoneMin` = `ceil(hrTimeInZone_k / 60)` for k = 1…5, the same rule the run distiller uses. `underZ1Min` = `round(durationS/60) − sum(zoneMin)`, floored at 0, present when `zoneMin` is |
| effect | `teAerobic`, `teAnaerobic`, `teLabel` (trainingEffectLabel), `load` (activityTrainingLoad), `modMin` and `vigMin` (intensity minutes), `sweatMl` (waterEstimated), `bbDelta` (differenceBodyBattery; zero is a real value here) |
| breath and stress | `respAvg`, `respMin`, `respMax`, `stressAvg`, `stressMax` |
| distance (GPS or machine) | `distanceM`, `avgSpeed`, `maxSpeed` (m/s), `elevGain`, `elevLoss`, `elevMin`, `elevMax`, `tempMin`, `tempMax` |
| cadence | `stepsAvg`, `stepsMax` (`averageRunningCadenceInStepsPerMinute` and `maxRunningCadenceInStepsPerMinute` **unchanged**: the run side uses the summary value as it comes, and only the single-sided *stream* `directRunCadence` is ever doubled), `bikeCadAvg`, `bikeCadMax` |
| power | `powerAvg`, `powerMax`, `powerNorm`, `power20Min`, `tss`, `if`, `powerCurve` = `[[seconds, watts], …]` from every `maxAvgPower_N` present, `powerZoneMin` from `powerTimeInZone_k` |
| swim | `strokes`, `swolf`, `strokesPerLength`, `poolLengthM`, `lengths`, `strokeDistM` |
| strength | `sets` (totalSets), `activeSets`, `reps` (totalReps), `exercises` = `[{category, subCategory, sets, reps}]` from `summarizedExerciseSets`, in Garmin's order |
| other | `vo2max`, `laps` (lapCount, only when > 1) |

The document also carries `more`: **every other** numeric summary field that is
present (non-null, non-zero), keyed by its Garmin key. This is the summary half of
the discovery guarantee.

- **The ignore list** lives in Python next to the distiller. It holds IDs, owner
  and device fields, timestamps, coordinates (`start*`/`end*` latitude and
  longitude), and every field already mapped above. Changing the list bumps
  `SESSION_DISTILL_VERSION`.
- **It lives in the stored document**, so the API keeps its rule that raw
  `summary_json` and `detail_json` never leave the server (archive-api spec).
  Nothing personal reaches the browser: no owner or display name, no profile URLs,
  no start coordinates.

### Maps for outdoor sessions

`sessions_missing_maps(conn)` mirrors `runs_missing_maps` for non-run activities
whose streams carry `lat`. The map step works through it after the run list, using
the existing `ensure_activity_map`, which is already type-agnostic, and the same
pacing.

The step shares the existing per-sync budget `MAPS_PER_SYNC = 10`, runs first (my
call), so the tile server sees no more traffic per night than today. The one-time
backfill is about 37 outdoor sessions for Felix and 2 for Max, mapped over the first
nights.

`maps_coverage` today counts every `activity_maps` row against GPS runs only. It
reports sessions on their own line.

### Telemetry: sessions carry their id

Each `otherSessions` entry gains `id`, the Garmin activityId (int), so the cockpit
can link straight to the page.

- `validate_data.validate_other_sessions` accepts `id` as an optional int. An old
  telemetry file without ids stays valid.
- The cockpit model already tolerates extra keys.
- Without an id, the cockpit links to the day lookup instead.

## API

- `GET /api/archive/activities/:id` stays as it is for runs. For a non-run it already
  returns the summary row plus `detail`, which is now the session document. It gains
  one field, omitted when absent:
  - **`day`**: the `daily_wellness` row for the activity's local date:
    `sleepScore`, `sleepHours`, `restingHr`, `hrvLastNight`, `hrvWeeklyAvg`,
    `hrvStatus`. These are plain renamed columns, never derived. This field is added
    for non-run activities only, so the run response stays byte-identical.
  - **Raw payloads stay on the server.** The archive-api rule holds, and the
    existing "no raw marker" test on the strength fixture keeps passing.
- `GET /api/archive/activities/:id/streams` is unchanged. It already serves any
  activity's stored streams.

## The page: `/activity/:id`

`serve.mjs` routes `/activity/:id` to `activity.dc.html`, the same way it routes
`/run/:id`. The offline/precache lists and `test_offline.mjs` name the new file. If
the loaded activity turns out to be a run, the page replaces the location with
`./run/:id`.

The layout follows the mockup Felix saw on 2026-12-14. It lives outside the repo
and is git-ignored:
`C:/Users/felix/Documents/Github/Splits/.superpowers/brainstorm/39192-1797272218/content/activity-page-v2.html`.

- The mockup shows three phone-width pages with real numbers. It only illustrates:
  where it and this text differ, the text wins.
- On the phone the page is one column. On desktop it is the same single column at
  the run page's content width.
- It works in all three themes and follows the app-shell and responsive contracts
  the other pages follow.

**Top, in this order:**

1. **Header.**
   - The title is the type's label.
   - The swatch is the kind colour for types that have a cockpit kind (strength,
     cross, other via `session_kind`); other types get no swatch.
   - The subtitle is weekday, date, start time and duration, followed by the
     activity's name when it is not just Garmin's generic one.
   - **Labels** extend `sessionLabel`'s names with a fallback that prettifies any
     type key (`indoor_cardio` → "Indoor cardio"). The cockpit's labels are
     unchanged.
2. **Facts row**, four numbers chosen by what is present:
   - with GPS distance: km · Ø km/h · Ø bpm · ↑ m
   - with power: Ø W · NP W · Ø bpm · kcal
   - otherwise: Ø bpm · max bpm · kcal · training effect
3. **Heart rate**: the HR stream on zone bands, drawn with the run page's track
   component.
   - The band edges come from `intensity.js` `zoneFloors`: the watch's `hrZones`,
     falling back to % of max HR. Garmin's `hrTimeInZone_k` uses the same edges, so
     the curve and the time-in-zones bar below cannot contradict each other (my
     call).
   - The run page's own 50–90 % bands are not touched.
4. **Time in zones**: a bar including "under Z1", with the minutes labelled.
5. **Type block**, the first that applies:
   - **route map** (basemap + track) when a map row exists, followed by speed and
     elevation tracks
   - **sets table** for strength. It shows "N sets · M reps — counted by the watch"
     and one row per exercise with a readable name, and folds `UNKNOWN` into
     "Not named". Without `exercises` it shows only the totals line.
   - **power curve and power zones** when `powerCurve` exists
   - **swim stats** for swims
6. **How fresh**: from `day`, sleep score and hours, HRV last night and its status,
   resting HR. When the `bb` stream exists it adds body battery at the start →
   end. The block is absent when there is no `day` and no `bb`.
7. **Effect**: training effect (aerobic and anaerobic, with Garmin's label),
   load, intensity minutes, kcal (active + resting), estimated sweat.

**Bottom, "Everything the watch recorded":**

- One track per stream column present, the known ones by name and units,
  `extra.*` under their Garmin key. They are stacked with one shared crosshair, as
  on the run page. HR appears here too, for crosshair context. `lat` and `lon` are
  the map, not tracks.
- Then a two-column list of every session-document field present (labelled), and
  every `more` field (labelled with its Garmin key).

## Entry points

- **Archive list.** Non-run rows link to `./activity/:id`. They currently render as
  plain rows by design ("only run rows carry a link"), and that archive-browser
  requirement changes.
  - The existing run test (`type === 'running'`) and the compare toggle stay
    exactly as they are. Every *other* row links to `/activity/:id`.
  - Treadmill and trail runs are plain rows today, so they will link to
    `/activity/:id`. That page's run redirect uses the same rule as
    `_RUN_TYPE_SQL` (contains "run", not "cycling") and sends them on to
    `/run/:id`. As a side effect, they become reachable.
- **Year grid.** "view this day →" is offered when a cell has run km *or* sessions.
  - **A cell with run km keeps today's path exactly.** `lookupDay` runs with
    `type=running`, and one run opens (live-dashboard: "One run SHALL open").
    `lookupDay` and its other callers are not touched: recent-run peek, run day,
    last run, race result.
  - **A session-only cell needs no lookup,** because the cell's sessions carry their
    `id` (telemetry):
    - One session navigates to `./activity/<id>`.
    - Several sessions show the existing chooser markup. It lists exactly the
      sessions the cockpit draws: session kinds, at least 5 min, no multisport legs.
    - Entries without an `id` (old telemetry) fall back to no drill, as today.
  - **A mixed day** (run + session) opens the run, as today. Its session is
    reachable from the week and the archive (my call; this keeps the one-run rule
    intact).
- **Week.** In an opened day's detail, each session line (added 2026-12-03) becomes
  a link to `./activity/<id>` when the entry has an `id`. Today `sessionsByDate`
  (`sport-kinds.js`) copies only date, kind, type, min and hr, so it must carry
  `id` too.

## Specs touched

These are OpenSpec deltas to write with the change:

| Spec | Change |
|---|---|
| `archive-api` | `day` on non-run activities; single-activity `detail` is the recent-run shape for runs and the session document (`kind: "session"`) for non-runs |
| `archive-browser` | non-run rows link |
| `activity-archive` | session streams, session distillation and session maps passes; coverage; course-lens calibration reads runs only |
| `live-dashboard` | year drill on session days; week session links; the `id` in `otherSessions` |
| `run-detail` | only a sentence that it stays runs-only, if it claims more |
| (new) `activity-detail` | the page itself |

## Testing expectations

- **Python.**
  - Session stream distillation: known columns, `extra` passthrough, `t`-only
    payloads, None without `t`.
  - Session document: each group's presence and absence, the `underZ1Min` rule,
    exercises, power curve.
  - The work lists exclude runs and the shelf.
  - The passes are idempotent.
  - Run streams and run distilled documents are byte-identical before and after.
  - The map work list includes outdoor sessions and stays bounded.
  - The validator accepts entries with and without `id`.
- **API.** A non-run response carries `day` and the session `detail` (with `more`),
  and no raw payload. A run response is byte-identical to before.
- **Course lens.** A session with `d`, `v` and `elev` streams never enters
  `calibration_observations`.
- **Page.** Using the fixture archive the page tests already use:
  - strength (with exercises and without them)
  - indoor bike with power
  - outdoor ride with map
  - elliptical
  - a type with an unknown stream key (shows under its key)
  - the run redirect
  - phone and desktop
  - the three themes
  - no page errors
- **Cockpit and archive.** Session-only day drill, the chooser with mixed
  activities, week session links, non-run archive links.
- **Real data before hand-off.** Screenshots of Felix's 11 Dec strength, an outdoor
  ride and an indoor ride, and Max's elliptical, from copies of both archives.

## Deployment

- No schema change.
- The first nightly after deploy distils streams and documents for every stored
  session locally (about 435 rows), then fetches maps for outdoor sessions, bounded
  per sync. A manual sync after deploy does the same.
- `garmin-data.js` gains `id` on sessions.

## Left to the builder

- The exact visual tuning (spacing, track heights, colours for the new tracks).
  Use the theme's `series*` tokens and never the zone or kind tokens.
- Human-readable names for Garmin exercise categories and subcategories. A
  prettified key is acceptable for anything not in a small map.
- Units and rounding per new stream column.
- How the chooser lists a mixed day.
