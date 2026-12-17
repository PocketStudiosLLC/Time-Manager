// Drives background/main.js against a fake `browser` API and a fake clock.
// Run with: node tests/background.sim.mjs
import assert from "node:assert/strict";

// ---------- fake clock ----------
const RealDate = Date;
let NOW = new RealDate(2026, 11, 15, 22, 0, 0).getTime();
globalThis.Date = class extends RealDate {
  constructor(...a) { super(...(a.length ? a : [NOW])); }
  static now() { return NOW; }
};
const timers = [];
globalThis.setTimeout = (fn, ms) => { const t = { fn, at: NOW + (ms || 0) }; timers.push(t); return t; };
globalThis.clearTimeout = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };

// ---------- fake browser ----------
const ev = () => { const ls = []; return { addListener: (f) => ls.push(f), fire: (...a) => ls.map((f) => f(...a)), ls }; };
const local = {};
let session = {};
const alarms = {};
const sent = [];       // { tabId, msg }
const updates = [];    // { tabId, url }
const badges = {};
let icon = null;
let tabs = [];

const matchTab = (t, q) =>
  (q.active === undefined || t.active === q.active) &&
  (q.windowId === undefined || t.windowId === q.windowId) &&
  (q.currentWindow === undefined || t.windowId === 1) &&
  (q.url === undefined || /^https?:/.test(t.url));

globalThis.browser = {
  storage: {
    local: {
      get: async () => structuredClone(local),
      set: async (o) => { Object.assign(local, structuredClone(o)); },
      remove: async (ks) => { for (const k of [].concat(ks)) delete local[k]; },
      clear: async () => { for (const k of Object.keys(local)) delete local[k]; },
    },
    session: { get: async () => structuredClone(session), set: async (o) => { session = { ...session, ...structuredClone(o) }; }, remove: async (k) => { delete session[k]; } },
  },
  idle: { setDetectionInterval() {}, queryState: async () => "active", onStateChanged: ev() },
  windows: { WINDOW_ID_NONE: -1, getAll: async () => [{ id: 1, focused: true }], onFocusChanged: ev() },
  tabs: {
    query: async (q = {}) => tabs.filter((t) => matchTab(t, q)).map((t) => ({ ...t })),
    sendMessage: async (tabId, msg) => { sent.push({ tabId, msg }); },
    update: async (tabId, p) => { updates.push({ tabId, ...p }); const t = tabs.find((x) => x.id === tabId); if (t) t.url = p.url; },
    create: async () => ({}),
    remove: async (id) => { tabs = tabs.filter((t) => t.id !== id); },
    onActivated: ev(), onRemoved: ev(), onCreated: ev(), onUpdated: ev(),
  },
  alarms: {
    get: async (n) => alarms[n],
    create: (n, o) => { alarms[n] = { name: n, ...o }; },
    clear: async (n) => { delete alarms[n]; },
    onAlarm: ev(),
  },
  action: {
    setBadgeText: ({ tabId, text }) => { badges[tabId] = text; },
    setBadgeBackgroundColor() {}, setBadgeTextColor() {},
    setIcon: async ({ path }) => { icon = path; },
  },
  runtime: {
    getURL: (p) => `moz-extension://test/${p}`,
    onMessage: ev(), onInstalled: ev(), onStartup: ev(),
  },
  permissions: { contains: async () => true, onAdded: ev() },
  webNavigation: { onBeforeNavigate: ev() },
  scripting: { executeScript: async () => [] },
};

const tab = (id, url, extra = {}) => ({ id, windowId: 1, url, active: false, audible: false, mutedInfo: { muted: false }, incognito: false, ...extra });

// ---------- helpers ----------
const flush = () => new Promise((r) => setImmediate(r));
async function settle() { for (let i = 0; i < 20; i++) await flush(); }
const msg = async (m, tabId) => {
  const res = browser.runtime.onMessage.fire(m, { tab: tabs.find((t) => t.id === tabId) });
  const out = await res[0];
  await settle();
  return out;
};
/** Advance the clock minute by minute, firing the checkpoint alarm each minute. */
async function advance(sec) {
  const end = NOW + sec * 1000;
  while (NOW < end) {
    NOW = Math.min(end, NOW + 60000);
    for (const t of timers.splice(0)) if (t.at <= NOW) t.fn(); else timers.push(t);
    browser.alarms.onAlarm.fire({ name: "checkpoint" });
    for (const name of ["limit", "rollover"]) {
      if (alarms[name] && alarms[name].when <= NOW) { delete alarms[name]; browser.alarms.onAlarm.fire({ name }); }
    }
    await settle();
  }
}
const stats = () => msg({ type: "getStats" });
const site = async (key) => (await stats()).sites.find((s) => s.key === key);
const lastSync = (tabId) => [...sent].reverse().find((s) => s.tabId === tabId && s.msg.type === "sync")?.msg.state;
const near = (a, b, tol, label) => assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} not within ${tol} of ${b}`);

// ---------- scenarios ----------
tabs = [tab(1, "https://www.youtube.com/watch?v=abc", { active: true })];
await import("../background/main.js");
await settle();

// 1. Foreground time
await advance(30 * 60);
near((await site("youtube")).today, 1800, 2, "youtube foreground 30m");
console.log("ok  foreground time counts");

// 2. Background audio + foreground site both count; two playing tabs count once
tabs = [
  tab(1, "https://www.youtube.com/watch?v=abc", { audible: true }),
  tab(4, "https://www.youtube.com/watch?v=def", { audible: true }),
  tab(2, "https://music.youtube.com/watch?v=song", { audible: true }),
  tab(3, "https://en.wikipedia.org/wiki/Clock", { active: true }),
];
browser.tabs.onActivated.fire({}); await settle();
await advance(10 * 60);
near((await site("youtube")).today, 2400, 3, "youtube counted once across 2 tabs");
near((await site("youtube-music")).today, 600, 3, "ytm background audio");
near((await site("wikipedia")).today, 600, 3, "wikipedia foreground");
console.log("ok  background audio counts, duplicate tabs count once");

// 3. Muted audible tab does not count
tabs.find((t) => t.id === 2).mutedInfo = { muted: true };
browser.tabs.onUpdated.fire(2, { mutedInfo: { muted: true } }); await settle();
await advance(5 * 60);
near((await site("youtube-music")).today, 600, 3, "muted tab not counted");
console.log("ok  muted tabs don't count");

// 4. Daily limit: 1h on YouTube, 40m used -> locks after 20 more minutes
tabs = [tab(1, "https://www.youtube.com/watch?v=abc", { active: true, audible: true }), tab(4, "https://www.youtube.com/watch?v=def")];
browser.tabs.onActivated.fire({}); await settle();
await msg({ type: "setRule", key: "youtube", dailyLimitSec: 3600 });
let s = await site("youtube");
assert.ok(!s.locked && s.remainingSec > 0, "not yet locked");
const hello = await msg({ type: "hello" }, 1);
assert.equal(hello.counting, true);
assert.ok(hello.remainingMs > 0 && hello.limitSec === 3600);
await advance(s.remainingSec + 61);
s = await site("youtube");
assert.equal(s.locked, true, "locked at limit");
near(s.today, 3600, 62, "usage stops at limit");
assert.equal(lastSync(1).locked, true, "tab 1 told to lock");
assert.equal(lastSync(4).locked, true, "tab 4 told to lock");
assert.equal(badges[1], "0m");
const lockedAt = s.today;
await advance(5 * 60);
near((await site("youtube")).today, lockedAt, 1, "locked tabs don't accrue");
console.log("ok  limit locks every tab of the site and stops the clock");

// 5. Finish current media: 5 per day, grace tab counts, ends on graceEnded
for (let i = 1; i <= 5; i++) {
  const g = await msg({ type: "requestGrace", remainingSec: 120 }, 1);
  assert.equal(g.granted, true, `grace ${i} granted`);
  assert.equal(lastSync(1).graceHere, true);
  assert.equal(lastSync(4).graceHere, false, "other tab stays locked");
  assert.ok(badges[1].startsWith("▶"));
  const before = (await site("youtube")).today;
  await advance(60);
  near((await site("youtube")).today, before + 60, 2, "grace time counted");
  await msg({ type: "graceEnded", reason: "ended" }, 1);
  assert.equal(lastSync(1).graceHere, false);
  assert.equal(lastSync(1).graceLeft, 5 - i);
}
const denied = await msg({ type: "requestGrace", remainingSec: 120 }, 1);
assert.equal(denied.granted, false);
assert.equal(denied.reason, "noneLeft");
console.log("ok  finish-current-media allowed exactly 5 times");

// 6. Grace hard cap (remaining + 2 min)
await msg({ type: "setSettings", patch: { graceMax: 5 } });
// new site to get fresh grace count
await msg({ type: "setRule", key: "youtube-music", dailyLimitSec: 60 });
tabs.push(tab(2, "https://music.youtube.com/watch?v=song", { audible: true }));
browser.tabs.onCreated.fire({}); await settle();
await advance(120);
assert.equal((await site("youtube-music")).locked, true);
const g = await msg({ type: "requestGrace", remainingSec: 60 }, 2);
assert.equal(g.granted, true);
await advance(4 * 60);
assert.equal(lastSync(2).graceHere, false, "grace ended at hard cap");
console.log("ok  grace ends at the hard cap");

// 7. Raising the limit unlocks
await msg({ type: "setRule", key: "youtube", dailyLimitSec: 3 * 3600 });
assert.equal(lastSync(1).locked, false, "raised limit unlocks");
console.log("ok  raising a limit unlocks");

// 8. Block redirects open tabs and new navigations
await msg({ type: "setRule", key: "wikipedia", blocked: true });
tabs.push(tab(3, "https://en.wikipedia.org/wiki/Clock"));
browser.tabs.onUpdated.fire(3, { url: tabs.at(-1).url }); await settle();
assert.ok(updates.some((u) => u.tabId === 3 && u.url.startsWith("moz-extension://test/blocked/blocked.html?site=wikipedia")), "open tab redirected");
browser.webNavigation.onBeforeNavigate.fire({ frameId: 0, tabId: 9, url: "https://de.wikipedia.org/" }); await settle();
assert.ok(updates.some((u) => u.tabId === 9), "navigation redirected");
console.log("ok  block redirects to the blocked page");

// 9. Midnight rollover clears locks and starts a new day
await msg({ type: "setRule", key: "youtube", dailyLimitSec: 600 });
await advance(15 * 60);
assert.equal((await site("youtube")).locked, true);
const yesterday = (await site("youtube")).today;
const midnight = new RealDate(2026, 11, 16, 0, 0, 30).getTime();
await advance((midnight - NOW) / 1000);
s = await site("youtube");
assert.ok(s.today < 60, `today resets after midnight (got ${s.today})`);
assert.equal(s.locked, false);
near(s.week, yesterday + s.today, 120, "week keeps yesterday");
assert.equal(lastSync(1).locked, false);
assert.equal(lastSync(1).graceLeft, 5, "grace count resets");
console.log("ok  midnight resets today and locks");

// 10. Export / import round-trip
const exported = await msg({ type: "exportData" });
await msg({ type: "deleteAll" });
assert.equal((await stats()).sites.find((x) => x.key === "youtube")?.year || 0 , (await site("youtube"))?.year || 0);
await msg({ type: "importData", json: exported });
assert.ok((await site("youtube")).year > 3600, "import restores history");
console.log("ok  export / import");

// 11. Hiding a site keeps tracking it; idle and warning settings are gone
let st = await msg({ type: "setSettings", patch: { hidden: ["youtube", "youtube"], idleSec: 5, warn5: true } });
assert.deepEqual(st.hidden, ["youtube"]);
assert.ok(!("idleSec" in st) && !("warn5" in st), "removed settings are dropped");
const before = (await site("youtube")).today;
await advance(120);
assert.ok((await site("youtube")).today > before, "hidden site still tracked");
assert.ok((await site("youtube")).month >= (await site("youtube")).week - 7 * 86400, "month total present");
st = await msg({ type: "setSettings", patch: { hidden: [] } });
assert.deepEqual(st.hidden, []);
assert.ok(!("warn" in lastSync(1)), "no warning flag in sync");
console.log("ok  hidden sites keep tracking");

// 12. Blocked pages redirect matching addresses only
st = await msg({ type: "setSettings", patch: { blockedUrls: ["https://www.News.example/Popup/", "news.example/popup", " ", "ads.example.net"] } });
assert.deepEqual(st.blockedUrls, ["news.example/popup", "ads.example.net"], "normalised and de-duplicated");
updates.length = 0;
browser.webNavigation.onBeforeNavigate.fire({ frameId: 0, tabId: 20, url: "https://news.example/popup/42" }); await settle();
assert.ok(updates.some((u) => u.tabId === 20 && u.url.startsWith("moz-extension://test/blocked/blocked.html?url=news.example%2Fpopup&from=")), "pop-up link redirected");
browser.webNavigation.onBeforeNavigate.fire({ frameId: 0, tabId: 21, url: "https://news.example/story" }); await settle();
assert.ok(!updates.some((u) => u.tabId === 21), "rest of the site still opens");
browser.webNavigation.onBeforeNavigate.fire({ frameId: 3, tabId: 22, url: "https://ads.example.net/frame" }); await settle();
assert.ok(!updates.some((u) => u.tabId === 22), "frames are left alone");
tabs.push(tab(23, "https://cdn.ads.example.net/x"));
browser.tabs.onCreated.fire({}); await settle();
assert.ok(updates.some((u) => u.tabId === 23 && u.url.includes("?url=ads.example.net")), "open tab redirected");
tabs = tabs.filter((t) => t.id !== 23);
await msg({ type: "setSettings", patch: { blockedUrls: [] } });
console.log("ok  blocked pages redirect matching addresses");

// 13. Video limit: off by default, counts each video once, respects the scope, resets daily
st = (await stats()).settings;
assert.equal(st.videoLimitOn, false, "off by default");
assert.equal(st.videoScope, "all", "all videos by default");
assert.equal(st.videoLimit, 10);
await msg({ type: "setRule", key: "youtube", dailyLimitSec: 0 });
tabs.push(tab(30, "https://vimeo.com/123"));
browser.tabs.onCreated.fire({}); await settle();
let r = await msg({ type: "videoWatched", key: "youtube:a" }, 1);
assert.equal(r.counted, false, "not counted while off");
st = await msg({ type: "setSettings", patch: { videoLimitOn: true, videoLimit: "3", videoScope: "bogus" } });
assert.equal(st.videoLimit, 3);
assert.equal(st.videoScope, "all");
assert.equal(lastSync(1).videoMax, 3, "tabs told the cap");
await msg({ type: "videoWatched", key: "youtube:a" }, 1);
await msg({ type: "videoWatched", key: "youtube:a" }, 4);
r = await msg({ type: "videoWatched", key: "vimeo.com/123#v" }, 30);
assert.equal(r.count, 2, "same video counts once; other sites count with 'all'");
assert.equal(lastSync(1).videoCount, 2, "count pushed to tabs");
assert.equal((await stats()).videosToday, 2);
await msg({ type: "setSettings", patch: { videoScope: "youtube" } });
assert.equal(lastSync(30).videoMax, null, "other sites exempt with 'YouTube only'");
r = await msg({ type: "videoWatched", key: "vimeo.com/123#w" }, 30);
assert.equal(r.counted, false);
await msg({ type: "videoWatched", key: "youtube:b" }, 1);
assert.equal(lastSync(1).videoCount, 3);
const nextMidnight = new RealDate(2026, 11, 17, 0, 0, 30).getTime();
await advance((nextMidnight - NOW) / 1000);
assert.equal(lastSync(1).videoCount, 0, "count resets at the new day");
tabs = tabs.filter((t) => t.id !== 30);
await msg({ type: "setSettings", patch: { videoLimitOn: false, videoScope: "all" } });
console.log("ok  video limit counts, scopes and resets");

// 14. "One more video": an open grace unlocks the tab, then binds to the video it plays
await msg({ type: "setRule", key: "youtube", dailyLimitSec: 60 });
tabs = tabs.filter((t) => t.id === 1 || t.id === 4);
tabs.find((t) => t.id === 1).active = true;
await advance(120);
assert.equal((await site("youtube")).locked, true);
const graceBefore = lastSync(1).graceLeft;
let og = await msg({ type: "requestGrace", open: true }, 1);
assert.equal(og.granted, true, "open grace granted with nothing playing");
assert.equal(lastSync(1).graceHere, true);
assert.equal(lastSync(1).graceOpen, true, "tab told it's an open grace");
assert.equal(lastSync(1).graceLeft, graceBefore - 1, "uses one extension");
assert.equal(lastSync(4).graceHere, false, "other tabs stay locked");
const adj = await msg({ type: "graceAdjust", bound: true, remainingSec: 1800 }, 1);
assert.ok(adj.ok && adj.capAt >= NOW + 1800e3, "cap covers the chosen video");
assert.equal(lastSync(1).graceOpen, false, "bound to the video");
await msg({ type: "graceEnded", reason: "ended" }, 1);
assert.equal(lastSync(1).graceHere, false);
console.log("ok  one more video: open grace binds to the first video");

// 15. Pause: time is still tracked, but nothing is limited or blocked; locked tabs are released
await msg({ type: "setRule", key: "wikipedia", blocked: true });
await msg({ type: "setSettings", patch: { blockedUrls: ["news.example/popup"], videoLimitOn: true } });
assert.equal(lastSync(1).locked, true, "locked before pausing");
st = await msg({ type: "setSettings", patch: { paused: true } });
assert.equal(st.paused, true);
assert.deepEqual(lastSync(1), { tracked: false }, "locked tab released");
assert.equal(icon[32], "icons/icon-paused-32.png", "toolbar icon shows paused");
assert.match(badges[1], /^\d+[hm]/, "badge keeps showing today's time");
const pausedAt = (await site("youtube")).today;
await advance(5 * 60);
near((await site("youtube")).today, pausedAt + 300, 3, "time still counted while paused, even over the limit");
updates.length = 0;
browser.webNavigation.onBeforeNavigate.fire({ frameId: 0, tabId: 40, url: "https://en.wikipedia.org/wiki/X" });
browser.webNavigation.onBeforeNavigate.fire({ frameId: 0, tabId: 41, url: "https://news.example/popup/1" }); await settle();
assert.equal(updates.length, 0, "blocks are off while paused");
assert.equal((await msg({ type: "videoWatched", key: "youtube:p" }, 1)).counted, false, "videos not counted");
assert.equal((await msg({ type: "hello" }, 1)).tracked, false);
st = await msg({ type: "setSettings", patch: { paused: false } });
assert.equal(lastSync(1).locked, true, "relocks on resume");
assert.equal(icon[32], "icons/icon-32.png", "normal icon on resume");
await advance(60);
await msg({ type: "setSettings", patch: { blockedUrls: [], videoLimitOn: false } });
await msg({ type: "setRule", key: "wikipedia", blocked: false });
console.log("ok  pause keeps tracking but lifts limits and blocks; resume restores them");

// 16. A fresh install wipes leftover data from an earlier copy
assert.ok((await stats()).sites.length > 0);
await Promise.all(browser.runtime.onInstalled.fire({ reason: "install" })); await settle();
assert.deepEqual((await stats()).sites.filter((x) => x.today || x.week || x.year), [], "no leftover sites");
assert.ok(!Object.keys(local).some((k) => k.startsWith("day:")), "old days removed");
console.log("ok  fresh install starts empty");

console.log("\nall background scenarios passed");
process.exit(0);
