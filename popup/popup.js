import { formatDuration } from "../shared/format.js";

const TOP_N = 8;
const FRICTION_SEC = 10;

const $ = (sel) => document.querySelector(sel);
const list = $("#list");

let stats = null;
let showAll = false;
let query = "";
const editors = new Map(); // key -> { mode: "confirm", ... }
let renderedSig = "";

const send = (type, extra = {}) => browser.runtime.sendMessage({ type, ...extra });

// ---------- data ----------

/** Sites you've actually visited (or set a rule for). Hidden sites are still tracked, just not listed. */
function listedSites() {
  const hidden = new Set(stats.settings.hidden || []);
  return stats.sites.filter((s) => !hidden.has(s.key)
    && (s.year > 0 || s.dailyLimitSec || s.blocked || s.key === stats.currentKey));
}

function visibleSites() {
  if (!stats) return [];
  let sites = listedSites();
  sites.sort((a, b) => b.today - a.today || b.week - a.week || b.month - a.month || a.name.localeCompare(b.name));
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

  const limitBox = limitInputs(site);

  const blockBtn = el("button", {
    type: "button", class: site.blocked ? "btn active" : "btn",
    "aria-pressed": site.blocked ? "true" : "false",
    onclick: () => apply(site.key, { blocked: !site.blocked }),
  }, site.blocked ? "Unblock" : "Block");

  const frac = site.dailyLimitSec ? site.today / site.dailyLimitSec : 0;

  return el("article", { class: isCur ? "card current" : "card", "data-key": site.key },
    el("div", { class: "head" },
      favicon(site),
      el("span", { class: "name", title: site.key }, site.name),
      isCur ? el("span", { class: "tag" }, "This tab") : null,
      label ? el("span", { class: "limitTxt", "data-f": "label" }, site.dailyLimitSec ? ring(frac) : null, label) : null,
      el("button", { type: "button", class: "hide", title: `Hide ${site.name}`, "aria-label": `Hide ${site.name}`,
        onclick: () => hideSite(site.key) }, "\u00D7"),
    ),
    el("p", { class: "usage" },
      ...[["today", "day"], ["week", "week"], ["month", "month"]].flatMap(([k, name], i) => [
        i ? el("span", { class: "sep" }, " / ") : null,
        el("strong", { "data-f": k }, formatDuration(site[k])), ` ${name}`])),
    site.dailyLimitSec ? [
      el("div", { class: "bar", role: "progressbar", "aria-valuemin": 0, "aria-valuemax": 100,
        "aria-valuenow": Math.round(Math.min(1, frac) * 100), "aria-label": "Daily limit used" },
        el("span", { "data-f": "bar", style: `width:${Math.min(100, frac * 100).toFixed(1)}%` })),
      el("div", { class: "barTxt" },
        el("span", { "data-f": "pct" }, `${Math.round(frac * 100)}%`),
        el("span", { "data-f": "left" }, site.remainingSec > 0 ? `${formatDuration(site.remainingSec)} left` : "Locked until reset")),
    ] : null,
    el("div", { class: "ctrls" }, limitBox, blockBtn),
    ed?.mode === "confirm" ? confirmEditor(site, ed) : null,
  );
}

/** Hour and minute boxes. The limit is saved on Enter or when focus leaves both boxes; 0h 0m removes it. */
function limitInputs(site) {
  const cur = site.dailyLimitSec || 0;
  // Plain text boxes (no spinner arrows) that only accept digits.
  const box = (name, value) => {
    const input = el("input", {
      type: "text", inputmode: "numeric", maxlength: 2, autocomplete: "off", class: "num", "data-f": name,
      value: cur ? String(value) : "", placeholder: "0", "aria-label": `${name === "h" ? "Hours" : "Minutes"} for ${site.name}`,
    });
    input.addEventListener("input", () => { input.value = input.value.replace(/\D/g, ""); });
    return input;
  };
  const hours = box("h", Math.floor(cur / 3600));
  const mins = box("m", Math.floor((cur % 3600) / 60));
  const wrap = el("div", { class: "limit" },
    el("span", { class: "limitLbl" }, "Daily limit"),
    el("label", { class: "btn field" }, hours, el("span", { class: "unit" }, "h")),
    el("label", { class: "btn field" }, mins, el("span", { class: "unit" }, "m")));

  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const h = Math.min(24, Math.max(0, Math.floor(Number(hours.value) || 0)));
    const m = Math.min(59, Math.max(0, Math.floor(Number(mins.value) || 0)));
    const sec = Math.min(24 * 3600, h * 3600 + m * 60) || null;
    if (sec === (site.dailyLimitSec || null)) { render(); return; }
    changeLimit(site, sec);
  };
  for (const inp of [hours, mins]) {
    inp.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done = true; render(); }
    });
    inp.addEventListener("focus", () => inp.select());
  }
  wrap.addEventListener("focusout", (e) => { if (!wrap.contains(e.relatedTarget)) commit(); });
  return wrap;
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

function renderPaused() {
  const paused = !!stats?.settings?.paused;
  document.body.classList.toggle("isPaused", paused);
  $("#pausedNote").hidden = !paused;
  const label = paused ? "Resume Time Manager" : "Pause Time Manager";
  const btn = $("#pause");
  btn.title = label;
  btn.setAttribute("aria-label", label);
  btn.setAttribute("aria-pressed", String(paused));
}

function render() {
  renderPaused();
  const sites = visibleSites();
  $("#todayTotal").textContent = formatDuration(stats?.todayTotal || 0);
  const total = stats ? listedSites().length : 0;
  $("#showAll").textContent = showAll ? "Show top sites" : `Show all sites (${total})`;
  $("#showAll").hidden = total <= TOP_N && !showAll;
  $("#foot").hidden = $("#showAll").hidden;
  $("#toolbar").hidden = !showAll;

  list.replaceChildren(...(sites.length ? sites.map(card)
    : [el("p", { class: "empty" }, query ? "No sites match." : "Browse a little and your sites will show up here.")]));
  renderedSig = signature(sites);
}

function signature(sites) {
  return JSON.stringify([showAll, query, [...editors.keys()],
    sites.map((s) => [s.key, s.dailyLimitSec, s.blocked, s.remainingSec > 0, s.favicon])]);
}

/** Update numbers in place so open selects and inputs keep focus. */
function refreshInPlace() {
  const sites = visibleSites();
  if (signature(sites) !== renderedSig) { if (!editorBusy()) render(); return; }
  renderPaused();
  $("#todayTotal").textContent = formatDuration(stats.todayTotal || 0);
  for (const site of sites) {
    const c = list.querySelector(`[data-key="${CSS.escape(site.key)}"]`);
    if (!c) continue;
    for (const k of ["today", "week", "month"]) {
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

async function hideSite(key) {
  const hidden = [...new Set([...(stats.settings.hidden || []), key])];
  stats.settings = await send("setSettings", { patch: { hidden } });
  editors.delete(key);
  render();
}

async function apply(key, patch) {
  stats = await send("setRule", { key, ...patch });
  render();
}

// ---------- wiring ----------

$("#showAll").addEventListener("click", () => { showAll = !showAll; if (!showAll) query = ""; $("#search").value = query; render(); });
$("#search").addEventListener("input", (e) => { query = e.target.value.trim(); render(); });
$("#pause").addEventListener("click", async () => {
  if (!stats) return;
  stats.settings = await send("setSettings", { patch: { paused: !stats.settings.paused } });
  stats = await send("getStats");
  render();
});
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
