'use strict';
/*
 * RedMarks Wardogs Server Browser - in-app updates (added in 1.4.0)
 *
 * How it works:
 *   1. GitHub builds every release and attaches a small file, latest.yml,
 *      saying which version is newest and the fingerprint (sha512) of its
 *      installer.
 *   2. The app reads that file from the repository's "latest release" link
 *      (set under build.publish in package.json).
 *   3. If it's newer than the running version, the app shows a banner. Nothing
 *      downloads until the user clicks Download.
 *   4. The download is checked against the fingerprint; a file that doesn't
 *      match is thrown away and never runs.
 *   5. The user clicks Restart and install, or the update installs the next
 *      time they close the app.
 *
 * The app is not code-signed, so the update library's publisher-name check is
 * skipped (it returns early when no publisher is configured). The fingerprint
 * check above, plus updates only ever coming from this one repository over
 * HTTPS, is what keeps updates honest.
 *
 * Everything that touches Electron or the network is passed in, so the logic
 * here can be tested without either.
 */

const CHECK_DELAY_MS = 15 * 1000;            // first check, after the app settles
const CHECK_EVERY_MS = 30 * 60 * 1000;       // then every half hour
const FOCUS_GAP_MS = 10 * 60 * 1000;         // coming back to the app checks too, if the last try was this long ago

/**
 * @param {object} opts
 * @param {object|null} opts.updater   electron-updater's autoUpdater, or null when unavailable
 * @param {boolean} opts.isPackaged     false when running from source: there is nothing to update
 * @param {string} opts.currentVersion  the running version
 * @param {Function} opts.getSettings   returns saved settings (autoCheckUpdates)
 * @param {Function} opts.send          sends the current state to the screen
 * @param {Function} [opts.setTimeout]
 * @param {Function} [opts.setInterval]
 */
function createUpdates(opts) {
  const updater = opts.updater || null;
  const later = opts.setTimeout || setTimeout;
  const every = opts.setInterval || setInterval;

  // What the screen shows. "phase" is one of:
  //   unavailable  running from source, or the updater failed to load
  //   idle         nothing happening
  //   checking     asking GitHub
  //   latest       already on the newest version
  //   available    a newer version exists, not downloaded yet
  //   downloading  downloading, with percent
  //   ready        downloaded and fingerprint-checked, waiting to install
  //   error        the last thing the user asked for failed
  let state = {
    phase: updater && opts.isPackaged ? 'idle' : 'unavailable',
    current: opts.currentVersion,
    version: null,
    percent: 0,
    error: '',
    checkedAt: 0,
  };
  // Was the current check started by the user (show errors) or by the timer
  // (stay quiet about a bad connection)?
  let manual = false;
  let started = false;
  let lastTry = 0;   // when a check last began, by timer, button or focus

  function set(patch) {
    state = { ...state, ...patch };
    try { opts.send(state); } catch (err) { /* window may be closed */ }
  }

  function friendly(err) {
    const msg = String((err && err.message) || err || '');
    if (/ERR_CHECKSUM_MISMATCH|checksum mismatch/i.test(msg)) {
      return 'The download didn\'t match its fingerprint, so it was thrown away. Try again in a few minutes.';
    }
    if (/404|Cannot find latest\.yml|cannot find channel/i.test(msg)) {
      return 'No update information was found on GitHub yet. Try again after the next release finishes building.';
    }
    if (/ENOTFOUND|ECONNRESET|ETIMEDOUT|EAI_AGAIN|net::ERR_/i.test(msg)) {
      return 'Couldn\'t reach GitHub. Check your internet connection.';
    }
    return 'Couldn\'t check for updates right now. Try again later.';
  }

  if (updater && opts.isPackaged) {
    updater.autoDownload = false;          // never download without asking
    updater.autoInstallOnAppQuit = true;   // once downloaded, closing the app installs it
    updater.allowPrerelease = false;
    updater.allowDowngrade = false;

    updater.on('checking-for-update', () => set({ phase: 'checking', error: '' }));
    updater.on('update-available', (info) => {
      set({ phase: 'available', version: String((info && info.version) || ''), checkedAt: Date.now() });
    });
    updater.on('update-not-available', () => {
      set({ phase: 'latest', version: null, checkedAt: Date.now() });
    });
    updater.on('download-progress', (p) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(p && p.percent) || 0)));
      set({ phase: 'downloading', percent: pct });
    });
    updater.on('update-downloaded', (info) => {
      set({ phase: 'ready', version: String((info && info.version) || state.version || ''), percent: 100 });
    });
    updater.on('error', (err) => {
      // A timer check that fails just means "try again later": don't nag.
      if (!manual && (state.phase === 'checking' || state.phase === 'idle')) {
        set({ phase: 'idle' });
        return;
      }
      // A download that fails goes back to "available" so the user can retry.
      const back = state.phase === 'downloading' ? 'available' : 'error';
      set({ phase: back, error: friendly(err) });
    });
  }

  async function check(byUser) {
    if (state.phase === 'unavailable') {
      return { ok: false, error: 'Updates only work in the installed app, not when running from source.' };
    }
    if (state.phase === 'downloading' || state.phase === 'ready') return { ok: true, state };
    manual = Boolean(byUser);
    lastTry = Date.now();
    try {
      await updater.checkForUpdates();
      return { ok: true, state };
    } catch (err) {
      if (manual) set({ phase: 'error', error: friendly(err) });
      else set({ phase: 'idle' });
      return { ok: false, error: friendly(err) };
    }
  }

  async function download() {
    if (state.phase !== 'available') return { ok: false, error: 'There\'s no update waiting to download.' };
    manual = true;
    set({ phase: 'downloading', percent: 0, error: '' });
    try {
      await updater.downloadUpdate();
      return { ok: true };
    } catch (err) {
      set({ phase: 'available', error: friendly(err) });
      return { ok: false, error: friendly(err) };
    }
  }

  function install() {
    if (state.phase !== 'ready') return { ok: false, error: 'The update hasn\'t finished downloading.' };
    // Silent install over the old files, then reopen the app.
    updater.quitAndInstall(true, true);
    return { ok: true };
  }

  /** Begin the automatic checks, if the user hasn't turned them off. */
  function start() {
    if (started || state.phase === 'unavailable') return;
    started = true;
    const auto = () => {
      const s = opts.getSettings() || {};
      if (s.autoCheckUpdates === false) return;
      check(false);
    };
    later(auto, CHECK_DELAY_MS);
    every(auto, CHECK_EVERY_MS);
  }

  /**
   * The user has come back to the app (clicked on it, or restored it).
   * If it's been a while since the last look, check quietly now, so an
   * update shows up without anyone visiting the About page.
   */
  function poke() {
    if (!started || state.phase === 'unavailable') return false;
    if (!['idle', 'latest', 'error'].includes(state.phase)) return false;
    const s = opts.getSettings() || {};
    if (s.autoCheckUpdates === false) return false;
    if (Date.now() - lastTry < FOCUS_GAP_MS) return false;
    check(false);
    return true;
  }

  return { start, check, poke, download, install, getState: () => state };
}

module.exports = { createUpdates, CHECK_DELAY_MS, CHECK_EVERY_MS, FOCUS_GAP_MS };
