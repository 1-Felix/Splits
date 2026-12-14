# Other workouts on the cockpit — design

2026-12-03 · brainstormed with Felix (decisions marked **Felix**; my calls marked **call**)

## Intent

The cockpit only shows runs. Both watches record more: Felix lifts about twice a week
(104 strength days against 144 run days in the last 52 weeks), and Max's rebuilt plan
now carries a Monday bike (his indoor rides on 2026-11-15 and 2026-11-24 are already
in his archive). Felix and Max want the whole training week visible. The main place is
the GitHub-style year grid ("Last 52 weeks"). The week is the second place.

Nothing new has to be fetched. Both archives already hold every Garmin activity
(`activities.type_key`). Only the dashboard telemetry (`garmin-data.js`, built by
`sync_garmin.build_data`) filters to runs (`is_run`, `fetch_heatmap`).

## Goals

- The year grid shows strength, bike and other-sport days, each in its own colour.
  Runs look exactly as they do today.
- The week shows non-run sessions, both the open-phase "Last 7 days" bars and the
  plan-week rows.
- Hovering or tapping a day names what was done ("Strength · 59 min · 116 bpm").
- This works on both instances and in all three themes (paper, night, bands).

## Non-goals

- No detail page or drill for a non-run session. Only run days open a run, as today.
- No change to: Recent runs, `/run`, `/progress`, `/archive`, `/course`, plan
  compliance scoring (`plan_compliance.py`, `COMPLIANCE_VERSION`), block lens,
  briefing, coach.
- No archive schema change and no new Garmin calls.
- No load, intensity or zone reading for strength or bike.
- Non-run days get no shading ramp. Their colour is flat, whatever the duration.

## Anti-goals

These would make the change a failure even if it technically works:

- **The runs must stay in front.** Felix has nearly as many strength days as run
  days. A loud colour would drown the run grid. This is why the tints are muted.
- **No non-run mark may read as a heart-rate zone.** The paper bike tint is the
  zone-1 amber. Wherever zone fills are drawn, a non-run mark must never touch one.
  This is why the week tiles sit below the baseline.
- **Minimal prose.** This is Felix's standing rule: labels and numbers only, no
  explanatory sentences.
- **No run statistic may change.** That means Distance, Run days, the shade ranking,
  weekly km, usual week, last long run, the hard-run lookup, compliance and the
  season ribbon.

## Approaches considered (data path)

1. **The sync emits a compact session list in the telemetry. Felix picked this one.**
   It is the same path `heatmapKm` takes, so it works offline, works on the phone
   app shell, and the grid and the week read from one source. New sessions appear
   at the next sync, as runs do.
2. **The cockpit queries the archive API at render.** Nothing in the sync changes.
   But the cockpit's first render would depend on the archive (`archiveAvail` can be
   false). There would be a loading state, and offline the sessions would be
   missing.
3. **Widen `heatmapKm` into per-day objects that carry every sport.** This is the
   cleanest model. But about 20 test files, `validate_data.py`, `ingest_builder.py`
   and `season-rules.dailyKm` consume it. That is a lot of churn for no visible gain.

## Decisions

### Encoding (Felix: option A)

- A run day keeps its ink `hm1…hm4` shade by km rank.
- A strength, bike or other day is a flat cell in that kind's colour.
- A day with a run and another session is **split on its diagonal**. The run's shade
  takes the upper-left triangle, the other kind's colour the lower-right.
- A day with two or more non-run kinds and no run shows the kind with the most
  minutes. With a run, it shows the run plus the longest other kind. The hover card
  always lists everything. **call**

### Palette (Felix: option B, "design colours, muted")

Every colour comes from the theme's own tokens, tinted so the runs keep the lead:

- strength is the theme's **accent**, tinted toward the panel
- bike is the theme's **lightest zone mark**
- other is a neutral, warm paper tone that must stay clearly apart from the
  `hm` ink ramp (in the first mockup, plain grey was confusable with light run days)

| token role | paper (as Felix saw it) | night | bands |
|---|---|---|---|
| strength | `#9CAAE3` (accent `#2141CF` at ~.42 over panel) | `#5D732B` (accent lime at .40) | `#F6D1C3` (accent at .25) |
| bike (`cross`) | `#E1A447` (= z1) | `#724F37` (= z1) | `#DFA3BF` (= z1) |
| other | `#C9BFA6` | `#3F3A2C` | `#BDB49C` |

Night is **not** what Felix saw in the mockup (`#667E2D` / `#A26239`). The repo's own
validator puts that pair at ΔE 2.3 for deuteranopia, so a red-green colour-blind
viewer would see strength and bike days as the same colour. The values above keep the
rule (accent tint, lightest zone mark, warm neutral) and pass. Bike moves from z2 to
z1, which is a darker shade of the same hue and quieter, so the runs stay in front.
Felix sees night again at the hand-off screenshots. **call**

Binding checks for these tokens go in `test_palette.mjs`, computed with
`tools/validate-palette.mjs`. **call**

- Protan and deutan ΔE between the three kind tokens is at least 12. Paper is 42,
  night 13.7, bands 12.7.
- Each kind token against every `hm0…hm4` step is at least 8. Paper is 14.5, night
  12.1, bands 15.5.
- Today's accent ring against the strength token has a contrast of at least 3:1.
  Paper is 3.41, night 4.2, bands 3.04.
- These are **not** binding: the lightness band, the chroma floor, and contrast
  against the panel. Muted tints fail them on purpose. The secondary encoding is the
  swatch-labelled facts and the hover card.

These become three new theme tokens in `topbar.js`. They need a role line in the
token-roles comment: "other-sport day marks only; never a series, a zone or a
status". The bike token is a separate token, even where its value equals z1, so the
roles stay one token each. **call**

### Which activities count (call, played back and accepted)

- **The kinds must agree with compliance.** `run`, `cross` (cycling and biking,
  indoor and outdoor) and `strength` come from `plan_compliance.kind_for_type`.
  Import it, never duplicate it, so the plan's ticks and the grid never disagree.
- **`other` is a whitelist:** hiking, swimming (`open_water_swimming`,
  `lap_swimming`, any `*swimming*`), `multi_sport`, and the gym's cardio machines
  `elliptical`, `indoor_rowing` and `stair_climbing` (added 2026-12-14 after Max's
  first Crosstrainer session). Everything else stays out:
  walking, `e_sport`, breathwork, and any type key not listed. That way a new odd
  Garmin type does not leak in.
- **Floor:** a session shorter than 5 min is dropped. Felix's archive has a 1-minute
  "strength" start on 2026-07-02.
- `multi_sport` may arrive together with its child legs as separate activities. If
  it does, the builder avoids double-counting minutes. The day still shows one
  colour.

### Telemetry contract (call)

`garmin-data.js` gains one **optional** key, suggested name `otherSessions`. It is a
list in date order, one entry per non-run activity in the `HEATMAP_DAYS` window that
ends on `today`:

```js
{ date: "2026-12-01", kind: "strength" | "cross" | "other", type: "strength_training", min: 59, hr: 116 | null }
```

- `kind` uses the plan's vocabulary (`cross`, not `bike`), so a planned `cross` day
  and an actual `cross` session join without translation. The UI labels it
  **"Bike"**, because `kind_for_type` maps only cycling to `cross`.
- `type` is Garmin's raw `typeKey` and is required. It exists so an `other`
  session can be named in the hover card:
  - `hiking` → "Hike"
  - `*swimming*` → "Swim"
  - `multi_sport` → "Multisport"
  - `elliptical` → "Elliptical", `indoor_rowing` → "Rowing", `stair_climbing` → "Stepper"
  - anything else → "Other"

  `strength` and `cross` use their kind label. The colour stays per `kind`. **call**
- It is built in `build_data` from the same `acts` list `heatmapKm` uses. Shelf
  activities (Max's Health Connect history) are runs only, so they add nothing.
- **Absent key:** the cockpit renders exactly as today. This covers older files,
  the ingest builder, fixtures, the demo fallback and young accounts. Keep it as a
  regression test.
- **Validator first:** `validate_data.py` accepts the key before the producer emits
  it. If it is present, it must be a list, each date must be ISO and inside the
  window, `kind` must be in the set, `type` must be a non-empty string, `min` must
  be an int of at least 5, and `hr` must be an int or null. No other fields are
  allowed. The sync's own `validate()` asserts the same shape. The
  golden-telemetry parity test is updated deliberately.

### Year grid

- **Model (`cockpit-model.js`, the year block):** each cell gains the day's non-run
  kinds, ordered by minutes. `year` gains a count of days per kind. The rank shading,
  `km` and `runDays` are computed from runs exactly as today.
- **Render (`yearChart` in `Running Dashboard.dc.html`, cells layer in
  `chart-view.js`):**
  - A cell can carry a second fill and draws split along its diagonal, clipped to
    the rounded cell. The whole cell stays one hit target.
  - Today's accent stroke and the hover stroke are unchanged. The builder checks
    that the accent stroke stays visible on a strength-tinted cell.
  - The aria label names the sessions.
- **Hover card lines:** the date, then the run line if there is one (as today), then
  one line per session: `Strength · 59 min · 116 bpm` (the bpm part only when known).
  A day with neither reads "rest", as today.
- **Drill:** unchanged. Only a run day offers "view this day →". A non-run-only day
  offers no drill.
- **Head:**
  - `Distance` and `Run days` as today, then `Strength N` and `Bike N`, each with
    its swatch, shown only when N > 0. Max today shows only `Bike 2`.
  - `Other` gets a swatch in the key only when present, with no count. **call**
  - The `less ■■■■■ more` key stays for the run ramp.

### Week

- **"Last 7 days" bars (`dayBar`, open phase):**
  - Each non-run session is a flat tile **below the baseline**, in its kind's
    colour, as wide as the bar. Mockup: 9 px tall, 2 px apart. At most two tiles;
    more are listed in the hover card only.
  - Run bars stay above the baseline, untouched.
  - The label under the column is the km if the day has a run. Otherwise it is the
    longest session's minutes with a prime, e.g. `59′`.
  - A non-run-only day loses the empty-day dash.
- **Plan-week rows (`dayHBar`, building phase, which is Max's cockpit today):**
  - A day with a non-run session draws a small tile in its kind's colour where the
    done-ink tick sits today.
  - On a day that also has run km, the tile sits after the end of the run bar with a
    visible gap. It never touches a zone fill.
  - The exact geometry is the builder's choice within that rule.
  - A planned non-run day that compliance marks `done`, but that has no session in
    the telemetry, keeps today's ink tick.
- **Tips (`dayCol`):** list each session as in the year card. The "no run" and
  "no run yet" texts give way when the day has a session.

### Specs

The open OpenSpec change `season-cockpit` holds the requirement "The year of run
days stays on the cockpit" (`openspec/changes/season-cockpit/specs/live-dashboard/spec.md`).
Once that change is archived, this work adds or modifies the live-dashboard
requirements for:

- other-sport days in the year
- the split day
- week tiles below the baseline
- the optional `otherSessions` contract in the dashboard-sync spec

The builder decides whether to do this through an OpenSpec change or a direct spec
edit, as recent superpowers-flow work did.

## Tests the builder owes

- **Python:**
  - session extraction: `indoor_cycling` maps to `cross`, `strength_training` to
    `strength`, `hiking` and swims to `other`; walking, `e_sport` and breathwork are
    dropped; under 5 min is dropped; window edges; shelf acts are ignored
  - `validate_data` accepts and rejects the right shapes
  - parity golden update
- **JS model:**
  - kinds per cell, day counts, the mixed-day order
  - rank shading byte-identical with and without sessions
  - absent key gives the same model as today
  - `dayCol` tips
- **JS page:**
  - the split cell renders
  - Strength and Bike facts appear only when present
  - no drill on a non-run-only day
  - week tiles sit below the baseline and never touch a zone fill
  - the plan-row tile
- **Palette:** `test_palette.mjs` checks the new tokens per theme against each
  other and against the `hm` ramp.
- **Real data before shipping:**
  - Take fresh, consistent `sqlite3.backup` snapshots of both NUC archives.
  - Run the **same** session-extraction function over the window's
    `activities.summary_json` rows. Those hold Garmin's raw activity summaries, the
    same dicts as the sync's `acts`, so this is not a second code path.
  - Inject the result into **copies** of the review telemetry served on 8400
    (Felix) and 8401 (Max).
  - No Garmin calls from the PC, and nothing written to the live
    `garmin-data.js` symlink.
  - Expect: Felix's Tue 2026-12-01 strength shows in his week, and Max's two
    indoor rides show in his year.
  - Screenshots of all three themes go to Felix.

## Rollout

The plan **ends at a reviewed branch plus the screenshots**, which is how the
season-cockpit work was handled. Felix gives the go-ahead. **call**

After that:
- merge to `main`
- CI builds `:latest`
- `docker compose pull && up -d` on the NUC for both containers

The key appears at the next nightly sync (Felix 08:00, Max 08:15) or at a manual
`docker compose exec splits python3 sync_garmin.py`.

Rollback is the previous image tag. The key is optional, so an older page ignores
it and a newer page without it draws today's cockpit.

## Known limitation

Max's Thursday gym does not exist in Garmin: his watch has never recorded a strength
activity. It appears once he starts strength workouts on the FR265S. That is a line
for `docs/onboarding/max-garmin.md`, not code.

## Left to the builder

- token names; the hex values above may move only if a binding check demands it
- whether the race-week hero, which shares `dayBar`, gets the tiles (consistency
  says yes)
- the exact telemetry key name
- the row-mode tile geometry
- hover-card wording within "label · minutes · bpm"
- how to handle `multi_sport` legs
- how the tests are organised
