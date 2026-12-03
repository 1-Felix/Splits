## ADDED Requirements

### Requirement: The cockpit composes itself from the season phase
The cockpit SHALL read the season phase from `seasonOf(data, displayToday)` on every render and SHALL NOT read the plan's `race` directly. The plan's `race` MAY be absent or null and its `block` MAY be empty. The hero SHALL follow the phase: today in the open season and while building, the countdown in race week, the debrief once the race is run.

#### Scenario: No race and no block
- **WHEN** the plan carries `race: null` and an empty `block`
- **THEN** the cockpit renders an open season with every section and no error, and nothing on the page names a race

#### Scenario: A race passed long ago
- **WHEN** the live date is more than 14 days after the plan's race
- **THEN** the cockpit shows the open season, not a negative countdown and not the block's last week

#### Scenario: Building leads with today's session
- **WHEN** the live date falls in a block week before race week
- **THEN** the hero is today's planned session, with its size, target and zone

#### Scenario: Race week takes the hero
- **WHEN** the live date is within the seven days that end on race day
- **THEN** the hero is the countdown with those seven days drawn, today among them, and today is a one-line row beneath it

### Requirement: A season strip heads the cockpit
The cockpit SHALL open with a strip carrying the phase word (Open, Building, Race week, Race done), its facts, and a ribbon of weeks: plan as an outline, done kilometres as a fill, the current week marked now in the accent, races flagged, gate weeks ticked, and the open season ahead dotted. A gate SHALL be a session titled test, TT, time trial or benchmark, and not a pre-test. The countdown SHALL sit on the strip only while building.

#### Scenario: Building shows where you are
- **WHEN** the live date falls in week 2 of a 3-week block ending in a race 11 days away
- **THEN** the strip reads "Building", "Week 2 of 3", the block phase and "11 days", and the ribbon flags the race and ticks the time-trial week

#### Scenario: The open season ahead is drawn
- **WHEN** the cockpit renders in the open phase
- **THEN** the ribbon ends in a dotted line labelled "open"

#### Scenario: An easy day before a test is not a gate
- **WHEN** a session is titled "Easy + Strides · pre-TT"
- **THEN** its week carries no gate tick for it

### Requirement: An open season has no countdown, no goal and no red
Having no goal SHALL read as a normal state. In the open phase the cockpit SHALL show no countdown, no goal value or goal mark, no placeholder dash where a goal would be, and no red anywhere, neither the warning colour nor a red hue.

#### Scenario: Open season
- **WHEN** the cockpit renders in the open phase
- **THEN** no element shows a countdown, the text contains no "goal", and no computed colour on the page is red

### Requirement: Race done is a debrief
For 14 days after the race the hero SHALL be the debrief. A race-day run of at least 90 % of the race distance is the result, shown with its splits against the plan's race pace. Without one, the hero SHALL summarise the block and say what race day was, grading no result. Race day SHALL NOT repeat as the last run.

#### Scenario: A half run in full
- **WHEN** the race was a half marathon and race day holds a 21.2 km run in 1:58:30
- **THEN** the debrief shows 1:58:30, the goal, pace and heart rate, and the kilometre splits against a dashed line named "plan 5:41"

#### Scenario: A PB on race day
- **WHEN** the half marathon's best effort was set on race day
- **THEN** the result carries the PB mark

#### Scenario: A relay leg
- **WHEN** race day holds 5.2 km for a 21.1 km race
- **THEN** the hero is the block summary with "Race day 5.2 km", and no time is graded

### Requirement: Where you stand compares your best, your now and your goal
The cockpit SHALL place, for 5K, 10K, half and marathon on one pace axis, the best effort from `insights.bestEfforts` (minus the plan's `dataExclusions`), the current prediction, and, while building or in race week, the goal on the race's own distance only. The marathon's current value SHALL be a Riegel estimate from the half prediction with exponent 1.06, drawn dashed and labelled "est.". `personalBests` SHALL NOT be read for display.

#### Scenario: The goal sits on its distance
- **WHEN** the race is a half marathon with a goal
- **THEN** only the half row carries the goal flag

#### Scenario: An excluded effort is not a best
- **WHEN** the plan's `dataExclusions` names the activity behind the 5K best effort
- **THEN** the 5K row shows no best from that activity

### Requirement: The week is drawn in the plan grammar
The cockpit SHALL show seven days: the current plan week when it carries days, otherwise the last seven days. Each day SHALL draw its plan as an outline in its intensity zone and its done kilometres as a fill; a missed day SHALL be a dashed outline in the faint colour and never red; today SHALL be marked in the accent. A day with a plan SHALL be a button of at least 44 px that opens the day in place, under it. In race week the week is the hero's and is not repeated.

#### Scenario: A missed run is not an alarm
- **WHEN** a planned run day has passed with no kilometres
- **THEN** its outline is dashed in the faint colour and labelled missed for assistive technology

### Requirement: Any week of the season ribbon can be shown
The week section SHALL show any week of the season ribbon, picked with arrows, on the ribbon itself on a wide screen, or with a slider of the ribbon's weeks on a phone, and SHALL come back to this week in one activation. The week on show SHALL be marked on the ribbon and SHALL name how far it is from this week, its dates and its kilometres.

#### Scenario: Looking ahead
- **WHEN** the athlete presses the next-week arrow
- **THEN** the section reads "Next week" with the week's number, dates and planned kilometres, lists that week's sessions, each opening in place, marks the week on the ribbon and offers "Today" to come back

#### Scenario: The ribbon picks on a wide screen
- **WHEN** a pointer presses or drags along the season ribbon
- **THEN** the week under it is shown

#### Scenario: A slider picks on a phone
- **WHEN** a finger taps or drags along the slider in the week section
- **THEN** the week under it is shown; the slider takes arrow, Home and End keys and names the week for assistive technology, the arrows are at least 44 px, and a tap on the top ribbon still only shows its card

#### Scenario: The ribbon's ends
- **WHEN** the week shown is the ribbon's first or last
- **THEN** the arrow that way is disabled, and in the open season nothing ahead of this week can be picked

#### Scenario: A past week in the open season
- **WHEN** a week before this one is picked in the open season
- **THEN** it is a calendar week, Monday to Sunday, of the runs done, or the block week's plan when it was one

### Requirement: A plan week names its sessions
A plan week SHALL list its days as rows, each naming its session and its size: the kilometres run, else the kilometres or minutes planned.

#### Scenario: The week names its sessions
- **WHEN** the current plan week carries days
- **THEN** each day is a row with its session's title and size, and its plan and done kilometres drawn as a bar on the week's shared scale

### Requirement: Readiness names its ceiling and its doubts
The readiness section SHALL translate the status into the hardest zone it supports (prime Z5, high Z4, moderate Z3, low Z2, poor Z1), drawn as a "ready for" bracket over the zone scale with today's planned zone marked. A night under 3 hours of sleep SHALL be drawn dotted and tagged "suspect". A plan week under 60 % of the median of the plan's previous 8 weeks (the weeks actually run when the plan has none) SHALL read "planned low". A missing measure SHALL be omitted.

#### Scenario: A calibrating watch draws no bracket
- **WHEN** the sync writes `readiness.level` as null because the watch is still calibrating, even with a status of "Low"
- **THEN** the zone scale shows no "ready for" bracket

#### Scenario: Two hours of sleep is doubted, not believed
- **WHEN** last night's sleep reads 2.2 hours
- **THEN** that night is drawn as a dotted outline and the measure carries the "suspect" tag

#### Scenario: A taper is not detraining
- **WHEN** the race week plans 12 km and the plan's previous weeks have a median of 28 km
- **THEN** the load status reads "planned low"

#### Scenario: A return from injury is not detraining
- **WHEN** the plan's return week asks 6.2 km after weeks planned at a median of 13.9 km, and almost nothing was run for five weeks
- **THEN** the load status reads "planned low"

#### Scenario: A watch without resting HR
- **WHEN** readiness carries no resting HR
- **THEN** no resting-HR measure and no stray "bpm" render

### Requirement: The open season measures this week against your usual week
In the open phase the hero SHALL show this week's kilometres against your usual week: the interquartile band of the 26 complete weeks before this one, counted from the first week with a run, or "collecting data" under four such weeks. It SHALL show the days since your last hard run (10 minutes or more in Z4 and Z5) and your last long run (at least the smaller of 10 km and 1.5 times your median run day).

#### Scenario: A new account
- **WHEN** the daily kilometres hold no run in the last 26 complete weeks
- **THEN** this week shows "collecting data" and no usual band

#### Scenario: Days past the last sync are no data
- **WHEN** the live date is 34 days after the last sync and the sync day held a long run
- **THEN** the last long run reads 34 days ago, not nothing

### Requirement: The year of run days stays on the cockpit
The cockpit SHALL draw the last 52 weeks as one cell a day, with the total distance and the number of run days beside it. A run day's shade SHALL be its rank among the athlete's own run days in the window, in quarters, ties sharing the middle of their rank. On a phone it SHALL follow the week and open on today; on a desk it SHALL run across the page under the columns.

#### Scenario: The year on a desk
- **WHEN** the cockpit renders at 1440 px with `heatmapKm`
- **THEN** a "Last 52 weeks" row spans the page below the three columns, its cells drawn at the width they are shown at, and today's cell wears the accent

#### Scenario: The year on a phone
- **WHEN** the cockpit renders at 390 px
- **THEN** the year follows the week in a scroller that opens on today, and the page stays within three screens

#### Scenario: A year of short runs
- **WHEN** an athlete's run days are 2, 3, 4 and 5 km
- **THEN** they take the four shades from lightest to darkest, as 6, 9, 14 and 20 km runs would for another athlete

#### Scenario: Equal runs
- **WHEN** every run day is 4 km
- **THEN** every run day takes the third shade, not the lightest or the darkest

### Requirement: The cockpit's marks answer a pointer, a tap and the keyboard
Every cockpit mark that stands for more than its label SHALL carry a card with what it holds. The card SHALL show on hover and on keyboard focus, SHALL never leave the screen, and SHALL hide when the pointer leaves or the page scrolls.

#### Scenario: What the cards hold
- **WHEN** the viewer points at a ribbon week, a day, a zone, a night, a split, a pace-axis mark or the usual-week bar
- **THEN** the card holds, in turn: the week's dates, km against the plan, phase, race or gate; the day's plan, each run's km, pace and heart rate and its minutes per zone; the zone's name and bpm; the night's value; the split's pace, heart rate and zone; the mark's time, pace and date or source; the usual band and how it is measured

#### Scenario: Hovering a day
- **WHEN** the pointer rests on a day of the week that holds a run
- **THEN** one card names the day, the run's km, pace and heart rate and its minutes in each zone, and the day is highlighted

#### Scenario: A tap is a tap
- **WHEN** a finger taps a mark that is not inside a button
- **THEN** its card shows, and a second tap or a tap elsewhere puts it away
- **AND** a tap on a planned day's bar opens the day in place and shows no card over it

### Requirement: Whatever stands for a run leads to it
A run day's bar SHALL open the run in place, as an opened recent run shows it. When the archive is present, every mark that stands for a run SHALL lead to its page: a PB by the run that set it; an opened run day, the last run, an opened recent run and the race result by their date, looked up only when asked. One run SHALL open; several SHALL be listed in the section that asked. Without an archive nothing SHALL be a link.

#### Scenario: A run day's bar
- **WHEN** the viewer clicks the bar of a past day with a run
- **THEN** the run opens under the week, with its line, splits, minutes per zone and an Open run link, and nothing is fetched

#### Scenario: Open run
- **WHEN** the viewer follows Open run on a day with one run
- **THEN** that run's page opens, and the archive was asked about that day alone

#### Scenario: A PB
- **WHEN** the viewer clicks the 5K PB on Where you stand
- **THEN** the run that set it opens, with no lookup

#### Scenario: A day of two runs
- **WHEN** the viewer opens the race result and race day holds two runs
- **THEN** both are listed under the result, and nothing opens on its own

#### Scenario: No archive
- **WHEN** the instance has no archive
- **THEN** a run day still opens what the page holds, and no PB, day or row offers a link

### Requirement: A click on the year draws no ring
A click or a tap on the year grid SHALL focus it, so its arrow keys work from there, and SHALL draw no focus ring; the keyboard SHALL still draw one.

#### Scenario: Clicking a day
- **WHEN** the viewer clicks a day of the year
- **THEN** its card shows, no ring is drawn, and the arrow keys walk on from that day

### Requirement: A run day's bar shows how hard it was
A day bar SHALL split what was run by the minutes the day's runs spent in each heart-rate zone, easiest at the base (or the left, lying down), on the one intensity ramp; a day without zone minutes SHALL keep one fill in its zone.

#### Scenario: A mixed run
- **WHEN** a day's run spent 5, 20, 10 and 2 minutes in zones 1 to 4
- **THEN** its bar is four stacked fills in z1, z2, z3 and z4, each as tall as its share of the minutes

### Requirement: The zone scale states each zone's bpm
When the athlete's zones are known, the zone scale under today SHALL print each zone's heart-rate range under its name, and the ready-for bracket's card SHALL name the top bpm it allows.

#### Scenario: Zones from the watch
- **WHEN** `hrZones` carries five zones with `lo` and `hi`
- **THEN** each zone shows its range ("130–145") under "Z2", at no less than 11 px on a phone

## MODIFIED Requirements

### Requirement: Date-driven views follow the live clock
The dashboard SHALL compute a live "display-today" from the viewer's current local date and use it to derive the season phase, the countdown while a race is set, today's planned day, the week shown, and the current week on the season ribbon, rather than the date baked into telemetry at sync time.

#### Scenario: Countdown reflects the real date, not the last sync
- **WHEN** the dashboard is opened on a date later than the last sync date, before the race
- **THEN** the countdown is computed from the current local date and shows the correct number of days remaining

#### Scenario: Current day highlights without a manual edit
- **WHEN** the local date matches one of the plan week's dates
- **THEN** that day is marked today from its date, with no hand-edited `status` required

#### Scenario: Current training-block week highlights by date
- **WHEN** the local date falls within a block week's Monday–Sunday range
- **THEN** that week is marked now on the season ribbon and the weeks before it are drawn as past

#### Scenario: The season moves on by itself
- **WHEN** the local date passes the race by more than 14 days
- **THEN** the cockpit reads the open season with no edit to the plan

### Requirement: Planned workouts expand to a structured detail view
A planned day SHALL open its detail in place, directly under the week row, today's session or the race-week day that was activated, one day at a time; a second activation SHALL close it. A run day SHALL present its segments together with how the day went when compliance data exists. Non-run days SHALL show their title and descriptive detail. Opening a day SHALL be operable by keyboard.

#### Scenario: Expanding a quality run shows its segments and pace
- **WHEN** the viewer activates today's time-trial day in the week
- **THEN** the day opens under its row with its segments and its status, such as "done: 8.4 km", and no sheet opens

#### Scenario: Expanding a second day collapses the first
- **WHEN** one day is open and the viewer activates a different day
- **THEN** the first closes and only the newly activated day is open

#### Scenario: A non-run day expands without a pace breakdown
- **WHEN** the viewer activates a strength or cross-training day
- **THEN** the sheet shows its title and descriptive detail and no running pace breakdown

#### Scenario: Detail is keyboard operable
- **WHEN** a planned day has focus and the viewer activates it by keyboard
- **THEN** the sheet opens with focus inside it, and Escape closes it

### Requirement: Target pace is a first-class, always-visible field
Today's session SHALL show its target pace (and its zone when defined) as its own field without opening it. Days without a defined target pace SHALL omit the pace rather than show an empty or misleading value.

#### Scenario: Pace is visible without expanding the card
- **WHEN** today's run defines a target pace
- **THEN** the hero (or, in race week and race done, the today row) shows that pace as a distinct field

#### Scenario: Days without a target pace omit the indicator
- **WHEN** today is a strength session or a free day
- **THEN** no pace field is shown

### Requirement: Days carry compliance marks
The dashboard SHALL mark each day that has a compliance row with its status in the plan grammar: done kilometres as a fill inside the plan outline, a missed day as a dashed outline in the faint colour, never red. The status SHALL also be named for assistive technology and in the day's sheet, where a `partial` day SHALL name its reason (distance or intensity).

#### Scenario: A completed day is visibly done
- **WHEN** the data file's `compliance.days` marks a rendered date `done`
- **THEN** that day's bar is filled within its plan outline

#### Scenario: A partial day explains itself
- **WHEN** a rendered date is marked `partial` with reason `intensity`
- **THEN** the day's sheet names intensity as the reason

### Requirement: The cockpit renders complete without any API
The cockpit page SHALL render its full content from static files alone, served by the application's own origin. No cockpit surface SHALL require an API response to display, and no cockpit surface SHALL require a request to any third-party origin. API-dependent surfaces belong to non-cockpit pages. (The sync pill enriches with `/api/status` but the page SHALL be complete without it.)

#### Scenario: Cockpit under total API failure
- **WHEN** every `/api/*` route fails while static files serve
- **THEN** the cockpit renders all of its sections with correct data from the static files

#### Scenario: Cockpit with every third-party origin unreachable
- **WHEN** every request to an origin other than the serving origin is aborted
- **THEN** the cockpit renders the season strip, today, readiness, the last run, where you stand, the week, the coach note and recent runs, and the browser console reports no errors

### Requirement: The cockpit is scoped to now
The cockpit SHALL comprise the season strip, the phase hero, today, readiness, the last run, where you stand, the week, the year of run days, the coach note with up to three plan changes, and recent runs with their splits. It SHALL NOT carry the race trajectory, heart-rate zones, sleep, HRV or resting-HR charts, the training-block rail, KPI tiles, weekly volume, the monthly chart grid or the records feed; those render on the progress page.

#### Scenario: Long-game sections are on the progress page, not the cockpit
- **WHEN** the cockpit renders
- **THEN** it contains no trajectory, zone, sleep, HRV, resting-HR, block-rail or KPI section, and those render on `/progress`

#### Scenario: Everything the cockpit keeps behaves as before
- **WHEN** the viewer activates a recent run that carries detail
- **THEN** its splits, zone minutes and heart-rate drift open in place, and activating it again closes them

### Requirement: The readiness card displays its score and status
The readiness section SHALL render its numeric score and its status label as visible text at every width. The value is the section's headline.

#### Scenario: The score is visible
- **WHEN** the cockpit is rendered at any width and readiness data is present
- **THEN** the readiness score and its status label are rendered as visible, non-zero-sized text

#### Scenario: Absent readiness stays honest
- **WHEN** readiness data is absent
- **THEN** the readiness section is not rendered, and nothing on the page reads NaN, null or undefined

### Requirement: Coach long-form content is summarised, with the whole available in one activation
The cockpit SHALL show the coach's `athleteNote`, or the `headline` when there is none, clamped to two lines, and at most three plan changes, newest first, each one line: the entry's `line`, or else its first sentence. Plan changes dated after today SHALL wait for their day. The full note and every plan change SHALL be one activation away in the sheet. No coach content is removed.

#### Scenario: The cockpit is not dominated by coach text
- **WHEN** the cockpit is rendered at 390px with a long note and a deep log
- **THEN** the note is at most two lines, at most three plan changes show one line each, and the document is at most three viewport heights

#### Scenario: The athlete's own note leads
- **WHEN** the plan carries `coach.athleteNote`
- **THEN** the cockpit shows it, not the headline

#### Scenario: The headline stands in
- **WHEN** the plan carries no `coach.athleteNote`
- **THEN** the cockpit shows the headline

#### Scenario: The full text is one activation away
- **WHEN** the viewer activates "Full note" or "All plan changes (N)"
- **THEN** the sheet presents the complete note as paragraphs, or all N plan changes

### Requirement: The cockpit is composed for a phone
On a phone the cockpit SHALL be one reading order whose first screen, above the tab bar, holds the season strip, today, readiness with its score and the last run's numbers. The whole cockpit SHALL fit in three phone screens in every season phase. From 1100 px the strip SHALL run across the page with the sections in three columns beneath it; between the phone tier and 1100 px, two columns.

#### Scenario: Today is answered first
- **WHEN** the cockpit is opened at 390 × 844 in any season phase
- **THEN** the first screen carries the phase, today, the readiness score and the last run's numbers

#### Scenario: Block weeks stay comparable
- **WHEN** the season strip renders at 390px during a block
- **THEN** the ribbon draws the block's weeks side by side in one strip, so every week is visible at once

#### Scenario: Three screens at most
- **WHEN** the cockpit is opened at 390 × 844
- **THEN** its scroll height is at most three viewport heights

#### Scenario: Wide screens
- **WHEN** the cockpit is opened at 1440 px
- **THEN** the strip spans the page and three columns each carry at least one section, with no horizontal overflow

## REMOVED Requirements

### Requirement: Selecting a training-block week drives the THIS WEEK view
**Reason**: The cockpit no longer carries the training-block rail of one card per week; weeks are picked on the season ribbon instead (see "Any week of the season ribbon can be shown").
**Migration**: The full block, with its weeks, lives on `/progress` (progress-views).

### Requirement: Weeks without a detailed plan show a graceful placeholder
**Reason**: No week is selected on the cockpit any more. When the current plan week carries no days, the cockpit shows the last seven days instead.
**Migration**: Block weeks and their summaries are read on `/progress` (progress-views).

### Requirement: Race-prediction card shows the honest trajectory
**Reason**: The cockpit's prediction card is replaced by "Where you stand" (best, now and goal on one axis).
**Migration**: The trend and the Riegel-against-Garmin gap render with the race trajectory on `/progress` (progress-views: The race trajectory lives on the progress page while a race is set).

### Requirement: The cockpit charts the race trajectory
**Reason**: A long-range chart; the cockpit answers today.
**Migration**: The trajectory renders on `/progress` while a race is set (progress-views).

### Requirement: The trajectory card links each week to its anchoring run
**Reason**: The trajectory chart left the cockpit.
**Migration**: The chart and its behaviour moved to `/progress` (progress-views: The cockpit's long-range charts render on the progress page).
