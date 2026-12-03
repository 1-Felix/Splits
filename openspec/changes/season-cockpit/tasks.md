# Tasks: season cockpit

## 1. Season model
- [x] 1.1 `season.js` pure phase derivation + `test_season.mjs`.

## 2. Plan contract
- [x] 2.1 `plan-io.mjs` CHECK_SCRIPT: `race` absent/null allowed; empty `block` allowed when no race; validate `coach.athleteNote` (string, ≤320 chars), `coach.log[].line` (string, ≤100 chars), `dataExclusions` (array of `{activityId, reason}`).
- [x] 2.2 `validate_data.py` accepts the same shapes (`race` null no longer crashes).
- [x] 2.3 `plan-data.default.js` documents the new optional fields.
- [x] 2.4 Delta specs: plan-sync, coach-loop.

## 3. Data exclusions in the sync
- [x] 3.1 `insight_metrics` and its callers drop `dataExclusions` activities from records, best efforts, records feed and trajectory anchors; the next-best effort takes the place.
- [x] 3.2 The briefing's block "records fell" honours the same list.
- [x] 3.3 Tests + delta spec insight-metrics.

## 4. Cockpit recomposition
- [x] 4.1 Cockpit reads the season result; no direct `D.race` reads remain.
- [x] 4.2 First screen: season line, today, last run, readiness.
- [x] 4.3 Open hero (free day, this week vs your usual week, days since hard and long); Where you stand in every phase; race-done debrief.
- [x] 4.4 The week (one named row a day in a plan week), coach note + one-line plan changes, compact block bar, fitness numbers, recent runs; ≤3 phone screens.
- [x] 4.5 Rewrite the tests that pinned the old composition; delta spec live-dashboard.

## 5. Progress hosts the moved sections
- [x] 5.1 Race trajectory, HR zones, sleep, HRV, resting HR, full block rail on `/progress`.
- [x] 5.4 The year of run days back on the cockpit (Felix's review): after the week on a phone, across the page on a desk; its drill and keys move with it.
- [x] 5.5 Year shades rank each athlete's own run days in quarters (Max's grid was nearly all the lightest shade under the fixed 6/9/14 km steps).
- [x] 5.2 Collecting state for thin charts (chart policy `minPoints`).
- [x] 5.3 Progress reads the season result; tests; delta spec progress-views, chart-engine.

## 6. Visual language
- [x] 6.1 Pick the direction from the prototype bake-off; record it in `notes.md`.
- [x] 6.2 Tokens in `topbar.js` THEMES, intensity scale, type rules; `test_palette.mjs`.
- [x] 6.3 Apply to every page.

## 6b. Marks carry their detail (Felix's review)
- [x] 6.4 `cockpit-tip.js`: one card for every mark, on hover, focus and tap; never over a button's tap.
- [x] 6.5 Day bars split by minutes per zone; the zone scale prints bpm; cards on ribbon weeks, days, zones, nights, splits, the pace axis and the usual week.
- [x] 6.6 Run links: a run day's bar opens the run in place (the recent-run view); PB marks link by activity id; opened run days, the last run, opened recent runs and the race result look their date up (one run opens, several list in place); no archive, no link.
- [x] 6.7 A mouse or touch focus on a chart draws no ring; the keyboard keeps it.

## 6c. Any week on show (Felix, after go-live)
- [x] 6.8 `cockpitModel(D, today, { weekMon })`: the week on show and its `nav` (title, dates, km, prev/next within the ribbon); the ribbon marks it.
- [x] 6.9 Week heading with arrows and "Today"; a wide screen picks on the ribbon (press or drag), a phone on a slider of the ribbon's weeks in the week section.

## 7. Coach skill
- [x] 7.1 `/coach` write contract: `athleteNote` (second person, ≤3 sentences, plain words) and a `line` on every new log entry.

## 8. Data patch (applied 2026-12-03)
- [x] 8.1 A patch for both live plan files: athlete notes, log lines, Max's `dataExclusions`.

## 9. Verification
- [x] 9.1 `pnpm test`, `pnpm run test:layout`, pytest all green.
- [x] 9.2 Screenshots of every phase for both athletes at 390 and 1440, before and after.
- [x] 9.3 Real-phone check on both instances (carried from make-mobile-native 10.7) after deploy.
