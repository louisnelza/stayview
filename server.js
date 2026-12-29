const http = require("http");
const fs = require("fs");
const path = require("path");
const { parseIcal, localYmd, parseYmd, isValidYmd, nightsBetween, datesInRange, takenNights, fmtFull, SOURCE_LABELS } = require("./js/shared.js");
const { KnownUidStore } = require("./booking-diff.js");
const { BookingHistory, HistoryFileError } = require("./history.js");
const { parseSummaryRange, summariseProperty } = require("./summary.js");
const { fetchUrl } = require("./fetch-url.js");
const { BookingsFileError, readBookingsFile, writeBookingsFile } = require("./bookings-file.js");
const { AlertQueue, turnaroundReminder } = require("./alerts.js");
const { telegramSettings, sendTelegram, testTelegram } = require("./telegram.js");
const { MAX_NIGHTS, RateLimiter, RequestError, parseBookingRequest, readBody, requireJson } = require("./booking-request.js");

// ── Config loading ───────────────────────────────────────────
// Two config formats are supported intentionally:
//
//   .env         → developers, Raspberry Pi, Render/Railway
//                  standard Node.js convention, supported natively
//                  by all cloud platforms as environment variables
//
//   config.txt   → non-technical users running the packaged executable
//                  (.exe / mac / linux binary built with pkg)
//                  visible in File Explorer/Finder, editable in Notepad
//                  NEVER committed to git (listed in .gitignore)
//
// Both use the same KEY=VALUE format. config.txt takes priority for
// iCal URLs only if at least one URL is set — otherwise falls through
// to .env so a blank config.txt doesn't override real credentials.
function loadConfig() {
  const fs = require("fs");
  const path = require("path");

  // Determine base directory — works both for Node and pkg executables
  const baseDir = process.pkg
    ? path.dirname(process.execPath)
    : __dirname;

  // Try config.txt first (non-technical users)
  const configPath = path.join(baseDir, "config.txt");
  if (fs.existsSync(configPath)) {
    const configVars = {};
    fs.readFileSync(configPath, "utf8")
      .replace(/\r/g, "")
      .split("\n")
      .forEach(line => {
        line = line.trim();
        if (!line || line.startsWith("#")) return;
        const [key, ...val] = line.split("=");
        if (key && val.length) configVars[key.trim()] = val.join("=").trim();
      });
    // Only use config.txt for iCal if at least one URL is actually set
    // Otherwise fall through to .env so a blank config.txt doesn't override real credentials
    // Only use config.txt as the iCal source if at least one iCal URL has a value
    // This prevents an empty config.txt template from blocking .env credentials
    const hasIcalInConfig = Object.entries(configVars).some(([k, v]) =>
      v && (k.startsWith("ICAL_") || k.match(/^PROPERTY_\d+_(AIRBNB|BOOKING|LEKKESLAAP)$/))
    );
    if (hasIcalInConfig) {
      Object.assign(process.env, configVars);
      return;
    }
    // No iCal URLs in config.txt — apply non-iCal settings only, let .env handle credentials
    Object.entries(configVars).forEach(([k, v]) => {
      if (!k.startsWith("ICAL_") && !k.match(/^PROPERTY_\d+_(AIRBNB|BOOKING|LEKKESLAAP)$/)) {
        process.env[k] = v;
      }
    });
  }

  // Load .env for iCal credentials (developers / Pi with real data)
  // .replace(/\r/g, '') strips Windows CRLF line endings
  const envPath = path.join(__dirname, ".env");
  if (fs.existsSync(envPath)) {
    fs.readFileSync(envPath, "utf8")
      .replace(/\r/g, "")
      .split("\n")
      .forEach(line => {
        line = line.trim();
        if (!line || line.startsWith("#")) return;
        const [key, ...val] = line.split("=");
        if (key && val.length) process.env[key.trim()] = val.join("=").trim();
      });
  }
}

// Days between a checkout and the next check-in within which the dashboard
// reminds the host to check the unit before the arrival. 0 turns these
// reminders off. Blank or invalid values fall back to the default.
const DEFAULT_TURNAROUND_GAP_DAYS = 3;
const MAX_TURNAROUND_GAP_DAYS = 30;
const warnedGapKeys = new Set();
function turnaroundGapDays(key) {
  const raw = (process.env[key] || "").trim();
  if (raw === "") return DEFAULT_TURNAROUND_GAP_DAYS;
  if (/^\d+$/.test(raw) && +raw <= MAX_TURNAROUND_GAP_DAYS) return +raw;
  if (!warnedGapKeys.has(key)) {
    warnedGapKeys.add(key);
    console.warn(`[config] ${key}=${raw} is not a whole number from 0 to ${MAX_TURNAROUND_GAP_DAYS}; using ${DEFAULT_TURNAROUND_GAP_DAYS}`);
  }
  return DEFAULT_TURNAROUND_GAP_DAYS;
}

// How often the server re-reads the feeds. 0 = disabled.
const DEFAULT_POLL_MINUTES = 120;
function getPollIntervalMs() {
  const raw = process.env.POLL_INTERVAL_MINUTES;
  const minutes = raw !== undefined ? parseInt(raw) : DEFAULT_POLL_MINUTES;
  return minutes > 0 ? minutes * 60 * 1000 : 0;
}

// Returns array of property objects from config.
// Supports both legacy single-property format (ICAL_AIRBNB etc.)
// and new multi-property format (PROPERTY_1_NAME, PROPERTY_1_AIRBNB etc.)
function getProperties() {
  loadConfig();
  const properties = [];

  // Detect numbered properties: PROPERTY_1_NAME, PROPERTY_2_NAME ...
  let i = 1;
  while (true) {
    const prefix = `PROPERTY_${i}_`;
    const name        = process.env[`${prefix}NAME`];
    const airbnb      = process.env[`${prefix}AIRBNB`]      || null;
    const booking     = process.env[`${prefix}BOOKING`]     || null;
    const lekkeslaap  = process.env[`${prefix}LEKKESLAAP`]  || null;
    // Stop scanning if no name AND no URLs found for this number
    if (!name && !airbnb && !booking && !lekkeslaap) break;
    // Only add the property if it has at least one iCal URL configured
    // This prevents a config.txt with PROPERTY_1_NAME but no URLs from
    // blocking the legacy .env fallback
    if (airbnb || booking || lekkeslaap) {
      properties.push({
        id:          i,
        name:        name        || `Property ${i}`,
        description: process.env[`${prefix}DESCRIPTION`]   || "",
        location:    process.env[`${prefix}LOCATION`]      || "",
        nightlyRate: parseFloat(process.env[`${prefix}NIGHTLY_RATE`] || "0"),
        currency:    process.env[`${prefix}CURRENCY`]      || "ZAR",
        minNights:   parseInt(process.env[`${prefix}MIN_NIGHTS`]     || "1"),
        maxGuests:   parseInt(process.env[`${prefix}MAX_GUESTS`]     || "10"),
        photoUrl:    process.env[`${prefix}PHOTO_URL`]     || "",
        turnaroundGapDays: turnaroundGapDays(`${prefix}TURNAROUND_GAP_DAYS`),
        sources: { airbnb, booking, lekkeslaap },
      });
    }
    i++;
  }

  // Fall back to legacy single-property config
  // Reads ALL ICAL_* keys dynamically so unknown platforms (e.g. ICAL_SLAAPSTAD) work too
  if (properties.length === 0) {
    const sources = {};
    Object.entries(process.env).forEach(([k, v]) => {
      if (k.startsWith('ICAL_') && v) {
        const platform = k.replace('ICAL_', '').toLowerCase();
        sources[platform] = v;
      }
    });
    if (Object.keys(sources).length > 0) {
      properties.push({
        id:          1,
        name:        process.env.PROPERTY_NAME        || "My Property",
        description: process.env.PROPERTY_DESCRIPTION || "",
        location:    process.env.PROPERTY_LOCATION    || "",
        nightlyRate: parseFloat(process.env.NIGHTLY_RATE || "0"),
        currency:    process.env.CURRENCY             || "ZAR",
        minNights:   parseInt(process.env.MIN_NIGHTS  || "1"),
        maxGuests:   parseInt(process.env.MAX_GUESTS  || "10"),
        photoUrl:    process.env.PROPERTY_PHOTO_URL   || "",
        turnaroundGapDays: turnaroundGapDays("TURNAROUND_GAP_DAYS"),
        sources,
      });
    }
  }
  return properties;
}

// Legacy helper — returns sources for first property (backwards compat)
function getSources() {
  const props = getProperties();
  return props.length > 0 ? props[0].sources : { airbnb: null, booking: null, lekkeslaap: null };
}

// ── Server-side polling state ────────────────────────────────
// The server polls iCal feeds independently of the browser tab.
// Per-source cache: only updates when a source succeeds.
// Failed sources serve last known good data instead of an error.
// Cache is persisted to disk so it survives server restarts.
let serverSourceCache   = {};     // { "1:airbnb": { result, fetchedAt } }
let serverSourceErrors  = {};     // { "1:airbnb": message } — sources whose last fetch failed
let serverPollTimer     = null;   // setInterval handle

function getCachePath() {
  const baseDir = process.pkg ? path.dirname(process.execPath) : __dirname;
  return path.join(baseDir, "ical-cache.json");
}

function loadDiskCache() {
  try {
    const cachePath = getCachePath();
    if (!fs.existsSync(cachePath)) return;
    const raw = JSON.parse(fs.readFileSync(cachePath, "utf8"));
    // Restore cache entries — convert fetchedAt strings back to Date objects
    Object.entries(raw).forEach(([key, entry]) => {
      serverSourceCache[key] = {
        result: entry.result,
        fetchedAt: new Date(entry.fetchedAt),
      };
    });
    const count = Object.keys(serverSourceCache).length;
    console.log(`[cache] Loaded ${count} cached source${count !== 1 ? 's' : ''} from disk`);
  } catch(e) {
    console.warn('[cache] Could not load disk cache:', e.message);
  }
}

function saveDiskCache() {
  try {
    const serializable = {};
    Object.entries(serverSourceCache).forEach(([key, entry]) => {
      serializable[key] = {
        result: entry.result,
        fetchedAt: entry.fetchedAt.toISOString(),
      };
    });
    fs.writeFileSync(getCachePath(), JSON.stringify(serializable, null, 2));
  } catch(e) {
    console.warn('[cache] Could not save disk cache:', e.message);
  }
}

// One result per source: the last good copy, marked stale if the latest fetch
// failed, or an error if the source has never been read successfully.
function buildCachedResults() {
  const results = Object.entries(serverSourceCache).map(([key, { result, fetchedAt }]) => (
    serverSourceErrors[key]
      ? { ...result, stale: true, staleReason: serverSourceErrors[key], fetchedAt }
      : result
  ));
  for (const property of getProperties()) {
    for (const [name, url] of Object.entries(property.sources)) {
      const key = `${property.id}:${name}`;
      if (!url || serverSourceCache[key] || !serverSourceErrors[key]) continue;
      results.push({ name, propertyId: property.id, success: false, data: "", error: serverSourceErrors[key] });
    }
  }
  return results;
}

// When a calendar was last read successfully, or null. A failed attempt
// doesn't count, so the dashboard can't say "just now" when nothing was read.
function lastSuccessfulFetch() {
  const times = Object.values(serverSourceCache).map(entry => entry.fetchedAt.getTime());
  return times.length ? new Date(Math.max(...times)) : null;
}

// Load cache from disk on startup
loadDiskCache();

// ── New booking detection ────────────────────────────────────
// Every fresh (non-stale) fetch is diffed against known-uids.json.
const knownUids = new KnownUidStore(path.join(getBaseDir(), "known-uids.json"));

// Every stay and block seen is kept in bookings-history.json (#86).
const bookingHistory = new BookingHistory(path.join(getBaseDir(), "bookings-history.json"));

// New booking alerts, sent through Telegram if it is set up (#54)
const alerts = new AlertQueue(path.join(getBaseDir(), "pending-alerts.json"), () => {
  const settings = telegramSettings();
  return settings.chatId ? text => sendTelegram(settings, text) : null;
});

function sendAlerts(property, source, bookings) {
  alerts.add(source, bookings, getProperties().length > 1 ? property.name : null);
  alerts.flush();
}

// Same-day turnarounds are announced the day before (#62). Works from the
// cached calendars, so it never contacts the platforms.
const REMINDER_CHECK_MS = 10 * 60 * 1000;
let reminderTimer = null;

function sendTurnaroundReminders() {
  if (!telegramSettings().chatId) return;
  try {
    const properties = getProperties();
    let direct = [];
    try {
      direct = readBookingsFile(getBookingsPath());   // not loadBookings, which logs a problem every time
    } catch(e) {
      if (!(e instanceof BookingsFileError)) throw e;   // the calendars still count
    }
    const reminders = properties.map((property, i) => {
      const bookings = directStays(property, i === 0, direct);
      for (const [platform, url] of Object.entries(property.sources)) {
        const cached = url && serverSourceCache[`${property.id}:${platform}`];
        if (cached) bookings.push(...parseIcal(cached.result.data, platform, property.id));
      }
      return turnaroundReminder(property.id, bookings, properties.length > 1 ? property.name : null);
    }).filter(Boolean);
    // Only for something new: flushing every time would cut short the wait between retries
    if (alerts.setReminders(reminders)) alerts.flush();
  } catch(e) {
    console.warn("[alerts] Could not check for turnarounds:", e.message);
  }
}

// Direct bookings belong to the first property unless they say otherwise
function directBookingsOf(property, isFirst, bookings) {
  return bookings.filter(b => (b.propertyId ? b.propertyId === property.id : isFirst));
}

function directStays(property, isFirst, direct) {
  return directBookingsOf(property, isFirst, direct)
    .map(b => ({ uid: b.uid, propertyId: property.id, start: parseYmd(b.checkin), end: parseYmd(b.checkout), isBlocked: false }));
}

function recordDirectBookings() {
  let direct;
  try {
    direct = loadBookings();
  } catch(e) {
    if (!(e instanceof BookingsFileError)) throw e;
    return;   // already logged; unreadable is not the same as cancelled
  }
  getProperties().forEach((property, i) => {
    bookingHistory.record(property.id, "direct", directStays(property, i === 0, direct));
  });
}

function detectBookingChanges(property, source, text) {
  const sourceKey = `${property.id}:${source}`;
  let bookings;
  try {
    bookings = parseIcal(text, source, property.id);
  } catch(e) {
    console.warn(`  [diff] ${sourceKey} could not parse feed: ${e.message}`);
    return;
  }
  const returning = bookingHistory.returning(property.id, source, bookings);
  bookingHistory.record(property.id, source, bookings);
  const result = knownUids.update(sourceKey, bookings);
  if (result.baseline) {
    console.log(`  [diff] ${sourceKey} baseline set — ${result.next.length} UID${result.next.length !== 1 ? 's' : ''} known`);
    return;
  }
  if (result.skipped) {
    console.warn(`  [diff] ${sourceKey} feed returned no events — keeping known UIDs (possible platform glitch)`);
    return;
  }
  result.removed.forEach(uid => console.log(`  [diff] ${sourceKey} UID no longer in feed: ${uid}`));
  const added = result.added.filter(b => !returning.includes(b));
  const back = result.added.length - added.length;
  if (back > 0) console.log(`  [diff] ${sourceKey} back in the feed: ${back}`);
  if (added.length > 0) handleNewBookings(property, source, added);
}

function handleNewBookings(property, source, bookings) {
  const label = SOURCE_LABELS[source] || source;
  for (const b of bookings) {
    console.log(`  [diff] New ${label} booking — ${property.name}: ${b.summary}, ` +
      `${fmtFull(b.start)} → ${fmtFull(b.end)} (${b.nights} night${b.nights !== 1 ? 's' : ''})`);
  }
  sendAlerts(property, source, bookings);
}

// Store a successful fetch in the cache and check it for new bookings
function cacheFreshSource(property, name, text) {
  const result = {
    name, propertyId: property.id, success: true,
    data: text, error: null,
    empty: !text.includes('BEGIN:VEVENT'), stale: false,
  };
  serverSourceCache[`${property.id}:${name}`] = { result, fetchedAt: new Date() };
  saveDiskCache();
  detectBookingChanges(property, name, text);
  return result;
}

// Requests for the same feed while a fetch is under way share that fetch.
const refreshesInFlight = new Map();

// Fetch one feed and, if it is a real calendar, cache it. Throws when the
// fetch fails or the response isn't iCal, leaving the cache untouched so
// the last good copy is kept.
function refreshSource(property, name, srcUrl) {
  const key = `${property.id}:${name}`;
  if (refreshesInFlight.has(key)) return refreshesInFlight.get(key);
  const pending = (async () => {
    const text = await fetchUrl(srcUrl);
    if (!text.includes('BEGIN:VCALENDAR')) throw new Error('The link did not return a calendar');
    const result = cacheFreshSource(property, name, text);
    console.log(`  [P${property.id}:${name}] OK (${text.length} chars)`);
    delete serverSourceErrors[key];
    return result;
  })().catch(e => {
    serverSourceErrors[key] = e.message;
    throw e;
  }).finally(() => refreshesInFlight.delete(key));
  refreshesInFlight.set(key, pending);
  return pending;
}

async function fetchPropertySources(property) {
  const entries = Object.entries(property.sources).filter(([, u]) => u);
  return Promise.all(entries.map(async ([name, srcUrl]) => {
    const cacheKey = `${property.id}:${name}`;
    try {
      return await refreshSource(property, name, srcUrl);
    } catch(e) {
      console.log(`  [P${property.id}:${name}] FAILED: ${e.message}`);
      // Serve last known good data if available
      const cached = serverSourceCache[cacheKey];
      if (cached) {
        const ageMin = Math.round((Date.now() - cached.fetchedAt) / 60000);
        console.log(`  [P${property.id}:${name}] Serving cached data from ${ageMin} min ago`);
        return { ...cached.result, stale: true, staleReason: e.message };
      }
      return { name, propertyId: property.id, success: false, data: '', error: e.message };
    }
  }));
}

async function serverFetchAll() {
  const properties = getProperties();
  if (properties.length === 0) return;
  console.log(`\n[server poll] Fetching ${properties.length} propert${properties.length > 1 ? 'ies' : 'y'}...`);
  try {
    recordDirectBookings();
    await Promise.all(properties.map(fetchPropertySources));
    console.log(`[server poll] Done at ${new Date().toLocaleTimeString()}`);
    sendTurnaroundReminders();
  } catch(e) {
    console.error('[server poll] Unexpected error:', e.message);
  }
}

function startServerPolling(intervalMs) {
  if (serverPollTimer) clearInterval(serverPollTimer);
  if (intervalMs <= 0) return;
  serverFetchAll();
  serverPollTimer = setInterval(serverFetchAll, intervalMs);
  console.log(`[server poll] Auto-refresh every ${Math.round(intervalMs / 60000)} minutes`);
}

// Retry fetching any sources that have never been successfully cached.
// Runs every 5 minutes until all sources have at least one cached entry.
let retryTimer = null;

function startCachePrimer() {
  if (retryTimer) return; // already running
  retryTimer = setInterval(async () => {
    const properties = getProperties();
    const uncached = [];
    for (const prop of properties) {
      for (const [name, url] of Object.entries(prop.sources)) {
        if (!url) continue;
        const key = `${prop.id}:${name}`;
        if (!serverSourceCache[key]) {
          uncached.push({ prop, name, url, key });
        }
      }
    }
    if (uncached.length === 0) {
      console.log('[cache] All sources cached — stopping retry timer');
      clearInterval(retryTimer);
      retryTimer = null;
      return;
    }
    console.log(`[cache] Retrying ${uncached.length} uncached source${uncached.length > 1 ? 's' : ''}...`);
    await Promise.all(uncached.map(async ({ prop, name, url }) => {
      try {
        await refreshSource(prop, name, url);
        console.log(`  [${name}] retry: cached successfully`);
      } catch(e) {
        console.log(`  [${name}] retry: still failing — ${e.message}`);
      }
    }));
  }, 5 * 60 * 1000); // retry every 5 minutes
  console.log('[cache] Cache primer started — will retry uncached sources every 5 minutes');
}

// Keep the calendars and the booking history up to date whether or not
// anyone has the dashboard open. Safe to call again once running.
function startBackgroundRefresh() {
  if (getProperties().length === 0) return;
  const pollIntervalMs = getPollIntervalMs();
  if (pollIntervalMs > 0 && !serverPollTimer) startServerPolling(pollIntervalMs);
  startCachePrimer();
  if (!reminderTimer) reminderTimer = setInterval(sendTurnaroundReminders, REMINDER_CHECK_MS);
}

// ── Bookings storage ─────────────────────────────────────────
function getBaseDir() {
  return process.pkg ? path.dirname(process.execPath) : __dirname;
}

function getBookingsPath() {
  return path.join(getBaseDir(), "bookings.json");
}

const BOOKINGS_UNREADABLE_FOR_GUEST =
  "We can't take bookings right now. Please try again later.";
function bookingsUnreadableForHost(e) {
  return `bookings.json has a problem, so direct bookings are paused: ${e.message}. Fix or restore the file, then click Refresh. StayView has not changed it.`;
}

// Throws BookingsFileError if the file can't be used (see bookings-file.js)
function loadBookings() {
  try {
    return readBookingsFile(getBookingsPath());
  } catch(e) {
    if (e instanceof BookingsFileError) {
      console.error(`[bookings] ${getBookingsPath()}: ${e.message}. Direct bookings are paused until it is fixed; the file has not been changed.`);
    }
    throw e;
  }
}

function saveBookings(bookings) {
  writeBookingsFile(getBookingsPath(), bookings);
}

// Details of the property the booking page sells. The page handles one
// property, so with the numbered format this is property 1. Each setting
// is read from PROPERTY_1_* first, then from the legacy single-property
// name, so both config formats (and a mix of the two) work.
function getPropertyConfig() {
  loadConfig();
  const setting = (numbered, legacy) =>
    process.env[`PROPERTY_1_${numbered}`] || process.env[legacy] || "";
  const number = (value, fallback) => {
    const n = parseFloat(value);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    name:         setting("NAME", "PROPERTY_NAME")               || "My Property",
    description:  setting("DESCRIPTION", "PROPERTY_DESCRIPTION") || "A beautiful place to stay.",
    location:     setting("LOCATION", "PROPERTY_LOCATION"),
    nightly_rate: number(setting("NIGHTLY_RATE", "NIGHTLY_RATE"), 0),
    currency:     setting("CURRENCY", "CURRENCY")                || "ZAR",
    min_nights:   Math.max(1, Math.floor(number(setting("MIN_NIGHTS", "MIN_NIGHTS"), 1))),
    max_guests:   Math.max(1, Math.floor(number(setting("MAX_GUESTS", "MAX_GUESTS"), 10))),
    photo_url:    setting("PHOTO_URL", "PROPERTY_PHOTO_URL"),
  };
}

// Read a file that ships with the app (pages, scripts, styles).
// A copy next to the script or executable wins, so files can be updated
// without rebuilding; otherwise the copy bundled inside the pkg executable
// is used. Returns null if neither exists.
function readAppFile(relPath) {
  for (const dir of [getBaseDir(), __dirname]) {
    try { return fs.readFileSync(path.join(dir, relPath)); } catch(e) {}
  }
  return null;
}

function sendAppFile(res, relPath, contentType, notFoundMessage) {
  const body = readAppFile(relPath);
  if (body === null) { res.writeHead(404); res.end(notFoundMessage || "File not found"); return; }
  res.writeHead(200, { "Content-Type": contentType, "Cache-Control": "no-store" });
  res.end(body);
}

// ── Availability for the booking page ────────────────────────
// The page loads availability from the feed cache when it is recent, so
// opening /book doesn't hit every platform each time.
const AVAILABILITY_CACHE_MS = 10 * 60 * 1000;
// A booking re-reads every feed. If a platform can't be reached, its cached
// copy is trusted only if it is this recent; otherwise the booking is
// refused rather than treating that platform's nights as free.
const BOOKING_FALLBACK_MAX_AGE_MS = 60 * 60 * 1000;

// Nights taken on the platform feeds of the booking page's property, as a
// Set of YYYY-MM-DD strings. Every event blocks its nights, including ones
// a platform marks as blocked rather than booked.
//   reuseIfNewerThanMs — use a cached feed this recent without refetching
//   fallbackMaxAgeMs   — if a fetch fails, accept a cached copy this recent
// `unreadable` lists the feeds that could not be read or trusted, so the
// caller can tell the result is incomplete.
async function getPlatformTakenNights({ reuseIfNewerThanMs, fallbackMaxAgeMs }) {
  const nights = new Set();
  const unreadable = [];
  const property = getProperties()[0];
  if (!property) return { nights, unreadable };

  await Promise.all(Object.entries(property.sources).filter(([, url]) => url).map(async ([name, url]) => {
    const cached = serverSourceCache[`${property.id}:${name}`];
    const ageMs = cached ? Date.now() - cached.fetchedAt : Infinity;
    let text = null;
    if (cached && ageMs <= reuseIfNewerThanMs) {
      text = cached.result.data;
    } else {
      try {
        text = (await refreshSource(property, name, url)).data;
      } catch(e) {
        console.log(`  [P${property.id}:${name}] availability check FAILED: ${e.message}`);
        if (cached && ageMs <= fallbackMaxAgeMs) {
          console.log(`  [P${property.id}:${name}] using cached copy from ${Math.round(ageMs / 60000)} min ago`);
          text = cached.result.data;
        }
      }
    }
    if (text === null) { unreadable.push(name); return; }
    takenNights(parseIcal(text, name, property.id)).forEach(d => nights.add(d));
  }));
  return { nights, unreadable };
}

// Synchronous on purpose — /api/book calls it immediately before saving,
// with no await in between, so two requests can't both pass the check.
function addDirectBookingNights(takenNights) {
  loadBookings().forEach(b => datesInRange(b.checkin, b.checkout).forEach(d => takenNights.add(d)));
  return takenNights;
}

// ── Summary for scripts and AI agents ────────────────────────
// Answers from the feed cache only, so a request never makes StayView
// contact the platforms. A feed not refreshed for two polls is stale.
const SUMMARY_STALE_AFTER_POLLS = 2;

function buildSummary({ from, to }) {
  const properties = getProperties();
  let direct = null;
  try {
    direct = loadBookings();
  } catch(e) {
    if (!(e instanceof BookingsFileError)) throw e;
  }
  const staleAfterMs = (getPollIntervalMs() || DEFAULT_POLL_MINUTES * 60 * 1000) * SUMMARY_STALE_AFTER_POLLS;
  const summaries = properties.map((property, i) => summariseProperty({
    property, from, to, staleAfterMs,
    feeds: Object.entries(property.sources).filter(([, url]) => url).map(([platform]) => {
      const cached = serverSourceCache[`${property.id}:${platform}`];
      return { platform, text: cached ? cached.result.data : null, fetchedAt: cached ? cached.fetchedAt : null };
    }),
    directBookings: direct && directBookingsOf(property, i === 0, direct),
  }));
  return { from, to, complete: summaries.every(p => p.complete), properties: summaries };
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

// ─────────────────────────────────────────────────────────────

// Booking requests allowed per address per hour
const bookingLimiter = new RateLimiter(20, 60 * 60 * 1000);

// Shows where a calendar link points without the private part of it
function maskUrl(url) {
  try {
    const { protocol, host } = new URL(url);
    if (host) return `${protocol}//${host}/… (${url.length} characters)`;
  } catch(e) {}
  return `not a valid link (${url.length} characters)`;
}

async function handleRequest(req, res) {
  // No Access-Control-Allow-Origin header, on purpose: browsers then stop
  // other websites from reading StayView or deleting bookings. An OPTIONS
  // request is a browser asking for permission on behalf of such a website.
  res.setHeader("X-Content-Type-Options", "nosniff");
  if (req.method === "OPTIONS") { res.writeHead(405); res.end(); return; }

  const pathname = new URL(req.url, "http://localhost").pathname;

  if (pathname === "/config") {
    loadConfig();
    const sources = getSources();
    const hasLiveData = getProperties().length > 0;
    const pollIntervalMs = getPollIntervalMs();
    const properties = getProperties().map(p => ({
      id: p.id, name: p.name, location: p.location, turnaroundGapDays: p.turnaroundGapDays,
      platforms: Object.keys(p.sources).filter(k => p.sources[k]),
    }));
    // Collect all active platform names across all properties
    const activePlatforms = [...new Set(
      getProperties().flatMap(p => Object.entries(p.sources)
        .filter(([, v]) => v)
        .map(([k]) => k)
      )
    )];
    // Polling starts with the server; this covers feeds added since then
    startBackgroundRefresh();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ hasLiveData, pollIntervalMs, properties, activePlatforms }));
    return;
  }

  if (pathname === "/calendars") {
    const url = new URL(req.url, "http://localhost");
    const forceRefresh = url.searchParams.get("force") === "1";
    const hasCachedData = Object.keys(serverSourceCache).length > 0;

    if (forceRefresh) {
      // Force — fetch fresh then return updated cache
      console.log("\nFetching calendars (force refresh)...");
      try {
        recordDirectBookings();
        const properties = getProperties();
        await Promise.all(properties.map(fetchPropertySources));
        alerts.flush();
      } catch(e) {
        console.error('[calendars] Force refresh error:', e.message);
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(buildCachedResults()));
      return;
    }

    if (hasCachedData) {
      // Always serve cache immediately — never block waiting for a live fetch
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(buildCachedResults()));
      return;
    }

    // Truly empty cache — first ever cold start with no disk cache
    // Best-effort fetch; cache primer will fill gaps in background
    console.log("\nFetching calendars (cold start)...");
    try {
      const properties = getProperties();
      await Promise.all(properties.map(fetchPropertySources));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(buildCachedResults()));
    } catch (e) {
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message }));
    }
    return;
  }

  // ── Debug endpoint ───────────────────────────────────────────
  if (pathname === "/debug") {
    loadConfig();
    const icalKeys = Object.entries(process.env)
      .filter(([k]) => k.startsWith("ICAL_"))
      .map(([k, v]) => ({ key: k, value: v && maskUrl(v), hasStraySpaces: v !== v.trim() }));
    const propKeys = Object.keys(process.env).filter(k => k.startsWith("PROPERTY_"));
    const props = getProperties();
    const cacheStatus = Object.entries(serverSourceCache).map(([key, entry]) => ({
      key,
      fetchedAt: entry.fetchedAt,
      ageMinutes: Math.round((Date.now() - entry.fetchedAt) / 60000),
      dataLength: entry.result.data ? entry.result.data.length : 0,
      success: entry.result.success,
    }));
    // Find which sources have never been cached
    const uncachedSources = [];
    for (const prop of props) {
      for (const [name, url] of Object.entries(prop.sources)) {
        if (!url) continue;
        const key = `${prop.id}:${name}`;
        if (!serverSourceCache[key]) uncachedSources.push(key);
      }
    }
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      icalKeys, propKeys,
      propertiesFound: props.length,
      properties: props.map(p => ({
        ...p,
        sources: Object.fromEntries(Object.entries(p.sources).map(([name, url]) => [name, url && maskUrl(url)])),
      })),
      cacheStatus,
      uncachedSources,
      cacheComplete: uncachedSources.length === 0,
      retryActive: !!retryTimer,
    }, null, 2));
    return;
  }

  // ── Last updated timestamp ────────────────────────────────────
  if (pathname === "/last-updated") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ lastFetchedAt: lastSuccessfulFetch() }));
    return;
  }

  if (pathname === "/" || pathname === "/index.html") {
    // Another website could show the dashboard invisibly inside its own page
    // and trick someone into clicking Delete. /book may still be embedded.
    res.setHeader("X-Frame-Options", "DENY");
    sendAppFile(res, "index.html", "text/html; charset=utf-8", "index.html not found");
    return;
  }

  // ── Booking engine: public page ──────────────────────────────
  if (pathname === "/book" || pathname === "/book.html") {
    sendAppFile(res, "book.html", "text/html; charset=utf-8", "Booking page not found");
    return;
  }

  // ── API: property info + availability ────────────────────────
  if (pathname === "/api/property") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(getPropertyConfig()));
    return;
  }

  if (pathname === "/api/availability") {
    const { nights, unreadable } = await getPlatformTakenNights({
      reuseIfNewerThanMs: AVAILABILITY_CACHE_MS,
      fallbackMaxAgeMs: Infinity,   // an old copy still shows nights that were taken
    });
    // complete: false means a platform has never been read, so some taken
    // nights may be missing. /api/book re-checks before accepting anything.
    // If bookings.json can't be read, show what the platforms say and mark
    // the result incomplete; /api/book refuses bookings until it is fixed.
    let directReadable = true;
    try {
      addDirectBookingNights(nights);
    } catch(e) {
      if (!(e instanceof BookingsFileError)) throw e;
      directReadable = false;
    }
    sendJson(res, 200, { blocked: [...nights], complete: unreadable.length === 0 && directReadable });
    return;
  }

  // ── API: stays, open nights, gaps and turnovers ───────────────
  if (pathname === "/api/summary") {
    if (req.method !== "GET") { sendJson(res, 405, { error: "Only GET is supported" }); return; }
    const params = new URL(req.url, "http://localhost").searchParams;
    const range = parseSummaryRange(params.get("from"), params.get("to"));
    if (range.error) { sendJson(res, 400, { error: range.error }); return; }
    sendJson(res, 200, buildSummary(range));
    return;
  }

  // ── API: every stay and block seen so far ─────────────────────
  if (pathname === "/api/history") {
    if (req.method !== "GET") { sendJson(res, 405, { error: "Only GET is supported" }); return; }
    try {
      sendJson(res, 200, bookingHistory.list());
    } catch(e) {
      if (!(e instanceof HistoryFileError)) throw e;
      sendJson(res, 500, { error: "bookings-history.json could not be read, so past stays are not being recorded. Fix or restore the file; StayView has not changed it." });
    }
    return;
  }

  // ── API: submit booking ───────────────────────────────────────
  if (pathname === "/api/book" && req.method === "POST") {
    try {
      requireJson(req);
      if (!bookingLimiter.allow(req.socket.remoteAddress)) {
        throw new RequestError(429, "Too many booking requests. Please try again in an hour.");
      }
      const cfg = getPropertyConfig();
      const { name, email, phone, guests, checkin, checkout, message } =
        parseBookingRequest(await readBody(req), cfg.max_guests || 10);
      if (!isValidYmd(checkin) || !isValidYmd(checkout)) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid dates" }));
        return;
      }
      const start = parseYmd(checkin), end = parseYmd(checkout);
      if (end <= start) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Invalid dates" }));
        return;
      }
      const nights = nightsBetween(start, end);
      if (nights > MAX_NIGHTS) throw new RequestError(400, `Stays can be ${MAX_NIGHTS} nights at most`);
      if (checkin < localYmd(new Date())) {
        sendJson(res, 400, { error: "Check-in date is in the past" });
        return;
      }
      if (nights < cfg.min_nights) {
        sendJson(res, 400, { error: `Minimum stay is ${cfg.min_nights} night${cfg.min_nights > 1 ? "s" : ""}` });
        return;
      }
      // Refuse nights that are already taken. The page only offers free
      // dates, but its view can be stale (two guests booking at once) and
      // the endpoint can be called directly. Platform feeds are fetched
      // fresh first; direct bookings are re-read right before saving.
      const { nights: platformNights, unreadable } = await getPlatformTakenNights({
        reuseIfNewerThanMs: 0,
        fallbackMaxAgeMs: BOOKING_FALLBACK_MAX_AGE_MS,
      });
      if (unreadable.length > 0) {
        console.warn(`  [direct booking] Refused ${checkin} to ${checkout} — could not check ${unreadable.join(", ")}`);
        sendJson(res, 503, { error: "We can't confirm availability right now. Please try again in a few minutes." });
        return;
      }
      const taken = addDirectBookingNights(platformNights);
      if (datesInRange(checkin, checkout).some(d => taken.has(d))) {
        sendJson(res, 409, { error: "Sorry, those dates have just been taken. Please choose different dates." });
        return;
      }
      const booking = {
        uid: "direct-" + Date.now(),
        source: "direct",
        name, email, phone, guests,
        checkin, checkout, nights,
        total: cfg.nightly_rate > 0 ? cfg.nightly_rate * nights : null,
        currency: cfg.currency,
        message,
        status: "pending",
        created: new Date().toISOString(),
      };
      const bookings = loadBookings();
      bookings.push(booking);
      saveBookings(bookings);
      recordDirectBookings();
      console.log(`  [direct booking] ${name} — ${checkin} to ${checkout} (${nights} nights)`);
      sendAlerts(cfg, "direct", [{ start, end, nights }]);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: true, booking }));
    } catch(e) {
      if (e instanceof BookingsFileError) {
        console.warn(`  [direct booking] Refused — bookings.json could not be read`);
        sendJson(res, 503, { error: BOOKINGS_UNREADABLE_FOR_GUEST });
        return;
      }
      if (!(e instanceof RequestError)) throw e;
      // The rest of a refused request isn't read, so don't reuse the connection
      res.setHeader("Connection", "close");
      sendJson(res, e.status, { error: e.message });
    }
    return;
  }

  // ── API: list direct bookings (for dashboard) ─────────────────
  if (pathname === "/api/bookings") {
    try {
      sendJson(res, 200, loadBookings());
    } catch(e) {
      if (!(e instanceof BookingsFileError)) throw e;
      sendJson(res, 500, { error: bookingsUnreadableForHost(e) });
    }
    return;
  }

  // ── API: delete a direct booking ──────────────────────────────
  if (pathname.startsWith("/api/bookings/") && req.method === "DELETE") {
    const uid = decodeURIComponent(pathname.replace("/api/bookings/", ""));
    let bookings;
    try {
      bookings = loadBookings();
    } catch(e) {
      if (!(e instanceof BookingsFileError)) throw e;
      sendJson(res, 500, { error: bookingsUnreadableForHost(e) });
      return;
    }
    const idx = bookings.findIndex(b => b.uid === uid);
    if (idx === -1) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Booking not found" }));
      return;
    }
    const deleted = bookings.splice(idx, 1)[0];
    saveBookings(bookings);
    recordDirectBookings();
    console.log(`  [direct booking] Deleted: ${deleted.name} — ${deleted.checkin} to ${deleted.checkout}`);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ success: true, deleted }));
    return;
  }

  // ── Static files: /js/ and /css/ ─────────────────────────────
  // Only plain file names directly inside js/ or css/ — nothing that
  // could step outside those folders.
  const staticMatch = pathname.match(/^\/(js|css)\/([\w-]+(?:\.[\w-]+)*)\.(js|css)$/);
  if (staticMatch && staticMatch[1] === staticMatch[3]) {
    const mimeType = staticMatch[3] === "js" ? "application/javascript" : "text/css";
    sendAppFile(res, pathname.slice(1), mimeType, "Static file not found: " + pathname);
    return;
  }

  res.writeHead(404); res.end("Not found");
}

// A bug in one request must not take the whole server down. Without this,
// an error thrown inside handleRequest becomes an unhandled promise
// rejection, which stops the Node process.
const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(err => {
    console.error("[error] %s %s failed:", req.method, req.url, err);
    if (!res.headersSent) {
      sendJson(res, 500, { error: "Something went wrong. Please try again." });
    } else {
      res.destroy();
    }
  });
});

const PORT = 3456;

// `node server.js --test-telegram` checks the Telegram settings, then stops
if (process.argv.includes("--test-telegram")) {
  loadConfig();
  testTelegram().then(code => { process.exitCode = code; });
} else server.listen(PORT, '0.0.0.0', () => {
  const { networkInterfaces } = require('os');
  const nets = networkInterfaces();
  let localIp = 'localhost';
  for (const iface of Object.values(nets)) {
    for (const net of iface) {
      if (net.family === 'IPv4' && !net.internal) { localIp = net.address; break; }
    }
  }
  console.log(`\nStayView running!`);
  console.log(`  Local:   http://localhost:${PORT}`);
  console.log(`  Network: http://${localIp}:${PORT}\n`);
  startBackgroundRefresh();
  const telegram = telegramSettings();
  if (telegram.problem) console.warn(`[alerts] New booking alerts are off: ${telegram.problem}`);
  else if (telegram.chatId) console.log("[alerts] New booking alerts go to Telegram");
  alerts.flush();   // any left from before a restart
});