"""sync_garmin's otherSessions: strength, bike and other-sport sessions in the
heatmap's window, for the cockpit's year and week. Kinds come from
plan_compliance.kind_for_type plus a short whitelist; sessions under five
minutes are dropped; multisport legs never double-count."""
import os
import tempfile
from pathlib import Path

import pytest

from garmin_fixtures import felix_like_acts, load_sync_garmin


@pytest.fixture(autouse=True)
def _restore_env():
    saved = dict(os.environ)
    yield
    os.environ.clear()
    os.environ.update(saved)


@pytest.fixture
def sg():
    with tempfile.TemporaryDirectory() as tmp:
        yield load_sync_garmin(Path(tmp))


_ids = iter(range(30_000_000_000, 31_000_000_000))


def act(day, type_key, dur_s, hr=None, **extra):
    return {"activityId": next(_ids), "startTimeLocal": f"{day} 18:00:00",
            "activityType": {"typeKey": type_key}, "duration": dur_s,
            "averageHR": hr, "distance": 0.0, **extra}


def test_session_kinds_follow_compliance_plus_a_whitelist(sg):
    types = ("strength_training", "indoor_cycling", "cycling", "hiking",
             "open_water_swimming", "lap_swimming", "multi_sport",
             "elliptical", "indoor_rowing", "stair_climbing", "running",
             "treadmill_running", "walking", "e_sport", "breathwork", "indoor_cardio", None)
    assert [sg.session_kind(t) for t in types] == \
        ["strength", "cross", "cross", "other", "other", "other", "other",
         "other", "other", "other",                    # the gym's cardio machines
         None, None, None, None, None, None, None]


def test_other_sessions_in_the_window(sg):
    out = sg.fetch_other_sessions([
        act("2026-10-20", "strength_training", 3540, 116),
        act("2026-10-19", "indoor_cycling", 2929.2, 153.4),
        act("2026-10-18", "strength_training", 60, 82),           # 1-min start: dropped
        act("2026-10-17", "walking", 3000),                       # not counted
        act("2026-10-16", "running", 2400, 150, distance=6000.0),  # runs are heatmapKm's
        act("2025-10-21", "hiking", 7200),                        # first day outside the window
        act("2025-10-22", "hiking", 7200),                        # first day inside it
        act("2026-10-21", "multi_sport", 4920),
        act("2026-10-21", "cycling", 1740, 115, parentId=99),     # a multisport leg: never double-counted
    ])
    assert [{k: v for k, v in s.items() if k != "id"} for s in out] == [
        {"date": "2025-10-22", "kind": "other", "type": "hiking", "min": 120, "hr": None},
        {"date": "2026-10-19", "kind": "cross", "type": "indoor_cycling", "min": 49, "hr": 153},
        {"date": "2026-10-20", "kind": "strength", "type": "strength_training", "min": 59, "hr": 116},
        {"date": "2026-10-21", "kind": "other", "type": "multi_sport", "min": 82, "hr": None},
    ]
    assert [list(s) for s in out] == [["date", "kind", "type", "min", "hr", "id"]] * 4


def test_each_session_names_its_activity(sg):
    """activity-detail: the cockpit links a session straight to its page."""
    out = sg.fetch_other_sessions([
        {**act("2026-10-20", "strength_training", 3540, 116), "activityId": 21_700_000_001},
        {**act("2026-10-19", "indoor_cycling", 2929.2), "activityId": None},
        {**act("2026-10-18", "elliptical", 2700), "activityId": True},
        {**act("2026-10-17", "strength_training", 1800), "activityId": 5, "splitsShelf": True},
    ])
    assert [s.get("id") for s in out] == [None, None, None, 21700000001]
    assert all("id" not in s for s in out[:3]), "no int id, no key"
    # a Health Connect shelf session has no session document, so no page


def test_a_runs_only_history_adds_nothing(sg):
    assert sg.fetch_other_sessions(felix_like_acts(sg.TODAY)) == []


def _minimal(sg, sessions):
    history = {k: [1.0] for k in ("vo2max", "paceSecPerKm", "cadenceSpm",
                                  "weeklyKm", "weeklyRuns", "ctl", "atl")}
    history["sleep"] = [{}] * sg.SLEEP_NIGHTS
    return {"profile": {}, "history": history, "heatmapKm": [0.0] * sg.HEATMAP_DAYS,
            "otherSessions": sessions}


def test_the_sync_refuses_a_malformed_session(sg):
    ok = {"date": "2026-10-20", "kind": "strength", "type": "strength_training", "min": 59, "hr": 116}
    sg.validate(_minimal(sg, [ok]))
    with pytest.raises(AssertionError):
        sg.validate(_minimal(sg, [{**ok, "kind": "run"}]))
