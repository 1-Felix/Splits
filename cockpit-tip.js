// cockpit-tip.js — one floating card for every cockpit mark.
//
// A mark says what it holds in a data-tip attribute: lines joined by "\n", the
// first a heading. installTips(root) listens once on the page root and shows
// the card for the mark a mouse is over, a finger taps or the keyboard
// focuses. A tap or a click inside a button is the button's own action (a day
// opens in place), so it shows no card and puts one away. The card wears the chart engine's .pop look, sits
// above the mark (below when there is no room) and never leaves the screen.
// It lives inside root because the theme's tokens are set there.

const GAP = 8, EDGE = 8;

export function installTips(root) {
  if (!root || !root.ownerDocument) return () => {};
  const doc = root.ownerDocument, win = doc.defaultView;
  const card = doc.createElement("div");
  card.className = "pop ck-tip";
  card.id = "ck-tip";
  card.setAttribute("role", "tooltip");
  card.hidden = true;
  root.appendChild(card);

  let cur = null, pinned = false, touch = false;
  const markOf = (t) => (t && t.closest ? t.closest("[data-tip]") : null);

  const hide = () => {
    if (cur && cur.classList) cur.classList.remove("is-tip");
    cur = null; pinned = false; card.hidden = true;
  };
  const show = (el) => {
    const lines = String(el.getAttribute("data-tip") || "").split("\n").filter(Boolean);
    if (!lines.length) { hide(); return; }
    if (cur && cur !== el && cur.classList) cur.classList.remove("is-tip");
    cur = el;
    if (el.classList) el.classList.add("is-tip");
    card.replaceChildren(...lines.map((t, i) => {
      const row = doc.createElement("div");
      row.className = i ? "ck-tip-v" : "ck-tip-h";
      row.textContent = t;
      return row;
    }));
    card.hidden = false;
    const r = el.getBoundingClientRect(), vw = win.innerWidth, vh = win.innerHeight;
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const x = Math.max(EDGE, Math.min(vw - cw - EDGE, r.left + r.width / 2 - cw / 2));
    let y = r.top - ch - GAP;
    if (y < EDGE) y = Math.min(vh - ch - EDGE, r.bottom + GAP);
    card.style.left = Math.round(x) + "px";
    card.style.top = Math.round(y) + "px";
  };

  const on = [
    ["pointerdown", (e) => { touch = e.pointerType === "touch"; }],
    ["pointerover", (e) => {
      if (e.pointerType === "touch" || pinned) return;
      const el = markOf(e.target);
      if (el) { if (el !== cur) show(el); } else if (cur) hide();
    }],
    ["pointerleave", (e) => { if (e.pointerType !== "touch" && !pinned) hide(); }],
    ["click", (e) => {
      // a click on a button or a link acts: the card it showed would cover what opens
      const acts = !!(e.target.closest && e.target.closest("button, a"));
      if (!touch) { if (pinned || acts) hide(); return; }
      const el = markOf(e.target);
      if (!el || acts) { hide(); return; }
      if (el === cur && pinned) { hide(); return; }
      show(el); pinned = true;
    }],
    ["focusin", (e) => { const el = markOf(e.target); if (el) show(el); }],
    ["focusout", () => { if (!pinned) hide(); }],
    ["keydown", (e) => { if (e.key === "Escape" && cur) hide(); }],
  ];
  // a desk scrolls the window, a phone the root (the app shell): either moves
  // the mark out from under its card
  const away = () => { if (cur) hide(); };
  for (const [type, fn, cap] of on) root.addEventListener(type, fn, !!cap);
  win.addEventListener("resize", away);
  win.addEventListener("scroll", away, true);
  return () => {
    for (const [type, fn, cap] of on) root.removeEventListener(type, fn, !!cap);
    win.removeEventListener("resize", away);
    win.removeEventListener("scroll", away, true);
    card.remove();
  };
}
