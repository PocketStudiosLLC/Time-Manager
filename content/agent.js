// Time Manager content agent (spec §6).
// Runs a local countdown for limited sites, grays the page out with the
// "Time's up" dialog when the limit is reached, keeps media paused while
// locked, runs the "Finish current media" grace, and counts watched videos
// for the daily video limit.
(() => {
  if (window.__timeManagerAgent) return;
  window.__timeManagerAgent = true;

  const HOST = location.hostname.replace(/^www\./, "");
  const COLORS = { ink: "#1F1D3A", lav: "#8B85FF", ring: "#A78BFA", track: "#3B3970", bg: "#0E1013" };

  // ---------- media discovery ----------

  const hooked = new Set();       // elements reported by page-hook.js
  const lastPlayed = new WeakMap();
  const mutedByUs = new Set();

  document.addEventListener("__time_manager_media", (e) => {
    const el = e.detail;
    if (!el || typeof el.pause !== "function" || hooked.has(el)) return;
    hooked.add(el);
    el.addEventListener("play", onMediaPlay, true);
    el.addEventListener("ended", onMediaEnded, true);
    el.addEventListener("emptied", onMediaChange, true);
    el.addEventListener("loadstart", onMediaChange, true);
    el.addEventListener("timeupdate", onTimeUpdate, true);
    if (hooked.size > 50) {
      for (const x of hooked) if (!x.isConnected && !x.currentSrc) hooked.delete(x);
    }
  }, true);

  // Media events don't bubble, but capture listeners on document still see them.
  document.addEventListener("play", onMediaPlay, true);
  document.addEventListener("ended", onMediaEnded, true);
  document.addEventListener("emptied", onMediaChange, true);
  document.addEventListener("loadstart", onMediaChange, true);
  document.addEventListener("timeupdate", onTimeUpdate, true);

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
  let enforceTimer = null;
  let graceTimer = null;
  let pendingGrace = false; // requestGrace in flight; its sync may arrive first
  let videoLocked = false;  // locked by the daily video limit, not by time

  function send(type, extra = {}) {
    return browser.runtime.sendMessage({ type, ...extra }).catch(() => null);
  }

  function applySync(s) {
    state = s;
    clearTimeout(deadlineTimer);
    if (!s || !s.tracked || s.blocked) { stopGrace(); videoLocked = false; unlock(); return; }

    if (s.locked && s.graceHere) {
      if (!grace && s.graceOpen) beginGrace({ open: true, capAt: s.graceCapAt }); // reloaded before picking a video
      else if (!grace && !pendingGrace) send("graceEnded", { reason: "lost" }); // page reloaded during grace
      else if (grace) grace.capAt = s.graceCapAt || grace.capAt;
    } else if (s.locked) {
      stopGrace();
      lock();
    } else {
      stopGrace();
      if (videoLocked && videoCapped()) lock();
      else { videoLocked = false; unlock(); }
    }

    if (s.limitSec && !s.locked && s.counting && s.remainingMs != null) {
      deadlineTimer = setTimeout(onDeadline, Math.max(0, s.remainingMs));
    }
    checkYouTubeCap();
    if (locked) renderOverlay();
  }

  function onDeadline() {
    lock();              // lock at the exact second; background confirms
    send("limitReached");
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type === "sync") applySync(msg.state);
  });

  // ---------- keeping media paused ----------

  function allowedToPlay(el) {
    if (!locked && !grace) return true;
    if (grace?.open) return true;
    return !!grace && el === grace.el;
  }

  function onMediaPlay(e) {
    const el = e.target;
    if (!el || typeof el.pause !== "function") return;
    lastPlayed.set(el, Date.now());
    if (grace?.open) { bindOpenGrace(el); return; }
    if (grace && el === grace.el) { checkGrace(); return; }
    if (!allowedToPlay(el)) silence(el);
  }

  function onMediaEnded(e) {
    onVideoEnded(e.target);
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

  // ---------- daily video limit (spec §6.7) ----------

  const VIDEO_WATCHED_SEC = 120;  // a video counts once finished, or after 2 min of it was watched
  const MIN_VIDEO_AREA = 200 * 112;
  const videoPlayed = new Map();  // item key -> seconds played
  const countedHere = new Set();  // item keys this page has reported
  const lastTime = new WeakMap(); // element -> last currentTime seen
  const elIds = new WeakMap();
  let nextElId = 1;

  function videoCapped() {
    return state?.videoMax != null && (state.videoCount || 0) >= state.videoMax;
  }

  /** Identity of the video `el` is playing, or null when it isn't a video we count. */
  function videoKey(el) {
    if (!el || el.tagName !== "VIDEO") return null;
    if (adapter.id === "youtube") {
      if (!/^\/(watch|shorts\/)/.test(location.pathname) || el !== adapter.media()) return null;
      const k = adapter.itemKey();
      return k ? `youtube:${k}` : null;
    }
    if (adapter.kind === "song") return null;
    // Elsewhere skip muted autoplay previews and tiny or hidden players.
    if (el.muted || el.volume === 0 || area(el) < MIN_VIDEO_AREA) return null;
    if (!elIds.has(el)) elIds.set(el, nextElId++);
    return `${location.host}${location.pathname}#${el.currentSrc || elIds.get(el)}`;
  }

  function onTimeUpdate(e) {
    const el = e.target;
    if (!el || typeof el.pause !== "function") return;
    const prev = lastTime.get(el);
    lastTime.set(el, el.currentTime);
    if (!state?.tracked || state.videoMax == null || locked || grace || el.paused) return;
    const key = videoKey(el);
    if (!key) return;
    if (videoCapped() && !countedHere.has(key)) { lockVideos(); return; }
    if (countedHere.has(key) || adapter.adShowing?.()) return;
    const delta = el.currentTime - (prev ?? el.currentTime);
    if (!(delta > 0 && delta < 2)) return; // seeking, looping or a new item
    const played = (videoPlayed.get(key) || 0) + delta; // seconds of the video actually watched
    videoPlayed.set(key, played);
    // Shorter than 2 min: it has to be watched to the end (looping Shorts never fire "ended").
    const need = Number.isFinite(el.duration) && el.duration > 0
      ? Math.min(VIDEO_WATCHED_SEC, el.duration - 1) : VIDEO_WATCHED_SEC;
    if (played >= need) countVideo(key);
  }

  function countVideo(key) {
    countedHere.add(key);
    return send("videoWatched", { key }).then((r) => {
      if (r?.counted && state) state.videoCount = r.count;
    });
  }

  /** A video finished: it counts, and if that was the last allowed one, lock. */
  async function onVideoEnded(el) {
    if (locked || grace || !state?.tracked || state.videoMax == null) return;
    const key = videoKey(el);
    if (!key) return;
    await new Promise((r) => setTimeout(r, 300)); // ad → video transitions also fire "ended"
    if (!el.ended || adapter.adShowing?.()) return;
    if (!countedHere.has(key)) await countVideo(key);
    if (!locked && !grace && videoCapped()) lockVideos();
  }

  /**
   * YouTube at the video limit: the whole site locks, not just new videos.
   * Only the video that reached the limit may keep playing to its end.
   */
  function checkYouTubeCap() {
    if (adapter.id !== "youtube" || locked || grace || !state?.tracked || !videoCapped()) return;
    const el = adapter.media();
    const key = el && videoKey(el);
    if (key && countedHere.has(key) && !el.ended) return;
    lockVideos();
  }
  if (adapter.id === "youtube") setInterval(checkYouTubeCap, 1000);

  function lockVideos() {
    videoLocked = true;
    lock();
  }

  // ---------- lock / unlock ----------

  function lock() {
    const wasLocked = locked;
    if (!locked) {
      locked = true;
      document.documentElement.setAttribute("data-time-manager-locked", "");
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
    document.documentElement.removeAttribute("data-time-manager-locked");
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
    if (!document.documentElement.hasAttribute("data-time-manager-locked")) {
      document.documentElement.setAttribute("data-time-manager-locked", "");
    }
    ensureStyle();
    ensureOverlay();
  }).observe(document.documentElement, { childList: true, attributes: true, attributeFilter: ["data-time-manager-locked"] });

  // ---------- overlay UI ----------

  let styleEl = null;
  let overlayHost = null;
  let ui = null;

  function ensureStyle() {
    if (styleEl?.isConnected) return;
    styleEl = document.createElement("style");
    styleEl.textContent = `
      html[data-time-manager-locked] { overflow: hidden !important; }
      html[data-time-manager-locked] body {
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
    .more { background: none; border: 0; min-height: 0; padding: 2px 4px; font-size: 12px; font-weight: 500;
      color: #A2A9B6; text-decoration: underline dotted; text-underline-offset: 3px; }
    .more:hover { color: #EEF0F3; text-decoration-style: solid; }
    [hidden] { display: none !important; }`;

  function buildOverlay() {
    overlayHost = document.createElement("time-manager-overlay");
    overlayHost.style.cssText = "all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483647 !important; display: block !important;";
    const root = overlayHost.attachShadow({ mode: "closed" });
    ui = {
      title: h("h1", { id: "t", text: "Time's up" }),
      desc: h("p", { id: "d" }),
      reset: h("p", { class: "muted" }),
      close: h("button", { class: "secondary", type: "button", text: "Close tab" }),
      finish: h("button", { class: "primary", type: "button", text: "Finish current media" }),
      note: h("p", { class: "note" }),
      more: h("button", { class: "more", type: "button",
        title: "Use one extension: go back to the site and watch one more video" }),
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
    ui.more.addEventListener("click", () => {
      const m = measure();
      if (m && !m.live) startGrace();   // something is loaded: finish that
      else startOpenGrace();            // nothing yet: pick one video
    });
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
    const reset = new Date(state.resetAt);
    const isTomorrow = reset.toDateString() !== new Date().toDateString();
    ui.reset.textContent = `Resets ${isTomorrow ? "tomorrow" : "today"} at ${reset.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;

    if (videoLocked && !state.locked) {
      const max = state.videoMax;
      ui.title.textContent = "Video limit reached";
      ui.desc.textContent = `You've watched ${max} of ${max} video${max === 1 ? "" : "s"} today.`;
      ui.finish.hidden = true;
      ui.note.textContent = "";
      return;
    }

    ui.title.textContent = `Time's up on ${name}`;
    ui.desc.textContent = state.limitSec
      ? `You've used your ${fmtDuration(state.limitSec)} daily limit.`
      : "You've reached your daily limit.";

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
      ui.note.textContent = `You've used all ${max} extensions today.`;
    } else if (!m) {
      ui.finish.hidden = true;
      extensionsLeft(left, max);
    } else if (m.live) {
      ui.finish.disabled = true;
      ui.finish.textContent = "Live streams can't be finished";
      extensionsLeft(left, max);
    } else {
      const what = m.kind === "song" ? "song" : m.kind === "video" ? "video" : "media";
      ui.finish.textContent = m.ad
        ? `Finish current ${what} (after ad)`
        : `Finish current ${what} \u00B7 ${fmtClock(m.remainingSec)} left`;
      extensionsLeft(left, max);
    }
  }

  /** "4 of 5 extensions left today." as a button that uses one (spec §6.3). */
  function extensionsLeft(left, max) {
    ui.more.textContent = `${left} of ${max} extensions left today.`;
    ui.more.disabled = pendingGrace;
    ui.note.replaceChildren(ui.more);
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
    beginGrace({ el: m.el, itemKey: m.itemKey, src: m.src, capAt: res.capAt, ad: m.ad });
    if (m.el) {
      unmuteOurs(m.el);
      try { m.el.muted = false; await m.el.play(); } catch { /* autoplay policy; user can press play */ }
    } else if (adapter.playButton) {
      const b = adapter.playButton();
      if ((b?.getAttribute("aria-label") || "").toLowerCase() === "play") b.click();
    }
  }

  /** Unlock this tab for a grace. `open` means no item yet: the first video played becomes it. */
  function beginGrace({ open = false, el = null, itemKey = null, src = "", capAt, ad = false }) {
    grace = { open, el, itemKey, src, href: location.href, capAt, ad };
    locked = false;
    clearInterval(enforceTimer);
    document.documentElement.removeAttribute("data-time-manager-locked");
    overlayHost?.remove();
    if (open) unmuteOurs();
    clearInterval(graceTimer);
    graceTimer = setInterval(checkGrace, 250);
  }

  // "One more video": unlock now, before anything is playing.
  async function startOpenGrace() {
    pendingGrace = true;
    renderOverlay();
    const res = await send("requestGrace", { open: true });
    pendingGrace = false;
    if (!res?.granted) { renderOverlay(); return; }
    beginGrace({ open: true, capAt: res.capAt });
  }

  /** Could `el` be the one video the open grace is for? (Not a muted preview or ad slot.) */
  function canBind(el) {
    if (!el || el.paused) return false;
    if (adapter.id === "youtube") {
      return /^\/(watch|shorts\/)/.test(location.pathname) && el === adapter.media();
    }
    if (el.muted || el.volume === 0) return false;
    return el.tagName !== "VIDEO" || adapter.kind === "song" || area(el) >= MIN_VIDEO_AREA;
  }

  function bindOpenGrace(el) {
    if (!grace?.open || !canBind(el)) return;
    const m = measure();
    grace.open = false;
    grace.el = adapter.media() || el;
    grace.itemKey = adapter.itemKey();
    grace.src = grace.el.currentSrc || "";
    grace.href = location.href;
    grace.ad = !!adapter.adShowing?.();
    const remainingSec = !grace.ad && m && !m.live ? m.remainingSec : null;
    send("graceAdjust", { bound: true, remainingSec }).then((r) => {
      if (r?.ok && grace) grace.capAt = r.capAt;
    });
  }

  function checkGrace() {
    if (!grace) return;
    const now = Date.now();
    const ad = !!adapter.adShowing?.();
    if (now >= grace.capAt) return endGrace("cap");
    if (grace.open) {
      for (const x of allMedia()) if (!x.paused) bindOpenGrace(x);
      if (grace.open) return;
    }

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

  // ---------- start ----------

  send("hello").then((s) => { if (s) applySync(s); });
})();
