// Runs in the page's own JavaScript world (MAIN). Some players (Spotify, for
// one) play through media elements that are never attached to the DOM, so the
// content script can't find them with querySelector. This reports every
// element that calls play() to the content script.
(() => {
  if (window.__timerManagerHook) return;
  Object.defineProperty(window, "__timerManagerHook", { value: true });
  const proto = HTMLMediaElement.prototype;
  const origPlay = proto.play;
  proto.play = function play(...args) {
    try {
      document.dispatchEvent(new CustomEvent("__timer_manager_media", { detail: this }));
    } catch { /* never break playback */ }
    return origPlay.apply(this, args);
  };
})();
