// Blocked pages (spec §6.6): addresses the user never wants to open,
// e.g. the pop-up links news articles open in a new window.

/**
 * Normalise one line the user typed into "host/path" form:
 * no scheme, no "www.", lower case, no trailing slash. Empty when unusable.
 */
export function normalizeBlockedUrl(text) {
  let s = String(text || "").trim().toLowerCase();
  if (!s) return "";
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^www\./, "").replace(/#.*$/, "");
  const slash = s.search(/[/?]/);
  const host = (slash < 0 ? s : s.slice(0, slash)).replace(/:\d+$/, "").replace(/\.$/, "");
  const rest = slash < 0 ? "" : s.slice(slash);
  if (!host || /\s/.test(host)) return "";
  return (host + rest).replace(/\/+$/, "");
}

/**
 * The first pattern that `url` falls under, or null.
 * A pattern matches its host and every subdomain of it, and every address
 * whose path starts with the pattern's path ("example.com/promo" blocks
 * "example.com/promo/123" but not "example.com/news").
 */
export function matchBlockedUrl(url, patterns) {
  if (!patterns?.length) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  const path = (u.pathname + u.search).toLowerCase();
  for (const p of patterns) {
    const slash = p.search(/[/?]/);
    const pHost = slash < 0 ? p : p.slice(0, slash);
    const pPath = slash < 0 ? "" : p.slice(slash);
    if (host !== pHost && !host.endsWith("." + pHost)) continue;
    if (!pPath) return p;
    if (pPath.includes("?")) { if (path.startsWith(pPath)) return p; continue; }
    if (path === pPath || path.startsWith(pPath + "/") || path.startsWith(pPath + "?")) return p;
  }
  return null;
}
