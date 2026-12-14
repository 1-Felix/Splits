# archive-api Specification

## Purpose
A read-only window onto the activity archive: two zero-dependency `node:sqlite` endpoints that select, shape, and paginate stored rows — no domain formulas, no writes, fail-soft 503s that never take the server down.
## Requirements
### Requirement: Read-only activity listing over promoted columns
The server SHALL expose `GET /api/archive/activities` returning archived
activities as JSON rows built from promoted columns only (activity id, local
start time, type, distance, duration, average HR, average cadence, elevation
gain). The endpoint SHALL support filtering by activity type, calendar year,
date range, and case-insensitive name substring; the name filter SHALL be
parameterized and wildcard-safe (literal `%`, `_`, and `\` in the query match
themselves). Filters SHALL combine as AND, and the reported total SHALL count
the filtered set. The endpoint SHALL return rows newest-first and SHALL
paginate with a bounded page size. Non-GET methods SHALL be rejected.

#### Scenario: Listing the runs of a year
- **WHEN** a client requests `/api/archive/activities?type=running&year=2025`
- **THEN** the response contains only 2025 running activities, newest-first,
  with promoted-column fields and a pagination cursor or offset when more rows
  exist

#### Scenario: Searching by name
- **WHEN** a client requests `/api/archive/activities?q=sonthofen`
- **THEN** the response contains only activities whose name contains
  "sonthofen" case-insensitively, and the reported total counts that filtered
  set

#### Scenario: Wildcard characters match literally
- **WHEN** a client requests the listing with a `q` value containing `%` or `_`
- **THEN** those characters match only themselves in activity names and the
  query executes parameterized, never interpolated into SQL

#### Scenario: Name search combines with other filters
- **WHEN** a client requests `?type=running&year=2026&q=tempo`
- **THEN** the response contains only 2026 runs whose names contain "tempo",
  and total, limit, and offset describe that combined filter

#### Scenario: Pagination is bounded
- **WHEN** a client requests a page size above the server's maximum
- **THEN** the server clamps to its maximum page size rather than returning an
  unbounded result

#### Scenario: Write methods are rejected
- **WHEN** a client sends `POST`, `PUT`, or `DELETE` to an archive endpoint
- **THEN** the server responds with a method-not-allowed error and no state
  changes

### Requirement: Single-activity endpoint serves the established distilled detail contract
The server SHALL expose `GET /api/archive/activities/:id` returning the
activity's promoted summary plus its stored distilled detail. For a run the
detail SHALL be exactly the shape `garmin-data.js` uses for recent runs
(`splits`, `hrSeries`, `driftBpm`, `zoneMin`, `tempC`, `te`, `load`,
`elevGain`, `splitShape`), so existing drill-down consumers work on any
archived run. For any other activity the detail SHALL be its stored session
document (`kind: "session"`), served as stored. Activities without a stored
distilled detail SHALL return their summary with a null detail. When the
activity has a stored map record, the response SHALL additionally carry a
`map` field with the zoom, tile rect, and crop box (`z`, `x0`, `y0`, `x1`,
`y1`, `cropX`, `cropY`, `cropSize` — the crop in world pixels at zoom `z`);
activities without a map record SHALL omit the field. Raw Garmin payloads
(`summary_json`, `detail_json`) SHALL NOT be exposed by any endpoint.

#### Scenario: An archived run opens like a recent run
- **WHEN** a client requests `/api/archive/activities/<id>` for a run with
  stored distilled detail
- **THEN** the response's detail object has the same shape as a recent run's
  `detail` in `garmin-data.js`

#### Scenario: Unknown id
- **WHEN** a client requests an id not present in the archive
- **THEN** the server responds 404 with a JSON error body

#### Scenario: A session opens with its session document
- **WHEN** a client requests a strength session whose session document is
  stored
- **THEN** the response's detail is that document, with `kind: "session"`

#### Scenario: An activity without distilled detail degrades to its summary
- **WHEN** a client requests an activity whose detail has not been distilled
  yet
- **THEN** the response carries the promoted summary and a null detail, not an
  error

#### Scenario: Raw payloads stay server-side
- **WHEN** any archive endpoint response is inspected
- **THEN** it contains no raw Garmin `summary_json`/`detail_json` content

#### Scenario: A mapped run carries its rect
- **WHEN** a client requests an activity that has a stored map record
- **THEN** the response carries `map` with `z`, `x0`, `y0`, `x1`, `y1`,
  `cropX`, `cropY`, `cropSize`, and an activity without a map record carries
  no `map` field

### Requirement: A session carries the day it started on
For an activity that is not a run, the single-activity response SHALL carry a
`day` object read from that calendar day's stored wellness row — `sleepScore`,
`sleepHours`, `restingHr`, `hrvLastNight`, `hrvWeeklyAvg`, `hrvStatus` — with
each value the row does not hold omitted. A run's response, a day without a
wellness row, and an archive without the wellness table SHALL carry no `day`;
none of them is an error.

#### Scenario: A lift on a recorded morning
- **WHEN** a client requests a strength session started on a day whose
  wellness row holds sleep, HRV and resting heart rate
- **THEN** the response carries `day` with those values under the names above

#### Scenario: An older wellness row
- **WHEN** the day's row predates the sleep-score and HRV columns
- **THEN** `day` holds only the values the row has, e.g. `restingHr` and
  `sleepHours`

#### Scenario: No wellness for the day
- **WHEN** the day has no wellness row, or the archive has no wellness table
- **THEN** the response is 200 and carries no `day`

#### Scenario: Runs carry no day
- **WHEN** a client requests a run
- **THEN** the response carries no `day`

### Requirement: The API performs no derivation
Archive endpoints SHALL only select stored rows, rename/shape fields, filter,
and paginate. Domain formulas (drift, zones, efforts, projections) and domain
policy (e.g. records are outdoor-only) SHALL NOT be implemented in the server;
all derived values it returns MUST be read from columns the Python sync wrote.

#### Scenario: Distilled detail is served verbatim
- **WHEN** the single-activity endpoint returns a detail object
- **THEN** it is the stored `detail_distilled_json` content unmodified, not a
  server-side recomputation

### Requirement: Archive endpoints are fail-soft and never take the server down
Archive endpoints SHALL respond with a JSON error body and never take the
server down when the archive is unusable, distinguishing two states: when no
archive database file exists at the configured path, endpoints SHALL return
404 with a "no archive on this instance" body (the instance is not
provisioned with an archive — e.g. ingest-fed before the ingest archive is
built); when the database file exists but cannot be opened, is busy under a
writer's lock, or the runtime lacks a SQLite driver, endpoints SHALL return
503 with an "archive unavailable" body (an outage). In both cases every other
route (pages, data files, existing APIs) continues to work. The server MUST
NOT fail to boot for any archive-related reason.

#### Scenario: Missing database is "not provisioned", not an outage
- **WHEN** no archive database file exists at the configured path
- **THEN** archive endpoints return 404 with a "no archive on this instance"
  body and the dashboard pages still serve

#### Scenario: Existing but unopenable database is an outage
- **WHEN** the database file exists but cannot be opened
- **THEN** archive endpoints return 503 with an "archive unavailable" body

#### Scenario: Busy under the sync writer
- **WHEN** a request arrives while the sync holds the database's write lock
- **THEN** the endpoint returns either a correct result or 503 — never a
  partial or corrupt payload

#### Scenario: Runtime without a SQLite driver
- **WHEN** the server runs on a Node version without `node:sqlite` and the
  database file exists
- **THEN** the server boots normally, serves all pages, and archive endpoints
  return 503

### Requirement: The API opens the database read-only
Archive endpoints SHALL open the database in read-only mode per request and
release the handle after responding, never holding a long-lived connection
across the sync's write transactions and never executing a write statement.

#### Scenario: No writes from the web server
- **WHEN** any archive endpoint executes
- **THEN** the database file's content is unchanged by the request

### Requirement: Archive location is configurable and never SQLite-over-SMB by default flow
The API SHALL read the archive from the configured data directory by default
and SHALL honor an override environment variable (`SPLITS_ARCHIVE_DIR`) so a
developer working against a network-mounted data directory can point the API
at a local archive copy. Documentation SHALL state that running SQLite over an
SMB mount is unsupported.

#### Scenario: Container reads the canonical volume copy
- **WHEN** the server runs in the container with the data volume mounted
- **THEN** archive endpoints serve from the volume's `activity-archive.db`

#### Scenario: Dev-against-mount uses a local archive
- **WHEN** `SPLITS_ARCHIVE_DIR` points at a local directory while the data
  directory is a network mount
- **THEN** archive endpoints read the local copy while `garmin-data.js` and
  `plan-data.js` still serve from the mounted data directory

### Requirement: Single-activity streams endpoint serves the stored stream verbatim
The server SHALL expose `GET /api/archive/activities/:id/streams`, returning the
run's stored column-oriented sample stream exactly as the sync wrote it. The
endpoint SHALL derive nothing — no downsampling, no reshaping, no computed
metric — and SHALL NOT serialize raw `summary_json` or `detail_json` into any
response. The activity id SHALL remain strictly numeric.

#### Scenario: A run's stream is served
- **WHEN** a client requests the streams endpoint for an archived run holding a
  stream
- **THEN** the response is the stored stream, unmodified

#### Scenario: A run without a stored stream
- **WHEN** a client requests the streams endpoint for an archived run holding no
  stream
- **THEN** the response is 404 and no stream is computed on the fly

#### Scenario: A non-numeric id is rejected
- **WHEN** a client requests the streams endpoint with a non-numeric id
- **THEN** the response is 404 and no query is issued

#### Scenario: Raw payloads never leave the server
- **WHEN** any archive endpoint responds
- **THEN** no raw Garmin payload appears in the response body

### Requirement: Stream responses are compressed
The streams endpoint SHALL be served through the server's content-negotiated
compression, so a full-resolution run stream crosses the wire at a fraction of
its serialized size.

#### Scenario: A compressing client receives a compressed stream
- **WHEN** a client requests a run's streams with `Accept-Encoding: gzip`
- **THEN** the response carries `Content-Encoding: gzip` and decodes to the
  stored stream

### Requirement: Streams endpoints are fail-soft and perform no writes
The streams endpoint SHALL follow the archive API's failure contract: a
missing database file SHALL yield 404 ("no archive on this instance"), an
existing-but-unopenable or locked database SHALL yield an honest 503 rather
than a partial payload or a server crash, and no archive request SHALL write
to the database.

#### Scenario: The archive is locked by the sync
- **WHEN** the streams endpoint is requested while the database is write-locked
- **THEN** the response is 503 with an "archive unavailable" body and the server
  keeps serving pages

#### Scenario: No archive database on this instance
- **WHEN** the streams endpoint is requested and no archive database file exists
- **THEN** the response is 404 with a "no archive on this instance" body

#### Scenario: The database is never written
- **WHEN** a sequence of streams requests is served
- **THEN** the database file's bytes are unchanged

### Requirement: Run-metrics rows are served verbatim over a bounded date range
The server SHALL expose `GET /api/archive/run-metrics?from=<date>&to=<date>`
returning, for each running activity whose local start date falls within the
range, one row joining the activity's promoted identity columns (activity id,
local start time, name, distance, duration, treadmill flag) with its stored
`run_metrics` band-aggregate and display columns (`refhr_time_s`,
`refhr_dist_m`, `refhr_pace_s_per_km`, `refpace_time_s`,
`refpace_cadence_spm`, `metrics_version`) — verbatim, newest-first. A running
activity without a `run_metrics` row SHALL appear with null metric fields
rather than being omitted. Both range parameters SHALL be required and spans
longer than 92 days SHALL be rejected with a client error; within that bound
the response SHALL NOT paginate. Non-GET methods SHALL be rejected. The
endpoint SHALL inherit the archive API's existing contracts: read-only
per-request database access, fail-soft 503 behavior, no derivation, and no
raw Garmin payloads in any response.

#### Scenario: A month's evidence rows are served
- **WHEN** a client requests `/api/archive/run-metrics?from=2026-03-01&to=2026-03-31`
- **THEN** the response holds one row per March running activity, newest-first,
  each carrying the promoted identity fields and the stored metric columns
  unmodified

#### Scenario: A run not yet analysed appears with nulls
- **WHEN** the range contains a running activity that has no `run_metrics` row
- **THEN** that activity appears in the response with null metric fields, not
  omitted and not computed on the fly

#### Scenario: An oversized span is rejected
- **WHEN** a client requests a range spanning more than 92 days, or omits
  `from` or `to`
- **THEN** the server responds with a client error naming the constraint and
  issues no unbounded query

#### Scenario: The endpoint derives nothing
- **WHEN** the response's metric fields are compared with the stored
  `run_metrics` columns
- **THEN** they are identical — no value in the response was computed by the
  server

#### Scenario: Fail-soft under a missing or locked archive
- **WHEN** the archive database is missing or write-locked at request time
- **THEN** the endpoint responds 503 with a JSON error body while every other
  route keeps serving

### Requirement: Stored map tiles are served same-origin as images
The server SHALL expose `GET /api/archive/tiles/:z/:x/:y.png` returning the
stored tile blob with an `image/png` content type and long-lived cache
headers. A tile not present in the store SHALL return 404. The endpoint SHALL
be read-only, GET-only, and fail-soft like the other archive endpoints: an
unreachable archive yields a 503 without taking the server down.

#### Scenario: A stored tile is served from our origin
- **WHEN** a client requests `/api/archive/tiles/<z>/<x>/<y>.png` for a stored
  tile
- **THEN** the response is the PNG blob with `image/png` and cache headers,
  served from the application's own origin

#### Scenario: A missing tile is a quiet 404
- **WHEN** a client requests a tile coordinate not in the store
- **THEN** the server responds 404 without error noise or side effects

### Requirement: Read-only block listing
The server SHALL expose `GET /api/archive/blocks` returning all `block_lens`
rows newest race first, each as promoted columns (`race_date`, `race_name`,
`lens_version`, `is_complete`, `updated_at`) plus the headline summary slice
of the stored document. The endpoint SHALL select and shape stored rows only —
no derivation at request time, no writes.

#### Scenario: Blocks are listed newest first
- **WHEN** `GET /api/archive/blocks` is requested with three stored blocks
- **THEN** the response lists all three ordered by race date descending, summaries only

#### Scenario: Empty table is a normal response
- **WHEN** no `block_lens` rows exist
- **THEN** the endpoint returns an empty list with status 200

### Requirement: Read-only single-block document
The server SHALL expose `GET /api/archive/blocks/:raceDate` returning the
stored `block_json` document verbatim for the block with that race date, 404
when no such block exists, and the established fail-soft 503 when the archive
is unavailable — the server process SHALL never crash on archive failure.

#### Scenario: Full document by race date
- **WHEN** `GET /api/archive/blocks/2026-08-09` is requested and that block exists
- **THEN** the response is the stored lens document verbatim

#### Scenario: Unknown race date
- **WHEN** the race-date key matches no stored block
- **THEN** the server responds 404 with a JSON error body

#### Scenario: Archive away
- **WHEN** the archive database is missing or unreadable
- **THEN** both block endpoints respond 503 fail-soft and the server keeps serving

### Requirement: Read-only course document
The server SHALL expose `GET /api/archive/course/:courseId` returning the stored
course document verbatim, 404 when no such course exists, and the established
fail-soft 503 when the archive is unavailable. The endpoint SHALL select and
shape stored rows only — no derivation at request time, no writes — and the
server process SHALL never crash on archive failure.

#### Scenario: The stored document is served verbatim
- **WHEN** `GET /api/archive/course/493447940` is requested and that course exists
- **THEN** the response is the stored course document verbatim

#### Scenario: Unknown course id
- **WHEN** a course id with no stored row is requested
- **THEN** the endpoint returns 404

#### Scenario: Archive away is fail-soft
- **WHEN** the archive database is unavailable
- **THEN** the endpoint returns 503 and the server keeps serving other routes

#### Scenario: No derivation at request time
- **WHEN** the endpoint handles a request
- **THEN** it performs only a SELECT against the stored course row, computing no profile, calibration or pace table

### Requirement: Served interval documents carry their lens version
Every read serving an interval document or a derived listing row SHALL
include the stored `lens_version` (as `lensVersion`) so a consumer can
detect a document computed by an older engine between an `INTERVAL_VERSION` bump
and the next sync. The API SHALL NOT filter stale documents out — availability
across a version bump is preserved and staleness is the consumer's decision.
This matches the existing block and course endpoints, which already expose their
version.

#### Scenario: Single-run interval read exposes the version
- **WHEN** a client reads a run's interval document by activity id
- **THEN** the response carries `lensVersion` alongside the document

#### Scenario: Archive listing exposes the version per run
- **WHEN** a client reads the archive run listing
- **THEN** each row that carries interval-derived fields also carries that
  document's `lensVersion`

#### Scenario: Stale documents are served, not hidden
- **WHEN** the stored document's `lens_version` is older than the engine's
  current `INTERVAL_VERSION` (a bump has happened, the sync has not yet run)
- **THEN** the document is still served, with its older `lensVersion` visible
