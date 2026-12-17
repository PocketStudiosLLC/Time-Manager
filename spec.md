# Time Manager — Firefox Extension Spec

**Version:** 0.1 · **Date:** 2026-12-15 · **Publisher:** Pocket Studios LLC · **Repo:** https://github.com/PocketStudiosLLC/Time-Manager

## 1. Summary

Time Manager is a Firefox extension that tracks how much time you spend on each website and lets you set a **daily limit** or a **block** per site. Its icon sits in the Firefox toolbar, where ad blockers show their blocked-ads count. A badge on the icon shows time on the current site. Clicking the icon opens a popup with the sites you've visited, most-used first, and each site's **daily, weekly, and monthly** time.

When a site's daily limit runs out, the page turns gray and a centered "Time's up" dialog appears with two buttons:

- **Close tab** closes the tab.
- **Finish current media** extends the limit until the video or song that is playing now ends, and then locks the site again. This can be used **up to 5 times per site per day**.

## 2. Goals / Non-goals

**Goals**
- Track active time per site accurately, to the second, without a server. All data stays on the device.
- Make it fast to see usage and set a limit: one click to open, two clicks to set one.
- Enforce limits at the exact second, plus the "finish current media" grace period.
- Match the Pocket Studios visual identity, taken from the Test Bed and Dimsplay icons.

**Non-goals (v1)**
- Sync across devices (possible later through `storage.sync`).
- Chrome version (Pocket Studios already ships Recolor for both; a port can come later).
- Per-URL or per-channel rules, schedules (for example "block 9–5"), or passwords/parental lock.
- Different limits by day of the week. A limit is the same every day, weekends included.
- Embedded players: a YouTube video embedded on another site does **not** count toward YouTube (§8).
- A listing on the Pocket Studios website. It will be added to the "Web Extensions" section later.
- Tracking in private browsing windows (off by default; see §9).

## 3. Visual Identity

### 3.1 Palette (from the Test Bed and Dimsplay icons and the pocketstudiosllc.github.io site)

| Token | Hex | Source | Use |
|---|---|---|---|
| `--brand-ink` | `#1F1D3A` | Icon background of both apps | Icon bg, popup header, overlay modal bg |
| `--brand-lav` | `#8B85FF` | Test Bed line art, site accent (dark) | Primary accent, icon line art, buttons |
| `--ring-fill` | `#A78BFA` | Dimsplay progress arc | Usage/limit progress arcs and bars |
| `--ring-track` | `#3B3970` | Dimsplay ring track | Empty progress track, dividers on dark |
| `--accent-hover` | `#A39EFF` | Site (dark) | Button hover |
| `--accent-light` | `#4F46E5` | Site (light) | Accent in light theme |
| `--accent-soft` | `#EEF0FF` (light) / `#1F1D3A` (dark) | Site | Chip/selected bg |
| `--bg` | `#FFFFFF` / `#0E1013` | Site | Popup background (light/dark) |
| `--surface` | `#FFFFFF` / `#171A20` | Site | Site cards |
| `--text` | `#14161A` / `#EEF0F3` | Site | Body text |
| `--text-muted` | `#5B6270` / `#A2A9B6` | Site | Secondary text |
| `--border` | `#E4E7EC` / `#2A2F38` | Site | Card borders |

- Font: **Inter** when it is installed, otherwise the system UI font. The extension never requests fonts from Google Fonts or anywhere else.
- Radius: 12px for cards, 8px for buttons and chips.
- The popup follows the system theme through `prefers-color-scheme`. The lock overlay always uses the dark brand look.

### 3.2 Extension icon

A stopwatch: Dimsplay's ring forms the dial, and Test Bed's lavender line art (3-unit stroke, round caps) draws the hands and the crown on navy. The ring's filled arc reads as "time used." This is `icons/icon.svg`:

```svg
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="256" height="256">
  <!-- Time Manager: Dimsplay's ring as the dial, Test Bed's lavender line art
       for hands and crown, both on the shared navy #1F1D3A. -->
  <rect width="108" height="108" rx="22" fill="#1F1D3A"/>
  <g fill="none" stroke="#8B85FF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
    <path d="M47,20H61 M54,20V27"/>   <!-- crown -->
    <path d="M75,30L79,34"/>          <!-- side button -->
  </g>
  <circle cx="54" cy="58" r="22" fill="none" stroke="#3B3970" stroke-width="8"/>
  <path d="M54,36A22,22 0,1 1,32 58" fill="none" stroke="#A78BFA" stroke-width="8" stroke-linecap="round"/>
  <g fill="none" stroke="#8B85FF" stroke-width="3" stroke-linecap="round">
    <path d="M54,58V47 M54,58L61.5,62.5"/>  <!-- hands -->
  </g>
  <circle cx="54" cy="58" r="2.5" fill="#8B85FF"/>
</svg>
```

- Export PNGs at 16, 32, 48, 96, and 128 px. At 16 and 32 px, drop the side button and thicken the hands to a 4-unit stroke so they stay readable.
- The small sizes come from `icons/icon-small.svg`.
- **Later (not in v0.1):** a dynamic toolbar icon. On a site with a limit, it would redraw the arc with `OffscreenCanvas` and `action.setIcon` to show the fraction of the limit used, just as Dimsplay's ring shows the dim level.

### 3.3 Toolbar badge

The badge is set per tab with `action.setBadgeText` and `setBadgeBackgroundColor`, the same mechanism ad blockers use for their counts.

| State | Badge text | Bg / text |
|---|---|---|
| Tracked site, no limit | Today's time on this site: `42m`, `1h`, `2h5` (≤4 chars) | `#8B85FF` / `#FFFFFF` |
| Limited site | Time **remaining**: `18m`, `59s` | `#8B85FF` / `#FFFFFF` |
| Limited, ≤5 min left | Remaining | `#A78BFA` / `#1F1D3A` |
| Finishing current media | `▶` + approximate time left, e.g. `▶12m` | `#A78BFA` / `#1F1D3A` |
| Locked | `0m` | `#1F1D3A` / `#A78BFA` |
| Untracked page (about:, extension pages) | empty | — |

The badge updates every 60 seconds, and every second during the last 60 seconds before a limit.

## 4. Popup UI

The popup is about 360 × up to 560 px and scrolls internally.

```
┌──────────────────────────────────────┐
│ ◷ Time Manager     Today 3h 12m  ⚙ │  ← header on the popup background, ◷ = pause, gear = Settings
├──────────────────────────────────────┤
│ ▶ YouTube               ◔ 47m / 1h × │  ← favicon, name, ring/limit, hide
│   47m day / 6h 10m week / 30h month  │  ← one compact usage line
│   ▓▓▓▓▓▓▓▓▓▓▓▓▓░░░░░  78%            │  ← progress (only if limit)
│   [Daily limit [ 1]h [ 0]m] [ Block ] │
├──────────────────────────────────────┤
│ ♫ YouTube Music                    × │
│   1h 2m day / 5h 40m week / 22h month│
│   [Daily limit [  ]h [  ]m] [ Block ] │
├──────────────────────────────────────┤
│ R Reddit  …                          │
├──────────────────────────────────────┤
│         Show all sites (23) ›        │
└──────────────────────────────────────┘
```

### 4.0 Pause
- Clicking the **stopwatch icon** in the popup header pauses Time Manager; clicking it again resumes. Stored as `settings.paused`, so it stays paused across restarts until resumed.
- While paused, **time is still tracked** (including on sites past their limit, so the totals stay honest), but no limits or video limits apply, videos aren't counted, and neither blocked sites nor blocked pages are redirected. Tabs that were locked are released at once (the background sends `{ tracked: false }`). The icon turns gray with a small pause mark, a "Paused" note appears under the header, and the toolbar icon switches to a grayed-out version (`icons/icon-paused-*.png`). The badge keeps showing today's time on the site, in gray.
- Resuming re-applies everything immediately: a site already over its limit locks again.

### 4.1 Site list
- Shows the **top 8 sites**, sorted by today's time, then this week's, then this month's. There are no sort tabs. "Show all" expands the full list and adds a search box.
- Only sites you have actually visited in Firefox are listed (plus any site with a limit or block). Nothing is pre-filled. A fresh install (`runtime.onInstalled` with reason `install`) wipes `storage.local`, so leftover data from an earlier copy with the same add-on ID never shows up.
- The site of the current tab is always pinned at the top, even if it isn't in the top 8, so you can limit it on the spot.
- Each card shows the favicon (`tab.favIconUrl` cached in storage, falling back to a letter avatar), the display name, and one compact line: `47m day / 6h 10m week / 30h month`.
- **Hide (×, top right of each card):** removes a site that isn't worth watching from the popup. Its time is **still tracked**, and any limit or block on it still applies. Hidden sites are listed in Settings, where they can be shown again one at a time or all at once. Stored in `settings.hidden`.
- Time format: `<1m` → `45s`; `<1h` → `47m`; `<100h` → `6h 10m`; otherwise `212h`.

### 4.2 Controls under each site
- **Daily limit:** two number boxes side by side, **hours** (0–24) and **minutes** (0–59). Type a value and press Enter or click away to save. Setting both to 0, or clearing them, removes the limit. Escape cancels the edit. Once a limit is set, a progress bar and remaining time appear.
- **Block:** a toggle. A blocked site can't be opened at all (§6). The button turns into **Unblock** when active.
- **Friction when loosening (anti-impulse):** making a rule stricter takes effect immediately. Making a limit looser (raising or removing it) on a site that is **currently locked** shows a confirmation with a 10-second countdown before the confirm button becomes active. This can be turned off in Settings. **Unblocking has no countdown:** the popup unblocks at once, and the blocked page asks for a single confirm click.

### 4.3 Settings page (`options_ui`)
- Day reset time (default 00:00 local) and first day of the week (default Monday).
- "Count background audio" (default on). The idle threshold is fixed at 1 minute and is not a setting.
- Loosening friction (default on).
- "Finish current media" uses per site per day: Off, or 1–5 (default **5**).
- Track private windows (default off).
- Excluded sites (never tracked).
- Video limit (§6.7): **Limit how many videos I watch per day** (default **off**), **Videos per day** (1–999, default 10), and **Count**: **All videos** (default) or **YouTube only**. Shows "Watched today: N of M" while on.
- Blocked pages (§6.6): addresses that are never opened, one per line.
- Hidden sites: a list with **Show** per site and **Show all hidden sites**.
- Data: export JSON, import JSON, delete all data.

## 5. Time Tracking

### 5.1 What counts as "time on a site"
A site is **active** at a given moment if **either**:
1. Its tab is the active tab of the focused Firefox window **and** the user is not idle (`browser.idle`, fixed 60 s threshold), **or**
2. Any tab of that site is **playing media audibly** (`tab.audible === true`, or the content script reports a playing media element). This covers YouTube Music or Spotify playing in a background tab, and a video playing while the user sits still.

- Time is counted **once per site** per second, even when several tabs of the same site are open or playing.
- Several *different* sites can be active at once (for example, Wikipedia in the foreground while YouTube Music plays in the background). Each one accrues time.
- Video playing in a muted, unfocused tab does **not** count.

### 5.2 Site identity ("platform" keys)
Hosts map to a **platform key** in this order:
1. **Curated platform map** (shipped and editable):
   - `www.youtube.com`, `m.youtube.com`, `youtu.be` → `youtube`
   - `music.youtube.com` → `youtube-music` (kept **separate** from YouTube)
   - `*.wikipedia.org` (all languages, including `.m.`) → `wikipedia`
   - `open.spotify.com` → `spotify`
   - Also Netflix, Twitch, Reddit, X/Twitter, Instagram, TikTok, Facebook, and others.
2. **Fallback:** the registrable domain (eTLD+1), for example `news.bbc.co.uk` → `bbc.co.uk`. To avoid bundling the ~200 KB Public Suffix List, the extension ships a short list of common multi-part suffixes (`co.uk`, `com.au`, `github.io`, and so on).

Only `http` and `https` pages are tracked.

### 5.3 Accounting method
Accounting uses **timestamp segments**, not tick counting, so that background suspension cannot lose time:
- The background script keeps a `segments` map: `{ platformKey: startedAtMs }`.
- On any state change (tab activated, created, removed, or updated; window focus change; idle state change; audible or muted change; navigation), it recomputes which platforms are active from `tabs.query`. It closes segments for platforms that stopped being active (`now - startedAt` is added to today's bucket) and opens segments for new ones.
- All state changes run through one serial queue, so concurrent events never interleave.
- A `browser.alarms` alarm fires every 1 minute and checkpoints all open segments (close and reopen) so a crash loses at most about 60 s.
- The in-memory state is mirrored to `storage.session`, so an event-page restart resumes the open segments.
- If a segment crosses the day-reset boundary, it is split between the two days.
- A segment longer than 150 s means the computer slept or Firefox was suspended. Only its last 60 s are credited.

### 5.4 Storage schema (`storage.local`)
```jsonc
{
  "schemaVersion": 1,
  // One storage key per day, so a write only touches today's bucket.
  "day:2026-12-15": { "youtube": 2820, "youtube-music": 3720, "wikipedia": 610 },
  "months": {                     // daily buckets older than 400 days roll up here
    "2025-10": { "youtube": 81234 }
  },
  "sites": {
    "youtube": { "name": "YouTube", "favicon": "data:…", "lastSeen": 1765800000000 }
  },
  "rules": {
    "youtube": { "dailyLimitSec": 3600, "blocked": false, "updatedAt": 1765800000000 }
  },
  "lockState": {                  // today only; older entries are dropped at rollover
    "youtube": {
      "date": "2026-12-15",
      "graceCount": 2,            // "Finish current media" uses today (max settings.graceMax)
      "grace": { "tabId": 12, "startedAt": 1765800000000, "capAt": 1765800900000 }  // or null
    }
  },
  "videoState": { "date": "2026-12-15", "count": 4, "keys": ["youtube:abc", "…"] }, // today only (§6.7)
  "settings": { "resetHour": 0, "weekStart": 1, "countAudio": true, "hidden": ["github"], "...": "..." }
}
```
- **Today** = today's day key. **Week** = sum of the days since the week start. **Month** = the calendar month to date. **Year** = the calendar year to date (days plus months).
- "Locked" is never stored. It is derived: a site is locked when today's usage ≥ its daily limit. Raising or removing the limit therefore unlocks immediately.
- Only changed keys are written, after each state change and at every 1-minute checkpoint.

## 6. Limits & Blocking

### 6.1 Daily limit enforcement
- A **content script** (`content/agent.js`) runs on every top-level `http/https` page at `document_start`. It sends `hello` and gets back its sync state (§7).
- The background pushes a new `sync` to every tab of a platform whenever something changes for that platform, including whether the platform is currently **counting**.
- While its platform is counting, the content script runs a **local timer** to the deadline (`remainingMs`). When the timer fires, it locks the page **immediately** and sends `limitReached`. The background confirms and locks every other tab of the site through `sync`. A one-shot `limit` alarm in the background is a backup in case no content script is alive.
- At 5:00 remaining, an optional in-page toast reads "5 minutes left on YouTube today." It is shown once per site per day, only in a visible tab.
- Any tab of the site opened after the lock loads already locked.

### 6.2 The lock overlay
On lock, the content script:
1. Sets `data-time-manager-locked` on `<html>`. A stylesheet then applies `filter: grayscale(1) blur(2px)` and `pointer-events: none` to `<body>`, and `overflow: hidden` to `<html>`. The filter goes on `body`, not `html`, so the overlay's fixed positioning isn't broken.
2. Adds a full-viewport overlay in a **closed Shadow DOM** host (`<time-manager-overlay>`) appended to `<html>`, with `z-index: 2147483647` and a semi-transparent `#0E1013` backdrop. The page's CSS can't restyle it, and it is built with DOM calls, never `innerHTML`.
3. **Pauses and mutes all media** and keeps it paused. A capture-phase `play` listener pauses anything that starts, and a 500 ms enforcement loop covers players that dodge events. For Spotify, the loop also presses the player's pause button.
4. Captures `keydown`, `keypress`, and `keyup` on `window` in the capture phase, so site shortcuts like space, `k`, and `j` don't fire. Keys with Ctrl, Alt, or Meta, and Tab, still go through, so browser shortcuts and focus movement keep working.
5. Uses a `MutationObserver` to re-insert the overlay and the attribute if the page removes them.

**Modal (centered, `#1F1D3A` card, stopwatch ring at the top showing a full arc):**

```
        ◯  (full #A78BFA ring)
     Time's up on YouTube
  You've used your 1 hour daily limit.
       Resets tomorrow at 12:00 AM

  [ Close tab ]   [ Finish current video · 12:34 left ]
        4 of 5 extensions left today.
```

- **Close tab:** sends `closeTab`, and the background calls `tabs.remove(sender.tab.id)`. If it's the window's last tab, a new tab opens first so the window stays open.
- **Finish current media:** the label is context-aware: "Finish current video" or "Finish current song," with the remaining time shown. If a YouTube ad is playing, it reads "Finish current video (after ad)."
  - It is **hidden** when no media is loaded.
  - It is **disabled** for live streams ("Live streams can't be finished").
  - It is **hidden** once all of today's extensions are used. The note then says "You've used all 5 extensions today."
- **"4 of 5 extensions left today."** is itself a button. Clicking it uses one extension: if media is loaded it finishes that item (same as the button above); otherwise, e.g. the site was opened after the lock, it unlocks the tab so the user can **watch one more video** (§6.3, "One more video").

### 6.3 "Finish current media" grace
**Goal:** if the limit hits mid-video or mid-song, the user can finish *that one item*, and the site locks again exactly when it ends.

**One more video (open grace).** Started from the extensions-left note when nothing is loaded. `requestGrace` with `open: true` uses one extension and unlocks only that tab, with a 10-minute window (+2 min buffer) to pick something. The first media that plays and qualifies (on YouTube the main player on `/watch` or `/shorts/`; elsewhere unmuted, and for video at least 200×112 px, so muted previews don't count) becomes the grace item. The agent reports it with `graceAdjust { bound: true, remainingSec }`, the cap becomes `remaining + 2 min`, and from then on it behaves exactly like Finish current media: it relocks when that item ends or changes. A reload before a video is picked keeps the open grace (`graceOpen` in the sync).

**Detecting the current media item**
- `content/page-hook.js` runs in the page's own JavaScript world (manifest `"world": "MAIN"`). It wraps `HTMLMediaElement.prototype.play` and reports each element to the content script with a `CustomEvent`. This lets the extension see media elements that aren't attached to the DOM (Spotify, among others).
- The generic choice of current item is a playing element first, then the most recently played one, then the one with the largest visible area.
- **Site adapters** (in `agent.js`) override the generic logic:

| Platform | Media element | Item identity / end | Notes |
|---|---|---|---|
| YouTube | `#movie_player video.html5-main-video` (Shorts: `#shorts-player video`) | `v` URL parameter (or Shorts path) | While `.ad-showing` is on, the end checks pause. When the ad ends, the cap is re-measured from the real video (`graceAdjust`). Live is detected by `.ytp-time-display.ytp-live` or `duration === Infinity`. |
| YouTube Music | player `video` | Title + byline in `ytmusic-player-bar` | Autoplay or the queue advancing counts as the item changing |
| Spotify | hooked element (not in the DOM) | Now-playing widget label | `[data-testid=playback-position]` and `playback-duration` serve as a fallback clock |
| Generic | best element | `currentSrc`, plus the page URL | — |

**Grace rules**
1. `remaining = (duration - currentTime) / playbackRate`, computed when the button is clicked.
2. The background grants it if the site is locked and uses are left. It records `grace = { tabId, capAt }` and increments `graceCount`.
3. The overlay is removed, the item is unmuted, and playback resumes. Every other media element on the page stays paused. The badge shows `▶12m` in the `#A78BFA` style.
4. Grace ends, and the page **re-locks immediately**, at the **first** of:
   - the item fires `ended` (confirmed 300 ms later, so an ad-to-video switch doesn't count), or reaches `currentTime >= duration - 0.25s`;
   - the item changes: navigation to a different video or track, autoplay, the queue advancing, or (generic only) a new `src` or page URL;
   - a **hard cap** of `remaining + 2 min` of wall-clock time passes. This covers pausing, seeking backward, or slowing the playback rate;
   - the tab leaves the site, is closed, or is reloaded.
5. During grace, other tabs of the same site stay locked. Only the tab where the button was clicked is unlocked.
6. Grace can be used **up to 5 times per site per day**. The number is configurable from Off to 5, with 5 as the default. The count resets at the day boundary.
7. Time used during grace **is counted** in the stats. Today's usage can go over the limit by that amount.

### 6.4 Block
- When a site is **blocked**, the background sends the tab to the extension page `blocked/blocked.html?site=<key>&from=<url>` with `tabs.update`. This happens on `webNavigation.onBeforeNavigate` for top-level navigations, and on every reconcile for tabs already open on the site. It uses the same platform resolver as tracking, so `music.youtube.com` and `youtube.com` are blocked independently. That is why this is used instead of `declarativeNetRequest`, whose domain matching would also catch subdomains.
- `blocked.html` uses the same navy and lavender design: "YouTube is blocked." It shows today's, this week's, and this month's time, a **Close tab** button, and an **Unblock** link that asks "Unblock YouTube?" with an immediate **Unblock** button (no countdown). After unblocking, it returns to the original URL.
- Time is not tracked on blocked pages.

### 6.5 Day rollover
At the reset time, a `rollover` alarm fires. Every reconcile also checks the date. The background splits open segments at the boundary, drops yesterday's `lockState` (locks and grace counts) and video count, rolls day buckets older than 400 days into months, and re-syncs every content script. Overlays are removed and media is unmuted, but it stays paused. The next rollover alarm is then scheduled.

### 6.6 Blocked pages
- For single addresses rather than whole sites, e.g. the pop-up links news articles open. Settings holds a list (`settings.blockedUrls`), one per line.
- Each line is normalised to `host/path`: scheme, `www.`, port, fragment and trailing `/` are dropped, and it is lower-cased. A pattern matches its host and its subdomains, and every address whose path is the pattern's path or under it: `example.com/promo` blocks `example.com/promo`, `example.com/promo/42` and `example.com/promo?x=1`, but not `example.com/promotions`. A pattern with `?` matches by prefix. A host alone blocks the whole site.
- Matching addresses are sent to `blocked/blocked.html?url=<pattern>&from=<url>`, on top-level navigations and for tabs already open, the same way as §6.4. Frames are not blocked. This applies whether or not the site is tracked.
- The blocked page says "This page is blocked" and which pattern it matched, hides the time stats, and **Unblock** removes that pattern from the list.

### 6.7 Video limit
- Off by default. When on, after **N** videos in a day (default 10) the **Time's up** overlay appears with the title "Video limit reached" and "You've watched 10 of 10 videos today." It offers only **Close tab**. "Finish current media" doesn't apply.
- **Count: All videos** (default) counts videos on every tracked site. **YouTube only** counts `youtube.com` only. Songs (YouTube Music, Spotify) are never counted.
- A video counts as **watched** once it is **finished**, or once **2 minutes** of it have been watched if it is longer than that. Only real playback adds up: skipping ahead, ads and replays of a looping Short don't. On YouTube this is the main player on `/watch` and `/shorts/` pages, keyed by video ID, so watching the same video again the same day counts once. Elsewhere it is a `<video>` that is unmuted and at least 200×112 px (so muted autoplay previews don't count), keyed by page and source.
- The video that reaches the limit plays to its end, and the overlay appears when it ends.
- **YouTube locks entirely at the limit**: every YouTube page (home, search, channels, other videos) shows the overlay, in every tab, as soon as the count reaches the limit; only the video that reached it may finish first. With **All videos**, other sites aren't locked as a whole; the overlay appears there as soon as another video starts playing.
- Raising the limit or turning it off removes the overlay at once. The count resets at the day boundary (§6.5).

## 7. Architecture

**Manifest V3, Firefox ≥ 128** (for `"world": "MAIN"` content scripts and `storage.session`). Tested on Firefox 158.

```
Time-Manager/
├── manifest.json
├── background/
│   ├── main.js            event page: segments, reconcile, locks, grace, badge, block, messages
│   └── store.js           storage.local schema, dirty-key writes, import/export
├── content/
│   ├── page-hook.js       MAIN-world HTMLMediaElement.play hook
│   └── agent.js           countdown, overlay, media enforcement, site adapters, grace, toast
├── popup/                 popup.html / .css / .js
├── options/               options.html / .js
├── blocked/               blocked.html / .css / .js
├── onboarding/            onboarding.html / .js (opens on install, asks for site access)
├── shared/
│   ├── platforms.js       curated host → platform map + eTLD+1 fallback
│   ├── days.js            day keys, reset hour, week/year totals, rollup
│   ├── format.js          time formatting and limit parsing
│   ├── theme.css          tokens from §3.1 (light + dark)
│   └── page.css           layout for full-page views
├── icons/                 icon.svg, icon-small.svg, 16/32/48/96/128 png
├── tests/                 unit tests + background/agent simulations
└── package.json           npm test / lint / build / start (web-ext)
```

**Permissions**
- Required: `tabs`, `storage`, `alarms`, `idle`, `scripting`, `webNavigation`.
- Host permission: `<all_urls>`. Recent Firefox grants it at install. If the user has revoked it, the popup and the onboarding page show an **Allow access** button (`permissions.request`). When access is granted, the scripts are injected into tabs that are already open, so no reload is needed.

**Messages**

| Message | Direction | Payload → reply |
|---|---|---|
| `hello` | C→B | — → sync state |
| `sync` | B→C | `{tracked, key, name, blocked, limitSec, remainingMs, counting, locked, graceHere, graceCapAt, graceLeft, graceMax, resetAt}` |
| `limitReached` | C→B | — |
| `requestGrace` | C→B | `{remainingSec, ad}` → `{granted, capAt, reason?}` |
| `graceAdjust` | C→B | `{remainingSec}` → `{ok, capAt}` (YouTube, after an ad) |
| `graceEnded` | C→B | `{reason: "ended" \| "itemChanged" \| "navigated" \| "cap" \| "lost"}` |
| `closeTab` | C/page→B | — |
| `getStats` | popup→B | → `{sites[], todayTotal, currentKey, settings, resetAt}` |
| `setRule` | popup→B | `{key, dailyLimitSec?, blocked?}` → stats |
| `setSettings` | options→B | `{patch}` → settings |
| `exportData` / `importData` / `deleteAll` | options→B | — |

## 8. Edge Cases

- **Several tabs of a limited site:** time is counted once, and all of them lock together.
- **Limit set below today's usage:** the site locks immediately, and "Finish current media" is offered if something is playing.
- **Limit set while the site is open:** the tab receives `sync` and starts its countdown without a reload.
- **Limit raised or removed while locked:** the site unlocks immediately, after the 10 s friction confirm.
- **System sleep or laptop lid closed:** `idle` reports `locked`, and segments close. If that is missed, an overlong segment is credited only 60 s.
- **Firefox closed mid-segment:** at most about 60 s lost (the last checkpoint).
- **Picture-in-picture video:** it still counts through `audible`. Locking pauses the source element, which also stops PiP.
- **Embedded players on other sites (iframes):** **not counted** toward the embedded platform, by decision. Content scripts run only in top-level frames, and time is attributed to the tab's own site. A YouTube embed on a news site counts as time on the news site.
- **The page tries to remove the overlay or un-pause:** the MutationObserver re-inserts it, and the `play` listener and enforcement loop pause again.
- **Page reloaded during grace:** grace ends (`lost`) and the page loads locked. The use still counts.
- **The user disables the extension:** that can't be prevented, and it is out of scope.

## 9. Privacy

- No analytics, and no requests to any server run by Pocket Studios or anyone else. All data stays in `storage.local`.
- Stored per site: the platform key, its display name, time in seconds, and the URL of the site's own favicon. The popup loads that favicon from the site, which the user already visits. Full URLs, page titles, and video or song names are never stored.
- Private windows are not tracked unless the setting is enabled and the extension is allowed in private windows.
- Export, import, and delete-all are in Settings. The manifest declares `data_collection_permissions: none`.

## 10. Acceptance Criteria

1. The icon appears in the toolbar and can be pinned. The badge shows today's time on the current tracked site within 60 s of opening it.
2. The popup lists the top sites with correct day, week, and month totals. After watching 10 min of YouTube, Today increases by 10 min ±5 s.
3. YouTube Music playing in a background tab while the user reads Wikipedia adds time to **both** sites.
4. Two YouTube tabs playing at once add **1×** time, not 2×.
5. With a 1h limit on YouTube, the page grays out and shows the modal at **60:00 ±1 s** of tracked time, and media pauses at the same moment.
6. If the limit hits with 12:34 left in the video, **Finish current video** shows "12:34 left." Clicking it resumes playback, and the page re-locks within 1 s of the video ending. Autoplay of the next video produces no audio.
7. The same works for a YouTube Music song and a Spotify track (it locks when the track changes).
8. During grace, pausing the video for 20 min re-locks the page when the hard cap (`remaining + 2 min`) passes.
9. "Finish current media" works **5 times** per site per day. The sixth lock shows only **Close tab**, with the note "You've used all 5 extensions today."
10. **Close tab** closes only that tab.
11. **Block** redirects every navigation to the site, including already-open tabs, to `blocked.html`. Unblocking restores access immediately.
12. At the reset time, locks and grace counts clear and the Today totals start at 0, while the week and month totals keep the previous day.
13. Light and dark popups use the tokens from §3.1, and the icon matches §3.2.
14. A YouTube video embedded on another site adds no time to YouTube.
15. A page in **Blocked pages** opens `blocked.html` instead, including from a pop-up; other pages on the same site still open.
16. With the video limit on and set to 10, a video counts after 2 min watched or when finished. The 10th video plays to its end and then shows "Video limit reached", and all of YouTube is locked until the reset; on other sites starting another video locks right away. With **YouTube only**, videos on other sites are not counted.
17. Clicking the stopwatch pauses limits and blocks: locked tabs unlock, time keeps being counted, blocks don't apply, and the toolbar icon turns gray. Clicking it again restores them.
18. Opening a locked site and clicking "4 of 5 extensions left today." unlocks it; the first video played can be watched to its end, then the site relocks with 3 of 5 left.

## 11. Testing

- `npm test` runs three suites:
  - `tests/shared.test.mjs`: unit tests for formatting, platform mapping, day, week, and year math, and rollup.
  - `tests/background.sim.mjs`: drives `background/main.js` against a fake `browser` API and clock. It covers criteria 2–5, 8, 9, 11, 12, 15 and the counting side of 16, plus export and import.
  - `tests/agent.sim.mjs`: runs `content/agent.js` in jsdom on a fake YouTube page. It covers the lock at the deadline, media enforcement, keyboard blocking, overlay re-insertion, finish-to-end, autoplay relock, the hard cap, ads, live streams, used-up extensions, unlock on reset, and the video limit lock.
- `npm run lint` runs `web-ext lint` (0 errors, 0 warnings).
- Manual check in Firefox: `npm start`, or open `about:debugging` → *Load Temporary Add-on* → `manifest.json`. Real YouTube, YouTube Music, and Spotify pages should be checked by hand, because their markup changes over time (criteria 6–7).

## 12. Status and Later Work

v0.2 implements everything above. v0.2 added blocked pages (§6.6), the daily video limit (§6.7), "one more video" from the extensions-left note (§6.3), and pause (§4.0).

Decisions made after the first draft:
- "Finish current media": up to **5** times per site per day (configurable 0–5).
- Embedded videos on other sites: **not** counted.
- Weekends: **no** separate limits.
- Pocket Studios website listing: later (`data/products.js`, `type: "extension"`, `platforms: ["firefox"]`).

Later:
- Dynamic toolbar ring icon (§3.2).
- Bundled Inter font.
- Localisation (`_locales`). Spotify's pause/play detection currently relies on English button labels.
- AMO submission (`npm run build` produces the zip in `dist/`).
