"""Sessions (every archived activity that is not a run) get the same derived
copies runs have: columnar streams, a distilled document of what Garmin
measured, and a basemap when they carry GPS. The run side stays byte-identical.
"""
import json
import os
import tempfile
from pathlib import Path

import pytest

from garmin_fixtures import load_sync_garmin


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


@pytest.fixture
def conn(sg):
    c = sg.activity_archive.open_archive(sg.DATA_DIR)
    yield c
    c.close()


def _det(cols: dict) -> dict:
    """A raw get_activity_details payload holding `cols` (Garmin key → values)."""
    keys = list(cols)
    n = len(cols[keys[0]]) if keys else 0
    return {
        "metricDescriptors": [{"key": k, "metricsIndex": i} for i, k in enumerate(keys)],
        "activityDetailMetrics": [{"metrics": [cols[k][j] for k in keys]} for j in range(n)],
    }


def _act(aid, type_key, start, **extra):
    return {"activityId": aid, "startTimeLocal": start,
            "activityType": {"typeKey": type_key}, "duration": 1800.0, **extra}


def _run_detail(n=120):
    return _det({
        "sumDuration": [float(i) for i in range(n)],
        "sumDistance": [i * 2.5 for i in range(n)],
        "directHeartRate": [140.0 + i % 5 for i in range(n)],
        "directSpeed": [2.5] * n,
    })


def _session_detail(n=60):
    return _det({
        "sumDuration": [float(i) for i in range(n)],
        "directHeartRate": [100.0 + i % 7 for i in range(n)],
        "directCaloriesBurnRate": [5.123 + i for i in range(n)],
    })


def _row(conn, aid, col):
    return conn.execute(f"SELECT {col} FROM activities WHERE activity_id = ?",
                        (aid,)).fetchone()[0]


# ── Task 1: session streams ───────────────────────────────────────────────────
def test_session_streams_known_columns(sg):
    det = _det({
        "sumDuration": [0.0, 1.0, 2.0],
        "directHeartRate": [99.6, 101.2, None],
        "directCaloriesBurnRate": [5.1234, 6.26, 7.0],
        "directBodyBattery": [62.4, 61.6, 61.0],
        "directRespirationRate": [18.04, 19.36, 20.0],
    })
    out = sg.distill_session_streams(det)
    assert set(out) == {"t", "hr", "kcal", "bb", "resp"}
    assert out["kcal"] == [5.1, 6.3, 7.0]
    assert out["bb"] == [62, 62, 61] and all(isinstance(v, int) for v in out["bb"])
    assert out["hr"] == [100, 101, None]
    assert out["resp"] == [18.0, 19.4, 20.0]


def test_session_streams_extra_and_drops(sg):
    det = _det({
        "directTimestamp": [1.7e12, 1.7e12 + 1000],
        "sumDuration": [0.0, 1.0],
        "sumElapsedDuration": [0.0, 1.0],
        "directRunCadence": [80.0, 81.0],
        "directFractionalCadence": [0.5, 0.0],
        "directFooBar": [3, 4.5678],
    })
    out = sg.distill_session_streams(det)
    assert out["extra"] == {"directFooBar": [3, 4.57]}
    flat = json.dumps(out)
    for dropped in ("directTimestamp", "directRunCadence",
                    "directFractionalCadence", "sumElapsedDuration"):
        assert dropped not in flat
    assert set(out) == {"t", "extra"}


def test_session_streams_need_t(sg):
    assert sg.distill_session_streams(_det({"directHeartRate": [100.0, 101.0]})) is None
    assert sg.distill_session_streams({}) is None
    assert sg.distill_session_streams(None) is None
    assert sg.distill_session_streams(
        {"metricDescriptors": [{"key": "sumDuration", "metricsIndex": 0}]}) is None


def test_sessions_missing_streams_excludes_runs_and_shelf(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _act(1, "running", "2026-07-01 08:00:00"),
        _act(2, "treadmill_running", "2026-07-02 08:00:00"),
        _act(3, "cycling", "2026-07-04 08:00:00"),
        _act(4, "strength_training", "2026-07-03 08:00:00"),
        _act(5, "strength_training", "2026-07-05 08:00:00", sessionUid="hc-1"),
        _act(6, "walking", "2026-07-06 08:00:00"),   # no detail
    ])
    for aid in (1, 2, 3, 4, 5):
        arch.write_detail(conn, aid, _session_detail())
    assert arch.sessions_missing_streams(conn) == [4, 3]


def test_session_pass_leaves_runs_byte_identical(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _act(1, "running", "2026-07-01 08:00:00"),
        _act(2, "strength_training", "2026-07-02 18:00:00"),
    ])
    arch.write_detail(conn, 1, _run_detail())
    arch.write_detail(conn, 2, _session_detail())
    assert sg._streams_pass(conn) == 1
    before = (_row(conn, 1, "detail_streams_json"), _row(conn, 1, "detail_distilled_json"))
    assert sg._session_streams_pass(conn) == 1
    assert sg._session_streams_pass(conn) == 0
    after = (_row(conn, 1, "detail_streams_json"), _row(conn, 1, "detail_distilled_json"))
    assert after == before
    streams = json.loads(_row(conn, 2, "detail_streams_json"))
    assert set(streams) == {"t", "hr", "kcal"}
    assert sg._streams_pass(conn) == 0, "the run pass never picks up a session"


def test_sessions_coverage_counts(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _act(1, "running", "2026-07-01 08:00:00"),
        _act(2, "strength_training", "2026-07-02 18:00:00"),
        _act(3, "cycling", "2026-07-03 18:00:00"),
        _act(4, "strength_training", "2026-07-04 18:00:00", sessionUid="hc-1"),
    ])
    for aid in (1, 2, 3, 4):
        arch.write_detail(conn, aid, _session_detail())
    assert arch.sessions_coverage(conn) == {"detailed": 2, "streamed": 0, "distilled": 0, "zoned": 0}
    sg._session_streams_pass(conn)
    arch.write_distilled(conn, 3, {"kind": "session", "kcal": 300}, version=1)
    arch.write_hr_zones(conn, 2, _EDGES)
    assert arch.sessions_coverage(conn) == {"detailed": 2, "streamed": 2, "distilled": 1, "zoned": 1}


# ── Task 2: the session document ──────────────────────────────────────────────
def _strength_summary(**over):
    s = {
        "activityId": 21_700_000_001, "ownerId": 123456,
        "activityType": {"typeKey": "strength_training"},
        "duration": 2940.0, "averageHR": 101.0, "maxHR": 140.0, "calories": 239.0,
        "hrTimeInZone_1": 420.0, "totalSets": 18, "totalReps": 162,
        "summarizedExerciseSets": [
            {"category": "HIP_RAISE", "subCategory": "BARBELL_HIP_THRUST_WITH_BENCH",
             "reps": 10, "sets": 1, "volume": 0, "duration": 61000.0, "maxWeight": 0},
            {"category": "UNKNOWN", "subCategory": None, "reps": 60, "sets": 3},
        ],
    }
    s.update(over)
    return s


def test_session_doc_strength(sg):
    doc = sg.distill_session(_strength_summary())
    assert doc["kind"] == "session"
    assert doc["cockpitKind"] == "strength"
    assert doc["durationS"] == 2940 and doc["avgHr"] == 101 and doc["maxHr"] == 140
    assert doc["kcal"] == 239
    assert doc["zoneMin"] == [7, 0, 0, 0, 0]
    assert doc["underZ1Min"] == 42
    assert doc["sets"] == 18 and doc["reps"] == 162
    assert doc["exercises"][0] == {"category": "HIP_RAISE",
                                   "subCategory": "BARBELL_HIP_THRUST_WITH_BENCH",
                                   "sets": 1, "reps": 10}
    assert doc["exercises"][1] == {"category": "UNKNOWN", "sets": 3, "reps": 60}
    assert "distanceM" not in doc
    assert "ownerId" not in doc.get("more", {})


def test_session_doc_absent_is_absent(sg):
    doc = sg.distill_session(_strength_summary(
        aerobicTrainingEffect=0.0, distance=None, differenceBodyBattery=0,
        trainingEffectLabel="UNKNOWN", lapCount=1,
        summarizedExerciseSets=[{"category": "UNKNOWN", "reps": 0, "sets": 1}]))
    assert "teAerobic" not in doc and "distanceM" not in doc
    assert doc["bbDelta"] == 0
    assert "teLabel" not in doc, "Garmin's UNKNOWN label is no label"
    assert "laps" not in doc
    assert doc["exercises"] == [{"category": "UNKNOWN", "sets": 1}], "0 reps = not counted"
    assert sg.distill_session({}) is None
    assert sg.distill_session(None) is None


def test_session_doc_zone_edges(sg):
    doc = sg.distill_session({"activityType": {"typeKey": "elliptical"},
                              "duration": 2700.0, "averageHR": 155.0, "hrTimeInZone_2": 150.0,
                              "hrTimeInZone_3": 1430.0, "hrTimeInZone_4": 1061.0})
    assert doc["cockpitKind"] == "other"
    assert doc["zoneMin"] == [0, 3, 24, 18, 0]
    assert doc["underZ1Min"] == 0, "floored at 0, present even when 0"
    assert "zoneMin" not in sg.distill_session({"duration": 600.0, "averageHR": 90.0})
    walk = sg.distill_session({"activityType": {"typeKey": "walking"}, "duration": 600.0})
    assert "cockpitKind" not in walk


def test_session_doc_power_curve(sg):
    doc = sg.distill_session({
        "activityType": {"typeKey": "indoor_cycling"}, "duration": 3600.0,
        "maxAvgPower_5": 410.4, "maxAvgPower_1": 520, "maxAvgPower_60": 300,
        "avgPower": 180.0, "normPower": 195.6, "powerTimeInZone_2": 1200.0,
        "intensityFactor": 0.789, "trainingStressScore": 61.24})
    assert doc["powerCurve"] == [[1, 520], [5, 410], [60, 300]]
    assert doc["powerAvg"] == 180 and doc["powerNorm"] == 196
    assert doc["powerZoneMin"] == [0, 20, 0, 0, 0]
    assert doc["if"] == 0.79 and doc["tss"] == 61.2
    assert doc["cockpitKind"] == "cross"
    for k in doc.get("more", {}):
        assert not k.startswith(("maxAvgPower_", "powerTimeInZone_"))


def test_session_doc_more_and_ignore(sg):
    doc = sg.distill_session(_strength_summary(
        deviceId=3_400_000_000, beginTimestamp=1_765_000_000_000,
        startLatitude=48.7, endLongitude=9.1, userProfileId=7,
        avgStrideLength=1.234, maxDoubleCadence=150, hasPolyline=True,
        manufacturer="GARMIN", elapsedDuration=0.0))
    more = doc["more"]
    for k in ("ownerId", "deviceId", "beginTimestamp", "startLatitude",
              "endLongitude", "userProfileId", "activityId", "hasPolyline",
              "manufacturer", "elapsedDuration", "duration", "hrTimeInZone_1",
              "totalSets"):
        assert k not in more, k
    assert more["avgStrideLength"] == 1.23
    assert more["maxDoubleCadence"] == 150


def test_session_doc_swim_pool_length(sg):
    doc = sg.distill_session({"activityType": {"typeKey": "lap_swimming"},
                              "duration": 900.0, "poolLength": 5000.0,
                              "activeLengths": 9, "averageSwolf": 52.0})
    assert doc["poolLengthM"] == 50.0, "Garmin stores the pool length in cm"
    assert doc["lengths"] == 9 and doc["swolf"] == 52


def test_session_steps_not_doubled(sg):
    doc = sg.distill_session({"activityType": {"typeKey": "hiking"}, "duration": 3600.0,
                              "averageRunningCadenceInStepsPerMinute": 70.0,
                              "maxRunningCadenceInStepsPerMinute": 101.0})
    assert doc["stepsAvg"] == 70 and doc["stepsMax"] == 101


def test_session_distill_pass_idempotent_and_runs_untouched(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _act(1, "running", "2026-07-01 08:00:00", distance=5000.0),
        _strength_summary(activityId=2, startTimeLocal="2026-07-02 18:00:00"),
    ])
    arch.write_detail(conn, 1, _run_detail())
    arch.write_detail(conn, 2, _session_detail())
    sg._streams_pass(conn)
    sg._distill_pass(conn)
    before = (_row(conn, 1, "detail_streams_json"), _row(conn, 1, "detail_distilled_json"),
              _row(conn, 1, "distilled_version"))
    assert sg._session_distill_pass(conn) == 1
    assert sg._session_distill_pass(conn) == 0
    after = (_row(conn, 1, "detail_streams_json"), _row(conn, 1, "detail_distilled_json"),
             _row(conn, 1, "distilled_version"))
    assert after == before
    assert _row(conn, 2, "distilled_version") == sg.SESSION_DISTILL_VERSION
    doc = json.loads(_row(conn, 2, "detail_distilled_json"))
    assert doc["kind"] == "session" and doc["sets"] == 18
    assert sg._distill_pass(conn) == 0, "the run pass never picks up a session"


def test_sessions_missing_distilled_excludes_runs_and_shelf(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _act(1, "running", "2026-07-01 08:00:00"),
        _act(2, "cycling", "2026-07-03 08:00:00"),
        _act(3, "strength_training", "2026-07-02 08:00:00"),
        _act(4, "strength_training", "2026-07-04 08:00:00", sessionUid="hc-1"),
    ])
    for aid in (1, 2, 3, 4):
        arch.write_detail(conn, aid, _session_detail())
    assert arch.sessions_missing_distilled(conn, 1) == [3, 2]
    arch.write_distilled(conn, 3, {"kind": "session"}, version=1)
    assert arch.sessions_missing_distilled(conn, 1) == [2]
    assert arch.sessions_missing_distilled(conn, 2) == [3, 2], "a version bump re-lists"


def test_session_doc_survives_empty_detail(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [_strength_summary(activityId=5,
                                                    startTimeLocal="2023-03-01 18:00:00")])
    conn.execute("UPDATE activities SET detail_json = '{}' WHERE activity_id = 5")
    conn.commit()
    assert sg._session_streams_pass(conn) == 0, "no metrics, no streams"
    assert sg._session_distill_pass(conn) == 1, "the document needs only the summary"
    assert json.loads(_row(conn, 5, "detail_distilled_json"))["durationS"] == 2940


# ── Task 3: session maps ──────────────────────────────────────────────────────
_GPS = {"t": [0, 1], "d": [0, 3], "lat": [48.7, 48.7001], "lon": [9.1, 9.1001]}


def _gps_rows(conn, arch, runs: int, sessions: int):
    acts = [_act(100 + i, "running", f"2026-06-{i + 1:02d} 08:00:00") for i in range(runs)]
    acts += [_act(200 + i, "cycling", f"2026-05-{i + 1:02d} 18:00:00") for i in range(sessions)]
    arch.upsert_activities(conn, acts)
    for a in acts:
        arch.write_streams(conn, a["activityId"], _GPS)


def _map_row(conn, aid):
    conn.execute("INSERT INTO activity_maps (activity_id, z, x0, y0, x1, y1, crop_x, crop_y,"
                 " crop_size, updated_at) VALUES (?, 15, 1, 1, 2, 2, 0, 0, 256, 'now')", (aid,))
    conn.commit()


def test_sessions_missing_maps_lists_gps_sessions_only(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _act(1, "running", "2026-07-01 08:00:00"),
        _act(2, "cycling", "2026-07-02 08:00:00"),
        _act(3, "strength_training", "2026-07-03 08:00:00"),
        _act(4, "hiking", "2026-07-04 08:00:00", sessionUid="hc-1"),
    ])
    arch.write_streams(conn, 1, _GPS)
    arch.write_streams(conn, 2, _GPS)
    arch.write_streams(conn, 3, {"t": [0, 1], "hr": [90, 91]})
    arch.write_streams(conn, 4, _GPS)
    assert arch.sessions_missing_maps(conn) == [2]
    assert arch.runs_missing_maps(conn) == [1], "the run list is unchanged"
    _map_row(conn, 2)
    assert arch.sessions_missing_maps(conn) == []


@pytest.mark.parametrize("runs, expected_sessions", [(12, 0), (8, 2)])
def test_maps_budget_runs_first(sg, conn, monkeypatch, runs, expected_sessions):
    arch = sg.activity_archive
    _gps_rows(conn, arch, runs, 3)
    touched = []
    monkeypatch.setattr(arch, "ensure_activity_map",
                        lambda c, aid, streams: touched.append(aid) or "skipped")
    sg._maps_pass(conn, limit=sg.MAPS_PER_SYNC)
    run_ids = [100 + i for i in range(runs)]
    assert touched == run_ids[:10] + [200, 201][:expected_sessions]


def test_maps_coverage_splits_runs_and_sessions(sg, conn):
    arch = sg.activity_archive
    _gps_rows(conn, arch, 2, 3)
    _map_row(conn, 100)
    _map_row(conn, 200)
    cov = arch.maps_coverage(conn)
    assert cov["mapped"] == 1 and cov["streamed_runs"] == 2
    assert cov["mapped_sessions"] == 1 and cov["streamed_sessions"] == 3


# ── final review fixes ────────────────────────────────────────────────────────
def test_session_doc_no_strap_has_no_zones(sg):
    """A ride without a strap: Garmin writes 0.0 seconds per zone and no
    averageHR. That is no heart rate, not 54 minutes under Z1."""
    doc = sg.distill_session(_act(9, "indoor_cycling", "2026-09-01 07:00:00", duration=3240.0,
                                  averageHR=None, avgPower=130.0,
                                  **{f"hrTimeInZone_{k}": 0.0 for k in range(1, 6)}))
    assert "zoneMin" not in doc and "underZ1Min" not in doc and "avgHr" not in doc
    assert doc["powerAvg"] == 130
    assert sg.SESSION_DISTILL_VERSION == 2, "the document changed: every session re-distils once"


def test_a_type_edit_redistils_on_both_sides(sg, conn):
    """Garmin lets the athlete change an activity's type. The document stored
    under the old type is the wrong kind and must be rewritten by the other
    side's pass."""
    arch = sg.activity_archive
    arch.upsert_activities(conn, [_act(1, "running", "2026-07-01 08:00:00"),
                                  _act(2, "walking", "2026-07-02 08:00:00"),
                                  _act(3, "running", "2026-07-03 08:00:00"),
                                  _act(4, "walking", "2026-07-04 08:00:00")])
    for aid in (1, 2, 3, 4):
        arch.write_detail(conn, aid, _session_detail())
    arch.write_distilled(conn, 1, {"kind": "session", "durationS": 1800}, version=1)  # was a walk
    arch.write_distilled(conn, 2, {"splits": [], "zoneMin": [1, 0, 0, 0, 0]}, version=1)  # was a run
    arch.write_distilled(conn, 3, {"splits": []}, version=sg.GARMIN_DISTILL_VERSION)
    arch.write_distilled(conn, 4, {"kind": "session"}, version=sg.SESSION_DISTILL_VERSION)
    assert 1 in arch.runs_missing_distilled(conn, sg.GARMIN_DISTILL_VERSION)
    assert 3 not in arch.runs_missing_distilled(conn, sg.GARMIN_DISTILL_VERSION), "a run's own document stays"
    assert arch.sessions_missing_distilled(conn, sg.SESSION_DISTILL_VERSION) == [2]


def test_session_passes_survive_one_bad_payload(sg, conn, monkeypatch):
    """One payload the distillers choke on must not stop the passes (they run
    before the run laps and maps) — it is warned about and skipped."""
    arch = sg.activity_archive
    arch.upsert_activities(conn, [_act(1, "cycling", "2026-07-01 08:00:00"),
                                  _act(2, "cycling", "2026-07-02 08:00:00")])
    for aid in (1, 2):
        arch.write_detail(conn, aid, _session_detail())
    real_streams, real_doc = sg.distill_session_streams, sg.distill_session
    calls = {"s": 0, "d": 0}
    def bad_once(fn, key):
        def wrapped(*a, **k):
            calls[key] += 1
            if calls[key] == 1:
                raise TypeError("odd payload")
            return fn(*a, **k)
        return wrapped
    monkeypatch.setattr(sg, "distill_session_streams", bad_once(real_streams, "s"))
    monkeypatch.setattr(sg, "distill_session", bad_once(real_doc, "d"))
    warned = []
    monkeypatch.setattr(sg, "warn", lambda m: warned.append(m))
    assert sg._session_streams_pass(conn) == 1
    assert sg._session_distill_pass(conn) == 1
    assert _row(conn, 2, "detail_streams_json") is not None
    assert len(warned) == 2 and all("odd payload" in w for w in warned)


# ── zone edges: the edges Garmin itself used for this session ─────────────────
# A watch keeps one zone set per sport (strength reads the default set, a run
# the running set) and the athlete's settings drift, so only the activity's
# own hrTimeInZones rows say which edges its time-in-zones was counted on.
_EDGES = [{"zoneNumber": z, "secsInZone": secs, "zoneLowBoundary": lo}
          for z, secs, lo in ((1, 432.0, 115), (2, 0.0, 142), (3, 0.0, 158),
                              (4, 0.0, 168), (5, 0.0, 177))]


class _ZoneClient:
    def __init__(self, rows=None, fail=()):
        self.asked, self.fail = [], set(fail)
        self.rows = _EDGES if rows is None else rows

    def get_activity_hr_in_timezones(self, aid):
        self.asked.append(int(aid))
        if int(aid) in self.fail:
            raise RuntimeError("Garmin hiccup")
        return self.rows


class _SyncClient(_ZoneClient):
    def get_activity_details(self, aid, maxchart=2000, maxpoly=0):
        return _session_detail()


def test_schema_17_adds_the_zone_columns(sg, conn):
    cols = {r[1] for r in conn.execute("PRAGMA table_info(activities)")}
    assert {"hr_zones_json", "hr_zones_fetched_at"} <= cols
    assert sg.activity_archive.SCHEMA_VERSION == 17


def test_session_doc_carries_garmins_zone_edges(sg):
    doc = sg.distill_session(_strength_summary(), hr_zones=_EDGES)
    assert doc["zoneLo"] == [115, 142, 158, 168, 177]
    assert "zoneLo" not in sg.distill_session(_strength_summary()), "no edges fetched, none invented"
    no_strap = sg.distill_session(_strength_summary(averageHR=None, hrTimeInZone_1=0.0), hr_zones=_EDGES)
    assert "zoneLo" not in no_strap, "edges without heart rate describe nothing"
    assert "zoneLo" not in sg.distill_session(_strength_summary(), hr_zones=_EDGES[:4]), "all five or none"


def test_zone_pass_asks_for_heart_rate_sessions_newest_first(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _strength_summary(activityId=1, startTimeLocal="2026-07-01 18:00:00"),
        _strength_summary(activityId=2, startTimeLocal="2026-07-03 18:00:00"),
        _strength_summary(activityId=3, startTimeLocal="2026-07-02 18:00:00", averageHR=None),
        _act(4, "running", "2026-07-04 08:00:00", averageHR=150.0),
        _strength_summary(activityId=5, startTimeLocal="2026-07-05 18:00:00", sessionUid="hc-1"),
    ])
    client = _ZoneClient()
    assert sg._session_zones_pass(client, conn, limit=1) == 1
    assert client.asked == [2], "newest first, inside the budget"
    assert sg._session_zones_pass(client, conn) == 1
    assert client.asked == [2, 1], "no strap, a run and a shelf row are never asked"
    assert sg._session_zones_pass(client, conn) == 0, "write-once: never asked twice"
    assert json.loads(_row(conn, 1, "hr_zones_json"))[0]["zoneLowBoundary"] == 115
    assert _row(conn, 1, "hr_zones_fetched_at")


def test_zone_pass_banks_no_miss_and_survives_a_failure(sg, conn, monkeypatch):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [
        _strength_summary(activityId=1, startTimeLocal="2026-07-01 18:00:00"),
        _strength_summary(activityId=2, startTimeLocal="2026-07-02 18:00:00")])
    monkeypatch.setattr(sg, "warn", lambda m: None)
    assert sg._session_zones_pass(_ZoneClient(fail={2}), conn) == 1, "one failure never stops the pass"
    assert _row(conn, 2, "hr_zones_json") is None, "a failed fetch is not banked"
    assert sg._session_zones_pass(_ZoneClient(rows=[]), conn) == 0, "an empty answer is not banked"
    assert _row(conn, 2, "hr_zones_json") is None


def test_zone_edges_landing_redistil_the_session(sg, conn):
    arch = sg.activity_archive
    arch.upsert_activities(conn, [_strength_summary(activityId=1, startTimeLocal="2026-07-01 18:00:00")])
    arch.write_detail(conn, 1, _session_detail())
    assert sg._session_distill_pass(conn) == 1
    assert "zoneLo" not in json.loads(_row(conn, 1, "detail_distilled_json"))
    conn.execute("UPDATE activities SET distilled_at = '2000-01-01T00:00:00+00:00'")  # doc predates the edges
    conn.commit()
    assert sg._session_zones_pass(_ZoneClient(), conn) == 1
    assert arch.sessions_missing_distilled(conn, sg.SESSION_DISTILL_VERSION) == [1]
    assert sg._session_distill_pass(conn) == 1
    assert json.loads(_row(conn, 1, "detail_distilled_json"))["zoneLo"] == [115, 142, 158, 168, 177]
    assert sg._session_distill_pass(conn) == 0, "a document newer than its edges stays"


def test_archive_step_fetches_zone_edges_within_the_nightly_budget(sg, monkeypatch):
    monkeypatch.setattr(sg, "ZONES_PER_SYNC", 1)
    client = _SyncClient()
    sg.archive_step(client, [
        _strength_summary(activityId=1, startTimeLocal="2026-07-01 18:00:00"),
        _strength_summary(activityId=2, startTimeLocal="2026-07-02 18:00:00")])
    assert client.asked == [2]
