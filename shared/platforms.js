// Maps hostnames to platform keys (spec §5.2).

/** Curated platforms. `hosts` match exactly or as a suffix (".example.com"). */
export const PLATFORMS = [
  { key: "youtube-music", name: "YouTube Music", hosts: ["music.youtube.com"] },
  { key: "youtube", name: "YouTube", hosts: ["youtube.com", "youtu.be", "youtube-nocookie.com"] },
  { key: "wikipedia", name: "Wikipedia", hosts: ["wikipedia.org"] },
  { key: "spotify", name: "Spotify", hosts: ["open.spotify.com", "spotify.com"] },
  { key: "netflix", name: "Netflix", hosts: ["netflix.com"] },
  { key: "twitch", name: "Twitch", hosts: ["twitch.tv"] },
  { key: "reddit", name: "Reddit", hosts: ["reddit.com"] },
  { key: "x", name: "X (Twitter)", hosts: ["x.com", "twitter.com"] },
  { key: "instagram", name: "Instagram", hosts: ["instagram.com"] },
  { key: "tiktok", name: "TikTok", hosts: ["tiktok.com"] },
  { key: "facebook", name: "Facebook", hosts: ["facebook.com", "fb.com"] },
  { key: "soundcloud", name: "SoundCloud", hosts: ["soundcloud.com"] },
  { key: "primevideo", name: "Prime Video", hosts: ["primevideo.com"] },
  { key: "disneyplus", name: "Disney+", hosts: ["disneyplus.com"] },
  { key: "hulu", name: "Hulu", hosts: ["hulu.com"] },
  { key: "linkedin", name: "LinkedIn", hosts: ["linkedin.com"] },
  { key: "pinterest", name: "Pinterest", hosts: ["pinterest.com"] },
  { key: "discord", name: "Discord", hosts: ["discord.com"] },
  { key: "github", name: "GitHub", hosts: ["github.com"] },
  { key: "stackoverflow", name: "Stack Overflow", hosts: ["stackoverflow.com"] },
  { key: "amazon", name: "Amazon", hosts: ["amazon.com"] },
];

// Second-level public suffixes common enough to matter for the fallback.
// A full Public Suffix List is ~200 KB; this covers the usual cases.
const MULTI_PART_SUFFIXES = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "me.uk", "ltd.uk", "plc.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.nz", "org.nz", "co.jp", "ne.jp", "or.jp", "ac.jp",
  "co.kr", "or.kr", "co.in", "net.in", "org.in", "co.za", "org.za",
  "com.br", "net.br", "org.br", "com.mx", "com.ar", "com.tr", "com.cn",
  "net.cn", "org.cn", "com.hk", "com.tw", "com.sg", "com.my", "com.ph",
  "co.id", "co.il", "co.th", "com.vn", "com.pk", "com.ng", "com.eg",
  "github.io", "gitlab.io", "pages.dev", "netlify.app", "vercel.app",
  "herokuapp.com", "blogspot.com", "web.app", "firebaseapp.com",
]);

function hostMatches(host, pattern) {
  return host === pattern || host.endsWith("." + pattern);
}

/** Registrable domain (eTLD+1), e.g. news.bbc.co.uk -> bbc.co.uk. */
export function registrableDomain(host) {
  host = String(host || "").toLowerCase().replace(/\.$/, "");
  if (!host) return "";
  if (/^[\d.]+$/.test(host) || host.includes(":")) return host; // IPv4 / IPv6
  const labels = host.split(".");
  if (labels.length <= 2) return host;
  const lastTwo = labels.slice(-2).join(".");
  if (MULTI_PART_SUFFIXES.has(lastTwo)) return labels.slice(-3).join(".");
  return lastTwo;
}

/**
 * Resolve a URL to { key, name } or null when the page isn't trackable.
 * `custom` is an optional array of extra platforms from settings.
 */
export function platformForUrl(url, custom = []) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (!host) return null;
  for (const p of [...custom, ...PLATFORMS]) {
    if (p.hosts.some((h) => hostMatches(host, h))) return { key: p.key, name: p.name };
  }
  const domain = registrableDomain(host);
  return domain ? { key: domain, name: domain } : null;
}

/** Display name for a key that may not be curated. */
export function platformName(key) {
  const p = PLATFORMS.find((x) => x.key === key);
  return p ? p.name : key;
}
