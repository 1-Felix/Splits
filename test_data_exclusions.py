"""Data exclusions (season-cockpit D6): the coach rules an activity out of
records in the plan, and the nightly sync honours it everywhere a record is
read, so the next-best effort takes its place.

Driven through coach_pass.derive + attach_blocks + briefing: the one pass both
producers (sync_garmin.py, ingest_builder.py) run. The fixture's artefact run
holds the all-time 5k and 10k, so every assertion that it has gone is paired
with the same archive showing it when it is not excluded.
"""
import datetime as dt
import json
import tempfile
from pathlib import Path

import activity_archive as arch
import coach_pass
import insight_metrics as im

TODAY = dt.date(2026, 7, 16)
MAX_HR = 197
ARTEFACT = 777000503            # holds an impossible 5k (18:31) and 10k (37:02)


def _days(mon: str, hard_friday: bool = False) -> list[dict]:
    start = dt.date.fromisoformat(mon)
    out = []
    for i, name in enumerate(("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")):
        day = {"day": name, "date": (start + dt.timedelta(days=i)).isoformat(),
               "kind": "run", "title": "Easy", "load": "Easy", "km": 5}
        if hard_friday and name == "Fri":
            day.update(title="Threshold", load="Hard", pace="5:35")
        out.append(day)
    return out


LIVE = {
    "race": {"name": "Sonthofen Half", "date": "2026-08-09",
             "goalTime": "1:59:59", "goalPaceSecPerKm": 341},
    "block": [
        {"wk": "Wk 1", "label": "Jul 6", "mon": "2026-07-06", "sun": "2026-07-12",
         "phase": "Build", "km": 35, "long": "5 km", "focus": "Base",
         "days": _days("2026-07-06")},
        {"wk": "Wk 2", "label": "Jul 13", "mon": "2026-07-13", "sun": "2026-07-19",
         "phase": "Build", "km": 35, "long": "5 km", "focus": "Base",
         "days": _days("2026-07-13", hard_friday=True)},
    ],
}
EXCLUDED = {**LIVE, "dataExclusions": [
    {"activityId": ARTEFACT, "reason": "Health Connect artefact"}]}

# A completed earlier block whose window holds the artefact: frozen by the
# time the coach excludes it.
SPRING = {
    "race": {"name": "Spring 10K", "date": "2026-06-28", "goalTime": "55:00"},
    "block": [{"wk": f"Wk {i + 1}", "label": mon, "mon": mon, "sun": sun,
               "phase": "Build", "km": 30, "long": "10 km", "focus": "f", "days": None}
              for i, (mon, sun) in enumerate((("2026-06-01", "2026-06-07"),
                                              ("2026-06-08", "2026-06-14"),
                                              ("2026-06-15", "2026-06-21"),
                                              ("2026-06-22", "2026-06-28")))],
}


def _raw(plan: dict) -> str:
    return "export const planData = " + json.dumps(plan) + ";\n"


def _act(aid, date, km):
    return {"activityId": aid, "startTimeLocal": f"{date} 08:00:00",
            "activityType": {"typeKey": "running"}, "distance": km * 1000.0,
            "duration": km * 330.0, "averageHR": 150}


def _archive():
    """Outdoor runs with 5k/10k bests; the artefact sits between the real
    record holders 502 (Jun 8) and 504 (Jul 6)."""
    conn = arch.open_archive(Path(tempfile.mkdtemp()))
    runs = [(501, "2026-05-04", 1750, 3700), (502, "2026-06-08", 1700, 3560),
            (ARTEFACT, "2026-06-20", 1111, 2222), (504, "2026-07-06", 1660, 3470),
            (505, "2026-07-13", 1680, None)]
    arch.upsert_activities(conn, [_act(aid, d, 10.5) for aid, d, _, _ in runs])
    for aid, date, best5k, best10k in runs:
        arch.upsert_run_metrics(conn, {
            "activity_id": aid, "metrics_version": im.METRICS_VERSION,
            "start_time_local": f"{date} 08:00:00", "is_treadmill": 0,
            "best_5k_s": best5k, "best_10k_s": best10k})
    arch.bank_plan_snapshot(conn, _raw(SPRING), SPRING, "2026-06-01")
    return conn


def _sync(conn, plan) -> tuple[dict, dict]:
    """One night of the shared pass: derive, assemble, brief."""
    stats = coach_pass.derive(conn, _raw(plan), plan, TODAY, MAX_HR)
    data = {"predictions": {}, "profile": {"maxHR": MAX_HR}}
    coach_pass.attach_blocks(conn, plan, TODAY, data)
    return stats, data


def _briefing(conn, plan, data) -> str:
    dest = Path(tempfile.mkdtemp()) / "coach-briefing.md"
    coach_pass.briefing(conn, plan, data, TODAY, dest)
    return dest.read_text(encoding="utf-8")


def _past_records(conn, race_date: str) -> list[dict]:
    """The stored block document the archive API serves for a past block."""
    for date, _name, _complete, doc_json in arch.block_lens_rows(conn):
        if date == race_date:
            return json.loads(doc_json)["adaptation"]["records"]
    raise AssertionError(f"no block lens row for {race_date}")


def test_the_artefact_holds_the_records_until_it_is_excluded():
    conn = _archive()
    try:
        _, data = _sync(conn, LIVE)
    finally:
        conn.close()
    best = data["insights"]["bestEfforts"]["allTime"]
    assert best["fiveK"] == {"sec": 1111, "date": "2026-06-20", "activityId": ARTEFACT}
    assert best["tenK"]["activityId"] == ARTEFACT
    assert data["blockLens"]["current"]["adaptation"]["records"] == [], \
        "the artefact's times are faster than anything inside the block"


def test_an_excluded_record_gives_way_to_the_next_best():
    conn = _archive()
    try:
        _, data = _sync(conn, EXCLUDED)
    finally:
        conn.close()
    ins = data["insights"]
    next_best = {"fiveK": {"sec": 1660, "date": "2026-07-06", "activityId": 504},
                 "tenK": {"sec": 3470, "date": "2026-07-06", "activityId": 504}}
    for table in (ins["bestEfforts"]["allTime"], ins["bestEfforts"]["last90d"],
                  ins["bestEfforts"]["byYear"]["2026"]):
        assert {k: table[k] for k in next_best} == next_best, table

    assert ins["recordsFeed"] == [
        {"date": "2026-07-06", "distance": "5k", "oldSec": 1700, "newSec": 1660},
        {"date": "2026-07-06", "distance": "10k", "oldSec": 3560, "newSec": 3470},
        {"date": "2026-06-08", "distance": "5k", "oldSec": 1750, "newSec": 1700},
        {"date": "2026-06-08", "distance": "10k", "oldSec": 3700, "newSec": 3560},
    ], "the record the artefact hid falls on Jul 6 again"

    anchors = [w["anchorId"] for w in ins["trajectory"]["weekly"] if "anchorId" in w]
    assert anchors and ARTEFACT not in anchors
    assert anchors[-1] == 504, "the fastest trusted 10k anchors the current week"

    assert str(ARTEFACT) not in json.dumps(ins), "the excluded run appears nowhere in insights"


def test_the_block_and_the_briefing_honour_the_exclusion():
    conn = _archive()
    try:
        _, data = _sync(conn, EXCLUDED)
        text = _briefing(conn, EXCLUDED, data)
    finally:
        conn.close()
    records = data["blockLens"]["current"]["adaptation"]["records"]
    assert [(r["distance"], r["sec"], r["prevSec"], r["activityId"]) for r in records] == \
        [("5k", 1660, 1700, 504), ("10k", 3470, 3560, 504)]
    assert "records fell inside the block: 5k 27:40 (was 28:20) · 10k 57:50 (was 59:20)" in text
    assert "all-time in-run bests: 5k 27:40 · 10k 57:50" in text
    # plan staleness reads the same trusted 10k (57:50 → 5:47/km), not the artefact's 3:42
    assert "demonstrated best-10k pace (5:47/km" in text
    assert "3:42" not in text and "18:31" not in text and "37:02" not in text


def test_a_frozen_past_block_rederives_once_when_the_list_changes():
    conn = _archive()
    try:
        _sync(conn, LIVE)
        assert {r["activityId"] for r in _past_records(conn, "2026-06-28")} == {ARTEFACT}

        stats, data = _sync(conn, EXCLUDED)
        assert {(r["distance"], r["activityId"]) for r in _past_records(conn, "2026-06-28")} \
            == {("5k", 502), ("10k", 502)}, "the trusted Jun 8 efforts are the block's records"
        assert stats["recomputed"] == 2, "the list change thaws the frozen block"
        past = {b["raceDate"]: b for b in data["blockLens"]["past"]}
        assert past["2026-06-28"]["recordsCount"] == 2

        stats, _ = _sync(conn, EXCLUDED)
        assert stats["recomputed"] == 1, "an unchanged list leaves the frozen block frozen"
    finally:
        conn.close()


def test_removing_an_exclusion_restores_the_record():
    conn = _archive()
    try:
        _sync(conn, EXCLUDED)
        _, data = _sync(conn, LIVE)
    finally:
        conn.close()
    assert data["insights"]["bestEfforts"]["allTime"]["fiveK"]["activityId"] == ARTEFACT


def test_a_night_with_an_unreadable_plan_keeps_the_last_list():
    """The plan fails to load: derive is skipped and attach_blocks gets no
    plan. The coach's last list still holds."""
    conn = _archive()
    try:
        _sync(conn, EXCLUDED)
        data = {"predictions": {}}
        coach_pass.attach_blocks(conn, None, TODAY, data)
    finally:
        conn.close()
    assert data["insights"]["bestEfforts"]["allTime"]["fiveK"]["activityId"] == 504
    assert str(ARTEFACT) not in json.dumps(data["insights"])


def test_a_malformed_entry_is_skipped_and_the_rest_still_hold():
    plan = {**LIVE, "dataExclusions": [
        {"activityId": str(ARTEFACT), "reason": "id as a string"},
        {"activityId": 502},
        "not an entry",
    ]}
    assert coach_pass.data_exclusions(plan) == {502: ""}
    conn = _archive()
    try:
        _, data = _sync(conn, plan)
    finally:
        conn.close()
    best = data["insights"]["bestEfforts"]["allTime"]
    assert best["fiveK"]["activityId"] == ARTEFACT, "the string id excludes nothing"
    fives = [e for e in data["insights"]["recordsFeed"] if e["distance"] == "5k"]
    assert fives == [{"date": "2026-06-20", "distance": "5k", "oldSec": 1750, "newSec": 1111}], \
        "502 is excluded, so the artefact's 5k beats 501's, not 502's"
