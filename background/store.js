// Persistent data in storage.local (spec §5.4).
// Each day is its own storage key ("day:YYYY-MM-DD") so a write only touches
// today's bucket, not the whole history.

export const SCHEMA_VERSION = 1;

export const DEFAULT_SETTINGS = {
  resetHour: 0,        // day boundary, local hour 0–23
  weekStart: 1,        // 0 = Sunday, 1 = Monday
  countAudio: true,    // count background tabs that are playing audio
  friction: true,      // 10 s confirm when loosening a rule on a locked site
  graceMax: 5,         // "Finish current media" uses per site per day (0–5)
  trackPrivate: false, // track private windows
  excluded: [],        // platform keys never tracked
  hidden: [],          // platform keys tracked but not listed in the popup
  blockedUrls: [],     // "host/path" patterns that are never opened (spec §6.6)
  videoLimitOn: false, // lock after a number of videos per day (spec §6.7)
  videoLimit: 10,      // videos per day when videoLimitOn
  videoScope: "all",   // "all" videos, or "youtube" only
  paused: false,       // popup stopwatch: nothing is tracked, limited or blocked (spec §4.4)
};

const data = {
  days: {},       // { "YYYY-MM-DD": { platformKey: seconds } }
  months: {},     // { "YYYY-MM": { platformKey: seconds } }
  sites: {},      // { platformKey: { name, favicon, lastSeen } }
  rules: {},      // { platformKey: { dailyLimitSec, blocked, updatedAt } }
  lockState: {},  // { platformKey: { date, graceCount, grace } }
  videoState: { date: null, count: 0, keys: [] }, // videos watched today
  settings: { ...DEFAULT_SETTINGS },
};

const dirty = new Set();
const removed = new Set();

export function getData() { return data; }

export async function load() {
  const all = await browser.storage.local.get(null);
  data.days = {};
  for (const [k, v] of Object.entries(all)) {
    if (k.startsWith("day:")) data.days[k.slice(4)] = v || {};
  }
  data.months = all.months || {};
  data.sites = all.sites || {};
  data.rules = all.rules || {};
  data.lockState = all.lockState || {};
  data.videoState = all.videoState || { date: null, count: 0, keys: [] };
  data.settings = { ...DEFAULT_SETTINGS, ...(all.settings || {}) };
  if (all.schemaVersion !== SCHEMA_VERSION) {
    await browser.storage.local.set({ schemaVersion: SCHEMA_VERSION });
  }
  return data;
}

/** Mark a top-level key ("rules", "sites", …) or a day ("day:YYYY-MM-DD") for saving. */
export function markDirty(key) { dirty.add(key); removed.delete(key); }
export function markRemoved(key) { removed.add(key); dirty.delete(key); }

export async function persist() {
  if (dirty.size) {
    const obj = {};
    for (const k of dirty) {
      obj[k] = k.startsWith("day:") ? data.days[k.slice(4)] : data[k];
    }
    dirty.clear();
    await browser.storage.local.set(obj);
  }
  if (removed.size) {
    const keys = [...removed];
    removed.clear();
    await browser.storage.local.remove(keys);
  }
}

/** Serialisable snapshot for export. */
export function exportJson() {
  return { app: "time-manager", schemaVersion: SCHEMA_VERSION, exportedAt: new Date().toISOString(),
    days: data.days, months: data.months, sites: data.sites, rules: data.rules, settings: data.settings };
}

function isBucketMap(o) {
  return o && typeof o === "object" && Object.values(o).every((b) =>
    b && typeof b === "object" && Object.values(b).every((n) => typeof n === "number" && n >= 0));
}

/** Replace all data with an export. Throws on invalid input. */
export async function importJson(obj) {
  if (!obj || obj.app !== "time-manager") throw new Error("Not a Time Manager export.");
  if (!isBucketMap(obj.days) || !isBucketMap(obj.months || {})) throw new Error("Export data is malformed.");
  await wipe();
  data.days = obj.days;
  data.months = obj.months || {};
  data.sites = obj.sites || {};
  data.rules = obj.rules || {};
  data.settings = { ...DEFAULT_SETTINGS, ...(obj.settings || {}) };
  data.lockState = {};
  data.videoState = { date: null, count: 0, keys: [] };
  for (const d of Object.keys(data.days)) markDirty("day:" + d);
  ["months", "sites", "rules", "settings", "lockState", "videoState"].forEach(markDirty);
  await persist();
}

export async function wipe() {
  await browser.storage.local.clear();
  await browser.storage.local.set({ schemaVersion: SCHEMA_VERSION });
  data.days = {}; data.months = {}; data.sites = {}; data.rules = {}; data.lockState = {};
  data.videoState = { date: null, count: 0, keys: [] };
  data.settings = { ...DEFAULT_SETTINGS };
  dirty.clear(); removed.clear();
}
