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
  if (this.localName === "time-manager-overlay") overlayRoot = r;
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
  graceLeft: 5, graceMax: 5, resetAt: Date.now() + 3600e3,
};
w.browser = {
  runtime: {
    sendMessage: async (msg) => { sent.push(msg); const r = replies[msg.type]; return typeof r === "function" ? r(msg) : r; },
    onMessage: { addListener: (f) => { listener = f; } },
  },
};
const sync = (state) => listener({ type: "sync", state: { ...base, ...state } });
const lockedAttr = () => doc.documentElement.hasAttribute("data-time-manager-locked");
const overlayShown = () => !!doc.querySelector("time-manager-overlay");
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
doc.querySelector("time-manager-overlay").remove();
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

// 10. Video limit: a video counts after 2 min watched (or when a short one finishes)
const play = async (sec) => { // advance playback in 1 s steps
  for (let i = 0; i < sec; i++) { m.currentTime += 1; video.dispatchEvent(new w.Event("timeupdate")); }
  await sleep(10);
};
const watched = () => sent.filter((x) => x.type === "videoWatched");
replies.videoWatched = () => ({ counted: true, count: 10, max: 10 });
w.history.pushState({}, "", "/watch?v=tenth");
m.paused = false; m.ended = false; m.currentTime = 0; m.duration = 600;
sync({ limitSec: null, remainingMs: null, videoMax: null, videoCount: 0 });
await play(150);
assert.equal(watched().length, 0, "nothing counted while the video limit is off");
m.currentTime = 0;
sync({ limitSec: null, remainingMs: null, videoMax: 10, videoCount: 9 });
await play(60);
assert.equal(watched().length, 0, "not counted after 1 min");
m.currentTime = 400; video.dispatchEvent(new w.Event("timeupdate")); // a seek doesn't count as watching
await play(30);
assert.equal(watched().length, 0, "skipping ahead doesn't count");
await play(31);
assert.equal(watched().length, 1, "counted after 2 min watched");
assert.equal(watched()[0].key, "youtube:tenth");
await play(30);
assert.equal(watched().length, 1, "counted once");
await sleep(20);
assert.ok(!overlayShown(), "the 10th video keeps playing");
await sleep(1100);
assert.ok(!overlayShown(), "YouTube stays open while the last video plays");
m.ended = true; m.paused = true;
video.dispatchEvent(new w.Event("ended"));
await sleep(400);
assert.ok(overlayShown() && lockedAttr(), "locks when the 10th video ends");
assert.match(overlayRoot.querySelector("h1").textContent, /Video limit reached/);
assert.match(overlayRoot.querySelector("#d").textContent, /watched 10 of 10 videos/);
assert.equal(finishBtn().hidden, true, "no finish button for the video limit");
console.log("ok  counts at 2 min watched; locks when the last allowed video ends");

// 11. At the limit all of YouTube locks, even pages with no video playing
sync({ limitSec: null, remainingMs: null, videoMax: 20, videoCount: 10 });
assert.ok(!overlayShown(), "raised video limit unlocks");
w.history.pushState({}, "", "/");
m.paused = true; m.ended = false;
sync({ limitSec: null, remainingMs: null, videoMax: 10, videoCount: 10 });
assert.ok(overlayShown(), "the YouTube home page locks at the limit");
sync({ limitSec: null, remainingMs: null, videoMax: 20, videoCount: 10 });
assert.ok(!overlayShown());
w.history.pushState({}, "", "/watch?v=other");
await sleep(10);
sync({ limitSec: null, remainingMs: null, videoMax: 10, videoCount: 10 });
assert.ok(overlayShown(), "an uncounted video page locks at once");
assert.equal(m.paused, true, "and stays paused");
sync({ limitSec: null, remainingMs: null, videoMax: null, videoCount: 10 });
assert.ok(!overlayShown(), "turning the video limit off unlocks");
console.log("ok  all of YouTube locks at the limit; turning it off unlocks");

// 11b. A video shorter than 2 min counts when it's watched to the end
w.history.pushState({}, "", "/shorts/s1");
m.paused = false; m.ended = false; m.currentTime = 0; m.duration = 30;
replies.videoWatched = () => ({ counted: true, count: 4, max: 10 });
const nBefore = watched().length;
sync({ limitSec: null, remainingMs: null, videoMax: 10, videoCount: 3 });
await play(20);
assert.equal(watched().length, nBefore, "not counted part-way");
await play(10);
assert.equal(watched().length, nBefore + 1, "counted at the end");
assert.equal(watched().at(-1).key, "youtube:/shorts/s1");
w.history.pushState({}, "", "/watch?v=jump");
m.currentTime = 0; m.duration = 600; m.ended = false;
m.currentTime = 599; m.ended = true; m.paused = true;
video.dispatchEvent(new w.Event("ended"));
await sleep(400);
assert.equal(watched().at(-1).key, "youtube:jump", "finishing a video counts it");
sync({ limitSec: null, remainingMs: null, videoMax: null, videoCount: 0 });
console.log("ok  short videos count when finished");

// 12. Clicking "N of 5 extensions left today" with nothing playing unlocks for one video
const moreBtn = () => overlayRoot.querySelector("button.more");
w.history.pushState({}, "", "/");
video.removeAttribute("class"); // no main player on the home page
m.paused = true; m.currentTime = 0; m.duration = NaN;
sync({ locked: true, counting: false, remainingMs: 0, graceLeft: 4, videoMax: null });
assert.ok(overlayShown());
assert.equal(finishBtn().hidden, true, "nothing to finish");
assert.equal(moreBtn().textContent, "4 of 5 extensions left today.");
assert.equal(noteText(), "4 of 5 extensions left today.");
replies.requestGrace = (msg) => ({ granted: msg.open === true, capAt: Date.now() + 720e3 });
replies.graceAdjust = (msg) => ({ ok: true, capAt: Date.now() + (msg.remainingSec || 0) * 1000 + 120e3 });
moreBtn().click();
await sleep(20);
assert.equal(lastSent("requestGrace").open, true);
sync({ locked: true, graceHere: true, graceOpen: true, graceCapAt: Date.now() + 720e3, graceLeft: 3 });
assert.ok(!overlayShown() && !lockedAttr(), "site usable again");
await sleep(300);
assert.ok(!overlayShown(), "browsing doesn't relock");
// pick a video
video.className = "html5-main-video";
w.history.pushState({}, "", "/watch?v=chosen");
m.duration = 240; m.currentTime = 0;
await video.play();
await sleep(20);
assert.equal(m.paused, false, "chosen video plays");
assert.equal(lastSent("graceAdjust").bound, true);
assert.equal(lastSent("graceAdjust").remainingSec, 240, "cap set from the video length");
await sleep(300);
assert.ok(!overlayShown(), "still unlocked while it plays");
w.history.pushState({}, "", "/watch?v=another");
await sleep(300);
assert.ok(overlayShown(), "relocks when moving on to another video");
assert.equal(lastSent("graceEnded").reason, "itemChanged");
console.log("ok  extensions-left note unlocks for exactly one more video");

// 13. Reloading during an open grace keeps it
sync({ locked: true, graceHere: true, graceOpen: true, graceCapAt: Date.now() + 720e3, graceLeft: 2 });
assert.ok(!overlayShown(), "open grace restored from sync");
sync({ tracked: false });
assert.ok(!overlayShown() && !lockedAttr(), "pausing the extension unlocks");
console.log("ok  open grace survives a reload; pause unlocks");

console.log("\nall agent scenarios passed");
process.exit(0);
