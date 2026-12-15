// Timer Manager content agent (spec §6).
// Runs a local countdown for limited sites, grays the page out with the
// "Time's up" dialog when the limit is reached, keeps media paused while
// locked, and runs the "Finish current media" grace.
(() => {
  if (window.__timerManagerAgent) return;
  window.__timerManagerAgent = true;

  const HOST = location.hostname.replace(/^www\./, "");
  const COLORS = { ink: "#1F1D3A", lav: "#8B85FF", ring: "#A78BFA", track: "#3B3970", bg: "#0E1013" };

  // ---------- media discovery ----------

  const hooked = new Set();       // elements reported by page-hook.js
  const lastPlayed = new WeakMap();
  const mutedByUs = new Set();

  document.addEventListener("__timer_manager_media", (e) => {
    const el = e.detail;
    if (!el || typeof el.pause !== "function" || hooked.has(el)) return;
    hooked.add(el);
    el.addEventListener("play", onMediaPlay, true);
    el.addEventListener("ended", onMediaEnded, true);
    el.addEventListener("emptied", onMediaChange, true);
    el.addEventListener("loadstart", onMediaChange, true);
    if (hooked.size > 50) {
      for (const x of hooked) if (!x.isConnected && !x.currentSrc) hooked.delete(x);
    }
  }, true);

  // Media events don't bubble, but capture listeners on document still see them.
  document.addEventListener("play", onMediaPlay, true);
  document.addEventListener("ended", onMediaEnded, true);
  document.addEventListener("emptied", onMediaChange, true);
  document.addEventListener("loadstart", onMediaChange, true);

  function allMedia() {
    const s = new Set(document.querySelectorAll("video, audio"));
    for (const el of hooked) s.add(el);
    return [...s];
  }

  function area(el) {
    if (!el.isConnected) return 0;
    const r = el.getBoundingClientRect();
    return Math.max(0, r.width) * Math.max(0, r.height);
  }

  function hasMedia(el) {
    return el && (el.currentSrc || el.src || el.srcObject) && (el.duration > 0 || el.duration === Infinity);
  }

  /** Best guess at "the thing the user is watching or listening to". */
  function bestMedia() {
    const list = allMedia().filter(hasMedia);
    if (!list.length) return null;
    const playing = list.filter((el) => !el.paused);
    const pool = playing.length ? playing : list;
    return pool.sort((a, b) =>
      (lastPlayed.get(b) || 0) - (lastPlayed.get(a) || 0) || area(b) - area(a))[0];
  }

  function parseClock(text) {
    const parts = String(text || "").trim().split(":").map(Number);
    if (!parts.length || parts.some((n) => !Number.isFinite(n))) return null;
    return parts.reduce((a, n) => a * 60 + n, 0);
  }

  // ---------- site adapters ----------

  const ADAPTERS = [
    {
      id: "youtube-music",
      match: (h) => h === "music.youtube.com",
      kind: "song",
      media: () => document.querySelector("ytmusic-player video, video"),
      itemKey() {
        const bar = document.querySelector("ytmusic-player-bar");
        const t = bar?.querySelector(".title")?.textContent?.trim();
        const b = bar?.querySelector(".byline")?.textContent?.trim();
        return t ? `${t}|${b || ""}` : new URL(location.href).searchParams.get("v");
      },
    },
    {
      id: "youtube",
      match: (h) => h === "youtube.com" || h.endsWith(".youtube.com"),
      kind: "video",
      media: () => document.querySelector("#movie_player video.html5-main-video")
        || document.querySelector("#shorts-player video")
        || document.querySelector("video.html5-main-video"),
      itemKey() {
        const u = new URL(location.href);
        if (u.pathname.startsWith("/shorts/")) return u.pathname;
        return u.searchParams.get("v") || u.pathname;
      },
      adShowing: () => !!document.querySelector("#movie_player.ad-showing, .html5-video-player.ad-showing"),
      isLive: () => !!document.querySelector("#movie_player .ytp-time-display.ytp-live"),
    },
    {
      id: "spotify",
      match: (h) => h === "open.spotify.com",
      kind: "song",
      media: () => bestMedia(),
      itemKey() {
        const w = document.querySelector('[data-testid="now-playing-widget"]');
        return w?.getAttribute("aria-label")
          || document.querySelector('[data-testid="context-item-info-title"]')?.textContent?.trim()
          || null;
      },
      domTime() {
        const pos = parseClock(document.querySelector('[data-testid="playback-position"]')?.textContent);
        const dur = parseClock(document.querySelector('[data-testid="playback-duration"]')?.textContent);
        return pos != null && dur ? { pos, dur } : null;
      },
      playButton: () => document.querySelector('[data-testid="control-button-playpause"]'),
    },
  ];
  const GENERIC = { id: "generic", kind: null, media: () => bestMedia(), itemKey: () => null };
  const adapter = ADAPTERS.find((a) => a.match(HOST)) || GENERIC;

  function kindOf(el) {
    if (adapter.kind) return adapter.kind;
    return el && el.tagName === "VIDEO" && area(el) > 0 ? "video" : "audio";
  }

  /** Measure the current media item. Null when nothing finishable is loaded. */
  function measure() {
    const el = adapter.media() || bestMedia();
    const ad = !!adapter.adShowing?.();
    const live = !!adapter.isLive?.() || (el && el.duration === Infinity);
    let remainingSec = null;
    if (el && Number.isFinite(el.duration) && el.duration > 0) {
      remainingSec = (el.duration - el.currentTime) / (el.playbackRate || 1);
    } else if (adapter.domTime) {
      const t = adapter.domTime();
      if (t) remainingSec = t.dur - t.pos;
    }
    if (!el && remainingSec == null) return null;
    if (!live && (remainingSec == null || remainingSec < 1)) return null;
    return { el, ad, live, remainingSec, kind: kindOf(el), itemKey: adapter.itemKey(), src: el?.currentSrc || "" };
  }

  // ---------- state ----------

  let state = null;       // last sync from background
  let locked = false;
  let grace = null;       // { el, itemKey, src, href, capAt, ad }
  let deadlineTimer = null;
  let warnTimer = null;
  let enforceTimer = null;
  let graceTimer = null;
  let pendingGrace = false; // requestGrace in flight; its sync may arrive first

  function send(type, extra = {}) {
    return browser.runtime.sendMessage({ type, ...extra }).catch(() => null);
  }

  function applySync(s) {
    state = s;
    clearTimeout(deadlineTimer);
    clearTimeout(warnTimer);
    if (!s || !s.tracked || s.blocked) { stopGrace(); unlock(); return; }

    if (s.locked && s.graceHere) {
      if (!grace && !pendingGrace) send("graceEnded", { reason: "lost" }); // page reloaded during grace
      else grace.capAt = s.graceCapAt || grace.capAt;
    } else if (s.locked) {
      stopGrace();
      lock();
    } else {
      stopGrace();
      unlock();
    }

    if (s.limitSec && !s.locked && s.counting && s.remainingMs != null) {
      deadlineTimer = setTimeout(onDeadline, Math.max(0, s.remainingMs));
      if (s.warn) {
        const until = s.remainingMs - 300000;
        if (until > 0) warnTimer = setTimeout(maybeWarn, until);
        else if (s.remainingMs > 0) maybeWarn();
      }
    }
    if (locked) renderOverlay();
  }

  function onDeadline() {
    lock();              // lock at the exact second; background confirms
    send("limitReached");
  }

  function maybeWarn() {
    if (document.visibilityState !== "visible" || locked) return;
    const left = Math.max(1, Math.round((state?.remainingMs ?? 300000) / 60000));
    showToast(`${Math.min(5, left)} minute${left === 1 ? "" : "s"} left on ${state?.name || "this site"} today.`);
    send("warned");
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "sync") applySync(msg.state);
  });

  // ---------- keeping media paused ----------

  function allowedToPlay(el) {
    if (!locked && !grace) return true;
    return !!grace && el === grace.el;
  }

  function onMediaPlay(e) {
    const el = e.target;
    if (!el || typeof el.pause !== "function") return;
    lastPlayed.set(el, Date.now());
    if (grace && el === grace.el) { checkGrace(); return; }
    if (!allowedToPlay(el)) silence(el);
  }

  function onMediaEnded(e) {
    if (!grace || e.target !== grace.el) return;
    // Ad → video transitions fire "ended"; confirm after the player settles.
    setTimeout(() => {
      if (grace && !adapter.adShowing?.() && (grace.el.ended || grace.el.paused)) endGrace("ended");
    }, 300);
  }

  function onMediaChange(e) {
    if (grace && e.target === grace.el) setTimeout(checkGrace, 0);
  }

  function silence(el) {
    try {
      if (!el.paused) el.pause();
      if (!el.muted) { el.muted = true; mutedByUs.add(el); }
    } catch { /* cross-origin or detached */ }
  }

  function enforce() {
    for (const el of allMedia()) if (!allowedToPlay(el)) silence(el);
    // Spotify fallback when its media element isn't reachable.
    if (locked && !grace && adapter.playButton) {
      const b = adapter.playButton();
      const label = (b?.getAttribute("aria-label") || "").toLowerCase();
      if (b && label === "pause") b.click();
    }
  }

  function unmuteOurs(only) {
    for (const el of [...mutedByUs]) {
      if (only && el !== only) continue;
      try { el.muted = false; } catch { /* ignore */ }
      mutedByUs.delete(el);
    }
  }

  // ---------- lock / unlock ----------

  function lock() {
    const wasLocked = locked;
    if (!locked) {
      locked = true;
      document.documentElement.setAttribute("data-timer-manager-locked", "");
    }
    ensureStyle();
    ensureOverlay();
    if (!wasLocked) setTimeout(() => ui?.close.focus({ preventScroll: true }), 0);
    enforce();
    clearInterval(enforceTimer);
    enforceTimer = setInterval(() => { enforce(); ensureOverlay(); renderOverlay(); }, 500);
    renderOverlay();
  }

  function unlock() {
    if (!locked && !overlayHost?.isConnected) return;
    locked = false;
    clearInterval(enforceTimer);
    document.documentElement.removeAttribute("data-timer-manager-locked");
    overlayHost?.remove();
    if (!grace) unmuteOurs();
  }

  // Block site keyboard shortcuts (space, k, j, l…) while locked.
  for (const type of ["keydown", "keypress", "keyup"]) {
    window.addEventListener(type, (e) => {
      if (!locked || e.target === overlayHost) return;
      if (e.ctrlKey || e.metaKey || e.altKey || e.key === "Tab") return; // browser shortcuts, focus moves
      e.stopImmediatePropagation();
      e.preventDefault();
    }, true);
  }

  // Put the overlay back if the page removes it.
  new MutationObserver(() => {
    if (!locked) return;
    if (!document.documentElement.hasAttribute("data-timer-manager-locked")) {
      document.documentElement.setAttribute("data-timer-manager-locked", "");
    }
    ensureStyle();
    ensureOverlay();
  }).observe(document.documentElement, { childList: true, attributes: true, attributeFilter: ["data-timer-manager-locked"] });

  // ---------- overlay UI ----------

  let styleEl = null;
  let overlayHost = null;
  let ui = null;

  function ensureStyle() {
    if (styleEl?.isConnected) return;
    styleEl = document.createElement("style");
    styleEl.textContent = `
      html[data-timer-manager-locked] { overflow: hidden !important; }
      html[data-timer-manager-locked] body {
        filter: grayscale(1) blur(2px) !important;
        pointer-events: none !important;
        user-select: none !important;
      }`;
    (document.head || document.documentElement).appendChild(styleEl);
  }

  function ensureOverlay() {
    if (overlayHost?.isConnected) return;
    if (!overlayHost) buildOverlay();
    document.documentElement.appendChild(overlayHost);
  }

  const SVG_NS = "http://www.w3.org/2000/svg";

  /** Tiny DOM builder, so no HTML strings are parsed in the page. */
  function h(tag, attrs = {}, ...kids) {
    const svg = ["svg", "circle", "path", "g"].includes(tag);
    const e = svg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "text") e.textContent = v;
      else e.setAttribute(k, v);
    }
    for (const k of kids) e.append(k);
    return e;
  }

  function ringSvg() {
    return h("svg", { viewBox: "0 0 108 108", width: "72", height: "72", "aria-hidden": "true" },
      h("circle", { cx: "54", cy: "58", r: "22", fill: "none", stroke: COLORS.track, "stroke-width": "8" }),
      h("circle", { cx: "54", cy: "58", r: "22", fill: "none", stroke: COLORS.ring, "stroke-width": "8" }),
      h("path", { d: "M47,20H61 M54,20V27 M75,30L79,34 M54,58V47 M54,58L61.5,62.5", fill: "none",
        stroke: COLORS.lav, "stroke-width": "3", "stroke-linecap": "round" }),
      h("circle", { cx: "54", cy: "58", r: "2.5", fill: COLORS.lav }));
  }

  const OVERLAY_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .backdrop {
      position: fixed; inset: 0; display: grid; place-items: center; padding: 16px;
      background: rgba(14, 16, 19, 0.62);
      font-family: Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      color: #EEF0F3; -webkit-font-smoothing: antialiased;
    }
    .card {
      width: min(440px, 100%); background: ${COLORS.ink}; border-radius: 16px;
      padding: 28px 24px 20px; text-align: center;
      box-shadow: 0 2px 4px rgba(0,0,0,.35), 0 24px 48px rgba(0,0,0,.45);
      border: 1px solid ${COLORS.track};
    }
    h1 { font-size: 20px; font-weight: 700; margin: 8px 0 6px; letter-spacing: -0.01em; }
    p { margin: 0; font-size: 14px; line-height: 1.45; }
    .muted { color: #A2A9B6; margin-top: 4px; font-size: 13px; }
    .actions { display: flex; gap: 10px; margin-top: 22px; flex-wrap: wrap; justify-content: center; }
    button {
      font: inherit; font-size: 14px; font-weight: 600; border-radius: 8px; padding: 10px 16px;
      cursor: pointer; border: 1px solid transparent; min-height: 40px;
    }
    button:focus-visible { outline: 2px solid ${COLORS.ring}; outline-offset: 2px; }
    .secondary { background: transparent; color: #EEF0F3; border-color: ${COLORS.track}; }
    .secondary:hover { background: rgba(139,133,255,.12); }
    .primary { background: ${COLORS.lav}; color: #0E1013; }
    .primary:hover { background: #A39EFF; }
    .primary:disabled { background: ${COLORS.track}; color: #A2A9B6; cursor: not-allowed; }
    .note { margin-top: 12px; font-size: 12px; color: #A2A9B6; min-height: 1em; }
    [hidden] { display: none !important; }`;

  function buildOverlay() {
    overlayHost = document.createElement("timer-manager-overlay");
    overlayHost.style.cssText = "all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483647 !important; display: block !important;";
    const root = overlayHost.attachShadow({ mode: "closed" });
    ui = {
      title: h("h1", { id: "t", text: "Time's up" }),
      desc: h("p", { id: "d" }),
      reset: h("p", { class: "muted" }),
      close: h("button", { class: "secondary", type: "button", text: "Close tab" }),
      finish: h("button", { class: "primary", type: "button", text: "Finish current media" }),
      note: h("p", { class: "note" }),
    };
    root.append(
      h("style", { text: OVERLAY_CSS }),
      h("div", { class: "backdrop" },
        h("div", { class: "card", role: "alertdialog", "aria-modal": "true", "aria-labelledby": "t", "aria-describedby": "d" },
          ringSvg(), ui.title, ui.desc, ui.reset,
          h("div", { class: "actions" }, ui.close, ui.finish),
          ui.note)));
    ui.close.addEventListener("click", () => send("closeTab"));
    ui.finish.addEventListener("click", startGrace);
  }

  function fmtDuration(sec) {
    const m = Math.round(sec / 60);
    if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
    const h = Math.floor(m / 60), r = m % 60;
    return r ? `${h}h ${r}m` : `${h} hour${h === 1 ? "" : "s"}`;
  }

  function fmtClock(sec) {
    sec = Math.max(0, Math.round(sec));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const ss = String(s).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
  }

  function renderOverlay() {
    if (!ui || !state) return;
    const name = state.name || "this site";
    ui.title.textContent = `Time's up on ${name}`;
    ui.desc.textContent = state.limitSec
      ? `You've used your ${fmtDuration(state.limitSec)} daily limit.`
      : "You've reached your daily limit.";
    const reset = new Date(state.resetAt);
    const isTomorrow = reset.toDateString() !== new Date().toDateString();
    ui.reset.textContent = `Resets ${isTomorrow ? "tomorrow" : "today"} at ${reset.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;

    const m = measure();
    const left = state.graceLeft ?? 0;
    const max = state.graceMax ?? 5;
    ui.finish.hidden = false;
    ui.finish.disabled = false;
    if (max === 0) {
      ui.finish.hidden = true;
      ui.note.textContent = "";
    } else if (left <= 0) {
      ui.finish.hidden = true;
      ui.note.textContent = `You've used all ${max} "finish" extensions today.`;
    } else if (!m) {
      ui.finish.hidden = true;
      ui.note.textContent = `${left} of ${max} "finish" extensions left today.`;
    } else if (m.live) {
      ui.finish.disabled = true;
      ui.finish.textContent = "Live streams can't be finished";
      ui.note.textContent = `${left} of ${max} "finish" extensions left today.`;
    } else {
      const what = m.kind === "song" ? "song" : m.kind === "video" ? "video" : "media";
      ui.finish.textContent = m.ad
        ? `Finish current ${what} (after ad)`
        : `Finish current ${what} \u00B7 ${fmtClock(m.remainingSec)} left`;
      ui.note.textContent = `${left} of ${max} "finish" extensions left today.`;
    }
  }

  // ---------- "Finish current media" grace ----------

  async function startGrace() {
    const m = measure();
    if (!m || m.live) { renderOverlay(); return; }
    ui.finish.disabled = true;
    pendingGrace = true;
    const res = await send("requestGrace", { remainingSec: m.remainingSec, ad: m.ad });
    pendingGrace = false;
    if (!res?.granted) { ui.finish.disabled = false; renderOverlay(); return; }
    grace = { el: m.el, itemKey: m.itemKey, src: m.src, href: location.href, capAt: res.capAt, ad: m.ad };
    locked = false;
    clearInterval(enforceTimer);
    document.documentElement.removeAttribute("data-timer-manager-locked");
    overlayHost?.remove();
    if (m.el) {
      unmuteOurs(m.el);
      try { m.el.muted = false; await m.el.play(); } catch { /* autoplay policy; user can press play */ }
    } else if (adapter.playButton) {
      const b = adapter.playButton();
      if ((b?.getAttribute("aria-label") || "").toLowerCase() === "play") b.click();
    }
    clearInterval(graceTimer);
    graceTimer = setInterval(checkGrace, 250);
  }

  function checkGrace() {
    if (!grace) return;
    const now = Date.now();
    const ad = !!adapter.adShowing?.();
    if (now >= grace.capAt) return endGrace("cap");

    const key = adapter.itemKey();
    if (grace.itemKey && key && key !== grace.itemKey) return endGrace("itemChanged");
    if (adapter === GENERIC && location.href !== grace.href) return endGrace("navigated");

    // YouTube: the ad finished, so measure the real video and extend the cap once per ad.
    if (grace.ad && !ad) {
      grace.ad = false;
      const m = measure();
      if (m?.remainingSec) {
        send("graceAdjust", { remainingSec: m.remainingSec }).then((r) => {
          if (r?.ok && grace) grace.capAt = r.capAt;
        });
      }
    } else if (ad && !grace.ad) {
      grace.ad = true; // mid-roll ad
    }
    if (ad) return;

    // Follow the element if the player swapped it (keeps grace on the same item).
    const cur = adapter.media();
    if (cur && cur !== grace.el && adapter !== GENERIC) grace.el = cur;
    const el = grace.el;

    if (el) {
      if (adapter === GENERIC && el.currentSrc && grace.src && el.currentSrc !== grace.src) return endGrace("itemChanged");
      if (el.ended) return endGrace("ended");
      if (Number.isFinite(el.duration) && el.duration > 0 && el.currentTime >= el.duration - 0.25) return endGrace("ended");
    } else if (adapter.domTime) {
      const t = adapter.domTime();
      if (t && t.pos >= t.dur - 1) return endGrace("ended");
    }
    // Pause anything else that tries to play.
    for (const x of allMedia()) if (x !== el && !x.paused) silence(x);
  }

  function stopGrace() {
    clearInterval(graceTimer);
    grace = null;
  }

  function endGrace(reason) {
    if (!grace) return;
    const el = grace.el;
    stopGrace();
    if (el) silence(el);
    lock();
    send("graceEnded", { reason });
  }

  // ---------- toast ----------

  function showToast(text) {
    const host = document.createElement("timer-manager-toast");
    host.style.cssText = "all: initial !important; position: fixed !important; left: 50% !important; bottom: 24px !important; transform: translateX(-50%) !important; z-index: 2147483647 !important;";
    const root = host.attachShadow({ mode: "closed" });
    root.append(
      h("style", { text: `
        .t { display: flex; align-items: center; gap: 10px; padding: 10px 16px; border-radius: 12px;
             background: ${COLORS.ink}; color: #EEF0F3; border: 1px solid ${COLORS.track};
             font: 500 14px Inter, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
             box-shadow: 0 12px 24px rgba(0,0,0,.35); max-width: calc(100vw - 32px); }
        .dot { width: 10px; height: 10px; border-radius: 50%; background: ${COLORS.ring}; flex: none; }` }),
      h("div", { class: "t", role: "status" }, h("span", { class: "dot" }), h("span", { text })));
    document.documentElement.appendChild(host);
    setTimeout(() => host.remove(), 6000);
  }

  // ---------- start ----------

  send("hello").then((s) => { if (s) applySync(s); });
})();
