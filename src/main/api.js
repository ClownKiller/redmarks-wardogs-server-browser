'use strict';
/*
 * RedMarks Wardogs Server Browser - API client
 *
 * This is the ONLY place the app asks the internet for server data.
 * Source: the free public Wardog Servers API (https://wardogservers.com/devs,
 * contract: https://api.wardogservers.com/openapi.json). It never contacts
 * the game, Bulkhead, or Steam.
 *
 * How this file follows the API owner's guidance:
 *   - "fetch /v1/snapshot once and filter locally"   -> getSnapshot()
 *   - "poll with If-None-Match, 304 = unchanged"     -> ETags are kept per URL
 *   - "do not poll faster than meta.refreshSeconds"  -> every answer is cached
 *                                                        for at least 60 s
 *   - be gentle                                      -> at most 20 requests a
 *                                                        minute, 1 s apart, and a
 *                                                        pause on HTTP 429
 *   - "credit Wardog Servers with a link"            -> shown in the status bar
 */

const BASE_URL = 'https://api.wardogservers.com';
const MAX_PER_MINUTE = 20;
const MIN_GAP_MS = 1000;
const TIMEOUT_MS = 20000;

// How long each kind of answer is kept before asking again (milliseconds).
const TTL = {
  snapshot: 60 * 1000,
  server: 60 * 1000,
  serverHistory: 5 * 60 * 1000,
  series: 5 * 60 * 1000,
  lookup: 5 * 60 * 1000,
};

const SERVER_WINDOWS = ['24h', '7d', '30d', '90d'];
const SERIES_WINDOWS = ['24h', '7d', '30d', '90d', '1y'];
const SERIES_GROUPS = ['total', 'type', 'region'];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status || 0;
  }
}

/**
 * Join codes: official servers use digits (leading zeros matter),
 * community servers use a UUID like 4f263f2b-c918-4edc-9797-d05e2469fbf3.
 * Returns the tidied code, or '' if it can't be a join code.
 */
function cleanCode(code) {
  const s = String(code == null ? '' : code).trim().replace(/\s+/g, '');
  const hex = s.replace(/-/g, '');
  if (/^[0-9a-fA-F]{32}$/.test(hex) && /[a-fA-F-]/.test(s)) {
    const h = hex.toLowerCase();
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  const digits = s.replace(/[\s-]/g, '');
  return /^[0-9]{1,64}$/.test(digits) ? digits : '';
}

function isJoinCode(code) {
  return typeof code === 'string' && (/^[0-9]{1,64}$/.test(code) || UUID_RE.test(code));
}

/** "Bakurani_KOTH_01" -> "King of the Hill"; unknown names are tidied, not guessed. */
function modeLabel(mode) {
  const raw = (mode && (mode.experience || mode.gameMode)) || '';
  if (!raw) return '';
  if (/koth/i.test(raw)) return 'King of the Hill';
  const parts = String(raw).split('+')[0].split('_').filter((p) => p && !/^\d+$/.test(p));
  if (parts.length > 1) parts.shift(); // first part is usually the map name
  return parts.join(' ') || String(raw);
}

const int = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
const text = (v, max = 120) => (typeof v === 'string' ? v.slice(0, max) : '');

/*
 * Working out which rules a server runs.
 *
 * The game tags a server by sticking extras on the end of its mode name with
 * a "+", for example:
 *     Bakurani_KOTH_02+LimitedGear                 (an official Limited server)
 *     Madrid_KOTH_01+KOTH_InfantryOnly+KOTH_LimitedGear  (a community one)
 *
 * The same rule is spelled differently on official and community servers
 * (LimitedGear vs KOTH_LimitedGear), so we match on the meaningful word
 * rather than the whole tag.
 *
 * We work these out ourselves instead of using the API's own tidy list,
 * because that list only knows standard, hardcore and infantry-only: a
 * Limited server comes back labelled "standard", and a server that is both
 * Infantry Only and Limited loses the Limited part altogether.
 *
 * Anything we don't recognise is still shown, tidied up, so a mode added to
 * the game in future appears by itself without the app needing an update.
 */
// Only tags confirmed in the live server list (14 December 2026) are named
// here. Anything else is still shown, via the fallback below, so nothing is
// guessed and nothing is hidden.
const KNOWN_RULES = [
  { id: 'limited', match: /limitedgear/i, label: 'Limited' },
  { id: 'infantry-only', match: /infantryonly/i, label: 'Infantry only' },
  { id: 'hardcore', match: /hardcore/i, label: 'Hardcore' },
];

/** "KOTH_LimitedGear" -> "Limited"; "KOTH_SomethingNew" -> "Something New". */
function tidyTag(tag) {
  const raw = String(tag || '').replace(/^(KOTH|GM|TDM)[_-]/i, '').replace(/[_-]+/g, ' ').trim();
  if (!raw) return '';
  // "SomethingNew" -> "Something New"
  return raw.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

/**
 * Returns { ids, labels } for one server's extra rules.
 * ids are for filtering, labels are the badges shown on screen.
 */
function readRules(mode) {
  const tags = Array.isArray(mode && mode.modifiers) ? mode.modifiers : [];
  const ids = [];
  const labels = [];
  for (const tag of tags) {
    const known = KNOWN_RULES.find((r) => r.match.test(String(tag)));
    if (known) {
      if (!ids.includes(known.id)) { ids.push(known.id); labels.push(known.label); }
      continue;
    }
    const tidy = tidyTag(tag);
    if (tidy && !labels.includes(tidy)) { ids.push(`other:${tidy.toLowerCase()}`); labels.push(tidy); }
  }
  if (!ids.length) { ids.push('standard'); }
  return { ids, labels: labels.map((l) => text(l, 30)) };
}

/** One server, reduced to exactly what the screen uses. */
function slim(s) {
  const code = isJoinCode(s && s.serverId) ? s.serverId : null;
  const rules = readRules(s && s.mode);
  const q = (s && s.queue) || null;
  return {
    id: text(s && s.id, 64),
    code,
    name: text(s && s.name) || text(s && s.nativeName) || (code ? `Server ${code.slice(0, 8)}` : 'Unnamed server'),
    type: s && s.type === 'official' ? 'official' : 'community',
    region: text(s && s.region, 40),
    players: int(s && s.players),
    max: int(s && s.maxPlayers),
    locked: Boolean(s && s.passwordProtected),
    number: int(s && s.serverNumber),
    map: text(s && s.map && (s.map.variant || s.map.base), 60) || null,
    mode: text(modeLabel(s && s.mode), 60),
    rulesets: rules.ids,
    ruleLabels: rules.labels,
    // When the collector last actually saw this server. Busy regions are listed
    // in batches, so a row can be older than the rest of the list.
    seenAt: text(s && s.observedAt, 40) || null,
    // People waiting to get into a full server, when it was checked recently.
    // waiting is null when the queue itself is full: that means "we couldn't
    // tell how many", never "nobody". Keep it null so the screen says so.
    queue: q ? {
      waiting: q.waiting == null || !Number.isFinite(Number(q.waiting)) ? null : Math.max(0, Math.round(Number(q.waiting))),
      full: Boolean(q.full),
      at: text(q.checkedAt, 40) || null,
    } : null,
  };
}

/*
 * Weather and time of day.
 *
 * The game names each map's sky as one word, time of day then weather:
 *     DayLateRain  =  Day + Late + Rain
 * The names below are every value seen across about 1,900 map changes on 13
 * servers (all regions, official and community) on 14 December 2026:
 *     DayClear, DayLateRain, DayLateGray, DayLateClear, DayEarlyClear,
 *     DayEarlyFog, DayLateGrayFog, DayEndClear
 * sowd.gg also shows DayStartClear. There is only one rain setting.
 *
 * A name we haven't seen is split into words and shown as it is, so a new
 * sky (night, storms...) appears without the app needing an update.
 */
const TIME_WORDS = {
  Start: 'Dawn',
  Early: 'Morning',
  Late: 'Afternoon',
  End: 'Dusk',
};
const WEATHER = [
  // Checked in order: GrayFog must be tested before Gray and Fog.
  { word: 'GrayFog', label: 'Overcast and fog', icon: 'mist' },
  { word: 'Rain', label: 'Rain', icon: 'cloud-rain' },
  { word: 'Fog', label: 'Fog', icon: 'cloud-fog' },
  { word: 'Gray', label: 'Overcast', icon: 'cloud' },
  { word: 'Clear', label: 'Clear', icon: 'sun' },
];

/** "DayLateRain" -> { weather: 'Rain', time: 'Afternoon', icon: 'cloud-rain', raw } */
function readSky(raw) {
  const sky = String(raw || '').trim();
  if (!sky || !/^[A-Za-z0-9]{1,60}$/.test(sky)) return null;

  let rest = sky;
  let time = '';
  if (/^Day/.test(rest)) {
    rest = rest.slice(3);
    const t = Object.keys(TIME_WORDS).find((w) => rest.startsWith(w));
    if (t) { time = TIME_WORDS[t]; rest = rest.slice(t.length); } else { time = 'Midday'; }
  }
  const known = WEATHER.find((w) => rest === w.word);
  if (known && time) return { weather: known.label, time, icon: known.icon, raw: sky };

  // Something new: show the game's own words, split up, with a neutral icon.
  const words = sky.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
  return { weather: words, time: '', icon: 'cloud-question', raw: sky };
}

/** The type prefix the game puts on attributes: "str:DayClear" -> "DayClear". */
function attr(attributes, name) {
  const v = attributes && typeof attributes[name] === 'string' ? attributes[name] : '';
  const i = v.indexOf(':');
  return i >= 0 ? v.slice(i + 1) : v;
}

/**
 * When the current match started, from MatchStartUTC. The game stores it as
 * .NET "ticks": tenths of a microsecond since 1 January in year 1. That
 * number is too big for ordinary JavaScript numbers, so BigInt is used.
 * -1 means unknown.
 */
const TICKS_AT_1970 = 621355968000000000n;
function readMatchStart(attributes) {
  const raw = attr(attributes, 'MatchStartUTC');
  if (!/^\d{1,20}$/.test(raw)) return null;
  const ticks = BigInt(raw);
  if (ticks <= TICKS_AT_1970) return null;
  const ms = Number((ticks - TICKS_AT_1970) / 10000n);
  // Ignore nonsense: more than a day in the future, or before WARDOGS existed.
  if (ms > Date.now() + 86400000 || ms < Date.UTC(2026, 0, 1)) return null;
  return ms;
}

function slimDetail(s) {
  const base = slim(s);
  const attributes = (s && s.attributes) || {};
  base.sky = readSky(attr(attributes, 'Sky'));
  base.matchStart = readMatchStart(attributes);
  const lvl = (s && s.level) || {};
  const cash = (s && s.cash) || {};
  const numOrNull = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
  base.level = { min: numOrNull(lvl.min), max: numOrNull(lvl.max) };
  base.cash = { min: numOrNull(cash.min), max: numOrNull(cash.max) };
  base.build = text(s && s.build && s.build.changelist, 30) || null;
  return base;
}

class WardogsApi {
  /**
   * @param {object} opts
   * @param {Function} opts.fetchImpl  fetch-compatible function (Electron's net.fetch in the app)
   * @param {string}   opts.userAgent  identifies this app to the API owner
   * @param {Function} [opts.now]      clock, swappable for tests
   * @param {Function} [opts.sleep]    delay, swappable for tests
   */
  constructor({ fetchImpl, userAgent, now, sleep }) {
    this.fetchImpl = fetchImpl;
    this.userAgent = userAgent;
    this.now = now || (() => Date.now());
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.cache = new Map();     // url -> { value, etag, expires, fetchedAt, meta }
    this.inFlight = new Map();  // url -> Promise
    this.sentAt = [];
    this.pausedUntil = 0;
    this.chain = Promise.resolve();
  }

  // ---------- public ----------

  /** Every server right now: { data: { servers, stale, sourceTime }, fetchedAt, cached } */
  async getSnapshot() {
    const r = await this._get('/v1/snapshot', {}, TTL.snapshot, (body) => ({
      servers: (Array.isArray(body && body.data) ? body.data : []).map(slim),
      stale: Boolean(body && body.meta && body.meta.stale),
      // False when a busy region held more servers than the game hands over at
      // once, so some may be missing from this list.
      complete: body && body.meta && body.meta.complete === false ? false : true,
      partial: Array.isArray(body && body.meta && body.meta.partial) ? body.meta.partial.map((p) => text(p, 60)) : [],
      // How often the source itself refreshes, in seconds. Polling faster than
      // this cannot return anything new.
      refreshSeconds: Number.isFinite(Number(body && body.meta && body.meta.refreshSeconds)) ? Number(body.meta.refreshSeconds) : null,
      sourceTime: text(body && body.meta && body.meta.fetchedAt, 40) || null,
    }));
    return r;
  }

  /** Live detail for one server by join code (404 when it's not online). */
  getServer(code) {
    const c = cleanCode(code);
    if (!isJoinCode(c)) return Promise.reject(new ApiError('That doesn\'t look like a WARDOGS join code.'));
    return this._get(`/v1/servers/${encodeURIComponent(c)}`, {}, TTL.server, (body) => slimDetail(body && body.data));
  }

  /** Player history, uptime and maps for one server by join code. */
  getServerHistory(code, window) {
    const c = cleanCode(code);
    if (!isJoinCode(c)) return Promise.reject(new ApiError('That doesn\'t look like a WARDOGS join code.'));
    const w = SERVER_WINDOWS.includes(window) ? window : '24h';
    return this._get(`/v1/history/servers/${encodeURIComponent(c)}`, { window: w }, TTL.serverHistory, (body) => {
      const d = (body && body.data) || {};
      const arr = (a) => (Array.isArray(a) ? a : []);
      const srv = d.server || {};
      return {
        server: {
          code: isJoinCode(srv.serverId) ? srv.serverId : c,
          name: text(srv.name),
          type: srv.type === 'official' ? 'official' : 'community',
          region: text(srv.region, 40),
          firstSeen: text(srv.firstSeen, 40) || null,
          lastSeen: text(srv.lastSeen, 40) || null,
          live: Boolean(srv.live),
        },
        t: arr(d.t), players: arr(d.players), peak: arr(d.peak),
        capacity: arr(d.capacity), online: arr(d.online), map: arr(d.map),
      };
    });
  }

  /** Player totals over time, grouped by type (official/community) or region. */
  getSeries(group, window) {
    const g = SERIES_GROUPS.includes(group) ? group : 'total';
    const w = SERIES_WINDOWS.includes(window) ? window : '24h';
    return this._get('/v1/history/players', { window: w, group: g }, TTL.series, (body) => {
      const d = (body && body.data) || {};
      return { t: Array.isArray(d.t) ? d.t : [], series: d.series && typeof d.series === 'object' ? d.series : {} };
    });
  }

  /** Find a server that may be offline right now, by join code. */
  findServer(code) {
    const c = cleanCode(code);
    if (!isJoinCode(c)) return Promise.reject(new ApiError('That doesn\'t look like a WARDOGS join code.'));
    return this._get('/v1/history/servers', { q: c, limit: 1 }, TTL.lookup, (body) => {
      const hit = Array.isArray(body && body.data) ? body.data[0] : null;
      if (!hit || !isJoinCode(hit.serverId)) return null;
      return {
        code: hit.serverId, name: text(hit.name), region: text(hit.region, 40),
        type: hit.type === 'official' ? 'official' : 'community',
      };
    });
  }

  // ---------- internals ----------

  _url(path, params) {
    const u = new URL(path, BASE_URL);
    for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
    return u.toString();
  }

  _get(path, params, ttl, shape) {
    const url = this._url(path, params);
    const hit = this.cache.get(url);
    if (hit && hit.expires > this.now()) {
      return Promise.resolve({ data: hit.value, fetchedAt: hit.fetchedAt, cached: true });
    }
    if (this.inFlight.has(url)) return this.inFlight.get(url);
    const job = this.chain.then(() => this._fetchNow(url, ttl, shape));
    this.chain = job.catch(() => {});
    const shared = job.finally(() => this.inFlight.delete(url));
    this.inFlight.set(url, shared);
    return shared;
  }

  async _waitForSlot() {
    for (;;) {
      const t = this.now();
      if (this.pausedUntil > t) { await this.sleep(this.pausedUntil - t); continue; }
      this.sentAt = this.sentAt.filter((s) => t - s < 60000);
      const last = this.sentAt[this.sentAt.length - 1] || 0;
      if (t - last < MIN_GAP_MS) { await this.sleep(MIN_GAP_MS - (t - last)); continue; }
      if (this.sentAt.length >= MAX_PER_MINUTE) { await this.sleep(60000 - (t - this.sentAt[0]) + 50); continue; }
      this.sentAt.push(t);
      return;
    }
  }

  async _fetchNow(url, ttl, shape) {
    const hit = this.cache.get(url);
    if (hit && hit.expires > this.now()) return { data: hit.value, fetchedAt: hit.fetchedAt, cached: true };

    await this._waitForSlot();

    const headers = { Accept: 'application/json', 'User-Agent': this.userAgent };
    if (hit && hit.etag) headers['If-None-Match'] = hit.etag;

    let res;
    try {
      res = await this.fetchImpl(url, { method: 'GET', headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (err) {
      throw new ApiError('Couldn\'t reach wardogservers.com. Check your internet connection.');
    }
    const header = (h) => (res.headers && res.headers.get ? res.headers.get(h) : null);

    if (res.status === 304 && hit) {
      // Unchanged since last time: keep what we have.
      hit.expires = this.now() + ttl;
      hit.fetchedAt = this.now();
      return { data: hit.value, fetchedAt: hit.fetchedAt, cached: true };
    }
    if (res.status === 429) {
      const wait = retryAfterMs(header('Retry-After'));
      this.pausedUntil = this.now() + wait;
      throw new ApiError(`The server list asked us to slow down. Trying again in ${Math.ceil(wait / 1000)} s.`, 429);
    }
    if (res.status === 404) throw new ApiError('Not found. The server may be offline, or the join code is wrong.', 404);
    if (res.status === 503) throw new ApiError('The server list is updating right now. Try again in a minute.', 503);
    if (!res.ok) throw new ApiError(`The server list returned an error (${res.status}). Try again in a few minutes.`, res.status);

    let body;
    try {
      body = await res.json();
    } catch (err) {
      throw new ApiError('The server list sent something unexpected. Try again in a few minutes.');
    }

    const value = shape ? shape(body) : body;
    const fetchedAt = this.now();
    this.cache.set(url, { value, etag: header('ETag') || null, expires: fetchedAt + ttl, fetchedAt });
    return { data: value, fetchedAt, cached: false };
  }
}

/** Retry-After can be seconds or a date. Default 60 s, 5 s minimum, 10 min maximum. */
function retryAfterMs(value) {
  let ms = 60000;
  if (value != null && value !== '') {
    const secs = Number(value);
    if (Number.isFinite(secs)) ms = secs * 1000;
    else {
      const when = Date.parse(value);
      if (Number.isFinite(when)) ms = when - Date.now();
    }
  }
  return Math.min(Math.max(ms, 5000), 10 * 60 * 1000);
}

module.exports = {
  WardogsApi, ApiError, cleanCode, isJoinCode, modeLabel, readRules, tidyTag, readSky, readMatchStart, slim, slimDetail, retryAfterMs, TTL, MAX_PER_MINUTE, BASE_URL,
};
