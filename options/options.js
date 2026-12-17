const send = (type, extra = {}) => browser.runtime.sendMessage({ type, ...extra });
const form = document.getElementById("form");
const status = document.getElementById("status");
const dataStatus = document.getElementById("dataStatus");

const resetSel = document.getElementById("resetHour");
for (let h = 0; h < 24; h++) {
  const label = new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  resetSel.append(new Option(label, String(h)));
}

let hiddenSites = [];
const hiddenList = document.getElementById("hiddenList");

function renderHidden(stats) {
  const names = new Map(stats.sites.map((x) => [x.key, x.name]));
  hiddenSites = stats.settings.hidden || [];
  hiddenList.replaceChildren(...hiddenSites.map((key) => {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = names.get(key) || key;
    const btn = document.createElement("button");
    btn.className = "btn"; btn.type = "button"; btn.textContent = "Show";
    btn.addEventListener("click", () => setHidden(hiddenSites.filter((k) => k !== key)));
    li.append(name, btn);
    return li;
  }));
  document.getElementById("hiddenEmpty").hidden = hiddenSites.length > 0;
  document.getElementById("showHidden").hidden = hiddenSites.length < 2;
}

async function setHidden(hidden) {
  await send("setSettings", { patch: { hidden } });
  renderHidden(await send("getStats"));
}

document.getElementById("showHidden").addEventListener("click", () => setHidden([]));

function fill(s) {
  form.resetHour.value = String(s.resetHour);
  form.weekStart.value = String(s.weekStart);
  form.countAudio.checked = s.countAudio;
  form.trackPrivate.checked = s.trackPrivate;
  form.excluded.value = (s.excluded || []).join("\n");
  form.graceMax.value = String(s.graceMax);
  form.friction.checked = s.friction;
  form.videoLimitOn.checked = s.videoLimitOn;
  form.videoLimit.value = String(s.videoLimit);
  form.videoScope.value = s.videoScope;
  form.blockedUrls.value = (s.blockedUrls || []).join("\n");
  syncVideoFields();
}

function syncVideoFields() {
  form.videoLimit.disabled = form.videoScope.disabled = !form.videoLimitOn.checked;
}

function renderVideosToday(stats) {
  const n = stats.videosToday || 0;
  document.getElementById("videosToday").textContent = stats.settings.videoLimitOn
    ? `Watched today: ${n} of ${stats.settings.videoLimit}` : "";
}

function read() {
  return {
    resetHour: Number(form.resetHour.value),
    weekStart: Number(form.weekStart.value),
    countAudio: form.countAudio.checked,
    trackPrivate: form.trackPrivate.checked,
    excluded: form.excluded.value.split(/[\n,]/).map((x) => x.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")).filter(Boolean),
    graceMax: Number(form.graceMax.value),
    friction: form.friction.checked,
    videoLimitOn: form.videoLimitOn.checked,
    videoLimit: Number(form.videoLimit.value),
    videoScope: form.videoScope.value,
    blockedUrls: form.blockedUrls.value.split("\n"),
  };
}

let saveTimer;
form.addEventListener("input", () => {
  syncVideoFields();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const s = await send("setSettings", { patch: read() });
    const typing = [form.excluded, form.blockedUrls, form.videoLimit].includes(document.activeElement);
    if (!typing) fill(s);
    renderVideosToday(await send("getStats"));
    status.textContent = "Saved.";
    setTimeout(() => { status.textContent = ""; }, 1500);
  }, 400);
});

document.getElementById("export").addEventListener("click", async () => {
  const json = await send("exportData");
  const blob = new Blob([JSON.stringify(json, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `time-manager-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  dataStatus.textContent = "Exported.";
});

document.getElementById("importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (!confirm("Importing replaces all current Time Manager data. Continue?")) return;
  try {
    const json = JSON.parse(await file.text());
    await send("importData", { json });
    const st = await send("getStats");
    fill(st.settings); renderHidden(st); renderVideosToday(st);
    dataStatus.textContent = "Imported.";
  } catch (err) {
    dataStatus.textContent = `Import failed: ${err.message}`;
  }
});

document.getElementById("delete").addEventListener("click", async () => {
  if (!confirm("Delete all tracked time, limits and settings? This can't be undone.")) return;
  await send("deleteAll");
  const st = await send("getStats");
  fill(st.settings); renderHidden(st); renderVideosToday(st);
  dataStatus.textContent = "All data deleted.";
});

send("getStats").then((s) => { fill(s.settings); renderHidden(s); renderVideosToday(s); });
