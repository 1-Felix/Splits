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
    assert arch.sessions_coverage(conn) == {"detailed": 2, "streamed": 0, "distilled": 0}
    sg._session_streams_pass(conn)
    arch.write_distilled(conn, 3, {"kind": "session", "kcal": 300}, version=1)
    assert arch.sessions_coverage(conn) == {"detailed": 2, "streamed": 2, "distilled": 1}
