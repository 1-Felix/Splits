// Web server for the SPLITS dashboard: static files + a thin sync/status API.
//
//   pnpm dev            → serves this folder on http://localhost:8000
//   PORT=3000 pnpm dev  → pick a different port
//
// Responsibilities:
//   • Serve the dashboard and its app modules from this directory (the image).
//   • Serve the two DATA files (garmin-data.js, plan-data.js) from the data dir
//     (a mounted volume in the container; this folder in local dev).
//   • POST /api/sync   → run sync_garmin.py once (single-flight), report result.
//   • GET  /api/status → { syncing, lastSync, lastResult } for the dashboard.
//
// The dashboard never talks to Garmin — it imports running-data.js, which merges
// the data files. This server just produces/serves those files.

import "./load-env.mjs"; // MUST be first — loads .env before the process.env reads below
import { createServer } from "node:http";
import { readFile, writeFile, rename, unlink, stat } from "node:fs/promises";
import { spawn } from "node:child_process";
import { timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { hashPlan, validatePlanText } from "./plan-io.mjs";
import { validateRunPayload, bankRun, validateRhrPayload, bankRhr } from "./ingest-store.mjs";
import { isRunType } from "./sport-kinds.js";

const ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));
const PORT = Number(process.env.PORT) || 8000;

// Clean page routes (progress-views design D7): every page is its own
// .dc.html served directly — no redirect chains. Adding a page is one file
// plus one line here; the original file paths keep working as static files.
const PAGES = {
  "/": "/Running Dashboard.dc.html",
  "/progress": "/progress.dc.html",
  "/archive": "/archive.dc.html",
  "/compare": "/compare.dc.html",   // compared runs come from ?ids=… (archive-browser D1)
  "/course": "/course.dc.html",     // the race course profile + pace plan (add-course-lens)
};

// Where personal data lives. The container sets SPLITS_DATA_DIR=/data (the
// mounted volume); when unset, it falls back to the project dir so `pnpm dev`
// works unchanged. (No /data auto-detect — that misfires on Windows, where
// "/data" resolves to C:\data.)
const DATA_DIR = process.env.SPLITS_DATA_DIR
  ? resolve(process.env.SPLITS_DATA_DIR)
  : ROOT;

// Files served from DATA_DIR rather than the image. Everything else is app code.
const DATA_FILES = new Set(["/garmin-data.js", "/plan-data.js"]);

// Interpreter for the sync script. Container sets python3; override for Windows.
const PYTHON = process.env.SPLITS_PYTHON || "python3";

// Auto-sync cadence (in-process — no cron daemon needed; honors the container TZ
// because Node's Date uses process.env.TZ).
//   SYNC_ON_BOOT=off       → skip the boot sync
//   SYNC_AT=HH:MM | off    → daily sync at this local time (default 04:00)
//   SYNC_STALE_HOURS=N     → boot sync only if telemetry is older than N hours
const SYNC_ON_BOOT = (process.env.SYNC_ON_BOOT || "on").toLowerCase() !== "off";
const SYNC_AT = process.env.SYNC_AT || "04:00";
const STALE_HOURS = Number(process.env.SYNC_STALE_HOURS || 18);

// Plan push (PUT /api/plan). OFF unless a token is set — a self-host that doesn't opt in
// never exposes a write endpoint (the route simply 404s like any unknown path).
const PLAN_TOKEN = process.env.SPLITS_PLAN_TOKEN || "";
const PLAN_MAX_BYTES = 512 * 1024;
let planSeq = 0;

// Run ingest (POST /api/ingest). OFF unless a token is set — same opt-in shape as
// plan push, so an instance that doesn't ingest never exposes the route (it 404s).
// HR sample series make a run payload larger than a plan, hence a roomier cap.
const INGEST_TOKEN = process.env.SPLITS_INGEST_TOKEN || "";
const INGEST_MAX_BYTES = 1024 * 1024;
// The ingest builder script + a watchdog ceiling: a hung builder is killed after
// this many seconds so the single-flight latch can't wedge every future rebuild.
// SPLITS_BUILDER is overridable for tests (points the spawn at a stand-in script).
const BUILDER = process.env.SPLITS_BUILDER || "ingest_builder.py";
const BUILD_TIMEOUT_S = Number(process.env.SPLITS_BUILD_TIMEOUT_S || 120);

// Archive API (GET /api/archive/…). The database normally sits in the data dir;
// SPLITS_ARCHIVE_DIR points dev-against-a-mounted-data-dir at a LOCAL archive
// copy instead — SQLite over an SMB mount is unsupported (see README).
const ARCHIVE_DIR = process.env.SPLITS_ARCHIVE_DIR
  ? resolve(process.env.SPLITS_ARCHIVE_DIR)
  : DATA_DIR;
const ARCHIVE_DB = join(ARCHIVE_DIR, "activity-archive.db");
const ARCHIVE_PAGE_DEFAULT = 50;
const ARCHIVE_PAGE_MAX = 100;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
  // the installable shell (mobile-chrome): served with its own media type, or
  // the browser declines to parse it
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".py": "text/plain; charset=utf-8",
};

// ── sync state (single-flight) ────────────────────────────────────────────────
let syncing = false;
let lastResult = null; // { ok, code, at, error } of the most recent sync attempt

// ── response compression (design D4) ─────────────────────────────────────────
// gzip via the built-in node:zlib (the server stays dependency-free) when the
// client advertises it AND the resolved content type is compressible text/JS/
// JSON. Already-compressed types (woff2, images) pass through untouched —
// gzipping them costs CPU and *grows* the body. We never set Content-Length
// ourselves: res.end(buf) lets Node size the exact bytes it sends, so a gzipped
// response can never go out carrying the pre-gzip length (the classic bug).
function acceptsGzip(req) {
  const ae = req.headers["accept-encoding"];
  if (typeof ae !== "string") return false;
  return ae.split(",").some((part) => {
    const seg = part.trim().split(";");
    if (seg[0].toLowerCase() !== "gzip") return false;
    const q = seg.slice(1).map((s) => s.trim()).find((s) => s.toLowerCase().startsWith("q="));
    return !q || Number(q.slice(2)) > 0; // gzip;q=0 means "do not use gzip"
  });
}

function isCompressible(contentType) {
  if (!contentType) return false;
  return /^text\//i.test(contentType)
    || /^application\/javascript\b/i.test(contentType)
    || /^application\/json\b/i.test(contentType)
    || /^application\/[\w.-]+\+json\b/i.test(contentType);  // e.g. manifest+json
}

// Send a fully-buffered response, negotiating gzip. `headers` MUST NOT carry a
// Content-Length — Node derives it from the buffer handed to res.end().
function sendBuffer(req, res, status, headers, body, contentType) {
  const h = { ...headers };
  if (isCompressible(contentType)) {
    h["Vary"] = "Accept-Encoding";
    if (acceptsGzip(req) && body.length > 0) {
      body = gzipSync(body);
      h["Content-Encoding"] = "gzip";
    }
  }
  res.writeHead(status, h);
  res.end(body);
}

function json(req, res, status, body) {
  const payload = Buffer.from(JSON.stringify(body), "utf8");
  sendBuffer(req, res, status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  }, payload, "application/json; charset=utf-8");
}

// Constant-time string compare (equal-length only; unequal lengths are trivially unequal).
function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

// Read a request body as UTF-8, rejecting past `max` bytes (→ err.code === 'TOO_LARGE').
// Once over the cap we stop buffering (bounded memory) but keep draining, so the response
// is sent cleanly after the upload rather than resetting the socket mid-stream.
function readBody(req, max) {
  return new Promise((done, fail) => {
    let size = 0;
    let over = false;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > max) { over = true; return; }
      chunks.push(c);
    });
    req.on("end", () => {
      if (over) {
        const e = new Error("body too large");
        e.code = "TOO_LARGE";
        fail(e);
      } else {
        done(Buffer.concat(chunks).toString("utf8"));
      }
    });
    req.on("error", fail);
  });
}

// Serialize plan writes: run each push after the previous settles, so the version check and
// the rename form one atomic critical section (no read-check-write interleaving) and at most
// one validator child runs at a time.
let planPushChain = Promise.resolve();
function planPushExclusive(fn) {
  const run = planPushChain.then(fn, fn);
  planPushChain = run.then(() => {}, () => {});
  return run;
}

// Serialize run ingests so the store's read-modify-write can't interleave (each
// bank reads the whole file, upserts one run, atomically renames it back).
let ingestChain = Promise.resolve();
function ingestExclusive(fn) {
  const run = ingestChain.then(fn, fn);
  ingestChain = run.then(() => {}, () => {});
  return run;
}

// Version guard → validate → atomic write. Returns { status, body }. Runs inside the mutex.
async function applyPlanPush(body, ifMatch) {
  const planPath = join(DATA_DIR, "plan-data.js");
  const current = await readFile(planPath, "utf8").catch(() => null);
  const currentHash = current != null ? hashPlan(current) : null;
  if (ifMatch == null)
    return { status: 428, body: { ok: false, error: "If-Match required — pull first, or force", version: currentHash } };
  if (ifMatch !== "*" && ifMatch !== currentHash)
    return { status: 409, body: { ok: false, error: "stale — canonical changed since your pull; pull first", version: currentHash } };
  const v = await validatePlanText(body);
  if (!v.ok) return { status: 422, body: { ok: false, error: v.error } };
  const tmp = join(DATA_DIR, `.plan-data.${process.pid}.${planSeq++}.tmp.js`);
  try {
    await writeFile(tmp, body, "utf8");
    await rename(tmp, planPath);
  } catch (e) {
    await unlink(tmp).catch(() => {}); // don't leave the temp behind on a failed write
    throw e;
  }
  return { status: 200, body: { ok: true, bytes: Buffer.byteLength(body), weeks: v.weeks, version: hashPlan(body) } };
}

// ── archive API — a read-only window over activity-archive.db ────────────────
// The API is a window, not an engine (progress-views design D2): it SELECTs
// stored rows, renames fields, filters and paginates — every derived value it
// returns was written by the Python sync. No domain formulas or policy here.
//
// node:sqlite is imported lazily so an older local Node still boots the server
// and serves every page; only the archive routes 503. The database stays in
// DELETE journal mode with the nightly sync as the single writer, so handles
// are per-request read-only opens and SQLITE_BUSY is an honest 503 — the
// server never holds a connection across the sync's write transactions.
let DatabaseSync;   // resolved on first archive request; false = driver absent

async function openArchive() {
  if (DatabaseSync === undefined) {
    DatabaseSync = await import("node:sqlite")
      .then((m) => m.DatabaseSync)
      .catch(() => false);
  }
  if (!DatabaseSync) throw new Error("runtime lacks node:sqlite (Node >= 24 expected)");
  return new DatabaseSync(ARCHIVE_DB, { readOnly: true }); // throws if the file is missing
}

// Promoted columns only — raw summary_json / detail_json are never selected,
// so no response can leak Garmin's raw shapes into the browser. Qualified
// with `a.` (add-interval-lens): the list query below LEFT JOINs run_intervals,
// and both tables carry a start_time_local column, so every use-site needs
// the alias — see ARCHIVE_LIST_SQL and getArchiveActivity, both of which
// alias their FROM as `activities a` to match.
const ARCHIVE_SUMMARY_COLS = `a.activity_id, a.start_time_local, a.type_key, a.name,
  a.distance_m, a.duration_s, a.avg_hr, a.avg_cadence, a.elevation_gain_m`;

function archiveSummaryRow(r) {
  return {
    activityId: r.activity_id,
    startTimeLocal: r.start_time_local,
    type: r.type_key,
    name: r.name,
    distanceM: r.distance_m,
    durationS: r.duration_s,
    avgHr: r.avg_hr,
    avgCadence: r.avg_cadence,
    elevationGainM: r.elevation_gain_m,
    // add-interval-lens: shape + label ride on the list so /archive can chip
    // a page of rows without N document fetches. Omitted (not null) for a
    // run with no run_intervals row — same rule as `map` below.
    ...(r.interval_shape ? { intervalShape: r.interval_shape } : {}),
    ...(r.interval_label ? { intervalLabel: r.interval_label } : {}),
    // sweep-lens-tail M4: the stored document's engine version rides along
    // (parity with block/course), so a consumer can tell a stale document
    // from a current one between an INTERVAL_VERSION bump and the next sync.
    // Exposed, never filtered — availability across a bump is preserved.
    ...(r.interval_lens_version != null ? { intervalLensVersion: r.interval_lens_version } : {}),
  };
}

// add-interval-lens: shape + label ride on the list so /archive can chip a
// page of rows without N document fetches. LEFT JOIN — a run with no document
// is a run with no structure detected yet, not a missing row.
const ARCHIVE_LIST_SQL = `SELECT ${ARCHIVE_SUMMARY_COLS},
  i.shape AS interval_shape, i.label AS interval_label,
  i.lens_version AS interval_lens_version
  FROM activities a LEFT JOIN run_intervals i ON i.activity_id = a.activity_id`;

function listArchiveActivities(db, params) {
  const where = [];
  const args = [];
  const type = params.get("type");
  // add-interval-lens: every condition is qualified with `a.` — run_intervals
  // (joined below as `i`) also carries a start_time_local column, so an
  // unqualified reference is ambiguous the moment both tables are in scope.
  // The COUNT query is aliased `activities a` too, purely to keep this WHERE
  // string usable in both places without a second copy.
  if (type) { where.push("a.type_key = ?"); args.push(type); }
  const year = params.get("year");
  if (year) { where.push("substr(a.start_time_local, 1, 4) = ?"); args.push(year); }
  const from = params.get("from");
  if (from) { where.push("substr(a.start_time_local, 1, 10) >= ?"); args.push(from); }
  const to = params.get("to");
  if (to) { where.push("substr(a.start_time_local, 1, 10) <= ?"); args.push(to); }
  // name search (archive-browser): parameterized substring match; %/_/\ in the
  // query are escaped so they match themselves — never SQL, never wildcards
  const q = params.get("q");
  if (q) {
    where.push("a.name LIKE ? ESCAPE '\\'");
    args.push("%" + q.replace(/[\\%_]/g, "\\$&") + "%");
  }
  const cond = where.length ? "WHERE " + where.join(" AND ") : "";
  const limit = Math.min(Math.max(Number(params.get("limit")) || ARCHIVE_PAGE_DEFAULT, 1), ARCHIVE_PAGE_MAX);
  const offset = Math.max(Number(params.get("offset")) || 0, 0);
  const total = db.prepare(`SELECT COUNT(*) AS n FROM activities a ${cond}`).get(...args).n;
  // the LEFT JOIN needs `a.` on the ORDER BY too: run_intervals also carries
  // a start_time_local column, so the unqualified name is ambiguous once
  // both tables are in scope.
  let rows;
  try {
    rows = db.prepare(
      `${ARCHIVE_LIST_SQL} ${cond}
       ORDER BY a.start_time_local DESC, a.activity_id DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
  } catch (e) {
    // a pre-v11 archive has no run_intervals table — that means no structure
    // detected yet, not an outage; the fallback below is the plain promoted-
    // column query, so intervalShape/intervalLabel simply stay omitted
    if (!/no such table/i.test(String(e && e.message))) throw e;
    rows = db.prepare(
      `SELECT ${ARCHIVE_SUMMARY_COLS} FROM activities a ${cond}
       ORDER BY a.start_time_local DESC, a.activity_id DESC LIMIT ? OFFSET ?`
    ).all(...args, limit, offset);
  }
  return {
    activities: rows.map(archiveSummaryRow),
    total,
    limit,
    offset,
    nextOffset: offset + rows.length < total ? offset + rows.length : null,
  };
}

// Run-metrics rows over a bounded date range (chart-drill D4): running
// activities' promoted identity columns LEFT-JOINed with their stored
// run_metrics band-aggregate and display columns — verbatim, newest-first.
// The endpoint exists to explain ONE period (a contribution panel's month),
// not to bulk-export, hence the hard span cap and no pagination. Returns
// { status, body } so the caller can express 400s without exceptions.
const RUN_METRICS_MAX_SPAN_DAYS = 92;

function listRunMetrics(db, params) {
  const from = params.get("from");
  const to = params.get("to");
  if (!from || !to) {
    return { status: 400, body: { ok: false, error: "from and to are required (YYYY-MM-DD)" } };
  }
  const t0 = Date.parse(from + "T00:00:00Z");
  const t1 = Date.parse(to + "T00:00:00Z");
  if (!Number.isFinite(t0) || !Number.isFinite(t1) || t1 < t0) {
    return { status: 400, body: { ok: false, error: "from/to must be dates with from <= to" } };
  }
  if ((t1 - t0) / 86400000 > RUN_METRICS_MAX_SPAN_DAYS) {
    return { status: 400, body: { ok: false, error: `span exceeds ${RUN_METRICS_MAX_SPAN_DAYS} days — this endpoint explains one period, not the whole archive` } };
  }
  // mirrors the Python side's run-type SQL (activity_archive._RUN_TYPE_SQL)
  const runType = "(a.type_key LIKE '%run%' AND a.type_key NOT LIKE '%cycling%')";
  const identityCols = `a.activity_id, a.start_time_local, a.type_key, a.name,
       a.distance_m, a.duration_s`;
  const metricCols = `m.refhr_time_s, m.refhr_dist_m, m.refhr_pace_s_per_km,
       m.refpace_time_s, m.refpace_cadence_spm, m.metrics_version`;
  const cond = `WHERE ${runType}
       AND substr(a.start_time_local, 1, 10) >= ? AND substr(a.start_time_local, 1, 10) <= ?
     ORDER BY a.start_time_local DESC, a.activity_id DESC`;
  let rows;
  try {
    rows = db.prepare(
      `SELECT ${identityCols}, ${metricCols}
       FROM activities a
       LEFT JOIN run_metrics m ON m.activity_id = a.activity_id
       ${cond}`).all(from, to);
  } catch (e) {
    // a pre-insight-metrics archive has no run_metrics table — that means
    // "nothing analysed yet", never an outage; anything else 503s upstream
    if (!/no such table/i.test(String(e && e.message))) throw e;
    rows = db.prepare(`SELECT ${identityCols} FROM activities a ${cond}`).all(from, to);
  }
  return {
    status: 200,
    body: {
      from, to,
      runs: rows.map((r) => ({
        activityId: r.activity_id,
        startTimeLocal: r.start_time_local,
        name: r.name,
        distanceM: r.distance_m,
        durationS: r.duration_s,
        isTreadmill: r.type_key === "treadmill_running",
        refhrTimeS: r.refhr_time_s ?? null,
        refhrDistM: r.refhr_dist_m ?? null,
        refhrPaceSPerKm: r.refhr_pace_s_per_km ?? null,
        refpaceTimeS: r.refpace_time_s ?? null,
        refpaceCadenceSpm: r.refpace_cadence_spm ?? null,
        metricsVersion: r.metrics_version ?? null,
      })),
    },
  };
}

// Block-lens rows (add-block-lens D5): promoted columns + the headline
// summary slice the Python engine EMBEDDED in the stored document — lifted,
// never derived. A pre-v9 archive has no block_lens table: that means "no
// lens yet", never an outage.
function listArchiveBlocks(db) {
  let rows;
  try {
    rows = db.prepare(
      `SELECT race_date, race_name, lens_version, is_complete, updated_at, block_json
       FROM block_lens ORDER BY race_date DESC`).all();
  } catch (e) {
    if (!/no such table/i.test(String(e && e.message))) throw e;
    rows = [];
  }
  return {
    blocks: rows.map((r) => {
      let summary = null;
      try { summary = JSON.parse(r.block_json).summary || null; } catch { /* summary stays null */ }
      return {
        raceDate: r.race_date,
        raceName: r.race_name,
        lensVersion: r.lens_version,
        isComplete: Boolean(r.is_complete),
        updatedAt: r.updated_at,
        summary,
      };
    }),
  };
}

function getArchiveActivity(db, id) {
  const r = db.prepare(
    `SELECT ${ARCHIVE_SUMMARY_COLS}, max_hr, detail_distilled_json
     FROM activities a WHERE a.activity_id = ?`).get(id);
  if (!r) return null;
  // planned-vs-actual and this run's best efforts are plain SELECTs over rows
  // the sync already scored (run-detail D5) — renamed, never derived. Guarded:
  // a pre-v3/pre-metrics archive simply has no such table, which means no plan
  // and no bests, not an outage.
  let plan = null;
  try {
    // SELECT * on purpose (add-plan-prescription): serve opens the archive
    // read-only and never migrates, so right after a deploy the table may not
    // carry quality_json yet — a named-column SELECT would throw and take the
    // whole plan card with it. Missing column → absent field, nothing more.
    const p = db.prepare(
      `SELECT * FROM plan_compliance WHERE activity_id = ?
       ORDER BY date LIMIT 1`).get(id);
    if (p) {
      let quality;
      if (p.quality_json) {
        try { quality = JSON.parse(p.quality_json); } catch { /* malformed → absent */ }
      }
      plan = {
        date: p.date, wk: p.wk,
        plannedKind: p.planned_kind, plannedKm: p.planned_km,
        plannedLoad: p.planned_load, plannedTitle: p.planned_title,
        status: p.status, reason: p.reason,
        actualKm: p.actual_km, actualPaceS: p.actual_pace_s, actualHr: p.actual_hr,
        // add-plan-prescription D5: the rep-level verdict, OMITTED when absent
        ...(quality ? { quality } : {}),
        // honest-compliance D3: a time-scored day carries both sides of the
        // comparison in seconds. Absent on every distance-scored day, and
        // undefined on an archive predating schema v15 — the SELECT * above
        // is what makes that safe.
        ...(p.planned_s != null ? { plannedS: p.planned_s, actualS: p.actual_s } : {}),
      };
    }
  } catch { /* no plan_compliance table in this archive */ }
  let bests = null;
  try {
    const b = db.prepare(
      `SELECT best_1k_s, best_mile_s, best_5k_s, best_10k_s, best_half_s
       FROM run_metrics WHERE activity_id = ?`).get(id);
    if (b) {
      bests = {
        best1kS: b.best_1k_s, bestMileS: b.best_mile_s, best5kS: b.best_5k_s,
        best10kS: b.best_10k_s, bestHalfS: b.best_half_s,
      };
    }
  } catch { /* no run_metrics table in this archive */ }
  // the run's basemap rect + crop (route-basemap): plain SELECT over the row
  // the sync's map step wrote; a pre-v8 archive has no table — no map, not an
  // outage. The field is OMITTED (not null) when absent, per the API spec.
  let map;
  try {
    const t = db.prepare(
      `SELECT z, x0, y0, x1, y1, crop_x, crop_y, crop_size
       FROM activity_maps WHERE activity_id = ?`).get(id);
    if (t) {
      map = { z: t.z, x0: t.x0, y0: t.y0, x1: t.x1, y1: t.y1,
              cropX: t.crop_x, cropY: t.crop_y, cropSize: t.crop_size };
    }
  } catch { /* no activity_maps table in this archive */ }
  // the run's interval document (add-interval-lens): stored TEXT parsed once
  // and returned as the object it is. A pre-v11 archive has no table — that
  // means no structure, not an outage. OMITTED (not null) when absent.
  let intervals;
  let lensVersion;
  try {
    const iv = db.prepare(
      "SELECT doc_json, lens_version FROM run_intervals WHERE activity_id = ?").get(id);
    if (iv && iv.doc_json) {
      intervals = JSON.parse(iv.doc_json);
      // sweep-lens-tail M4: the stored row's version rides beside the
      // document (parity with block/course) — exposed, never filtered.
      lensVersion = iv.lens_version;
    }
  } catch { /* no run_intervals table in this archive */ }
  // activity-detail: a session's page shows how fresh that day began — the
  // day's wellness row, renamed columns, never derived. Runs never get it, so
  // their response stays byte-identical. SELECT * for the plan card's reason:
  // a v1 table (no v5 columns) or none at all must not cost the response.
  let day;
  if (!isRunType(r.type_key)) {
    try {
      const w = db.prepare("SELECT * FROM daily_wellness WHERE date = ?")
        .get(String(r.start_time_local || "").slice(0, 10));
      if (w) {
        const d = {};
        for (const [key, col] of DAY_COLUMNS) if (w[col] != null) d[key] = w[col];
        if (Object.keys(d).length) day = d;
      }
    } catch { /* no daily_wellness table in this archive */ }
  }
  return {
    ...archiveSummaryRow(r),
    maxHr: r.max_hr,
    // stored verbatim — the sync's distiller wrote it; never recomputed here
    detail: r.detail_distilled_json ? JSON.parse(r.detail_distilled_json) : null,
    plan,
    bests,
    ...(map ? { map } : {}),
    ...(intervals ? { intervals, lensVersion } : {}),
    ...(day ? { day } : {}),
  };
}

const DAY_COLUMNS = [
  ["sleepScore", "sleep_score"], ["sleepHours", "sleep_hours"], ["restingHr", "resting_hr"],
  ["hrvLastNight", "hrv_last_night"], ["hrvWeeklyAvg", "hrv_weekly_avg"], ["hrvStatus", "hrv_status"],
];

async function handleArchive(req, res, pathname, url) {
  if (req.method !== "GET") { json(req, res, 405, { ok: false, error: "use GET" }); return; }
  let db;
  try {
    db = await openArchive();
  } catch {
    // pages and other APIs keep working either way. A db file that doesn't
    // exist at all is "this instance has no archive" (404 — e.g. ingest-fed
    // instances), not an outage; an existing-but-unopenable db is a 503.
    const provisioned = Boolean(await stat(ARCHIVE_DB).catch(() => null));
    json(req, res, provisioned ? 503 : 404,
      { ok: false, error: provisioned ? "archive unavailable" : "no archive on this instance" });
    return;
  }
  try {
    if (pathname === "/api/archive/activities") {
      json(req, res, 200, listArchiveActivities(db, url.searchParams));
      return;
    }
    if (pathname === "/api/archive/run-metrics") {
      const out = listRunMetrics(db, url.searchParams);
      json(req, res, out.status, out.body);
      return;
    }
    // /api/archive/blocks[/:raceDate] — the block-lens window (add-block-lens
    // D5). The single-block document is the stored block_json TEXT served
    // VERBATIM, like streams — never parsed and reserialised.
    if (pathname === "/api/archive/blocks") {
      json(req, res, 200, listArchiveBlocks(db));
      return;
    }
    if (pathname.startsWith("/api/archive/blocks/")) {
      const bm = /^\/api\/archive\/blocks\/(\d{4}-\d{2}-\d{2})$/.exec(pathname);
      let row;
      try {
        row = bm ? db.prepare("SELECT block_json FROM block_lens WHERE race_date = ?")
          .get(bm[1]) : undefined;
      } catch (e) {
        // a pre-v9 archive has no block_lens table — "no such block", not an outage
        if (!/no such table/i.test(String(e && e.message))) throw e;
        row = undefined;
      }
      if (!row) { json(req, res, 404, { ok: false, error: "unknown block" }); return; }
      sendBuffer(req, res, 200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      }, Buffer.from(row.block_json, "utf8"), "application/json; charset=utf-8");
      return;
    }
    // /api/archive/course/:courseId — the stored course document, verbatim
    // (add-course-lens). SELECT and shape only: the profile, the calibrated
    // model and the pace factors were all derived at sync time. A pre-v10
    // archive has no courses table — that is "unknown course", not an outage.
    if (pathname.startsWith("/api/archive/course/")) {
      const cm = /^\/api\/archive\/course\/(\d+)$/.exec(pathname);
      let row;
      try {
        row = cm ? db.prepare(
          "SELECT course_id, course_name, race_date, distance_m, gain_m, loss_m, " +
          "       bbox_json, lens_version, lens_json, update_date, updated_at " +
          "FROM courses WHERE course_id = ?").get(Number(cm[1])) : undefined;
      } catch (e) {
        if (!/no such table/i.test(String(e && e.message))) throw e;
        row = undefined;
      }
      if (!row) { json(req, res, 404, { ok: false, error: "unknown course" }); return; }
      let map = null;
      try {
        map = db.prepare(
          "SELECT z, x0, y0, x1, y1, crop_x AS cropX, crop_y AS cropY, " +
          "       crop_size AS cropSize FROM course_maps WHERE course_id = ?")
          .get(Number(cm[1])) || null;
      } catch (e) {
        if (!/no such table/i.test(String(e && e.message))) throw e;
      }
      const doc = Object.assign(JSON.parse(row.lens_json), {
        courseId: row.course_id, courseName: row.course_name,
        raceDate: row.race_date, distanceM: row.distance_m,
        gainM: row.gain_m, lossM: row.loss_m,
        bbox: JSON.parse(row.bbox_json), lensVersion: row.lens_version,
        updateDate: row.update_date, updatedAt: row.updated_at, map,
      });
      json(req, res, 200, doc);
      return;
    }
    // /api/archive/tiles/:z/:x/:y.png — stored OSM tile blobs, verbatim
    // (route-basemap). Immutable by construction (the fetch step never
    // replaces a stored tile), hence the year-long cache. A pre-v8 archive
    // has no map_tiles table: that is "no tiles yet", never an outage.
    const tm = /^\/api\/archive\/tiles\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(pathname);
    if (tm) {
      let row;
      try {
        row = db.prepare("SELECT png FROM map_tiles WHERE z = ? AND x = ? AND y = ?")
          .get(Number(tm[1]), Number(tm[2]), Number(tm[3]));
      } catch (e) {
        if (!/no such table/i.test(String(e && e.message))) throw e;
        row = undefined;
      }
      if (!row) { json(req, res, 404, { ok: false, error: "unknown tile" }); return; }
      sendBuffer(req, res, 200, {
        "Content-Type": "image/png",
        "Cache-Control": "public, max-age=31536000, immutable",
      }, Buffer.from(row.png), "image/png");
      return;
    }
    if (pathname.startsWith("/api/archive/tiles/")) {
      json(req, res, 404, { ok: false, error: "unknown tile" });
      return;
    }
    // /api/archive/activities/:id and …/:id/streams — the parse accepts the
    // suffix while keeping the ^\d+$ guard on the id itself (run-detail 4.1)
    const rest = pathname.slice("/api/archive/activities/".length);
    const m = /^(\d+)(\/streams)?$/.exec(rest);
    if (!m) { json(req, res, 404, { ok: false, error: "unknown activity" }); return; }
    const id = Number(m[1]);
    if (m[2]) {
      // streams: the stored columnar TEXT served VERBATIM — never parsed,
      // never reshaped (the API stays a window, not an engine); gzip comes
      // from sendBuffer's negotiation, which is what makes 105 KB cost ~29 KB
      let row;
      try {
        row = db.prepare(
          "SELECT detail_streams_json FROM activities WHERE activity_id = ?").get(id);
      } catch (e) {
        // a pre-v6 archive has no streams column — that's "no streams", not
        // an outage; anything else (BUSY, corruption) falls to the 503 below
        if (/no such column/i.test(String(e && e.message))) {
          json(req, res, 404, { ok: false, error: "no streams for this activity" });
          return;
        }
        throw e;
      }
      if (!row) { json(req, res, 404, { ok: false, error: "unknown activity" }); return; }
      if (!row.detail_streams_json) {
        json(req, res, 404, { ok: false, error: "no streams for this activity" });
        return;
      }
      sendBuffer(req, res, 200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
      }, Buffer.from(row.detail_streams_json, "utf8"), "application/json; charset=utf-8");
      return;
    }
    const activity = getArchiveActivity(db, id);
    if (!activity) { json(req, res, 404, { ok: false, error: "unknown activity" }); return; }
    json(req, res, 200, activity);
  } catch {
    // SQLITE_BUSY under the sync's write lock, or any other read failure:
    // an honest 503, never a partial payload
    json(req, res, 503, { ok: false, error: "archive unavailable" });
  } finally {
    if (db) try { db.close(); } catch { /* already closed */ }
  }
}

// Last successful sync = mtime of the telemetry file (survives restarts because
// it lives in the volume). Null if it has never been written.
async function lastSyncTime() {
  const info = await stat(join(DATA_DIR, "garmin-data.js")).catch(() => null);
  return info ? info.mtime.toISOString() : null;
}

// Run sync_garmin.py once. Always resolves (soft-fail) — never throws, so a bad
// sync can't crash the server. Returns a structured result.
function runSync() {
  return new Promise((done) => {
    let stderr = "";
    let child;
    try {
      child = spawn(PYTHON, ["sync_garmin.py"], {
        cwd: ROOT,
        env: process.env,
        windowsHide: true,
      });
    } catch (err) {
      done({ ok: false, code: null, at: new Date().toISOString(), error: String(err && err.message || err) });
      return;
    }
    child.stderr && child.stderr.on("data", (d) => { stderr += d.toString(); if (stderr.length > 4000) stderr = stderr.slice(-4000); });
    child.stdout && child.stdout.on("data", (d) => process.stdout.write(d));
    child.on("error", (err) => {
      done({ ok: false, code: null, at: new Date().toISOString(), error: String(err && err.message || err) });
    });
    child.on("close", (code) => {
      done({
        ok: code === 0,
        code,
        at: new Date().toISOString(),
        error: code === 0 ? null : (stderr.trim().split("\n").slice(-6).join("\n") || `sync exited with code ${code}`),
      });
    });
  });
}

// Rebuild garmin-data.js from the banked ingest store (ingest_builder.py), single-
// flight. Fire-and-forget + soft-fail: banking is the durable truth, the build is a
// derived view — a build failure never fails the ingest, and a later ingest or the
// next boot rebuilds. A rebuild requested mid-build coalesces into one follow-up run.
let building = false;
let buildPending = false;
function triggerBuild() {
  if (building) { buildPending = true; return; }
  building = true;
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    building = false;
    if (buildPending) { buildPending = false; triggerBuild(); }
  };
  let child;
  try {
    child = spawn(PYTHON, [BUILDER], { cwd: ROOT, env: process.env, windowsHide: true });
  } catch (e) {
    console.error("build spawn failed:", e && e.message);
    settle();
    return;
  }
  // Watchdog: kill a hung builder. Settling waits for 'close' — the killed
  // process must actually exit before a coalesced follow-up build may spawn,
  // or two builders would contend for the same archive db. SIGKILL escalation
  // guarantees 'close' fires even if the builder ignores the polite kill.
  const watchdog = setTimeout(() => {
    console.error(`build timed out after ${BUILD_TIMEOUT_S}s — killing builder`);
    try { child.kill(); } catch { /* already gone */ }
    const force = setTimeout(() => {
      console.error("builder ignored SIGTERM — sending SIGKILL");
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
    }, 10000);
    force.unref && force.unref();
    child.once("close", () => clearTimeout(force));
  }, BUILD_TIMEOUT_S * 1000);
  watchdog.unref && watchdog.unref();
  child.on("error", (e) => { console.error("build error:", e && e.message); clearTimeout(watchdog); settle(); });
  child.stderr && child.stderr.on("data", (d) => process.stderr.write(d));
  child.stdout && child.stdout.on("data", (d) => process.stdout.write(d));
  child.on("close", (code) => { if (code) console.error(`build exited ${code}`); clearTimeout(watchdog); settle(); });
}

// Trigger a sync, honoring single-flight. Returns the result (or already-running).
async function triggerSync() {
  if (syncing) return { ok: false, status: "already-running" };
  syncing = true;
  try {
    lastResult = await runSync();
    return lastResult;
  } finally {
    syncing = false;
  }
}

// Telemetry is stale if it's missing or older than STALE_HOURS.
async function isStale() {
  const iso = await lastSyncTime();
  if (!iso) return true;
  return Date.now() - new Date(iso).getTime() > STALE_HOURS * 3600 * 1000;
}

// On boot, sync in the background when data is missing/stale (soft-fail) so a
// fresh deploy isn't stuck on demo data — without blocking server startup.
async function bootSync() {
  if (!SYNC_ON_BOOT) { console.log("  boot sync disabled (SYNC_ON_BOOT=off)"); return; }
  if (!(await isStale())) { console.log("  boot sync skipped (telemetry is fresh)"); return; }
  console.log("  boot sync: telemetry missing/stale — syncing in background…");
  triggerSync().then((r) => console.log(r.ok ? "  boot sync ok" : `  boot sync failed: ${r.error || r.status}`));
}

// Daily sync at SYNC_AT (local time). Reschedules itself after each run.
function scheduleDailySync() {
  if (SYNC_AT.toLowerCase() === "off") { console.log("  daily sync disabled (SYNC_AT=off)"); return; }
  const m = /^(\d{1,2}):(\d{2})$/.exec(SYNC_AT.trim());
  if (!m) { console.warn(`  SYNC_AT='${SYNC_AT}' invalid (want HH:MM) — daily sync off`); return; }
  const hh = Number(m[1]), mm = Number(m[2]);
  const tick = () => {
    const now = new Date();
    const next = new Date(now);
    next.setHours(hh, mm, 0, 0);
    if (next <= now) next.setDate(next.getDate() + 1);
    const ms = next - now;
    console.log(`  next daily sync: ${next.toString()} (~${Math.round(ms / 360000) / 10}h)`);
    setTimeout(() => {
      triggerSync()
        .then((r) => console.log(r.ok ? "  daily sync ok" : `  daily sync failed: ${r.error || r.status}`))
        .finally(tick);
    }, ms);
  };
  tick();
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    let pathname = decodeURIComponent(url.pathname);

    // ── API ──────────────────────────────────────────────────────────────────
    if (pathname === "/api/sync") {
      if (req.method !== "POST") { json(req, res, 405, { ok: false, error: "use POST" }); return; }
      const result = await triggerSync();
      json(req, res, result.status === "already-running" ? 409 : result.ok ? 200 : 502, result);
      return;
    }
    if (pathname === "/api/status") {
      // ingestFed/archive let the pages fit the instance: an ingest-fed
      // instance has no Garmin sync to offer, and one without an archive db
      // has no archive pages to link to.
      json(req, res, 200, {
        syncing, lastSync: await lastSyncTime(), lastResult,
        ingestFed: Boolean(INGEST_TOKEN),
        archive: Boolean(await stat(ARCHIVE_DB).catch(() => null)),
      });
      return;
    }
    if (pathname === "/api/archive/activities" || pathname.startsWith("/api/archive/activities/")
        || pathname === "/api/archive/run-metrics" || pathname.startsWith("/api/archive/tiles/")
        || pathname === "/api/archive/blocks" || pathname.startsWith("/api/archive/blocks/")
        || pathname.startsWith("/api/archive/course/")) {
      await handleArchive(req, res, pathname, url);
      return;
    }

    // ── plan push: replace the canonical plan-data.js. Gated on PLAN_TOKEN — when unset
    //    the route falls through to the static handler and 404s, as if it didn't exist.
    if (pathname === "/api/plan" && PLAN_TOKEN) {
      if (req.method !== "PUT") { json(req, res, 405, { ok: false, error: "use PUT" }); return; }
      // auth
      const auth = req.headers["authorization"] || "";
      const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
      if (!safeEqual(token, PLAN_TOKEN)) { json(req, res, 401, { ok: false, error: "unauthorized" }); return; }
      // reject an oversized declared body up front (streaming cap is the fallback)
      const declared = Number(req.headers["content-length"]);
      if (Number.isFinite(declared) && declared > PLAN_MAX_BYTES) {
        json(req, res, 413, { ok: false, error: "body too large" });
        return;
      }
      // body (size-capped)
      let body;
      try {
        body = await readBody(req, PLAN_MAX_BYTES);
      } catch (e) {
        json(req, res, e.code === "TOO_LARGE" ? 413 : 400, { ok: false, error: e.message });
        return;
      }
      // version guard → validate → atomic write, serialized so concurrent pushes can't
      // interleave (a bad or stale push never touches the live file)
      const out = await planPushExclusive(() => applyPlanPush(body, req.headers["if-match"]));
      json(req, res, out.status, out.body);
      return;
    }

    // ── run ingest: bank a pushed Health Connect run (telemetry-ingest). Gated on
    //    SPLITS_INGEST_TOKEN — unset ⇒ the route falls through to the static handler
    //    and 404s, exactly like plan push when its token is unset.
    if (pathname === "/api/ingest" && INGEST_TOKEN) {
      if (req.method !== "POST") { json(req, res, 405, { ok: false, error: "use POST" }); return; }
      const authz = req.headers["authorization"] || "";
      const token = authz.startsWith("Bearer ") ? authz.slice(7) : "";
      if (!safeEqual(token, INGEST_TOKEN)) { json(req, res, 401, { ok: false, error: "unauthorized" }); return; }
      const declared = Number(req.headers["content-length"]);
      if (Number.isFinite(declared) && declared > INGEST_MAX_BYTES) {
        json(req, res, 413, { ok: false, error: "body too large" });
        return;
      }
      let body;
      try {
        body = await readBody(req, INGEST_MAX_BYTES);
      } catch (e) {
        json(req, res, e.code === "TOO_LARGE" ? 413 : 400, { ok: false, error: e.message });
        return;
      }
      let obj;
      try { obj = JSON.parse(body); } catch { json(req, res, 400, { ok: false, error: "body must be JSON" }); return; }
      // Two payload forms ride this endpoint: a run (has sessionUid) and a
      // daily resting-HR series (has restingHeartRate) — banked apart (D12).
      if (obj && typeof obj === "object" && !Array.isArray(obj) && obj.sessionUid === undefined && Array.isArray(obj.restingHeartRate)) {
        const vr = validateRhrPayload(obj);
        if (!vr.ok) { json(req, res, 422, { ok: false, error: vr.error }); return; }
        const days = await ingestExclusive(() => bankRhr(DATA_DIR, vr.days));
        triggerBuild(); // RHR feeds Karvonen zones + the trend line
        json(req, res, 200, { ok: true, days });
        return;
      }
      const v = validateRunPayload(obj);
      if (!v.ok) { json(req, res, 422, { ok: false, error: v.error }); return; }
      const runs = await ingestExclusive(() => bankRun(DATA_DIR, v.run));
      triggerBuild(); // rebuild telemetry from the banked runs (async, soft-fail)
      json(req, res, 200, { ok: true, sessionUid: v.run.sessionUid, runs });
      return;
    }

    // clean page routes serve their component file directly; /run/:id and
    // /activity/:id are the parameterised routes (run-detail D6) — each page
    // reads its id from location.pathname, never from the served filename
    if (PAGES[pathname]) pathname = PAGES[pathname];
    else if (/^\/run\/\d+$/.test(pathname)) pathname = "/run.dc.html";
    else if (/^\/activity\/\d+$/.test(pathname)) pathname = "/activity.dc.html";

    // ── data files come from the volume; everything else from the image ────────
    const baseDir = DATA_FILES.has(pathname) ? DATA_DIR : ROOT;
    const filePath = normalize(join(baseDir, pathname));
    if (!filePath.startsWith(baseDir)) {
      res.writeHead(403).end("Forbidden");
      return;
    }

    const info = await stat(filePath).catch(() => null);
    if (!info || !info.isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end(`404 — ${pathname} not found`);
      return;
    }

    const body = await readFile(filePath);
    const contentType = MIME[extname(filePath).toLowerCase()] || "application/octet-stream";
    // Vendored assets (react + fonts) are content-stable and version-pinned, so
    // cache them hard; everything else stays uncacheable so a data edit shows up
    // on the next load. sendBuffer negotiates gzip (text/js/json only — the
    // vendored woff2 pass through as-is).
    const cacheControl = pathname.startsWith("/vendor/")
      ? "public, max-age=31536000, immutable"
      : "no-cache, no-store, must-revalidate";
    sendBuffer(req, res, 200, {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
    }, body, contentType);
  } catch (err) {
    res.writeHead(500, { "Content-Type": "text/plain" }).end(`500 — ${err.message}`);
  }
});

server.listen(PORT, () => {
  console.log(`SPLITS dashboard → http://localhost:${PORT}/`);
  console.log(`  data dir: ${DATA_DIR}`);
  bootSync();
  scheduleDailySync();
  // Ingest-fed instance (no Garmin sync): rebuild telemetry from the banked runs
  // on boot so a restart reflects everything ingested so far.
  if (INGEST_TOKEN) { console.log("  ingest-fed: building telemetry from banked runs…"); triggerBuild(); }
});
