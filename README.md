<p align="center"><img src="icons/icon.svg" width="96" height="96" alt=""></p>

# Time Manager

A Firefox extension by **Pocket Studios LLC** that shows how much time you spend on each site and lets you set daily limits.

- **Toolbar badge:** today's time on the current site, or the time left when the site has a limit.
- **Popup:** the sites you visit, with one line per site: `47m day / 6h 10m week / 30h month`. Hide sites you don't care about with the × (they keep being tracked; unhide them in Settings).
- **Daily limits:** when time runs out, the site grays out with a **Time's up** dialog:
  - **Close tab**
  - **Finish current video/song**: keeps playing until the current item ends, then locks again. Up to 5 times per site per day.
  - Clicking **4 of 5 extensions left today** lets you back onto a locked site to watch one more video.
- **Pause:** click the stopwatch in the popup to lift all limits and blocks (time is still tracked); click again to resume.
- **Block:** a blocked site redirects to a "blocked" page.
- **Blocked pages:** list single addresses in Settings (e.g. the pop-up links news articles open) and they never load.
- **Video limit:** optional, off by default. After a set number of videos a day (10 by default, all sites or YouTube only), Time's up appears and all of YouTube locks. A video counts once it's finished, or after 2 minutes of it.
- **Private:** all data stays on your computer. Nothing is sent anywhere.

The full design is in [spec.md](spec.md).

## Install for development

Requires Firefox 128 or newer.

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose `manifest.json`.

Or, with Node.js:

```sh
npm install
npm start          # launches Firefox with the extension loaded
```

## Scripts

| Command | What it does |
|---|---|
| `npm test` | Unit tests, a simulation of the background script, and a jsdom simulation of the lock screen |
| `npm run lint` | `web-ext lint` (Mozilla's add-on validator) |
| `npm run build` | Builds the add-on zip in `dist/` for AMO submission |

## How time is counted

A site counts while its tab is in front in the focused window and you're not idle, or while any of its tabs is playing sound (so YouTube Music in a background tab counts). Several tabs of one site count once. YouTube Music is tracked separately from YouTube. Videos embedded on other sites count toward the site you're on.

## License

[Apache 2.0](LICENSE)
