// Runs in the page's own JavaScript world (MAIN). Some players (Spotify, for
// one) play through media elements that are never attached to the DOM, so the
// content script can't find them with querySelector. This reports every
// element that calls play() to the content script.
(() => {
  if (window.__timeManagerHook) return;
  Object.defineProperty(window, "__timeManagerHook", { value: true });
  const proto = HTMLMediaElement.prototype;
  const origPlay = proto.play;
  proto.play = function play(...args) {
    try {
      document.dispatchEvent(new CustomEvent("__time_manager_media", { detail: this }));
    } catch { /* never break playback */ }
    return origPlay.apply(this, args);
  };
})();
