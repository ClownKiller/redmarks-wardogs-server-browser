'use strict';
/*
 * RedMarks Wardogs Server Browser - saved data
 *
 * Favourites and settings live in the app's own folder:
 *   %APPDATA%\RedMarks Wardogs Server Browser\
 * Nothing is written anywhere near the game's files.
 */

const fs = require('fs');
const path = require('path');

const MAX_FAVOURITES = 40; // favourites are read from the one server list, so this is just for tidiness

/*
 * How often the app may refresh, in minutes. The server data itself is
 * rebuilt once a minute at the source, and its owner asks apps not to poll
 * faster than that, so 1.5 minutes is the quickest offered. Repeat checks are
 * cheap: the app sends the "nothing changed since last time" header, and the
 * source replies with no data at all when the list is unchanged.
 */
const REFRESH_CHOICES = [1.5, 3, 5, 10, 15];

/** How many background pictures ship in src/renderer/backgrounds. */
const BACKGROUND_COUNT = 5;

const DEFAULT_SETTINGS = {
  homeRegion: '',          // '' = not chosen yet
  refreshMinutes: 5,       // see REFRESH_CHOICES - never faster than the source updates
  hidePassworded: false,
  onlyWithSpace: false,
  hideEmpty: false,
  launchGame: true,        // Join button also starts WARDOGS through Steam
  autoCheckUpdates: true,  // look for a new version every few hours
  homeRegionOnly: true,    // open the server lists on the home region instead of every region
  background: 1,           // which game picture sits behind the app (1 to BACKGROUND_COUNT)
  // Squad presence (all off until the user sets it up)
  squadName: '',           // the name shown to squad mates
  squadApiUrl: '',         // address of squad.php on the user's own website
  squadCode: '',           // which squad on that website
  squadKey: '',            // shared key, works like a password
  squadWebhook: '',        // Discord webhook link
  squadApiOn: false,
  squadDiscordOn: false,
  squadAnnounce: true,     // announce automatically when Join is pressed
};

class JsonFile {
  constructor(file, fallback) {
    this.file = file;
    this.fallback = fallback;
  }

  read() {
    try {
      return JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch (err) {
      return structuredClone(this.fallback);
    }
  }

  write(value) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
    fs.renameSync(tmp, this.file); // swap in whole, so a crash never leaves half a file
  }
}

class Store {
  constructor(dir) {
    this.favFile = new JsonFile(path.join(dir, 'favourites.json'), []);
    this.setFile = new JsonFile(path.join(dir, 'settings.json'), DEFAULT_SETTINGS);
  }

  // ----- favourites -----

  listFavourites() {
    const list = this.favFile.read();
    return Array.isArray(list) ? list.filter((f) => f && typeof f.key === 'string') : [];
  }

  /*
   * Since 1.1.0 a favourite's key is the server's join code, which stays the
   * same across restarts. Favourites saved by 1.0.x used a different key
   * (it contains "|"); the screen tries to upgrade those with replaceFavourite().
   */
  addFavourite({ key, name, region, official }) {
    if (typeof key !== 'string' || !key || key.length > 200) throw new Error('That server has no usable key.');
    const list = this.listFavourites();
    if (list.some((f) => f.key === key)) return list;
    if (list.length >= MAX_FAVOURITES) {
      throw new Error(`You can keep up to ${MAX_FAVOURITES} favourites. Remove one to add another.`);
    }
    list.push({
      key,
      name: String(name || '').slice(0, 120),
      region: String(region || '').slice(0, 40),
      official: Boolean(official),
      addedAt: Date.now(),
    });
    this.favFile.write(list);
    return list;
  }

  removeFavourite(key) {
    const list = this.listFavourites().filter((f) => f.key !== key);
    this.favFile.write(list);
    return list;
  }

  /** Swap an old-style favourite for its join-code version, keeping its place. */
  replaceFavourite(oldKey, { key, name, region, official }) {
    if (typeof key !== 'string' || !key || key.length > 200) throw new Error('That server has no usable key.');
    const list = this.listFavourites();
    const i = list.findIndex((f) => f.key === oldKey);
    if (i < 0) return list;
    if (list.some((f) => f.key === key)) list.splice(i, 1); // already saved under its code
    else {
      list[i] = {
        key,
        name: String(name || list[i].name || '').slice(0, 120),
        region: String(region || list[i].region || '').slice(0, 40),
        official: Boolean(official),
        addedAt: list[i].addedAt || Date.now(),
      };
    }
    this.favFile.write(list);
    return list;
  }

  /** Keep the saved name current, so offline favourites still show a name. */
  touchFavourite(key, name, region) {
    const list = this.listFavourites();
    const fav = list.find((f) => f.key === key);
    if (!fav) return;
    const n = String(name || '').slice(0, 120);
    const r = String(region || '').slice(0, 40);
    if ((n && fav.name !== n) || (r && fav.region !== r)) {
      if (n) fav.name = n;
      if (r) fav.region = r;
      this.favFile.write(list);
    }
  }

  // ----- settings -----

  getSettings() {
    const s = { ...DEFAULT_SETTINGS, ...this.setFile.read() };
    s.refreshMinutes = REFRESH_CHOICES.includes(Number(s.refreshMinutes)) ? Number(s.refreshMinutes) : 5;
    s.homeRegion = typeof s.homeRegion === 'string' ? s.homeRegion.slice(0, 40) : '';
    s.hidePassworded = Boolean(s.hidePassworded);
    s.onlyWithSpace = Boolean(s.onlyWithSpace);
    s.hideEmpty = Boolean(s.hideEmpty);
    s.launchGame = Boolean(s.launchGame);
    s.autoCheckUpdates = Boolean(s.autoCheckUpdates);
    s.homeRegionOnly = Boolean(s.homeRegionOnly);
    s.background = Number.isInteger(Number(s.background)) && Number(s.background) >= 1 && Number(s.background) <= BACKGROUND_COUNT ? Number(s.background) : 1;
    for (const k of ['squadName', 'squadApiUrl', 'squadCode', 'squadKey', 'squadWebhook']) {
      s[k] = typeof s[k] === 'string' ? s[k].slice(0, 300) : '';
    }
    s.squadApiOn = Boolean(s.squadApiOn);
    s.squadDiscordOn = Boolean(s.squadDiscordOn);
    s.squadAnnounce = Boolean(s.squadAnnounce);
    return s;
  }

  saveSettings(patch) {
    const next = { ...this.getSettings() };
    for (const k of Object.keys(DEFAULT_SETTINGS)) {
      if (patch && Object.prototype.hasOwnProperty.call(patch, k)) next[k] = patch[k];
    }
    this.setFile.write(next);
    return this.getSettings();
  }
}

module.exports = { Store, MAX_FAVOURITES, DEFAULT_SETTINGS, REFRESH_CHOICES, BACKGROUND_COUNT };
