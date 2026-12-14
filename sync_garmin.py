#!/usr/bin/env python3
"""
sync_garmin.py — pulls training data from Garmin Connect and writes
`garmin-data.js` (the telemetry half of the SPLITS data contract).

  garmin-data.js  ← THIS SCRIPT (FROM GARMIN telemetry — overwritten each run)
  plan-data.js    ← the AI coach (race / weekPlan / coach — never touched here)
  running-data.js → merges both into `athleteData`, which the dashboard imports

See CLAUDE_CODE_HANDOFF.md for the full data contract (§3), metric→source map
(§2), and the formulas this script computes itself (§4: CTL/ATL, Riegel).

Quick start:
    pip install -r requirements.txt        # or: pip install garminconnect python-dotenv
    cp .env.example .env                    # add GARMIN_EMAIL / GARMIN_PASSWORD
    python sync_garmin.py                   # writes garmin-data.js, then validates

Auth notes:
  • First run does a full email/password login and caches tokens to
    GARMIN_TOKENSTORE (default ./.garmin_tokens); later runs reuse the cache.
  • If your account uses MFA, set GARMIN_MFA=<code> in .env (or run this script
    in an interactive terminal so it can prompt). Tokens are valid ~1 year, so
    you only pay the MFA cost once.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import math
import os
import re
import sys
import time
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from statistics import mean

from dotenv import load_dotenv
from garminconnect import Garmin

import activity_archive
import block_lens
import coach_briefing
import coach_pass
import course_lens
import ingest_builder
import insight_metrics
import interval_lens
import plan_compliance
import shelf
import validate_data

# Windows consoles default to cp1252, which can't encode the ✓/… glyphs below.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass

HERE = Path(__file__).parent

# Where personal data lives. The container sets SPLITS_DATA_DIR=/data (the
# mounted volume); when unset, it falls back to the project dir so a plain
# `python sync_garmin.py` works unchanged. Mirrors the resolution in serve.mjs.
# (No /data auto-detect — that misfires on Windows, where "/data" is C:\data.)
DATA_DIR = Path(os.environ["SPLITS_DATA_DIR"]) if os.environ.get("SPLITS_DATA_DIR") else HERE
DATA_DIR.mkdir(parents=True, exist_ok=True)

OUTPUT_PATH = DATA_DIR / "garmin-data.js"
CACHE_DIR = DATA_DIR / ".garmin_cache"
TODAY = dt.date.today()

# How much history each section keeps (matches the dashboard's expectations).
MONTHS = 30      # vo2max / pace / cadence monthly series
WEEKS = 26       # weekly volume + ctl/atl
HEATMAP_DAYS = 365
SLEEP_NIGHTS = 14
RECENT_RUNS = 6

RUN_KEYS = ("running", "treadmill_running", "trail_running", "track_running",
            "indoor_running", "obstacle_run", "ultra_run")

# Garmin's personal-record typeIds. 1–6 are best *times* (seconds) at standard
# run distances; 7 is the longest single run (metres). The rest (cycling, steps)
# aren't running PRs, so we skip them.
PR_TIME_LABELS = {1: "oneK", 2: "oneMile", 3: "fiveK", 4: "tenK",
                  5: "half", 6: "marathon"}


# ──────────────────────────────────────────────────────────────────────────────
# small helpers
# ──────────────────────────────────────────────────────────────────────────────
def log(msg: str) -> None:
    print(msg, flush=True)


def warn(msg: str) -> None:
    print(f"  ! {msg}", file=sys.stderr, flush=True)


def safe(fn, default, label: str):
    """Run a fetch, returning `default` (and warning) if it throws — so one dead
    endpoint can't sink the whole sync."""
    try:
        return fn()
    except Exception as e:  # noqa: BLE001 — resilience is the point here
        warn(f"{label} failed ({type(e).__name__}: {e}); using fallback")
        return default


def fmt_hms(seconds: float | int | None) -> str:
    if not seconds or seconds <= 0:
        return ""
    seconds = int(round(seconds))
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"


def lead_null_ffill(series: list) -> list:
    """Forward-fill interior gaps so the charts never see one, but never invent
    history: values before the first real one stay None (a young account's
    series)."""
    out = list(series)
    last = None
    for i, v in enumerate(out):
        if v is None:
            out[i] = last
        else:
            last = v
    return out


# ──────────────────────────────────────────────────────────────────────────────
# 1. CONNECTION
# ──────────────────────────────────────────────────────────────────────────────
def connect() -> Garmin:
    load_dotenv(HERE / ".env")
    email = os.getenv("GARMIN_EMAIL")
    password = os.getenv("GARMIN_PASSWORD")
    tokenstore = os.path.expanduser(os.getenv("GARMIN_TOKENSTORE", str(DATA_DIR / ".garmin_tokens")))

    def prompt_mfa() -> str:
        code = os.getenv("GARMIN_MFA")
        if code:
            return code.strip()
        if sys.stdin and sys.stdin.isatty():
            return input("Garmin MFA code: ").strip()
        raise SystemExit(
            "MFA required but no code available.\n"
            "  → add GARMIN_MFA=<6-digit code> to .env and re-run, or\n"
            "  → run `python sync_garmin.py` directly in an interactive terminal."
        )

    garmin = Garmin(email=email, password=password, prompt_mfa=prompt_mfa)
    # login() loads cached tokens if present (no creds needed), otherwise does a
    # credential login and persists the tokens to `tokenstore` for next time.
    garmin.login(tokenstore)
    who = garmin.full_name or garmin.display_name or email or "athlete"
    log(f"✓ logged in to Garmin as {who}")
    return garmin


# ──────────────────────────────────────────────────────────────────────────────
# 2. RAW ACTIVITY PULL (one call feeds most sections) + tiny per-day cache
# ──────────────────────────────────────────────────────────────────────────────
def load_activities(client) -> list[dict]:
    """Every activity in the lookback window, newest first. The immutable HISTORY
    (older than the recent window) is cached per day so a re-sync doesn't re-pull years
    of activities; the last RECENT_REFETCH_DAYS are ALWAYS re-fetched and merged in, so a
    run added later the same day — or a batch uploaded after the watch wasn't synced for a
    while — shows up on the next sync without clearing any cache.

    A new day means a new cache key, so any longer gap re-pulls the full history on its
    first sync. A failed/empty history pull is never cached (a transient Garmin error can't
    wipe historical data for the rest of the day) and a corrupt cache is re-pulled."""
    RECENT_REFETCH_DAYS = 14
    CACHE_DIR.mkdir(exist_ok=True)
    start = (TODAY - dt.timedelta(days=31 * MONTHS + 20)).isoformat()
    recent_start = (TODAY - dt.timedelta(days=RECENT_REFETCH_DAYS)).isoformat()

    cache = CACHE_DIR / f"activities-history-{TODAY.isoformat()}.json"
    history = None
    if cache.exists():
        try:
            history = json.loads(cache.read_text(encoding="utf-8"))
            log(f"✓ activity history (cached) {cache.name}")
        except Exception:
            history = None                              # corrupt cache → re-pull
    if history is None:
        log(f"… pulling activity history {start} → {recent_start}")
        history = client.get_activities_by_date(start, recent_start) or []
        if history:                                     # never cache a failed/empty pull
            cache.write_text(json.dumps(history, ensure_ascii=False), encoding="utf-8")
        log(f"✓ {len(history)} historical activities pulled")

    log(f"… refreshing recent activities {recent_start} → {TODAY.isoformat()}")
    recent = client.get_activities_by_date(recent_start, TODAY.isoformat()) or []

    # merge newest-first, de-duped by activityId (a fresh recent copy wins over history)
    by_id = {}
    for i, a in enumerate(history + recent):
        aid = a.get("activityId")
        by_id[aid if aid is not None else f"noid-{i}"] = a
    acts = sorted(
        by_id.values(),
        key=lambda a: a.get("startTimeLocal") or a.get("startTimeGMT") or "",
        reverse=True,
    )
    log(f"✓ {len(acts)} activities ({len(recent)} in the fresh {RECENT_REFETCH_DAYS}-day window)")
    return acts


def is_run(a: dict) -> bool:
    t = (a.get("activityType") or {}).get("typeKey", "") or ""
    return any(k in t for k in ("running", "run")) and "cycling" not in t


def act_date(a: dict) -> str:
    s = a.get("startTimeLocal") or a.get("startTimeGMT") or ""
    return s[:10]


def act_km(a: dict) -> float:
    return (a.get("distance") or 0) / 1000.0


def act_dur(a: dict) -> float:
    return a.get("duration") or a.get("movingDuration") or a.get("elapsedDuration") or 0


def act_pace(a: dict) -> int:
    if "splitsPaceSecPerKm" in a:   # shelf projection: the ingest path's pace
        return a["splitsPaceSecPerKm"]
    km, dur = act_km(a), act_dur(a)
    return int(round(dur / km)) if km > 0 else 0


def act_hr(a: dict):
    hr = a.get("averageHR")
    return int(round(hr)) if hr else None


def act_cad(a: dict) -> int:
    c = a.get("averageRunningCadenceInStepsPerMinute") or a.get("averageBikingCadenceInRevPerMinute")
    return int(round(c)) if c else 0


def act_vo2(a: dict):
    return a.get("vO2MaxValue")


def _downsample(series, n=30):
    series = [v for v in series if v is not None]
    if len(series) <= n:
        return series
    step = len(series) / n
    result = [series[int(i * step)] for i in range(n)]
    result[-1] = series[-1]
    return result


def _hr_drift(hr):
    hr = [v for v in hr if v is not None]
    if len(hr) < 4:
        return 0
    half = len(hr) // 2
    first = sum(hr[:half]) / half
    second = sum(hr[half:]) / (len(hr) - half)
    return int(round(second - first))


def _split_shape(splits):
    paces = [s["pace"] for s in splits if s.get("pace")]
    if len(paces) < 3:
        return "even"
    third = max(1, len(paces) // 3)
    first = sum(paces[:third]) / third
    last = sum(paces[-third:]) / third
    if first <= 0:
        return "even"
    delta = (last - first) / first
    if delta > 0.04:
        return "positive"   # slowed (pace seconds increased)
    if delta < -0.04:
        return "negative"   # sped up
    return "even"


def _bin_splits(rows, idx):
    iD, iHR, iSpd = idx.get("sumDistance"), idx.get("directHeartRate"), idx.get("directSpeed")
    buckets = {}
    max_dist = 0.0
    for row in rows:
        m = row.get("metrics") or []
        try:
            dist = m[iD]
            hr = m[iHR] if iHR is not None else None
            spd = m[iSpd] if iSpd is not None else None
        except (TypeError, IndexError):
            continue
        if dist is None:
            continue
        if dist > max_dist:
            max_dist = dist
        buckets.setdefault(int(dist // 1000), []).append((hr, spd))
    out = []
    for km in sorted(buckets):
        hrs = [h for h, s in buckets[km] if h is not None]
        spds = [s for h, s in buckets[km] if s]
        avg_spd = sum(spds) / len(spds) if spds else 0
        out.append({
            "km": km + 1,
            "pace": int(round(1000 / avg_spd)) if avg_spd else 0,
            "hr": int(round(sum(hrs) / len(hrs))) if hrs else 0,
        })
    # Drop a trailing partial-km bucket that covers < 600 m — real GPS runs end
    # mid-kilometre, so the final bucket often spans only a sliver of distance and
    # would skew the splits sparkline and _split_shape.
    if len(out) > 1:
        last_bucket_index = sorted(buckets)[-1]
        span = max_dist - (last_bucket_index * 1000)
        if span < 600:
            out = out[:-1]
    return out


def classify(a: dict) -> str:
    """Map an activity to one of the labels the dashboard colour-codes
    ('Tempo Run' / 'Long Run' / 'Recovery'), else a neutral 'Run'."""
    name = (a.get("activityName") or "").lower()
    km = act_km(a)
    if any(w in name for w in ("tempo", "threshold", "interval", "speed", "fartlek")):
        return "Tempo Run"
    if any(w in name for w in ("long", "endurance")) or km >= 14:
        return "Long Run"
    if any(w in name for w in ("recovery", "easy", "shakeout")):
        return "Recovery"
    return "Run"


# ──────────────────────────────────────────────────────────────────────────────
# 3. FETCHERS  (each returns data already shaped to the contract, §3)
# ──────────────────────────────────────────────────────────────────────────────
def fetch_recent_runs(client, acts: list[dict], n: int = RECENT_RUNS,
                      work_floor: float | None = None) -> list[dict]:
    runs = [a for a in acts if is_run(a) and act_km(a) > 0]
    runs.sort(key=act_date, reverse=True)
    # fix-distill-parity M8: ONE archive connection for the whole loop, so
    # each run's laps and banked workout ride into the distiller and the
    # cockpit's compact summary agrees with /run/:id. The archive, lap and
    # workout steps all run before build_data (design order in main()). No
    # archive → conn stays None and the distill is stream-only, as before.
    conn = None
    try:
        conn = activity_archive.open_archive(DATA_DIR)
    except Exception:  # noqa: BLE001 — a missing archive must not sink the build
        conn = None
    try:
        out = []
        for a in runs[:n]:
            if a.get("splitsShelf"):
                # Health Connect shelf run: shown exactly as the ingest path
                # showed it, from the archive alone — no Garmin call.
                row = {
                    "date": act_date(a),
                    "type": a.get("splitsType") or classify(a),
                    "km": round(act_km(a), 2),
                    "time": fmt_hms(act_dur(a)),
                    "pace": act_pace(a),
                    "hr": act_hr(a),
                    "cad": act_cad(a) or None,   # ingest's None, not Garmin's 0
                    "vo2": None,
                }
                if a.get("splitsDetail"):
                    row["detail"] = a["splitsDetail"]
                out.append(row)
                continue
            out.append({
                "date": act_date(a),
                "type": classify(a),
                "km": round(act_km(a), 1),
                "time": fmt_hms(act_dur(a)),
                "pace": act_pace(a),
                "hr": act_hr(a) or 0,
                "cad": act_cad(a),
                "vo2": round(act_vo2(a), 1) if act_vo2(a) else None,
                "detail": fetch_run_detail(client, a, work_floor=work_floor,
                                           conn=conn),
            })
        return out
    finally:
        if conn is not None:
            conn.close()


def _fetch_raw_detail(client, aid) -> dict | None:
    """RAW `get_activity_details` payload, cache-first
    (`.garmin_cache/detail-<id>.json`). Shared by the dashboard's recent-run
    drill-down and the archive — the archive stores exactly this payload."""
    if not aid:
        return None
    CACHE_DIR.mkdir(exist_ok=True)
    cache = CACHE_DIR / f"detail-{aid}.json"
    det = None
    if cache.exists():
        det = safe(lambda: json.loads(cache.read_text(encoding="utf-8")), None, f"detail-cache {aid}")
    if not det:                      # cache miss OR corrupt cache
        det = safe(lambda: client.get_activity_details(aid, maxchart=2000, maxpoly=0),
                   None, f"detail {aid}")
        if det:
            cache.write_text(json.dumps(det, ensure_ascii=False), encoding="utf-8")
    return det


def _fetch_raw_laps(client, aid) -> list | None:
    """RAW lap DTOs for one activity, cache-first (`.garmin_cache/laps-<id>.json`).
    Garmin returns {'lapDTOs': [...]}; we bank the list itself — the envelope
    carries nothing the lens needs.

    The cache is written only after confirming a NON-EMPTY lap list (M1): a
    cached `{"lapDTOs": []}` envelope is truthy, so it used to count as
    fetched forever and could starve `runs_missing_laps`' bounded queue
    behind it. An empty reply now leaves no cache entry and the run is simply
    asked again on a later sync."""
    if not aid:
        return None
    CACHE_DIR.mkdir(exist_ok=True)
    cache = CACHE_DIR / f"laps-{aid}.json"
    doc = None
    if cache.exists():
        doc = safe(lambda: json.loads(cache.read_text(encoding="utf-8")),
                   None, f"laps-cache {aid}")
    if not doc:
        doc = safe(lambda: client.get_activity_splits(aid), None, f"laps {aid}")
        laps = (doc.get("lapDTOs") if isinstance(doc, dict) else doc) if doc else None
        if laps:
            cache.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    if not doc:
        return None
    return doc.get("lapDTOs") if isinstance(doc, dict) else doc


def fetch_run_detail(client, activity, work_floor: float | None = None,
                     conn=None) -> dict | None:
    """Per-run drill-down detail (splits, HR-drift, zones, temp, TE). Cached per
    activity id so re-syncs only fetch genuinely new runs.

    `conn` (fix-distill-parity M8) is an optional archive connection; when
    given, the run's banked laps and workout definition ride into the
    distiller so the compact summary matches the full document."""
    aid = activity.get("activityId")
    det = _fetch_raw_detail(client, aid)
    laps = workout = None
    if conn is not None:
        laps = safe(lambda: activity_archive.laps_payload(conn, aid),
                    None, f"laps lookup {aid}")
        wid = activity.get("workoutId")
        if wid:
            workout = safe(lambda: activity_archive.workout_payload(conn, wid),
                           None, f"workout lookup {aid}")
    return distill_run_detail(det, activity, laps=laps, workout=workout,
                              work_floor=work_floor)


_RESTING_HR_RE = re.compile(r"\d+(?:\.\d+)?")
_resting_hr_warned: set[str] = set()


def athlete_resting_hr() -> int | None:
    """ATHLETE_RESTING_HR in whole bpm: an integer or a decimal string (rounded
    half up). Empty or unset is None, the %max model. Anything else warns once
    and reads as unset, so a typo costs the Karvonen zones, not the readers."""
    raw = (os.getenv("ATHLETE_RESTING_HR") or "").strip()
    if not raw:
        return None
    if _RESTING_HR_RE.fullmatch(raw):
        return int(Decimal(raw).to_integral_value(rounding=ROUND_HALF_UP))
    if raw not in _resting_hr_warned:
        _resting_hr_warned.add(raw)
        warn(f"ATHLETE_RESTING_HR={raw!r} is not a resting HR in bpm; "
             "ignoring it, so zones fall back to %max")
    return None


def athlete_zone_bounds(max_hr: int | None = None) -> list[int]:
    """This athlete's six HR-zone edges: Karvonen (heart-rate reserve) when
    ATHLETE_RESTING_HR is pinned, plain %max otherwise (Felix, unchanged).
    `max_hr` overrides ATHLETE_MAX_HR for callers that were handed one. Every
    zone reader (distiller, intervals, zone card) comes through here."""
    if max_hr is None:
        max_hr = int(os.getenv("ATHLETE_MAX_HR") or "197")
    return interval_lens.zone_bounds(int(max_hr), athlete_resting_hr())


def distill_run_detail(det: dict | None, activity: dict,
                       laps: list | None = None,
                       workout: dict | None = None,
                       work_floor: float | None = None) -> dict | None:
    """Distill a RAW `get_activity_details` payload + its raw activity summary
    into the recent-run `detail` contract of garmin-data.js. Pure over its
    inputs — one distiller, two callers: fetch_run_detail (fresh from the API)
    and the archive's distillation pass (stored payloads, no network).

    `laps` and `workout` (fix-distill-parity M8): the compact `intervals`
    summary must be the SAME reading as the run's full document — same
    source, shape, label, confidence — so the distiller is given the device
    laps and the banked workout definition when the caller has them. Before
    this, the compact was stream-only even for lap-sourced runs, and the
    cockpit quietly disagreed with /run/:id.

    `work_floor` (add-interval-lens Task 11) is this athlete's own interval
    calibration floor, banked by `derive_intervals` in `archive_meta` and
    threaded down by both callers (`_interval_floor_from_archive` /
    `_stored_interval_floor`) — never recomputed here, so this distiller
    stays pure over its own arguments."""
    if not det:
        return None

    idx = {d.get("key"): d.get("metricsIndex") for d in (det.get("metricDescriptors") or [])}
    rows = det.get("activityDetailMetrics") or []
    splits = _bin_splits(rows, idx)

    iHR = idx.get("directHeartRate")
    hr_all = []
    for row in rows:
        m = row.get("metrics") or []
        if iHR is not None and iHR < len(m) and m[iHR] is not None:
            hr_all.append(m[iHR])

    zone_min = [math.ceil((activity.get(f"hrTimeInZone_{k}") or 0) / 60) for k in range(1, 6)]
    temp = activity.get("maxTemperature")
    if temp is None:
        temp = activity.get("minTemperature")
    load = activity.get("activityTrainingLoad")
    elev = activity.get("elevationGain")

    streams = distill_run_streams(det)
    bounds = athlete_zone_bounds()
    intervals = interval_lens.compact(
        interval_lens.build_document(streams, activity, laps, workout,
                                     bounds=bounds, floor=work_floor))

    return {
        "splits": splits,
        "hrSeries": [int(round(v)) for v in _downsample(hr_all, 30)],
        "driftBpm": _hr_drift(hr_all),
        "zoneMin": zone_min,
        "tempC": int(round(temp)) if temp is not None else None,
        "te": activity.get("aerobicTrainingEffect"),
        "load": round(load) if load else None,
        "elevGain": round(elev) if elev else None,
        "splitShape": _split_shape(splits),
        "intervals": intervals,
    }


# Columns the stream distiller keeps, with the precision each metric actually
# carries (run-detail design D1). Everything else in the raw payload is
# derivable and deliberately dropped:
#   directTimestamp          — t plus the activity's start time
#   directRunCadence         — SINGLE-SIDE strides/min despite a descriptor
#                              claiming stepsPerMinute (79.8 where the promoted
#                              avg_cadence reads 160.3); directDoubleCadence is
#                              the true steps/min — see insight_metrics.
#                              read_stream's quirk note
#   directFractionalCadence  — folded into directDoubleCadence
#   sumElapsedDuration / sumMovingDuration — sumDuration is the shared axis
#   sumAccumulatedPower      — the integral of directPower
#   directVerticalSpeed      — the derivative of directElevation
_STREAM_COLUMNS = (
    ("t",    "sumDuration",                0),
    ("d",    "sumDistance",                0),
    ("hr",   "directHeartRate",            0),
    ("v",    "directSpeed",                2),
    ("gap",  "directGradeAdjustedSpeed",   2),
    ("cad",  "directDoubleCadence",        0),
    ("elev", "directElevation",            1),
    ("pwr",  "directPower",                0),
    ("lat",  "directLatitude",             5),
    ("lon",  "directLongitude",            5),
    ("pc",   "directPerformanceCondition", 0),
)


def distill_run_streams(det: dict | None) -> dict | None:
    """Reshape a RAW `get_activity_details` payload into rounded columnar
    streams (run-detail design D1): one array per metric, sample-aligned,
    nulls preserved as nulls, at full stored resolution. Pure over its input —
    no network, no clock. The GPS track lives in lat/lon: the sync fetches
    `maxpoly=0`, so `geoPolylineDTO.polyline` is always empty and the stream
    columns are the only (and complete) source of the route."""
    if not det:
        return None
    idx = {d.get("key"): d.get("metricsIndex") for d in (det.get("metricDescriptors") or [])}
    rows = det.get("activityDetailMetrics") or []
    if not rows:
        return None
    out = {}
    for key, source, digits in _STREAM_COLUMNS:
        i = idx.get(source)
        if i is None:
            continue                       # metric absent from this payload
        col = []
        for row in rows:
            m = row.get("metrics") or []
            val = m[i] if i < len(m) else None
            if val is None:
                col.append(None)
            elif digits == 0:
                col.append(int(round(val)))
            else:
                col.append(round(val, digits))
        if any(v is not None for v in col):
            out[key] = col
    if "t" not in out or "d" not in out:
        return None                        # not a stream payload worth serving
    return out


# A session's columns (activity-detail design): the run set plus what gym,
# bike, swim and wellness sensors record. A session's vertical speed is kept —
# on a stair stepper it is the workout, not a derivative nobody reads.
_SESSION_STREAM_COLUMNS = _STREAM_COLUMNS + (
    ("kcal",   "directCaloriesBurnRate", 1),
    ("bb",     "directBodyBattery",      0),
    ("resp",   "directRespirationRate",  1),
    ("stress", "directCurrentStress",    0),
    ("temp",   "directAirTemperature",   1),
    ("res",    "directResistance",       0),
    ("bcad",   "directBikeCadence",      0),
    ("scad",   "directSwimCadence",      0),
    ("vs",     "directVerticalSpeed",    2),
)
# Dropped for the reasons the _STREAM_COLUMNS note gives; `sum*` axes too.
# Every other key the payload carries lands in `extra` under its Garmin name:
# the page exists to show what the watch recorded, known or not.
_SESSION_STREAM_DROPS = {"directTimestamp", "directRunCadence", "directFractionalCadence"}


def distill_session_streams(det: dict | None) -> dict | None:
    """distill_run_streams for everything that is not a run: the wider column
    set, unknown metrics passed through in `extra` (ints kept, floats to 2 dp),
    and only `t` required — a strength session has no distance axis."""
    if not det:
        return None
    idx = {d.get("key"): d.get("metricsIndex") for d in (det.get("metricDescriptors") or [])}
    rows = det.get("activityDetailMetrics") or []
    if not rows:
        return None

    def column(i: int, digits: int | None) -> list | None:
        col = []
        for row in rows:
            m = row.get("metrics") or []
            val = m[i] if i < len(m) else None
            if isinstance(val, bool) or not isinstance(val, (int, float)):
                col.append(None)
            elif digits == 0:
                col.append(int(round(val)))
            elif digits is None:
                col.append(val if isinstance(val, int) else round(val, 2))
            else:
                col.append(round(val, digits))
        return col if any(v is not None for v in col) else None

    out = {}
    for key, source, digits in _SESSION_STREAM_COLUMNS:
        i = idx.get(source)
        col = column(i, digits) if i is not None else None
        if col:
            out[key] = col
    if "t" not in out:
        return None
    known = {source for _, source, _ in _SESSION_STREAM_COLUMNS}
    extra = {}
    for source, i in idx.items():
        if (not source or i is None or source in known
                or source in _SESSION_STREAM_DROPS or source.startswith("sum")):
            continue
        col = column(i, None)
        if col:
            extra[source] = col
    if extra:
        out["extra"] = extra
    return out


def fetch_heatmap(acts: list[dict]) -> list[float]:
    by_day: dict[str, float] = {}
    for a in acts:
        if is_run(a):
            d = act_date(a)
            if d:
                by_day[d] = by_day.get(d, 0.0) + act_km(a)
    out = []
    for i in range(HEATMAP_DAYS):
        d = (TODAY - dt.timedelta(days=HEATMAP_DAYS - 1 - i)).isoformat()
        out.append(round(by_day.get(d, 0.0), 1))
    return out  # index 364 == today


MIN_SESSION_S = 300   # a 1-minute "strength" start is not a session


# the `other` whitelist; swims match by substring in session_kind
OTHER_TYPES = {"hiking", "multi_sport", "elliptical", "indoor_rowing", "stair_climbing"}


def session_kind(type_key: str | None) -> str | None:
    """Garmin type_key → the cockpit's other-sport kind. Strength and bike are
    compliance's own classification, so the plan's ticks and the grid never
    disagree; `other` is a whitelist so a new odd Garmin type stays out."""
    kind = plan_compliance.kind_for_type(type_key)
    if kind in ("strength", "cross"):
        return kind
    if kind == "run":
        return None
    t = (type_key or "").lower()
    if t in OTHER_TYPES or "swimming" in t:
        return "other"
    return None


def fetch_other_sessions(acts: list[dict]) -> list[dict]:
    """Every non-run session of at least MIN_SESSION_S in the heatmap's
    window, oldest first. A multisport leg (it carries a parentId) is skipped:
    its parent already counts the minutes."""
    first = (TODAY - dt.timedelta(days=HEATMAP_DAYS - 1)).isoformat()
    last = TODAY.isoformat()
    out = []
    for a in sorted(acts, key=lambda a: a.get("startTimeLocal") or ""):
        if a.get("parentId"):
            continue
        kind = session_kind((a.get("activityType") or {}).get("typeKey"))
        d = act_date(a)
        if kind is None or not (first <= d <= last) or act_dur(a) < MIN_SESSION_S:
            continue
        entry = {"date": d, "kind": kind,
                 "type": (a.get("activityType") or {}).get("typeKey"),
                 "min": int(round(act_dur(a) / 60)), "hr": act_hr(a)}
        aid = a.get("activityId")
        # the cockpit links the session to /activity/:id — Garmin sessions
        # only: a Health Connect shelf row has no session document
        if (isinstance(aid, int) and not isinstance(aid, bool) and aid > 0
                and not a.get("splitsShelf")):
            entry["id"] = aid
        out.append(entry)
    return out


def fetch_weekly(acts: list[dict], weeks: int = WEEKS) -> tuple[list[float], list[int]]:
    monday = TODAY - dt.timedelta(days=TODAY.weekday())
    starts = [monday - dt.timedelta(weeks=(weeks - 1 - i)) for i in range(weeks)]
    km = [0.0] * weeks
    runs = [0] * weeks
    for a in acts:
        if not is_run(a) or not act_date(a):
            continue
        d = dt.date.fromisoformat(act_date(a))
        for i, ws in enumerate(starts):
            if ws <= d < ws + dt.timedelta(days=7):
                km[i] += act_km(a)
                runs[i] += 1
                break
    return [round(x, 1) for x in km], runs


def month_keys(months: int) -> list[str]:
    keys, y, m = [], TODAY.year, TODAY.month
    for _ in range(months):
        keys.append(f"{y:04d}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    keys.reverse()  # oldest → newest
    return keys


def fetch_monthly(client, acts: list[dict], months: int = MONTHS) -> dict:
    keys = month_keys(months)
    runs = [a for a in acts if is_run(a) and act_date(a)]
    first_run = min((act_date(a)[:7] for a in runs), default=None)
    # a young account's series starts at its first run, not 30 months back
    if first_run is None:
        keys = keys[-1:]
    else:
        keys = [k for k in keys if k >= first_run]
    # VO2max lookups only make sense once Garmin has known the account
    first_garmin = min((act_date(a)[:7] for a in runs if not a.get("splitsShelf")), default=None)
    pace_acc = {k: [] for k in keys}
    cad_acc = {k: [] for k in keys}
    vo2_acc = {k: [] for k in keys}
    for a in acts:
        if not is_run(a):
            continue
        k = act_date(a)[:7]
        if k not in pace_acc:
            continue
        if act_pace(a):
            pace_acc[k].append(act_pace(a))
        if act_cad(a):
            cad_acc[k].append(act_cad(a))
        if act_vo2(a):
            vo2_acc[k].append(act_vo2(a))

    pace = lead_null_ffill([round(mean(pace_acc[k])) if pace_acc[k] else None for k in keys])
    cad = lead_null_ffill([round(mean(cad_acc[k])) if cad_acc[k] else None for k in keys])
    vo2 = [round(mean(vo2_acc[k]), 1) if vo2_acc[k] else None for k in keys]

    # vo2 often isn't on every activity — backfill the gaps from get_max_metrics
    # at each month end (cheap, ~once per missing month), but never for a month
    # before the account's first Garmin run.
    if any(v is None for v in vo2):
        for i, k in enumerate(keys):
            if vo2[i] is not None or first_garmin is None or k < first_garmin:
                continue
            cdate = _month_end(k)
            v = safe(lambda: _parse_vo2(client.get_max_metrics(cdate)), None, f"get_max_metrics {k}")
            vo2[i] = round(v, 1) if v else None
    vo2 = lead_null_ffill(vo2)

    return {"vo2maxStartMonth": keys[0], "vo2max": vo2, "paceSecPerKm": pace, "cadenceSpm": cad}


def _month_end(key: str) -> str:
    y, m = (int(x) for x in key.split("-"))
    nxt = dt.date(y + (m == 12), (m % 12) + 1, 1)
    return min(nxt - dt.timedelta(days=1), TODAY).isoformat()


def _parse_vo2(metrics) -> float | None:
    if isinstance(metrics, list):
        metrics = metrics[0] if metrics else {}
    g = (metrics or {}).get("generic") or {}
    return g.get("vo2MaxPreciseValue") or g.get("vo2MaxValue")


def compute_fitness_fatigue(acts: list[dict], max_hr: int, weeks: int = WEEKS) -> tuple[list[float], list[float]]:
    """Daily TSS → EWMA(42) fitness (CTL) and EWMA(7) fatigue (ATL), sampled
    weekly. TSS ≈ duration_hr × IF² × 100 with IF from avg-HR fraction (§4)."""
    start = TODAY - dt.timedelta(days=weeks * 7 + 42)  # 42d warm-up for the EWMA
    tss: dict[dt.date, float] = {}
    for a in acts:
        if not is_run(a) or not act_date(a):
            continue
        d = dt.date.fromisoformat(act_date(a))
        if d < start:
            continue
        dur_hr = act_dur(a) / 3600.0
        avg = a.get("averageHR")
        intensity = max(0.4, min(1.05, avg / max_hr)) if (avg and max_hr) else 0.70
        tss[d] = tss.get(d, 0.0) + dur_hr * intensity * intensity * 100

    ctl = atl = 0.0
    ctl_at: dict[dt.date, float] = {}
    atl_at: dict[dt.date, float] = {}
    day = start
    while day <= TODAY:
        t = tss.get(day, 0.0)
        ctl += (t - ctl) / 42
        atl += (t - atl) / 7
        ctl_at[day], atl_at[day] = ctl, atl
        day += dt.timedelta(days=1)

    monday = TODAY - dt.timedelta(days=TODAY.weekday())
    ctl_w, atl_w = [], []
    for i in range(weeks):
        end = min(monday - dt.timedelta(weeks=(weeks - 1 - i)) + dt.timedelta(days=6), TODAY)
        ctl_w.append(round(ctl_at.get(end, ctl), 1))
        atl_w.append(round(atl_at.get(end, atl), 1))
    return ctl_w, atl_w


# The archive owns the column list; this is the projection that fills it. One
# source of truth, pinned by a test — the two can never drift apart.
WELLNESS_COLUMNS = activity_archive.WELLNESS_PROMOTED_COLUMNS


def promote_wellness(sleep: dict | None, hrv: dict | None) -> dict:
    """Project one night's raw sleep + HRV payloads onto the promoted columns.
    Pure over its inputs: no clock, no network, nothing mutated.

    Absent is None, never 0 — a night the watch sat on the nightstand and a night
    of zero sleep are different facts. Columns are independently nullable: a
    payload can carry no sleep at all while HRV's rolling weeklyAvg and balanced
    range remain populated.

    `resting_hr` can be None even though the sleep payload exists (Garmin returns
    a hollow four-key payload for an unworn night), which is why the caller falls
    back to get_rhr_day on a null VALUE rather than on a missing payload.

    Shape drifts across eras — the 2024 sleep payload has 7 top-level keys, the
    2026 one has 18 — so every read is a tolerant .get() chain. See the fixtures
    in fixtures/wellness/ and their README.
    """
    sleep = sleep or {}
    hrv = hrv or {}
    dto = sleep.get("dailySleepDTO") or {}
    scores = dto.get("sleepScores") or {}
    summary = hrv.get("hrvSummary") or {}
    baseline = summary.get("baseline") or {}   # object, not a pair: {lowUpper, balancedLow, balancedUpper, markerValue}
    secs = dto.get("sleepTimeSeconds")
    return {
        # v1 columns, still populated so nothing downstream has to change
        "hrv": summary.get("lastNightAvg"),
        "sleep_hours": round(secs / 3600, 1) if secs else None,
        "sleep_seconds": secs,
        "deep_seconds": dto.get("deepSleepSeconds"),
        "rem_seconds": dto.get("remSleepSeconds"),
        "light_seconds": dto.get("lightSleepSeconds"),
        "awake_seconds": dto.get("awakeSleepSeconds"),
        "sleep_score": (scores.get("overall") or {}).get("value"),
        "respiration_avg": dto.get("averageRespirationValue"),
        "body_battery_change": sleep.get("bodyBatteryChange"),
        "resting_hr": sleep.get("restingHeartRate"),
        "hrv_last_night": summary.get("lastNightAvg"),
        "hrv_weekly_avg": summary.get("weeklyAvg"),
        "hrv_balanced_low": baseline.get("balancedLow"),
        "hrv_balanced_upper": baseline.get("balancedUpper"),
        "hrv_status": summary.get("status"),
    }


BACKFILL_DELAY_S = 0.4   # ~1,600 calls at this pace is roughly 11 minutes


def _now_iso() -> str:
    return dt.datetime.now().astimezone().isoformat(timespec="seconds")


def _date_span(earliest: str, today: str):
    """ISO dates from `earliest` to `today` inclusive, ascending."""
    a, b = dt.date.fromisoformat(earliest), dt.date.fromisoformat(today)
    while a <= b:
        yield a.isoformat()
        a += dt.timedelta(days=1)


def fetch_wellness_day(client, date: str):
    """One night's raw payloads + their promoted projection.

    Returns `(sleep, hrv, values, complete)`. `complete` is True only when both
    Garmin calls answered — a raised call yields None and leaves the date
    unmarked so a later run retries it. Garmin answers every date with a
    document, however empty, so an empty dict means "the watch recorded nothing"
    and is a perfectly complete fetch.

    Resting HR comes from the sleep payload, and the fallback fires on a **null
    value**, not on a missing payload: an unworn night returns a hollow
    four-key sleep document whose `restingHeartRate` is null, while
    `get_rhr_day` for that same date still answers.
    """
    sleep = safe(lambda: client.get_sleep_data(date), None, f"get_sleep_data {date}")
    hrv = safe(lambda: client.get_hrv_data(date), None, f"get_hrv_data {date}")
    values = promote_wellness(sleep, hrv)
    if values["resting_hr"] is None:
        rhr = safe(lambda: _parse_rhr(client.get_rhr_day(date)), None, f"get_rhr_day {date}")
        values["resting_hr"] = int(rhr) if rhr else None
    return sleep, hrv, values, (sleep is not None and hrv is not None)


def backfill_wellness(conn, client, earliest: str, today: str,
                      since: str | None = None, delay: float = BACKFILL_DELAY_S) -> dict:
    """Bank every night's raw sleep + HRV payload from `earliest` to `today`.
    `earliest` is the archive's first Garmin day
    (`activity_archive.earliest_garmin_activity_date`), the same window
    `wellness_coverage` checks, so the completion marker below means what the
    verify gate assumes.

    Resumable by construction: the archive is the cursor. A date already carrying
    `fetched_at` is skipped, so an interrupted run resumes where it stopped and a
    complete run makes no requests at all. Newest-first, so an interrupted
    backfill leaves the most useful history present.
    """
    start = max(earliest, since) if since else earliest
    dates = list(_date_span(start, today))
    already = {r[0] for r in conn.execute(
        "SELECT date FROM daily_wellness WHERE fetched_at IS NOT NULL")}
    todo = [d for d in reversed(dates) if d not in already]

    stats = {"fetched": 0, "skipped": len(dates) - len(todo), "failed": 0}
    for i, date in enumerate(todo):
        sleep, hrv, values, complete = fetch_wellness_day(client, date)
        if not complete:
            stats["failed"] += 1          # no fetched_at → the next run retries it
            continue
        activity_archive.upsert_wellness(
            conn, date, values, sleep_raw=sleep, hrv_raw=hrv, fetched_at=_now_iso())
        stats["fetched"] += 1
        if delay and i < len(todo) - 1:
            time.sleep(delay)
        if stats["fetched"] % 50 == 0:
            log(f"  wellness backfill: {stats['fetched']}/{len(todo)} banked")

    # The marker claims coverage of the WHOLE span, so a --since run cannot set it.
    remaining = [d for d in _date_span(earliest, today)
                 if d not in already and d not in
                 {r[0] for r in conn.execute(
                     "SELECT date FROM daily_wellness WHERE fetched_at IS NOT NULL")}]
    if not remaining:
        activity_archive.set_meta(conn, "wellness_backfill_completed_at", _now_iso())
    return stats


def fetch_sleep(client, nights: int = SLEEP_NIGHTS, raw_out: list | None = None) -> list[dict]:
    # Window ENDS on TODAY, so the most recent slot is last night. Garmin only
    # finalises last night's sleep once you wake, so the sync must run after
    # wake-up (SYNC_AT in the compose) or that slot comes back empty — see the
    # non-zero fallback in fetch_readiness.
    #
    # `raw_out` collects (date, payload) for the archive: these payloads are
    # fetched either way, and throwing them away is what capped wellness history
    # at fourteen nights forever. The history.sleep contract is unchanged.
    out = []
    for i in range(nights):
        d = (TODAY - dt.timedelta(days=nights - 1 - i)).isoformat()
        rec = safe(lambda: client.get_sleep_data(d), {}, f"get_sleep_data {d}") or {}
        if raw_out is not None:
            raw_out.append((d, rec))
        dto = rec.get("dailySleepDTO") or {}
        secs = dto.get("sleepTimeSeconds") or 0
        deep = dto.get("deepSleepSeconds") or 0
        hrv = (rec.get("avgOvernightHrv")
               or (rec.get("hrvSummary") or {}).get("lastNightAvg")
               or dto.get("avgOvernightHrv") or 0)
        out.append({
            "hours": round(secs / 3600, 1) if secs else 0.0,
            "hrv": int(round(hrv)) if hrv else 0,
            "deepPct": round(deep / secs * 100) if secs else 0,
        })
    return out


def _latest_weight_g(client) -> float:
    """Latest weigh-in from the body-composition log, in grams. The daily
    summary only carries weight on days with a fresh weigh-in, so on any
    other day it reads 0 — scan two years back and take the newest entry
    (weigh-ins can be months apart; 2026-02-08 was the latest as of Aug)."""
    start = (TODAY - dt.timedelta(days=730)).isoformat()
    doc = safe(lambda: client.get_body_composition(start, TODAY.isoformat()),
               {}, "get_body_composition") or {}
    entries = [e for e in (doc.get("dateWeightList") or []) if e.get("weight")]
    if not entries:
        return 0
    entries.sort(key=lambda e: e.get("date") or 0)
    return entries[-1]["weight"]


def fetch_profile(client, vo2_current: float | None) -> dict:
    today = TODAY.isoformat()
    summary = safe(lambda: client.get_user_summary(today), {}, "get_user_summary") or {}
    rhr_doc = safe(lambda: client.get_rhr_day(today), {}, "get_rhr_day") or {}
    rhr = _parse_rhr(rhr_doc) or summary.get("restingHeartRate")
    weight_g = summary.get("weight") or _latest_weight_g(client) or 0
    prof = {
        "name": os.getenv("ATHLETE_NAME", client.full_name.split(" ")[0] if client.full_name else "Athlete"),
        "age": int(os.getenv("ATHLETE_AGE", "31")),
        # Unknown means the key is omitted (the ingest path's convention) —
        # never another athlete's number. The spreads keep Felix's key order.
        **({"restingHR": int(rhr)} if rhr else {}),
        "maxHR": int(os.getenv("ATHLETE_MAX_HR", "197")),
        **({"weightKg": round(weight_g / 1000.0, 1)} if weight_g else {}),
    }
    if vo2_current:
        prof["vo2maxCurrent"] = round(vo2_current, 1)
    return prof


def _parse_rhr(doc: dict):
    if not isinstance(doc, dict):
        return None
    vals = doc.get("allMetrics", {}).get("metricsMap", {}).get("WELLNESS_RESTING_HEART_RATE")
    if isinstance(vals, list) and vals:
        return vals[-1].get("value")
    return doc.get("restingHeartRate")


def fetch_readiness(client, sleep: list[dict], max_hr: int) -> dict | None:
    today = TODAY.isoformat()
    tr_list = safe(lambda: client.get_training_readiness(today), [], "get_training_readiness") or []
    tr = tr_list[0] if isinstance(tr_list, list) and tr_list else (tr_list if isinstance(tr_list, dict) else {})

    # Most recent night that actually has sleep logged: if the sync still runs
    # before Garmin finalises last night, use the latest real night rather than
    # reporting 0 h — readiness must reflect true rest, not sync timing.
    last = next((s for s in reversed(sleep) if s.get("hours")), {})
    hrv = last.get("hrv") or 0
    sleep_h = last.get("hours") or 0.0
    rhr = safe(lambda: _parse_rhr(client.get_rhr_day(today)), None, "rhr(readiness)") or None

    status_doc = safe(lambda: client.get_training_status(today), {}, "get_training_status") or {}
    load = _parse_acute_load(status_doc)

    score = tr.get("score")
    if not score and not last:
        # No Garmin score and no night with sleep or HRV: a computed "readiness"
        # would be the neutral 0.6 blend of nothing. Omit the card instead.
        return None
    if not score:
        score = _compute_readiness(hrv, rhr, sleep_h)
    level = tr.get("level")
    # a calibrating watch sends the string "NONE": no level, not a label
    if not isinstance(level, str) or level.upper() == "NONE":
        level = None
    status = level or _readiness_label(score)
    return {
        "score": int(round(score)),
        "status": str(status).title()[:16],
        # Garmin's own level, or None while the watch calibrates. The status
        # falls back to a score label then, and "Low" is both a level and a
        # label, so the cockpit's ready-for bracket reads this field only.
        "level": str(level).title()[:16] if level else None,
        "hrv": int(hrv),
        **({"restingHR": int(rhr)} if rhr else {}),
        "sleepHours": round(sleep_h, 1),
        "trainingLoad": int(load) if load else 0,
        "loadStatus": _load_label(status_doc),
    }


def _parse_acute_load(doc: dict):
    try:
        latest = doc.get("mostRecentTrainingStatus", {}).get("latestTrainingStatusData", {})
        for v in latest.values():
            if isinstance(v, dict) and v.get("acuteTrainingLoadDTO"):
                return v["acuteTrainingLoadDTO"].get("acwrPercent") or v["acuteTrainingLoadDTO"].get("dailyAcuteChronicWorkloadRatio")
    except Exception:  # noqa: BLE001
        pass
    return doc.get("acuteTrainingLoad") if isinstance(doc, dict) else None


def _load_label(doc: dict) -> str:
    try:
        latest = doc.get("mostRecentTrainingStatus", {}).get("latestTrainingStatusData", {})
        for v in latest.values():
            fb = (v or {}).get("trainingStatusFeedbackPhrase")
            if fb:
                return str(fb).split("_")[0].title()
    except Exception:  # noqa: BLE001
        pass
    return ""


def _compute_readiness(hrv, rhr, sleep_h) -> float:
    # Blend normalized HRV (↑good), resting HR (↓good) and sleep into 0-100 (§4).
    hrv_s = max(0.0, min(1.0, (hrv - 30) / 60)) if hrv else 0.6
    rhr_s = max(0.0, min(1.0, (60 - rhr) / 25)) if rhr else 0.6
    slp_s = max(0.0, min(1.0, sleep_h / 8.0)) if sleep_h else 0.6
    return round((0.45 * hrv_s + 0.30 * rhr_s + 0.25 * slp_s) * 100)


def _readiness_label(score) -> str:
    return "Primed" if score >= 75 else "Ready" if score >= 55 else "Strained" if score >= 35 else "Low"


def fetch_hr_zones_this_week(client, acts: list[dict], max_hr: int) -> list[dict]:
    monday = TODAY - dt.timedelta(days=TODAY.weekday())
    secs = [0.0] * 5
    newest = None                   # (start, activityId) of the week's newest watch run
    rows_by_id: dict = {}           # per-activity zone rows we already asked for
    for a in acts:
        if a.get("splitsShelf"):
            continue            # no zone seconds on the shelf, and no Garmin id to ask
        if not is_run(a) or not act_date(a):
            continue
        if dt.date.fromisoformat(act_date(a)) < monday:
            continue
        key = (str(a.get("startTimeLocal") or act_date(a)), a.get("activityId"))
        if newest is None or key > newest:
            newest = key
        # zone seconds can live on the summary; else ask per-activity.
        got = False
        for z in range(1, 6):
            v = a.get(f"hrTimeInZone_{z}")
            if v:
                secs[z - 1] += v
                got = True
        if not got:
            aid = a.get("activityId")
            tz = safe(lambda: client.get_activity_hr_in_timezones(str(aid)), [], f"hr_zones {aid}") or []
            rows_by_id[aid] = tz
            for row in tz:
                z = row.get("zoneNumber")
                if z and 1 <= z <= 5:
                    secs[z - 1] += row.get("secsInZone", 0)

    # Edges: the watch's own zone boundaries, read from the newest run of the
    # week (one extra call at most; none when that run's rows are in hand).
    edges = None
    if newest is not None:
        eid = newest[1]
        if eid not in rows_by_id:
            rows_by_id[eid] = safe(lambda: client.get_activity_hr_in_timezones(str(eid)),
                                   [], f"hr_zone edges {eid}") or []
        low = {}
        for row in rows_by_id[eid]:
            z, lo = row.get("zoneNumber"), row.get("zoneLowBoundary")
            if z and 1 <= z <= 5 and lo is not None:
                low[z] = int(round(lo))
        if len(low) == 5:
            edges = [low[z] for z in range(1, 6)] + [int(max_hr)]
    bounds = edges or athlete_zone_bounds(max_hr)

    labels = ["Recovery", "Endurance", "Tempo", "Threshold", "VO2 max"]
    return [
        {"z": z + 1, "label": labels[z], "min": int(round(secs[z] / 60)),
         "lo": bounds[z], "hi": bounds[z + 1]}
        for z in range(5)
    ]


def fetch_personal_bests(client) -> dict:
    """Lifetime running PRs from Garmin (best time at each standard distance,
    plus the longest single run). Time values arrive in seconds; the longest run
    in metres. This is real PB data — the plan's `race.pb` is set from it."""
    prs = safe(lambda: client.get_personal_record(), [], "get_personal_record") or []
    out: dict[str, object] = {}
    for pr in prs:
        if not isinstance(pr, dict):
            continue
        tid, val = pr.get("typeId"), pr.get("value")
        if not val:
            continue
        date = (pr.get("activityStartDateTimeLocalFormatted")
                or pr.get("prStartTimeGmtFormatted") or "")[:10]
        if tid in PR_TIME_LABELS:
            out[PR_TIME_LABELS[tid]] = {"time": fmt_hms(val), "date": date}
        elif tid == 7:
            out["longestRunKm"] = round(val / 1000.0, 1)
    return out


def fetch_raw_predictions(client) -> dict:
    """The raw race-predictor document, fetched once and shared by the
    telemetry block AND the archive's predictor banking (zero extra calls,
    design D7)."""
    doc = safe(lambda: client.get_race_predictions(), {}, "get_race_predictions") or {}
    if isinstance(doc, list):
        doc = doc[-1] if doc else {}
    return doc


def _plan_goal_time() -> str | None:
    """The plan's `race.goalTime` (as `ingest_builder` reads it), or None when
    the plan is absent, unreadable or names no goal."""
    loaded = safe(lambda: plan_compliance.load_plan(DATA_DIR / "plan-data.js"),
                  None, "plan goal")
    plan = loaded[1] if loaded else None
    goal = ((plan or {}).get("race") or {}).get("goalTime")
    return goal if isinstance(goal, str) and goal else None


def fetch_predictions(pred_doc: dict, planned_goal: str | None) -> dict:
    return {
        "fiveK": fmt_hms(pred_doc.get("time5K")),
        "tenK": fmt_hms(pred_doc.get("time10K")),
        "halfNow": fmt_hms(pred_doc.get("timeHalfMarathon")),
        **({"halfGoal": planned_goal} if planned_goal else {}),  # unknown → omitted
        "trend": "",  # filled from the insights trajectory when available
    }


# ──────────────────────────────────────────────────────────────────────────────
# 4. ASSEMBLE + WRITE
# ──────────────────────────────────────────────────────────────────────────────
def build_data(client, acts: list[dict], pred_doc: dict | None = None,
               sleep_raw_out: list | None = None,
               shelf_acts: list[dict] | None = None) -> dict:
    # `shelf_acts` (spec D4): the Health Connect shelf's Garmin-shaped
    # projection. Every history aggregate counts it; None/[] changes nothing.
    acts = acts + (shelf_acts or [])
    # `sleep_raw_out`, when supplied, collects the raw sleep payloads fetch_sleep
    # pulls anyway, so wellness_step can bank them without a second round-trip.
    max_hr = int(os.getenv("ATHLETE_MAX_HR", "197"))
    # This athlete's interval calibration floor (Task 7b), as `intervals_step`
    # just banked it — read fresh, never recomputed here (design order in
    # `main()`: archive, intervals, THEN build_data). Without this,
    # recentRuns[].detail.intervals would read `work_floor=None` on every
    # run and the cockpit would show "steady" for every recent run even
    # though this athlete's archive is long since calibrated.
    interval_floor = safe(_interval_floor_from_archive, None, "interval floor lookup")

    monthly = fetch_monthly(client, acts)
    weekly_km, weekly_runs = fetch_weekly(acts)
    ctl, atl = compute_fitness_fatigue(acts, max_hr)
    sleep = fetch_sleep(client, raw_out=sleep_raw_out)
    vo2_current = next((v for v in reversed(monthly["vo2max"]) if v is not None), None)

    predictions = fetch_predictions(pred_doc or {}, _plan_goal_time())
    readiness = fetch_readiness(client, sleep, max_hr)

    data = {
        "profile": fetch_profile(client, vo2_current),
        "today": TODAY.isoformat(),
        # no evidence → no card (ingest convention); spread keeps Felix's key order
        **({"readiness": readiness} if readiness is not None else {}),
        "hrZones": fetch_hr_zones_this_week(client, acts, max_hr),
        "predictions": predictions,
        "personalBests": fetch_personal_bests(client),
        "recentRuns": fetch_recent_runs(client, acts, work_floor=interval_floor),
        "history": {
            "vo2maxStartMonth": monthly["vo2maxStartMonth"],
            "vo2max": monthly["vo2max"],
            "paceSecPerKm": monthly["paceSecPerKm"],
            "cadenceSpm": monthly["cadenceSpm"],
            "weeklyKm": weekly_km,
            "weeklyRuns": weekly_runs,
            "ctl": ctl,
            "atl": atl,
            "sleep": sleep,
        },
        "heatmapKm": fetch_heatmap(acts),
        # optional for the page, so it never costs the night's telemetry
        "otherSessions": safe(lambda: fetch_other_sessions(acts), [], "other sessions"),
    }
    # coach_pass owns the archive-derived blocks (ingest-coach-loop design D1):
    # one connection for all four assemblies, each an independent fail domain,
    # and predictions.trend filled in place — `predictions` above is the same
    # dict object data["predictions"] refers to. safe(): an unreachable
    # archive db degrades to a warning and the telemetry keeps every
    # non-derived key, exactly as the old per-helper wrappers guaranteed.
    safe(lambda: attach_blocks_step(data), None, "coach block assembly")
    return data


def _load_shelf_acts() -> list[dict]:
    """The shelf projection from the archive at DATA_DIR. Read-only: it feeds
    build_data and never reaches archive_step."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        return shelf.shelf_activities(conn)
    finally:
        conn.close()


def attach_blocks_step(data: dict) -> None:
    """Attach the archive-derived blocks and the trend to the telemetry dict.
    Called from build_data, only ever inside safe() — attach_blocks fail-domains
    per key, and this wrapper covers the two shared raise points (opening the
    archive, loading the plan)."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        loaded = plan_compliance.load_plan(DATA_DIR / "plan-data.js")
        coach_pass.attach_blocks(conn, loaded[1] if loaded else None,
                                 TODAY, data, log=log)
    finally:
        conn.close()


def validate(data: dict) -> None:
    """Assert the FROM-GARMIN invariants (§3) before writing. weekPlan / race
    invariants belong to plan-data.js and are checked by validate_data.py."""
    h = data["history"]
    assert len(data["heatmapKm"]) == HEATMAP_DAYS, "heatmapKm must be exactly 365 days"
    if "vo2maxCurrent" in data["profile"] and h["vo2max"] and h["vo2max"][-1] is not None:
        assert abs(data["profile"]["vo2maxCurrent"] - h["vo2max"][-1]) < 0.05, \
            "profile.vo2maxCurrent must equal history.vo2max[-1]"
    for k in ("vo2max", "paceSecPerKm", "cadenceSpm", "weeklyKm", "weeklyRuns", "ctl", "atl"):
        assert isinstance(h.get(k), list), f"history.{k} must be a list"
    for k in ("vo2max", "paceSecPerKm", "cadenceSpm"):
        # a young account's series may start with nulls, never gap afterwards
        seen = False
        for v in h[k]:
            if v is not None:
                seen = True
            assert v is not None or not seen, f"history.{k} has gaps (None after a value)"
    for k in ("weeklyKm", "weeklyRuns", "ctl", "atl"):
        assert all(v is not None for v in h[k]), f"history.{k} has gaps (None values)"
    assert len(h["sleep"]) == SLEEP_NIGHTS, "history.sleep must have 14 nights"
    errs: list[str] = []
    validate_data.validate_other_sessions(data.get("otherSessions", []), TODAY.isoformat(), errs)
    assert not errs, errs
    log("✓ telemetry validation passed")


def build_garmin_data_js(data: dict) -> str:
    payload = json.dumps(data, indent=2, ensure_ascii=False)
    stamp = dt.datetime.now().isoformat(timespec="seconds")
    return (
        "/* AUTO-GENERATED by sync_garmin.py — do not hand-edit. Telemetry only.\n"
        f" * Last sync: {stamp}\n"
        " * The plan (race / weekPlan / coach) lives in plan-data.js and is never\n"
        " * touched here. running-data.js merges the two into `athleteData`.\n"
        " */\n"
        f"export const garminData = {payload};\n\n"
        "export default garminData;\n"
    )


# ──────────────────────────────────────────────────────────────────────────────
# 5. DURABLE ARCHIVE + METRICS  (activity_archive.py / insight_metrics.py).
#    Order per insight-metrics design D8: archive → metrics → build → write.
#    Every step here runs ONLY inside safe() — telemetry keys are written even
#    if archive, metrics and insights all fail.
# ──────────────────────────────────────────────────────────────────────────────
DETAIL_TOPUP_PER_SYNC = 25   # backlog drains over successive nights (design D4)
MAPS_PER_SYNC = 10           # basemap backlog drains the same way; the full
                             # sweep is `--backfill-maps` (route-basemap D5)
LAPS_PER_SYNC = 40           # bounded so a nightly sync stays polite to Garmin
ZONES_PER_SYNC = 40          # a session's zone edges: one request each, newest
                             # first, so the backlog drains over nights too
GARMIN_DISTILL_VERSION = 1   # fix-distill-parity P2.4: the Garmin mirror of
                             # INGEST_DISTILL_VERSION. Bump whenever the
                             # distilled contract or its inputs change meaning;
                             # runs_missing_distilled then re-lists every
                             # older-stamped run and the pass self-heals.
SESSION_DISTILL_VERSION = 2  # activity-detail: the session document's contract (2: no zones without heart rate).
                             # Bump when a field, its source or the `more`
                             # ignore rule changes; sessions_missing_distilled
                             # then re-lists every older-stamped session.

# The session document's named fields: (field, summary key, digits). 0 = int.
_SESSION_FIELDS = (
    ("durationS", "duration", 0), ("movingS", "movingDuration", 0),
    ("kcal", "calories", 0), ("restKcal", "bmrCalories", 0),
    ("avgHr", "averageHR", 0), ("maxHr", "maxHR", 0),
    ("teAerobic", "aerobicTrainingEffect", 1), ("teAnaerobic", "anaerobicTrainingEffect", 1),
    ("load", "activityTrainingLoad", 1),
    ("modMin", "moderateIntensityMinutes", 0), ("vigMin", "vigorousIntensityMinutes", 0),
    ("sweatMl", "waterEstimated", 0),
    ("respAvg", "avgRespirationRate", 1), ("respMin", "minRespirationRate", 1),
    ("respMax", "maxRespirationRate", 1),
    ("stressAvg", "avgStress", 0), ("stressMax", "maxStress", 0),
    ("distanceM", "distance", 0), ("avgSpeed", "averageSpeed", 2), ("maxSpeed", "maxSpeed", 2),
    ("elevGain", "elevationGain", 0), ("elevLoss", "elevationLoss", 0),
    ("elevMin", "minElevation", 1), ("elevMax", "maxElevation", 1),
    ("tempMin", "minTemperature", 1), ("tempMax", "maxTemperature", 1),
    # the summary's steps/min as Garmin gives it — only the single-sided
    # *stream* directRunCadence is ever doubled
    ("stepsAvg", "averageRunningCadenceInStepsPerMinute", 0),
    ("stepsMax", "maxRunningCadenceInStepsPerMinute", 0),
    ("bikeCadAvg", "averageBikingCadenceInRevPerMinute", 0),
    ("bikeCadMax", "maxBikingCadenceInRevPerMinute", 0),
    ("powerAvg", "avgPower", 0), ("powerMax", "maxPower", 0),
    ("powerNorm", "normPower", 0), ("power20Min", "max20MinPower", 0),
    ("tss", "trainingStressScore", 1), ("if", "intensityFactor", 2),
    ("strokes", "strokes", 0), ("swolf", "averageSwolf", 0),
    ("strokesPerLength", "avgStrokes", 1), ("lengths", "activeLengths", 0),
    ("strokeDistM", "avgStrokeDistance", 2),
    ("sets", "totalSets", 0), ("activeSets", "activeSets", 0), ("reps", "totalReps", 0),
    ("vo2max", "vO2MaxValue", 0),
)
# Summary keys read by something other than _SESSION_FIELDS; with those and
# the prefixes below they never reach `more`.
_SESSION_SPECIAL_SOURCES = {"differenceBodyBattery", "trainingEffectLabel", "poolLength",
                            "summarizedExerciseSets", "lapCount"}
_SESSION_PREFIX_SOURCES = ("hrTimeInZone_", "powerTimeInZone_", "maxAvgPower_")


def _num(v) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def _session_more_ignored(key: str) -> bool:
    """`more` leaves out ids, timestamps and coordinates by NAME, so a field
    Garmin adds later stays out without a list to maintain."""
    return (key.endswith(("Id", "Timestamp")) or "Latitude" in key or "Longitude" in key
            or key.startswith(_SESSION_PREFIX_SOURCES)
            or key in _SESSION_SPECIAL_SOURCES
            or any(key == src for _, src, _ in _SESSION_FIELDS))


def _minutes_per_zone(summary: dict, prefix: str) -> list | None:
    """[ceil(seconds/60) for zones 1–5], the run distiller's zone rule; None
    when Garmin gave no zone time at all."""
    raw = [summary.get(f"{prefix}{k}") for k in range(1, 6)]
    if not any(_num(v) for v in raw):
        return None
    return [math.ceil(v / 60) if _num(v) else 0 for v in raw]


def _zone_floors(rows) -> list | None:
    """The five zone floors (bpm) from a RAW hrTimeInZones answer — all five
    or None: a partial set would draw bands Garmin never counted on."""
    low = {}
    for row in rows or []:
        if not isinstance(row, dict):
            continue
        z, lo = row.get("zoneNumber"), row.get("zoneLowBoundary")
        if isinstance(z, int) and 1 <= z <= 5 and _num(lo):
            low[z] = int(round(lo))
    return [low[z] for z in range(1, 6)] if len(low) == 5 else None


def distill_session(summary: dict | None, hr_zones=None) -> dict | None:
    """The session document (activity-detail design): every value Garmin's
    summary measured, renamed, rounded, never estimated. Absent or zero values
    are left out — except bbDelta, where 0 is a real reading. `more` carries
    every other numeric summary field so nothing the watch recorded is hidden.
    `hr_zones` is the session's RAW hrTimeInZones answer: the floors Garmin
    counted its time in zones on (`zoneLo`), so a page draws those bands."""
    if not summary:
        return None
    doc: dict = {"kind": "session"}
    kind = session_kind((summary.get("activityType") or {}).get("typeKey"))
    if kind:
        doc["cockpitKind"] = kind
    for field, src, digits in _SESSION_FIELDS:
        v = summary.get(src)
        if _num(v) and v != 0:
            doc[field] = int(round(v)) if digits == 0 else round(v, digits)
    # without a strap Garmin still writes 0.0 s per zone: that is no heart
    # rate, not a session spent under Z1
    zones = _minutes_per_zone(summary, "hrTimeInZone_") if "avgHr" in doc else None
    if zones:
        doc["zoneMin"] = zones
        if "durationS" in doc:
            doc["underZ1Min"] = max(0, round(doc["durationS"] / 60) - sum(zones))
        floors = _zone_floors(hr_zones)
        if floors:
            doc["zoneLo"] = floors
    label = summary.get("trainingEffectLabel")
    if isinstance(label, str) and label and label != "UNKNOWN":
        doc["teLabel"] = label
    bb = summary.get("differenceBodyBattery")
    if _num(bb):
        doc["bbDelta"] = int(round(bb))
    curve = []
    for key, v in summary.items():
        if key.startswith("maxAvgPower_") and key[12:].isdigit() and _num(v) and v:
            curve.append([int(key[12:]), int(round(v))])
    if curve:
        doc["powerCurve"] = sorted(curve)
    pzones = _minutes_per_zone(summary, "powerTimeInZone_")
    if pzones:
        doc["powerZoneMin"] = pzones
    pool = summary.get("poolLength")
    if _num(pool) and pool:
        doc["poolLengthM"] = round(pool / 100, 1)   # centimetres (unitOfPoolLength factor 100)
    exercises = []
    for e in summary.get("summarizedExerciseSets") or []:
        if not isinstance(e, dict):
            continue
        ex = {"category": e.get("category") or "UNKNOWN"}
        if e.get("subCategory"):
            ex["subCategory"] = e["subCategory"]
        for k in ("sets", "reps"):
            if _num(e.get(k)) and e[k]:   # 0 reps = the watch did not count them
                ex[k] = int(e[k])
        exercises.append(ex)
    if exercises:
        doc["exercises"] = exercises
    laps = summary.get("lapCount")
    if _num(laps) and laps > 1:
        doc["laps"] = int(laps)
    more = {k: (v if isinstance(v, int) else round(v, 2))
            for k, v in summary.items()
            if _num(v) and v != 0 and not _session_more_ignored(k)}
    if more:
        doc["more"] = more
    return doc


INTERVAL_FLOOR_DRIFT_GATE = 0.02   # add-interval-lens D6/Task 7b: a banked
                                   # work floor that has moved more than this
                                   # since the last pass makes every stored
                                   # document stale, version bump or not


def _resolve_seam(conn) -> None:
    """Garmin wins any overlap with a Health Connect shelf row (spec D2) —
    before anything counts or ratchets the archive's rows."""
    pruned = shelf.resolve_seam(conn)
    if pruned:
        log(f"– pruned {len(pruned)} shelf rows Garmin now owns")


def archive_step(client, acts: list[dict]) -> None:
    """Bank this sync's activity fetches into the durable archive. Runs BEFORE
    build_data (the insights must include today's run — design D8) and only
    ever inside safe() — an archive problem is a warning, never a failed sync."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        added = activity_archive.upsert_activities(conn, acts)
        _resolve_seam(conn)
        topped = _archive_detail_topup(client, conn, DETAIL_TOPUP_PER_SYNC)
        # fix-distill-parity D3: the distill pass no longer runs here — it
        # moved to distill_step in main(), AFTER _laps_pass (below) and
        # workouts_step, so a run is never distilled before its laps and its
        # prescription are in hand.
        streamed = _streams_pass(conn)
        sessions_streamed = _session_streams_pass(conn)
        lapped = _laps_pass(client, conn, limit=LAPS_PER_SYNC)
        zoned = _session_zones_pass(client, conn, limit=ZONES_PER_SYNC)
        mapped = _maps_pass(conn, limit=MAPS_PER_SYNC)
        _record_expectations(conn)
        log(f"✓ archive: +{added} activities, {topped} details topped up"
            + (f", {streamed} runs streamed" if streamed else "")
            + (f", {sessions_streamed} sessions streamed" if sessions_streamed else "")
            + (f", {lapped} runs lapped" if lapped else "")
            + (f", {zoned} sessions zoned" if zoned else "")
            + (f", {mapped} mapped" if mapped else ""))
    finally:
        conn.close()


def distill_step() -> None:
    """Distill archived runs whose compact copy is missing or stale — its own
    step (fix-distill-parity D3), AFTER workouts_step and archive_step's lap
    fetch, BEFORE intervals_step and build_data. Only ever inside safe()."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        distilled = _distill_pass(conn)
        if distilled:
            log(f"✓ distilled {distilled} runs (distill v{GARMIN_DISTILL_VERSION})")
        sessions = _session_distill_pass(conn)
        if sessions:
            log(f"✓ distilled {sessions} sessions (session v{SESSION_DISTILL_VERSION})")
        _record_expectations(conn)  # re-ratchet with the fresh distills counted
    finally:
        conn.close()


def derive_intervals(conn, rescore: bool = False) -> dict:
    """Score every archived run holding streams against the athlete's own pace
    history (add-interval-lens D6, calibrated per Task 7b).

    The pass ALWAYS sweeps every streamed run — scored or not — accumulating
    `interval_lens.baseline_samples`, then computes `interval_lens.work_floor`
    over the WHOLE pool exactly once. A percentile taken only from the runs
    still pending a document would shrink towards nothing once most of the
    archive is scored and drift away from what "work" really means for this
    athlete — the sweep has to see runs already holding a document too. The
    floor (rounded to the millimetre/s) is banked in `archive_meta` so
    `--verify-archive` can report it.

    Two things force a recompute beyond the normal version-missing set:
    * the floor has moved by more than 2% since the last pass — every
      existing document was scored under a floor that no longer describes
      this athlete, so it is stale even though its lens_version has not
      changed, and every streamed run is rescored;
    * the floor is unavailable at all (fewer than
      `interval_lens.WORK_FLOOR_MIN_SAMPLES` baseline samples — the live path
      for a young archive): every run is still scored, its document just
      records `calibrated: false`, logged plainly rather than treated as a
      failure or a reason to skip.

    Stored payloads in, no network. A per-run failure (bad stream, bad
    payload) is deterministic, so it is logged and skipped rather than
    retried every night — one bad run must never sink the rest."""
    bounds = athlete_zone_bounds()
    runs = activity_archive.streamed_runs(conn)

    samples: list[float] = []
    for aid, _ in runs:
        streams = activity_archive.streams_payload(conn, aid)
        if not streams:
            continue
        try:
            samples.extend(interval_lens.baseline_samples(streams))
        except Exception as e:  # noqa: BLE001 — one bad stream must not sink calibration
            warn(f"baseline sampling failed for {aid} ({type(e).__name__}: {e})")

    floor = interval_lens.work_floor(samples)
    if floor is not None:
        floor = round(floor, 3)
    else:
        warn(f"interval work floor unavailable — {len(samples)} baseline samples "
             f"< {interval_lens.WORK_FLOOR_MIN_SAMPLES} minimum; scoring every run "
             "uncalibrated (documents record calibrated: false)")

    prev_raw = activity_archive.get_meta(conn, "interval_work_floor")
    prev_floor = None
    if prev_raw not in (None, "None", ""):
        try:
            prev_floor = float(prev_raw)
        except ValueError:
            prev_floor = None

    moved = False
    if floor is not None and prev_floor:
        drift = abs(floor - prev_floor) / prev_floor
        if drift > INTERVAL_FLOOR_DRIFT_GATE:
            moved = True
            warn(f"interval work floor moved {drift:.1%} ({prev_floor:.3f} → "
                 f"{floor:.3f} m/s) — every stored document was scored under the "
                 "old floor and is stale; recomputing the whole archive")

    activity_archive.set_meta(conn, "interval_work_floor", floor)

    # Zone model: documents are scored against one set of edges. A changed
    # model (ATHLETE_RESTING_HR set or re-pinned) rescores everything and sends
    # every Garmin distilled copy back through _distill_pass; the first
    # sighting only stamps. Shelf rows keep their distilled copy, and have its
    # `intervals` patched below instead. `rescore` forces the same path.
    prev_bounds = activity_archive.get_meta(conn, "interval_zone_bounds")
    invalidated = 0
    if rescore or (prev_bounds not in (None, "") and prev_bounds != json.dumps(bounds)):
        moved = True
        warn(f"zone edges {prev_bounds or 'unstamped'} -> {bounds}: rescoring every "
             "stored document and re-deriving distilled copies")
        invalidated = activity_archive.invalidate_distilled(conn)
    # The stamp is written AFTER the loop: a pass that dies mid-way must
    # still see the zones as changed tomorrow (invalidate_distilled is idempotent).

    pending = runs if moved else activity_archive.runs_missing_intervals(
        conn, interval_lens.INTERVAL_VERSION)

    scored = 0
    for aid, start_local in pending:
        try:
            summary = activity_archive.summary_payload(conn, aid) or {}
            wid = summary.get("workoutId")
            doc = interval_lens.build_document(
                activity_archive.streams_payload(conn, aid),
                summary,
                activity_archive.laps_payload(conn, aid),
                activity_archive.workout_payload(conn, wid) if wid else None,
                bounds, floor)
        except Exception as e:  # noqa: BLE001 — one bad stream must not sink the rest
            warn(f"interval detection failed for {aid} ({type(e).__name__}: {e})")
            continue
        if not doc:
            continue
        activity_archive.upsert_run_intervals(conn, {
            "activity_id": aid,
            "lens_version": interval_lens.INTERVAL_VERSION,
            "start_time_local": start_local,
            "shape": doc["shape"], "label": doc.get("label"),
            "confidence": doc.get("confidence"), "source": doc["source"],
            "work_dist_m": (doc.get("quality") or {}).get("workDistM"),
            "work_dur_s": (doc.get("quality") or {}).get("workDurS"),
            "doc_json": json.dumps(doc, ensure_ascii=False),
        })
        if activity_archive.is_shelf_summary(summary):
            fields = {"intervals": interval_lens.compact(doc)}
            if summary.get("hrSamples"):    # zone-derived: recompute from the ingest run
                fields["zoneMin"] = ingest_builder.zone_minutes(summary, bounds)
            activity_archive.patch_distilled(conn, aid, fields)
        scored += 1
    activity_archive.set_meta(conn, "interval_zone_bounds", json.dumps(bounds))
    return {"scored": scored, "floor": floor, "invalidated": invalidated}


def intervals_step() -> None:
    """Derive the interval documents (add-interval-lens D6). Runs AFTER the
    archive step (it reads the streams that step wrote) and BEFORE
    metrics/compliance/build_data; only ever inside safe() — a detection
    problem is a warning, never a failed sync."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        stats = derive_intervals(conn)
        floor_desc = (f"{stats['floor']:.3f} m/s" if stats["floor"] is not None
                      else "uncalibrated")
        log((f"✓ intervals: {stats['scored']} runs scored (floor {floor_desc})"
             if stats["scored"] else
             f"✓ intervals: nothing new to score (floor {floor_desc})"))
    finally:
        conn.close()


def metrics_step(client, pred_doc) -> None:
    """Phase-1 metrics work (insight_metrics design D1/D7): extract run_metrics
    for anything new or stale-versioned, then bank today's race prediction —
    auto-backfilling the whole predictor history the first time the table is
    seen empty. Only ever runs inside safe()."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        extracted = insight_metrics.extract_run_metrics(conn)
        backfilled = 0
        if activity_archive.race_predictions_empty(conn):
            earliest = conn.execute(
                "SELECT MIN(start_time_local) FROM activities").fetchone()[0]
            if earliest:
                backfilled = insight_metrics.backfill_predictions(conn, client, earliest)
        banked = insight_metrics.bank_prediction(conn, pred_doc, TODAY)
        parts = [f"+{extracted} runs extracted"]
        if backfilled:
            parts.append(f"predictor history backfilled ({backfilled} days)")
        parts.append("prediction banked" if banked else "no prediction to bank")
        log("✓ metrics: " + ", ".join(parts))
    finally:
        conn.close()


def compliance_step() -> None:
    """Bank today's plan snapshot, rescore compliance and refresh the
    block-lens rows (coach-loop design D2/D3, add-block-lens D2/D3 — the lens
    is the second half of this step now, both moved into coach_pass.derive).
    Runs AFTER the archive step and BEFORE build_data; only ever inside
    safe() — a plan problem is a warning, never a failed sync."""
    loaded = plan_compliance.load_plan(DATA_DIR / "plan-data.js")
    if not loaded:
        return
    raw, plan = loaded
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        coach_pass.derive(conn, raw, plan, TODAY,
                          int(os.getenv("ATHLETE_MAX_HR", "197")), log=log)
    finally:
        conn.close()


def course_lens_step(client) -> None:
    """Acquire and derive the race course (add-course-lens design D1/D8).

    Runs BEFORE build_data so `courseLens` can land in garmin-data.js, and only
    ever inside safe(). Opt-in: a plan whose race carries no `courseId` makes
    this a no-op, which is the normal state for most races."""
    loaded = plan_compliance.load_plan(DATA_DIR / "plan-data.js")
    if not loaded:
        return
    race = (loaded[1] or {}).get("race") or {}
    if not race.get("courseId"):
        return
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        doc = course_lens.course_step(conn, client, race, log=log)
        if doc:
            safe(lambda: course_lens.course_map_step(conn, race["courseId"], log=log),
                 None, "course basemap")
            model = doc.get("model") or {}
            log(f"✓ course lens: {doc.get('courseName')} — "
                f"{len(doc.get('perKm') or [])} km rows, "
                f"{len(doc.get('segments') or [])} segments, model "
                + (f"calibrated k={model.get('damping')} "
                   f"(residual {model.get('residual')})"
                   if model.get("calibrated") else
                   f"UNCALIBRATED ({model.get('fallbackReason')})"))
    finally:
        conn.close()


def briefing_step(data: dict) -> None:
    """Render coach-briefing.md into the data dir (coach-loop design D6). Runs
    strictly AFTER garmin-data.js is written and only ever inside safe()."""
    loaded = plan_compliance.load_plan(DATA_DIR / "plan-data.js")
    if not loaded:
        return
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        coach_pass.briefing(conn, loaded[1], data, TODAY,
                            DATA_DIR / "coach-briefing.md", log=log)
    finally:
        conn.close()


def wellness_step(client, readiness: dict, sleep_raw: list) -> None:
    """Bank the sync's whole sleep window, not just today.

    `fetch_sleep()` already pulls a raw payload for every night in the window;
    `sleep_raw` is that harvest. HRV is topped up only for nights whose stored
    HRV carries no reading, and resting HR only for nights the sleep payload
    does not report it — so the steady-state call count barely moves while the
    window self-heals any night missed while the container was down.

    Readiness is computed inside build_data, so this runs after the write —
    nothing downstream needs it in the same sync. Only ever inside safe().
    """
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        stored = {r[0]: (r[1], r[2]) for r in conn.execute(
            "SELECT date, hrv_json, hrv_last_night FROM daily_wellness")}
        today_iso = TODAY.isoformat()

        for date, sleep in sleep_raw:
            hrv_json, hrv_last = stored.get(date, (None, None))
            if hrv_last is None:                      # never read, or the night was unworn
                hrv = safe(lambda: client.get_hrv_data(date), None, f"get_hrv_data {date}")
            else:
                hrv = json.loads(hrv_json)
            values = promote_wellness(sleep, hrv)
            if values["resting_hr"] is None:
                rhr = safe(lambda: _parse_rhr(client.get_rhr_day(date)), None, f"get_rhr_day {date}")
                values["resting_hr"] = int(rhr) if rhr else None
            activity_archive.upsert_wellness(
                conn, date, values, raw=readiness if date == today_iso else None,
                sleep_raw=sleep, hrv_raw=hrv, fetched_at=_now_iso())

        # The sleep window normally contains today. If fetch_sleep failed outright,
        # today's readiness snapshot still gets banked — and stays unmarked, because
        # we never actually asked Garmin about it.
        if today_iso not in {d for d, _ in sleep_raw}:
            activity_archive.upsert_wellness(conn, today_iso, {
                "resting_hr": readiness.get("restingHR"),
                "hrv": readiness.get("hrv"),
                "sleep_hours": readiness.get("sleepHours"),
            }, raw=readiness)

        log("✓ archive: wellness banked "
            + (f"({len(sleep_raw)} nights)" if sleep_raw else "(today only — no sleep window)"))
    finally:
        conn.close()


def run_wellness_backfill(client, since: str | None = None) -> None:
    """One-time full-history wellness pull. Idempotent and resumable — the
    archive is the cursor, so interrupting never repeats completed work."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        # The span starts at the first Garmin activity: the shelf predates the
        # watch, and every night before it would cost three empty calls.
        earliest = activity_archive.earliest_garmin_activity_date(conn)
        if not earliest:
            log("! archive holds no Garmin activities — run --backfill first")
            return
        today = TODAY.isoformat()
        log(f"… wellness backfill: {earliest} → {today}"
            + (f" (bounded by --since {since})" if since else ""))
        stats = backfill_wellness(conn, client, earliest, today, since=since)
        log(f"✓ wellness backfill: {stats['fetched']} banked, "
            f"{stats['skipped']} already present, {stats['failed']} failed")
        if stats["failed"]:
            log("  re-run to retry the failed dates — they were left unmarked")
        done = activity_archive.get_meta(conn, "wellness_backfill_completed_at")
        log(f"  coverage complete: {done}" if done else "  coverage still incomplete")
    finally:
        conn.close()


def _archive_detail_topup(client, conn, limit: int) -> int:
    """Fetch raw detail for archived activities missing it, newest first,
    capped per sync; the per-activity cache makes re-runs free."""
    topped = 0
    for aid in activity_archive.missing_detail_ids(conn, limit=limit):
        det = _fetch_raw_detail(client, aid)
        if det and activity_archive.write_detail(conn, aid, det):
            topped += 1
    return topped


def _stored_interval_floor(conn) -> float | None:
    """This athlete's interval calibration floor (Task 7b), as `derive_intervals`
    last banked it in `archive_meta` — read, never recomputed, so
    `distill_run_detail` stays pure over its own arguments. None on a fresh
    archive or before the intervals step has ever run; callers pass that
    straight through, which is the honest 'no rep claim yet' case."""
    raw = activity_archive.get_meta(conn, "interval_work_floor")
    if raw in (None, "None", ""):
        return None
    try:
        return float(raw)
    except ValueError:
        return None


def _interval_floor_from_archive() -> float | None:
    """Same lookup as `_stored_interval_floor`, opening its own connection —
    for callers (`build_data`) that run outside an already-open archive
    connection. `intervals_step` runs before `build_data` in `main()` (design
    order), so the floor it just banked is fresh by the time this reads it."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        return _stored_interval_floor(conn)
    finally:
        conn.close()


def _distill_pass(conn) -> int:
    """Distill every archived run whose distilled copy is missing OR stale
    (fix-distill-parity D2: absent, older distill version, or laps/workout
    landed after it was computed). Stored payloads in, no network; idempotent —
    a second pass finds nothing to do. Raw payloads are never modified.

    The laps and the banked workout definition ride into the distiller (M8),
    so the compact `intervals` summary is the same reading as the run's full
    document."""
    floor = _stored_interval_floor(conn)
    done = 0
    for aid in activity_archive.runs_missing_distilled(conn, GARMIN_DISTILL_VERSION):
        summary = activity_archive.summary_payload(conn, aid) or {}
        wid = summary.get("workoutId")
        distilled = distill_run_detail(
            activity_archive.detail_payload(conn, aid),
            summary,
            laps=activity_archive.laps_payload(conn, aid),
            workout=activity_archive.workout_payload(conn, wid) if wid else None,
            work_floor=floor)
        if distilled and activity_archive.write_distilled(
                conn, aid, distilled, version=GARMIN_DISTILL_VERSION):
            done += 1
    return done


def _streams_pass(conn) -> int:
    """Write columnar streams for every archived run holding raw detail but no
    streams — this sync's topped-up runs and (as the recovery pass) the whole
    pre-v6 archive. Stored payloads in, no network; idempotent — a second pass
    finds nothing to do. Raw payloads are never modified."""
    done = 0
    for aid in activity_archive.runs_missing_streams(conn):
        streams = distill_run_streams(activity_archive.detail_payload(conn, aid))
        if streams and activity_archive.write_streams(conn, aid, streams):
            done += 1
    return done


def _session_distill_pass(conn) -> int:
    """Write the session document for every session whose copy is missing or
    older than SESSION_DISTILL_VERSION. Summary in, no network, idempotent."""
    done = 0
    for aid in activity_archive.sessions_missing_distilled(conn, SESSION_DISTILL_VERSION):
        # one odd payload is skipped, never the passes after it (run laps, maps)
        try:
            doc = distill_session(activity_archive.summary_payload(conn, aid),
                                  hr_zones=activity_archive.hr_zones_payload(conn, aid))
        except Exception as e:  # noqa: BLE001
            warn(f"session document failed for {aid} ({type(e).__name__}: {e})")
            continue
        if doc and activity_archive.write_distilled(
                conn, aid, doc, version=SESSION_DISTILL_VERSION):
            done += 1
    return done


def _session_streams_pass(conn) -> int:
    """_streams_pass for sessions (activity-detail design): same contract —
    stored payloads in, no network, idempotent, raw payloads untouched."""
    done = 0
    for aid in activity_archive.sessions_missing_streams(conn):
        try:
            streams = distill_session_streams(activity_archive.detail_payload(conn, aid))
        except Exception as e:  # noqa: BLE001
            warn(f"session stream failed for {aid} ({type(e).__name__}: {e})")
            continue
        if streams and activity_archive.write_streams(conn, aid, streams):
            done += 1
    return done


WORKOUTS_PER_SYNC = 10       # bounded like LAPS_PER_SYNC; the backfill is unbounded


def _workouts_pass(client, limit: int | None = None,
                   provenance: str = "first-sight",
                   throttle_s: float = 0.2) -> int:
    """Bank the workout DEFINITIONS archived runs were started from
    (add-workout-prior D5): cache-on-first-sight, write-once, never re-fetch.

    PHASED, unlike _laps_pass: the work-list is read and the connection
    closed, every fetch happens with NO archive handle open, and the writes
    open a fresh connection afterwards — a fetch hanging mid-network can then
    never leave a write-capable handle behind (the orphaned-handle hazard the
    lap backfill hit in production). A deleted workout warns and skips
    WITHOUT being cached, so it stays on the work-list — the M1 lesson."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        todo = activity_archive.workouts_missing(conn)
    finally:
        conn.close()
    if limit is not None:
        todo = todo[:limit]
    fetched = {}
    for wid in todo:
        payload = safe(lambda: client.get_workout_by_id(wid), None,
                       f"get_workout_by_id {wid}")
        if payload:
            fetched[wid] = payload
        if throttle_s:
            time.sleep(throttle_s)
    if not fetched:
        return 0
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        return sum(1 for wid, p in fetched.items()
                   if activity_archive.write_workout(conn, wid, p, provenance))
    finally:
        conn.close()


def workouts_step(client) -> None:
    """The nightly acquisition (add-workout-prior D5): steady state banks the
    odd new workout; the historical catch-up is --backfill-workouts, out of
    band. Only ever inside safe()."""
    n = _workouts_pass(client, limit=WORKOUTS_PER_SYNC)
    if n:
        log(f"✓ workouts: {n} definition(s) banked")


def run_workouts_backfill(client) -> None:
    """Unbounded workout sweep — the one-time catch-up for an archive that
    predates schema v12. Idempotent and resumable: banked ids are never
    re-fetched, so an interrupted run keeps its completed work. Throttled to
    stay polite (~89 requests on this archive)."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        todo = len(activity_archive.workouts_missing(conn))
    finally:
        conn.close()
    log(f"… workouts backfill: {todo} referenced definition(s) unbanked")
    done = _workouts_pass(client, provenance="backfill")
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        cov = activity_archive.workouts_coverage(conn)
    finally:
        conn.close()
    log(f"✓ workouts backfill: {done} banked this pass — "
        f"{cov['banked']}/{cov['referenced']} referenced covered, "
        f"{cov['unbanked']} unfetchable (deleted)")


def _laps_pass(client, conn, limit: int | None = None) -> int:
    """Fetch lap DTOs for archived runs whose summary claims more than one lap
    and that we have never fetched (add-interval-lens D1). Bounded per nightly
    sync so the backlog drains over nights; `--backfill-laps` runs it unbounded.
    A single-lap run is skipped entirely — there is nothing to fetch."""
    done = 0
    for aid in activity_archive.runs_missing_laps(conn, limit=limit):
        laps = _fetch_raw_laps(client, aid)
        if laps and activity_archive.write_laps(conn, aid, laps):
            done += 1
    return done


def _session_zones_pass(client, conn, limit: int | None = None) -> int:
    """Fetch the zone edges Garmin counted each heart-rate session on, newest
    first, bounded per nightly sync. A failed or empty answer is not banked —
    the session is asked again next night — and never stops the pass."""
    done = 0
    for aid in activity_archive.sessions_missing_hr_zones(conn, limit=limit):
        rows = safe(lambda: client.get_activity_hr_in_timezones(str(aid)), None,
                    f"session zones {aid}")
        if rows and activity_archive.write_hr_zones(conn, aid, rows):
            done += 1
    return done


def _maps_pass(conn, limit: int | None = None) -> int:
    """Fetch OSM basemap tiles for archived runs holding GPS streams but no
    map row (route-basemap D5/D6) — the only network this pipeline touches
    besides Garmin, throttled to the OSM tile policy inside
    ensure_activity_map. Bounded per nightly sync so the backlog drains over
    nights; `--backfill-maps` runs it unbounded. One log line per run.

    Outdoor sessions (activity-detail) queue behind the runs inside the same
    budget, so the tile server sees no more traffic per night than before."""
    todo = activity_archive.runs_missing_maps(conn) + activity_archive.sessions_missing_maps(conn)
    if limit is not None:
        todo = todo[:limit]
    mapped = 0
    for aid in todo:
        streams = activity_archive.streams_payload(conn, aid)
        before = conn.execute("SELECT COUNT(*) FROM map_tiles").fetchone()[0]
        status = activity_archive.ensure_activity_map(conn, aid, streams)
        if status == "done":
            after = conn.execute("SELECT COUNT(*) FROM map_tiles").fetchone()[0]
            z, x0, y0, x1, y1 = conn.execute(
                "SELECT z, x0, y0, x1, y1 FROM activity_maps WHERE activity_id = ?",
                (aid,)).fetchone()
            total = (x1 - x0 + 1) * (y1 - y0 + 1)
            log(f"  map {aid}: z{z}, {after - before} tiles fetched, "
                f"{total - (after - before)} reused")
            mapped += 1
        elif status == "failed":
            warn(f"map {aid}: tile fetch failed — retries next sync")
        elif status == "skipped":
            log(f"  map {aid}: skipped (no usable GPS)")
    return mapped


def _record_expectations(conn) -> None:
    """Ratchet the coverage expectations --verify-archive checks against: the
    archive never deletes, so the count can only grow and the earliest date
    can only move back — anything else is a regression."""
    cov = activity_archive.coverage(conn)
    prev = activity_archive.get_meta(conn, "expected_activity_count")
    if cov["total"] > int(prev or 0):
        activity_archive.set_meta(conn, "expected_activity_count", cov["total"])
    prev_earliest = activity_archive.get_meta(conn, "expected_earliest")
    if cov["earliest"] and (not prev_earliest or cov["earliest"] < prev_earliest):
        activity_archive.set_meta(conn, "expected_earliest", cov["earliest"])
    # Distilled runs only ever accumulate (raw detail is never deleted and the
    # pass re-runs each sync), so a shrink is a regression.
    dcov = activity_archive.distilled_coverage(conn)
    prev_distilled = activity_archive.get_meta(conn, "expected_distilled_runs")
    if dcov["distilled"] > int(prev_distilled or 0):
        activity_archive.set_meta(conn, "expected_distilled_runs", dcov["distilled"])
    # Streamed runs accumulate the same way (run-detail design D1).
    scov = activity_archive.streams_coverage(conn)
    prev_streamed = activity_archive.get_meta(conn, "expected_streamed_runs")
    if scov["streamed"] > int(prev_streamed or 0):
        activity_archive.set_meta(conn, "expected_streamed_runs", scov["streamed"])
    activity_archive.set_meta(conn, "last_append_at",
                              dt.datetime.now().astimezone().isoformat(timespec="seconds"))


def run_maps_backfill() -> None:
    """Basemap tiles for every archived GPS run (route-basemap D5): offline
    from Garmin — only the OSM tile server is contacted, throttled and
    identified. Idempotent and resumable: completed rects never refetch, an
    interrupted run keeps its tiles, and a rerun fetches only the gaps."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        runs = len(activity_archive.runs_missing_maps(conn))
        sessions = len(activity_archive.sessions_missing_maps(conn))
        log(f"… maps backfill: {runs} runs and {sessions} sessions need tiles (throttled ~1/s)")
        mapped = _maps_pass(conn)
        mcov = activity_archive.maps_coverage(conn)
        log(f"✓ maps backfill: {mapped} mapped this pass — "
            f"{mcov['mapped']}/{mcov['streamed_runs']} GPS runs, "
            f"{mcov['mapped_sessions']}/{mcov['streamed_sessions']} GPS sessions covered, "
            f"{mcov['tiles']} tiles ({mcov['tile_bytes'] / 1e6:.1f} MB)")
    finally:
        conn.close()


def run_laps_backfill(client) -> None:
    """Unbounded lap sweep — the one-time catch-up for an archive that predates
    schema v11. Idempotent: the per-activity cache makes a re-run free."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        done = _laps_pass(client, conn, limit=None)
        log(f"✓ laps backfill: {done} runs lapped")
    finally:
        conn.close()


def run_backfill(client) -> None:
    """One-time full-history pull into the archive: year-walk summaries back to
    the account start (detected by two consecutive empty years, not hardcoded),
    then detail for every row missing it. Idempotent and resumable — commits
    are per activity, so interrupting never repeats completed work."""
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        log("… backfill: walking summaries back to the account start")
        year, empty = TODAY.year, 0
        while empty < 2:
            start, end = f"{year}-01-01", f"{year}-12-31"
            acts = safe(lambda: client.get_activities_by_date(start, end), [], f"backfill {year}") or []
            if acts:
                added = activity_archive.upsert_activities(conn, acts)
                log(f"  {year}: {len(acts)} activities ({added} new)")
                empty = 0
            else:
                log(f"  {year}: none")
                empty += 1
            year -= 1
        _resolve_seam(conn)

        missing = activity_archive.missing_detail_ids(conn, newest_first=True)
        log(f"… backfill: fetching detail for {len(missing)} activities (throttled)")
        done = 0
        for i, aid in enumerate(missing, 1):
            was_cached = (CACHE_DIR / f"detail-{aid}.json").exists()
            det = _fetch_raw_detail(client, aid)
            if det and activity_archive.write_detail(conn, aid, det):
                done += 1
            if i % 25 == 0:
                log(f"  … {i}/{len(missing)} details")
            if not was_cached:
                time.sleep(0.7)          # gentle on Garmin during the bulk pull
        log(f"✓ backfill detail pass: {done}/{len(missing)} fetched")

        distilled = _distill_pass(conn)
        if distilled:
            log(f"✓ backfill distill pass: {distilled} runs distilled")

        activity_archive.set_meta(conn, "backfill_completed_at",
                                  dt.datetime.now().astimezone().isoformat(timespec="seconds"))
        _record_expectations(conn)
        cov = activity_archive.coverage(conn)
        log(f"✓ backfill complete: {cov['total']} activities "
            f"({cov['with_detail']} with detail), earliest {cov['earliest']}")
    finally:
        conn.close()


def verify_archive() -> int:
    """Report archive coverage; exit non-zero (naming the reason) when it
    regresses against the expectations recorded at backfill/append time."""
    db = activity_archive.archive_path(DATA_DIR)
    if not db.exists():
        warn(f"no archive at {db} — run a sync or `--backfill` first")
        return 2
    conn = activity_archive.open_archive(DATA_DIR)
    try:
        cov = activity_archive.coverage(conn)
        log(f"Archive: {db}  ({db.stat().st_size / 1e6:.1f} MB)")
        log(f"  activities : {cov['total']}  ({cov['earliest']} → {cov['latest']})")
        log(f"  detail     : {cov['with_detail']} with, {cov['without_detail']} missing")
        wcov = activity_archive.wellness_coverage(conn, TODAY.isoformat())
        log(f"  wellness   : {cov['wellness_rows']} daily rows"
            + (f" — {wcov['fetched']}/{wcov['expected']} dates fetched, "
               f"{wcov['with_data']} with data, {len(wcov['gaps'])} gaps"
               if wcov["expected"] else ""))
        if wcov["gaps"]:
            head = ", ".join(wcov["gaps"][:5])
            more = f" … (+{len(wcov['gaps']) - 5} more)" if len(wcov["gaps"]) > 5 else ""
            log(f"               gaps: {head}{more}")
        log("  by year    : " + (", ".join(f"{y}: {n}" for y, n in sorted(cov["by_year"].items())) or "—"))
        log("  by type    : " + (", ".join(f"{t}: {n}" for t, n in list(cov["by_type"].items())[:8]) or "—"))

        dcov = activity_archive.distilled_coverage(conn)
        log(f"  distilled  : {dcov['distilled']}/{dcov['detailed_runs']} detailed runs"
            + (f", {dcov['missing']} missing" if dcov["missing"] else ""))

        scov = activity_archive.streams_coverage(conn)
        log(f"  streams    : {scov['streamed']}/{scov['detailed_runs']} detailed runs"
            + (f", {scov['missing']} missing" if scov["missing"] else ""))
        sescov = activity_archive.sessions_coverage(conn)
        log(f"  sessions   : {sescov['streamed']}/{sescov['detailed']} streamed, "
            f"{sescov['distilled']} documents, {sescov['zoned']} with zone edges")

        mapcov = activity_archive.maps_coverage(conn)
        log(f"  maps       : {mapcov['mapped']}/{mapcov['streamed_runs']} GPS-streamed runs, "
            f"{mapcov['mapped_sessions']}/{mapcov['streamed_sessions']} GPS sessions, "
            f"{mapcov['tiles']} tiles ({mapcov['tile_bytes'] / 1e6:.1f} MB)")

        mcov = activity_archive.metrics_coverage(conn, insight_metrics.METRICS_VERSION)
        log(f"  metrics    : {mcov['at_version']}/{mcov['detailed_runs']} detailed runs at "
            f"v{insight_metrics.METRICS_VERSION}"
            + (f", {mcov['stale']} stale-version rows" if mcov["stale"] else ""))
        log(f"  predictions: {mcov['prediction_rows']} daily rows"
            + (f"  ({mcov['prediction_earliest']} → {mcov['prediction_latest']})"
               if mcov["prediction_rows"] else ""))

        ccov = activity_archive.compliance_coverage(conn, plan_compliance.COMPLIANCE_VERSION)
        log(f"  compliance : {ccov['snapshots']} plan snapshots, "
            f"{ccov['rows']} rows over {ccov['weeks_scored']} weeks"
            + (f" (latest {ccov['latest_scored']})" if ccov["latest_scored"] else "")
            + (f", {ccov['stale']} stale-version rows" if ccov["stale"] else ""))

        bcov = activity_archive.block_lens_coverage(conn, block_lens.BLOCK_LENS_VERSION)
        log(f"  block lens : {bcov['blocks']} blocks ({bcov['complete']} complete)"
            + (f", latest race {bcov['latest_race']}" if bcov["latest_race"] else "")
            + (f", {bcov['stale']} stale-version rows" if bcov["stale"] else ""))

        # Intervals (add-interval-lens D6): the work floor is a property of the
        # WHOLE archive, not this version, so it is reported here regardless of
        # lens_version — a human needs to see what "work" currently means even
        # between INTERVAL_VERSION bumps.
        icov = activity_archive.intervals_coverage(conn, interval_lens.INTERVAL_VERSION)
        floor_raw = activity_archive.get_meta(conn, "interval_work_floor")
        if floor_raw and floor_raw != "None":
            floor_val = float(floor_raw)
            floor_desc = f"{floor_val:.3f} m/s ({fmt_hms(1000.0 / floor_val)}/km)"
        else:
            floor_desc = f"uncalibrated (< {interval_lens.WORK_FLOOR_MIN_SAMPLES} baseline samples)"
        log(f"  intervals  : {icov['scored']}/{icov['streamed_runs']} streamed runs "
            f"scored at v{interval_lens.INTERVAL_VERSION}, {icov['lapped']} with laps; "
            f"shapes {icov['shapes']}, work floor {floor_desc}")

        # Workouts (add-workout-prior D5): a small constant `unbanked` is the
        # normal state — deleted workouts can never be fetched.
        wkcov = activity_archive.workouts_coverage(conn)
        log(f"  workouts   : {wkcov['banked']}/{wkcov['referenced']} referenced "
            f"definitions banked"
            + (f", {wkcov['unbanked']} unbanked" if wkcov["unbanked"] else ""))

        # Courses are opt-in (the plan's race names one or it does not), so an
        # empty table is the normal state and never a failure.
        krcov = activity_archive.course_coverage(conn, course_lens.COURSE_LENS_VERSION)
        log(f"  course lens: {krcov['courses']} courses ({krcov['mapped']} with basemap)"
            + (f", latest race {krcov['latest_race']}" if krcov["latest_race"] else "")
            + (f", {krcov['stale']} stale-version rows" if krcov["stale"] else ""))
        try:
            ins = insight_metrics.assemble_insights(conn, TODAY)
            with_data = sum(1 for m in ins["efficiency"]["monthly"]
                            if m["paceSecPerKm"] is not None)
            log(f"  insights   : {len(ins['efficiency']['monthly'])} months "
                f"({with_data} with data), {len(ins['trajectory']['weekly'])} weeks, "
                f"{len(ins['recordsFeed'])} recent records")
        except Exception as ex:  # noqa: BLE001 — verify reports, it doesn't crash
            log(f"  insights   : not assemblable ({type(ex).__name__}: {ex})")

        for key in ("schema_version", "backfill_completed_at", "last_append_at"):
            val = activity_archive.get_meta(conn, key)
            if val:
                log(f"  {key:<21}: {val}")

        failures = []
        expected = activity_archive.get_meta(conn, "expected_activity_count")
        if expected and cov["total"] < int(expected):
            failures.append(f"activity count regressed: {cov['total']} < expected {expected}")
        exp_earliest = activity_archive.get_meta(conn, "expected_earliest")
        if exp_earliest and (cov["earliest"] is None or cov["earliest"] > exp_earliest):
            failures.append(f"earliest activity regressed: {cov['earliest']} > expected {exp_earliest}")
        # Distilled coverage regressions (progress-views design D5). A fully
        # undistilled archive is pre-v4, not a regression — but a partial pass,
        # or a count below the ratchet, means distillation fell behind the raw
        # detail it derives from.
        if dcov["distilled"] and dcov["missing"] > 0:
            failures.append(f"distilled coverage regressed: {dcov['missing']} detailed runs "
                            f"without distilled detail (sync should have distilled them)")
        exp_distilled = activity_archive.get_meta(conn, "expected_distilled_runs")
        if exp_distilled and dcov["distilled"] < int(exp_distilled):
            failures.append(f"distilled coverage regressed: {dcov['distilled']} distilled "
                            f"runs < expected {exp_distilled}")
        # Stream coverage regressions (run-detail design D1). A fully
        # unstreamed archive is pre-v6, not a regression — but a partial pass,
        # or a count below the ratchet, means the stream distiller fell behind
        # the raw detail it derives from.
        if scov["streamed"] and scov["missing"] > 0:
            failures.append(f"stream coverage regressed: {scov['missing']} detailed runs "
                            f"without streams (sync should have distilled them)")
        exp_streamed = activity_archive.get_meta(conn, "expected_streamed_runs")
        if exp_streamed and scov["streamed"] < int(exp_streamed):
            failures.append(f"stream coverage regressed: {scov['streamed']} streamed "
                            f"runs < expected {exp_streamed}")
        # Wellness coverage regressions (wellness-archive design D3/D4). Ratcheted
        # on the backfill's own completion marker, not on the presence of rows:
        # the nightly sync starts stamping `fetched_at` the moment it deploys, so
        # gating on rows alone would fail every check until the backfill has run.
        # Once the backfill claims full coverage, a gap is a genuine regression.
        if activity_archive.get_meta(conn, "wellness_backfill_completed_at") and wcov["gaps"]:
            failures.append(f"wellness coverage regressed: {len(wcov['gaps'])} dates never "
                            f"fetched (first: {wcov['gaps'][0]})")
        # Metrics coverage regressions (design D11). A completely empty
        # run_metrics table is a pre-engine archive, not a regression — but
        # stale-version leftovers or a partial extraction after a sync are.
        if mcov["stale"]:
            failures.append(f"metrics coverage regressed: {mcov['stale']} run_metrics rows "
                            f"at a stale version (sync should have recomputed them)")
        if mcov["at_version"] and mcov["missing"] > 0:
            failures.append(f"metrics coverage regressed: {mcov['missing']} detailed runs "
                            f"without a v{insight_metrics.METRICS_VERSION} row")
        # Compliance coverage regressions (coach-loop). An empty table is a
        # pre-coach-loop archive, not a regression — but stale-version rows
        # after a sync, or fewer scored weeks than the ratchet, are.
        if ccov["stale"]:
            failures.append(f"compliance coverage regressed: {ccov['stale']} rows at a "
                            f"stale version (sync should have rescored them)")
        exp_weeks = activity_archive.get_meta(conn, "expected_compliance_weeks")
        if exp_weeks and ccov["weeks_scored"] < int(exp_weeks):
            failures.append(f"compliance coverage regressed: {ccov['weeks_scored']} scored "
                            f"weeks < expected {exp_weeks}")
        # Block-lens coverage regressions (add-block-lens). An empty table is a
        # pre-lens archive, not a regression — but stale-version rows after a
        # sync are (the version bump's self-heal should have recomputed them).
        if bcov["stale"]:
            failures.append(f"block lens coverage regressed: {bcov['stale']} rows at a "
                            f"stale version (sync should have recomputed them)")
        for f in failures:
            warn(f"VERIFY FAILED — {f}")
        if not failures:
            log("✓ archive verification passed")
        return 1 if failures else 0
    finally:
        conn.close()


def main() -> None:
    p = argparse.ArgumentParser(description="SPLITS Garmin sync")
    p.add_argument("--backfill", action="store_true",
                   help="pull the FULL account history into the activity archive "
                        "(one-time; idempotent and resumable)")
    p.add_argument("--backfill-wellness", action="store_true",
                   help="pull the FULL wellness history (sleep + HRV raw payloads) "
                        "into the archive (one-time; idempotent and resumable)")
    p.add_argument("--since", metavar="YYYY-MM-DD",
                   help="lower bound for --backfill-wellness, so a long backfill "
                        "can be spread across nights")
    p.add_argument("--backfill-maps", action="store_true",
                   help="fetch OSM basemap tiles for every archived GPS run "
                        "(no Garmin login; throttled per the OSM tile policy; "
                        "idempotent and resumable)")
    p.add_argument("--backfill-laps", action="store_true",
                   help="fetch lap DTOs for every multi-lap archived run "
                        "(one-time catch-up for a pre-v11 archive)")
    p.add_argument("--backfill-workouts", action="store_true",
                   help="fetch the workout definition behind every archived "
                        "run that references one (one-time catch-up for a "
                        "pre-v12 archive; throttled, resumable)")
    p.add_argument("--rescore-intervals", action="store_true",
                   help="treat the zone edges as changed: rescore every interval "
                        "document and re-derive distilled copies, then exit "
                        "(offline - no Garmin login)")
    p.add_argument("--verify-archive", action="store_true",
                   help="report archive coverage and exit non-zero on regression "
                        "(offline — no Garmin login)")
    args = p.parse_args()

    if args.verify_archive:
        raise SystemExit(verify_archive())
    if args.rescore_intervals:
        conn = activity_archive.open_archive(DATA_DIR)
        try:
            stats = derive_intervals(conn, rescore=True)
        finally:
            conn.close()
        log(f"✓ rescore-intervals: {stats['scored']} documents rescored, "
            f"{stats['invalidated']} distilled copies invalidated")
        raise SystemExit(0)
    if args.backfill_maps:      # OSM only — no Garmin connect() needed
        run_maps_backfill()
        return

    client = connect()
    if args.backfill:
        run_backfill(client)
        return
    if args.backfill_wellness:
        run_wellness_backfill(client, since=args.since)
        return
    if args.backfill_laps:
        run_laps_backfill(client)
        return
    if args.backfill_workouts:
        run_workouts_backfill(client)
        return

    # Order per insight-metrics design D8 + coach-loop design D6 (+ course-lens
    # D8 + add-interval-lens D6): archive, intervals, metrics, compliance
    # (whose second half derives the block lens — both moved into
    # coach_pass.derive) and the course lens all run BEFORE build_data so
    # insights include today's run and the compliance, blockLens and
    # courseLens blocks land in the contract; the briefing renders strictly
    # AFTER the write. Intervals runs right after archive (it only reads the
    # streams that step just wrote and has no garmin-data.js key of its own
    # yet). Every step is safe()-wrapped, so garmin-data.js is written with
    # every existing key even if all of them fail.
    acts = load_activities(client)
    safe(lambda: archive_step(client, acts), None, "archive step")
    # workouts BEFORE intervals: a run archived tonight should be scored with
    # its prescription in hand on the same sync (add-workout-prior D5).
    safe(lambda: workouts_step(client), None, "workouts step")
    # distill AFTER workouts + laps, BEFORE intervals and build_data
    # (fix-distill-parity D3): tonight's run is distilled with its laps and
    # its prescription in hand, never stream-only.
    safe(distill_step, None, "distill step")
    safe(intervals_step, None, "intervals step")
    pred_doc = fetch_raw_predictions(client)
    safe(lambda: metrics_step(client, pred_doc), None, "metrics step")
    safe(compliance_step, None, "compliance step")
    safe(lambda: course_lens_step(client), None, "course lens step")
    sleep_raw: list = []
    shelf_acts = safe(_load_shelf_acts, [], "shelf projection")
    data = build_data(client, acts, pred_doc, sleep_raw_out=sleep_raw,
                      shelf_acts=shelf_acts)
    validate(data)
    OUTPUT_PATH.write_text(build_garmin_data_js(data), encoding="utf-8")
    log(f"✓ wrote {OUTPUT_PATH.name} — reload the dashboard to see it.")
    safe(lambda: briefing_step(data), None, "coach briefing")
    safe(lambda: wellness_step(client, data.get("readiness") or {}, sleep_raw), None, "wellness banking")


if __name__ == "__main__":
    main()
