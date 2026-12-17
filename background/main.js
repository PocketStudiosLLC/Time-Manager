// Time Manager background event page.
// Tracks active time per platform, enforces daily limits and blocks,
// manages "Finish current media" grace, and keeps the toolbar badge current.

import { load, getData, markDirty, markRemoved, persist, exportJson, importJson, wipe } from "./store.js";
import { platformForUrl, platformName } from "../shared/platforms.js";
import { dayKey, nextReset, splitByDay, totals, rollup } from "../shared/days.js";
import { formatBadge } from "../shared/format.js";
import { normalizeBlockedUrl, matchBlockedUrl } from "../shared/urls.js";

const CHECKPOINT_MIN = 1;
const IDLE_SEC = 60;                 // stop counting foreground time after 1 min idle
const MAX_SEGMENT_MS = 150 * 1000;   // longer means we were asleep/suspended
const SLEEP_CREDIT_MS = 60 * 1000;   // credit at most one checkpoint period then
const GRACE_BUFFER_MS = 120 * 1000;  // hard cap = media remaining + 2 min
const OPEN_GRACE_MS = 10 * 60 * 1000; // "one more video": time to pick and start it
const BLOCKED_PAGE = browser.runtime.getURL("blocked/blocked.html");
const ALL_URLS = { origins: ["<all_urls>"] };
const MAX_VIDEO_KEYS = 500;          // remembered videos per day (dedupe re-watches)

const COLORS = {
  lav: "#8B85FF", ink: "#1F1D3A", ring: "#A78BFA", white: "#FFFFFF", gray: "#5A5E69",
};
const ICON = { 16: "icons/icon-16.png", 32: "icons/icon-32.png" };
const ICON_PAUSED = { 16: "icons/icon-paused-16.png", 32: "icons/icon-paused-32.png" };

let data;
let segments = {};          // platformKey -> segment start (ms)
let focusedWindowId = browser.windows.WINDOW_ID_NONE;
let idleState = "active";
let currentDay = null;
const lastSent = new Map(); // tabId -> JSON of last sync (minus remainingMs)
let fastTick = null;

// ---------- startup & serialisation ----------

const ready = init();
let queue = Promise.resolve();
/** Run `fn` after init, one at a time, so state changes never interleave. */
function run(fn) {
  const p = queue.then(() => ready).then(fn);
  queue = p.catch((e) => console.error("[Time Manager]", e));
  return p;
}

async function init() {
  data = await load();
  const s = await browser.storage.session.get("segments");
  segments = s.segments || {};
  browser.idle.setDetectionInterval(IDLE_SEC);
  idleState = await browser.idle.queryState(IDLE_SEC);
  const wins = await browser.windows.getAll();
  focusedWindowId = wins.find((w) => w.focused)?.id ?? browser.windows.WINDOW_ID_NONE;
  currentDay = today();
  if (!(await browser.alarms.get("checkpoint"))) {
    browser.alarms.create("checkpoint", { periodInMinutes: CHECKPOINT_MIN });
  }
  scheduleRollover();
  browser.action.setBadgeBackgroundColor({ color: COLORS.lav });
  browser.action.setBadgeTextColor?.({ color: COLORS.white });
}

ready.then(() => run(reconcile));

function today(now = Date.now()) { return dayKey(now, data.settings.resetHour); }

function scheduleRollover() {
  browser.alarms.create("rollover", { when: nextReset(Date.now(), data.settings.resetHour) + 500 });
}

// ---------- time accounting ----------

function addTime(key, start, end) {
  let len = end - start;
  if (len <= 0) return;
  if (len > MAX_SEGMENT_MS) start = end - SLEEP_CREDIT_MS;
  for (const { day, sec } of splitByDay(start, end, data.settings.resetHour)) {
    data.days[day] ??= {};
    data.days[day][key] = (data.days[day][key] || 0) + sec;
    markDirty("day:" + day);
  }
}

function closeSegment(key, now) {
  if (segments[key] == null) return;
  addTime(key, segments[key], now);
  delete segments[key];
}

/** Close and reopen every open segment at `now` (keeps storage current). */
function checkpointSegments(now) {
  for (const key of Object.keys(segments)) {
    addTime(key, segments[key], now);
    segments[key] = now;
  }
}

function usedToday(key, now = Date.now()) {
  const stored = data.days[today(now)]?.[key] || 0;
  const open = segments[key] != null ? Math.max(0, now - segments[key]) / 1000 : 0;
  return stored + open;
}

function lockInfo(key, now = Date.now()) {
  const t = today(now);
  let ls = data.lockState[key];
  if (!ls || ls.date !== t) {
    ls = data.lockState[key] = { date: t, graceCount: 0, grace: null };
    markDirty("lockState");
  }
  return ls;
}

function rule(key) { return data.rules[key] || null; }

function isOverLimit(key, now = Date.now()) {
  const r = rule(key);
  return !!(r?.dailyLimitSec && usedToday(key, now) >= r.dailyLimitSec - 0.5);
}

function remainingSec(key, now = Date.now()) {
  const r = rule(key);
  if (!r?.dailyLimitSec) return null;
  return Math.max(0, r.dailyLimitSec - usedToday(key, now));
}

function isExcluded(key) { return (data.settings.excluded || []).includes(key); }

function isPaused() { return !!data.settings.paused; }

function blockedUrlFor(url) { return isPaused() ? null : matchBlockedUrl(url, data.settings.blockedUrls); }

/** Today's watched-video count, reset at the day boundary. */
function videoInfo(now = Date.now()) {
  const t = today(now);
  if (data.videoState?.date !== t) {
    data.videoState = { date: t, count: 0, keys: [] };
    markDirty("videoState");
  }
  return data.videoState;
}

/** The daily video cap that applies on platform `p`, or null. */
function videoMaxFor(p) {
  const s = data.settings;
  if (!p || !s.videoLimitOn) return null;
  if (s.videoScope === "youtube" && p.key !== "youtube") return null;
  return s.videoLimit;
}

function checkDay(now) {
  const t = today(now);
  if (t === currentDay) return;
  checkpointSegments(now); // splitByDay puts each part in the right day
  currentDay = t;
  const before = new Set(Object.keys(data.days));
  rollup(data, t);
  for (const d of before) if (!(d in data.days)) markRemoved("day:" + d);
  for (const [k, ls] of Object.entries(data.lockState)) if (ls.date !== t) delete data.lockState[k];
  videoInfo(now);
  markDirty("months"); markDirty("lockState");
  lastSent.clear();
  scheduleRollover();
}

// ---------- reconcile: the one place state is recomputed ----------

function noteSite(p, tab, now) {
  const s = data.sites[p.key];
  const fav = /^(https?:|data:image\/)/.test(tab.favIconUrl || "") ? tab.favIconUrl : s?.favicon;
  if (!s || s.favicon !== fav || s.name !== p.name || now - (s.lastSeen || 0) > 3600e3) {
    data.sites[p.key] = { name: p.name, favicon: fav || null, lastSeen: now };
    markDirty("sites");
  }
}

async function scan(now) {
  const tabs = await browser.tabs.query({});
  const active = new Set();
  const tabPlatform = new Map();
  for (const t of tabs) {
    if (t.incognito && !data.settings.trackPrivate) continue;
    if (blockedUrlFor(t.url || "")) continue; // about to be redirected
    const p = platformForUrl(t.url || "");
    if (!p || isExcluded(p.key)) continue;
    tabPlatform.set(t.id, p);
    noteSite(p, t, now);
    if (!isPaused()) { // paused: keep counting, but nothing is blocked or locked
      if (rule(p.key)?.blocked) continue;
      if (isOverLimit(p.key, now)) {
        const g = lockInfo(p.key, now).grace;
        if (!g || g.tabId !== t.id) continue; // locked tabs don't accrue time
      }
    }
    const foreground = t.active && t.windowId === focusedWindowId && idleState === "active";
    const audio = data.settings.countAudio && t.audible && !t.mutedInfo?.muted;
    if (foreground || audio) active.add(p.key);
  }
  return { tabs, active, tabPlatform };
}

async function reconcile() {
  const now = Date.now();
  checkDay(now);
  let { tabs, active, tabPlatform } = await scan(now);

  for (const key of Object.keys(segments)) if (!active.has(key)) closeSegment(key, now);
  for (const key of active) if (segments[key] == null) segments[key] = now;

  // A platform may have just gone over its limit with an open segment; rescan once.
  const crossed = [...active].some((k) => isOverLimit(k, now) && !lockInfo(k, now).grace);
  if (crossed) {
    ({ tabs, active, tabPlatform } = await scan(now));
    for (const key of Object.keys(segments)) if (!active.has(key)) closeSegment(key, now);
  }

  // Grace ends if its tab is gone, left the platform, or passed the cap.
  for (const [key, ls] of Object.entries(data.lockState)) {
    const g = ls.grace;
    if (!g) continue;
    if (tabPlatform.get(g.tabId)?.key !== key || now > g.capAt || !isOverLimit(key, now)) {
      ls.grace = null;
      markDirty("lockState");
    }
  }

  await browser.storage.session.set({ segments });
  await persist();

  for (const t of tabs) {
    const pattern = blockedUrlFor(t.url || "");
    if (pattern) { redirectToBlockedUrl(t, pattern); continue; }
    const p = tabPlatform.get(t.id);
    if (p && !isPaused() && rule(p.key)?.blocked) redirectToBlocked(t, p);
  }
  await pushSync(tabs, tabPlatform, active, now);
  updateBadges(tabs, tabPlatform, active, now);
  scheduleLimitAlarm(active, now);
}

// ---------- content-script sync ----------

function buildSync(tabId, p, active, now) {
  if (!p || isPaused()) return { tracked: false }; // paused: the page agent stands down
  const r = rule(p.key);
  const ls = lockInfo(p.key, now);
  const over = isOverLimit(p.key, now);
  const graceHere = !!(ls.grace && ls.grace.tabId === tabId);
  const rem = remainingSec(p.key, now);
  return {
    tracked: true,
    videoMax: videoMaxFor(p),
    videoCount: videoInfo(now).count,
    key: p.key,
    name: p.name,
    blocked: !!r?.blocked,
    limitSec: r?.dailyLimitSec || null,
    remainingMs: rem == null ? null : Math.round(rem * 1000),
    counting: active.has(p.key),
    locked: over,
    graceHere,
    graceCapAt: graceHere ? ls.grace.capAt : null,
    graceOpen: graceHere && !!ls.grace.open,
    graceLeft: Math.max(0, data.settings.graceMax - ls.graceCount),
    graceMax: data.settings.graceMax,
    resetAt: nextReset(now, data.settings.resetHour),
  };
}

const UNTRACKED = JSON.stringify({ tracked: false });

async function pushSync(tabs, tabPlatform, active, now) {
  const jobs = [];
  for (const t of tabs) {
    const p = tabPlatform.get(t.id);
    if (!p) {
      // Tell a tab that was tracked (and may be locked) that it no longer is, e.g. when paused.
      if (/^https?:/.test(t.url || "") && lastSent.get(t.id) !== UNTRACKED) {
        lastSent.set(t.id, UNTRACKED);
        jobs.push(browser.tabs.sendMessage(t.id, { type: "sync", state: { tracked: false } }).catch(() => {}));
      }
      continue;
    }
    const state = buildSync(t.id, p, active, now);
    const sig = JSON.stringify({ ...state, remainingMs: state.counting ? null : state.remainingMs });
    const needs = lastSent.get(t.id) !== sig || (state.limitSec && state.counting);
    if (!needs) continue;
    lastSent.set(t.id, sig);
    jobs.push(browser.tabs.sendMessage(t.id, { type: "sync", state }).catch(() => lastSent.delete(t.id)));
  }
  await Promise.all(jobs);
}

// ---------- badge ----------

let iconPaused = false;

/** Paused shows in the toolbar icon itself (grayed out), not as badge text. */
function updateIcon() {
  if (isPaused() === iconPaused) return;
  iconPaused = isPaused();
  browser.action.setIcon?.({ path: iconPaused ? ICON_PAUSED : ICON })?.catch?.(() => {});
}

function updateBadges(tabs, tabPlatform, active, now) {
  updateIcon();
  let needFast = false;
  for (const t of tabs) {
    if (!t.active) continue;
    const p = tabPlatform.get(t.id);
    let text = "";
    let bg = COLORS.lav, fg = COLORS.white;
    if (p && isPaused()) {
      // Still tracking: show today's time, in gray to match the paused icon.
      const used = usedToday(p.key, now);
      text = formatBadge(used);
      bg = COLORS.gray; fg = COLORS.white;
      if (used < 60 && active.has(p.key)) needFast = true;
    } else if (p) {
      const r = rule(p.key);
      const ls = lockInfo(p.key, now);
      const rem = remainingSec(p.key, now);
      if (ls.grace && ls.grace.tabId === t.id) {
        text = "▶" + formatBadge(Math.max(0, (ls.grace.capAt - GRACE_BUFFER_MS - now) / 1000));
        bg = COLORS.ring; fg = COLORS.ink;
      } else if (r?.dailyLimitSec && rem <= 0) {
        text = "0m"; bg = COLORS.ink; fg = COLORS.ring;
      } else if (r?.dailyLimitSec) {
        text = formatBadge(rem);
        if (rem <= 300) { bg = COLORS.ring; fg = COLORS.ink; }
        if (rem <= 65 && active.has(p.key)) needFast = true;
      } else {
        const used = usedToday(p.key, now);
        text = formatBadge(used);
        if (used < 60 && active.has(p.key)) needFast = true;
      }
    }
    browser.action.setBadgeText({ tabId: t.id, text });
    if (text) {
      browser.action.setBadgeBackgroundColor({ tabId: t.id, color: bg });
      browser.action.setBadgeTextColor?.({ tabId: t.id, color: fg });
    }
  }
  clearTimeout(fastTick);
  if (needFast) fastTick = setTimeout(() => run(reconcile), 1000);
}

// ---------- alarms ----------

function scheduleLimitAlarm(active, now) {
  let soonest = Infinity;
  for (const key of active) {
    const rem = remainingSec(key, now);
    if (rem != null && rem > 0) soonest = Math.min(soonest, now + rem * 1000);
  }
  for (const ls of Object.values(data.lockState)) {
    if (ls.grace) soonest = Math.min(soonest, ls.grace.capAt + 250);
  }
  if (soonest === Infinity) browser.alarms.clear("limit");
  else browser.alarms.create("limit", { when: soonest });
}

browser.alarms.onAlarm.addListener((alarm) => {
  run(async () => {
    if (alarm.name === "checkpoint") checkpointSegments(Date.now());
    if (alarm.name === "rollover") scheduleRollover();
    await reconcile();
  });
});

// ---------- blocking ----------

function redirectToBlocked(tab, p) {
  if (!tab.url || tab.url.startsWith(BLOCKED_PAGE)) return;
  const url = `${BLOCKED_PAGE}?site=${encodeURIComponent(p.key)}&from=${encodeURIComponent(tab.url)}`;
  browser.tabs.update(tab.id, { url }).catch(() => {});
}

function redirectToBlockedUrl(tab, pattern) {
  if (!tab.url || tab.url.startsWith(BLOCKED_PAGE)) return;
  const url = `${BLOCKED_PAGE}?url=${encodeURIComponent(pattern)}&from=${encodeURIComponent(tab.url)}`;
  browser.tabs.update(tab.id, { url }).catch(() => {});
}

browser.webNavigation.onBeforeNavigate.addListener((d) => {
  if (d.frameId !== 0) return;
  run(async () => {
    const pattern = blockedUrlFor(d.url);
    if (pattern) return redirectToBlockedUrl({ id: d.tabId, url: d.url }, pattern);
    const p = platformForUrl(d.url);
    if (p && !isPaused() && rule(p.key)?.blocked && !isExcluded(p.key)) {
      redirectToBlocked({ id: d.tabId, url: d.url }, p);
    }
  });
});

// ---------- browser events ----------

const kick = () => run(reconcile);
browser.tabs.onActivated.addListener(kick);
browser.tabs.onRemoved.addListener((tabId) => { lastSent.delete(tabId); kick(); });
browser.tabs.onCreated.addListener(kick);
browser.tabs.onUpdated.addListener((tabId, info) => {
  if ("url" in info || "audible" in info || "mutedInfo" in info || info.status === "complete") {
    if ("url" in info) lastSent.delete(tabId);
    kick();
  }
});
browser.windows.onFocusChanged.addListener((id) => run(async () => { focusedWindowId = id; await reconcile(); }));
browser.idle.onStateChanged.addListener((s) => run(async () => { idleState = s; await reconcile(); }));

browser.runtime.onInstalled.addListener(async ({ reason }) => {
  await ready;
  if (reason === "install") {
    // A fresh install starts empty, even if Firefox kept storage from an earlier copy with the same ID.
    await run(async () => {
      segments = {};
      await browser.storage.session.remove("segments");
      await wipe();
      data = getData();
      lastSent.clear();
      await reconcile();
    });
    browser.tabs.create({ url: browser.runtime.getURL("onboarding/onboarding.html") });
  }
  if (await browser.permissions.contains(ALL_URLS)) injectIntoOpenTabs();
});
browser.runtime.onStartup.addListener(kick);
browser.permissions.onAdded.addListener(() => injectIntoOpenTabs());

/** Content scripts only load on new pages; add them to tabs that were already open. */
async function injectIntoOpenTabs() {
  const tabs = await browser.tabs.query({ url: ["http://*/*", "https://*/*"] });
  await Promise.all(tabs.map(async (t) => {
    try {
      await browser.scripting.executeScript({ target: { tabId: t.id }, files: ["content/page-hook.js"], world: "MAIN" });
      await browser.scripting.executeScript({ target: { tabId: t.id }, files: ["content/agent.js"] });
    } catch { /* restricted page */ }
  }));
  kick();
}

// ---------- messages ----------

async function senderPlatform(sender) {
  const tab = sender.tab;
  if (!tab || isPaused()) return null;
  if (tab.incognito && !data.settings.trackPrivate) return null;
  const p = platformForUrl(tab.url || "");
  return p && !isExcluded(p.key) ? p : null;
}

async function statsPayload() {
  const now = Date.now();
  checkpointSegments(now);
  await browser.storage.session.set({ segments });
  await persist();
  const t = today(now);
  const tot = totals(data.days, data.months, t, data.settings.weekStart);
  const keys = new Set([...Object.keys(tot), ...Object.keys(data.rules)]);
  const [cur] = await browser.tabs.query({ active: true, currentWindow: true });
  const curP = cur ? platformForUrl(cur.url || "") : null;
  if (curP && !isExcluded(curP.key)) keys.add(curP.key);
  const sites = [...keys].filter((k) => !isExcluded(k)).map((key) => {
    const r = rule(key);
    const ls = data.lockState[key];
    return {
      key,
      name: data.sites[key]?.name || platformName(key),
      favicon: data.sites[key]?.favicon || null,
      today: tot[key]?.today || 0,
      week: tot[key]?.week || 0,
      month: tot[key]?.month || 0,
      year: tot[key]?.year || 0,
      dailyLimitSec: r?.dailyLimitSec || null,
      blocked: !!r?.blocked,
      remainingSec: remainingSec(key, now),
      locked: isOverLimit(key, now) || !!r?.blocked,
      graceCount: ls?.date === t ? ls.graceCount : 0,
    };
  });
  const todayTotal = Object.values(tot).reduce((a, x) => a + x.today, 0);
  return { sites, todayTotal, currentKey: curP?.key || null, settings: data.settings,
    videosToday: videoInfo(now).count,
    resetAt: nextReset(now, data.settings.resetHour) };
}

const handlers = {
  async hello(msg, sender) {
    await reconcile();
    const p = await senderPlatform(sender);
    const { active } = await scan(Date.now());
    if (p && rule(p.key)?.blocked) redirectToBlocked(sender.tab, p);
    const state = buildSync(sender.tab.id, p, active, Date.now());
    lastSent.set(sender.tab.id, JSON.stringify({ ...state, remainingMs: state.counting ? null : state.remainingMs }));
    return state;
  },

  async limitReached() { await reconcile(); },

  // A video on this tab passed the "watched" threshold (spec §6.7).
  async videoWatched({ key }, sender) {
    const p = await senderPlatform(sender);
    const max = videoMaxFor(p);
    if (max == null || typeof key !== "string" || !key) return { counted: false };
    const vs = videoInfo();
    if (!vs.keys.includes(key)) {
      vs.keys.push(key);
      if (vs.keys.length > MAX_VIDEO_KEYS) vs.keys.splice(0, vs.keys.length - MAX_VIDEO_KEYS);
      vs.count += 1;
      markDirty("videoState");
      await reconcile();
    }
    return { counted: true, count: vs.count, max };
  },

  async requestGrace(msg, sender) {
    const now = Date.now();
    const p = await senderPlatform(sender);
    if (!p) return { granted: false, reason: "untracked" };
    const ls = lockInfo(p.key, now);
    if (!isOverLimit(p.key, now)) return { granted: false, reason: "notLocked" };
    if (ls.grace?.tabId === sender.tab.id) return { granted: true, capAt: ls.grace.capAt };
    if (ls.graceCount >= data.settings.graceMax) return { granted: false, reason: "noneLeft" };
    if (msg.open) {
      // "One more video": unlock the tab now; the first video played becomes the grace item.
      ls.grace = { tabId: sender.tab.id, startedAt: now, capAt: now + OPEN_GRACE_MS + GRACE_BUFFER_MS, open: true };
    } else {
      const rem = Number(msg.remainingSec);
      if (!Number.isFinite(rem) || rem <= 0) return { granted: false, reason: "noMedia" };
      ls.grace = { tabId: sender.tab.id, startedAt: now, capAt: now + rem * 1000 + GRACE_BUFFER_MS };
    }
    ls.graceCount += 1;
    markDirty("lockState");
    await reconcile();
    return { granted: true, capAt: ls.grace?.capAt ?? now, graceLeft: data.settings.graceMax - ls.graceCount };
  },

  // The grace item's length is now known: an ad ended (YouTube), or the
  // "one more video" grace started its video. Extend the cap to cover it.
  async graceAdjust(msg, sender) {
    const now = Date.now();
    const p = await senderPlatform(sender);
    const ls = p && lockInfo(p.key, now);
    if (!ls?.grace || ls.grace.tabId !== sender.tab.id) return { ok: false };
    if (msg.bound && ls.grace.open) { ls.grace.open = false; markDirty("lockState"); }
    const rem = Number(msg.remainingSec);
    if (!Number.isFinite(rem) || rem <= 0) { await reconcile(); return { ok: true, capAt: ls.grace?.capAt ?? now }; }
    ls.grace.capAt = Math.max(ls.grace.capAt, now + rem * 1000 + GRACE_BUFFER_MS);
    markDirty("lockState");
    await reconcile();
    return { ok: true, capAt: ls.grace.capAt };
  },

  async graceEnded(msg, sender) {
    const p = await senderPlatform(sender);
    const ls = p && lockInfo(p.key);
    if (ls?.grace && ls.grace.tabId === sender.tab.id) {
      ls.grace = null;
      markDirty("lockState");
    }
    lastSent.delete(sender.tab.id);
    await reconcile();
  },

  async closeTab(msg, sender) {
    const tab = sender.tab;
    if (!tab) return;
    const siblings = await browser.tabs.query({ windowId: tab.windowId });
    if (siblings.length <= 1) await browser.tabs.create({ windowId: tab.windowId });
    await browser.tabs.remove(tab.id);
  },

  async getStats() { return statsPayload(); },

  async setRule({ key, dailyLimitSec, blocked }) {
    if (!key) return;
    const r = { ...(data.rules[key] || {}) };
    if (dailyLimitSec !== undefined) r.dailyLimitSec = dailyLimitSec > 0 ? Math.round(dailyLimitSec) : null;
    if (blocked !== undefined) r.blocked = !!blocked;
    r.updatedAt = Date.now();
    if (!r.dailyLimitSec && !r.blocked) delete data.rules[key];
    else data.rules[key] = r;
    if (!data.sites[key]) data.sites[key] = { name: platformName(key), favicon: null, lastSeen: Date.now() };
    markDirty("rules"); markDirty("sites");
    lastSent.clear();
    await reconcile();
    return statsPayload();
  },

  async setSettings({ patch }) {
    const s = { ...data.settings, ...patch };
    s.resetHour = Math.min(23, Math.max(0, Math.floor(Number(s.resetHour) || 0)));
    s.weekStart = Number(s.weekStart) === 0 ? 0 : 1;
    delete s.idleSec; delete s.warn5;
    s.graceMax = Math.min(5, Math.max(0, Math.floor(Number(s.graceMax) || 0)));
    s.excluded = Array.isArray(s.excluded) ? s.excluded.map((x) => String(x).trim().toLowerCase()).filter(Boolean) : [];
    s.hidden = Array.isArray(s.hidden) ? [...new Set(s.hidden.map(String))] : [];
    s.blockedUrls = Array.isArray(s.blockedUrls) ? [...new Set(s.blockedUrls.map(normalizeBlockedUrl).filter(Boolean))] : [];
    s.videoLimitOn = !!s.videoLimitOn;
    s.videoLimit = Math.min(999, Math.max(1, Math.floor(Number(s.videoLimit)) || 10));
    s.videoScope = s.videoScope === "youtube" ? "youtube" : "all";
    s.paused = !!s.paused;
    if (s.paused !== !!data.settings.paused) checkpointSegments(Date.now());
    if (s.resetHour !== data.settings.resetHour) checkpointSegments(Date.now());
    data.settings = s;
    markDirty("settings");
    currentDay = today();
    scheduleRollover();
    lastSent.clear();
    await reconcile();
    return data.settings;
  },

  async exportData() { checkpointSegments(Date.now()); await persist(); return exportJson(); },

  async importData({ json }) {
    segments = {};
    await importJson(json);
    data = getData();
    lastSent.clear();
    await reconcile();
    return { ok: true };
  },

  async deleteAll() {
    segments = {};
    await wipe();
    data = getData();
    lastSent.clear();
    await reconcile();
    return { ok: true };
  },
};

browser.runtime.onMessage.addListener((msg, sender) => {
  const h = msg && handlers[msg.type];
  if (!h) return undefined;
  return run(() => h(msg, sender));
});
