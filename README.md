# RedMarks Wardogs Server Browser

A Windows server browser for **WARDOGS**: browse every official and community server, see which map each is on and how full it is, track your favourites, and jump in with one click.

## What it does

- **Look:** a WARDOGS picture on the left of the window, fading to dark under the app on the right, with gold highlights like the game's menu. Pick from 5 pictures at the bottom of the window (or click **Next picture**); your choice is remembered. A big **DEPLOY** button takes you back to the server you last joined.
- **Servers:** switch between **Official** and **Community** to see every server live: map, mode, region, players, full or empty, password lock, and ping estimate. Search, filter by region or mode, and hide full, empty or locked servers.
- **Modes:** servers running **Limited**, **Infantry only** or **Hardcore** are badged and filterable. The badges come from the game's own tags, so a mode added in a future season appears by itself without the app needing an update.
- **Queues:** when a full server has been checked recently, the list shows how many people are waiting.
- **Join:** copies the server's join code and starts WARDOGS through Steam. Paste the code (Ctrl+V) in the in-game server browser. WARDOGS has no official direct-join link yet.
- **Favourites:** star any server, or add one by its join code. Join codes don't change when a server restarts, so favourites keep working.
- **Regions:** players and servers in each region, a 24-hour trend, and your ping estimate to each one.
- **Details:** live info, join code with a copy button, level and cash limits, player history (24 hours to 90 days), uptime, and maps played.
- **Squad:** optionally share which server you're heading to with your mates, through a Discord channel or a small API on your own website. Off unless you turn it on. See [SETUP-GUIDE.md](SETUP-GUIDE.md).
- **Honest about freshness:** busy regions are listed in batches, so a row that's older than the rest says when it was last seen, and the status bar says when a region's list may be missing servers.
- **Refreshes every 5 minutes** (or 1.5, 3, 10 or 15, set in Settings).
- **Updates itself:** from version 1.4.0, the app checks GitHub every half hour (and when you come back to it) and shows a banner when there's a new version. Click **Download update**, then **Restart and install**. Nothing downloads or installs until you click. Turn the automatic check off in Settings, About.

## Safe by design

- The app **never** opens, reads or changes WARDOGS game files, never reads game memory, and never runs inside the game.
- It never contacts Bulkhead's servers. The only Steam action is starting WARDOGS when you click Join, like a desktop shortcut.
- Server data comes from the free public [Wardog Servers API](https://wardogservers.com/devs), used as its owner asks: the whole list is downloaded once per refresh and filtered in the app, unchanged data is skipped, and requests are limited to 20 a minute.
- **Ping is an estimate.** Server addresses aren't public, so the app times a normal HTTPS connection to a large data centre in each region.
- The background pictures are from WARDOGS by Bulkhead and Team17. This is a fan-made app, not affiliated with or endorsed by them.
- Favourites and settings are saved in `%APPDATA%\RedMarks Wardogs Server Browser\`.

Server data: [Wardog Servers](https://wardogservers.com/). Not affiliated with Bulkhead, Team17 or Wardog Servers.

## Is this safe?

Windows may show **"Windows protected your PC"** when you run the installer. That's SmartScreen saying the file is new and unsigned, not that anything is wrong with it. Click **More info**, then **Run anyway**. A code signing certificate would put a name on it, but costs a few hundred dollars a year and wouldn't remove the warning by itself, since SmartScreen builds trust from download numbers.

Two things you can check for yourself:

- **The installer is built by GitHub, not on anyone's PC.** Every release is built automatically from the code in this repository, and you can read the build steps in `.github/workflows/build.yml`.
- **Every release has a SHA-256 checksum.** Download the `.sha256.txt` file next to the installer, then in PowerShell run `Get-FileHash .\RedMarks-Wardogs-Server-Browser-Setup-x.x.x.exe -Algorithm SHA256`. The numbers should match.

## Updates

From version 1.4.0 the app keeps itself up to date:

1. Every new release built on GitHub includes a small file, `latest.yml`, naming the newest version and the fingerprint (SHA-512) of its installer.
2. The app reads it from this repository's latest release every few hours, or when you click **Check for updates** in Settings, About.
3. If there's a newer version, a banner offers **Download update**. Once downloaded, the file is checked against the fingerprint; a file that doesn't match is deleted and never runs.
4. Click **Restart and install**, or just close the app and it installs then. Your favourites and settings are kept.

Versions before 1.4.0 can't update themselves, so 1.4.0 has to be installed by hand once.

## Install

1. Open the **Releases** section on the right of this page and pick the newest release.
2. Download `RedMarks-Wardogs-Server-Browser-Setup-x.x.x.exe` and run it.
3. If Windows says "Windows protected your PC", click **More info**, then **Run anyway**. This appears because the app isn't signed with a paid certificate.

## Updating the project

1. Open the zip you were sent, select everything inside it, and copy it into this repository's folder on your PC. Choose **Replace** when asked.
2. In GitHub Desktop, type a short summary (for example "Version 1.0.0") and click **Commit to main**, then **Push origin**.
3. On github.com, open the **Actions** tab and wait for the green tick (about 5 minutes).
4. The new installer appears under **Releases**, and also at the bottom of the finished Actions run.

If the run shows a red cross, open it, click the failed step, and send a screenshot of the error.

## Project files

| Path | What it is |
| --- | --- |
| `.github/workflows/build.yml` | Tells GitHub how to test and build the installer |
| `build/icon.ico`, `build/icon.png` | App and installer icon |
| `scripts/copy-assets.js` | Copies the fonts and icons into the app during the build |
| `src/main/main.js` | Starts the app window and handles its security |
| `src/main/preload.js` | The fixed list of actions the screen may request |
| `src/main/api.js` | Talks to the Wardog Servers API (cache, rate limit, join-code checks) |
| `src/main/ping.js` | Region ping estimate |
| `src/main/squad.js` | Squad presence: Discord announcements and the Web API |
| `src/main/store.js` | Saves favourites (by join code) and settings |
| `src/renderer/index.html` | Window layout |
| `src/renderer/styles.css` | Colours, fonts and look (edit here to re-skin) |
| `src/renderer/app.js` | Tabs, tables, filters and refresh timer |
| `src/renderer/chart.js` | Player history chart |
| `src/renderer/icon.png` | Window icon |
| `test/core.test.js` | Automated tests, run before every build |
| `webapi/` | Optional PHP files for squad presence on your own website |
| `SETUP-GUIDE.md` | How to set up squad presence |
| `package.json`, `package-lock.json` | App name, version and exact library versions |

## For developers

Requires Node.js 22.

```bash
npm ci          # install exact library versions
npm start       # run the app
npm test        # run the tests
npm run dist    # build the Windows installer into dist/
```

Fonts: Barlow Condensed and Saira Stencil One (SIL Open Font License). Icons: Tabler Icons (MIT).
