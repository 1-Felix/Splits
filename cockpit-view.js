// cockpit-view.js — the cockpit's sections as React elements.
//
// renderCockpit(R, model, opts) composes what cockpit-model.js computed into
// the page: a state strip, the phase's hero, then today / readiness / last
// run, then the rest. One order on a phone; on a wide screen the same
// sections in columns (LAYOUT). Every mark comes from cockpit-marks.js, so
// the grammar (outline = plan, fill = done, accent = now) holds everywhere.

import { ribbon, weekTrack, dayBar, dayHBar, zScale, splitBars, planBar, nights, usualBar, paceAxis } from "./cockpit-marks.js";
import { kindFill, sessionLabel, sessionLine } from "./sport-kinds.js";

// Which section sits where. `phone` is the one reading order; `desk` is three
// columns (two on a tablet, the third spanning both), then `wide` rows across
// all of them. Absent sections drop out.
export const LAYOUT = {
  open:     { phone: ["hero", "ready", "last", "stand", "week", "year", "coach", "runs"],
              desk: [["hero", "stand"], ["ready", "last", "runs"], ["week", "coach"]], wide: ["year"] },
  building: { phone: ["hero", "ready", "last", "stand", "week", "year", "coach", "runs"],
              desk: [["hero", "stand"], ["ready", "last", "runs"], ["week", "coach"]], wide: ["year"] },
  raceWeek: { phone: ["hero", "today", "ready", "last", "stand", "year", "coach", "runs"],
              desk: [["hero", "stand"], ["today", "ready", "last"], ["coach", "runs"]], wide: ["year"] },
  raceDone: { phone: ["hero", "today", "ready", "last", "stand", "week", "year", "coach", "runs"],
              desk: [["hero", "stand"], ["today", "ready", "last"], ["week", "coach", "runs"]], wide: ["year"] },
};
// the year's label column on a desk, as wide as the strip's
export const YEAR_HEAD = 250, YEAR_GAP = 32;

// The year grid's geometry for the room it is shown in: the fewest stacked
// bands of weeks whose pitch P (CSS px per day) stays readable — 12 on a
// phone, 11 with a mouse — capped at 16 / 20. Nothing ever scrolls sideways,
// so no scroller hides half the year or clips the day card.
export function yearFit(cols, room, mode) {
  const phone = mode === "phone", min = phone ? 12 : 11, max = phone ? 16 : 20;
  for (let bands = 1; ; bands++) {
    const per = Math.ceil(cols / bands), P = Math.floor((room - 4) / per);
    if (P >= min || per === 1) return { bands, per, P: Math.min(max, P) };
  }
}
export const DESK_MIN = 1100;
const DESK_GAP = 40, TAB_GAP = 32, DESK_FR = [1.2, 1, 1];

// The CSS px each column renders at, from the content width alone (the grid
// in the page CSS uses the same fractions and gaps), so every mark is drawn
// at the width it is shown at and its 11px labels stay 11px.
export function columnWidths(mode, cw) {
  if (mode === "phone") return [cw, cw, cw];
  if (mode === "tablet") { const w = Math.floor((cw - TAB_GAP) / 2); return [w, w, cw]; }
  const u = (cw - 2 * DESK_GAP) / DESK_FR.reduce((a, b) => a + b, 0);
  return DESK_FR.map((f) => Math.floor(f * u));
}

export function renderCockpit(R, m, o) {
  const h = R.createElement;
  const mode = o.mode, desk = mode !== "phone";
  const cols = columnWidths(mode, o.cw);

  const lbl = (text, when, tag) => h(tag || "h2", { className: "ck-lbl" }, text, when ? h("span", { className: "ck-when" }, when) : null);
  const sec = (key, extra, ...kids) => h("section", { key, id: "ck-" + key, "data-section": key, className: "ck-sec ck-" + key + (extra ? " " + extra : "") }, ...kids);
  const more = (label, onClick) => h("button", { type: "button", className: "ck-more", onClick }, label);
  // Anything that stands for a run leads to it. The page looks the date up in
  // the archive (one run: straight to it; several: a chooser in the section
  // that asked, `from`); without an archive there is nowhere to go, so no link.
  const canRun = !!(o.archive && o.onRunDay);
  const goRun = (from, iso, label) => (e) => { if (e && e.stopPropagation) e.stopPropagation(); o.onRunDay(from, iso, label); };
  const runLink = (from, iso, label, cls) => (canRun
    ? h("button", { key: "run", type: "button", className: cls || "ck-runlink", onClick: goRun(from, iso, label) }, "Open run →") : null);
  const drillIn = (k) => (o.dayDrill && o.dayDrill.from === k ? o.dayDrill.el : null);
  // a planned day opens in place, under what was activated; one at a time
  const isOpen = (key) => o.openDay === key;
  const chev = (open) => h("span", { className: "ck-chev", "aria-hidden": "true" }, open ? "▾" : "▸");
  // ── a run in place: splits, minutes per zone, the HR line, then its page ──
  // An opened recent run and an opened run day show the same thing; the data
  // is already on the page, so opening costs no lookup.
  const runsOn = (iso) => m.runs.filter((r) => r.iso === iso && r.detail);
  const peek = (r, W, from, head) => {
    const d = r.detail;
    const zsum = (d.zoneMin || []).reduce((a, b) => a + b, 0);
    const bits = [];
    if (d.hrFrom != null && d.hrTo != null) bits.push("HR " + d.hrFrom + " → " + d.hrTo + (d.drift != null ? " · drift " + (d.drift >= 0 ? "+" : "") + d.drift + " bpm" : ""));
    if (d.te != null) bits.push("TE " + d.te);
    if (d.tempC != null) bits.push(d.tempC + " °C");
    return h("div", { key: "pk" + r.i, className: "ck-rt-drill" },
      head ? h("p", { className: "ck-pk-head ck-num" },
        [r.type, r.km && r.km + " km", r.pace && r.pace + " /km", r.hr && "HR " + r.hr].filter(Boolean).join(" · ")) : null,
      d.splits.length ? splitBars(R, d.splits, Math.min(W - 8, 420), 56, { label: "Pace per km" }) : null,
      zsum > 0 ? h("div", { className: "ck-zbar", role: "img", "aria-label": "Time in zones: " + d.zoneMin.map((v, i) => "Z" + (i + 1) + " " + v + " min").join(", ") },
        d.zoneMin.map((v, i) => (v > 0 ? h("i", { key: i, style: { flexGrow: v, background: "var(--z" + (i + 1) + ")" } }) : null))) : null,
      bits.length ? h("p", { className: "ck-rt-bits ck-num" }, bits.join(" · ")) : null,
      runLink(from, r.iso, r.date));
  };
  // a past day with a run opens when there is something to show or somewhere to go
  const canOpenRun = (d) => d.done > 0 && (runsOn(d.date).length > 0 || canRun);
  // a run-free day opens too when a session of it names its archived activity
  const canOpenSessions = (d) => !!o.archive && (d.sessions || []).some((s) => Number.isInteger(s.id));
  const runsIn = (date, label, W, from) => {
    const rs = runsOn(date);
    return rs.length ? rs.map((r) => peek(r, W, from, true)) : [runLink(from, date, label)];
  };
  // a day's other sessions, one line each, for a phone that has no hover card;
  // one that names its archived activity opens that activity's page
  const sessionLines = (list) => (list || []).map((s, i) => {
    const kids = [h("i", { key: "sw", className: "ck-yr-sw", style: { background: kindFill(s.kind) } }), sessionLine(s)];
    return Number.isInteger(s.id) && o.archive
      ? h("a", { key: "ss" + i, href: "./activity/" + s.id, className: "ck-dt-line ck-num ck-sslink" }, ...kids)
      : h("p", { key: "ss" + i, className: "ck-dt-line ck-num" }, ...kids);
  });
  const runDetail = (key, d, W, from) => h("div", { key: "dt", id: "ck-dt-" + key.replace(/[^\w-]/g, ""), className: "ck-detail" },
    h("p", { className: "ck-dt-head" }, d.label), ...(d.done > 0 ? runsIn(d.date, d.label, W, from) : []), ...sessionLines(d.sessions));
  const detail = (key, det, head, run, W, sessions) => {
    const line = (k, v) => h("p", { className: "ck-dt-line" }, h("span", { className: "ck-dt-k" }, k), " ", v);
    const empty = !run && !det.segments.length && !det.status && !det.note && !det.extra && !det.fuel && !(sessions || []).length;
    return h("div", { key: "dt", id: "ck-dt-" + key.replace(/[^\w-]/g, ""), className: "ck-detail" },
      head ? h("p", { className: "ck-dt-head" }, head) : null,
      det.note ? h("p", { className: "ck-dt-note" }, det.note) : null,
      det.segments.length ? h("dl", { className: "ck-dt-segs" }, det.segments.map((s, i) => h("div", { key: i },
        h("dt", null, s.label), h("dd", null, s.val, s.rest ? h("span", { className: "ck-dt-rest" }, " · " + s.rest) : null)))) : null,
      det.status ? line("Status", det.status) : null,
      det.extra ? line("Also", det.extra) : null,
      det.fuel ? line("Fuel", det.fuel) : null,
      empty ? h("p", { className: "ck-dt-note" }, "No further detail was written for this day.") : null,
      ...(run ? runsIn(run.date, run.label, W, run.from) : []), ...sessionLines(sessions));
  };
  const opener = (key) => ({ "aria-expanded": String(isOpen(key)), "aria-controls": "ck-dt-" + key.replace(/[^\w-]/g, ""),
    onClick: () => o.onDay(key) });
  const fact = (k, v, unit, key) => h("div", { key: key || k, className: "ck-fact" }, h("dt", null, k),
    h("dd", null, h("b", { className: "ck-num" }, v), unit ? h("span", { className: "ck-unit" }, " " + unit) : null));

  // ── picking a week: press or drag across the ribbon's weeks ───────────────
  // `n` slots share the element's width (the ribbon's open future takes slots
  // that pick nothing); `cur` is the week on show.
  const weeks = m.strip.ribbon.weeks;
  const cur = Math.max(0, weeks.findIndex((w) => w.sel) >= 0 ? weeks.findIndex((w) => w.sel) : weeks.findIndex((w) => w.now));
  const pickTo = (j) => { if (j >= 0 && j < weeks.length && j !== cur) o.onWeek(weeks[j].mon, Math.sign(j - cur)); };
  const picker = (n) => {
    const at = (e) => { const el = e.currentTarget, r = (el.querySelector("svg") || el).getBoundingClientRect();
      return Math.floor(((e.clientX - r.left) / r.width) * n); };
    return {
      onPointerDown: (e) => { if (e.button > 0) return; if (e.currentTarget.setPointerCapture) e.currentTarget.setPointerCapture(e.pointerId); pickTo(at(e)); },
      onPointerMove: (e) => { if (e.currentTarget.hasPointerCapture && e.currentTarget.hasPointerCapture(e.pointerId)) pickTo(at(e)); },
    };
  };
  const canPick = !!o.onWeek && !!m.week && weeks.length > 1;

  // ── state strip ───────────────────────────────────────────────────────────
  const strip = () => {
    const s = m.strip;
    const rbW = desk ? o.cw - 48 - 250 - 32 - (s.count ? 200 + 32 : 0) : o.cw - 32;
    const count = s.count ? h("div", { className: "ck-count" },
      h("div", { className: "ck-cn-row" }, h("span", { className: "ck-cn ck-num" }, s.count.n), " ", h("span", { className: "ck-cu" }, s.count.unit)),
      h("div", { className: "ck-cl" }, s.count.label)) : null;
    const left = h("div", { className: "ck-st-l" },
      h("h2", { className: "ck-state" }, s.word),
      s.facts.length ? h("dl", { className: "ck-st-facts" }, s.facts.map(([k, v]) => h("div", { key: k }, h("dt", null, k), h("dd", null, v)))) : null);
    return h("section", { key: "strip", id: "ck-strip", "data-section": "strip", className: "ck-strip" + (s.count ? " has-count" : "") },
      desk ? left : h("div", { className: "ck-st-top" }, left, count),
      h("div", { className: "ck-st-rb" }, desk && canPick
        ? h("div", { className: "ck-rb-pick", ...picker(weeks.length + (s.ribbon.future || 0)) }, ribbon(R, s.ribbon, Math.max(200, rbW), desk))
        : ribbon(R, s.ribbon, Math.max(200, rbW), desk)),
      desk ? count : null);
  };

  const dayAria = (d) => d.dow + " " + d.dnum + (d.day ? ", " + (d.day.title || "") : "") + (d.plan ? ", " + d.plan + " km planned" : "")
    + (d.done ? ", " + d.done + " km run" : "") + (d.sessions || []).map((s) => ", " + sessionLabel(s) + " " + s.min + " min").join("")
    + (d.missed ? ", missed" : "") + (d.today ? ", today" : "");

  const zs = (t, W) => zScale(R, { ceiling: t.ceiling, planned: t.zone, zones: t.zones,
    ready: m.ready ? "Readiness " + m.ready.score + (m.ready.status ? " · " + m.ready.status : "") : null }, Math.min(W, 380));

  // ── a planned week: one row a day, named, a plan day opens in place ───────
  // a tile drawn after a run's marks widens the bar column, so a full-length run's tiles never reach the title;
  // a tile where the tick sits needs no room
  const tilesAfter = (days) => days.some((d) => (d.sessions || []).length && (d.plan > 0 || d.done > 0));
  const agenda = (days, max, W) => h("ol", { className: "ck-agenda" + (tilesAfter(days) ? " has-tiles" : "") }, days.map((d) => {
    const key = "wk:" + d.date, opens = !!d.day || canOpenRun(d), open = opens && isOpen(key);
    const cls = "ck-day ck-ag-row" + (d.today ? " is-today" : "") + (d.missed ? " is-missed" : "") + (open ? " is-open" : "");
    const kids = [
      h("span", { key: "d", className: "ck-ag-d" }, h("span", { className: "ck-ag-dow" }, d.dow), " ", h("span", { className: "ck-ag-num ck-num" }, d.dnum)),
      h("span", { key: "b", className: "ck-ag-bar", "data-tip": d.tip }, dayHBar(R, d, max, 48)),
      h("span", { key: "t", className: "ck-ag-t" }, d.title),
      h("span", { key: "s", className: "ck-ag-s ck-num" }, d.size || ""),
      opens ? h("span", { key: "c" }, chev(open)) : h("span", { key: "c" }),
    ];
    const common = { className: cls, "aria-label": dayAria(d), "aria-current": d.today ? "date" : undefined };
    return h("li", { key: d.date }, opens
      ? h("button", { ...common, type: "button", ...opener(key) }, ...kids)
      : h("div", common, ...kids),
      !open ? null : d.day
        ? detail(key, d.detail, null, canOpenRun(d) ? { from: "week", date: d.date, label: d.label } : null, W, d.sessions)
        : runDetail(key, d, W, "week"));
  }));

  // ── a week of days: one column each, a plan day opens in place ────────────
  // `compact` (the race week in the hero): weekday names only, shorter bars
  const dayStrip = (days, max, W, compact) => {
    const H = desk ? 96 : compact ? 52 : 72, room = days.some((d) => d.race);
    const tileRows = Math.min(2, Math.max(0, ...days.map((d) => (d.sessions || []).length)));
    return h("div", { className: "ck-days" + (compact ? " is-compact" : "") }, days.map((d) => {
      const kids = [
        h("span", { key: "w", className: "ck-d-dow" + (compact && d.today ? " is-today" : "") }, d.dow),
        compact ? null : h("span", { key: "n", className: "ck-d-num ck-num" + (d.today ? " is-today" : "") }, d.dnum),
        h("span", { key: "b", className: "ck-d-bar" }, dayBar(R, d, max, H, room, tileRows)),
        h("span", { key: "l", className: "ck-d-word" + (d.missed ? " is-missed" : "") }, d.word || " "),
      ];
      const aria = dayAria(d);
      return d.day
        ? h("button", { key: d.date, type: "button", className: "ck-day is-plan" + (d.today ? " is-today" : "") + (isOpen("cd:" + d.date) ? " is-open" : ""),
            "aria-label": aria, "aria-current": d.today ? "date" : undefined, "data-tip": d.tip, ...opener("cd:" + d.date) }, ...kids)
        : canOpenRun(d) || canOpenSessions(d)
          ? h("button", { key: d.date, type: "button", className: "ck-day " + (canOpenRun(d) ? "is-run" : "is-session") + (d.today ? " is-today" : "") + (isOpen("rd:" + d.date) ? " is-open" : ""),
              "aria-label": aria, "aria-current": d.today ? "date" : undefined, "data-tip": d.tip, ...opener("rd:" + d.date) }, ...kids)
          : h("div", { key: d.date, className: "ck-day" + (d.today ? " is-today" : ""), "aria-label": aria,
              "aria-current": d.today ? "date" : undefined, "data-tip": d.tip }, ...kids);
    }));
  };
  const stripRun = (days, W, from) => days.filter((d) => isOpen("rd:" + d.date)).map((d) => runDetail("rd:" + d.date, d, W, from));

  // ── today ─────────────────────────────────────────────────────────────────
  const today = (big, W) => {
    const t = m.today;
    if (!big) {
      // a row: the label, the session (it opens below) and its size on one line
      const dur = [t.dur, t.target].filter(Boolean).join(" · ");
      const kids = [h("div", { key: "lr", className: "ck-t-row" }, lbl("Today"),
        t.day ? h("button", { type: "button", className: "ck-t-title ck-t-btn", ...opener("today") }, t.title, " ", chev(isOpen("today")))
          : h("p", { className: "ck-t-title" }, t.title),
        dur ? h("span", { className: "ck-t-dur ck-num" }, dur) : null)];
      if (t.day && isOpen("today")) kids.push(detail("today", t.detail));
      if (t.ceiling != null || t.zone != null) kids.push(h("div", { key: "zs", className: "ck-zs" }, zs(t, W)));
      return kids;
    }
    // the session's detail sits on the label row, so it costs the first screen
    // no height of its own
    const kids = [h("div", { key: "lr", className: "ck-lbl-row" }, lbl("Today"),
      t.day ? h("button", { type: "button", className: "ck-link", ...opener("today") }, "Session details ", chev(isOpen("today"))) : null)];
    kids.push(h("div", { key: "th", className: "ck-t-head" },
      h("p", { className: "ck-hero-t" + (t.title.length > 12 ? " is-long" : "") }, t.title),
      t.dur ? h("span", { className: "ck-t-dur ck-num" }, t.dur) : null));
    if (t.target) kids.push(h("p", { key: "tg", className: "ck-t-target ck-num" }, t.target));
    if (t.steps.length) kids.push(h("ul", { key: "st", className: "ck-steps" }, t.steps.map((s, i) => h("li", { key: i }, s))));
    if (t.ceiling != null || t.zone != null) kids.push(h("div", { key: "zs", className: "ck-zs" }, zs(t, W)));
    if (t.day && isOpen("today")) kids.push(detail("today", t.detail));
    if (m.open) kids.push(openFacts(W));
    return kids;
  };
  const openFacts = (W) => {
    const op = m.open;
    const ago = (n, k, key) => fact(k, n === 0 ? "today" : n, n === 0 ? null : n === 1 ? "day ago" : "days ago", key);
    return h("div", { key: "open", className: "ck-open" },
      h("dl", { className: "ck-facts ck-facts--row" },
        h("div", { className: "ck-fact" }, h("dt", null, "This week"),
          h("dd", null, h("b", { className: "ck-num" }, op.week), h("span", { className: "ck-unit" }, " km"),
            op.usual ? null : h("span", { className: "ck-tag" }, "collecting data"))),
        op.hardAgo != null ? ago(op.hardAgo, "Last hard run", "hard") : null,
        op.longAgo != null ? ago(op.longAgo, "Last long run", "long") : null),
      op.usual ? h("div", { className: "ck-usual" },
        usualBar(R, { ...op.usual, week: op.week }, Math.min(W, 380)),
        h("span", { className: "ck-usual-v" }, "your usual week " + (Math.round(op.usual.lo) === Math.round(op.usual.hi) ? "about " + Math.round(op.usual.lo)
          : Math.round(op.usual.lo) + "–" + Math.round(op.usual.hi)) + " km")) : null);
  };

  // ── the phase heroes ──────────────────────────────────────────────────────
  const countdown = (W) => {
    const c = m.countdown;
    return [
      h("div", { key: "top", className: "ck-cd-top" },
        c.n === 0
          ? h("p", { className: "ck-hero-t" }, "Race day")
          : h("div", { className: "ck-cd-n" }, h("span", { className: "ck-huge ck-num" }, c.n), " ", h("span", { className: "ck-cu" }, c.n === 1 ? "day" : "days")),
        h("div", { className: "ck-cd-r" },
          h("p", { className: "ck-cd-race" }, c.race),
          h("p", { className: "ck-cd-date" }, c.date),
          c.goal ? h("p", { className: "ck-cd-goal" }, "Goal ", h("b", { className: "ck-num" }, c.goal),
            c.goalPace ? h("span", { className: "ck-num" }, " · " + c.goalPace + " /km") : null) : null)),
      dayStrip(c.days, c.max, W, true),
      ...c.days.filter((d) => d.day && isOpen("cd:" + d.date))
        .map((d) => detail("cd:" + d.date, d.detail, d.dow + " · " + d.title, canOpenRun(d) ? { from: "hero", date: d.date, label: d.label } : null, W, d.sessions)),
      ...stripRun(c.days, W, "hero"),
      drillIn("hero"),
    ];
  };
  const side = (k, v, unit) => h("div", { key: k, className: "ck-db-f" }, h("dt", null, k),
    h("dd", null, h("b", { className: "ck-num" }, v), unit ? h("span", { className: "ck-unit" }, " " + unit) : null));
  const debrief = (W) => {
    const d = m.debrief;
    if (d.kind === "result") {
      return [
        h("div", { key: "lr", className: "ck-lbl-row" }, lbl("Race", d.date), runLink("hero", d.iso, d.date, "ck-link")),
        h("p", { key: "rn", className: "ck-db-race" }, d.race, d.pb ? h("span", { className: "ck-pb" }, "PB") : null),
        h("div", { key: "top", className: "ck-db-top" },
          d.time ? h("span", { className: "ck-huge ck-num" }, d.time) : null,
          h("dl", { className: "ck-db-side" },
            d.goal ? side("Goal", d.goal) : null,
            d.pace ? side("Pace", d.pace, "/km") : null,
            d.hr ? side("Avg HR", d.hr, "bpm") : null)),
        d.splits.length ? h("div", { key: "sp", className: "ck-db-splits" },
          splitBars(R, d.splits, Math.min(W, 520), desk ? 150 : 64, { planPace: d.planPace, label: "Pace per km against the plan" })) : null,
        drillIn("hero"),
      ];
    }
    return [
      lbl(d.title, d.date),
      h("dl", { key: "f", className: "ck-facts ck-facts--big" }, d.facts.map(([k, v, sub]) => h("div", { key: k, className: "ck-fact" },
        h("dt", null, k), h("dd", null, h("b", { className: "ck-num" }, v), sub ? h("span", { className: "ck-unit" }, " " + sub) : null)))),
    ];
  };
  const hero = (W) => {
    if (m.phase === "raceWeek" && m.countdown) return sec("hero", "is-countdown", ...countdown(W));
    if (m.phase === "raceDone" && m.debrief) return sec("hero", "is-debrief", ...debrief(W));
    return h("section", { key: "hero", id: "ck-hero", "data-section": "today", className: "ck-sec ck-hero ck-today is-hero" }, ...today(true, W));
  };

  // ── readiness ─────────────────────────────────────────────────────────────
  const ready = (W) => {
    const r = m.ready;
    if (!r) return null;
    const sw = desk ? 64 : 56;
    const metric = (k, v, unit, extra, key) => h("div", { key, className: "ck-m" }, h("dt", null, k),
      h("dd", null, h("b", { className: "ck-num" + (extra && extra.suspect ? " is-suspect" : "") }, v), unit ? h("span", { className: "ck-unit" }, " " + unit) : null,
        extra && extra.suspect ? h("span", { className: "ck-tag ck-tag--suspect" }, "suspect") : null),
      extra && extra.spark ? h("dd", { className: "ck-m-spark" }, extra.spark) : null,
      extra && extra.sub ? h("dd", { className: "ck-m-sub" + (extra.subClass ? " " + extra.subClass : "") }, extra.sub) : null);
    return sec("ready", null,
      lbl("Readiness"),
      h("div", { className: "ck-rd" },
        h("div", { className: "ck-rd-score" },
          h("span", { className: "ck-big ck-num" }, r.score),
          r.status ? h("span", { className: "ck-rd-st" }, r.status) : null,
          h("span", { className: "ck-rd-bar", "aria-hidden": "true" }, h("i", { style: { width: Math.max(0, Math.min(100, r.score)) + "%" } }))),
        h("dl", { className: "ck-rd-ms" },
          r.hrv != null ? metric("HRV", r.hrv, "ms", { spark: nights(R, r.hrvSeries, sw, 16, { label: "HRV, last nights", unit: "ms" }) }, "hrv") : null,
          r.sleep != null ? metric("Sleep", r.sleep, "h", { suspect: r.suspect, spark: nights(R, r.sleepSeries, sw, 16, { zero: true, suspect: r.suspect, label: "Sleep, last nights", unit: "h" }) }, "sleep") : null,
          r.rhr != null ? metric("Rest HR", r.rhr, "bpm", null, "rhr") : null,
          r.load != null ? metric("Load", r.load, null, { sub: r.loadStatus, subClass: r.plannedLow ? "is-planned" : "" }, "load") : null)));
  };

  // ── last run ──────────────────────────────────────────────────────────────
  const last = (W) => {
    const l = m.last;
    if (!l) return null;
    const pw = Math.min(W, 380);
    return sec("last", null,
      h("div", { className: "ck-lbl-row" }, lbl("Last run", l.date + " · " + l.ago), runLink("last", l.iso, l.date, "ck-link")),
      h("div", { className: "ck-lr-nums" },
        l.km ? h("div", null, h("b", { className: "ck-num" }, l.km), h("span", { className: "ck-unit" }, " km")) : null,
        l.pace ? h("div", null, h("b", { className: "ck-num" }, l.pace), h("span", { className: "ck-unit" }, " /km")) : null,
        l.hr ? h("div", null, h("b", { className: "ck-num" }, l.hr), h("span", { className: "ck-unit" }, " bpm")) : null),
      l.plan ? h("div", { className: "ck-pd" },
        h("div", { className: "ck-pd-row" }, h("span", { className: "ck-pd-l" }, l.plan.label),
          h("span", { className: "ck-pd-n ck-num" }, l.plan.done + " of " + l.plan.plan + " " + l.plan.unit)),
        planBar(R, { plan: l.plan.plan, done: l.plan.done, zone: l.zone, label: l.plan.done + " of " + l.plan.plan + " " + l.plan.unit + " planned" }, pw)) : null,
      l.splits.length ? h("div", { className: "ck-lr-splits" }, splitBars(R, l.splits, Math.min(W, desk ? 360 : 300), desk ? 64 : 48)) : null,
      drillIn("last"));
  };

  // ── where you stand ───────────────────────────────────────────────────────
  const stand = (W) => (m.stand ? sec("stand", null, lbl("Where you stand"),
    paceAxis(R, m.stand.rows.map((r) => ({ ...r, href: o.archive && r.pbId ? "./run/" + r.pbId : null })), Math.min(W, 520))) : null);

  // ── today, as a row (race week, race done) ───────────────────────────────
  const todaySmall = (W) => sec("today", null, ...today(false, W));

  // ── the week: this one, or any week of the ribbon ─────────────────────────
  // Arrows step a week, "Today" comes back; a desk picks on the ribbon above,
  // a phone on its own small ribbon here, a slider for touch and keys alike.
  const stepIcon = (d) => h("svg", { viewBox: "0 0 16 16", width: 16, height: 16, "aria-hidden": "true" },
    h("path", { d: d < 0 ? "M10 3 L5 8 L10 13" : "M6 3 L11 8 L6 13", fill: "none", stroke: "currentColor", strokeWidth: 1.8,
      strokeLinecap: "round", strokeLinejoin: "round" }));
  const weekHead = (nav) => h("div", { key: "hd", className: "ck-wk-head" },
    h("div", { className: "ck-wk-title", "aria-live": "polite" }, lbl(nav.title, nav.when || null)),
    h("div", { className: "ck-wk-nav" },
      nav.home ? null : h("button", { type: "button", className: "ck-wk-home", onClick: () => o.onWeek(null, cur > weeks.findIndex((w) => w.now) ? -1 : 1) }, "Today"),
      h("button", { type: "button", className: "ck-wk-step", "aria-label": "Previous week", disabled: !nav.prev, onClick: () => o.onWeek(nav.prev, -1) }, stepIcon(-1)),
      h("button", { type: "button", className: "ck-wk-step", "aria-label": "Next week", disabled: !nav.next, onClick: () => o.onWeek(nav.next, 1) }, stepIcon(1))));
  const KEY_STEP = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageDown: -4, PageUp: 4 };
  const track = (nav, W) => h("div", { key: "tr", className: "ck-wk-track", role: "slider", tabIndex: 0, "aria-label": "Week",
      "aria-valuemin": 1, "aria-valuemax": weeks.length, "aria-valuenow": cur + 1, "aria-valuetext": nav.title + (nav.when ? ", " + nav.when : ""),
      ...picker(weeks.length),
      onKeyDown: (e) => {
        const j = e.key === "Home" ? 0 : e.key === "End" ? weeks.length - 1 : KEY_STEP[e.key] != null ? Math.max(0, Math.min(weeks.length - 1, cur + KEY_STEP[e.key])) : null;
        if (j == null) return;
        e.preventDefault();
        pickTo(j);
      } },
    weekTrack(R, weeks, W));
  const week = (W) => {
    const w = m.week;
    if (!w) return null;
    const nav = canPick ? w.nav : null;
    const body = w.days.some((d) => d.day) ? [agenda(w.days, w.max, W)] : [dayStrip(w.days, w.max, W), ...stripRun(w.days, W, "week")];
    return sec("week", null,
      nav ? weekHead(nav) : w.mode === "plan" ? lbl("This week", w.wk) : lbl("Last 7 days"),
      nav && !desk ? track(nav, W) : null,
      ...(nav ? [h("div", { key: "b:" + nav.mon, className: "ck-wk-body" + (o.weekDir ? " is-step " + (o.weekDir > 0 ? "from-next" : "from-prev") : "") }, ...body)] : body),
      drillIn("week"));
  };

  // ── coach ─────────────────────────────────────────────────────────────────
  const coach = () => {
    const c = m.coach;
    if (!c) return null;
    return sec("coach", null,
      lbl("Coach", c.date),
      c.note ? h("p", { className: c.clamp ? "ck-note is-clamped" : "ck-note" }, c.note) : null,
      c.hasFull ? more("Full note", o.onNote) : null,
      c.changes.length ? lbl("Plan changes", null, "h3") : null,
      c.changes.length ? h("ul", { className: "ck-changes" }, c.changes.map((x, i) => h("li", { key: i },
        h("span", { className: "ck-ch-d ck-num" }, x.date), h("span", { className: "ck-ch-t" }, x.line)))) : null,
      c.total > c.changes.length ? more("All plan changes (" + c.total + ")", o.onLog) : null);
  };

  // ── recent runs: a table, a row opens its splits ──────────────────────────
  const runs = (W) => {
    if (!m.runs.length) return null;
    return sec("runs", null,
      lbl("Recent runs"),
      h("div", { className: "ck-rt" },
        h("div", { className: "ck-rt-head", "aria-hidden": "true" },
          ["Date", "Run", "km", "Pace", "HR", ""].map((t, i) => h("span", { key: i }, t))),
        m.runs.map((r) => {
          const open = o.expandedRun === r.i;
          const d = r.detail;
          const aria = r.date + ", " + r.type + (r.km ? ", " + r.km + " km" : "") + (r.pace ? ", " + r.pace + " per km" : "") + (r.hr ? ", heart rate " + r.hr : "");
          const row = h(d ? "button" : "div", { key: "r", type: d ? "button" : undefined, className: "ck-rt-row" + (open ? " is-open" : ""),
            "aria-label": aria, "aria-expanded": d ? String(open) : undefined, onClick: d ? () => o.onRun(r.i) : undefined },
            h("span", { className: "ck-rt-date" }, r.date),
            h("span", { className: "ck-rt-type" }, h("i", { className: "ck-zdot", style: { background: r.zone ? "var(--z" + r.zone + ")" : "var(--sub)" } }), r.type),
            h("span", { className: "ck-rt-n" }, r.km),
            h("span", { className: "ck-rt-n" }, r.pace),
            h("span", { className: "ck-rt-n" }, r.hr),
            h("span", { className: "ck-rt-chev", "aria-hidden": "true" }, d ? (open ? "▾" : "▸") : ""));
          if (!open || !d) return h("div", { key: r.i, className: "ck-rt-item" }, row);
          return h("div", { key: r.i, className: "ck-rt-item" }, row, peek(r, W, "runs", false));
        })),
      drillIn("runs"));
  };

  // ── the year: a GitHub-style grid of training days ────────────────────────
  // The grid itself is the chart engine's (the page builds it: hover card,
  // keys, the run-day drill); this section frames it. Strength and bike days
  // are counted beside the runs, each with its swatch; other sports only get
  // a swatch in the key.
  const year = () => {
    const y = m.year, g = o.year;
    if (!y || !g) return null;
    const days = y.days || {};
    const sw = (k) => h("i", { key: "sw-" + k, className: "ck-yr-sw", style: { background: kindFill(k) } });
    const kindFact = (k, word) => h("div", { key: k, className: "ck-fact" }, h("dt", null, sw(k), word),
      h("dd", null, h("b", { className: "ck-num" }, days[k])));
    const key = h("div", { key: "k", className: "ck-yr-key", "aria-hidden": "true" }, "less",
      [0, 1, 2, 3, 4].map((l) => h("i", { key: l, style: { background: "var(--hm" + l + ")" } })), "more",
      days.other > 0 ? [sw("other"), "Other"] : null);
    return sec("year", null,
      h("div", { className: "ck-yr-head" }, lbl("Last 52 weeks"),
        h("dl", { className: "ck-facts ck-facts--row" }, fact("Distance", y.km, "km"), fact("Run days", y.runDays),
          days.strength > 0 ? kindFact("strength", "Strength") : null, days.cross > 0 ? kindFact("cross", "Bike") : null), key),
      h("div", { className: "ck-yr-body" },
        h("div", { className: "ck-yr-grid" }, h("div", { style: { width: g.w + "px" } }, g.chart)),
        drillIn("year")));
  };

  const BUILD = { hero, today: todaySmall, ready, last, stand, week, year, coach, runs };
  const order = LAYOUT[m.phase] || LAYOUT.open;
  const main = (kids) => h("main", { className: "ck ck--" + mode, id: "cockpit", "data-phase": m.phase }, strip(), ...kids);
  if (!desk) return main(order.phone.map((k) => BUILD[k](cols[0])).filter(Boolean));
  return main([h("div", { key: "grid", className: "ck-grid" },
    order.desk.map((col, i) => h("div", { key: i, className: "ck-col ck-col--" + "abc"[i] },
      col.map((k) => BUILD[k](cols[i])).filter(Boolean)))),
    ...(order.wide || []).map((k) => BUILD[k](o.cw)).filter(Boolean)]);
}
