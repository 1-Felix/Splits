"""validate_data.validate — the merged-contract check, on the plan side.

season-cockpit D9: no race is an open season, a normal state, so `race` may be
absent or null and then the block may be empty. D5/D6: the optional coach and
data-trust fields are checked for shape when present. Each test builds the
merged `athleteData` a browser would see and asserts on validate()'s errors.
"""
import validate_data as vd

WEEK = {"wk": "Wk 1", "label": "Jul 6", "mon": "2026-07-06", "sun": "2026-07-12",
        "phase": "Build", "km": 20, "long": "8 km", "focus": "Base", "days": None}
RACE = {"name": "Half", "date": "2026-08-09", "distanceKm": 21.1,
        "goalTime": "1:59:59", "goalPaceSecPerKm": 341}


def _merged(**plan):
    """A valid telemetry half plus the given plan keys (race and block default
    to a building season)."""
    history = {k: [1.0] for k in ("vo2max", "paceSecPerKm", "cadenceSpm",
                                  "weeklyKm", "weeklyRuns", "ctl", "atl")}
    data = {"profile": {}, "history": history, "heatmapKm": [0.0] * 365,
            "recentRuns": [], "weekPlan": [], "race": RACE, "block": [WEEK]}
    data.update(plan)
    return data


def _errors(**plan):
    return vd.validate(_merged(**plan))


def test_a_building_season_is_valid():
    assert _errors() == []


def test_an_open_season_is_valid():
    assert _errors(race=None, block=[]) == []
    no_race = _merged(block=[])
    del no_race["race"]
    assert vd.validate(no_race) == []
    assert _errors(race=None, block=[WEEK]) == [], "open weeks without a race"


def test_a_race_needs_its_block():
    errors = _errors(block=[])
    assert any("block must be non-empty while a race is set" in m for m in errors), errors


def test_the_block_must_be_a_list():
    errors = _errors(race=None, block=None)
    assert any("block must be a list" in m for m in errors), errors
    no_block = _merged(race=None)
    del no_block["block"]
    assert any("block must be a list" in m for m in vd.validate(no_block)), \
        "an open season still writes its block, even empty"


def test_athlete_note_is_optional_and_capped():
    assert _errors(coach={"athleteNote": "Easy week. Run by feel."}) == []
    assert _errors(coach={"athleteNote": "ä" * 320}) == [], "the cap counts characters"
    assert _errors(coach={"athleteNote": None}) == []
    assert _errors(coach="not an object") == [], "only the new fields are checked"
    for bad in ("x" * 321, 42):
        errors = _errors(coach={"athleteNote": bad})
        assert any("coach.athleteNote" in m for m in errors), (bad, errors)


def test_log_lines_are_optional_and_capped():
    log = [{"date": "2026-12-02", "text": "Reasoning.", "line": "Long run moved to Sat."},
           {"date": "2026-11-25", "text": "No line on this one."}]
    assert _errors(coach={"log": log}) == []
    assert _errors(coach={"log": [{"date": "d", "text": "t", "line": "x" * 100}]}) == []
    for bad in ("x" * 101, ["a"]):
        errors = _errors(coach={"log": [{"date": "d", "text": "t"},
                                        {"date": "d", "text": "t", "line": bad}]})
        assert any("coach.log[1].line" in m for m in errors), (bad, errors)


def test_data_exclusions_shape():
    good = [{"activityId": 20718839210, "reason": "Health Connect artefact"}]
    assert _errors(dataExclusions=good) == []
    assert _errors(dataExclusions=[]) == []

    errors = _errors(dataExclusions={"activityId": 1, "reason": "r"})
    assert any("dataExclusions must be a list" in m for m in errors), errors

    for entry in ({"activityId": "20718839210", "reason": "r"},
                  {"activityId": 1.5, "reason": "r"},
                  {"activityId": 0, "reason": "r"},
                  {"activityId": True, "reason": "r"},
                  {"reason": "r"},
                  20718839210):
        errors = _errors(dataExclusions=[entry])
        assert any("dataExclusions[0].activityId" in m for m in errors), (entry, errors)

    for entry in ({"activityId": 1}, {"activityId": 1, "reason": ""},
                  {"activityId": 1, "reason": "   "}, {"activityId": 1, "reason": 7}):
        errors = _errors(dataExclusions=[entry])
        assert any("dataExclusions[0].reason" in m for m in errors), (entry, errors)


def test_an_open_season_insights_block_may_carry_no_goal():
    """With no race there is no goal to measure the trajectory against."""
    insights = {
        "metricsVersion": 3,
        "efficiency": {"refHrBand": [125, 145],
                       "monthly": [{"month": "2026-11", "paceSecPerKm": None, "inBandMin": 0}]},
        "cadence": {"refPaceBand": [420, 480],
                    "monthly": [{"month": "2026-11", "spm": None, "inBandMin": 0}]},
        "bestEfforts": {t: {k: None for k in ("oneK", "mile", "fiveK", "tenK", "half")}
                        for t in ("allTime", "last90d")},
        "recordsFeed": [],
        "trajectory": {"goalSec": None, "weekly": []},
    }
    assert _errors(race=None, block=[], insights=insights) == []
    insights["trajectory"]["goalSec"] = "1:59:59"
    errors = _errors(race=None, block=[], insights=insights)
    assert any("trajectory.goalSec" in m for m in errors), errors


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


def test_other_sessions_may_name_their_activity():
    ok = {"date": "2026-12-01", "kind": "strength", "type": "strength_training", "min": 59, "hr": 116}
    assert _errors(today="2026-12-03", otherSessions=[{**ok, "id": 5}]) == []
    assert _errors(today="2026-12-03", otherSessions=[ok]) == [], "old telemetry without ids"
    for bad in ("5", True, 0, -3, 5.0, None):
        assert _errors(today="2026-12-03", otherSessions=[{**ok, "id": bad}]) != [], bad
    assert _errors(today="2026-12-03", otherSessions=[{**ok, "id": 5, "foo": 1}]) != []
