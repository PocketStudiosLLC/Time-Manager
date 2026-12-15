const ALL = { origins: ["<all_urls>"] };
const btn = document.getElementById("grant");
const status = document.getElementById("status");

function granted() {
  btn.hidden = true;
  const done = document.createElement("span");
  done.className = "done";
  done.textContent = "All set.";
  status.replaceChildren(done, " Tracking has started. You can close this tab.");
}

btn.addEventListener("click", async () => {
  if (await browser.permissions.request(ALL)) granted();
  else status.textContent = "Access wasn't granted. Timer Manager can't track sites until it is.";
});

browser.permissions.contains(ALL).then((ok) => { if (ok) granted(); });
