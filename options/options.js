const send = (type, extra = {}) => browser.runtime.sendMessage({ type, ...extra });
const form = document.getElementById("form");
const status = document.getElementById("status");
const dataStatus = document.getElementById("dataStatus");

const resetSel = document.getElementById("resetHour");
for (let h = 0; h < 24; h++) {
  const label = new Date(2000, 0, 1, h).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  resetSel.append(new Option(label, String(h)));
}

function fill(s) {
  form.resetHour.value = String(s.resetHour);
  form.weekStart.value = String(s.weekStart);
  form.idleSec.value = String(s.idleSec);
  form.countAudio.checked = s.countAudio;
  form.trackPrivate.checked = s.trackPrivate;
  form.excluded.value = (s.excluded || []).join("\n");
  form.warn5.checked = s.warn5;
  form.graceMax.value = String(s.graceMax);
  form.friction.checked = s.friction;
}

function read() {
  return {
    resetHour: Number(form.resetHour.value),
    weekStart: Number(form.weekStart.value),
    idleSec: Number(form.idleSec.value),
    countAudio: form.countAudio.checked,
    trackPrivate: form.trackPrivate.checked,
    excluded: form.excluded.value.split(/[\n,]/).map((x) => x.trim().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")).filter(Boolean),
    warn5: form.warn5.checked,
    graceMax: Number(form.graceMax.value),
    friction: form.friction.checked,
  };
}

let saveTimer;
form.addEventListener("input", () => {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    const s = await send("setSettings", { patch: read() });
    if (document.activeElement !== form.excluded && document.activeElement !== form.idleSec) fill(s);
    status.textContent = "Saved.";
    setTimeout(() => { status.textContent = ""; }, 1500);
  }, 400);
});

document.getElementById("export").addEventListener("click", async () => {
  const json = await send("exportData");
  const blob = new Blob([JSON.stringify(json, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `timer-manager-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  dataStatus.textContent = "Exported.";
});

document.getElementById("importFile").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  if (!confirm("Importing replaces all current Timer Manager data. Continue?")) return;
  try {
    const json = JSON.parse(await file.text());
    await send("importData", { json });
    fill((await send("getStats")).settings);
    dataStatus.textContent = "Imported.";
  } catch (err) {
    dataStatus.textContent = `Import failed: ${err.message}`;
  }
});

document.getElementById("delete").addEventListener("click", async () => {
  if (!confirm("Delete all tracked time, limits and settings? This can't be undone.")) return;
  await send("deleteAll");
  fill((await send("getStats")).settings);
  dataStatus.textContent = "All data deleted.";
});

send("getStats").then((s) => fill(s.settings));
