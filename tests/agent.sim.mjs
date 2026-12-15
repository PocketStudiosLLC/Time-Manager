// Runs content/agent.js in jsdom on a fake YouTube watch page.
// Run with: node tests/agent.sim.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const code = readFileSync(new URL("../content/agent.js", import.meta.url), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const dom = new JSDOM(`<!doctype html><html><head></head><body>
  <div id="movie_player" class="html5-video-player"><video class="html5-main-video"></video></div>
</body></html>`, { url: "https://www.youtube.com/watch?v=abc", runScripts: "outside-only", pretendToBeVisual: true });
const w = dom.window;
const doc = w.document;

// Closed shadow roots can't be inspected; open them for the test.
const origAttach = w.Element.prototype.attachShadow;
let overlayRoot = null;
w.Element.prototype.attachShadow = function (o) {
  const r = origAttach.call(this, { ...o, mode: "open" });
  if (this.localName === "timer-manager-overlay") overlayRoot = r;
  return r;
};

// Fake media element.
const video = doc.querySelector("video");
const m = { paused: false, muted: false, duration: 600, currentTime: 300, ended: false };
for (const k of Object.keys(m)) {
  Object.defineProperty(video, k, { get: () => m[k], set: (v) => { m[k] = v; }, configurable: true });
}
Object.defineProperty(video, "currentSrc", { get: () => "blob:https://www.youtube.com/1" });
Object.defineProperty(video, "playbackRate", { get: () => 1 });
video.pause = () => { if (!m.paused) { m.paused = true; video.dispatchEvent(new w.Event("pause")); } };
video.play = async () => { m.paused = false; m.ended = false; video.dispatchEvent(new w.Event("play")); };

// Fake extension messaging.
const sent = [];
let listener = null;
let replies = {};
const base = {
  tracked: true, key: "youtube", name: "YouTube", blocked: false, limitSec: 3600,
  remainingMs: 150, counting: true, locked: false, graceHere: false, graceCapAt: null,
  graceLeft: 5, graceMax: 5, warn: false, resetAt: Date.now() + 3600e3,
};
w.browser = {
  runtime: {
    sendMessage: async (msg) => { sent.push(msg); const r = replies[msg.type]; return typeof r === "function" ? r(msg) : r; },
    onMessage: { addListener: (f) => { listener = f; } },
  },
};
const sync = (state) => listener({ type: "sync", state: { ...base, ...state } });
const lockedAttr = () => doc.documentElement.hasAttribute("data-timer-manager-locked");
const overlayShown = () => !!doc.querySelector("timer-manager-overlay");
const finishBtn = () => overlayRoot.querySelector("button.primary");
const noteText = () => overlayRoot.querySelector(".note").textContent;
const lastSent = (type) => [...sent].reverse().find((s) => s.type === type);

replies.hello = { ...base };
w.eval(code);
await sleep(50);
assert.ok(sent.some((s) => s.type === "hello"));

// 1. Countdown hits zero -> lock at once
await sleep(200);
assert.ok(lastSent("limitReached"), "limitReached sent");
assert.ok(lockedAttr() && overlayShown(), "page grayed out with overlay");
assert.equal(m.paused, true, "video paused");
assert.equal(m.muted, true, "video muted");
assert.match(overlayRoot.querySelector("h1").textContent, /Time's up on YouTube/);
assert.match(overlayRoot.querySelector("#d").textContent, /1 hour daily limit/);
sync({ locked: true, counting: false, remainingMs: 0 });
assert.match(finishBtn().textContent, /Finish current video · 5:00 left/);
assert.match(noteText(), /5 of 5/);
console.log("ok  locks at the deadline, pauses and mutes media");

// 2. Media can't be resumed; site shortcuts are swallowed
await video.play();
assert.equal(m.paused, true, "play() is undone while locked");
const ev = new w.KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
doc.body.dispatchEvent(ev);
assert.equal(ev.defaultPrevented, true, "space blocked");
console.log("ok  media stays paused and shortcuts are blocked");

// 3. Overlay comes back if the page removes it
doc.querySelector("timer-manager-overlay").remove();
await sleep(20);
assert.ok(overlayShown(), "overlay re-inserted");
console.log("ok  overlay can't be removed by the page");

// 4. Finish current video -> plays to the end, then relocks
replies.requestGrace = () => ({ granted: true, capAt: Date.now() + 420e3 });
finishBtn().click();
await sleep(20);
assert.equal(lastSent("requestGrace").remainingSec, 300);
sync({ locked: true, graceHere: true, graceCapAt: Date.now() + 420e3, graceLeft: 4 });
assert.ok(!overlayShown() && !lockedAttr(), "overlay removed during grace");
assert.equal(m.paused, false, "video resumed");
assert.equal(m.muted, false, "video unmuted");
await sleep(300);
assert.ok(!overlayShown(), "still unlocked mid-video");
m.currentTime = 600; m.ended = true; m.paused = true;
video.dispatchEvent(new w.Event("ended"));
await sleep(400);
assert.ok(overlayShown() && lockedAttr(), "relocked when the video ended");
assert.equal(lastSent("graceEnded").reason, "ended");
console.log("ok  finish current video relocks when it ends");

// 5. Autoplay / navigation to another video ends grace immediately
sync({ locked: true, graceLeft: 4 });
m.currentTime = 100; m.ended = false; m.duration = 600;
finishBtn().click();
await sleep(20);
assert.ok(!overlayShown());
w.history.pushState({}, "", "/watch?v=next");
await sleep(300);
assert.ok(overlayShown(), "relocked on item change");
assert.equal(lastSent("graceEnded").reason, "itemChanged");
assert.equal(m.paused, true, "next video paused");
console.log("ok  autoplaying the next video relocks");

// 6. Hard cap
sync({ locked: true, graceLeft: 3 });
replies.requestGrace = () => ({ granted: true, capAt: Date.now() + 300 });
finishBtn().click();
await sleep(20);
assert.ok(!overlayShown());
await sleep(600);
assert.ok(overlayShown());
assert.equal(lastSent("graceEnded").reason, "cap");
console.log("ok  grace ends at the hard cap");

// 7. Ads: label waits for the ad; cap extended when it ends
sync({ locked: true, graceLeft: 2 });
doc.getElementById("movie_player").classList.add("ad-showing");
m.duration = 15; m.currentTime = 5;
sync({ locked: true, graceLeft: 2 });
assert.match(finishBtn().textContent, /after ad/);
replies.requestGrace = () => ({ granted: true, capAt: Date.now() + 130e3 });
replies.graceAdjust = (msg) => ({ ok: true, capAt: Date.now() + msg.remainingSec * 1000 + 120e3 });
finishBtn().click();
await sleep(20);
doc.getElementById("movie_player").classList.remove("ad-showing");
m.duration = 600; m.currentTime = 0;
await sleep(400);
assert.equal(lastSent("graceAdjust")?.remainingSec, 600, "cap extended to cover the video after the ad");
assert.ok(!overlayShown());
sync({ locked: true, graceHere: false, graceLeft: 1 }); // background ends it
assert.ok(overlayShown());
console.log("ok  ads extend the grace to the real video");

// 8. Live streams and no extensions left
m.duration = Infinity;
sync({ locked: true, graceLeft: 1 });
assert.equal(finishBtn().disabled, true);
assert.match(finishBtn().textContent, /Live/);
m.duration = 600;
sync({ locked: true, graceLeft: 0 });
assert.equal(finishBtn().hidden, true);
assert.match(noteText(), /used all 5/);
console.log("ok  live streams and used-up extensions handled");

// 9. New day -> unlock and unmute
sync({ locked: false, counting: false, remainingMs: 3600e3, graceLeft: 5 });
assert.ok(!overlayShown() && !lockedAttr());
assert.equal(m.muted, false);
console.log("ok  unlocks on reset");

console.log("\nall agent scenarios passed");
process.exit(0);
