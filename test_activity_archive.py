"""Unit tests for activity_archive.py (temp dir, no Garmin network)."""
import importlib.util
import json
import tempfile
from pathlib import Path

REPO = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("activity_archive", REPO / "activity_archive.py")
arch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(arch)


def _tmp() -> Path:
    return Path(tempfile.mkdtemp())


def _act(aid, name="Morning Run", start="2026-07-01 08:00:00", type_key="running"):
    return {
        "activityId": aid,
        "activityName": name,
        "startTimeLocal": start,
        "activityType": {"typeKey": type_key},
        "distance": 5000.0,
        "duration": 1800.0,
        "averageHR": 150.2,
        "maxHR": 172,
        "averageRunningCadenceInStepsPerMinute": 168.0,
        "elevationGain": 42.0,
    }


def test_double_upsert_dedupes():
    conn = arch.open_archive(_tmp())
    rows = [_act(1), _act(2, start="2026-07-02 08:00:00")]
    assert arch.upsert_activities(conn, rows) == 2, "first upsert: both new"
    assert arch.upsert_activities(conn, rows) == 0, "second upsert: nothing new"
    assert conn.execute("SELECT COUNT(*) FROM activities").fetchone()[0] == 2
    conn.close()


def test_fresh_summary_wins_first_seen_preserved():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1, name="Old Name")])
    sentinel = "2000-01-01T00:00:00"
    conn.execute("UPDATE activities SET first_seen_at = ?", (sentinel,))
    conn.commit()

    arch.upsert_activities(conn, [_act(1, name="Renamed on Garmin")])
    name, first_seen, updated = conn.execute(
        "SELECT name, first_seen_at, updated_at FROM activities WHERE activity_id = 1"
    ).fetchone()
    assert name == "Renamed on Garmin", "fresh summary must win"
    assert first_seen == sentinel, "first_seen_at must survive the re-upsert"
    assert updated != sentinel, "updated_at must be bumped"
    conn.close()


def test_rows_without_id_are_skipped():
    conn = arch.open_archive(_tmp())
    assert arch.upsert_activities(conn, [{"activityName": "no id"}, _act(5)]) == 1
    assert conn.execute("SELECT COUNT(*) FROM activities").fetchone()[0] == 1
    conn.close()


def test_detail_write_once():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1)])

    assert arch.write_detail(conn, 1, None) is False, "empty payload refused"
    assert arch.write_detail(conn, 1, {}) is False, "falsy payload refused"

    assert arch.write_detail(conn, 1, {"metricDescriptors": [1, 2]}) is True
    assert arch.write_detail(conn, 1, {"metricDescriptors": [9]}) is False, \
        "detail is write-once — a second payload must not overwrite"
    assert arch.write_detail(conn, 1, None) is False, "failed re-fetch must not erase"

    stored = conn.execute("SELECT detail_json FROM activities WHERE activity_id = 1").fetchone()[0]
    assert "1, 2" in stored, "original detail payload must be intact"
    assert arch.write_detail(conn, 999, {"x": 1}) is False, "unknown activity: no row written"
    conn.close()


def test_missing_detail_ids_order_and_limit():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [
        _act(1, start="2026-07-01 08:00:00"),
        _act(2, start="2026-07-03 08:00:00"),
        _act(3, start="2026-07-02 08:00:00"),
    ])
    assert arch.missing_detail_ids(conn) == [2, 3, 1], "newest first"
    assert arch.missing_detail_ids(conn, limit=2) == [2, 3], "cap respected"
    arch.write_detail(conn, 2, {"d": 1})
    assert arch.missing_detail_ids(conn) == [3, 1], "filled detail drops out"
    conn.close()


def test_wellness_same_day_refresh():
    conn = arch.open_archive(_tmp())
    arch.upsert_wellness(conn, "2026-07-05", {"resting_hr": 47, "hrv": 55, "sleep_hours": 7.2},
                         {"score": 41})
    arch.upsert_wellness(conn, "2026-07-05", {"resting_hr": 46, "hrv": 58, "sleep_hours": 7.2},
                         {"score": 44})
    rows = conn.execute("SELECT date, resting_hr, hrv FROM daily_wellness").fetchall()
    assert rows == [("2026-07-05", 46, 58)], "exactly one row per date, later sync wins"
    conn.close()


def test_corrupt_db_quarantined_and_recreated():
    d = _tmp()
    db = arch.archive_path(d)
    db.write_text("this is not a sqlite database at all", encoding="utf-8")

    conn = arch.open_archive(d)  # must not raise
    assert arch.upsert_activities(conn, [_act(1)]) == 1, "fresh archive is usable"
    conn.close()

    quarantined = list(d.glob("activity-archive.db.corrupt-*"))
    assert len(quarantined) == 1, "corrupt file renamed aside, not deleted"
    assert "not a sqlite database" in quarantined[0].read_text(encoding="utf-8")


def test_meta_and_coverage():
    conn = arch.open_archive(_tmp())
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    arch.set_meta(conn, "expected_activity_count", 536)
    assert arch.get_meta(conn, "expected_activity_count") == "536"

    arch.upsert_activities(conn, [
        _act(1, start="2024-05-12 09:00:00"),
        _act(2, start="2026-07-03 08:00:00"),
        _act(3, start="2026-01-01 08:00:00", type_key="strength_training"),
    ])
    arch.write_detail(conn, 2, {"d": 1})
    arch.upsert_wellness(conn, "2026-07-05", {}, {})

    cov = arch.coverage(conn)
    assert cov["total"] == 3
    assert cov["by_year"] == {"2024": 1, "2026": 2}
    assert cov["by_type"]["running"] == 2 and cov["by_type"]["strength_training"] == 1
    assert cov["with_detail"] == 1 and cov["without_detail"] == 2
    assert cov["wellness_rows"] == 1
    assert cov["earliest"].startswith("2024-05-12") and cov["latest"].startswith("2026-07-03")
    conn.close()


# ──────────────────────────────────────────────────────────────────────────────
# schema v2 (insight-metrics): migration + derived-table accessors
# ──────────────────────────────────────────────────────────────────────────────
# The v1 schema as it shipped in stage 1 — frozen here so the migration test
# exercises a genuine v1 file, not whatever SCHEMA_SQL currently says.
_V1_SCHEMA = """
CREATE TABLE activities (
  activity_id       INTEGER PRIMARY KEY,
  start_time_local  TEXT NOT NULL,
  type_key          TEXT,
  name              TEXT,
  distance_m        REAL,
  duration_s        REAL,
  avg_hr            INTEGER,
  max_hr            INTEGER,
  avg_cadence       REAL,
  elevation_gain_m  REAL,
  summary_json      TEXT NOT NULL,
  detail_json       TEXT,
  detail_fetched_at TEXT,
  first_seen_at     TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);
CREATE INDEX idx_activities_start ON activities(start_time_local);
CREATE TABLE daily_wellness (
  date TEXT PRIMARY KEY, resting_hr INTEGER, hrv INTEGER, sleep_hours REAL,
  raw_json TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE archive_meta (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO archive_meta VALUES ('schema_version', '1');
"""


def _make_v1_db(d):
    import sqlite3
    conn = sqlite3.connect(arch.archive_path(d))
    conn.executescript(_V1_SCHEMA)
    conn.execute(
        "INSERT INTO activities (activity_id, start_time_local, type_key, summary_json,"
        " detail_json, first_seen_at, updated_at) VALUES (1, '2024-05-12 09:00:00',"
        " 'running', '{}', '{\"metricDescriptors\": []}', 'x', 'x')")
    conn.commit()
    conn.close()


def test_v1_migration_preserves_data():
    d = _tmp()
    _make_v1_db(d)
    conn = arch.open_archive(d)  # migration happens on open (v1 → current)
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION), \
        "version stamped forward"
    assert conn.execute("SELECT COUNT(*) FROM activities").fetchone()[0] == 1, \
        "v1 rows untouched by the migration"
    assert conn.execute("SELECT COUNT(*) FROM run_metrics").fetchone()[0] == 0
    assert arch.race_predictions_empty(conn) is True
    conn.close()

    conn = arch.open_archive(d)  # idempotent re-open at the current version
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    assert conn.execute("SELECT COUNT(*) FROM activities").fetchone()[0] == 1
    conn.close()


def _metrics_row(aid, version, start="2026-07-01 08:00:00", **overrides):
    row = {
        "activity_id": aid, "metrics_version": version,
        "start_time_local": start, "is_treadmill": 0,
        "best_1k_s": 290.0, "best_mile_s": 480.0, "best_5k_s": 1620.0,
        "best_10k_s": None, "best_half_s": None,
        "refhr_time_s": 1200.0, "refhr_dist_m": 3400.0,
        "refpace_time_s": 800.0, "refpace_cadence_x_time": 132000.0,
    }
    row.update(overrides)
    return row


def test_run_metrics_upsert_replaces_stale_version():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1)])
    arch.upsert_run_metrics(conn, _metrics_row(1, version=1))
    arch.upsert_run_metrics(conn, _metrics_row(1, version=2, best_1k_s=280.0))
    rows = conn.execute(
        "SELECT metrics_version, best_1k_s FROM run_metrics WHERE activity_id = 1"
    ).fetchall()
    assert rows == [(2, 280.0)], "recompute replaces the stale-version row, never duplicates"
    conn.close()


def test_runs_missing_metrics_detail_and_version():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [
        _act(1, start="2026-07-01 08:00:00"),                          # detail + current row
        _act(2, start="2026-07-02 08:00:00"),                          # detail, stale row
        _act(3, start="2026-07-03 08:00:00"),                          # no detail yet
        _act(4, start="2026-07-04 08:00:00", type_key="strength_training"),  # not a run
        _act(5, start="2026-07-05 08:00:00", type_key="treadmill_running"),  # detail, no row
    ])
    for aid in (1, 2, 4, 5):
        arch.write_detail(conn, aid, {"d": 1})
    arch.upsert_run_metrics(conn, _metrics_row(1, version=2))
    arch.upsert_run_metrics(conn, _metrics_row(2, version=1))  # stale

    missing = arch.runs_missing_metrics(conn, version=2)
    assert [(r[0], r[2]) for r in missing] == \
        [(2, "running"), (5, "treadmill_running")], \
        "stale-version + never-computed runs, ordered by start; non-runs and detail-less skipped"
    conn.close()


def test_race_prediction_same_day_refresh():
    conn = arch.open_archive(_tmp())
    arch.upsert_race_prediction(conn, "2026-07-05",
                                {"time_5k_s": 1500.0, "half_s": 7255.0},
                                {"time5K": 1500.0}, "backfill")
    arch.upsert_race_prediction(conn, "2026-07-05",
                                {"time_5k_s": 1495.0, "half_s": 7240.0},
                                {"time5K": 1495.0}, "sync")
    rows = conn.execute(
        "SELECT date, time_5k_s, half_s, source FROM race_predictions").fetchall()
    assert rows == [("2026-07-05", 1495.0, 7240.0, "sync")], \
        "one row per date, later upsert wins"
    assert arch.race_predictions_empty(conn) is False
    conn.close()


def test_detail_payload_roundtrip():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1), _act(2)])
    arch.write_detail(conn, 1, {"metricDescriptors": [{"key": "sumDistance"}]})
    assert arch.detail_payload(conn, 1) == {"metricDescriptors": [{"key": "sumDistance"}]}
    assert arch.detail_payload(conn, 2) is None, "no detail yet → None"
    assert arch.detail_payload(conn, 999) is None, "unknown id → None"
    conn.close()


# ──────────────────────────────────────────────────────────────────────────────
# sync integration (sync_garmin.archive_step / verify_archive), still no network
# ──────────────────────────────────────────────────────────────────────────────
_sg_spec = importlib.util.spec_from_file_location("sync_garmin", REPO / "sync_garmin.py")
sg = importlib.util.module_from_spec(_sg_spec)
_sg_spec.loader.exec_module(sg)


def _steady_detail(seconds=1500, speed=2.2, hr=135, cad=170):
    """A realistic raw detail payload: 1 Hz samples at constant speed — enough
    for the metrics engine to extract best efforts and band aggregates."""
    keys = ("directTimestamp", "sumDistance", "directHeartRate",
            "directRunCadence", "directGradeAdjustedSpeed")
    rows = [{"metrics": [1_700_000_000_000 + i * 1000, speed * i, hr, cad, speed]}
            for i in range(seconds + 1)]
    return {
        "metricDescriptors": [{"key": k, "metricsIndex": i} for i, k in enumerate(keys)],
        "activityDetailMetrics": rows,
    }


class _FakeClient:
    def get_activity_details(self, aid, maxchart=2000, maxpoly=0):
        return _steady_detail()

    def get_race_predictions(self, startdate=None, enddate=None, _type=None):
        return [{"calendarDate": startdate, "time5K": 1500.0,
                 "timeHalfMarathon": 7300.0}]


def _patched_dirs(d: Path):
    orig = (sg.DATA_DIR, sg.CACHE_DIR)
    sg.DATA_DIR, sg.CACHE_DIR = d, d / ".garmin_cache"
    return orig


def test_archive_step_banks_everything():
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        acts = [_act(1), _act(2, start="2026-07-02 08:00:00")]
        readiness = {"restingHR": 47, "hrv": 55, "sleepHours": 7.5, "score": 41}
        sg.archive_step(_FakeClient(), acts)
        # empty sleep window: today's readiness row is still banked (fetch_sleep failed)
        sg.wellness_step(_FakeClient(), readiness, [])
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig

    conn = arch.open_archive(d)
    cov = arch.coverage(conn)
    assert cov["total"] == 2 and cov["with_detail"] == 2, "summaries + detail top-up banked"
    assert cov["wellness_rows"] == 1, "today's wellness row banked"
    assert arch.get_meta(conn, "expected_activity_count") == "2", "expectations ratcheted"
    assert arch.get_meta(conn, "last_append_at"), "append stamped"
    conn.close()


def test_archive_step_failsoft():
    """The exact wrapper main() uses must swallow ANY archive failure — the
    sync's exit code stays 0 even when the archive is unwritable."""
    def boom(*_a, **_k):
        raise RuntimeError("disk full / file locked / volume gone")

    orig = sg.activity_archive.open_archive
    sg.activity_archive.open_archive = boom
    try:
        result = sg.safe(lambda: sg.archive_step(_FakeClient(), [_act(1)]), None, "archive step")
        assert result is None, "archive failure must degrade to a warning, never raise"
    finally:
        sg.activity_archive.open_archive = orig


def test_metrics_step_extracts_banks_and_assembles():
    """The full D8 chain against a seeded archive: archive step → metrics step
    (extraction + backfill + banking) → fetch_insights yields the block."""
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        acts = [_act(1, start="2026-06-14 08:00:00"),
                _act(2, start="2026-07-02 08:00:00")]
        sg.archive_step(_FakeClient(), acts)
        pred_doc = {"calendarDate": sg.TODAY.isoformat(), "time5K": 1500.0,
                    "time10K": 3200.0, "timeHalfMarathon": 7255.0}
        sg.metrics_step(_FakeClient(), pred_doc)

        conn = arch.open_archive(d)
        mcov = arch.metrics_coverage(conn, sg.insight_metrics.METRICS_VERSION)
        assert mcov["detailed_runs"] == 2 and mcov["at_version"] == 2, \
            "every detailed run extracted at the current version"
        assert mcov["stale"] == 0
        assert mcov["prediction_rows"] >= 2, "backfill + today's banked row"
        sources = {r[0] for r in conn.execute(
            "SELECT DISTINCT source FROM race_predictions")}
        assert sources == {"backfill", "sync"}, \
            "empty table triggered the history backfill, then today was banked"
        conn.close()

        data = {"predictions": {}}
        sg.attach_blocks_step(data)
        insights = data.get("insights")
        assert insights is not None and insights["metricsVersion"] >= 1
        assert insights["efficiency"]["monthly"][0]["month"] == "2026-06"
        sg.metrics_step(_FakeClient(), pred_doc)   # idempotent second sync
        conn = arch.open_archive(d)
        assert arch.runs_missing_metrics(conn, sg.insight_metrics.METRICS_VERSION) == [], \
            "second sync finds nothing to extract"
        conn.close()
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_metrics_failsoft_and_insights_omitted():
    """6.4 fail-soft proof: with the archive db unreachable, every new step
    degrades to a warning through the exact safe() wrappers main() and
    build_data use, and the derived keys are simply absent — the regression
    the coach_pass extraction almost introduced, since build_data itself is
    NOT safe()-wrapped and an unguarded open_archive would sink the sync."""
    def boom(*_a, **_k):
        raise RuntimeError("db locked / volume gone")

    orig = sg.activity_archive.open_archive
    sg.activity_archive.open_archive = boom
    try:
        assert sg.safe(lambda: sg.metrics_step(_FakeClient(), {}), None, "metrics step") is None
        assert sg.safe(lambda: sg.wellness_step(_FakeClient(), {}, []), None,
                       "wellness banking") is None
        data = {"predictions": {}}
        assert sg.safe(lambda: sg.attach_blocks_step(data), None,
                       "coach block assembly") is None
        assert "insights" not in data, "failed assembly → no insights, never a partial"
    finally:
        sg.activity_archive.open_archive = orig


def test_fetch_insights_empty_archive_returns_none():
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        arch.open_archive(d).close()   # valid but empty archive
        data = {"predictions": {}}
        sg.attach_blocks_step(data)
        assert "insights" not in data, \
            "no run_metrics yet → block omitted, dashboard keeps working"
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_verify_archive_regression_exit_codes():
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        conn = arch.open_archive(d)
        arch.upsert_activities(conn, [_act(1, start="2024-05-12 09:00:00"), _act(2)])
        arch.set_meta(conn, "expected_activity_count", 2)
        arch.set_meta(conn, "expected_earliest", "2024-05-12 09:00:00")
        conn.close()
        assert sg.verify_archive() == 0, "matching expectations → exit 0"

        conn = arch.open_archive(d)
        arch.set_meta(conn, "expected_activity_count", 536)
        conn.close()
        assert sg.verify_archive() == 1, "count below expectation → exit 1"
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_verify_archive_missing_db():
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        assert sg.verify_archive() == 2, "no archive file → distinct exit code"
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_verify_archive_metrics_coverage_paths():
    """8.2 — verify exits non-zero, naming the reason, when metrics coverage
    regresses; a pre-engine archive (no run_metrics at all) still passes."""
    d = _tmp()
    orig = _patched_dirs(d)
    version = sg.insight_metrics.METRICS_VERSION
    try:
        conn = arch.open_archive(d)
        arch.upsert_activities(conn, [_act(1), _act(2, start="2026-07-02 08:00:00")])
        arch.write_detail(conn, 1, {"d": 1})
        arch.write_detail(conn, 2, {"d": 1})
        conn.close()
        assert sg.verify_archive() == 0, "pre-engine archive (metrics never ran) passes"

        conn = arch.open_archive(d)
        arch.upsert_run_metrics(conn, _metrics_row(1, version=version))
        conn.close()
        assert sg.verify_archive() == 1, "partial extraction after a sync → regression"

        conn = arch.open_archive(d)
        arch.upsert_run_metrics(conn, _metrics_row(2, version=version,
                                                   start="2026-07-02 08:00:00"))
        conn.close()
        assert sg.verify_archive() == 0, "full coverage at the current version passes"

        conn = arch.open_archive(d)
        arch.upsert_run_metrics(conn, _metrics_row(2, version=version - 1,
                                                   start="2026-07-02 08:00:00"))
        conn.close()
        assert sg.verify_archive() == 1, "stale-version leftovers → regression"
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


# ──────────────────────────────────────────────────────────────────────────────
# schema v3 (coach-loop): migration + snapshot/compliance accessors
# ──────────────────────────────────────────────────────────────────────────────
# The v2 additions as they shipped in stage 2 — frozen so the migration test
# exercises a genuine v2 file.
_V2_ADDITIONS = """
CREATE TABLE run_metrics (
  activity_id INTEGER PRIMARY KEY REFERENCES activities(activity_id),
  metrics_version INTEGER NOT NULL, start_time_local TEXT NOT NULL,
  is_treadmill INTEGER NOT NULL,
  best_1k_s REAL, best_mile_s REAL, best_5k_s REAL, best_10k_s REAL,
  best_half_s REAL, refhr_time_s REAL, refhr_dist_m REAL,
  refpace_time_s REAL, refpace_cadence_x_time REAL, computed_at TEXT NOT NULL
);
CREATE TABLE race_predictions (
  date TEXT PRIMARY KEY, time_5k_s REAL, time_10k_s REAL, half_s REAL,
  marathon_s REAL, raw_json TEXT NOT NULL, source TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
UPDATE archive_meta SET value = '2' WHERE key = 'schema_version';
INSERT INTO run_metrics VALUES (1, 1, '2024-05-12 09:00:00', 0,
  300, 500, 1700, 3700, NULL, 600, 1800, 400, 62000, 'x');
"""


def test_v2_to_v3_migration_preserves_data():
    d = _tmp()
    _make_v1_db(d)
    import sqlite3
    conn = sqlite3.connect(arch.archive_path(d))
    conn.executescript(_V2_ADDITIONS)
    conn.commit()
    conn.close()

    conn = arch.open_archive(d)  # v2 → current on open
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    assert conn.execute("SELECT COUNT(*) FROM activities").fetchone()[0] == 1
    assert conn.execute("SELECT COUNT(*) FROM run_metrics").fetchone()[0] == 1, \
        "v2 derived rows untouched"
    assert conn.execute("SELECT COUNT(*) FROM plan_snapshots").fetchone()[0] == 0
    assert conn.execute("SELECT COUNT(*) FROM plan_compliance").fetchone()[0] == 0
    conn.close()

    conn = arch.open_archive(d)  # idempotent re-open at the current version
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    assert conn.execute("SELECT COUNT(*) FROM run_metrics").fetchone()[0] == 1
    conn.close()


def test_plan_snapshot_dedupe():
    conn = arch.open_archive(_tmp())
    a = arch.bank_plan_snapshot(conn, "export const planData = 1;", {"block": []}, "2026-07-05")
    b = arch.bank_plan_snapshot(conn, "export const planData = 1;", {"block": []}, "2026-07-06")
    assert a == b, "identical text → the existing snapshot id"
    assert conn.execute("SELECT COUNT(*) FROM plan_snapshots").fetchone()[0] == 1
    c = arch.bank_plan_snapshot(conn, "export const planData = 2;", {"block": [1]}, "2026-07-07")
    assert c != a
    assert arch.snapshot_plan(conn, c) == {"block": [1]}
    assert arch.snapshot_plan(conn, 999) is None
    conn.close()


def _crow(date, wk="Wk 1", status="done", version=1, snapshot_id=1, kind="run"):
    return {"date": date, "wk": wk, "snapshot_id": snapshot_id,
            "compliance_version": version, "planned_kind": kind,
            "planned_km": 5, "planned_load": "Easy", "planned_title": "Easy Run",
            "status": status, "reason": None, "actual_km": None,
            "actual_pace_s": None, "actual_hr": None, "activity_id": None}


def test_replace_compliance_week_is_scoped_and_idempotent():
    conn = arch.open_archive(_tmp())
    arch.replace_compliance_week(conn, "2026-06-29", "2026-07-05",
                                 [_crow("2026-07-01"), _crow("2026-07-03")])
    arch.replace_compliance_week(conn, "2026-07-06", "2026-07-12",
                                 [_crow("2026-07-08", wk="Wk 2")])
    # replacing week 1 leaves week 2 untouched and fully swaps week 1's rows
    arch.replace_compliance_week(conn, "2026-06-29", "2026-07-05",
                                 [_crow("2026-07-01", status="missed")])
    rows = arch.compliance_rows(conn)
    assert [r["date"] for r in rows] == ["2026-07-01", "2026-07-08"]
    assert rows[0]["status"] == "missed"
    assert rows[1]["wk"] == "Wk 2"
    # unplanned rows sort after the planned row of the same date
    arch.replace_compliance_week(conn, "2026-07-06", "2026-07-12", [
        {**_crow("2026-07-08", wk="Wk 2"), "planned_kind": None, "status": "unplanned"},
        _crow("2026-07-08", wk="Wk 2"),
    ])
    rows = arch.compliance_rows(conn, since_date="2026-07-06")
    assert rows[0]["planned_kind"] == "run" and rows[1]["planned_kind"] is None
    conn.close()


def test_stale_compliance_weeks_and_coverage():
    conn = arch.open_archive(_tmp())
    arch.bank_plan_snapshot(conn, "raw", {"block": []}, "2026-07-05")
    arch.replace_compliance_week(conn, "2026-06-29", "2026-07-05",
                                 [_crow("2026-07-01", version=1)])
    arch.replace_compliance_week(conn, "2026-07-06", "2026-07-12",
                                 [_crow("2026-07-08", wk="Wk 2", version=2)])
    assert arch.stale_compliance_weeks(conn, 2) == [(1, "Wk 1")]
    cov = arch.compliance_coverage(conn, 2)
    assert cov == {"snapshots": 1, "rows": 2, "weeks_scored": 2, "stale": 1,
                   "latest_scored": "2026-07-08"}
    conn.close()


# ──────────────────────────────────────────────────────────────────────────────
# schema v4 (progress-views): distilled-detail column + accessors + sync pass
# ──────────────────────────────────────────────────────────────────────────────
# The v3 additions as they shipped in stage 4 — frozen so the migration test
# exercises a genuine v3 file.
_V3_ADDITIONS = """
CREATE TABLE plan_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT, sha256 TEXT NOT NULL UNIQUE,
  first_seen_date TEXT NOT NULL, plan_json TEXT NOT NULL
);
CREATE TABLE plan_compliance (
  id INTEGER PRIMARY KEY AUTOINCREMENT, date TEXT NOT NULL, wk TEXT,
  snapshot_id INTEGER NOT NULL REFERENCES plan_snapshots(id),
  compliance_version INTEGER NOT NULL, planned_kind TEXT, planned_km REAL,
  planned_load TEXT, planned_title TEXT, status TEXT NOT NULL, reason TEXT,
  actual_km REAL, actual_pace_s REAL, actual_hr INTEGER, activity_id INTEGER,
  updated_at TEXT NOT NULL
);
UPDATE archive_meta SET value = '3' WHERE key = 'schema_version';
"""


def test_v3_to_v4_migration_is_additive():
    d = _tmp()
    _make_v1_db(d)
    import sqlite3
    conn = sqlite3.connect(arch.archive_path(d))
    conn.executescript(_V2_ADDITIONS)
    conn.executescript(_V3_ADDITIONS)
    conn.commit()
    conn.close()

    conn = arch.open_archive(d)  # v3 → current on open; the v4 column is what this test guards
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION), \
        "version stamped forward"
    aid, detail, distilled = conn.execute(
        "SELECT activity_id, detail_json, detail_distilled_json FROM activities"
    ).fetchone()
    assert aid == 1 and detail is not None and distilled is None, \
        "v3 rows untouched; the new column starts NULL"
    assert conn.execute("SELECT COUNT(*) FROM run_metrics").fetchone()[0] == 1
    conn.close()

    # an "old reader" (SQL naming only pre-v4 columns) works unchanged
    conn = sqlite3.connect(arch.archive_path(d))
    rows = conn.execute(
        "SELECT activity_id, start_time_local, detail_json FROM activities").fetchall()
    assert len(rows) == 1
    conn.close()

    conn = arch.open_archive(d)  # idempotent re-open at the current version
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    conn.close()


def test_write_distilled_and_missing_list():
    import json
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [
        _act(1, start="2026-07-01 08:00:00"),
        _act(2, start="2026-07-02 08:00:00"),
        _act(3, start="2026-07-03 08:00:00", type_key="strength_training"),
        _act(4, start="2026-07-04 08:00:00"),
    ])
    for aid in (1, 2, 3):
        arch.write_detail(conn, aid, {"d": 1})
    assert arch.runs_missing_distilled(conn) == [1, 2], \
        "runs with raw detail only, oldest first; non-runs and detail-less skipped"

    assert arch.write_distilled(conn, 1, None) is False, "empty distill refused"
    assert arch.write_distilled(conn, 999, {"splits": []}) is False, "unknown id: no row"
    assert arch.write_distilled(conn, 1, {"splits": [], "driftBpm": 3}) is True
    assert arch.runs_missing_distilled(conn) == [2], "distilled run drops off the list"
    # distilled is derived and disposable — a recompute replaces, never duplicates
    assert arch.write_distilled(conn, 1, {"splits": [], "driftBpm": 5}) is True
    stored = json.loads(conn.execute(
        "SELECT detail_distilled_json FROM activities WHERE activity_id = 1"
    ).fetchone()[0])
    assert stored["driftBpm"] == 5
    assert arch.summary_payload(conn, 1)["activityId"] == 1
    assert arch.summary_payload(conn, 999) is None
    conn.close()


def test_distill_on_topup_and_recovery_pass():
    """progress-views 2.3 + 2.4 — a topped-up run gains distilled detail in the
    same sync; the recovery pass heals pre-v4 rows from stored payloads with no
    client anywhere near it; raw payloads stay byte-identical."""
    import json
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        sg.archive_step(_FakeClient(), [_act(1), _act(2, start="2026-07-02 08:00:00")])
        # fix-distill-parity D3: distillation is its own step now, AFTER
        # archive_step's lap fetch and workouts_step — never inside archive_step
        conn = arch.open_archive(d)
        assert arch.distilled_coverage(conn)["distilled"] == 0, \
            "archive_step no longer distills — that is distill_step's job"
        conn.close()
        sg.distill_step()
        conn = arch.open_archive(d)
        assert arch.distilled_coverage(conn) == \
            {"detailed_runs": 2, "distilled": 2, "missing": 0}, \
            "topped-up runs distilled by the distill step of the same sync"

        # the stored copy IS the recent-run contract from the same distiller
        stored = json.loads(conn.execute(
            "SELECT detail_distilled_json FROM activities WHERE activity_id = 1"
        ).fetchone()[0])
        fresh = sg.fetch_run_detail(_FakeClient(), _act(1))
        assert stored == fresh, "one distiller, two callers"
        # v13: the write stamped the distiller version and a timestamp
        ver, at = conn.execute(
            "SELECT distilled_version, distilled_at FROM activities "
            "WHERE activity_id = 1").fetchone()
        assert ver == sg.GARMIN_DISTILL_VERSION and at, \
            "the distilled copy records what computed it, and when"

        # recovery: blank one row's distilled copy (a pre-v4 archive in
        # miniature) and heal it from the stored raw payload
        raw_before = conn.execute(
            "SELECT detail_json FROM activities WHERE activity_id = 2").fetchone()[0]
        conn.execute(
            "UPDATE activities SET detail_distilled_json = NULL WHERE activity_id = 2")
        conn.commit()
        assert sg._distill_pass(conn) == 1, "recovery pass heals the gap"
        assert sg._distill_pass(conn) == 0, "idempotent — second pass finds nothing"
        raw_after = conn.execute(
            "SELECT detail_json FROM activities WHERE activity_id = 2").fetchone()[0]
        assert raw_after == raw_before, "raw payload untouched by distillation"
        conn.close()
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_distilled_compact_agrees_with_the_lap_sourced_document():
    """fix-distill-parity M8: the distiller is given the run's banked laps
    (and workout, when one exists), so the compact `intervals` summary is the
    SAME reading as /run/:id's full document — before this it was stream-only
    even for lap-sourced runs. Mutation-proven: restoring `laps=None` at the
    distiller's build_document call sends the source assertion red."""
    import json
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        conn = arch.open_archive(d)
        a = _act(1)
        a["hasIntensityIntervals"] = True
        arch.upsert_activities(conn, [a])
        # _steady_detail carries no sumDuration/directSpeed, so the lens would
        # get no usable stream from it — this detail does (flat 2.8 m/s; the
        # device laps decide everything on the lap path anyway)
        keys = ("sumDuration", "sumDistance", "directHeartRate", "directSpeed")
        det = {
            "metricDescriptors": [
                {"key": k, "metricsIndex": i} for i, k in enumerate(keys)],
            "activityDetailMetrics": [
                {"metrics": [i, 2.8 * i, 150, 2.8]} for i in range(1400)],
        }
        arch.write_detail(conn, 1, det)
        laps = [{"intensityType": "WARMUP", "duration": 200.0, "distance": 500.0,
                 "averageSpeed": 2.5, "wktStepIndex": 0}]
        for _ in range(3):
            laps.append({"intensityType": "ACTIVE", "duration": 250.0,
                         "distance": 1000.0, "averageSpeed": 4.0,
                         "wktStepIndex": 1})
            laps.append({"intensityType": "REST", "duration": 60.0,
                         "distance": 130.0, "averageSpeed": 2.2,
                         "wktStepIndex": 2})
        laps.append({"intensityType": "COOLDOWN", "duration": 170.0,
                     "distance": 400.0, "averageSpeed": 2.4, "wktStepIndex": 3})
        assert arch.write_laps(conn, 1, laps) is True
        assert sg._distill_pass(conn) == 1
        iv = json.loads(conn.execute(
            "SELECT detail_distilled_json FROM activities WHERE activity_id = 1"
        ).fetchone()[0])["intervals"]
        assert iv["source"] == "laps", \
            "the compact summary reads the device laps, same as the full document"
        assert iv["shape"] == "reps"
        assert iv["label"] == "3×1 km"
        conn.close()
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_sync_distills_after_workouts_and_before_intervals():
    """fix-distill-parity D3: archive → workouts → distill → intervals. The
    behavioral tests call distill_step directly, so only this pins that
    main() actually invokes it, in the position that guarantees tonight's
    run is distilled with its laps and prescription in hand. Mutation-proven:
    deleting the distill_step call (or moving it before workouts_step) goes
    red."""
    import inspect
    src = inspect.getsource(sg.main)
    order = [src.index(name) for name in
             ("archive_step", "workouts_step", "distill_step", "intervals_step")]
    assert -1 not in order
    assert order == sorted(order), \
        "main() must run archive, workouts, distill, intervals — in that order"


def test_distilled_staleness_clauses():
    """fix-distill-parity D2, all four ways a distilled copy goes stale — and
    the fifth case: a current, complete copy is NOT stale (the pass stays
    idempotent). Each clause mutation-proven by deleting it from the SQL."""
    V = sg.GARMIN_DISTILL_VERSION
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1)])
    arch.write_detail(conn, 1, {"d": 1})

    # missing copy → listed (the pre-existing clause)
    assert arch.runs_missing_distilled(conn, V) == [1]

    # current version, complete → NOT stale
    assert arch.write_distilled(conn, 1, {"splits": []}, version=V) is True
    assert arch.runs_missing_distilled(conn, V) == [], "idempotent when current"

    # pre-v13 row (NULL version) → stale: the one-off self-heal
    conn.execute("UPDATE activities SET distilled_version = NULL WHERE activity_id = 1")
    conn.commit()
    assert arch.runs_missing_distilled(conn, V) == [1], "NULL version is stale"

    # older version → stale
    arch.write_distilled(conn, 1, {"splits": []}, version=V)
    conn.execute("UPDATE activities SET distilled_version = ? WHERE activity_id = 1",
                 (V - 1,))
    conn.commit()
    assert arch.runs_missing_distilled(conn, V) == [1], "older version is stale"

    # laps fetched AFTER the distill → stale
    arch.write_distilled(conn, 1, {"splits": []}, version=V)
    arch.write_laps(conn, 1, [{"distance": 1000, "duration": 250}])
    conn.execute("""UPDATE activities SET distilled_at = '2026-07-11T06:00:00+02:00',
                    laps_fetched_at = '2026-07-12T06:00:00+02:00'
                    WHERE activity_id = 1""")
    conn.commit()
    assert arch.runs_missing_distilled(conn, V) == [1], "late laps make it stale"

    # workout banked AFTER the distill → stale
    arch.write_distilled(conn, 1, {"splits": []}, version=V)
    conn.execute("""UPDATE activities SET laps_fetched_at = NULL,
                    summary_json = json_set(summary_json, '$.workoutId', 42),
                    distilled_at = '2026-07-11T06:00:00+02:00'
                    WHERE activity_id = 1""")
    conn.commit()
    arch.write_workout(conn, 42, {"workoutName": "w"}, provenance="first-sight")
    conn.execute("UPDATE workouts SET fetched_at = '2026-07-12T06:00:00+02:00' "
                 "WHERE workout_id = 42")
    conn.commit()
    assert arch.runs_missing_distilled(conn, V) == [1], "late workout makes it stale"

    # …and once re-distilled after all that, the run settles again
    arch.write_distilled(conn, 1, {"splits": []}, version=V)
    assert arch.runs_missing_distilled(conn, V) == [], "re-distilled → settled"
    conn.close()


def test_verify_archive_distilled_coverage_paths():
    """progress-views 2.5 — verify exits non-zero when distillation falls
    behind raw detail; a fully pre-v4 archive (nothing distilled) still passes."""
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        conn = arch.open_archive(d)
        arch.upsert_activities(conn, [_act(1), _act(2, start="2026-07-02 08:00:00")])
        arch.write_detail(conn, 1, {"d": 1})
        arch.write_detail(conn, 2, {"d": 1})
        conn.close()
        assert sg.verify_archive() == 0, "pre-v4 archive (no distilled rows) passes"

        conn = arch.open_archive(d)
        arch.write_distilled(conn, 1, {"splits": []})
        conn.close()
        assert sg.verify_archive() == 1, "partial distillation → regression"

        conn = arch.open_archive(d)
        arch.write_distilled(conn, 2, {"splits": []})
        conn.close()
        assert sg.verify_archive() == 0, "full distilled coverage passes"

        conn = arch.open_archive(d)
        arch.set_meta(conn, "expected_distilled_runs", 5)
        conn.close()
        assert sg.verify_archive() == 1, "count below the ratchet → regression"
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


# ──────────────────────────────────────────────────────────────────────────────
# schema v6 (run-detail): columnar stream column + accessors + sync pass
# ──────────────────────────────────────────────────────────────────────────────
class _StreamFakeClient(_FakeClient):
    """_FakeClient whose raw detail also carries the stream axes (sumDuration),
    so the stream distiller has something to reshape."""
    def get_activity_details(self, aid, maxchart=2000, maxpoly=0):
        det = _steady_detail()
        det["metricDescriptors"].append(
            {"key": "sumDuration", "metricsIndex": len(det["metricDescriptors"])})
        for i, row in enumerate(det["activityDetailMetrics"]):
            row["metrics"].append(float(i))
        return det


def test_v6_streams_column_additive_and_idempotent():
    d = _tmp()
    conn = arch.open_archive(d)
    arch.upsert_activities(conn, [_act(1)])
    cols = [r[1] for r in conn.execute("PRAGMA table_info(activities)")]
    assert cols.count("detail_streams_json") == 1, "v6 column exists exactly once"
    assert conn.execute("SELECT detail_streams_json FROM activities").fetchone()[0] is None, \
        "the new column starts NULL"
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    conn.close()
    conn = arch.open_archive(d)   # idempotent re-open at the current version
    cols = [r[1] for r in conn.execute("PRAGMA table_info(activities)")]
    assert cols.count("detail_streams_json") == 1
    # an "old reader" naming only pre-v6 columns works unchanged
    assert conn.execute("SELECT activity_id, detail_json FROM activities").fetchone()[0] == 1
    conn.close()


def test_write_streams_and_missing_list():
    import json
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [
        _act(1, start="2026-07-01 08:00:00"),
        _act(2, start="2026-07-02 08:00:00"),
        _act(3, start="2026-07-03 08:00:00", type_key="strength_training"),
        _act(4, start="2026-07-04 08:00:00"),
    ])
    for aid in (1, 2, 3):
        arch.write_detail(conn, aid, {"d": 1})
    assert arch.runs_missing_streams(conn) == [1, 2], \
        "runs with raw detail only, oldest first; non-runs and detail-less skipped"

    assert arch.write_streams(conn, 1, None) is False, "empty streams refused"
    assert arch.write_streams(conn, 999, {"t": [0]}) is False, "unknown id: no row"
    assert arch.write_streams(conn, 1, {"t": [0, 1], "d": [0, 3]}) is True
    assert arch.runs_missing_streams(conn) == [2], "streamed run drops off the list"
    # streams are derived and disposable — a recompute replaces, never duplicates
    assert arch.write_streams(conn, 1, {"t": [0], "d": [9]}) is True
    stored = json.loads(conn.execute(
        "SELECT detail_streams_json FROM activities WHERE activity_id = 1").fetchone()[0])
    assert stored["d"] == [9]
    assert arch.streams_coverage(conn) == {"detailed_runs": 2, "streamed": 1, "missing": 1}
    conn.close()


def test_streams_pass_recovery_and_ratchet():
    """run-detail 3.2/3.3 — topped-up runs gain streams inside the same archive
    step; the recovery pass heals a pre-v6 archive from stored payloads with no
    client anywhere near it; raw payloads stay byte-identical."""
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        sg.archive_step(_StreamFakeClient(), [_act(1), _act(2, start="2026-07-02 08:00:00")])
        conn = arch.open_archive(d)
        assert arch.streams_coverage(conn) == \
            {"detailed_runs": 2, "streamed": 2, "missing": 0}, \
            "topped-up runs gain streams within the same archive step"
        assert arch.get_meta(conn, "expected_streamed_runs") == "2", "ratchet recorded"

        # recovery: blank one row's streams (a pre-v6 archive in miniature)
        # and heal it from the stored raw payload
        raw_before = conn.execute(
            "SELECT detail_json FROM activities WHERE activity_id = 2").fetchone()[0]
        conn.execute("UPDATE activities SET detail_streams_json = NULL WHERE activity_id = 2")
        conn.commit()
        assert sg._streams_pass(conn) == 1, "recovery pass heals the gap"
        assert sg._streams_pass(conn) == 0, "idempotent — second pass finds nothing"
        raw_after = conn.execute(
            "SELECT detail_json FROM activities WHERE activity_id = 2").fetchone()[0]
        assert raw_after == raw_before, "raw payload untouched by the stream pass"
        conn.close()
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_verify_archive_streams_coverage_paths():
    """run-detail 3.4 — verify exits non-zero when streaming falls behind raw
    detail; a fully pre-v6 archive (no streams at all) still passes."""
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        conn = arch.open_archive(d)
        arch.upsert_activities(conn, [_act(1), _act(2, start="2026-07-02 08:00:00")])
        arch.write_detail(conn, 1, {"d": 1})
        arch.write_detail(conn, 2, {"d": 1})
        conn.close()
        assert sg.verify_archive() == 0, "pre-v6 archive (no streams) passes"

        conn = arch.open_archive(d)
        arch.write_streams(conn, 1, {"t": [0], "d": [0]})
        conn.close()
        assert sg.verify_archive() == 1, "partial streaming → regression"

        conn = arch.open_archive(d)
        arch.write_streams(conn, 2, {"t": [0], "d": [0]})
        conn.close()
        assert sg.verify_archive() == 0, "full stream coverage passes"

        conn = arch.open_archive(d)
        arch.set_meta(conn, "expected_streamed_runs", 5)
        conn.close()
        assert sg.verify_archive() == 1, "count below the ratchet → regression"
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


# ──────────────────────────────────────────────────────────────────────────────
# schema v5 (wellness-archive): raw wellness payloads + promoted columns
# ──────────────────────────────────────────────────────────────────────────────
_SLEEP_WITH_DATA = {"dailySleepDTO": {"sleepTimeSeconds": 27300, "deepSleepSeconds": 5280},
                    "restingHeartRate": 58, "bodyBatteryChange": 48}
_SLEEP_HOLLOW = {"dailySleepDTO": {"sleepTimeSeconds": None}}
_HRV = {"hrvSummary": {"lastNightAvg": 59, "weeklyAvg": None, "baseline": None, "status": "NONE"}}

_VALUES_WITH_DATA = {"sleep_seconds": 27300, "deep_seconds": 5280, "resting_hr": 58,
                     "hrv_last_night": 59, "hrv_status": "NONE"}
_VALUES_HOLLOW = {"sleep_seconds": None, "resting_hr": None, "hrv_last_night": None}


def _wellness_row(conn, date):
    cur = conn.execute("SELECT * FROM daily_wellness WHERE date = ?", (date,))
    cols = [c[0] for c in cur.description]
    row = cur.fetchone()
    return dict(zip(cols, row)) if row else None


def test_wellness_v5_migration_is_additive():
    """A v1 file gains the wellness columns; the original columns still read."""
    d = _tmp()
    _make_v1_db(d)
    conn = arch.open_archive(d)
    cols = {r[1] for r in conn.execute("PRAGMA table_info(daily_wellness)")}
    for new in ("sleep_json", "hrv_json", "fetched_at", "sleep_seconds",
                "hrv_balanced_low", "hrv_balanced_upper", "hrv_status"):
        assert new in cols, f"{new} added by the v5 migration"
    # an older reader selecting only the v1 columns keeps working
    conn.execute("SELECT date, resting_hr, hrv, sleep_hours, raw_json, updated_at "
                 "FROM daily_wellness").fetchall()
    conn.close()


def test_wellness_promoted_columns_round_trip():
    d = _tmp()
    conn = arch.open_archive(d)
    arch.upsert_wellness(conn, "2024-05-12", _VALUES_WITH_DATA,
                         sleep_raw=_SLEEP_WITH_DATA, hrv_raw=_HRV, fetched_at="2026-07-10T00:00:00")
    row = _wellness_row(conn, "2024-05-12")
    assert row["sleep_seconds"] == 27300
    assert row["resting_hr"] == 58
    assert row["hrv_last_night"] == 59
    assert row["hrv_status"] == "NONE"
    assert json.loads(row["sleep_json"])["restingHeartRate"] == 58, "raw payload stored verbatim"
    assert json.loads(row["hrv_json"])["hrvSummary"]["status"] == "NONE"
    conn.close()


def test_wellness_raw_payload_upgrades_from_hollow_to_data():
    """Garmin had not finalised the night yet. A later sync fills it in."""
    d = _tmp()
    conn = arch.open_archive(d)
    arch.upsert_wellness(conn, "2026-07-09", _VALUES_HOLLOW,
                         sleep_raw=_SLEEP_HOLLOW, fetched_at="2026-07-09T08:00:00")
    assert _wellness_row(conn, "2026-07-09")["sleep_seconds"] is None

    arch.upsert_wellness(conn, "2026-07-09", _VALUES_WITH_DATA,
                         sleep_raw=_SLEEP_WITH_DATA, fetched_at="2026-07-10T08:00:00")
    row = _wellness_row(conn, "2026-07-09")
    assert row["sleep_seconds"] == 27300, "promoted values refreshed"
    assert json.loads(row["sleep_json"])["dailySleepDTO"]["sleepTimeSeconds"] == 27300, \
        "hollow payload replaced by the substantive one"
    conn.close()


def test_wellness_stored_night_is_never_thinned():
    """Once a night carries device data, no later fetch may overwrite it."""
    d = _tmp()
    conn = arch.open_archive(d)
    arch.upsert_wellness(conn, "2024-05-12", _VALUES_WITH_DATA,
                         sleep_raw=_SLEEP_WITH_DATA, fetched_at="2026-07-10T00:00:00")
    arch.upsert_wellness(conn, "2024-05-12", _VALUES_HOLLOW,
                         sleep_raw=_SLEEP_HOLLOW, fetched_at="2026-07-11T00:00:00")
    stored = json.loads(_wellness_row(conn, "2024-05-12")["sleep_json"])
    assert stored["dailySleepDTO"]["sleepTimeSeconds"] == 27300, "substantive payload survives"
    conn.close()


def test_wellness_fetched_at_distinguishes_unfetched_from_empty():
    """Three states: never asked, asked-and-empty, asked-with-data."""
    d = _tmp()
    conn = arch.open_archive(d)
    assert _wellness_row(conn, "2024-06-01") is None, "never asked → no row at all"

    arch.upsert_wellness(conn, "2024-09-02", _VALUES_HOLLOW,
                         sleep_raw=_SLEEP_HOLLOW, fetched_at="2026-07-10T00:00:00")
    empty = _wellness_row(conn, "2024-09-02")
    assert empty["fetched_at"] == "2026-07-10T00:00:00", "asked"
    assert empty["sleep_seconds"] is None, "and the watch recorded nothing"

    arch.upsert_wellness(conn, "2024-05-12", _VALUES_WITH_DATA,
                         sleep_raw=_SLEEP_WITH_DATA, fetched_at="2026-07-10T00:00:00")
    full = _wellness_row(conn, "2024-05-12")
    assert full["fetched_at"] is not None and full["sleep_seconds"] == 27300
    conn.close()


def test_wellness_readiness_snapshot_survives_a_backfill_upsert():
    """`raw_json` holds the sync's computed readiness, not a Garmin payload
    (design D2). A backfill supplies no readiness and must not erase one."""
    d = _tmp()
    conn = arch.open_archive(d)
    arch.upsert_wellness(conn, "2026-07-05", {"resting_hr": 53}, {"score": 92, "status": "High"})
    arch.upsert_wellness(conn, "2026-07-05", _VALUES_WITH_DATA,
                         sleep_raw=_SLEEP_WITH_DATA, fetched_at="2026-07-10T00:00:00")
    row = _wellness_row(conn, "2026-07-05")
    assert json.loads(row["raw_json"])["score"] == 92, "readiness snapshot preserved"
    assert row["sleep_seconds"] == 27300, "and the backfill's values landed"
    conn.close()


def test_wellness_backfilled_row_needs_no_readiness():
    """raw_json is NOT NULL; a date the sync never scored still inserts."""
    d = _tmp()
    conn = arch.open_archive(d)
    arch.upsert_wellness(conn, "2024-05-12", _VALUES_WITH_DATA,
                         sleep_raw=_SLEEP_WITH_DATA, fetched_at="2026-07-10T00:00:00")
    assert json.loads(_wellness_row(conn, "2024-05-12")["raw_json"]) == {}
    conn.close()


# ──────────────────────────────────────────────────────────────────────────────
# route-basemap: tile-rect math (pure, deterministic — no network here)
# ──────────────────────────────────────────────────────────────────────────────

def _loop_track(lat0=47.720, lat1=47.735, lon0=10.300, lon1=10.320, n=40):
    """A rectangular loop around the Allgäu (~1.7 × 1.5 km) as lat/lon columns."""
    lat, lon = [], []
    for i in range(n):                       # south edge, east edge, north, west
        t = i / (n - 1)
        if t < 0.25:
            lat.append(lat0); lon.append(lon0 + (lon1 - lon0) * t * 4)
        elif t < 0.5:
            lat.append(lat0 + (lat1 - lat0) * (t - 0.25) * 4); lon.append(lon1)
        elif t < 0.75:
            lat.append(lat1); lon.append(lon1 - (lon1 - lon0) * (t - 0.5) * 4)
        else:
            lat.append(lat1 - (lat1 - lat0) * (t - 0.75) * 4); lon.append(lon0)
    return lat, lon


def test_merc_world_px_known_values():
    """The Mercator anchor points every tile server agrees on — these same
    values pin the JS mirror in test_chart_core.mjs."""
    assert arch.merc_world_px(0.0, 0.0, 0) == (128.0, 128.0), "origin: centre of the z0 tile"
    x, y = arch.merc_world_px(0.0, 180.0, 1)
    assert (x, y) == (512.0, 256.0), "date line at z1: right edge, vertical centre"
    _, y_top = arch.merc_world_px(85.0511287798066, 0.0, 0)
    assert abs(y_top) < 1e-6, "top of the Mercator square projects to y=0"


def test_tile_rect_is_deterministic():
    lat, lon = _loop_track()
    assert arch.compute_tile_rect(lat, lon) == arch.compute_tile_rect(lat, lon)


def test_tile_rect_crop_is_padded_squarified_and_covered():
    lat, lon = _loop_track()
    m = arch.compute_tile_rect(lat, lon)
    z = m["z"]
    assert z <= 16
    # the crop is square by construction and spans at most three tiles
    assert m["crop_size"] <= 3 * 256 + 1e-6
    # highest such zoom: one step closer would blow past three tiles (or z hit the cap)
    assert z == 16 or m["crop_size"] * 2 > 3 * 256
    # the crop covers the route's own bbox with ~8% margin on the longer side
    pts = [arch.merc_world_px(la, lo, z) for la, lo in zip(lat, lon)]
    xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
    span = max(max(xs) - min(xs), max(ys) - min(ys))
    assert m["crop_x"] <= min(xs) and m["crop_x"] + m["crop_size"] >= max(xs)
    assert m["crop_y"] <= min(ys) and m["crop_y"] + m["crop_size"] >= max(ys)
    margin = min(min(xs) - m["crop_x"], m["crop_x"] + m["crop_size"] - max(xs),
                 min(ys) - m["crop_y"], m["crop_y"] + m["crop_size"] - max(ys))
    assert margin >= 0.079 * span, f"padding must survive squarify (margin {margin})"
    # the tile rect covers the crop exactly
    assert m["x0"] * 256 <= m["crop_x"] and (m["x1"] + 1) * 256 >= m["crop_x"] + m["crop_size"]
    assert m["y0"] * 256 <= m["crop_y"] and (m["y1"] + 1) * 256 >= m["crop_y"] + m["crop_size"]
    assert 0 <= m["x0"] <= m["x1"] < 2 ** z and 0 <= m["y0"] <= m["y1"] < 2 ** z


def test_tile_rect_thin_route_squarifies():
    """An out-and-back on a straight east-west road still gets a square crop."""
    lon = [10.300 + i * 0.001 for i in range(20)]
    lat = [47.720] * 20
    m = arch.compute_tile_rect(lat, lon)
    z = m["z"]
    pts = [arch.merc_world_px(la, lo, z) for la, lo in zip(lat, lon)]
    xs = [p[0] for p in pts]
    assert m["crop_size"] >= (max(xs) - min(xs)), "square side covers the long axis"
    y_mid = pts[0][1]
    assert m["crop_y"] < y_mid < m["crop_y"] + m["crop_size"], "thin axis centred in the square"


def test_tile_rect_small_route_caps_at_zoom_16():
    lat = [47.7200 + i * 0.0001 for i in range(10)]     # ~100 m
    lon = [10.3000 + i * 0.0001 for i in range(10)]
    m = arch.compute_tile_rect(lat, lon)
    assert m["z"] == 16, "zoom never exceeds the cap"
    assert m["crop_size"] >= 64, "near-stationary tracks keep a usable viewport"


def test_tile_rect_long_route_zooms_out():
    lat = [47.5 + i * 0.005 for i in range(60)]          # ~33 km point-to-point
    lon = [10.0 + i * 0.005 for i in range(60)]
    m = arch.compute_tile_rect(lat, lon)
    assert m["z"] < 16
    assert m["crop_size"] <= 3 * 256 + 1e-6, "a long route zooms out, never widens the rect"


def test_schema_v8_adds_map_tables_additively():
    """v8 creates map_tiles + activity_maps and stamps the version; every
    pre-existing table and its columns survive untouched (design D8)."""
    d = _tmp()
    conn = arch.open_archive(d)
    tables = {r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"map_tiles", "activity_maps"} <= tables
    assert {"activities", "daily_wellness", "archive_meta", "run_metrics",
            "race_predictions", "plan_snapshots", "plan_compliance"} <= tables
    act_cols = {r[1] for r in conn.execute("PRAGMA table_info(activities)")}
    assert {"summary_json", "detail_json", "detail_distilled_json",
            "detail_streams_json"} <= act_cols, "v1–v6 activity columns intact"
    map_cols = {r[1] for r in conn.execute("PRAGMA table_info(activity_maps)")}
    assert {"activity_id", "z", "x0", "y0", "x1", "y1",
            "crop_x", "crop_y", "crop_size", "updated_at"} == map_cols
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    # v10 (add-course-lens) rides along additively: course tables appear, and
    # every earlier table is untouched by their arrival.
    assert {"courses", "course_maps"} <= tables
    course_cols = {r[1] for r in conn.execute("PRAGMA table_info(courses)")}
    assert {"course_id", "course_name", "race_date", "distance_m", "gain_m",
            "loss_m", "bbox_json", "points_json", "lens_version", "lens_json",
            "update_date", "fetched_at", "updated_at"} == course_cols
    # re-opening an already-current archive is a no-op, not an error
    conn.close()
    conn = arch.open_archive(d)
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    conn.close()


def test_schema_v9_adds_block_lens_additively():
    """v9 creates block_lens and stamps the version; every pre-existing
    table survives untouched (add-block-lens design D2)."""
    d = _tmp()
    conn = arch.open_archive(d)
    tables = {r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table'")}
    assert "block_lens" in tables
    cols = {r[1] for r in conn.execute("PRAGMA table_info(block_lens)")}
    assert {"race_date", "race_name", "lens_version", "is_complete",
            "block_json", "updated_at"} == cols
    assert arch.get_meta(conn, "schema_version") == str(arch.SCHEMA_VERSION)
    conn.close()


def test_tile_rect_ignores_null_gaps_and_refuses_no_gps():
    lat, lon = _loop_track()
    gappy_lat = [None, *lat, None]; gappy_lon = [None, *lon, None]
    gappy_lat[5] = None; gappy_lon[5] = None
    clean = [v for i, v in enumerate(lat) if i != 4], [v for i, v in enumerate(lon) if i != 4]
    assert arch.compute_tile_rect(gappy_lat, gappy_lon) == arch.compute_tile_rect(*clean)
    assert arch.compute_tile_rect([], []) is None
    assert arch.compute_tile_rect([None, None], [None, None]) is None
    assert arch.compute_tile_rect([47.7], [10.3]) is None, "a single fix is not a route"
    assert arch.compute_tile_rect(None, None) is None


# ──────────────────────────────────────────────────────────────────────────────
# route-basemap: the fetch step (mocked fetcher — still no network)
# ──────────────────────────────────────────────────────────────────────────────

def _gps_streams():
    lat, lon = _loop_track()
    return {"t": list(range(len(lat))), "d": list(range(len(lat))), "lat": lat, "lon": lon}


class _FetchLog:
    """A fetcher that records calls and can fail on cue."""
    def __init__(self, fail_at=None):
        self.calls = []
        self.fail_at = fail_at

    def __call__(self, z, x, y):
        self.calls.append((z, x, y))
        if self.fail_at is not None and len(self.calls) >= self.fail_at:
            raise OSError("tile server unreachable")
        return b"\x89PNG-fake-" + f"{z}/{x}/{y}".encode()


def _rect_tiles(rect):
    return {(rect["z"], x, y)
            for x in range(rect["x0"], rect["x1"] + 1)
            for y in range(rect["y0"], rect["y1"] + 1)}


def test_map_step_fetches_only_missing_tiles_and_writes_row():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1)])
    streams = _gps_streams()
    rect = arch.compute_tile_rect(streams["lat"], streams["lon"])
    tiles = sorted(_rect_tiles(rect))
    # pre-seed two tiles, as if an earlier run through the area stored them
    for z, x, y in tiles[:2]:
        conn.execute("INSERT INTO map_tiles (z, x, y, png, fetched_at) VALUES (?, ?, ?, ?, ?)",
                     (z, x, y, b"seeded", "2026-07-01T00:00:00"))
    conn.commit()

    fetch = _FetchLog()
    assert arch.ensure_activity_map(conn, 1, streams, fetch=fetch, _sleep=lambda s: None) == "done"
    assert sorted(fetch.calls) == tiles[2:], "the two seeded tiles are never re-fetched"
    stored = {tuple(r) for r in conn.execute("SELECT z, x, y FROM map_tiles")}
    assert stored == set(tiles), "the rect is complete in the store"
    row = conn.execute(
        "SELECT z, x0, y0, x1, y1, crop_x, crop_y, crop_size FROM activity_maps "
        "WHERE activity_id = 1").fetchone()
    assert row == (rect["z"], rect["x0"], rect["y0"], rect["x1"], rect["y1"],
                   rect["crop_x"], rect["crop_y"], rect["crop_size"])
    # a second call is a cheap no-op — no fetches, no sleeps
    fetch2 = _FetchLog()
    assert arch.ensure_activity_map(conn, 1, streams, fetch=fetch2) == "exists"
    assert fetch2.calls == []
    conn.close()


def test_map_step_paces_its_fetches():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1)])
    sleeps = []
    fetch = _FetchLog()
    assert arch.ensure_activity_map(conn, 1, _gps_streams(), fetch=fetch,
                                    pace_s=1.25, _sleep=sleeps.append) == "done"
    assert len(fetch.calls) >= 2, "fixture must need several tiles"
    assert sleeps == [1.25] * (len(fetch.calls) - 1), \
        "one pause between consecutive fetches, none before the first"
    conn.close()


def test_tile_request_identifies_splits_to_osm():
    req = arch._tile_request(15, 17203, 11342)
    assert req.full_url == "https://tile.openstreetmap.org/15/17203/11342.png"
    ua = req.get_header("User-agent") or ""
    assert "SPLITS" in ua and "@" in ua, "OSM policy: identify the app and a contact"


def test_map_step_failure_keeps_tiles_but_no_row_then_retry_heals():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1)])
    streams = _gps_streams()

    fetch = _FetchLog(fail_at=3)          # two tiles land, the third dies
    assert arch.ensure_activity_map(conn, 1, streams, fetch=fetch, _sleep=lambda s: None) == "failed"
    stored = {tuple(r) for r in conn.execute("SELECT z, x, y FROM map_tiles")}
    assert stored == set(fetch.calls[:2]), "tiles fetched before the failure stay stored"
    assert conn.execute("SELECT 1 FROM activity_maps WHERE activity_id = 1").fetchone() is None, \
        "no partial map row (design D6)"

    retry = _FetchLog()
    assert arch.ensure_activity_map(conn, 1, streams, fetch=retry, _sleep=lambda s: None) == "done"
    assert not (set(retry.calls) & stored), "the retry fetches only the gap"
    assert conn.execute("SELECT 1 FROM activity_maps WHERE activity_id = 1").fetchone() is not None
    conn.close()


def test_map_step_skips_runs_without_gps():
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1, type_key="treadmill_running")])
    fetch = _FetchLog()
    treadmill = {"t": [0, 1, 2], "d": [0, 5, 10], "hr": [120, 130, 140]}
    assert arch.ensure_activity_map(conn, 1, treadmill, fetch=fetch) == "skipped"
    assert arch.ensure_activity_map(conn, 1, None, fetch=fetch) == "skipped"
    assert fetch.calls == []
    assert conn.execute("SELECT COUNT(*) FROM activity_maps").fetchone()[0] == 0
    conn.close()


def test_sync_maps_pass_maps_gps_runs_and_ignores_treadmills():
    """The sync hook end-to-end (no network): a GPS run gains a map row, a
    treadmill run never enters the work list, and a second pass is a no-op."""
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1), _act(2, type_key="treadmill_running")])
    arch.write_streams(conn, 1, _gps_streams())
    arch.write_streams(conn, 2, {"t": [0, 1], "d": [0, 5], "hr": [120, 121]})

    assert arch.runs_missing_maps(conn) == [1], "only the GPS run is work"
    fetch = _FetchLog()
    orig_fetch = sg.activity_archive.fetch_tile
    orig_sleep = sg.activity_archive.time.sleep
    sg.activity_archive.fetch_tile = fetch
    sg.activity_archive.time.sleep = lambda s: None
    try:
        assert sg._maps_pass(conn) == 1
        assert sg._maps_pass(conn) == 0, "idempotent — nothing left to map"
    finally:
        sg.activity_archive.fetch_tile = orig_fetch
        sg.activity_archive.time.sleep = orig_sleep
    assert conn.execute("SELECT COUNT(*) FROM activity_maps").fetchone()[0] == 1
    assert len(fetch.calls) > 0 and len(set(fetch.calls)) == len(fetch.calls), \
        "real fetches, no tile requested twice"
    conn.close()


# ──────────────────────────────────────────────────────────────────────────────
# schema v11 (add-interval-lens): run_intervals + write-once laps_json
# ──────────────────────────────────────────────────────────────────────────────
def _seeded():
    """An archive with one archived, streamed run — the precondition every
    interval test shares."""
    conn = arch.open_archive(_tmp())
    arch.upsert_activities(conn, [_act(1, start="2026-07-10 06:00:00")])
    arch.write_streams(conn, 1, {"t": [0, 1, 2], "d": [0, 3, 6], "v": [3.0, 3.0, 3.0]})
    return conn


def _interval_row(**over):
    row = {"activity_id": 1, "lens_version": 1,
           "start_time_local": "2026-07-10 06:00:00", "shape": "reps",
           "label": "5×1 km", "confidence": 0.8, "source": "stream",
           "work_dist_m": 5000, "work_dur_s": 1250,
           "doc_json": '{"shape":"reps","label":"5×1 km"}'}
    row.update(over)
    return row


def test_schema_v11_tables_exist():
    conn = arch.open_archive(_tmp())
    names = {r[0] for r in conn.execute(
        "SELECT name FROM sqlite_master WHERE type='table'")}
    assert "run_intervals" in names
    assert "workouts" in names, "schema v12 (add-workout-prior)"
    cols = {r[1] for r in conn.execute("PRAGMA table_info(activities)")}
    assert "laps_json" in cols
    assert "distilled_version" in cols, "schema v13 (fix-distill-parity)"
    assert "distilled_at" in cols, "schema v13 (fix-distill-parity)"
    assert conn.execute(
        "SELECT COUNT(*) FROM activities WHERE distilled_version IS NOT NULL"
    ).fetchone()[0] == 0, "migration leaves every pre-v13 row NULL (the self-heal)"
    comp = {r[1] for r in conn.execute("PRAGMA table_info(plan_compliance)")}
    assert "quality_json" in comp, "schema v14 (add-plan-prescription)"
    assert "planned_s" in comp, "schema v15 (honest-compliance)"
    assert "actual_s" in comp, "schema v15 (honest-compliance)"
    assert "data_exclusions" in names, "schema v16 (season-cockpit)"
    acts = {r[1] for r in conn.execute("PRAGMA table_info(activities)")}
    assert {"hr_zones_json", "hr_zones_fetched_at"} <= acts, "schema v17 (activity zones)"
    assert arch.get_meta(conn, "schema_version") == "17"
    conn.close()


def test_schema_v16_record_efforts_is_outdoor_and_trusted():
    """v16 (season-cockpit D6): `record_efforts` is the one records policy —
    a treadmill run and an excluded run are both outside it, and replacing
    the exclusion list puts a removed id back."""
    conn = arch.open_archive(_tmp())
    for aid, treadmill in ((1, 0), (2, 1), (3, 0)):
        arch.upsert_run_metrics(conn, {
            "activity_id": aid, "metrics_version": 3, "is_treadmill": treadmill,
            "start_time_local": "2026-06-01 08:00:00", "best_5k_s": 1500.0 + aid})

    def eligible():
        return [r[0] for r in conn.execute(
            "SELECT activity_id FROM record_efforts ORDER BY activity_id")]

    assert eligible() == [1, 3]
    arch.replace_data_exclusions(conn, {3: "GPS glitch"})
    assert eligible() == [1]
    assert arch.data_exclusion_ids(conn) == [3]
    arch.replace_data_exclusions(conn, {})
    assert eligible() == [1, 3]
    assert conn.execute("SELECT COUNT(*) FROM run_metrics").fetchone()[0] == 3, \
        "an exclusion never deletes the run's metrics"
    conn.close()


def test_v11_migration_recovers_from_interrupted_alter():
    """Each `sqlite3` ALTER is its own implicit-autocommit DDL statement, so a
    process death between the two v11 ALTERs is a real possibility: laps_json
    lands, laps_fetched_at never does. A later reopen must still add the
    missing column — a single guard keyed only on laps_json would see it
    present and skip the whole block, permanently losing laps_fetched_at on
    an archive that cannot be rebuilt from this branch."""
    import sqlite3
    d = _tmp()
    conn = sqlite3.connect(arch.archive_path(d))
    conn.executescript(arch.SCHEMA_SQL)
    conn.executescript(arch.SCHEMA_V2_SQL)
    conn.executescript(arch.SCHEMA_V3_SQL)
    arch._apply_schema_v4(conn)
    arch._apply_schema_v5(conn)
    arch._apply_schema_v6(conn)
    arch._apply_schema_v7(conn)
    conn.executescript(arch.SCHEMA_V8_SQL)
    conn.executescript(arch.SCHEMA_V9_SQL)
    conn.executescript(arch.SCHEMA_V10_SQL)
    # simulate a v11 migration interrupted right after its first ALTER
    conn.execute("ALTER TABLE activities ADD COLUMN laps_json TEXT")
    conn.execute("INSERT INTO archive_meta (key, value) VALUES ('schema_version', '10')")
    conn.commit()
    conn.close()

    reopened = arch.open_archive(d)  # must heal the gap, not skip it
    cols = {row[1] for row in reopened.execute("PRAGMA table_info(activities)")}
    assert "laps_json" in cols
    assert "laps_fetched_at" in cols, \
        "each v11 column must be guarded independently (like v5/v7), or a " \
        "mid-migration crash permanently loses laps_fetched_at"
    assert arch.get_meta(reopened, "schema_version") == "17"
    reopened.close()


def test_laps_are_write_once():
    conn = _seeded()
    assert arch.write_laps(conn, 1, [{"distance": 1000}]) is True
    assert arch.write_laps(conn, 1, [{"distance": 5}]) is False
    assert arch.laps_payload(conn, 1)[0]["distance"] == 1000
    conn.close()


def test_empty_laps_are_refused():
    conn = _seeded()
    assert arch.write_laps(conn, 1, []) is False
    assert arch.laps_payload(conn, 1) is None
    conn.close()


def test_orphaned_interval_rows_do_not_inflate_coverage():
    """M7: dedupe/pruning deletes `activities` rows but leaves any
    `run_intervals` row behind. An unjoined COUNT would report those orphans
    as scored — inflating `scored` past `streamed_runs` and masking a real
    coverage gap. Mutation-proven: dropping the JOIN sends both assertions
    red (scored 2, an extra 'steady' in shapes)."""
    conn = _seeded()
    arch.upsert_run_intervals(conn, _interval_row())
    arch.upsert_run_intervals(conn, _interval_row(
        activity_id=999, shape="steady", label=None, doc_json='{"shape":"steady"}'))
    cov = arch.intervals_coverage(conn, 1)
    assert cov["scored"] == 1, "the orphan (activity 999 has no activities row) must not count"
    assert cov["shapes"] == {"reps": 1}
    conn.close()


def test_stale_interval_rows_count_as_missing():
    """A version bump must self-heal without a migration."""
    conn = _seeded()
    arch.upsert_run_intervals(conn, _interval_row())
    assert arch.runs_missing_intervals(conn, 1) == []
    assert len(arch.runs_missing_intervals(conn, 2)) == 1
    conn.close()


def _stamp(conn, activity_id, computed_at=None, laps_fetched_at=None):
    """Pin the two timestamps the lap-staleness clause compares. Both columns
    are written by `_now()` at 1 s resolution in production, so a test that
    relied on wall-clock ordering could only probe one side of the boundary
    (and only by sleeping); setting them explicitly is what makes all three
    orderings below reachable."""
    if computed_at is not None:
        conn.execute("UPDATE run_intervals SET computed_at = ? WHERE activity_id = ?",
                     (computed_at, activity_id))
    if laps_fetched_at is not None:
        conn.execute("UPDATE activities SET laps_fetched_at = ? WHERE activity_id = ?",
                     (laps_fetched_at, activity_id))
    conn.commit()


def test_laps_arriving_after_a_document_make_it_pending_again():
    """FINAL REVIEW I2: `_laps_pass` is capped per night, so the lap backlog
    drains over days while the intervals pass scores everything at once. A
    document computed BEFORE its run's laps landed never saw the device's own
    boundaries — design D1's "device laps win outright" was silently bypassed
    for exactly the runs it was written for."""
    conn = _seeded()
    arch.upsert_run_intervals(conn, _interval_row())
    assert arch.runs_missing_intervals(conn, 1) == [], "current + no laps: settled"

    arch.write_laps(conn, 1, [{"distance": 1000, "duration": 250,
                               "intensityType": "ACTIVE"}])
    _stamp(conn, 1, computed_at="2026-07-11T06:00:00+02:00",
           laps_fetched_at="2026-07-12T06:00:00+02:00")
    assert [r[0] for r in arch.runs_missing_intervals(conn, 1)] == [1], \
        "laps that arrived AFTER the document was computed make it stale"
    conn.close()


def test_a_rescored_run_leaves_the_pending_set():
    """The clause must not become a nightly rescoring loop: once the run has
    been scored with its laps in hand, it settles — whatever the engine then
    decided about them. Most of the archive's lapped runs are Garmin auto-lap
    and will keep `source: 'stream'` for ever; a naive `laps_json IS NOT NULL
    AND source <> 'laps'` predicate would rescore all of them every night."""
    conn = _seeded()
    arch.upsert_run_intervals(conn, _interval_row())
    arch.write_laps(conn, 1, [{"distance": 1000, "duration": 250}])

    # rescored after the laps landed — and the engine still said "stream"
    # (auto-lap, or laps carrying no intensity labels)
    _stamp(conn, 1, computed_at="2026-07-13T06:00:00+02:00",
           laps_fetched_at="2026-07-12T06:00:00+02:00")
    assert arch.runs_missing_intervals(conn, 1) == [], \
        "a stream verdict reached WITH the laps in hand is final, not pending"

    # a lap-sourced document is never pending on lap grounds at all
    arch.upsert_run_intervals(conn, _interval_row(source="laps"))
    _stamp(conn, 1, computed_at="2026-07-11T06:00:00+02:00",
           laps_fetched_at="2026-07-12T06:00:00+02:00")
    assert arch.runs_missing_intervals(conn, 1) == [], \
        "source='laps' already encodes that the device data won"
    conn.close()


def test_lap_staleness_compares_instants_not_strings():
    """The two stamps carry UTC offsets, and Germany's offset moves twice a
    year. 02:30+01:00 is LATER than 03:00+02:00; a lexicographic compare of
    the raw strings gets that backwards and would recompute a document that
    already saw its laps (or, in the mirror case, skip one that did not)."""
    conn = _seeded()
    arch.upsert_run_intervals(conn, _interval_row())
    arch.write_laps(conn, 1, [{"distance": 1000, "duration": 250}])
    _stamp(conn, 1, computed_at="2026-10-25T02:30:00+01:00",     # 01:30 UTC
           laps_fetched_at="2026-10-25T03:00:00+02:00")          # 01:00 UTC
    assert arch.runs_missing_intervals(conn, 1) == [], (
        "the document was computed 30 min AFTER the laps arrived in real time; "
        "only a naive string compare would call it stale")
    conn.close()


def test_interval_document_round_trips():
    conn = _seeded()
    arch.upsert_run_intervals(conn, _interval_row(
        shape="block", label="20 min block",
        doc_json='{"shape":"block","label":"20 min block"}'))
    assert arch.interval_document(conn, 1)["label"] == "20 min block"
    conn.close()


def test_streamed_runs_includes_already_scored_rows():
    """The calibration sweep needs EVERY streamed run, scored or not — unlike
    runs_missing_intervals, an existing document must not hide a run from it,
    or the work floor would shrink towards nothing as the archive gets
    scored. A run with no streams at all must still be excluded."""
    conn = _seeded()
    arch.upsert_run_intervals(conn, _interval_row())  # run 1 already scored
    arch.upsert_activities(conn, [_act(2, start="2026-07-11 06:00:00")])  # no streams
    assert arch.streamed_runs(conn) == [(1, "2026-07-10 06:00:00")]
    conn.close()


def test_verify_archive_reports_interval_calibration_state():
    """New in add-interval-lens Task 10: verify must never crash reading the
    intervals section, and must plainly report whether the work floor is
    calibrated yet — a pre-lens archive (streamed but never scored) is not a
    regression, it just has nothing to report. Asserted against the actual
    printed lines, not just the exit code — an exit-code-only check would
    still pass with no intervals reporting at all."""
    d = _tmp()
    orig = _patched_dirs(d)
    orig_log = sg.log
    lines: list = []
    sg.log = lines.append
    try:
        conn = arch.open_archive(d)
        arch.upsert_activities(conn, [_act(1, start="2026-07-10 06:00:00")])
        arch.write_streams(conn, 1, {"t": [0, 1, 2], "d": [0, 3, 6], "v": [3.0, 3.0, 3.0]})
        conn.close()
        assert sg.verify_archive() == 0, "streamed but never scored — not a regression"
        assert any("intervals" in l and "uncalibrated" in l for l in lines), \
            "verify must plainly say the floor is not yet calibrated"

        lines.clear()
        conn = arch.open_archive(d)
        arch.set_meta(conn, "interval_work_floor", 2.7)
        arch.upsert_run_intervals(conn, _interval_row())
        conn.close()
        assert sg.verify_archive() == 0, "a calibrated, scored archive still passes"
        assert any("2.700 m/s" in l for l in lines), \
            "verify must report the banked floor in m/s so a human can read it"
    finally:
        sg.log = orig_log
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_single_lap_runs_are_never_queued_for_lap_fetch():
    """The archive's 42 single-lap runs must never cost a Garmin request."""
    conn = arch.open_archive(_tmp())
    solo = _act(1, start="2026-07-10 06:00:00")
    solo["lapCount"] = 1
    many = _act(2, start="2026-07-11 06:00:00")
    many["lapCount"] = 13
    arch.upsert_activities(conn, [solo, many])
    assert arch.runs_missing_laps(conn) == [2]
    conn.close()


if __name__ == "__main__":
    for _name, _fn in list(globals().items()):
        if _name.startswith("test_"):
            _fn()
            print("ok", _name)
    print("ALL PASS")


# ── add-workout-prior: the workouts table ─────────────────────────────────────
def test_write_workout_banks_once_and_refuses_empty():
    """Write-once like write_laps/write_detail, and the M1 lesson made a rule:
    an empty or failed payload is NEVER cached — caching the miss would make
    it permanent and starve the backfill."""
    conn = arch.open_archive(_tmp())
    payload = {"workoutId": 42, "workoutName": "5x1km",
               "workoutSegments": [{"workoutSteps": []}]}
    assert arch.write_workout(conn, 42, payload, "first-sight") is True
    assert arch.workout_payload(conn, 42) == payload
    # write-once: a re-fetch never overwrites what was banked
    edited = dict(payload, workoutName="EDITED")
    assert arch.write_workout(conn, 42, edited, "backfill") is False
    assert arch.workout_payload(conn, 42)["workoutName"] == "5x1km"
    # empty payloads are refused, not cached
    assert arch.write_workout(conn, 43, None, "first-sight") is False
    assert arch.write_workout(conn, 43, {}, "first-sight") is False
    assert arch.workout_payload(conn, 43) is None
    conn.close()


def test_workout_provenance_is_recorded():
    conn = arch.open_archive(_tmp())
    arch.write_workout(conn, 1, {"workoutId": 1}, "first-sight")
    arch.write_workout(conn, 2, {"workoutId": 2}, "backfill")
    rows = dict(conn.execute("SELECT workout_id, provenance FROM workouts"))
    assert rows == {1: "first-sight", 2: "backfill"}
    conn.close()


def test_activities_missing_workouts_lists_unbanked_references():
    """The acquisition work-list: running activities whose summary names a
    workoutId that is not yet banked. Deduplicated by workout — one workout
    backs many runs — and empty once everything referenced is banked."""
    conn = arch.open_archive(_tmp())
    a1 = _act(101)
    a1["workoutId"] = 900
    a2 = _act(102, start="2026-07-02 08:00:00")
    a2["workoutId"] = 900               # same workout, second run
    a3 = _act(103, start="2026-07-03 08:00:00")
    a3["workoutId"] = 901
    a4 = _act(104, start="2026-07-04 08:00:00")   # no workout at all
    arch.upsert_activities(conn, [a1, a2, a3, a4])
    assert sorted(arch.workouts_missing(conn)) == [900, 901]
    arch.write_workout(conn, 900, {"workoutId": 900}, "first-sight")
    assert arch.workouts_missing(conn) == [901]
    conn.close()


def test_workouts_coverage_reports_banked_vs_referenced():
    conn = arch.open_archive(_tmp())
    a1 = _act(111)
    a1["workoutId"] = 700
    a2 = _act(112, start="2026-07-02 08:00:00")
    a2["workoutId"] = 701
    arch.upsert_activities(conn, [a1, a2])
    arch.write_workout(conn, 700, {"workoutId": 700}, "backfill")
    cov = arch.workouts_coverage(conn)
    assert cov == {"banked": 1, "referenced": 2, "unbanked": 1}
    conn.close()


# ── add-workout-prior: the acquisition pass ───────────────────────────────────
def _seed_workout_refs(d: Path):
    conn = arch.open_archive(d)
    a1 = _act(201)
    a1["workoutId"] = 900
    a2 = _act(202, start="2026-07-02 08:00:00")
    a2["workoutId"] = 900                    # second run of the same workout
    a3 = _act(203, start="2026-07-03 08:00:00")
    a3["workoutId"] = 901
    a4 = _act(204, start="2026-07-04 08:00:00")   # no workout
    arch.upsert_activities(conn, [a1, a2, a3, a4])
    conn.close()


def test_workouts_pass_banks_each_referenced_workout_once():
    """Cache-on-first-sight (D5): two runs of one workout cost one request;
    a second pass costs zero. And the pass is PHASED — no write-capable
    archive handle is held across the network call, probed by taking a write
    lock DURING the fake fetch."""
    import sqlite3 as _sq
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        _seed_workout_refs(d)
        calls = []

        class Client:
            def get_workout_by_id(self, wid):
                calls.append(wid)
                # the probe: if the pass held a write handle open across this
                # call, BEGIN IMMEDIATE on a second connection would fail
                probe = _sq.connect(arch.archive_path(d))
                probe.execute("BEGIN IMMEDIATE")
                probe.rollback()
                probe.close()
                return {"workoutId": wid, "workoutName": f"w{wid}"}

        assert sg._workouts_pass(Client(), throttle_s=0) == 2
        assert sorted(calls) == [900, 901]
        calls.clear()
        assert sg._workouts_pass(Client(), throttle_s=0) == 0, "idempotent"
        assert calls == [], "a banked workout is never re-fetched"
        conn = arch.open_archive(d)
        assert arch.workout_payload(conn, 900)["workoutName"] == "w900"
        assert {r[0] for r in conn.execute("SELECT provenance FROM workouts")} \
            == {"first-sight"}
        conn.close()
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_workouts_pass_survives_a_deleted_workout_and_retries_it():
    """A deleted workout (Garmin 404s) warns, skips, and is NOT cached — the
    M1 lesson — so a later pass retries it while the sync completes."""
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        _seed_workout_refs(d)

        class Client:
            def get_workout_by_id(self, wid):
                if wid == 901:
                    raise RuntimeError("404 Client Error: deleted")
                return {"workoutId": wid}

        assert sg._workouts_pass(Client(), throttle_s=0) == 1
        conn = arch.open_archive(d)
        assert arch.workout_payload(conn, 900) is not None
        assert arch.workout_payload(conn, 901) is None
        assert arch.workouts_missing(conn) == [901], "the miss stays fetchable"
        conn.close()
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig


def test_workouts_backfill_provenance_and_limit():
    """--backfill-workouts banks under 'backfill' provenance; the nightly pass
    is bounded by WORKOUTS_PER_SYNC so a large backlog cannot make one sync
    impolite."""
    d = _tmp()
    orig = _patched_dirs(d)
    try:
        conn = arch.open_archive(d)
        rows = []
        for i in range(15):
            a = _act(300 + i, start=f"2026-06-{i + 1:02d} 08:00:00")
            a["workoutId"] = 1000 + i
            rows.append(a)
        arch.upsert_activities(conn, rows)
        conn.close()

        class Client:
            def get_workout_by_id(self, wid):
                return {"workoutId": wid}

        assert sg._workouts_pass(Client(), limit=sg.WORKOUTS_PER_SYNC,
                                 throttle_s=0) == sg.WORKOUTS_PER_SYNC
        assert sg._workouts_pass(Client(), provenance="backfill",
                                 throttle_s=0) == 15 - sg.WORKOUTS_PER_SYNC
        conn = arch.open_archive(d)
        prov = {r[0] for r in conn.execute("SELECT DISTINCT provenance FROM workouts")}
        assert prov == {"first-sight", "backfill"}
        assert arch.workouts_coverage(conn) == {"banked": 15, "referenced": 15,
                                                "unbanked": 0}
        conn.close()
    finally:
        sg.DATA_DIR, sg.CACHE_DIR = orig
