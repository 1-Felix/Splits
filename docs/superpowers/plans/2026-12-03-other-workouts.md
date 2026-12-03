# Other Workouts on the Cockpit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Strength, bike and other-sport days appear in the cockpit's year grid and week, in muted design colours, while every run mark and run statistic stays exactly as it is.

**Architecture:** The nightly sync adds one optional telemetry key, `otherSessions`, built from the same Garmin activity list as `heatmapKm`, and the validator accepts it first. A small vocabulary module (`sport-kinds.js`) names and colours the kinds. `cockpit-model.js` attaches the sessions to year cells and week days. The year grid's cells layer learns a diagonal split, and the week marks draw tiles below the baseline.

**Tech Stack:** Python 3 (sync and validator, pytest via `.venv/Scripts/python.exe -m pytest`), plain ES modules with React `createElement` (no JSX), SVG, Playwright page tests (`pnpm test <substr>`), OpenSpec 2.1.

**Spec:** `docs/superpowers/specs/2026-12-03-other-workouts-design.md`. Read it before Task 1. It holds the why, the approved look and every value below.

## Global Constraints

- Work in the worktree `C:/Users/felix/Documents/Github/Splits-other-workouts` on branch `other-workouts`, which is already rebased on `main` 4c7d6e7. Another session works in the main checkout, so never switch branches there.
- Page tests: set `SPLITS_TEST_PORT_OFFSET=400`. Windows reserves ports 18963–19162. Run them sequentially through `pnpm test <substr>`.
- Use pnpm, never npm. No TypeScript casts. Commit messages carry no Co-Authored-By and no Claude attribution.
- Kinds and labels:
  - telemetry kinds are `"strength" | "cross" | "other"`, the plan's vocabulary
  - UI labels: `strength` is "Strength", `cross` is "Bike"; for `other`, `hiking` is "Hike", `*swimming*` is "Swim", `multi_sport` is "Multisport", and any other type is "Other"
- `run` / `cross` / `strength` classification **is** `plan_compliance.kind_for_type`. Import it, never re-implement it.
- `other` is a whitelist: `hiking`, any type containing `swimming`, `multi_sport`. Everything else stays out, including walking, `e_sport`, breathwork and unknown types.
- Floor: sessions with `duration` < 300 s are dropped. Window: the 365 days ending on `TODAY`, the same as `fetch_heatmap`.
- Token values (new theme tokens `kindStrength`, `kindCross`, `kindOther`):

  | theme | kindStrength | kindCross | kindOther |
  |---|---|---|---|
  | paper | `#9CAAE3` | `#E1A447` | `#C9BFA6` |
  | night | `#5D732B` | `#724F37` | `#3F3A2C` |
  | bands | `#F6D1C3` | `#DFA3BF` | `#BDB49C` |

- Binding palette checks:
  - protan and deutan ΔE between the three kind tokens is at least 12 (validator CVD state `"pass"`)
  - each kind token against every `hm0…hm4` step, composited over the panel, is at least 8 (not `"fail"`)
  - `contrast(accent, kindStrength)` is at least 3
  - the lightness band, the chroma floor and contrast against the panel are not binding
- Run statistics never move. `fixtures/garmin-path/felix-golden.json` must pass **unchanged**. Do not run `RECORD_GOLDEN`. The new output is tested in its own file. This replaces the spec's "golden updated deliberately": an unchanged golden is the stronger proof.
- An absent `otherSessions` draws today's cockpit. A week with no sessions renders the week marks byte-identical to today.
- Minimal prose: labels and numbers only, no explanatory sentences on the page.

## Review Focus

1. A strength session logged on a day with no run in a **plan** week (Max's cockpit) shows a tile and names itself. It must not fall through to the empty-day tick or "no run". The pinned test is in Task 5.
2. The year's hover card and drill on a strength-only cell show the session and offer no "view this day →". The arrow keys still walk across it. The pinned test is in Task 4.
3. Malformed `otherSessions` entries, such as a bad date, an unknown kind, a string `min`, or a date outside the window, are skipped by the model and never crash or shift a cell. The pinned test is in Task 3.
4. A browsed past week (week-browse, merged on `main`) shows that week's sessions, not this week's. The pinned test is in Task 3.
5. The race-week hero (`dayStrip` compact) with a session gets tiles and keeps its labels aligned. The pinned test is in Task 5.

---

### Task 1: The telemetry carries other sessions (validator first)

**Files:**
- Modify: `validate_data.py` (new `validate_other_sessions`, called from `validate`)
- Modify: `sync_garmin.py`:
  - new constants and functions next to `fetch_heatmap` (~line 622)
  - `build_data` (~1197)
  - `validate` (~1233)
- Test: `test_validate_data.py` (append), `test_other_sessions.py` (create)

**Interfaces:**
- Produces, in `validate_data.py`:
  - `OTHER_KINDS = ("strength", "cross", "other")`
  - `validate_other_sessions(sessions, today: str | None, e: list[str]) -> None`
- Produces, in `sync_garmin.py`:
  - `MIN_SESSION_S = 300`
  - `session_kind(type_key: str | None) -> str | None`
  - `fetch_other_sessions(acts: list[dict]) -> list[dict]`
  - each entry is exactly `{"date": str, "kind": str, "type": str, "min": int, "hr": int | None}` in that key order, sorted by `startTimeLocal`
- `data["otherSessions"]` sits in `build_data` directly after `heatmapKm`.

- [ ] **Step 1: Write the failing validator tests** (append to `test_validate_data.py`)

```python
def test_other_sessions_are_optional_and_shaped():
    ok = {"date": "2026-12-01", "kind": "strength", "type": "strength_training", "min": 59, "hr": 116}
    assert _errors() == []                                   # absent is fine
    assert _errors(today="2026-12-03", otherSessions=[]) == []
    assert _errors(today="2026-12-03", otherSessions=[ok, {**ok, "kind": "cross", "type": "indoor_cycling", "hr": None}]) == []
    bad = [
        {**ok, "kind": "run"}, {**ok, "kind": "bike"}, {**ok, "type": ""}, {**ok, "min": 4},
        {**ok, "min": 59.5}, {**ok, "hr": "116"}, {**ok, "date": "1 Dec"}, {**ok, "date": "2025-12-03"},
        {**ok, "name": "Workout"},
    ]
    for entry in bad:
        assert _errors(today="2026-12-03", otherSessions=[entry]) != [], entry
    assert _errors(today="2026-12-03", otherSessions={"date": "2026-12-01"}) != [], "must be a list"
```

`2025-12-03` is the first day outside the window. The window is `today − 364 … today`.

- [ ] **Step 2: Run it and see it fail**

Run: `.venv/Scripts/python.exe -m pytest test_validate_data.py -k other_sessions -v`
Expected: FAIL. The bad entries produce no errors.

- [ ] **Step 3: Implement `validate_other_sessions` and call it from `validate`** when the key is present, passing `d.get("today")`

Without a `today`, skip only the window check. Allowed keys are exactly `date, kind, type, min, hr`. `min` must be an `int` (not a `bool`) and at least 5. `hr` must be an `int` or `None`.

- [ ] **Step 4: Run it and see it pass.** Same command. Expected: PASS.

- [ ] **Step 5: Write the failing extraction tests** (create `test_other_sessions.py`)

Use `garmin_fixtures.load_sync_garmin(Path(tmp))`, which pins `TODAY` to 2026-10-21, and the `_restore_env` fixture pattern from `test_garmin_parity.py`. Build acts with a helper `act(day, type_key, dur_s, hr=None, **extra)` that returns `{"activityId": …, "startTimeLocal": f"{day} 18:00:00", "activityType": {"typeKey": type_key}, "duration": dur_s, "averageHR": hr, "distance": 0.0, **extra}`. Assert:

```python
assert [sg.session_kind(t) for t in ("strength_training", "indoor_cycling", "cycling", "hiking",
        "open_water_swimming", "lap_swimming", "multi_sport", "running", "treadmill_running",
        "walking", "e_sport", "breathwork", None)] == \
    ["strength", "cross", "cross", "other", "other", "other", "other", None, None, None, None, None, None]
out = sg.fetch_other_sessions([
    act("2026-10-20", "strength_training", 3540, 116),
    act("2026-10-19", "indoor_cycling", 2929.2, 153.4),
    act("2026-10-18", "strength_training", 60, 82),          # 1-min start: dropped
    act("2026-10-17", "walking", 3000),                       # not counted
    act("2026-10-16", "running", 2400, 150, distance=6000.0),  # runs are heatmapKm's
    act("2025-10-21", "hiking", 7200),                        # first day outside the window
    act("2025-10-22", "hiking", 7200),                        # first day inside it
    act("2026-10-21", "multi_sport", 4920),
    act("2026-10-21", "cycling", 1740, 115, parentId=99),     # a multisport leg: never double-counted
])
assert out == [
    {"date": "2025-10-22", "kind": "other", "type": "hiking", "min": 120, "hr": None},
    {"date": "2026-10-19", "kind": "cross", "type": "indoor_cycling", "min": 49, "hr": 153},
    {"date": "2026-10-20", "kind": "strength", "type": "strength_training", "min": 59, "hr": 116},
    {"date": "2026-10-21", "kind": "other", "type": "multi_sport", "min": 82, "hr": None},
]
assert sg.fetch_other_sessions(felix_like_acts(sg.TODAY)) == [], "a runs-only history adds nothing"
```

Also assert that `sg.validate()` raises `AssertionError` on a `data` dict whose `otherSessions` holds `{"kind": "run", …}`. Build that `data` from the minimal valid shape the test needs, or patch only the new branch.

- [ ] **Step 6: Run it and see it fail**

Run: `.venv/Scripts/python.exe -m pytest test_other_sessions.py -v`
Expected: FAIL with `AttributeError: … has no attribute 'session_kind'`.

- [ ] **Step 7: Implement `session_kind`, `fetch_other_sessions` and the wiring**

- `session_kind` returns `plan_compliance.kind_for_type(t)` when that is `strength` or `cross`. It returns `None` for `run`. It returns `"other"` for the whitelist, and `None` otherwise.
- `fetch_other_sessions`:
  - skips `a.get("parentId")`, unknown kinds, and `act_dur(a) < MIN_SESSION_S`
  - sets `min = int(round(act_dur(a) / 60))` and `hr = act_hr(a)`
  - keeps the date window as in `fetch_heatmap`
- In `build_data`, add `"otherSessions": fetch_other_sessions(acts)` after `"heatmapKm"`. The shelf acts are runs, so they add nothing.
- In `validate`, import `validate_data`, call `validate_other_sessions(data.get("otherSessions", []), TODAY.isoformat(), errs)`, and `assert not errs, errs`.

- [ ] **Step 8: Run the Python suite**

Run: `.venv/Scripts/python.exe -m pytest test_other_sessions.py test_validate_data.py test_garmin_parity.py test_shelf.py test_ingest_builder.py -q`
Expected: all pass. `test_garmin_parity` passes with the golden untouched.

- [ ] **Step 9: Commit**

```bash
git add validate_data.py sync_garmin.py test_validate_data.py test_other_sessions.py
git commit -m "feat(sync): the telemetry carries strength, bike and other sessions (otherSessions)"
```

---

### Task 2: Three kind tokens per theme

**Files:**
- Modify: `topbar.js`
  - the token-roles comment
  - `THEMES.paper` / `.night` / `.bands`
- Test: `test_palette.mjs`

**Interfaces:**
- Produces: CSS variables `--kindStrength`, `--kindCross` and `--kindOther` on every theme. Pages reach them only through `kindFill()` (Task 3).

- [ ] **Step 1: Write the failing palette test**

In `test_palette.mjs`:
- Add `"kindStrength", "kindCross", "kindOther"` to `CONTRACT`.
- Inside the per-theme loop, add:

```js
const over = (c) => {                        // an rgba hm step composited over the panel, as drawn
  const m = String(c).match(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)/);
  if (!m) return c;
  const p = [1, 3, 5].map((i) => parseInt(surface.slice(i, i + 2), 16)), a = +m[4];
  return "#" + [1, 2, 3].map((i, k) => Math.round(+m[i] * a + p[k] * (1 - a)).toString(16).padStart(2, "0")).join("");
};
const kinds = [t.kindStrength, t.kindCross, t.kindOther];
for (const k of kinds) assert.ok(/^#[0-9a-fA-F]{6}$/.test(k || ""), `${name}: kind tokens are hex`);
const cvd = (pal) => validate(pal, { mode, surface, pairs: "all" }).report.find((r) => r[0] === "CVD separation");
assert.strictEqual(cvd(kinds)[1], "pass", `${name} kinds apart for CVD (≥12): ${cvd(kinds)[2]}`);
for (const k of kinds) for (const s of [t.hm0, t.hm1, t.hm2, t.hm3, t.hm4]) {
  assert.notStrictEqual(cvd([k, over(s)])[1], "fail", `${name} ${k} vs run shade ${s}: ${cvd([k, over(s)])[2]}`);
}
assert.ok(contrast(t.accent, t.kindStrength) >= 3, `${name}: today's ring shows on a strength day`);
```

- [ ] **Step 2: Run it and see it fail**

Run: `pnpm test test_palette`
Expected: FAIL with "exactly the contract's tokens".

- [ ] **Step 3: Add the tokens to `topbar.js`**

- Use the values from Global Constraints in all three themes.
- Add a role line to the header comment: `kindStrength/kindCross/kindOther  other-sport day marks only (strength, bike, other); muted, never a series, a zone or a status`.

- [ ] **Step 4: Run it and see it pass**

Run: `pnpm test test_palette test_topbar`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add topbar.js test_palette.mjs
git commit -m "feat(theme): kind tokens for strength, bike and other days, validated for colour-blind separation"
```

---

### Task 3: The model knows each day's sessions

**Files:**
- Create: `sport-kinds.js`
- Modify: `cockpit-model.js`:
  - re-export from `sport-kinds.js`
  - the year block (~line 455)
  - `dayCol` (~line 239)
- Modify: `test_offline.mjs:304` (add `"sport-kinds.js"` to the no-absolute-URL scan list)
- Test: `test_cockpit_model.mjs` (append blocks), `test_sport_kinds.mjs` (create)

**Interfaces:**
- Produces (`sport-kinds.js`, re-exported by `cockpit-model.js`):
  - `KINDS = ["strength", "cross", "other"]`
  - `kindFill(kind) -> string | undefined`, giving `"var(--kindStrength)"` and so on
  - `sessionLabel(s) -> string`
  - `sessionLine(s) -> string`, e.g. `"Strength · 59 min · 116 bpm"` (the bpm part only when `hr` is a finite number)
  - `sessionsByDate(list, from, to) -> Map<string, Session[]>`: valid entries only, the days `from…to` inclusive, each day's list sorted by `min` descending
- Produces, on each year cell (existing fields untouched):
  - `kind: string | null`: the kind with the most summed minutes that day
  - `sessions: Session[]`
- Produces, on `year`: `days: { strength: number, cross: number, other: number }`, a count of days carrying that kind.
- Produces, on each `dayCol` result: `sessions: Session[]`, the day's sessions, empty for days after `today`.
- `Session` is `{ date, kind, type, min, hr }`, as in Task 1.

- [ ] **Step 1: Write the failing tests**

`test_sport_kinds.mjs` covers:
- the labels (`hiking` → "Hike", `lap_swimming` → "Swim", `multi_sport` → "Multisport", `yoga` with kind `other` → "Other", `cross` → "Bike")
- `sessionLine` with and without `hr`
- `kindFill("cross") === "var(--kindCross)"` and `kindFill("run") === undefined`
- `sessionsByDate` dropping `{date:"x"}`, `{kind:"run"}`, `{min:"59"}`, and an entry outside `from…to`

In `test_cockpit_model.mjs`, use `athlete()` (sync day 2026-08-12) with:

```js
const S = (date, kind, min, type = kind === "cross" ? "indoor_cycling" : kind === "strength" ? "strength_training" : "hiking", hr = 120) =>
  ({ date, kind, type, min, hr });
const withS = (list) => cockpitModel(athlete({ otherSessions: list }), "2026-08-12");
const plain = cockpitModel(athlete(), "2026-08-12");
const m = withS([S("2026-08-12", "strength", 59), S("2026-08-10", "cross", 45), S("2026-08-10", "strength", 30),
                 S("2026-08-04", "cross", 40), { date: "bad" }, S("2027-01-01", "strength", 50)]);
const cell = (iso) => m.year.cells.find((c) => c.date === iso);
assert.deepEqual(m.year.cells.map((c) => [c.km, c.lvl]), plain.year.cells.map((c) => [c.km, c.lvl]), "run shades never move");
assert.equal(m.year.km, plain.year.km); assert.equal(m.year.runDays, plain.year.runDays);
assert.equal(cell("2026-08-12").kind, "strength");
assert.equal(cell("2026-08-10").kind, "cross", "the kind with the most minutes leads");
assert.deepEqual(cell("2026-08-10").sessions.map((s) => s.kind), ["cross", "strength"]);
assert.deepEqual(m.year.days, { strength: 2, cross: 2, other: 0 });
assert.equal(cell("2026-08-11").kind, null); assert.deepEqual(cell("2026-08-11").sessions, []);
assert.deepEqual(plain.year.days, { strength: 0, cross: 0, other: 0 });
assert.deepEqual(cockpitModel(athlete({ otherSessions: [] }), "2026-08-12").year, plain.year, "empty = absent");
// the week: this week's days carry their sessions, a browsed week carries its own
const d12 = m.week.days.find((d) => d.date === "2026-08-12");
assert.deepEqual(d12.sessions.map((s) => s.kind), ["strength"]);
assert.ok(d12.tip.includes("Strength · 59 min · 120 bpm"));
assert.equal(d12.word, "16", "a day with a run keeps its km");
const d10 = m.week.days.find((d) => d.date === "2026-08-10");   // index 362: run-free in this fixture
assert.ok(!/no run/.test(d10.tip), "a day with a session is not a day without anything");
assert.deepEqual([d10.word, d10.title, d10.size], ["45′", "Bike", "45 min"], "an unplanned day names its longest session");
const browsed = cockpitModel(athlete({ otherSessions: [S("2026-08-04", "cross", 40)] }), "2026-08-12", { weekMon: "2026-08-03" });
assert.deepEqual(browsed.week.days.find((d) => d.date === "2026-08-04").sessions.map((s) => s.kind), ["cross"]);
// a planned rest day with a session keeps the plan's title and borrows the session's size
const rest = cockpitModel(athlete({ otherSessions: [S("2026-07-27", "strength", 59)] }), "2026-07-29").week.days[0];
assert.deepEqual([rest.title, rest.size, rest.sessions.length], ["Rest", "59 min", 1]);
```

On 2026-08-12 the fixture is in its race-done phase, so the home week is the rolling last 7 days. If 2026-08-03 is not a ribbon week there, use one that is. The point is a week that is not the home week.

- [ ] **Step 2: Run them and see them fail**

Run: `pnpm test test_sport_kinds test_cockpit_model`
Expected: FAIL. The module does not exist, and `cell.kind` is undefined.

- [ ] **Step 3: Implement `sport-kinds.js` and the model changes**

- `sessionsByDate` validates with the same rules as Task 1, except the window, which is `from`/`to`.
- In `cockpitModel`, index once with `sessionsByDate(data.otherSessions, first year cell date, syncDay)`.
- Cells:
  - `kind` comes from summed minutes per kind, ties in `KINDS` order
  - `sessions` is the day's list
- `dayCol(iso, …)`:
  - `sessions` is `iso <= today ? (idx.get(iso) || []) : []`
  - append `sessionLine(s)` per session to `tip`, after the run lines
  - the `"no run"` / `"no run yet"` fallback only when `sessions` is empty
  - `word` is `done > 0 ? km : sessions.length ? sessions[0].min + "′" : plan > 0 ? plan : planned ? dayWord(planned) : ""`
  - `title`, when there is no planned day and no run but there are sessions, is `sessionLabel(sessions[0])`
  - `size` is `done > 0 ? km : (planned && durationOf(planned)) || (sessions.length ? sessions[0].min + " min" : null)`. A planned day keeps its own size, and a sizeless plan (Rest) borrows the session's.
- Re-export: `export { KINDS, kindFill, sessionLabel, sessionLine } from "./sport-kinds.js";`

- [ ] **Step 4: Run them and see them pass**

Run: `pnpm test test_sport_kinds test_cockpit_model test_offline test_season`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add sport-kinds.js cockpit-model.js test_sport_kinds.mjs test_cockpit_model.mjs test_offline.mjs
git commit -m "feat(cockpit): the model knows each day's strength, bike and other sessions"
```

---

### Task 4: The year grid draws other-sport days

**Files:**
- Modify: `chart-view.js`, the cells layer (~line 165)
- Modify: `Running Dashboard.dc.html`:
  - `yearChart` (~line 411): fills, aria, hover lines
  - style block (~line 246): a `.ck-yr-sw` swatch next to `.ck-yr-key i`
- Modify: `cockpit-view.js`, `year()` (~line 369): facts and key
- Test: `test_cockpit_page.mjs`, `test_chart_view.mjs`

**Interfaces:**
- Consumes (Task 3): `cell.kind`, `cell.sessions`, `year.days`, plus `kindFill` and `sessionLine` via `this._model` in the page and via an import of `./sport-kinds.js` in `cockpit-view.js`.
- Produces: a cells-layer cell may carry `fill2` (a CSS colour). It draws the lower-right triangle on the diagonal, clipped to the cell's rounded rect, with `pointerEvents: "none"` and no `data-hb`. When the cell also has a `stroke`, a stroke-only rect (`fill: none`, `pointerEvents: "none"`) is drawn after the triangle so the hover and today rings stay whole. The hit rect stays the only `rect[data-hb]` per cell.

- [ ] **Step 1: Write the failing tests**

In `test_chart_view.mjs`, a cells-layer spec with two cells, one carrying `fill2` and `stroke`. Assert:
- exactly 2 `data-hb` rects
- 1 element with `clipPath` / `clip-path` whose fill is the `fill2`
- the stroke-only rect after it

In `test_cockpit_page.mjs`, extend `TELEMETRY` with:

```js
otherSessions: [
  { date: "2026-08-11", kind: "strength", type: "strength_training", min: 59, hr: 116 },  // a run day too → split
  { date: "2026-08-10", kind: "cross", type: "indoor_cycling", min: 45, hr: 140 },        // no run (set heatmapKm to 0)
  { date: "2026-08-03", kind: "other", type: "hiking", min: 120, hr: null },
],
```

2026-08-10 is already run-free in this fixture (index 362), so leave `heatmapKm` as it is. Then assert, at WIDE:
- `#ck-year rect[data-hb='heat']` count is still 365
- the year's text matches `/Strength\s*1/` and `/Bike\s*1/`
- an "Other" swatch shows in the key
- hovering 2026-08-10's cell gives a card matching `/Mon 10 Aug\nBike · 45 min · 140 bpm/`
- pinning that cell offers no `view this day` link
- pinning 2026-08-11 still offers it
- the split cell's triangle has computed fill `var(--kindStrength)`'s value

For the no-goal run, assert no NaN or "undefined" in `#ck-year` text. That check already exists and must stay green.

- [ ] **Step 2: Run them and see them fail**

Run: `SPLITS_TEST_PORT_OFFSET=400 pnpm test test_chart_view test_cockpit_page`
Expected: FAIL at the new assertions.

- [ ] **Step 3: Implement**

- **chart-view cells:** use clipPath id `hover.id + "-split-" + ci`.
- **yearChart:**
  - `fill` is `c.lvl ? 'var(--hm'+c.lvl+')' : c.kind ? kindFill(c.kind) : 'var(--hm0)'`
  - `fill2` is `c.lvl && c.kind ? kindFill(c.kind) : undefined`
  - aria is `label + ', ' + parts.join(', ')`, where parts are the km text and `sessionLabel(s) + ' ' + s.min + ' min'` per session, or `'rest'` when there are neither
  - hover lines are the date, then the km line if `c.km > 0`, then one `sessionLine` per session; the first content line is `em`
  - drill is unchanged (`c.km > 0`)
  - the chart's `ariaLabel` changes "Running days" to "Training days". Update the page test's `aria-label^="Running days"` selector to match.
- **year():**
  - after `Run days`, add `fact` for `strength` then `cross` when `y.days[k] > 0`; the `dt` is a swatch `<i className="ck-yr-sw" style={{background: kindFill(k)}}>` plus the label
  - the key appends a swatch plus "Other" when `y.days.other > 0`

- [ ] **Step 4: Run the page suites and see them pass**

Run: `SPLITS_TEST_PORT_OFFSET=400 pnpm test test_chart_view test_cockpit_page test_mobile_pages test_slim_render test_young_account_page`
Expected: PASS. The phone contract (≤ 3 screens, no overflow) still holds.

- [ ] **Step 5: Commit**

```bash
git add chart-view.js "Running Dashboard.dc.html" cockpit-view.js test_chart_view.mjs test_cockpit_page.mjs
git commit -m "feat(cockpit): the year shows strength, bike and other days; a day with both is split"
```

---

### Task 5: The week draws sessions below the baseline

**Files:**
- Modify: `cockpit-marks.js`:
  - `dayBar` (~line 134)
  - `dayHBar` (~line 163)
- Modify: `cockpit-view.js`:
  - `dayStrip` (~line 167) passes `tileRows`
  - `agenda` (~line 146) as-is apart from the aria
  - `dayAria` (~line 139)
- Test: `test_cockpit_page.mjs`, `test_cockpit_marks.mjs` (create; marks unit tests (rendered with a stub `R`, the same `R.createElement` shape the other node tests use))

**Interfaces:**
- Consumes (Task 3): `day.sessions` and `kindFill`.
- Produces:
  - `dayBar(R, day, maxKm, H, flagRoom, tileRows = 0)`. When `tileRows` is 0 the output is byte-identical to today's.
  - `tileRows` is `Math.min(2, Math.max(0, ...days.map((d) => d.sessions.length)))`, computed once per strip in `dayStrip`. That keeps every column the same height.

- [ ] **Step 1: Write the failing tests**

Marks unit, with a stub `R` that records elements.

`dayBar`, day `{ done: 6, plan: 0, zone: 2, zones: [0, 30, 0, 0, 0], sessions: [S strength 59] }`, `tileRows` 1:
- there is a tile rect with fill `var(--kindStrength)` whose `y` is greater than `top + H`, the baseline
- every zone rect's `y + height` is at most the baseline
- the svg height is `top + H + 11` (the tile starts at `base + 2` and is 9 tall)

`dayBar`, a sessions-only day: there is a tile, and there is no dash `line`.

`dayBar`, the same day with `tileRows` 0 and no sessions: `JSON.stringify` equals the output before the change. Capture it in the test from a day with `sessions: []`.

`dayHBar`:
- a sessions-only day draws a tile at `x = 0` and no tick
- a day with `done: 6` draws a tile whose `x` is at least the run fill's right edge plus 3
- `doneOther` without sessions still draws the ink tick

Page tests:
- **Open week (WIDE):** use a fixture week with a session in the rolling or open week. The open-phase run of `test_cockpit_page` is the place. Assert:
  - that day's `.ck-d-word` reads `59′`
  - no `.ck-d-bar` svg in the strip has a tile rect overlapping a zone rect (compare bounding boxes)
  - all `.ck-d-word` labels in the strip share one `top`
- **Building week:**
  - a strength session on Wk 2's planned rest day (2026-07-27, clock 2026-07-29) keeps the row title "Rest" and shows size "59 min"
  - the row's bar holds a tile and no tick
  - its `aria-label` names "Strength 59 min"
- **Race-week phase:** a session in the hero's compact strip draws a tile, and the labels stay level.

- [ ] **Step 2: Run them and see them fail**

Run: `SPLITS_TEST_PORT_OFFSET=400 pnpm test test_cockpit_marks test_cockpit_page`
Expected: FAIL at the new assertions.

- [ ] **Step 3: Implement**

- **`dayBar`:** the tiles are 9 px tall, 2 px apart, start at `base + 2`, are full bar width, have `rx` 2 and the fill `kindFill(s.kind)`, and show `day.sessions.slice(0, tileRows)`. The svg height grows by `tileRows * 11`. The empty-day dash or tick is drawn only when `!(day.sessions || []).length`.
- **`dayHBar`:**
  - the tiles are 10×10 with `rx` 2, 2 px apart, at most 2
  - they start at `x = 0` when the day has neither plan nor done, else at the run marks' right edge plus 4 (the run marks are `wOf(plan)` / `wOf(done)`, whichever is larger)
  - the tick is drawn only without sessions
- **`dayAria`:** append `", " + sessionLabel(s) + " " + s.min + " min"` per session.

- [ ] **Step 4: Run the page suites and see them pass**

Run: `SPLITS_TEST_PORT_OFFSET=400 pnpm test test_cockpit_marks test_cockpit_page test_mobile_pages test_slim_render test_young_account_page test_progress_page`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add cockpit-marks.js cockpit-view.js test_cockpit_marks.mjs test_cockpit_page.mjs
git commit -m "feat(cockpit): the week shows strength, bike and other sessions as tiles below the baseline"
```

---

### Task 6: Specs and the onboarding note

**Files:**
- Modify: `openspec/specs/live-dashboard/spec.md`:
  - "The year of run days stays on the cockpit" (~line 515)
  - add one requirement after "A run day's bar shows how hard it was"
- Modify: `docs/onboarding/max-garmin.md`, one line

- [ ] **Step 1: Edit the spec**

- Rename the year requirement to "The year of training days stays on the cockpit".
- Keep the existing scenarios. Add a SHALL sentence: strength, bike and other days are drawn in their kind's colour, a day with a run and another session is split on its diagonal, and the run shades are ranked over run days only.
- Add the scenarios "A strength day", "A run and a ride on one day", and "No sessions in the telemetry" (renders as before).
- Add the requirement "A day's other sessions sit below the baseline", with scenarios for the open week, a plan-week row, and "a bike under a run never touches a zone fill".
- Mention the optional `otherSessions` telemetry key inside the year requirement's text.
- SHALL or MUST must be on each requirement's **first** line.

- [ ] **Step 2: Validate**

Run: `openspec validate --specs --strict`
Expected: all specs valid.

- [ ] **Step 3: Onboarding line**

In `docs/onboarding/max-garmin.md`, say that gym sessions show on the dashboard only when started on the watch as **Strength**.

- [ ] **Step 4: Commit**

```bash
git add openspec/specs/live-dashboard/spec.md docs/onboarding/max-garmin.md
git commit -m "docs(spec): the cockpit's year and week carry other-sport days"
```

---

### Task 7: Real data, all three themes, hand-off

Nothing here ships. Scratch files live in `C:\Users\felix\AppData\Local\Temp\claude\s\576062088141\scratchpad\review\`.

- [ ] **Step 1: Run the full suites**

Run: `.venv/Scripts/python.exe -m pytest -q`, then `SPLITS_TEST_PORT_OFFSET=400 pnpm test`
Expected: all green. Note the counts for the hand-off.

- [ ] **Step 2: Snapshot both instances, read-only on the NUC**

- **Archives:** for `splits` and `splits-max`, use the consistent-backup recipe: `docker compose -f ~/dev/docker-compose-files/splits/docker-compose.yml exec -T <svc> python3 -c "import sqlite3,os; s=sqlite3.connect('/data/activity-archive.db'); d=sqlite3.connect('/data/_snap.db'); s.backup(d); d.close(); os.chmod('/data/_snap.db',0o644)" < /dev/null`.
- **Copy to the PC:** `scp` each snapshot plus that volume's `garmin-data.js` and `plan-data.js` into `review/felix/` and `review/max/`. Find each service's volume path with `ls ~/dev/docker-compose-files/splits/volumes/`.
- **Clean up:** `rm` the `_snap.db` files on the NUC.
- **Do not touch:** never write to the repo's `garmin-data.js` / `plan-data.js` symlinks.

- [ ] **Step 3: Inject `otherSessions` into the copied telemetry**

Write a scratch script, `review/inject.py`, run with `-I` from the worktree's venv:
- Load the sync module with `garmin_fixtures.load_sync_garmin(tmp)`, then set `sg.TODAY` to the copied telemetry's `today`.
- Read `summary_json` for every `activities` row whose date falls in the window, and parse each as a dict. These are the same dicts as the sync's `acts`.
- Compute `sg.fetch_other_sessions(acts)` and write it into the copied `garmin-data.js` as `otherSessions`.
- Run `validate_data.validate_other_sessions` on the result. The error list must be empty.

- [ ] **Step 4: Serve and screenshot**

Serve the worktree twice:
- `SPLITS_DATA_DIR=review/felix PORT=8410`
- `SPLITS_DATA_DIR=review/max PORT=8411`
- both with `SYNC_ON_BOOT=off SYNC_AT=off`, and `SPLITS_ARCHIVE_DIR` set to the same dir

Screenshot each at 1440 and 390 in paper, night and bands, in a fresh browser context per server. The expected cockpits:
- Felix's year shows about 104 strength days and his Tue 2026-12-01 strength sits under the baseline in his week.
- Max's year shows `Bike 2`, with the indoor rides on 2026-11-15 and 2026-11-24.
- No run shade differs from the live cockpit.

- [ ] **Step 5: Hand off**

Report to Felix:
- the branch and its commits
- the suite counts
- the screenshots, with night called out, since it changed after the mockup
- the deploy steps from the spec's Rollout (merge → CI → `docker compose pull && up -d` for both containers, then the data shows at the next nightly or a manual sync)

Do not merge, push or deploy without his go.
