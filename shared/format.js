// Time formatting shared by the popup, options, blocked page and background.

/** Long form used in cards: 45s, 47m, 6h 10m, 212h. */
export function formatDuration(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 100) return m ? `${h}h ${m}m` : `${h}h`;
  return `${h}h`;
}

/** Toolbar badge form, at most 4 characters: 45s, 42m, 2h05, 12h. */
export function formatBadge(sec) {
  sec = Math.max(0, Math.floor(sec || 0));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 10) return m ? `${h}h${String(m).padStart(2, "0")}` : `${h}h`;
  return `${Math.min(h, 999)}h`;
}

/** Clock form for media: 12:34 or 1:02:03. */
export function formatClock(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const ss = String(s).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** Parse "1:30", "90", "1h 30m", "45m" into seconds. Returns null if invalid. */
export function parseLimit(text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return null;
  let m = t.match(/^(\d{1,2}):(\d{1,2})$/);
  if (m) return (Number(m[1]) * 60 + Number(m[2])) * 60 || null;
  m = t.match(/^(?:(\d{1,2})\s*h)?\s*(?:(\d{1,3})\s*m(?:in)?)?$/);
  if (m && (m[1] || m[2])) return ((Number(m[1] || 0) * 60) + Number(m[2] || 0)) * 60 || null;
  m = t.match(/^\d{1,4}$/);
  if (m) return Number(t) * 60 || null; // bare number = minutes
  return null;
}
