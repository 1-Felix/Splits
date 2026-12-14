# activity-detail Specification

## Purpose

A page for every archived activity that is not a run, at `/activity/:id`:
strength, bike, swim, gym machines and everything else the watch records.
A curated top shows what the session was and how it went; the bottom shows
everything the watch recorded, so nothing it measured stays hidden. Runs keep
their own page at `/run/:id`.

## Requirements

### Requirement: Every session has a page at /activity/:id
The server SHALL serve the activity page at `/activity/<numeric id>` inside
the shared shell (topbar, themes, tab bar, installable manifest). The page
SHALL name itself with one `h1`: the session's type label.

#### Scenario: A strength session
- **WHEN** the viewer opens `/activity/<id>` of a strength session
- **THEN** the page renders with the heading "Strength" and a subtitle of
  weekday, date, start time, duration and, when it is not Garmin's generic
  "<place> <type>", the session's own name

### Requirement: A run opened here goes to the run page
When the requested activity is a run (treadmill and trail runs included), the
page SHALL replace its location with `/run/<id>` before rendering anything, so
Back skips the hop.

#### Scenario: A treadmill run from the archive
- **WHEN** the viewer opens `/activity/<id>` of a treadmill run
- **THEN** the browser lands on `/run/<id>`

### Requirement: The top tells what the session was, in a fixed order
The page SHALL render, top to bottom and each only when it has something to
show: the header with up to four facts (distance, speed and climb for a
session outdoors; power for one with a power meter, indoors too; heart rate,
calories and training effect otherwise); the heart-rate track over the session on the
zone bands Garmin counted that session's time in zones on, with a crosshair
whose readout names the moment, the heart rate and its zone; the time in each
zone including the time below the first ("below zones", never a second "Z1"),
where hovering or tapping a zone names the heart rate it covers and its
minutes; the type's own block — the route on its stored basemap with speed and
elevation, else the sets and reps the watch counted with one row per exercise,
else the power curve and the time in power zones, else the swim figures; how
fresh the athlete was that day (sleep, HRV, resting heart rate, body battery);
and what the session did (training effect, load, intensity minutes,
calories, estimated sweat, body battery).

#### Scenario: A lift
- **WHEN** the session is strength training with 18 sets and 162 reps over two
  exercises, one unnamed
- **THEN** the sets block reads "18 sets · 162 reps — counted by the watch" and
  lists both exercises, the unnamed one as "Not named"

#### Scenario: A lift without exercises
- **WHEN** the watch counted sets and reps but recorded no exercises and no
  streams
- **THEN** the sets block shows the totals and no exercise rows, and there is
  no heart-rate card

#### Scenario: An indoor ride with power
- **WHEN** the session carries average and normalised power, a power curve and
  the trainer's distance
- **THEN** its facts name "Ø W" and "NP W", not the trainer's km, and its type
  block draws the curve

#### Scenario: An outdoor ride
- **WHEN** the session's stream holds coordinates and a stored map record
- **THEN** the route draws on the archive's own tiles and the facts carry its
  speed in km/h

### Requirement: Absent is absent
A value the watch did not record SHALL be left out — no zero, no dash, no
empty card. A card with nothing to show SHALL not render.

#### Scenario: No wellness for the day
- **WHEN** the day has no wellness row and the session has no body-battery
  stream
- **THEN** there is no freshness card

#### Scenario: No strap
- **WHEN** a ride's heart-rate stream holds nothing but 0
- **THEN** there is no heart-rate card, no time in zones and no heart-rate
  track: a stream of zeros is no sensor, not a reading

#### Scenario: The bands are the session's own
- **WHEN** a strength session was counted on the watch's default zones (Z1
  from 115 bpm) while the athlete's runs use the running zones (Z1 from 117)
- **THEN** the heart-rate card's bands start at 115, and the Z1 chip reads
  "Z1 · 115–141 bpm · 7′"

#### Scenario: No edges, no bands
- **WHEN** Garmin's zone edges for the session have not been fetched yet
- **THEN** the heart-rate track draws without bands and claims none, and a
  zone reads its name and minutes only

#### Scenario: Reading the heart rate
- **WHEN** the viewer moves along the heart-rate track
- **THEN** its readout names the moment, the heart rate and the zone it falls
  in, and the stack below shows the same moment without a second live readout

#### Scenario: Minutes of nothing
- **WHEN** a zone holds 0 minutes
- **THEN** the zone bar has no segment and no label for it

### Requirement: Everything the watch recorded is on the page
Below the curated top the page SHALL draw one track per recorded stream —
including streams it has no name for, under Garmin's own key — on one shared
time axis with one crosshair whose readout names the moment and every track's
value, and SHALL list every recorded summary value, including those it has no
label for under their own key.

#### Scenario: An unknown stream
- **WHEN** the session's stream carries a metric the page has no name for
- **THEN** it draws as a track labelled with Garmin's key

#### Scenario: One crosshair
- **WHEN** the viewer moves along any track
- **THEN** every track's crosshair stands at the same moment and the readout
  lists one value per track

### Requirement: The page holds its states honestly
The page SHALL say "Unknown activity" for an id the archive does not hold,
"Archive offline" when the archive cannot be reached, and, for a session whose
document is not distilled yet, render its header from the summary with the
note "This session isn’t processed yet — the next sync adds its details."

#### Scenario: Not processed yet
- **WHEN** a session's summary is archived but its document is not
- **THEN** the header renders and the note says the next sync adds its details

#### Scenario: Unknown id
- **WHEN** the viewer opens an id the archive does not hold
- **THEN** the page says "Unknown activity"

### Requirement: The page fits a phone
At 390 px wide the page SHALL not scroll sideways.

#### Scenario: A route on a phone
- **WHEN** an outdoor ride opens at 390 × 844
- **THEN** the document's scroll width is at most 390 px

### Requirement: Sessions are reachable from where they show
The archive's rows, the cockpit year's session days and the week's opened
days SHALL link to `/activity/<id>` as the archive-browser and live-dashboard
specs state.

#### Scenario: From the archive
- **WHEN** the viewer activates an elliptical session's archive row
- **THEN** its activity page opens
