import { formatDuration } from "../shared/format.js";
import { platformName } from "../shared/platforms.js";

const params = new URLSearchParams(location.search);
const key = params.get("site") || "";
const pattern = params.get("url") || ""; // set when a blocked address, not a whole site, was opened
const from = params.get("from") || "";
const send = (type, extra = {}) => browser.runtime.sendMessage({ type, ...extra });
const $ = (id) => document.getElementById(id);

async function load() {
  const stats = await send("getStats");
  if (pattern) return loadUrl(stats);
  const site = stats.sites.find((s) => s.key === key);
  const name = site?.name || platformName(key) || "This site";
  document.title = `${name} is blocked`;
  $("title").textContent = `${name} is blocked`;
  $("name2").textContent = name;
  $("today").textContent = formatDuration(site?.today);
  $("week").textContent = formatDuration(site?.week);
  $("month").textContent = formatDuration(site?.month);
  // Already unblocked (e.g. from the popup): go back.
  if (site && !site.blocked && /^https?:/.test(from)) location.replace(from);
  return stats;
}

// A page from "Blocked pages" in Settings.
function loadUrl(stats) {
  document.title = "Page blocked";
  $("title").textContent = "This page is blocked";
  $("sub").textContent = `It matches ${pattern} in your blocked pages.`;
  $("stats").hidden = true;
  $("name2").textContent = pattern;
  // Already removed from the list: go back.
  if (!(stats.settings.blockedUrls || []).includes(pattern) && /^https?:/.test(from)) location.replace(from);
  return stats;
}

$("close").addEventListener("click", () => send("closeTab"));

$("unblock").addEventListener("click", () => {
  $("unblock").hidden = true;
  $("confirm").hidden = false;
  $("yes").focus();
});
$("keep").addEventListener("click", () => {
  $("confirm").hidden = true;
  $("unblock").hidden = false;
});
$("yes").addEventListener("click", unblock);

async function unblock() {
  if (pattern) {
    const { settings } = await send("getStats");
    await send("setSettings", { patch: { blockedUrls: (settings.blockedUrls || []).filter((p) => p !== pattern) } });
  } else {
    await send("setRule", { key, blocked: false });
  }
  if (/^https?:/.test(from)) location.replace(from);
  else load();
}

load();
