import { formatDuration } from "../shared/format.js";
import { platformName } from "../shared/platforms.js";

const params = new URLSearchParams(location.search);
const key = params.get("site") || "";
const from = params.get("from") || "";
const send = (type, extra = {}) => browser.runtime.sendMessage({ type, ...extra });
const $ = (id) => document.getElementById(id);

async function load() {
  const stats = await send("getStats");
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
  await send("setRule", { key, blocked: false });
  if (/^https?:/.test(from)) location.replace(from);
  else load();
}

load();
