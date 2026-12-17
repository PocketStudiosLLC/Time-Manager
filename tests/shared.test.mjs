import { test } from "node:test";
import assert from "node:assert/strict";
import { formatDuration, formatBadge, formatClock, parseLimit } from "../shared/format.js";
import { platformForUrl, registrableDomain } from "../shared/platforms.js";
import { dayKey, nextReset, splitByDay, weekDays, totals, rollup } from "../shared/days.js";
import { normalizeBlockedUrl, matchBlockedUrl } from "../shared/urls.js";

test("formatDuration", () => {
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(45), "45s");
  assert.equal(formatDuration(47 * 60), "47m");
  assert.equal(formatDuration(6 * 3600 + 10 * 60), "6h 10m");
  assert.equal(formatDuration(3600), "1h");
  assert.equal(formatDuration(212 * 3600 + 59), "212h");
});

test("formatBadge stays within 4 characters", () => {
  for (const s of [0, 59, 60, 3599, 3600, 7500, 9 * 3600 + 59 * 60, 36000, 999 * 3600, 5000 * 3600]) {
    assert.ok(formatBadge(s).length <= 4, `${s} -> ${formatBadge(s)}`);
  }
  assert.equal(formatBadge(42 * 60), "42m");
  assert.equal(formatBadge(2 * 3600 + 5 * 60), "2h05");
});

test("formatClock", () => {
  assert.equal(formatClock(754), "12:34");
  assert.equal(formatClock(3723), "1:02:03");
});

test("parseLimit", () => {
  assert.equal(parseLimit("1:15"), 4500);
  assert.equal(parseLimit("45m"), 2700);
  assert.equal(parseLimit("1h 30m"), 5400);
  assert.equal(parseLimit("2h"), 7200);
  assert.equal(parseLimit("90"), 5400);
  assert.equal(parseLimit("abc"), null);
  assert.equal(parseLimit("0:00"), null);
});

test("platform mapping", () => {
  const k = (u) => platformForUrl(u)?.key;
  assert.equal(k("https://www.youtube.com/watch?v=x"), "youtube");
  assert.equal(k("https://m.youtube.com/"), "youtube");
  assert.equal(k("https://youtu.be/abc"), "youtube");
  assert.equal(k("https://music.youtube.com/watch?v=x"), "youtube-music");
  assert.equal(k("https://en.wikipedia.org/wiki/Clock"), "wikipedia");
  assert.equal(k("https://de.m.wikipedia.org/wiki/Uhr"), "wikipedia");
  assert.equal(k("https://open.spotify.com/"), "spotify");
  assert.equal(k("https://news.bbc.co.uk/x"), "bbc.co.uk");
  assert.equal(k("https://docs.example.com/a"), "example.com");
  assert.equal(k("about:blank"), undefined);
  assert.equal(k("moz-extension://abc/popup.html"), undefined);
  assert.equal(registrableDomain("192.168.1.1"), "192.168.1.1");
});

test("dayKey honours reset hour", () => {
  const t = new Date(2026, 11, 15, 3, 0).getTime();
  assert.equal(dayKey(t, 0), "2026-12-15");
  assert.equal(dayKey(t, 4), "2026-12-14");
});

test("splitByDay splits at midnight", () => {
  const start = new Date(2026, 11, 14, 23, 59, 0).getTime();
  const end = new Date(2026, 11, 15, 0, 1, 0).getTime();
  assert.deepEqual(splitByDay(start, end, 0), [
    { day: "2026-12-14", sec: 60 },
    { day: "2026-12-15", sec: 60 },
  ]);
  assert.equal(nextReset(start, 0), new Date(2026, 11, 15).getTime());
});

test("weekDays starts on the configured day", () => {
  // 2026-12-15 is a Tuesday.
  assert.deepEqual(weekDays("2026-12-15", 1), ["2026-12-14", "2026-12-15"]);
  assert.deepEqual(weekDays("2026-12-15", 0), ["2026-12-13", "2026-12-14", "2026-12-15"]);
});

test("totals and rollup", () => {
  const data = {
    days: {
      "2026-12-15": { youtube: 100 },
      "2026-12-14": { youtube: 50 },
      "2026-12-01": { youtube: 25 },
      "2025-01-01": { youtube: 1000 },
    },
    months: { "2026-02": { youtube: 7 } },
  };
  const t = totals(data.days, data.months, "2026-12-15", 1);
  assert.deepEqual(t.youtube, { today: 100, week: 150, month: 175, year: 182 });
  rollup(data, "2026-12-15", 400);
  assert.ok(!("2025-01-01" in data.days));
  assert.equal(data.months["2025-01"].youtube, 1000);
});

test("normalizeBlockedUrl", () => {
  assert.equal(normalizeBlockedUrl("  https://www.Example.com/Promo/ "), "example.com/promo");
  assert.equal(normalizeBlockedUrl("ads.example.net"), "ads.example.net");
  assert.equal(normalizeBlockedUrl("example.com:8080/x#frag"), "example.com/x");
  assert.equal(normalizeBlockedUrl("http://"), "");
  assert.equal(normalizeBlockedUrl(""), "");
});

test("matchBlockedUrl", () => {
  const list = ["example.com/promo", "ads.example.net", "news.site/r?id=1"];
  assert.equal(matchBlockedUrl("https://www.example.com/promo", list), "example.com/promo");
  assert.equal(matchBlockedUrl("https://example.com/promo/123?x=1", list), "example.com/promo");
  assert.equal(matchBlockedUrl("https://example.com/promo?x=1", list), "example.com/promo");
  assert.equal(matchBlockedUrl("https://m.example.com/PROMO", list), "example.com/promo");
  assert.equal(matchBlockedUrl("https://example.com/promotions", list), null);
  assert.equal(matchBlockedUrl("https://example.com/news", list), null);
  assert.equal(matchBlockedUrl("https://x.ads.example.net/anything", list), "ads.example.net");
  assert.equal(matchBlockedUrl("https://notads.example.net/", list), null);
  assert.equal(matchBlockedUrl("https://news.site/r?id=1&utm=2", list), "news.site/r?id=1");
  assert.equal(matchBlockedUrl("https://news.site/r?id=2", list), null);
  assert.equal(matchBlockedUrl("about:blank", list), null);
  assert.equal(matchBlockedUrl("https://example.com/promo", []), null);
});
