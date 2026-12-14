#!/usr/bin/env python3
"""
activity_archive.py — the durable activity archive. TWO producers, ONE schema:

  • sync_garmin.py (Garmin instances): every synced activity, keyed by
    Garmin's activityId — the original and still the primary producer;
  • ingest_builder.py (ingest-fed instances, add-ingest-archive): every
    banked Health Connect run, keyed by a derived 48-bit hash of its session
    UID, written on the instance's OWN volume. That file is a disposable
    derived cache — deleting it is always safe, the next build regenerates
    it completely (with identical ids) from ingested-runs.json.

This module owns the schema for both; serve.mjs's archive API is the single
read window over either file and never knows which pipeline wrote it.

`garmin-data.js` is a rolling window that forgets; this module remembers.
Every synced Garmin activity is stored once (keyed by Garmin's activityId)
in a SQLite database in the data directory, raw-first: the promoted columns
exist only for indexing/queries, the JSON payloads are the source of truth.

Rules (openspec/changes/activity-archive/design.md):
  • upsert semantics — a fresh summary wins, `first_seen_at` is preserved,
    nothing is ever deleted;
  • detail is write-once — only stored on a successful fetch, never
    overwritten (and never with an empty/failed result);
  • default journal mode (DELETE), never WAL — the data dir may sit on an
    SMB mount where WAL is unsafe; the sync lock in serve.mjs is the single
    writer;
  • a corrupt database is quarantined (renamed aside) and recreated — the
    archive is always rebuildable from Garmin via `sync_garmin.py --backfill`.

Stdlib only (sqlite3, json) — no new dependencies in requirements.txt.
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
import sqlite3
import sys
import time
import urllib.request
from pathlib import Path

DB_NAME = "activity-archive.db"
SCHEMA_VERSION = 17

# Raw-first schema: summary_json / detail_json / raw_json carry everything
# Garmin returned; the columns are just an index over them (design D2/D9).
SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS activities (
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
CREATE INDEX IF NOT EXISTS idx_activities_start ON activities(start_time_local);
CREATE INDEX IF NOT EXISTS idx_activities_type  ON activities(type_key);

CREATE TABLE IF NOT EXISTS daily_wellness (
  date        TEXT PRIMARY KEY,
  resting_hr  INTEGER,
  hrv         INTEGER,
  sleep_hours REAL,
  raw_json    TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS archive_meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
"""

# Schema v2 (insight-metrics, design D2): derived tables only — the raw v1
# tables above are untouched. `run_metrics` rows are a disposable cache of
# deterministic computation keyed by the engine's METRICS_VERSION;
# `race_predictions` banks Garmin's daily race-predictor document.
SCHEMA_V2_SQL = """
CREATE TABLE IF NOT EXISTS run_metrics (
  activity_id      INTEGER PRIMARY KEY REFERENCES activities(activity_id),
  metrics_version  INTEGER NOT NULL,
  start_time_local TEXT NOT NULL,
  is_treadmill     INTEGER NOT NULL,
  best_1k_s REAL, best_mile_s REAL, best_5k_s REAL,
  best_10k_s REAL, best_half_s REAL,
  refhr_time_s REAL, refhr_dist_m REAL,
  refpace_time_s REAL, refpace_cadence_x_time REAL,
  refhr_pace_s_per_km REAL, refpace_cadence_spm REAL,
  computed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_metrics_start ON run_metrics(start_time_local);

CREATE TABLE IF NOT EXISTS race_predictions (
  date TEXT PRIMARY KEY,
  time_5k_s REAL, time_10k_s REAL, half_s REAL, marathon_s REAL,
  raw_json TEXT NOT NULL,
  source TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"""

# Schema v3 (coach-loop, design D2/D3): plan snapshots + compliance — derived
# tables only, raw v1/v2 tables untouched. `plan_snapshots` is append-only and
# content-deduped so a later plan edit can never rewrite what a past day was
# scored against; `plan_compliance` rows are a disposable cache keyed by the
# engine's COMPLIANCE_VERSION (like run_metrics), always recomputable from
# snapshots + activities.
SCHEMA_V3_SQL = """
CREATE TABLE IF NOT EXISTS plan_snapshots (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  sha256          TEXT NOT NULL UNIQUE,
  first_seen_date TEXT NOT NULL,
  plan_json       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS plan_compliance (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  date               TEXT NOT NULL,
  wk                 TEXT,
  snapshot_id        INTEGER NOT NULL REFERENCES plan_snapshots(id),
  compliance_version INTEGER NOT NULL,
  planned_kind       TEXT,
  planned_km         REAL,
  planned_load       TEXT,
  planned_title      TEXT,
  status             TEXT NOT NULL,
  reason             TEXT,
  actual_km          REAL,
  actual_pace_s      REAL,
  actual_hr          INTEGER,
  activity_id        INTEGER,
  quality_json       TEXT,
  updated_at         TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_plan_compliance_date ON plan_compliance(date);
"""


# Schema v4 (progress-views, design D5): ONE additive column on activities —
# the run's distilled detail, byte-for-byte the recent-run `detail` contract of
# garmin-data.js, pre-computed by the sync's distiller so the archive API can
# serve it verbatim. detail_json stays the untouched source of truth; the
# distilled copy is derived and always recomputable from it. SQLite has no
# "ADD COLUMN IF NOT EXISTS", so idempotency comes from the pragma check.
def _apply_schema_v4(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(activities)")}
    if "detail_distilled_json" not in cols:
        conn.execute("ALTER TABLE activities ADD COLUMN detail_distilled_json TEXT")


# Schema v5 (wellness-archive, design D1/D3): additive columns on daily_wellness.
# `sleep_json` / `hrv_json` are the raw Garmin payloads (upgrade-only — a night
# holding device data is never overwritten, a hollow one may be filled in later);
# the rest are the promoted projection of them, all independently nullable.
# `fetched_at` separates "we asked and the watch recorded nothing" from "we never
# asked" — without it a chart cannot tell a real gap from a missing fetch.
# NOTE: `raw_json` predates this and holds the sync's COMPUTED READINESS snapshot,
# not a Garmin payload. It keeps that meaning; see design D2.
_WELLNESS_V5_COLUMNS = (
    ("sleep_json", "TEXT"), ("hrv_json", "TEXT"), ("fetched_at", "TEXT"),
    ("sleep_seconds", "INTEGER"), ("deep_seconds", "INTEGER"),
    ("rem_seconds", "INTEGER"), ("light_seconds", "INTEGER"),
    ("awake_seconds", "INTEGER"), ("sleep_score", "INTEGER"),
    ("respiration_avg", "REAL"), ("body_battery_change", "INTEGER"),
    ("hrv_last_night", "INTEGER"), ("hrv_weekly_avg", "INTEGER"),
    ("hrv_balanced_low", "INTEGER"), ("hrv_balanced_upper", "INTEGER"),
    ("hrv_status", "TEXT"),
)


def _apply_schema_v5(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(daily_wellness)")}
    for name, decl in _WELLNESS_V5_COLUMNS:
        if name not in cols:
            conn.execute(f"ALTER TABLE daily_wellness ADD COLUMN {name} {decl}")


# Schema v6 (run-detail, design D1): ONE additive column on activities — the
# run's full sample stream reshaped to rounded COLUMNS (t/d/hr/v/gap/cad/elev/
# pwr/lat/lon/pc), written by the sync's stream distiller and served verbatim by
# the archive API's /streams endpoint. Like detail_distilled_json it is derived
# and disposable: detail_json stays the untouched source of truth and a
# recompute simply replaces the streams. (v5 belongs to wellness-archive; both
# migrations are additive and guarded, so either lands first without conflict.)
def _apply_schema_v6(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(activities)")}
    if "detail_streams_json" not in cols:
        conn.execute("ALTER TABLE activities ADD COLUMN detail_streams_json TEXT")


# Schema v7 (chart-drill, design D3): TWO additive NULL-able columns on
# run_metrics — the run's own reference-band display values, written by the
# insight engine at its METRICS_VERSION bump so the archive API can serve them
# verbatim (derivation stays in Python). Like every run_metrics column they are
# derived and disposable; the version bump's self-heal fills them with no
# manual step. The CREATE above carries them for fresh databases; this guarded
# ALTER upgrades existing ones.
def _apply_schema_v7(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(run_metrics)")}
    for name in ("refhr_pace_s_per_km", "refpace_cadence_spm"):
        if name not in cols:
            conn.execute(f"ALTER TABLE run_metrics ADD COLUMN {name} REAL")


# Schema v8 (route-basemap, design D2/D8): map tiles for the run-detail trace.
# `map_tiles` is deduped GLOBALLY — one row per unique OSM tile, shared by
# every run through the same neighbourhood; blobs are the tile PNGs verbatim.
# `activity_maps` records each run's tile rect plus its crop box (world pixels
# at the row's zoom) so the client never re-derives the framing heuristics.
# A run's row exists only when its rect is COMPLETE in map_tiles (design D6);
# both tables are additive, raw v1 tables untouched.
SCHEMA_V8_SQL = """
CREATE TABLE IF NOT EXISTS map_tiles (
  z          INTEGER NOT NULL,
  x          INTEGER NOT NULL,
  y          INTEGER NOT NULL,
  png        BLOB NOT NULL,
  fetched_at TEXT NOT NULL,
  PRIMARY KEY (z, x, y)
);

CREATE TABLE IF NOT EXISTS activity_maps (
  activity_id INTEGER PRIMARY KEY REFERENCES activities(activity_id),
  z           INTEGER NOT NULL,
  x0          INTEGER NOT NULL,
  y0          INTEGER NOT NULL,
  x1          INTEGER NOT NULL,
  y1          INTEGER NOT NULL,
  crop_x      REAL NOT NULL,
  crop_y      REAL NOT NULL,
  crop_size   REAL NOT NULL,
  updated_at  TEXT NOT NULL
);
"""


# Schema v9 (add-block-lens, design D2): ONE derived table — one row per
# training block, keyed by its race date. `block_json` is the FULL lens
# document (weeks, drill rows, adaptation metrics, forward tilt); the promoted
# columns are just the index over it. Disposable-cache semantics like
# run_metrics / plan_compliance: always recomputable from plan_snapshots ×
# plan_compliance × run_metrics × race_predictions, keyed by the engine's
# BLOCK_LENS_VERSION (see block_lens.py).
SCHEMA_V9_SQL = """
CREATE TABLE IF NOT EXISTS block_lens (
  race_date    TEXT PRIMARY KEY,
  race_name    TEXT NOT NULL,
  lens_version INTEGER NOT NULL,
  is_complete  INTEGER NOT NULL,
  block_json   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
"""


# Schema v10 (add-course-lens, design D2): the RACE COURSE — the planned route
# the athlete will run, which is not an activity and does not come from Garmin's
# activity feed. `courses` holds one row per Garmin course named by the plan's
# `race.courseId`: `points_json` is the raw geo track reshaped to rounded
# COLUMNS the way `detail_streams_json` holds a run's streams (d/lat/lon/elev
# plus the derived elevSmooth), and `lens_json` is the derived document
# (profile, decisive segments, calibrated pace model, and — once the race has
# been run — the target-INDEPENDENT race comparison) keyed by
# COURSE_LENS_VERSION. Disposable-cache semantics like block_lens: points_json
# is the source of truth, lens_json is always recomputable from it.
# `course_maps` mirrors `activity_maps` for the route's basemap rect —
# `map_tiles` is reused UNCHANGED, since it is already deduped globally by
# (z, x, y), so a course's tiles simply join the shared pool.
SCHEMA_V10_SQL = """
CREATE TABLE IF NOT EXISTS courses (
  course_id    INTEGER PRIMARY KEY,
  course_name  TEXT NOT NULL,
  race_date    TEXT,
  distance_m   REAL NOT NULL,
  gain_m       REAL,
  loss_m       REAL,
  bbox_json    TEXT NOT NULL,
  points_json  TEXT NOT NULL,
  lens_version INTEGER NOT NULL,
  lens_json    TEXT NOT NULL,
  update_date  TEXT,
  fetched_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS course_maps (
  course_id   INTEGER PRIMARY KEY REFERENCES courses(course_id),
  z           INTEGER NOT NULL,
  x0          INTEGER NOT NULL,
  y0          INTEGER NOT NULL,
  x1          INTEGER NOT NULL,
  y1          INTEGER NOT NULL,
  crop_x      REAL NOT NULL,
  crop_y      REAL NOT NULL,
  crop_size   REAL NOT NULL,
  updated_at  TEXT NOT NULL
);
"""


# Schema v11 (add-interval-lens, design D6): the run's STRUCTURE — which parts
# of it were work. `run_intervals` is one row per run holding the full document
# (`doc_json`); the promoted columns are the index over it, exactly as
# `block_lens.block_json` and `course_lens.lens_json` work. Disposable-cache
# semantics like run_metrics: always recomputable from streams + laps, keyed by
# the engine's INTERVAL_VERSION, so a threshold change is a version bump and
# never a migration. `activities.laps_json` is the raw Garmin lap payload,
# write-once like detail_json — Health Connect never produces one.
SCHEMA_V11_SQL = """
CREATE TABLE IF NOT EXISTS run_intervals (
  activity_id      INTEGER PRIMARY KEY REFERENCES activities(activity_id),
  lens_version     INTEGER NOT NULL,
  start_time_local TEXT NOT NULL,
  shape            TEXT NOT NULL,
  label            TEXT,
  confidence       REAL,
  source           TEXT NOT NULL,
  work_dist_m      REAL,
  work_dur_s       REAL,
  doc_json         TEXT NOT NULL,
  computed_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_run_intervals_start
  ON run_intervals(start_time_local);
CREATE INDEX IF NOT EXISTS idx_run_intervals_shape ON run_intervals(shape);
"""


# Schema v12 (add-workout-prior, design D5/D6): the raw Garmin workout
# definitions the athlete's runs were started from — the PRESCRIPTION, banked
# verbatim so every interpretation (flattening, index mapping, grouping) lives
# in interval_lens at build time under INTERVAL_VERSION. Write-once,
# cache-on-first-sight; `provenance` records how a row arrived and the
# payload's own `updatedDate` decides per-run trust (D5).
SCHEMA_V12_SQL = """
CREATE TABLE IF NOT EXISTS workouts (
  workout_id   INTEGER PRIMARY KEY,
  payload_json TEXT NOT NULL,
  fetched_at   TEXT NOT NULL,
  provenance   TEXT NOT NULL CHECK (provenance IN ('first-sight', 'backfill'))
);
"""


# Schema v16 (season-cockpit, design D6): data trust. `data_exclusions` mirrors
# the plan's coach-owned `dataExclusions` list, rewritten whole by every sync
# that reads the plan, so the last list the coach wrote survives a night the
# plan is unreadable. `record_efforts` is the ONE definition of an effort that
# may hold a record: outdoor, and not ruled out by the coach. Every reader of
# best efforts, the records feed and the trajectory anchors selects from it, so
# the next-best effort takes an excluded one's place everywhere at once. The
# excluded activity itself stays in `activities` and `run_metrics`.
SCHEMA_V16_SQL = """
CREATE TABLE IF NOT EXISTS data_exclusions (
  activity_id INTEGER PRIMARY KEY,
  reason      TEXT NOT NULL
);

CREATE VIEW IF NOT EXISTS record_efforts AS
  SELECT * FROM run_metrics
  WHERE is_treadmill = 0
    AND activity_id NOT IN (SELECT activity_id FROM data_exclusions);
"""


_ACTIVITIES_V11_COLUMNS = (
    ("laps_json", "TEXT"),
    ("laps_fetched_at", "TEXT"),
)


def _apply_schema_v11(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(activities)")}
    for name, decl in _ACTIVITIES_V11_COLUMNS:
        if name not in cols:
            conn.execute(f"ALTER TABLE activities ADD COLUMN {name} {decl}")


# v13 (fix-distill-parity): a distilled copy knows when and by what version it
# was computed, so it can heal itself when it predates its run's laps, its
# workout definition, or the distiller version. NULL on every pre-v13 row —
# which is exactly what makes the first post-deploy pass re-distill the
# archive (design D2/D5).
_ACTIVITIES_V13_COLUMNS = (
    ("distilled_version", "INTEGER"),
    ("distilled_at", "TEXT"),
)


def _apply_schema_v13(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(activities)")}
    for name, decl in _ACTIVITIES_V13_COLUMNS:
        if name not in cols:
            conn.execute(f"ALTER TABLE activities ADD COLUMN {name} {decl}")


def _apply_schema_v14(conn: sqlite3.Connection) -> None:
    """v14 (add-plan-prescription): the compliance row carries the rep-level
    verdict — an ANNOTATION beside status/reason, never a change to them."""
    cols = {row[1] for row in conn.execute("PRAGMA table_info(plan_compliance)")}
    if "quality_json" not in cols:
        conn.execute("ALTER TABLE plan_compliance ADD COLUMN quality_json TEXT")


def _apply_schema_v15(conn: sqlite3.Connection) -> None:
    """v15 (honest-compliance): a time-prescribed day is scored on seconds,
    so the row carries both sides of that comparison. Null on every day
    scored on distance — which is every day of a km-based plan."""
    cols = {row[1] for row in conn.execute("PRAGMA table_info(plan_compliance)")}
    for name in ("planned_s", "actual_s"):
        if name not in cols:
            conn.execute(f"ALTER TABLE plan_compliance ADD COLUMN {name} INTEGER")


# v17 (activity zones): the edges Garmin counted a session's time-in-zones on.
# A watch keeps one zone set per sport and the athlete's settings drift, so
# only the activity's own hrTimeInZones rows name them — fetched once, RAW.
_ACTIVITIES_V17_COLUMNS = (
    ("hr_zones_json", "TEXT"),
    ("hr_zones_fetched_at", "TEXT"),
)


def _apply_schema_v17(conn: sqlite3.Connection) -> None:
    cols = {row[1] for row in conn.execute("PRAGMA table_info(activities)")}
    for name, decl in _ACTIVITIES_V17_COLUMNS:
        if name not in cols:
            conn.execute(f"ALTER TABLE activities ADD COLUMN {name} {decl}")


def _now() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def archive_path(data_dir: Path) -> Path:
    return Path(data_dir) / DB_NAME


def open_archive(data_dir: Path) -> sqlite3.Connection:
    """Open (or create) the archive, applying schema v1. A corrupt file is
    quarantined by rename and a fresh database created in its place — the
    caller never has to care which happened."""
    db = archive_path(data_dir)
    try:
        return _open(db)
    except sqlite3.DatabaseError:
        quarantine = _quarantine_name(db)
        db.rename(quarantine)
        print(f"  ! archive was corrupt — quarantined as {quarantine.name}, created fresh "
              f"(rebuild history with: python sync_garmin.py --backfill)",
              file=sys.stderr, flush=True)
        return _open(db)


def _open(db: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(db)
    try:
        conn.execute("PRAGMA journal_mode=DELETE")  # trips early on a corrupt file
        conn.executescript(SCHEMA_SQL)
        conn.executescript(SCHEMA_V2_SQL)
        conn.executescript(SCHEMA_V3_SQL)
        _apply_schema_v4(conn)
        _apply_schema_v5(conn)
        _apply_schema_v6(conn)
        _apply_schema_v7(conn)
        conn.executescript(SCHEMA_V8_SQL)
        conn.executescript(SCHEMA_V9_SQL)
        conn.executescript(SCHEMA_V10_SQL)
        conn.executescript(SCHEMA_V11_SQL)
        _apply_schema_v11(conn)
        conn.executescript(SCHEMA_V12_SQL)
        _apply_schema_v13(conn)
        _apply_schema_v14(conn)
        _apply_schema_v15(conn)
        conn.executescript(SCHEMA_V16_SQL)
        _apply_schema_v17(conn)
        # Forward-only migration: v1→…→v17 is purely additive (CREATE IF
        # NOT EXISTS / guarded ALTER above), so "migrating" is just stamping
        # the version. Never downgrade.
        current = get_meta(conn, "schema_version")
        if current is None or int(current) < SCHEMA_VERSION:
            set_meta(conn, "schema_version", str(SCHEMA_VERSION))
        return conn
    except Exception:
        conn.close()
        raise


def _quarantine_name(db: Path) -> Path:
    stamp = dt.date.today().isoformat()
    candidate = db.with_name(f"{db.name}.corrupt-{stamp}")
    if candidate.exists():  # second corruption the same day — disambiguate
        stamp = dt.datetime.now().strftime("%Y-%m-%d-%H%M%S")
        candidate = db.with_name(f"{db.name}.corrupt-{stamp}")
    return candidate


# ──────────────────────────────────────────────────────────────────────────────
# activities
# ──────────────────────────────────────────────────────────────────────────────
_UPSERT_SQL = """
INSERT INTO activities (activity_id, start_time_local, type_key, name,
  distance_m, duration_s, avg_hr, max_hr, avg_cadence, elevation_gain_m,
  summary_json, first_seen_at, updated_at)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(activity_id) DO UPDATE SET
  start_time_local = excluded.start_time_local,
  type_key         = excluded.type_key,
  name             = excluded.name,
  distance_m       = excluded.distance_m,
  duration_s       = excluded.duration_s,
  avg_hr           = excluded.avg_hr,
  max_hr           = excluded.max_hr,
  avg_cadence      = excluded.avg_cadence,
  elevation_gain_m = excluded.elevation_gain_m,
  summary_json     = excluded.summary_json,
  updated_at       = excluded.updated_at
"""


def upsert_activities(conn: sqlite3.Connection, rows: list[dict]) -> int:
    """Upsert raw activity summaries; returns how many were NEW to the archive.
    Fresh summary wins (Garmin-side edits propagate), first_seen_at and any
    stored detail are preserved. Rows without an activityId are skipped."""
    now = _now()
    new = 0
    for a in rows:
        aid = a.get("activityId")
        if aid is None:
            continue
        exists = conn.execute(
            "SELECT 1 FROM activities WHERE activity_id = ?", (aid,)
        ).fetchone() is not None
        atype = (a.get("activityType") or {}).get("typeKey")
        avg_hr = a.get("averageHR")
        max_hr = a.get("maxHR")
        cad = (a.get("averageRunningCadenceInStepsPerMinute")
               or a.get("averageBikingCadenceInRevPerMinute"))
        conn.execute(_UPSERT_SQL, (
            aid,
            a.get("startTimeLocal") or a.get("startTimeGMT") or "",
            atype,
            a.get("activityName"),
            a.get("distance"),
            a.get("duration") or a.get("movingDuration") or a.get("elapsedDuration"),
            int(round(avg_hr)) if avg_hr else None,
            int(round(max_hr)) if max_hr else None,
            cad,
            a.get("elevationGain"),
            json.dumps(a, ensure_ascii=False),
            now,
            now,
        ))
        if not exists:
            new += 1
    conn.commit()
    return new


def write_detail(conn: sqlite3.Connection, activity_id, payload) -> bool:
    """Store the RAW get_activity_details payload, write-once: an empty/failed
    payload is refused, and existing detail is never overwritten. Commits per
    call so an interrupted backfill never loses completed work."""
    if not payload:
        return False
    cur = conn.execute(
        "UPDATE activities SET detail_json = ?, detail_fetched_at = ? "
        "WHERE activity_id = ? AND detail_json IS NULL",
        (json.dumps(payload, ensure_ascii=False), _now(), activity_id),
    )
    conn.commit()
    return cur.rowcount == 1


def shelf_clause(alias: str | None = "a") -> str:
    """SQL predicate for the Health Connect shelf: frozen ingest rows, whose
    summary_json carries sessionUid. Garmin never issued their ids."""
    col = f"{alias}.summary_json" if alias else "summary_json"
    return f"json_extract({col}, '$.sessionUid') IS NOT NULL"


def prune_activity(conn: sqlite3.Connection, activity_id: int) -> None:
    """Delete an activity and everything keyed on its id. plan_compliance is
    deliberately left alone: its rows are per-week verdicts that merely
    reference a run, and the weekly re-score rewrites them."""
    for table in ("run_metrics", "run_intervals", "activity_maps", "activities"):
        conn.execute(f"DELETE FROM {table} WHERE activity_id = ?", (activity_id,))
    conn.commit()


def is_shelf_summary(summary: dict | None) -> bool:
    return bool(summary) and summary.get("sessionUid") is not None


def earliest_garmin_activity_date(conn: sqlite3.Connection) -> str | None:
    """YYYY-MM-DD of the earliest activity Garmin issued (the shelf excluded),
    or None when there is none. The wellness window starts here: the shelf
    predates the watch, so Garmin has no nights for it."""
    first = conn.execute(
        f"SELECT MIN(start_time_local) FROM activities WHERE NOT ({shelf_clause(None)})"
    ).fetchone()[0]
    return first[:10] if first else None


def missing_detail_ids(conn: sqlite3.Connection, limit: int | None = None,
                       newest_first: bool = True) -> list:
    order = "DESC" if newest_first else "ASC"
    sql = ("SELECT activity_id FROM activities WHERE detail_json IS NULL "
           f"AND NOT {shelf_clause(None)} "
           f"ORDER BY start_time_local {order}")
    if limit is not None:
        rows = conn.execute(sql + " LIMIT ?", (limit,)).fetchall()
    else:
        rows = conn.execute(sql).fetchall()
    return [r[0] for r in rows]


# ──────────────────────────────────────────────────────────────────────────────
# daily wellness
# ──────────────────────────────────────────────────────────────────────────────
# Every column of daily_wellness that is a derived projection of the raw payloads.
# `resting_hr` / `hrv` / `sleep_hours` are the v1 columns, still populated.
# This tuple is the single source of truth for the projection: sync_garmin's
# promote_wellness() returns exactly these keys, and a test pins the two together.
WELLNESS_PROMOTED_COLUMNS = (
    "resting_hr", "hrv", "sleep_hours",
    "sleep_seconds", "deep_seconds", "rem_seconds", "light_seconds",
    "awake_seconds", "sleep_score", "respiration_avg", "body_battery_change",
    "hrv_last_night", "hrv_weekly_avg", "hrv_balanced_low",
    "hrv_balanced_upper", "hrv_status",
)


def upsert_wellness(conn: sqlite3.Connection, date: str, values: dict, raw=None,
                    sleep_raw=None, hrv_raw=None, fetched_at: str | None = None) -> None:
    """One row per local date; a later sync the same day refreshes it.

    Three storage rules, each load-bearing:

    * **Promoted columns** (`values`) are derived from the raw payloads and are
      always refreshed — they are recomputable, so they are never authoritative.
    * **`raw_json`** holds the sync's COMPUTED READINESS snapshot, not a Garmin
      payload (design D2). A backfill has no readiness for a past date and must
      not erase one that exists, so it is only replaced when `raw` is supplied.
    * **`sleep_json` / `hrv_json`** are the raw Garmin payloads, stored
      **upgrade-only**: a stored payload that carries device data is never
      replaced, but a hollow one may be filled in later. Garmin does not finalise
      last night's sleep until you wake, and `fetch_sleep()` re-fetches the same
      fourteen nights every sync — a literal write-once would freeze the hollow
      payload for the newest night forever.

    `fetched_at` records that the date was ASKED about. A row with a timestamp and
    null metrics means the watch recorded nothing; no row (or no timestamp) means
    the date was never fetched. Nothing else can tell those apart.
    """
    prior = conn.execute(
        "SELECT raw_json, sleep_json, hrv_json, fetched_at, sleep_seconds, hrv_last_night "
        "FROM daily_wellness WHERE date = ?", (date,)).fetchone()
    p_raw, p_sleep, p_hrv, p_fetched, p_sleep_secs, p_hrv_last = prior or (None,) * 6

    def _upgrade(stored, incoming, stored_has_data):
        """Keep a night that has data; fill in one that does not."""
        if incoming is None:
            return stored
        if stored is not None and stored_has_data:
            return stored
        return json.dumps(incoming, ensure_ascii=False)

    cols = ("date", *WELLNESS_PROMOTED_COLUMNS,
            "raw_json", "sleep_json", "hrv_json", "fetched_at", "updated_at")
    row = (
        date,
        *(values.get(c) for c in WELLNESS_PROMOTED_COLUMNS),
        json.dumps(raw, ensure_ascii=False) if raw is not None else (p_raw or "{}"),
        _upgrade(p_sleep, sleep_raw, p_sleep_secs is not None),
        _upgrade(p_hrv, hrv_raw, p_hrv_last is not None),
        fetched_at or p_fetched,
        _now(),
    )
    conn.execute(
        f"INSERT OR REPLACE INTO daily_wellness ({', '.join(cols)}) "
        f"VALUES ({', '.join('?' * len(cols))})", row)
    conn.commit()


# ──────────────────────────────────────────────────────────────────────────────
# run metrics + race predictions (schema v2 — owned by the insight-metrics
# engine; see insight_metrics.py for the algorithms that fill these tables)
# ──────────────────────────────────────────────────────────────────────────────

# What counts as a run, in SQL — mirrors sync_garmin.is_run() (typeKey contains
# a run word but isn't cycling; covers running/treadmill/trail/track/indoor/
# obstacle/ultra).
_RUN_TYPE_SQL = "(a.type_key LIKE '%run%' AND a.type_key NOT LIKE '%cycling%')"

_RUN_METRICS_COLS = (
    "activity_id", "metrics_version", "start_time_local", "is_treadmill",
    "best_1k_s", "best_mile_s", "best_5k_s", "best_10k_s", "best_half_s",
    "refhr_time_s", "refhr_dist_m", "refpace_time_s", "refpace_cadence_x_time",
    "refhr_pace_s_per_km", "refpace_cadence_spm",
)


def runs_missing_metrics(conn: sqlite3.Connection, version: int) -> list[tuple]:
    """(activity_id, start_time_local, type_key, distance_m) of every archived
    run that has a detail payload but no run_metrics row at `version` — rows at
    a stale version count as missing, which is how a METRICS_VERSION bump
    self-heals. distance_m feeds the certified-shortfall rule."""
    return conn.execute(
        f"""SELECT a.activity_id, a.start_time_local, a.type_key, a.distance_m
            FROM activities a
            LEFT JOIN run_metrics m
              ON m.activity_id = a.activity_id AND m.metrics_version = ?
            WHERE a.detail_json IS NOT NULL
              AND {_RUN_TYPE_SQL}
              AND m.activity_id IS NULL
            ORDER BY a.start_time_local""",
        (version,),
    ).fetchall()



def shelf_runs_missing_metrics(conn: sqlite3.Connection, version: int) -> list[tuple]:
    """Shelf runs (Health Connect rows, no detail_json) that hold stored streams
    but no run_metrics row at `version`: (activity_id, start_time_local,
    type_key, distance_m). Their streams are the only source a METRICS_VERSION
    bump can recompute from; a shelf row without streams is never listed."""
    return conn.execute(
        f"""SELECT a.activity_id, a.start_time_local, a.type_key, a.distance_m
            FROM activities a
            LEFT JOIN run_metrics m
              ON m.activity_id = a.activity_id AND m.metrics_version = ?
            WHERE {shelf_clause('a')}
              AND a.detail_streams_json IS NOT NULL
              AND {_RUN_TYPE_SQL}
              AND m.activity_id IS NULL
            ORDER BY a.start_time_local""",
        (version,),
    ).fetchall()


_RUN_INTERVALS_COLS = (
    "activity_id", "lens_version", "start_time_local", "shape", "label",
    "confidence", "source", "work_dist_m", "work_dur_s", "doc_json",
)


def write_laps(conn: sqlite3.Connection, activity_id, payload) -> bool:
    """Store the RAW lap DTO list, write-once — same rule as write_detail: an
    empty or failed fetch is refused, and existing laps are never overwritten.
    Commits per call so an interrupted backfill keeps its completed work."""
    if not payload:
        return False
    cur = conn.execute(
        "UPDATE activities SET laps_json = ?, laps_fetched_at = ? "
        "WHERE activity_id = ? AND laps_json IS NULL",
        (json.dumps(payload, ensure_ascii=False), _now(), activity_id),
    )
    conn.commit()
    return cur.rowcount == 1


def laps_payload(conn: sqlite3.Connection, activity_id):
    row = conn.execute(
        "SELECT laps_json FROM activities WHERE activity_id = ?",
        (activity_id,)).fetchone()
    return json.loads(row[0]) if row and row[0] else None


def runs_missing_laps(conn: sqlite3.Connection, limit: int | None = None) -> list:
    """Runs whose summary claims more than one lap but whose laps we have never
    fetched. A one-lap run has nothing to fetch, which is why the archive's 42
    single-lap runs never cost a request."""
    sql = f"""SELECT a.activity_id FROM activities a
              WHERE a.laps_json IS NULL AND {_RUN_TYPE_SQL}
                AND json_extract(a.summary_json, '$.lapCount') > 1
              ORDER BY a.start_time_local DESC"""
    rows = (conn.execute(sql + " LIMIT ?", (limit,)).fetchall()
            if limit is not None else conn.execute(sql).fetchall())
    return [r[0] for r in rows]


def write_hr_zones(conn: sqlite3.Connection, activity_id, payload) -> bool:
    """Store a session's RAW hrTimeInZones rows, write-once — same rule as
    write_laps: an empty or failed fetch is refused, never banked."""
    if not payload:
        return False
    cur = conn.execute(
        "UPDATE activities SET hr_zones_json = ?, hr_zones_fetched_at = ? "
        "WHERE activity_id = ? AND hr_zones_json IS NULL",
        (json.dumps(payload, ensure_ascii=False), _now(), activity_id),
    )
    conn.commit()
    return cur.rowcount == 1


def hr_zones_payload(conn: sqlite3.Connection, activity_id):
    row = conn.execute(
        "SELECT hr_zones_json FROM activities WHERE activity_id = ?",
        (activity_id,)).fetchone()
    return json.loads(row[0]) if row and row[0] else None


def write_workout(conn: sqlite3.Connection, workout_id, payload,
                  provenance: str) -> bool:
    """Store a RAW workout definition, write-once — same rule as write_laps:
    an empty or failed payload is REFUSED, never cached (the M1 lesson: a
    banked miss is permanent and starves the backfill), and an existing row is
    never overwritten (design D5 — cache on first sight, never re-fetch).
    Commits per call so an interrupted backfill keeps its completed work."""
    if not payload:
        return False
    cur = conn.execute(
        "INSERT INTO workouts (workout_id, payload_json, fetched_at, provenance) "
        "VALUES (?, ?, ?, ?) ON CONFLICT(workout_id) DO NOTHING",
        (workout_id, json.dumps(payload, ensure_ascii=False), _now(), provenance),
    )
    conn.commit()
    return cur.rowcount == 1


def workout_payload(conn: sqlite3.Connection, workout_id):
    row = conn.execute(
        "SELECT payload_json FROM workouts WHERE workout_id = ?",
        (workout_id,)).fetchone()
    return json.loads(row[0]) if row and row[0] else None


def workouts_missing(conn: sqlite3.Connection) -> list:
    """The acquisition work-list: distinct workout ids referenced by archived
    runs' summaries and not yet banked. One workout backs many runs, so this
    dedupes by workout — the fetch count is the workout count."""
    return [r[0] for r in conn.execute(
        f"""SELECT DISTINCT json_extract(a.summary_json, '$.workoutId') AS wid
            FROM activities a
            WHERE {_RUN_TYPE_SQL}
              AND json_extract(a.summary_json, '$.workoutId') IS NOT NULL
              AND json_extract(a.summary_json, '$.workoutId')
                  NOT IN (SELECT workout_id FROM workouts)
            ORDER BY wid""")]


def workouts_coverage(conn: sqlite3.Connection) -> dict:
    """The workouts section --verify-archive reports: banked rows vs the
    distinct workout ids the archive's runs reference. `unbanked` staying at
    a small constant is normal — deleted workouts can never be fetched."""
    banked = conn.execute("SELECT COUNT(*) FROM workouts").fetchone()[0]
    referenced = conn.execute(
        f"""SELECT COUNT(DISTINCT json_extract(a.summary_json, '$.workoutId'))
            FROM activities a
            WHERE {_RUN_TYPE_SQL}
              AND json_extract(a.summary_json, '$.workoutId') IS NOT NULL"""
    ).fetchone()[0]
    return {"banked": banked, "referenced": referenced,
            "unbanked": len(workouts_missing(conn))}


def runs_missing_intervals(conn: sqlite3.Connection, version: int) -> list[tuple]:
    """(activity_id, start_time_local) of every archived run whose interval
    document is absent, stale-versioned, or older than the run's own lap data.

    Version staleness is how an INTERVAL_VERSION bump self-heals.

    The lap clause exists because the two acquisition passes run at different
    SPEEDS. `_laps_pass` is capped at LAPS_PER_SYNC per night, so a 123-run lap
    backlog drains over several nights, while the intervals pass scores every
    streamed run on the FIRST night. Keying only on `lens_version` meant the
    ~83 runs whose laps arrived later kept the weaker stream verdict for ever —
    and those include most of the runs Garmin flags `hasIntensityIntervals`,
    i.e. exactly the real workout days design D1 ("device laps win outright")
    was written for. A document computed before its laps landed is stale even
    though nothing about the engine changed.

    Two guards keep that clause from becoming a nightly rescoring loop:
    `i.source <> 'laps'` (a lap-sourced document has plainly already seen them)
    and the timestamp comparison, which retires a run from the pending set as
    soon as it has been rescored once with the laps in hand. Comparing
    `laps_json IS NOT NULL AND source <> 'laps'` alone — the obvious form —
    would leave every lapped-but-unstructured run (auto-lap 1 km splits: most
    of the archive) pending FOREVER, rescored every night for an answer that
    cannot change and drowning the pass's log line.

    Both columns are `_now()` strings, so `datetime()` normalises their UTC
    offsets before comparing — a plain string compare would misorder across a
    DST change. `<=` rather than `<` because both stamps have 1 s resolution:
    on a tie the run is rescored once more and then settles, which is the safe
    direction (the unsafe one is never noticing the laps at all)."""
    return conn.execute(
        f"""SELECT a.activity_id, a.start_time_local
            FROM activities a
            LEFT JOIN run_intervals i
              ON i.activity_id = a.activity_id AND i.lens_version = ?
            WHERE a.detail_streams_json IS NOT NULL
              AND {_RUN_TYPE_SQL}
              AND (i.activity_id IS NULL
                   OR (a.laps_fetched_at IS NOT NULL
                       AND i.source <> 'laps'
                       AND datetime(i.computed_at) <= datetime(a.laps_fetched_at))
                   -- the workout clause mirrors the lap clause: a document
                   -- computed before its run's workout definition was banked
                   -- is stale even though the engine did not change
                   -- (add-workout-prior D5). The timestamp alone retires a
                   -- run after one rescore — computed_at then postdates
                   -- fetched_at — so runs whose prior legitimately yields no
                   -- prescription cannot loop nightly.
                   OR EXISTS (
                        SELECT 1 FROM workouts w
                        WHERE w.workout_id =
                              json_extract(a.summary_json, '$.workoutId')
                          AND datetime(i.computed_at) <= datetime(w.fetched_at)))
            ORDER BY a.start_time_local""",
        (version,),
    ).fetchall()


def streamed_runs(conn: sqlite3.Connection) -> list[tuple]:
    """(activity_id, start_time_local) for EVERY archived run holding columnar
    streams, regardless of whether it already holds a run_intervals row.

    The intervals pass's calibration sweep needs the whole archive's pace
    history, not just the runs still pending a document — a percentile taken
    only over `runs_missing_intervals` would shrink to near-nothing once most
    of the archive is scored, and drift away from what "work" really means.
    The same list doubles as the recompute set when the work floor has moved
    materially: every stored document, not only the missing ones, is stale
    then."""
    return conn.execute(
        f"""SELECT a.activity_id, a.start_time_local
            FROM activities a
            WHERE a.detail_streams_json IS NOT NULL AND {_RUN_TYPE_SQL}
            ORDER BY a.start_time_local"""
    ).fetchall()


def upsert_run_intervals(conn: sqlite3.Connection, row: dict) -> None:
    """INSERT OR REPLACE keyed by activity_id — derived rows are disposable, so
    a recompute at a newer version simply replaces the stale row."""
    conn.execute(
        f"INSERT OR REPLACE INTO run_intervals "
        f"({', '.join(_RUN_INTERVALS_COLS)}, computed_at) "
        f"VALUES ({', '.join('?' * len(_RUN_INTERVALS_COLS))}, ?)",
        tuple(row.get(c) for c in _RUN_INTERVALS_COLS) + (_now(),),
    )
    conn.commit()


def interval_document(conn: sqlite3.Connection, activity_id) -> dict | None:
    row = conn.execute(
        "SELECT doc_json FROM run_intervals WHERE activity_id = ?",
        (activity_id,)).fetchone()
    return json.loads(row[0]) if row and row[0] else None


def intervals_coverage(conn: sqlite3.Connection, version: int) -> dict:
    """The intervals section --verify-archive reports: streamed runs vs runs
    holding a document at the current version, and the shape mix."""
    streamed = conn.execute(
        f"""SELECT COUNT(*) FROM activities a
            WHERE a.detail_streams_json IS NOT NULL AND {_RUN_TYPE_SQL}"""
    ).fetchone()[0]
    # JOIN back to activities (M7): dedupe/pruning can orphan run_intervals
    # rows, and an unjoined count would inflate `scored` past streamed_runs.
    scored = conn.execute(
        "SELECT COUNT(*) FROM run_intervals i "
        "JOIN activities a USING(activity_id) WHERE i.lens_version = ?",
        (version,)).fetchone()[0]
    shapes = {r[0]: r[1] for r in conn.execute(
        "SELECT i.shape, COUNT(*) FROM run_intervals i "
        "JOIN activities a USING(activity_id) WHERE i.lens_version = ? "
        "GROUP BY i.shape", (version,))}
    lapped = conn.execute(
        "SELECT COUNT(*) FROM activities WHERE laps_json IS NOT NULL").fetchone()[0]
    return {"streamed_runs": streamed, "scored": scored,
            "shapes": shapes, "lapped": lapped}


def detail_payload(conn: sqlite3.Connection, activity_id):
    """The parsed raw detail payload for one activity, or None. Fetched one at
    a time — payloads run to hundreds of KB, never load the whole table."""
    row = conn.execute(
        "SELECT detail_json FROM activities WHERE activity_id = ?", (activity_id,)
    ).fetchone()
    return json.loads(row[0]) if row and row[0] else None


def upsert_run_metrics(conn: sqlite3.Connection, row: dict) -> None:
    """INSERT OR REPLACE keyed by activity_id — derived rows are disposable
    (design D2), so a recompute at a newer version simply replaces the stale
    row. Commits per call: an interrupted extraction never repeats done work."""
    conn.execute(
        f"INSERT OR REPLACE INTO run_metrics ({', '.join(_RUN_METRICS_COLS)}, computed_at) "
        f"VALUES ({', '.join('?' * len(_RUN_METRICS_COLS))}, ?)",
        tuple(row.get(c) for c in _RUN_METRICS_COLS) + (_now(),),
    )
    conn.commit()


def upsert_race_prediction(conn: sqlite3.Connection, date: str, values: dict,
                           raw, source: str) -> None:
    """One row per local date; a later sync the same day refreshes it. `values`
    carries the promoted seconds (time_5k_s/time_10k_s/half_s/marathon_s); the
    raw document is kept so a parse fix can re-promote columns later."""
    conn.execute(
        """INSERT INTO race_predictions (date, time_5k_s, time_10k_s, half_s,
                                         marathon_s, raw_json, source, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(date) DO UPDATE SET
             time_5k_s  = excluded.time_5k_s,
             time_10k_s = excluded.time_10k_s,
             half_s     = excluded.half_s,
             marathon_s = excluded.marathon_s,
             raw_json   = excluded.raw_json,
             source     = excluded.source,
             updated_at = excluded.updated_at""",
        (date, values.get("time_5k_s"), values.get("time_10k_s"),
         values.get("half_s"), values.get("marathon_s"),
         json.dumps(raw, ensure_ascii=False), source, _now()),
    )
    conn.commit()


def prediction_sources_mixed(conn: sqlite3.Connection) -> bool:
    """Both our own Riegel estimates and another source's half predictions are
    banked. A row without a half time (a new account's empty predictor
    document) is no prediction and never counts."""
    return conn.execute(
        """SELECT EXISTS(SELECT 1 FROM race_predictions
                         WHERE source = 'riegel' AND half_s IS NOT NULL)
              AND EXISTS(SELECT 1 FROM race_predictions
                         WHERE source IS NOT 'riegel' AND half_s IS NOT NULL)"""
    ).fetchone()[0] == 1


def half_predictions(conn: sqlite3.Connection,
                     until: str | None = None) -> list[tuple[str, float]]:
    """(date, half_s) by date, one model only. Riegel rows (SPLITS' own
    estimate, banked by the ingest path) are dropped whenever another
    source's half prediction exists, so the two models never join into one
    line; a riegel-only instance keeps them."""
    where = "half_s IS NOT NULL"
    args: list = []
    if until is not None:
        where += " AND date <= ?"
        args.append(until)
    if conn.execute("SELECT 1 FROM race_predictions "
                    "WHERE source IS NOT 'riegel' AND half_s IS NOT NULL "
                    "LIMIT 1").fetchone():
        where += " AND source IS NOT 'riegel'"
    return [(d, h) for d, h in conn.execute(
        f"SELECT date, half_s FROM race_predictions WHERE {where} ORDER BY date",
        args)]


def race_predictions_empty(conn: sqlite3.Connection) -> bool:
    return conn.execute("SELECT 1 FROM race_predictions LIMIT 1").fetchone() is None


# ──────────────────────────────────────────────────────────────────────────────
# plan snapshots + compliance (schema v3 — owned by the coach-loop engine;
# see plan_compliance.py for the matcher/scoring that fills these tables)
# ──────────────────────────────────────────────────────────────────────────────
def bank_plan_snapshot(conn: sqlite3.Connection, raw_text: str,
                       plan_json: dict, seen_date: str) -> int:
    """Bank the plan append-only, deduped on the raw file text's SHA-256:
    an unchanged plan across many syncs stays one row. Returns the snapshot id
    (existing or new) — compliance rows reference it so a later edit can never
    change what a scored day was measured against."""
    sha = hashlib.sha256(raw_text.encode("utf-8")).hexdigest()
    row = conn.execute("SELECT id FROM plan_snapshots WHERE sha256 = ?", (sha,)).fetchone()
    if row:
        return row[0]
    cur = conn.execute(
        "INSERT INTO plan_snapshots (sha256, first_seen_date, plan_json) VALUES (?, ?, ?)",
        (sha, seen_date, json.dumps(plan_json, ensure_ascii=False)))
    conn.commit()
    return cur.lastrowid


def snapshot_plan(conn: sqlite3.Connection, snapshot_id: int) -> dict | None:
    row = conn.execute(
        "SELECT plan_json FROM plan_snapshots WHERE id = ?", (snapshot_id,)).fetchone()
    return json.loads(row[0]) if row else None


def replace_data_exclusions(conn: sqlite3.Connection, exclusions: dict[int, str]) -> None:
    """Mirror the plan's `dataExclusions` ({activity id: reason}) in one
    transaction. Replace, never merge: an id the coach removed counts again."""
    conn.execute("DELETE FROM data_exclusions")
    conn.executemany("INSERT INTO data_exclusions (activity_id, reason) VALUES (?, ?)",
                     sorted(exclusions.items()))
    conn.commit()


def data_exclusion_ids(conn: sqlite3.Connection) -> list[int]:
    return [r[0] for r in conn.execute(
        "SELECT activity_id FROM data_exclusions ORDER BY activity_id")]


_COMPLIANCE_COLS = (
    "date", "wk", "snapshot_id", "compliance_version", "planned_kind",
    "planned_km", "planned_load", "planned_title", "status", "reason",
    "actual_km", "actual_pace_s", "actual_hr", "activity_id", "quality_json",
    "planned_s", "actual_s",
)


def replace_compliance_week(conn: sqlite3.Connection, mon: str, sun: str,
                            rows: list[dict]) -> None:
    """Idempotent week rescore: drop every row in [mon, sun] and insert the
    fresh scoring in one transaction — recomputing a week twice with the same
    inputs yields byte-identical rows (modulo updated_at)."""
    now = _now()
    conn.execute("DELETE FROM plan_compliance WHERE date >= ? AND date <= ?", (mon, sun))
    conn.executemany(
        f"INSERT INTO plan_compliance ({', '.join(_COMPLIANCE_COLS)}, updated_at) "
        f"VALUES ({', '.join('?' * len(_COMPLIANCE_COLS))}, ?)",
        [tuple(r.get(c) for c in _COMPLIANCE_COLS) + (now,) for r in rows])
    conn.commit()


def compliance_rows(conn: sqlite3.Connection, since_date: str | None = None) -> list[dict]:
    """Stored compliance rows as dicts, oldest first (unplanned rows sort after
    the planned row of the same date)."""
    sql = (f"SELECT {', '.join(_COMPLIANCE_COLS)} FROM plan_compliance "
           "WHERE date >= ? ORDER BY date, planned_kind IS NULL, id")
    rows = conn.execute(sql, (since_date or "",)).fetchall()
    return [dict(zip(_COMPLIANCE_COLS, r)) for r in rows]


def stale_compliance_weeks(conn: sqlite3.Connection, version: int) -> list[tuple]:
    """(snapshot_id, wk) of every scored week holding rows at a stale version —
    how a COMPLIANCE_VERSION bump self-heals, rescoring each frozen week
    against the snapshot it originally referenced."""
    return conn.execute(
        "SELECT DISTINCT snapshot_id, wk FROM plan_compliance "
        "WHERE compliance_version != ? ORDER BY wk", (version,)).fetchall()


def compliance_coverage(conn: sqlite3.Connection, version: int) -> dict:
    """The compliance section --verify-archive reports: snapshot count, scored
    rows/weeks, stale-version leftovers, latest scored date."""
    snapshots = conn.execute("SELECT COUNT(*) FROM plan_snapshots").fetchone()[0]
    rows, latest = conn.execute(
        "SELECT COUNT(*), MAX(date) FROM plan_compliance").fetchone()
    weeks = conn.execute(
        "SELECT COUNT(DISTINCT wk) FROM plan_compliance").fetchone()[0]
    stale = conn.execute(
        "SELECT COUNT(*) FROM plan_compliance WHERE compliance_version != ?",
        (version,)).fetchone()[0]
    return {"snapshots": snapshots, "rows": rows, "weeks_scored": weeks,
            "stale": stale, "latest_scored": latest}


def metrics_coverage(conn: sqlite3.Connection, version: int) -> dict:
    """The metrics section --verify-archive reports: detailed-run vs extracted
    counts, stale-version leftovers, and race_predictions bounds."""
    detailed_runs = conn.execute(
        f"SELECT COUNT(*) FROM activities a WHERE a.detail_json IS NOT NULL AND {_RUN_TYPE_SQL}"
    ).fetchone()[0]
    at_version = conn.execute(
        "SELECT COUNT(*) FROM run_metrics WHERE metrics_version = ?", (version,)
    ).fetchone()[0]
    stale = conn.execute(
        "SELECT COUNT(*) FROM run_metrics WHERE metrics_version != ?", (version,)
    ).fetchone()[0]
    pred_count, pred_earliest, pred_latest = conn.execute(
        "SELECT COUNT(*), MIN(date), MAX(date) FROM race_predictions"
    ).fetchone()
    return {
        "detailed_runs": detailed_runs,
        "at_version": at_version,
        "missing": detailed_runs - at_version,
        "stale": stale,
        "prediction_rows": pred_count,
        "prediction_earliest": pred_earliest,
        "prediction_latest": pred_latest,
    }


# ──────────────────────────────────────────────────────────────────────────────
# block lens (schema v9 — owned by the block-lens engine; see block_lens.py
# for the derivation that fills this table)
# ──────────────────────────────────────────────────────────────────────────────
def upsert_block_lens(conn: sqlite3.Connection, race_date: str, race_name: str,
                      lens_version: int, is_complete: bool, doc: dict) -> None:
    """INSERT OR REPLACE keyed by race_date — derived rows are disposable
    (design D2), so a recompute simply replaces the stale row. Commits per
    call: an interrupted derivation never repeats done work."""
    conn.execute(
        "INSERT OR REPLACE INTO block_lens "
        "(race_date, race_name, lens_version, is_complete, block_json, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)",
        (race_date, race_name, lens_version, 1 if is_complete else 0,
         json.dumps(doc, ensure_ascii=False), _now()))
    conn.commit()


def block_lens_row(conn: sqlite3.Connection, race_date: str) -> tuple | None:
    """(lens_version, is_complete, race_name) for one block, or None — the
    derivation driver's skip check (a complete row at the current version
    with an unchanged race name freezes once its grace window closes)."""
    return conn.execute(
        "SELECT lens_version, is_complete, race_name "
        "FROM block_lens WHERE race_date = ?", (race_date,)).fetchone()


def block_lens_rows(conn: sqlite3.Connection) -> list[tuple]:
    """(race_date, race_name, is_complete, block_json) of every stored block,
    newest race first — the assembly order the data contract promises."""
    return conn.execute(
        "SELECT race_date, race_name, is_complete, block_json "
        "FROM block_lens ORDER BY race_date DESC").fetchall()


def block_lens_coverage(conn: sqlite3.Connection, version: int) -> dict:
    """The block-lens section --verify-archive reports: block count, complete
    count, stale-version leftovers, the latest race date."""
    blocks, latest = conn.execute(
        "SELECT COUNT(*), MAX(race_date) FROM block_lens").fetchone()
    complete = conn.execute(
        "SELECT COUNT(*) FROM block_lens WHERE is_complete = 1").fetchone()[0]
    stale = conn.execute(
        "SELECT COUNT(*) FROM block_lens WHERE lens_version != ?",
        (version,)).fetchone()[0]
    return {"blocks": blocks, "complete": complete, "stale": stale,
            "latest_race": latest}


# ──────────────────────────────────────────────────────────────────────────────
# race course (schema v10 — owned by the course-lens engine; see course_lens.py
# for the acquisition and derivation that fill these tables)
# ──────────────────────────────────────────────────────────────────────────────
def upsert_course(conn: sqlite3.Connection, course_id: int, course_name: str,
                  race_date: str | None, distance_m: float,
                  gain_m: float | None, loss_m: float | None,
                  bbox: dict, points: dict, lens_version: int, lens: dict,
                  update_date: str | None, fetched_at: str | None = None) -> None:
    """INSERT OR REPLACE keyed by course_id. `points` is the raw columnar track
    (the source of truth) and `lens` the derived document (disposable, keyed by
    lens_version) — they are written together so a stored course can never
    carry a lens derived from different points. `fetched_at` is preserved by
    the caller across a lens-only recompute, so it keeps meaning "when did we
    last talk to Garmin about this course" rather than "when did we last
    derive"."""
    conn.execute(
        "INSERT OR REPLACE INTO courses "
        "(course_id, course_name, race_date, distance_m, gain_m, loss_m, "
        " bbox_json, points_json, lens_version, lens_json, update_date, "
        " fetched_at, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (course_id, course_name, race_date, distance_m, gain_m, loss_m,
         json.dumps(bbox, ensure_ascii=False),
         json.dumps(points, ensure_ascii=False),
         lens_version, json.dumps(lens, ensure_ascii=False),
         update_date, fetched_at or _now(), _now()))
    conn.commit()


def course_row(conn: sqlite3.Connection, course_id: int) -> tuple | None:
    """(update_date, lens_version, fetched_at) — the acquisition driver's skip
    check: an unchanged remote update stamp at the current lens version means
    neither the fetch nor the derivation has anything to do."""
    return conn.execute(
        "SELECT update_date, lens_version, fetched_at "
        "FROM courses WHERE course_id = ?", (course_id,)).fetchone()


def course_points(conn: sqlite3.Connection, course_id: int) -> dict | None:
    """The stored raw columnar track — what a lens recompute derives from."""
    row = conn.execute("SELECT points_json FROM courses WHERE course_id = ?",
                       (course_id,)).fetchone()
    return json.loads(row[0]) if row else None


def course_document(conn: sqlite3.Connection, course_id: int) -> dict | None:
    """The stored lens document plus its promoted columns — what the archive
    API serves verbatim and the data contract embeds."""
    row = conn.execute(
        "SELECT course_id, course_name, race_date, distance_m, gain_m, loss_m, "
        "       bbox_json, lens_version, lens_json, update_date, updated_at "
        "FROM courses WHERE course_id = ?", (course_id,)).fetchone()
    if not row:
        return None
    doc = json.loads(row[8])
    doc.update({"courseId": row[0], "courseName": row[1], "raceDate": row[2],
                "distanceM": row[3], "gainM": row[4], "lossM": row[5],
                "bbox": json.loads(row[6]), "lensVersion": row[7],
                "updateDate": row[9], "updatedAt": row[10]})
    return doc


def course_coverage(conn: sqlite3.Connection, version: int) -> dict:
    """The course section --verify-archive reports: stored courses, how many
    carry a lens at the current version, and the newest race date."""
    courses, latest = conn.execute(
        "SELECT COUNT(*), MAX(race_date) FROM courses").fetchone()
    stale = conn.execute(
        "SELECT COUNT(*) FROM courses WHERE lens_version != ?",
        (version,)).fetchone()[0]
    mapped = conn.execute("SELECT COUNT(*) FROM course_maps").fetchone()[0]
    return {"courses": courses, "stale": stale, "mapped": mapped,
            "latest_race": latest}


def upsert_course_map(conn: sqlite3.Connection, course_id: int, z: int,
                      x0: int, y0: int, x1: int, y1: int,
                      crop_x: float, crop_y: float, crop_size: float) -> None:
    """Mirror of `upsert_activity_map` for a course's rect — written only once
    the rect is COMPLETE in map_tiles, so a row's presence means the client can
    draw the whole basemap (route-basemap design D6)."""
    conn.execute(
        "INSERT OR REPLACE INTO course_maps "
        "(course_id, z, x0, y0, x1, y1, crop_x, crop_y, crop_size, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (course_id, z, x0, y0, x1, y1, crop_x, crop_y, crop_size, _now()))
    conn.commit()


def ensure_course_map(conn: sqlite3.Connection, course_id: int, points: dict,
                      fetch=None, pace_s: float = 1.0, _sleep=None) -> str:
    """`ensure_activity_map` for a COURSE. Identical policy — probe the deduped
    store, fetch only the gap at the same throttle, write the row only once the
    rect is complete — because a course's tiles are ordinary OSM tiles that any
    run through the same neighbourhood can reuse."""
    if conn.execute("SELECT 1 FROM course_maps WHERE course_id = ?",
                    (course_id,)).fetchone():
        return "exists"
    rect = compute_tile_rect((points or {}).get("lat"), (points or {}).get("lon"))
    if rect is None:
        return "skipped"
    fetch = fetch or fetch_tile
    sleep = _sleep if _sleep is not None else time.sleep
    missing = [
        (rect["z"], x, y)
        for x in range(rect["x0"], rect["x1"] + 1)
        for y in range(rect["y0"], rect["y1"] + 1)
        if conn.execute("SELECT 1 FROM map_tiles WHERE z = ? AND x = ? AND y = ?",
                        (rect["z"], x, y)).fetchone() is None
    ]
    for i, (z, x, y) in enumerate(missing):
        if i:
            sleep(pace_s)
        try:
            png = fetch(z, x, y)
        except Exception:  # noqa: BLE001 — a dead tile server is not a sync failure
            png = None
        if not png:
            return "failed"
        conn.execute("INSERT OR IGNORE INTO map_tiles (z, x, y, png, fetched_at) "
                     "VALUES (?, ?, ?, ?, ?)", (z, x, y, png, _now()))
        conn.commit()
    upsert_course_map(conn, course_id, rect["z"], rect["x0"], rect["y0"],
                      rect["x1"], rect["y1"], rect["crop_x"], rect["crop_y"],
                      rect["crop_size"])
    return "done"


def course_map_row(conn: sqlite3.Connection, course_id: int) -> dict | None:
    """The stored rect + crop for a course, or None when its tiles are not
    complete — the page renders profile-only in that case."""
    row = conn.execute(
        "SELECT z, x0, y0, x1, y1, crop_x, crop_y, crop_size "
        "FROM course_maps WHERE course_id = ?", (course_id,)).fetchone()
    if not row:
        return None
    return {"z": row[0], "x0": row[1], "y0": row[2], "x1": row[3], "y1": row[4],
            "cropX": row[5], "cropY": row[6], "cropSize": row[7]}


# ──────────────────────────────────────────────────────────────────────────────
# distilled run detail (schema v4 — filled by sync_garmin's distiller; the
# archive API serves detail_distilled_json verbatim, never the raw payloads)
# ──────────────────────────────────────────────────────────────────────────────
def write_distilled(conn: sqlite3.Connection, activity_id, distilled,
                    version: int | None = None) -> bool:
    """Store a run's distilled detail. Unlike raw detail (write-once), the
    distilled copy is derived and disposable — a recompute simply replaces it.
    Empty payloads are refused; commits per call so an interrupted pass never
    loses completed work.

    v13 (fix-distill-parity): every write stamps `distilled_at`, and the
    Garmin distiller passes its `version` so `runs_missing_distilled` can see
    a stale copy. The Health Connect side keeps its own archive-level
    `INGEST_DISTILL_VERSION` marker and passes no version here."""
    if not distilled:
        return False
    cur = conn.execute(
        "UPDATE activities SET detail_distilled_json = ?, "
        "distilled_version = ?, distilled_at = ? WHERE activity_id = ?",
        (json.dumps(distilled, ensure_ascii=False), version, _now(), activity_id),
    )
    conn.commit()
    return cur.rowcount == 1


def patch_distilled(conn: sqlite3.Connection, activity_id, fields: dict) -> bool:
    """Replace only the named keys of a stored distilled summary (a shelf
    row's distilled copy is frozen otherwise). False when there is no copy."""
    row = conn.execute("SELECT detail_distilled_json FROM activities WHERE activity_id = ?",
                       (activity_id,)).fetchone()
    if not row or not row[0]:
        return False
    doc = json.loads(row[0])
    doc.update(fields)
    conn.execute("UPDATE activities SET detail_distilled_json = ? WHERE activity_id = ?",
                 (json.dumps(doc, ensure_ascii=False), activity_id))
    conn.commit()
    return True


def invalidate_distilled(conn: sqlite3.Connection) -> int:
    """Send every non-shelf row holding a distilled copy back through the
    distillation pass (distilled_version = NULL). Shelf rows are untouched."""
    cur = conn.execute(
        "UPDATE activities SET distilled_version = NULL "
        "WHERE detail_distilled_json IS NOT NULL "
        f"AND NOT ({shelf_clause(None)})")
    conn.commit()
    return cur.rowcount


def runs_missing_distilled(conn: sqlite3.Connection,
                           version: int | None = None) -> list:
    """activity_ids of archived runs whose distilled copy is missing OR stale —
    the distillation pass's work list, oldest first.

    Stale (fix-distill-parity D2), when a `version` is given:
      - the stored `distilled_version` is absent (every pre-v13 row — the
        one-off self-heal) or older than `version`;
      - the run's laps were fetched AFTER the distilled copy was computed
        (the same clause shape `runs_missing_intervals` uses);
      - the run references a workout definition banked AFTER the distilled
        copy was computed.
    Without a `version` (the Health Connect builder's archives), only the
    missing-copy clause applies — that side versions via its own marker."""
    stale = ""
    args: tuple = ()
    if version is not None:
        stale = """
              OR a.distilled_version IS NULL OR a.distilled_version < ?
              OR (a.laps_fetched_at IS NOT NULL AND a.distilled_at IS NOT NULL
                  AND a.laps_fetched_at > a.distilled_at)
              OR EXISTS (SELECT 1 FROM workouts w
                         WHERE w.workout_id = json_extract(a.summary_json, '$.workoutId')
                           AND a.distilled_at IS NOT NULL
                           AND w.fetched_at > a.distilled_at)"""
        args = (version,)
    # activity-detail: an activity re-typed to a run in Garmin still holds
    # the session document it got as a session; that is no run copy
    rows = conn.execute(
        f"""SELECT a.activity_id FROM activities a
            WHERE a.detail_json IS NOT NULL
              AND {_RUN_TYPE_SQL}
              AND (a.detail_distilled_json IS NULL
                   OR json_extract(a.detail_distilled_json, '$.kind') = 'session'{stale})
            ORDER BY a.start_time_local""", args).fetchall()
    return [r[0] for r in rows]


def summary_payload(conn: sqlite3.Connection, activity_id):
    """The parsed raw summary payload for one activity, or None — the
    distiller needs it alongside the detail payload (zones, temp, TE, load)."""
    row = conn.execute(
        "SELECT summary_json FROM activities WHERE activity_id = ?", (activity_id,)
    ).fetchone()
    return json.loads(row[0]) if row and row[0] else None


def distilled_coverage(conn: sqlite3.Connection) -> dict:
    """The distilled section --verify-archive reports: runs holding raw detail
    vs runs holding the distilled copy."""
    detailed_runs = conn.execute(
        f"SELECT COUNT(*) FROM activities a "
        f"WHERE a.detail_json IS NOT NULL AND {_RUN_TYPE_SQL}").fetchone()[0]
    distilled = conn.execute(
        f"SELECT COUNT(*) FROM activities a "
        f"WHERE a.detail_distilled_json IS NOT NULL AND {_RUN_TYPE_SQL}").fetchone()[0]
    return {"detailed_runs": detailed_runs, "distilled": distilled,
            "missing": detailed_runs - distilled}


# ──────────────────────────────────────────────────────────────────────────────
# columnar run streams (schema v6 — filled by sync_garmin's stream distiller;
# the archive API serves detail_streams_json verbatim, never the raw payloads)
# ──────────────────────────────────────────────────────────────────────────────
def write_streams(conn: sqlite3.Connection, activity_id, streams) -> bool:
    """Store a run's columnar sample streams. Like the distilled detail they
    are derived and disposable — a recompute simply replaces them. Empty
    payloads are refused; commits per call so an interrupted pass never loses
    completed work."""
    if not streams:
        return False
    cur = conn.execute(
        "UPDATE activities SET detail_streams_json = ? WHERE activity_id = ?",
        (json.dumps(streams, ensure_ascii=False, separators=(",", ":")), activity_id),
    )
    conn.commit()
    return cur.rowcount == 1


def runs_missing_streams(conn: sqlite3.Connection) -> list:
    """activity_ids of archived runs holding raw detail but no stream columns —
    the stream pass's work list (and the recovery pass over a pre-v6 archive),
    oldest first."""
    rows = conn.execute(
        f"""SELECT a.activity_id FROM activities a
            WHERE a.detail_json IS NOT NULL
              AND a.detail_streams_json IS NULL
              AND {_RUN_TYPE_SQL}
            ORDER BY a.start_time_local""").fetchall()
    return [r[0] for r in rows]


def streams_coverage(conn: sqlite3.Connection) -> dict:
    """The streams section --verify-archive reports: runs holding raw detail
    vs runs holding the columnar streams."""
    detailed_runs = conn.execute(
        f"SELECT COUNT(*) FROM activities a "
        f"WHERE a.detail_json IS NOT NULL AND {_RUN_TYPE_SQL}").fetchone()[0]
    streamed = conn.execute(
        f"SELECT COUNT(*) FROM activities a "
        f"WHERE a.detail_streams_json IS NOT NULL AND {_RUN_TYPE_SQL}").fetchone()[0]
    return {"detailed_runs": detailed_runs, "streamed": streamed,
            "missing": detailed_runs - streamed}


# A session is every Garmin activity that is not a run (activity-detail
# design): an untyped row counts too, and Health Connect shelf rows never do.
_SESSION_SQL = f"NOT COALESCE({_RUN_TYPE_SQL}, 0) AND NOT ({shelf_clause('a')})"


def sessions_missing_streams(conn: sqlite3.Connection) -> list:
    """runs_missing_streams for sessions: raw detail, no stream columns,
    oldest first."""
    rows = conn.execute(
        f"""SELECT a.activity_id FROM activities a
            WHERE a.detail_json IS NOT NULL
              AND a.detail_streams_json IS NULL
              AND {_SESSION_SQL}
            ORDER BY a.start_time_local""").fetchall()
    return [r[0] for r in rows]


def sessions_missing_distilled(conn: sqlite3.Connection, version: int) -> list:
    """Sessions whose document is missing, below `version`, not a session
    document (a run re-typed in Garmin keeps its run copy), or older than the
    zone edges that landed for it since, oldest first."""
    rows = conn.execute(
        f"""SELECT a.activity_id FROM activities a
            WHERE a.detail_json IS NOT NULL
              AND {_SESSION_SQL}
              AND (a.detail_distilled_json IS NULL OR a.distilled_version IS NULL
                   OR a.distilled_version < ?
                   OR json_extract(a.detail_distilled_json, '$.kind') IS NOT 'session'
                   OR a.hr_zones_fetched_at > a.distilled_at)
            ORDER BY a.start_time_local""", (version,)).fetchall()
    return [r[0] for r in rows]


def sessions_coverage(conn: sqlite3.Connection) -> dict:
    """The sessions line --verify-archive reports: sessions holding raw
    detail, how many have streams, a session document, Garmin's zone edges."""
    detailed, streamed, distilled, zoned = conn.execute(
        f"""SELECT COUNT(*),
                   COALESCE(SUM(a.detail_streams_json IS NOT NULL), 0),
                   COALESCE(SUM(json_extract(a.detail_distilled_json, '$.kind') = 'session'), 0),
                   COALESCE(SUM(a.hr_zones_json IS NOT NULL), 0)
            FROM activities a
            WHERE a.detail_json IS NOT NULL AND {_SESSION_SQL}""").fetchone()
    return {"detailed": detailed, "streamed": streamed, "distilled": distilled, "zoned": zoned}


def sessions_missing_hr_zones(conn: sqlite3.Connection, limit: int | None = None) -> list:
    """Sessions that recorded heart rate but whose zone edges were never
    fetched, newest first — the page opened next is the first one fixed.
    A strapless session has no time in zones, so it never costs a request."""
    sql = f"""SELECT a.activity_id FROM activities a
              WHERE a.hr_zones_json IS NULL AND {_SESSION_SQL}
                AND json_extract(a.summary_json, '$.averageHR') > 0
              ORDER BY a.start_time_local DESC"""
    rows = (conn.execute(sql + " LIMIT ?", (limit,)).fetchall()
            if limit is not None else conn.execute(sql).fetchall())
    return [r[0] for r in rows]


# ──────────────────────────────────────────────────────────────────────────────
# route-basemap tile math (schema v8 — pure and deterministic; the fetch step
# below is the only place in this module that ever touches the network)
# ──────────────────────────────────────────────────────────────────────────────
TILE_MAX_ZOOM = 16     # OSM standard tiles stay crisp enough for a fitted card
TILE_MAX_SPAN = 3      # crop side, in tiles, at the chosen zoom
TILE_PAD_FRAC = 0.08   # breathing room around the route bbox
# Floor on the normalized crop side so a near-stationary track (GPS warm-up
# in the garden) still frames ~250 m of world instead of a degenerate sliver.
_TILE_MIN_SPAN_NORM = 6e-6


def merc_world_px(lat: float, lon: float, z: int) -> tuple[float, float]:
    """Web Mercator world-pixel coordinates at zoom z — THE tile-alignment
    formula, mirrored verbatim by chart-core's projectTrackMercator. Both
    sides are pinned to the same known values by their tests."""
    world = 256 * (2 ** z)
    x = (lon + 180.0) / 360.0 * world
    y = (1.0 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2.0 * world
    return x, y


def compute_tile_rect(lat, lon):
    """A run's map coverage from its stored lat/lon columns (design D3):
    bbox → ~8% pad → squarify → highest zoom ≤ 16 whose crop spans ≤ 3 tiles
    → covering tile rect. Returns {z, x0, y0, x1, y1, crop_x, crop_y,
    crop_size} with the crop in world pixels at z, or None when the streams
    carry fewer than two GPS fixes. Pure: same columns, same answer."""
    n = min(len(lat or []), len(lon or []))
    pts = [(lat[i], lon[i]) for i in range(n) if lat[i] is not None and lon[i] is not None]
    if len(pts) < 2:
        return None
    # normalized [0,1] Mercator space is zoom-independent; scale once at the end
    xs = [(lo + 180.0) / 360.0 for _, lo in pts]
    ys = [(1.0 - math.asinh(math.tan(math.radians(la))) / math.pi) / 2.0 for la, _ in pts]
    x0, x1 = min(xs), max(xs)
    y0, y1 = min(ys), max(ys)
    span = max(x1 - x0, y1 - y0, _TILE_MIN_SPAN_NORM)
    side = span * (1 + 2 * TILE_PAD_FRAC)                 # pad, then squarify
    z = min(TILE_MAX_ZOOM, int(math.floor(math.log2(TILE_MAX_SPAN / side))))
    z = max(z, 0)
    scale = 256 * (2 ** z)
    crop_size = side * scale
    crop_x = (x0 + x1) / 2 * scale - crop_size / 2
    crop_y = (y0 + y1) / 2 * scale - crop_size / 2
    last = 2 ** z - 1
    return {
        "z": z,
        "x0": max(0, math.floor(crop_x / 256)),
        "y0": max(0, math.floor(crop_y / 256)),
        "x1": min(last, math.floor((crop_x + crop_size) / 256)),
        "y1": min(last, math.floor((crop_y + crop_size) / 256)),
        "crop_x": round(crop_x, 2),
        "crop_y": round(crop_y, 2),
        "crop_size": round(crop_size, 2),
    }


# ── the fetch step (route-basemap D5/D6): sync-side only — the browser never
#    learns the tile host exists. Throttled, identified, complete-or-absent. ──
TILE_URL_TEMPLATE = "https://tile.openstreetmap.org/{z}/{x}/{y}.png"
# OSM tile usage policy asks bulk users to identify the app and a contact.
TILE_USER_AGENT = ("SPLITS-training-dashboard/1.0 "
                   "(personal self-hosted dashboard; felixkeller98@gmail.com)")


def _tile_request(z: int, x: int, y: int) -> urllib.request.Request:
    return urllib.request.Request(
        TILE_URL_TEMPLATE.format(z=z, x=x, y=y),
        headers={"User-Agent": TILE_USER_AGENT})


def fetch_tile(z: int, x: int, y: int, timeout: int = 30) -> bytes:
    with urllib.request.urlopen(_tile_request(z, x, y), timeout=timeout) as r:
        return r.read()


def ensure_activity_map(conn: sqlite3.Connection, activity_id, streams,
                        fetch=None, pace_s: float = 1.0, _sleep=None) -> str:
    """Bring one run's basemap to complete-or-absent (design D6). Probes the
    deduped tile store first and fetches only the gap, one pause between
    consecutive fetches (design D5). The per-run row lands only after the
    whole rect is stored; tiles fetched before a failure stay (they are
    globally useful), so a retry fetches only what is still missing.

    Returns 'exists' (row already there), 'skipped' (no usable GPS),
    'done' (rect completed and row written), or 'failed' (a fetch died;
    no row written)."""
    if conn.execute("SELECT 1 FROM activity_maps WHERE activity_id = ?",
                    (activity_id,)).fetchone():
        return "exists"
    rect = compute_tile_rect((streams or {}).get("lat"), (streams or {}).get("lon"))
    if rect is None:
        return "skipped"
    fetch = fetch or fetch_tile
    sleep = _sleep if _sleep is not None else time.sleep
    missing = [
        (rect["z"], x, y)
        for x in range(rect["x0"], rect["x1"] + 1)
        for y in range(rect["y0"], rect["y1"] + 1)
        if conn.execute("SELECT 1 FROM map_tiles WHERE z = ? AND x = ? AND y = ?",
                        (rect["z"], x, y)).fetchone() is None
    ]
    for i, (z, x, y) in enumerate(missing):
        if i:
            sleep(pace_s)
        try:
            png = fetch(z, x, y)
        except Exception:
            png = None
        if not png:
            return "failed"
        # commit per tile: an interrupted pass keeps every tile it landed
        conn.execute("INSERT OR IGNORE INTO map_tiles (z, x, y, png, fetched_at) "
                     "VALUES (?, ?, ?, ?, ?)", (z, x, y, png, _now()))
        conn.commit()
    conn.execute(
        "INSERT OR REPLACE INTO activity_maps "
        "(activity_id, z, x0, y0, x1, y1, crop_x, crop_y, crop_size, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (activity_id, rect["z"], rect["x0"], rect["y0"], rect["x1"], rect["y1"],
         rect["crop_x"], rect["crop_y"], rect["crop_size"], _now()))
    conn.commit()
    return "done"


def runs_missing_maps(conn: sqlite3.Connection) -> list:
    """activity_ids of archived runs whose stored streams carry GPS but which
    have no activity_maps row — the map step's work list, oldest first. The
    LIKE probe keeps treadmill runs (no lat column at all) off the list, so
    they cost nothing sync after sync."""
    rows = conn.execute(
        f"""SELECT a.activity_id FROM activities a
            LEFT JOIN activity_maps m ON m.activity_id = a.activity_id
            WHERE a.detail_streams_json IS NOT NULL
              AND a.detail_streams_json LIKE '%"lat":%'
              AND m.activity_id IS NULL
              AND {_RUN_TYPE_SQL}
            ORDER BY a.start_time_local""").fetchall()
    return [r[0] for r in rows]


def sessions_missing_maps(conn: sqlite3.Connection) -> list:
    """runs_missing_maps for sessions (a ride, a hike): GPS streams, no map
    row, oldest first. The map step works it after the run list."""
    rows = conn.execute(
        f"""SELECT a.activity_id FROM activities a
            LEFT JOIN activity_maps m ON m.activity_id = a.activity_id
            WHERE a.detail_streams_json IS NOT NULL
              AND a.detail_streams_json LIKE '%"lat":%'
              AND m.activity_id IS NULL
              AND {_SESSION_SQL}
            ORDER BY a.start_time_local""").fetchall()
    return [r[0] for r in rows]


def streams_payload(conn: sqlite3.Connection, activity_id):
    """The parsed columnar streams for one activity, or None — the map step
    needs the lat/lon columns. Fetched one at a time, like detail_payload."""
    row = conn.execute(
        "SELECT detail_streams_json FROM activities WHERE activity_id = ?",
        (activity_id,)).fetchone()
    return json.loads(row[0]) if row and row[0] else None


def maps_coverage(conn: sqlite3.Connection) -> dict:
    """The maps section --verify-archive reports: runs holding GPS streams vs
    runs holding a map row, plus the deduped tile store's size. Treadmill runs
    (no lat column) are out of the denominator — they never get maps."""
    streamed_runs = conn.execute(
        f"""SELECT COUNT(*) FROM activities a
            WHERE a.detail_streams_json IS NOT NULL
              AND a.detail_streams_json LIKE '%"lat":%'
              AND {_RUN_TYPE_SQL}""").fetchone()[0]
    mapped = conn.execute(
        f"""SELECT COUNT(*) FROM activity_maps m
            JOIN activities a ON a.activity_id = m.activity_id
            WHERE {_RUN_TYPE_SQL}""").fetchone()[0]
    # sessions (activity-detail) on their own line, so the run count above
    # keeps meaning what it always meant
    streamed_sessions = conn.execute(
        f"""SELECT COUNT(*) FROM activities a
            WHERE a.detail_streams_json IS NOT NULL
              AND a.detail_streams_json LIKE '%"lat":%'
              AND {_SESSION_SQL}""").fetchone()[0]
    mapped_sessions = conn.execute(
        f"""SELECT COUNT(*) FROM activity_maps m
            JOIN activities a ON a.activity_id = m.activity_id
            WHERE {_SESSION_SQL}""").fetchone()[0]
    tiles, tile_bytes = conn.execute(
        "SELECT COUNT(*), COALESCE(SUM(LENGTH(png)), 0) FROM map_tiles").fetchone()
    return {"streamed_runs": streamed_runs, "mapped": mapped,
            "streamed_sessions": streamed_sessions, "mapped_sessions": mapped_sessions,
            "tiles": tiles, "tile_bytes": tile_bytes}


# ──────────────────────────────────────────────────────────────────────────────
# meta + coverage (for --verify-archive)
# ──────────────────────────────────────────────────────────────────────────────
def get_meta(conn: sqlite3.Connection, key: str):
    row = conn.execute("SELECT value FROM archive_meta WHERE key = ?", (key,)).fetchone()
    return row[0] if row else None


def set_meta(conn: sqlite3.Connection, key: str, value) -> None:
    conn.execute(
        "INSERT INTO archive_meta (key, value) VALUES (?, ?) "
        "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        (key, str(value)),
    )
    conn.commit()


def wellness_coverage(conn: sqlite3.Connection, today: str) -> dict:
    """Wellness coverage over the archive's Garmin span (earliest Garmin
    activity → today; shelf rows predate the watch and have no nights).

    A date is COVERED once it has been asked about (`fetched_at`), whether or not
    the watch recorded anything. A date the sync never requested is a GAP. Those
    are different facts, and a chart that cannot tell them apart draws a lie —
    which is the whole reason `fetched_at` exists.
    """
    earliest = earliest_garmin_activity_date(conn)
    if not earliest:
        return {"expected": 0, "rows": 0, "fetched": 0, "with_data": 0,
                "gaps": [], "earliest": None, "today": today}

    start = dt.date.fromisoformat(earliest)
    end = dt.date.fromisoformat(today)
    expected = []
    while start <= end:
        expected.append(start.isoformat())
        start += dt.timedelta(days=1)

    fetched = {r[0] for r in conn.execute(
        "SELECT date FROM daily_wellness WHERE fetched_at IS NOT NULL")}
    with_data = conn.execute(
        "SELECT COUNT(*) FROM daily_wellness WHERE fetched_at IS NOT NULL "
        "AND (sleep_seconds IS NOT NULL OR hrv_last_night IS NOT NULL)").fetchone()[0]
    rows = conn.execute("SELECT COUNT(*) FROM daily_wellness").fetchone()[0]

    return {
        "expected": len(expected),
        "rows": rows,
        "fetched": len(fetched & set(expected)),
        "with_data": with_data,
        "gaps": [d for d in expected if d not in fetched],
        "earliest": expected[0],
        "today": today,
    }


def coverage(conn: sqlite3.Connection) -> dict:
    """Everything --verify-archive reports: totals, per-year/type counts,
    detail coverage, wellness rows, date bounds."""
    total = conn.execute("SELECT COUNT(*) FROM activities").fetchone()[0]
    by_year = dict(conn.execute(
        "SELECT substr(start_time_local, 1, 4) AS y, COUNT(*) FROM activities "
        "GROUP BY y ORDER BY y").fetchall())
    by_type = dict(conn.execute(
        "SELECT COALESCE(type_key, '?'), COUNT(*) FROM activities "
        "GROUP BY type_key ORDER BY COUNT(*) DESC").fetchall())
    with_detail = conn.execute(
        "SELECT COUNT(*) FROM activities WHERE detail_json IS NOT NULL").fetchone()[0]
    wellness = conn.execute("SELECT COUNT(*) FROM daily_wellness").fetchone()[0]
    earliest, latest = conn.execute(
        "SELECT MIN(start_time_local), MAX(start_time_local) FROM activities").fetchone()
    return {
        "total": total,
        "by_year": by_year,
        "by_type": by_type,
        "with_detail": with_detail,
        "without_detail": total - with_detail,
        "wellness_rows": wellness,
        "earliest": earliest,
        "latest": latest,
    }
