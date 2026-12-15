// Runs popup/popup.js in jsdom and checks the hour/minute limit boxes.
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
const root = fileURLToPath(new URL("..", import.meta.url));
const html = readFileSync(root + "/popup/popup.html", "utf8").replace(/<script[^>]*><\/script>/, "");
const dom = new JSDOM(html, { url: "https://x/", runScripts: "outside-only", pretendToBeVisual: true });
const w = dom.window;
const sites = [{ key: "youtube", name: "YouTube", today: 600, week: 600, month: 600, year: 600, dailyLimitSec: null, blocked: false, remainingSec: null, locked: false }];
const calls = [];
w.browser = { runtime: { sendMessage: async (m) => {
  if (m.type === "setRule") { calls.push(m); sites[0].dailyLimitSec = m.dailyLimitSec; }
  return { sites, todayTotal: 600, currentKey: "youtube", settings: { friction: true, hidden: [] } };
}, openOptionsPage() {} }, permissions: { contains: async () => true } };
let js = readFileSync(root + "/popup/popup.js", "utf8").replace(/^import .*$/m, "").replace("setInterval(tick, 1000);", "");
js = readFileSync(root + "/shared/format.js", "utf8").replace(/export /g, "") + js;
w.eval(js);
const sleep = (t) => new Promise((r) => setTimeout(r, t));
await sleep(50);
const q = (f) => w.document.querySelector(`[data-f="${f}"]`);
q("h").focus(); q("h").value = "1"; q("m").focus(); q("m").value = "30";
q("m").dispatchEvent(new w.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
await sleep(20);
assert.equal(calls.length, 1); assert.equal(calls[0].dailyLimitSec, 5400);
assert.equal(q("h").value, "1"); assert.equal(q("m").value, "30");
q("m").focus(); q("m").value = "45"; q("m").blur(); await sleep(20);
assert.equal(calls.at(-1).dailyLimitSec, 6300, "saved on blur");
q("h").focus(); q("h").value = ""; q("m").focus(); q("m").value = ""; q("m").blur(); await sleep(20);
assert.equal(calls.at(-1).dailyLimitSec, null, "empty removes limit");
assert.equal(q("h").value, "");
console.log("popup limit inputs ok", calls.length, "calls");
process.exit(0);
