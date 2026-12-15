import { formatDuration, parseLimit } from "../shared/format.js";

const PRESETS = [15, 30, 45, 60, 90, 120, 180].map((m) => m * 60);
const DEFAULT_SITES = [
  { key: "youtube", name: "YouTube" },
  { key: "youtube-music", name: "YouTube Music" },
  { key: "wikipedia", name: "Wikipedia" },
];
const TOP_N = 8;
const FRICTION_SEC = 10;

const $ = (sel) => document.querySelector(sel);
const list = $("#list");

let stats = null;
let sort = "week";
let showAll = false;
let query = "";
const editors = new Map(); // key -> { mode: "custom" | "confirm", ... }
let renderedSig = "";

try { sort = localStorage.getItem("tm.sort") || "week"; } catch { /* storage unavailable */ }

const send = (type, extra = {}) => browser.runtime.sendMessage({ type, ...extra });

// ---------- data ----------

function visibleSites() {
  if (!stats) return [];
  let sites = stats.sites.slice();
  for (const d of DEFAULT_SITES) {
    if (sites.length >= 3) break;
    if (!sites.some((s) => s.key === d.key)) {
      sites.push({ ...d, favicon: null, today: 0, week: 0, year: 0, dailyLimitSec: null,
        blocked: false, remainingSec: null, locked: false, graceCount: 0 });
    }
  }
  sites.sort((a, b) => b[sort] - a[sort] || b.year - a.year || a.name.localeCompare(b.name));
  if (query) {
    const q = query.toLowerCase();
    sites = sites.filter((s) => s.name.toLowerCase().includes(q) || s.key.includes(q));
  }
  const cur = sites.find((s) => s.key === stats.currentKey);
  let shown = showAll ? sites : sites.slice(0, TOP_N);
  if (cur) shown = [cur, ...shown.filter((s) => s !== cur)];
  return shown;
}

// ---------- rendering ----------

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
}

function ring(frac) {
  const r = 7, c = 2 * Math.PI * r;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("width", "18"); svg.setAttribute("height", "18"); svg.setAttribute("viewBox", "0 0 18 18");
  svg.setAttribute("aria-hidden", "true");
  const mk = (stroke, dash) => {
    const ci = document.createElementNS(ns, "circle");
    Object.entries({ cx: 9, cy: 9, r, fill: "none", stroke, "stroke-width": 3,
      transform: "rotate(-90 9 9)", "stroke-linecap": "round" }).forEach(([k, v]) => ci.setAttribute(k, v));
    if (dash != null) ci.setAttribute("stroke-dasharray", `${dash} ${c}`);
    return ci;
  };
  svg.append(mk("var(--ring-track)"), mk("var(--ring-fill)", Math.min(1, frac) * c));
  return svg;
}

function favicon(site) {
  const letter = el("span", { class: "fav letter", "aria-hidden": "true" }, (site.name[0] || "?").toUpperCase());
  if (!site.favicon) return letter;
  const img = el("img", { class: "fav", src: site.favicon, alt: "", width: 20, height: 20 });
  img.addEventListener("error", () => img.replaceWith(letter), { once: true });
  return img;
}

function limitLabel(site) {
  if (site.blocked) return "Blocked";
  if (!site.dailyLimitSec) return null;
  if (site.remainingSec <= 0) return `Limit reached · ${formatDuration(site.dailyLimitSec)}`;
  return `${formatDuration(site.today)} / ${formatDuration(site.dailyLimitSec)}`;
}

function card(site) {
  const isCur = site.key === stats.currentKey;
  const label = limitLabel(site);
  const ed = editors.get(site.key);

  const select = el("select", { "aria-label": `Daily limit for ${site.name}`, onchange: (e) => onLimitChange(site, e.target) },
    el("option", { value: "", selected: true, hidden: true },
      site.dailyLimitSec ? `Daily limit: ${formatDuration(site.dailyLimitSec)}` : "Set daily limit"),
    ...PRESETS.map((s) => el("option", { value: String(s) }, formatDuration(s))),
    el("option", { value: "custom" }, "Custom…"),
    site.dailyLimitSec ? el("option", { value: "remove" }, "Remove limit") : null,
  );

  const blockBtn = el("button", {
    type: "button", class: site.blocked ? "btn active" : "btn",
    "aria-pressed": site.blocked ? "true" : "false",
    onclick: () => site.blocked ? requestLoosen(site, { blocked: false }, `Unblock ${site.name}?`)
      : apply(site.key, { blocked: true }),
  }, site.blocked ? "Unblock" : "Block");

  const frac = site.dailyLimitSec ? site.today / site.dailyLimitSec : 0;

  return el("article", { class: isCur ? "card current" : "card", "data-key": site.key },
    el("div", { class: "head" },
      favicon(site),
      el("span", { class: "name", title: site.key }, site.name),
      isCur ? el("span", { class: "tag" }, "This tab") : null,
      label ? el("span", { class: "limitTxt", "data-f": "label" }, site.dailyLimitSec ? ring(frac) : null, label) : null,
    ),
    el("div", { class: "stats" },
      ...[["today", "Today"], ["week", "This week"], ["year", "This year"]].map(([k, name]) =>
        el("div", { class: sort === k ? "stat sel" : "stat" },
          el("span", { class: "k" }, name),
          el("span", { class: "v", "data-f": k }, formatDuration(site[k]))))),
    site.dailyLimitSec ? [
      el("div", { class: "bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100,
        "aria-valuenow": Math.round(Math.min(1, frac) * 100), "aria-label": "Daily limit used" },
        el("span", { "data-f": "bar", style: `width:${Math.min(100, frac * 100).toFixed(1)}%` })),
      el("div", { class: "barTxt" },
        el("span", { "data-f": "pct" }, `${Math.round(frac * 100)}%`),
        el("span", { "data-f": "left" }, site.remainingSec > 0 ? `${formatDuration(site.remainingSec)} left` : "Locked until reset")),
    ] : null,
    el("div", { class: "ctrls" }, select, blockBtn),
    ed?.mode === "custom" ? customEditor(site) : null,
    ed?.mode === "confirm" ? confirmEditor(site, ed) : null,
  );
}

function customEditor(site) {
  const input = el("input", { type: "text", placeholder: "h:mm, e.g. 1:15 or 45m", "aria-label": "Custom daily limit" });
  const err = el("span", { class: "err", hidden: true }, "Enter a time like 1:15 or 45m.");
  const save = () => {
    const sec = parseLimit(input.value);
    if (!sec || sec > 24 * 3600) { err.hidden = false; return; }
    editors.delete(site.key);
    changeLimit(site, sec);
  };
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); if (e.key === "Escape") cancel(site.key); });
  setTimeout(() => input.focus(), 0);
  return el("div", {},
    el("div", { class: "inline" }, input,
      el("button", { type: "button", class: "btn primary", onclick: save }, "Save"),
      el("button", { type: "button", class: "btn", onclick: () => cancel(site.key) }, "Cancel")),
    err);
}

function confirmEditor(site, ed) {
  const left = Math.max(0, Math.ceil((ed.readyAt - Date.now()) / 1000));
  return el("div", { class: "confirm", role: "alert" },
    el("p", {}, ed.text, " You're locked out right now, so take a moment to be sure."),
    el("div", { class: "inline" },
      el("button", { type: "button", class: "btn", onclick: () => cancel(site.key) }, "Keep it"),
      el("button", { type: "button", class: "btn primary", "data-f": "confirm", disabled: left > 0,
        onclick: () => { editors.delete(site.key); apply(site.key, ed.patch); } },
        left > 0 ? `Confirm (${left})` : "Confirm")));
}

function render() {
  const sites = visibleSites();
  $("#todayTotal").textContent = formatDuration(stats?.todayTotal || 0);
  for (const b of document.querySelectorAll(".seg button")) b.setAttribute("aria-selected", String(b.dataset.sort === sort));
  const total = stats ? Math.max(stats.sites.length, 3) : 0;
  $("#showAll").textContent = showAll ? "Show top sites" : `Show all sites (${total})`;
  $("#showAll").hidden = total <= TOP_N && !showAll;
  $("#search").hidden = !showAll;

  list.replaceChildren(...(sites.length ? sites.map(card)
    : [el("p", { class: "empty" }, query ? "No sites match." : "Browse a little and your sites will show up here.")]));
  renderedSig = signature(sites);
}

function signature(sites) {
  return JSON.stringify([sort, showAll, query, [...editors.keys()],
    sites.map((s) => [s.key, s.dailyLimitSec, s.blocked, s.remainingSec > 0, s.favicon])]);
}

/** Update numbers in place so open selects and inputs keep focus. */
function refreshInPlace() {
  const sites = visibleSites();
  if (signature(sites) !== renderedSig) { if (!editorBusy()) render(); return; }
  $("#todayTotal").textContent = formatDuration(stats.todayTotal || 0);
  for (const site of sites) {
    const c = list.querySelector(`[data-key="${CSS.escape(site.key)}"]`);
    if (!c) continue;
    for (const k of ["today", "week", "year"]) {
      const v = c.querySelector(`[data-f="${k}"]`);
      if (v) v.textContent = formatDuration(site[k]);
    }
    if (site.dailyLimitSec) {
      const frac = site.today / site.dailyLimitSec;
      const bar = c.querySelector('[data-f="bar"]');
      if (bar) bar.style.width = `${Math.min(100, frac * 100).toFixed(1)}%`;
      const pct = c.querySelector('[data-f="pct"]');
      if (pct) pct.textContent = `${Math.round(frac * 100)}%`;
      const left = c.querySelector('[data-f="left"]');
      if (left) left.textContent = site.remainingSec > 0 ? `${formatDuration(site.remainingSec)} left` : "Locked until reset";
      const lab = c.querySelector('[data-f="label"]');
      if (lab) lab.replaceChildren(ring(frac), limitLabel(site));
    }
    const ed = editors.get(site.key);
    const btn = c.querySelector('[data-f="confirm"]');
    if (ed?.mode === "confirm" && btn) {
      const left = Math.max(0, Math.ceil((ed.readyAt - Date.now()) / 1000));
      btn.disabled = left > 0;
      btn.textContent = left > 0 ? `Confirm (${left})` : "Confirm";
    }
  }
}

function editorBusy() {
  const a = document.activeElement;
  return a && list.contains(a) && (a.tagName === "SELECT" || a.tagName === "INPUT");
}

// ---------- actions ----------

function cancel(key) { editors.delete(key); render(); }

function onLimitChange(site, select) {
  const v = select.value;
  select.value = "";
  if (v === "custom") { editors.set(site.key, { mode: "custom" }); render(); return; }
  if (v === "remove") { changeLimit(site, null); return; }
  if (v) changeLimit(site, Number(v));
}

function changeLimit(site, sec) {
  const loosening = site.dailyLimitSec && (sec == null || sec > site.dailyLimitSec);
  const text = sec == null ? `Remove the daily limit on ${site.name}?`
    : `Raise the ${site.name} limit to ${formatDuration(sec)}?`;
  if (loosening) requestLoosen(site, { dailyLimitSec: sec }, text);
  else apply(site.key, { dailyLimitSec: sec });
}

function requestLoosen(site, patch, text) {
  if (!site.locked || !stats.settings.friction) { apply(site.key, patch); return; }
  editors.set(site.key, { mode: "confirm", patch, text, readyAt: Date.now() + FRICTION_SEC * 1000 });
  render();
}

async function apply(key, patch) {
  stats = await send("setRule", { key, ...patch });
  render();
}

// ---------- wiring ----------

for (const b of document.querySelectorAll(".seg button")) {
  b.addEventListener("click", () => {
    sort = b.dataset.sort;
    try { localStorage.setItem("tm.sort", sort); } catch { /* ignore */ }
    render();
  });
}
$("#showAll").addEventListener("click", () => { showAll = !showAll; if (!showAll) query = ""; $("#search").value = query; render(); });
$("#search").addEventListener("input", (e) => { query = e.target.value.trim(); render(); });
$("#settings").addEventListener("click", () => { browser.runtime.openOptionsPage(); window.close(); });
$("#grant").addEventListener("click", async () => {
  if (await browser.permissions.request({ origins: ["<all_urls>"] })) $("#perm").hidden = true;
});

async function tick() {
  try {
    stats = await send("getStats");
    refreshInPlace();
  } catch (e) { console.error(e); }
}

(async () => {
  $("#perm").hidden = await browser.permissions.contains({ origins: ["<all_urls>"] });
  stats = await send("getStats");
  render();
  setInterval(tick, 1000);
})();
