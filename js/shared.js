// ── shared.js ─────────────────────────────────────────────────
// Utilities shared between dashboard (index.html) and booking
// engine (book.html). No DOM dependencies — pure logic only.

const MONTHS = [
  'January','February','March','April','May','June',
  'July','August','September','October','November','December'
];

const SOURCE_LABELS = {
  airbnb:     'Airbnb',
  booking:    'Booking.com',
  lekkeslaap: 'Lekkeslaap',
  direct:     'Direct',
  blocked:    'Blocked',
};

// ── Date helpers ──────────────────────────────────────────────

function today() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

// Format a Date as a local calendar date (YYYY-MM-DD). Never use
// toISOString() for this — it converts to UTC and shifts the date
// back a day in UTC+ timezones.
function localYmd(d) {
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// Parse a YYYY-MM-DD string as local midnight. new Date('YYYY-MM-DD')
// parses as UTC midnight, which is the wrong day in UTC- timezones
// and not local midnight in UTC+ ones.
function parseYmd(s) {
  return new Date(s + 'T00:00:00');
}

// True only for a real calendar date in strict YYYY-MM-DD form.
// Rejects impossible dates like 2026-02-30, which Date would
// otherwise roll forward to 2 March.
function isValidYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = parseYmd(s);
  return !isNaN(d) && localYmd(d) === s;
}

// Parse an iCal DTSTART/DTEND value to local midnight of its day.
//   20261110 / 2026-11-10    date-only: that calendar day
//   20261110T140000          floating or TZID local time: that day
//   20261110T230000Z         UTC instant: the local day it falls on
// Anything else returns an Invalid Date so the event is skipped.
function parseDate(s) {
  const m = s.match(/^(\d{4})-?(\d{2})-?(\d{2})(?:T(\d{2}):?(\d{2}):?(\d{2})(Z)?)?/);
  if (!m) return new Date(NaN);
  const [, y, mo, d, h, mi, sec, utc] = m;
  if (utc) {
    const t = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec));
    return new Date(t.getFullYear(), t.getMonth(), t.getDate());
  }
  return new Date(+y, +mo - 1, +d);
}

function fmtShort(d) {
  return d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short' });
}

function fmtFull(d) {
  return d.toLocaleDateString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric' });
}

function nightsBetween(start, end) {
  return Math.round((end - start) / 86400000);
}

// Every night of a stay, as YYYY-MM-DD strings: the check-in date up to
// but not including the check-out date. Takes Dates or YYYY-MM-DD strings.
// Steps by calendar day, so stays across a DST change are counted right.
function datesInRange(start, end) {
  const toDate = x => (x instanceof Date ? new Date(x) : parseYmd(x));
  const dates = [];
  const last = toDate(end);
  for (const d = toDate(start); d < last; d.setDate(d.getDate() + 1)) dates.push(localYmd(d));
  return dates;
}

// Every night taken by any of the entries, stays and blocks alike, as a
// Set of YYYY-MM-DD strings.
function takenNights(entries) {
  const nights = new Set();
  for (const b of entries) datesInRange(b.start, b.end).forEach(d => nights.add(d));
  return nights;
}

// Finished stays by month for the History page, latest month first.
// since: Date the history starts, or null. now: local midnight today.
// Nights count in the month they fall in; a stay is listed in the month of
// its check-in. Returns [{ year, month, days, nights, state, stays, strips }]:
//   state  — 'current', 'complete' (over, and recorded from start to end)
//            or 'partial' (began before the history did)
//   strips — per property, [{ propertyId, nights: [{ date, entry }] }]
// Partial months with nothing on record are left out; complete ones with no
// stays are kept, because an empty month is worth seeing.
function historyMonths(entries, propertyIds, since, now) {
  const over  = entries.filter(b => b.nights > 0 && b.end <= now);
  const stays = over.filter(b => !b.isBlocked);
  const onNight = new Map();   // "propertyId:date" -> entry; stays win over blocks
  for (const b of [...over.filter(b => b.isBlocked), ...stays]) {
    datesInRange(b.start, b.end).forEach(d => onNight.set(`${b.propertyId}:${d}`, b));
  }
  const first = new Date(Math.min(now, since || now, ...stays.map(b => b.start)));
  const sinceDay = since && localYmd(since);

  const months = [];
  for (let m = new Date(now.getFullYear(), now.getMonth(), 1); m >= new Date(first.getFullYear(), first.getMonth(), 1); m = new Date(m.getFullYear(), m.getMonth() - 1, 1)) {
    const year = m.getFullYear(), month = m.getMonth();
    const next = new Date(year, month + 1, 1);
    const state = next > now ? 'current' : sinceDay && localYmd(m) >= sinceDay ? 'complete' : 'partial';
    const strips = propertyIds.map(propertyId => ({
      propertyId,
      nights: datesInRange(m, next).map(d => ({ date: parseYmd(d), entry: onNight.get(`${propertyId}:${d}`) || null })),
    }));
    const nights = strips.reduce((n, s) => n + s.nights.filter(x => x.entry && !x.entry.isBlocked).length, 0);
    const arrived = stays.filter(b => b.start >= m && b.start < next).sort((a, b) => b.start - a.start);
    if (state === 'partial' && nights === 0) continue;
    months.push({ year, month, days: strips.length ? strips[0].nights.length : 0, nights, state, stays: arrived, strips });
  }
  return months;
}

// The year the History page opens on: the latest with any nights or stays, so
// it doesn't open on an empty page every January. `months` is latest first.
function latestHistoryYear(months) {
  const month = months.find(m => m.nights > 0 || m.stays.length > 0) || months[0];
  return month && month.year;
}

// Runs of open nights with a stay directly on both sides. `taken` is the
// Set of every taken night, so a blocked night ends a run, and open nights
// next to a block are not a gap between stays.
// Returns [{ from, to }] in date order: from is the first open night, to is
// the next check-in.
function findGaps(stays, taken) {
  const stayNights = takenNights(stays);
  const lastNight = [...stayNights].sort().pop();
  const gaps = [];
  for (const from of [...new Set(stays.map(b => localYmd(b.end)))].sort()) {
    const d = parseYmd(from);
    let to = from;
    while (to <= lastNight && !taken.has(to)) {
      d.setDate(d.getDate() + 1);
      to = localYmd(d);
    }
    if (to !== from && stayNights.has(to)) gaps.push({ from, to });
  }
  return gaps;
}

function getStatus(b) {
  const now = today();
  if (b.start > now)  return 'upcoming';
  if (b.end < now)    return 'past';
  // Guest is currently in-stay — determine which day
  const checkoutDay = new Date(b.end);
  checkoutDay.setHours(0, 0, 0, 0);
  if (now.getTime() === b.start.getTime())     return 'checking-in';
  if (now.getTime() === checkoutDay.getTime()) return 'checking-out';
  return 'active';
}

// ── Turnaround detection ─────────────────────────────────────
// Finds the dates on which a unit needs a turnaround/service reminder.
// Three cases, in order of precedence:
//   1. Same-day swap — one booking ends, another starts same day
//   2. Checkout day — any booking ending (unit always needs cleaning)
//   3. Checkin after gap — a booking starts within the property's gap
//      threshold of a previous booking ending (unit may need refreshing).
//      The threshold defaults to TURNAROUND_GAP_DAYS; 0 turns this case off.
// Turnarounds are tracked per property, so two properties with activity
// on the same date never overwrite each other.
const TURNAROUND_GAP_DAYS = 3;

// gapDaysFor(propertyId) returns that property's gap threshold in days.
function findTurnarounds(bookings, gapDaysFor = () => TURNAROUND_GAP_DAYS) {
  // Returns Map of propertyId -> Map of dateStr -> { type: 'swap'|'checkout'|'checkin', propertyId }
  const byProperty = new Map();
  for (const bk of bookings) {
    if (bk.isBlocked || !(nightsBetween(bk.start, bk.end) > 0)) continue;   // no nights, no guest
    if (!byProperty.has(bk.propertyId)) byProperty.set(bk.propertyId, []);
    byProperty.get(bk.propertyId).push(bk);
  }

  const turnarounds = new Map();
  for (const [propertyId, real] of byProperty) {
    const gapDays = gapDaysFor(propertyId);
    const days = new Map();
    turnarounds.set(propertyId, days);

    // Index checkouts by date so each check-in is a lookup, not a scan
    const endingOn = new Map(); // dateStr -> bookings checking out that day
    for (const bk of real) {
      const endStr = localYmd(bk.end);
      if (!endingOn.has(endStr)) endingOn.set(endStr, []);
      endingOn.get(endStr).push(bk);
      // Case 2: every checkout day needs a turnaround
      days.set(endStr, { type: 'checkout', propertyId });
    }

    for (const bk of real) {
      const startStr = localYmd(bk.start);
      const endsBefore = dateStr => (endingOn.get(dateStr) || []).some(a => a !== bk);

      // Case 1: another booking checks out the day this one checks in
      if (endsBefore(startStr)) {
        days.set(startStr, { type: 'swap', propertyId });
        continue;
      }
      // Case 3: checkin within GAP_DAYS of a previous checkout.
      // Stepping by calendar day keeps this correct across DST changes.
      if (days.has(startStr)) continue;
      for (let gap = 1; gap <= gapDays; gap++) {
        const d = new Date(bk.start);
        d.setDate(d.getDate() - gap);
        if (endsBefore(localYmd(d))) {
          days.set(startStr, { type: 'checkin', propertyId });
          break;
        }
      }
    }
  }
  return turnarounds;
}

// The same-day swaps that `b` checks in or out on, if they are 1 to `maxDays`
// days after `from`, earliest first: [{ date, days }].
function upcomingSwaps(turnarounds, b, from, maxDays) {
  return [b.start, b.end]
    .map(date => ({ date, days: nightsBetween(from, date) }))
    .filter(({ date, days }) => {
      const entry = turnaroundOn(turnarounds, b.propertyId, localYmd(date));
      return days >= 1 && days <= maxDays && !!entry && entry.type === 'swap';
    });
}

// The turnaround entry for one property on one date, or undefined.
function turnaroundOn(turnarounds, propertyId, dateStr) {
  const days = turnarounds instanceof Map ? turnarounds.get(propertyId) : null;
  return days ? days.get(dateStr) : undefined;
}

// Whether a date has a turnaround — for one property, or for any when 'all'.
function hasTurnaroundOn(turnarounds, dateStr, propertyId = 'all') {
  if (!(turnarounds instanceof Map)) return false;
  if (propertyId !== 'all') return !!turnaroundOn(turnarounds, propertyId, dateStr);
  for (const days of turnarounds.values()) if (days.has(dateStr)) return true;
  return false;
}

// Number of turnarounds in a calendar month (monthIndex 0–11), for one
// property or summed over all of them. Two properties turning over on the
// same day count as two.
function countTurnaroundsInMonth(turnarounds, year, monthIndex, propertyId = 'all') {
  if (!(turnarounds instanceof Map)) return 0;
  const prefix = `${year}-${String(monthIndex + 1).padStart(2, '0')}-`;
  let count = 0;
  for (const [pid, days] of turnarounds) {
    if (propertyId !== 'all' && pid !== propertyId) continue;
    for (const dateStr of days.keys()) if (dateStr.startsWith(prefix)) count++;
  }
  return count;
}

// ── Month calendar ───────────────────────────────────────────
// What the calendar shows for one property on the night starting on `date`.
// Pass that property's entries only. Returns null for an open night, or:
//   { kind: 'double',  stays }           two or more stays share the night
//   { kind: 'stay',    entry, leaving }  one stay; `leaving` is the stay that
//                                        checks out the day this one checks in
//   { kind: 'blocked', entry }           blocked, with no stay
// A block on the same night as a stay is ignored: platforms that import each
// other's calendars block the nights booked elsewhere.
function calendarNight(entries, date) {
  const tonight = entries.filter(b => b.start <= date && b.end > date);
  const stays   = tonight.filter(b => !b.isBlocked);
  if (stays.length > 1) return { kind: 'double', stays };
  if (stays.length === 1) {
    const [entry] = stays;
    const arrives = localYmd(entry.start) === localYmd(date);
    const leaving = arrives && entries.find(b => !b.isBlocked && b.start < date && localYmd(b.end) === localYmd(date));
    return { kind: 'stay', entry, leaving: leaving || null };
  }
  return tonight.length ? { kind: 'blocked', entry: tonight[0] } : null;
}

// Whether the calendar should draw night `b` as a continuation of the night
// before it, `a` (both from calendarNight), instead of ending one run and
// starting another. A changeover day counts: its first half still belongs to
// the guest who is leaving.
function sameCalendarRun(a, b) {
  if (!a || !b) return false;
  if (b.kind === 'stay' && b.leaving) return a.kind === 'stay' && a.entry === b.leaving;
  if (a.kind !== b.kind) return false;
  return a.kind !== 'stay' || a.entry === b.entry;
}

// ── Direct bookings blocked on the platforms? ───────────────
// A direct booking only exists in StayView, so its nights have to be
// blocked on each platform by hand (#77). The platforms import each other's
// calendars, so a block made on one normally reaches the others.

// Platforms StayView can't check. Booking.com's export leaves out dates it
// closed through a calendar import, and labels everything it does export
// "CLOSED - Not available", so a closure made by hand looks like a booking.
const PLATFORMS_NOT_CHECKED = ['booking'];

// For each direct booking with nights from `from` onwards, compare those
// nights with each platform's feed for the same property:
//   missing   — nights the platform doesn't show as taken yet
//   conflicts — nights where the platform has its own booking (a likely
//               double booking, not a block)
// platformsFor(propertyId) lists the platforms configured for a property.
// Returns [{ booking, checked: [platform], missing: { platform: [dateStr] },
//            conflicts: { platform: [dateStr] } }]
function checkDirectBookingsBlocked(bookings, platformsFor, from = today()) {
  const blockedOn = new Map();  // "propertyId:platform" -> Set of nights blocked there
  const bookedOn  = new Map();  // "propertyId:platform" -> Set of nights booked there
  for (const b of bookings) {
    if (b.source === 'direct') continue;
    const key = `${b.propertyId}:${b.source}`;
    const target = b.isBlocked ? blockedOn : bookedOn;
    if (!target.has(key)) target.set(key, new Set());
    datesInRange(b.start, b.end).forEach(d => target.get(key).add(d));
  }
  const fromStr = localYmd(from);
  const results = [];
  for (const b of bookings) {
    if (b.source !== 'direct') continue;
    const nights = datesInRange(b.start, b.end).filter(d => d >= fromStr);
    if (nights.length === 0) continue;
    const checked = platformsFor(b.propertyId)
      .filter(p => p !== 'direct' && !PLATFORMS_NOT_CHECKED.includes(p));
    const missing = {}, conflicts = {};
    for (const p of checked) {
      const blocked = blockedOn.get(`${b.propertyId}:${p}`) || new Set();
      const booked  = bookedOn.get(`${b.propertyId}:${p}`)  || new Set();
      const clash = nights.filter(d => booked.has(d));
      const gaps  = nights.filter(d => !booked.has(d) && !blocked.has(d));
      if (clash.length) conflicts[p] = clash;
      if (gaps.length)  missing[p]   = gaps;
    }
    results.push({ booking: b, checked, missing, conflicts });
  }
  return results;
}

// ── iCal parsing ──────────────────────────────────────────────

// Unfold iCal line continuations (CRLF or LF followed by space/tab)
function unfoldIcal(text) {
  return text.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
}

// Unescape iCal \n (or \N) \, \; \\ sequences
function unescapeIcal(s) {
  return s
    .replace(/\\[nN]/g, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

// Parse all structured fields from a Lekkeslaap SUMMARY value
// Format: "Reference: LS-XXXXX \nCustomer: Name \nEmail: x \nCell: y \nView at: url"
// The link is also picked up when it isn't labelled "View at:", from the
// summary or the description, so the card can always offer it as a link.
// Only http(s) links are accepted, because viewUrl ends up in an href.
function parseLekkeslaapSummary(rawSummary, description = '') {
  const text = unescapeIcal(rawSummary);
  const get = key => {
    const m = text.match(new RegExp(key + ':\\s*(.+?)(?:\\n|$)', 'i'));
    return m ? m[1].trim() : null;
  };
  const anyUrl = s => (s.match(/https?:\/\/\S+/i) || [null])[0];
  return {
    reference: get('Reference'),
    name:      get('Customer'),
    email:     get('Email'),
    cell:      get('Cell'),
    viewUrl:   anyUrl(get('View at') || '') || anyUrl(text) || anyUrl(unescapeIcal(description)),
  };
}

function extractGuestName(summary, description, source) {
  // Lekkeslaap's summary is "Label: value" lines, so without a Customer line
  // there is no name in it. Its feed looks the same for provisional and
  // confirmed bookings (#80), so the fallback doesn't claim either status.
  if (source === 'lekkeslaap') {
    return parseLekkeslaapSummary(summary, description).name || 'Lekkeslaap Booking';
  }
  if (source === 'booking') return 'Booking.com Guest';
  if (source === 'airbnb' && /^reserved$/i.test(summary.trim())) return 'Airbnb Guest';
  const name = summary.split('(')[0].replace(/\n.*/s, '').trim();
  // A link is not a name, and would otherwise become the card heading
  if (/:\/\//.test(name)) return 'Guest';
  return name || 'Guest';
}

function parseIcal(text, source, propertyId = 1) {
  const bookings = [];
  // Unfold wrapped lines before splitting into events
  const unfolded = unfoldIcal(text);
  const events = unfolded.split('BEGIN:VEVENT');
  events.shift();

  for (const ev of events) {
    const get = k => {
      const m = ev.match(new RegExp(k + '[^:]*:([^\r\n]+)'));
      return m ? m[1].trim() : '';
    };
    const dtstart     = get('DTSTART');
    const dtend       = get('DTEND');
    const uid         = get('UID');
    const rawSummary  = get('SUMMARY') || '';
    const description = unescapeIcal(get('DESCRIPTION'));

    if (!dtstart || !dtend) continue;
    const start = parseDate(dtstart);
    const end   = parseDate(dtend);
    if (isNaN(start) || isNaN(end)) continue;
    const nights = nightsBetween(start, end);

    const isBlocked = source === 'booking'
      ? false
      : source === 'airbnb'
        ? /not available/i.test(rawSummary)
        : /block|not available|unavailable|closed|blocked dates/i.test(description + rawSummary);

    // Parse all available fields for Lekkeslaap
    let details = null;
    if (source === 'lekkeslaap' && !isBlocked) {
      details = parseLekkeslaapSummary(rawSummary, description);
    }

    const summary = isBlocked
      ? (rawSummary || description || 'Blocked')
      : extractGuestName(rawSummary, description, source);

    bookings.push({ uid, source, summary, start, end, nights, isBlocked, details, propertyId });
  }
  return bookings;
}

// ── DOM helpers ───────────────────────────────────────────────

function escHtml(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// ── Node export ───────────────────────────────────────────────
// Lets server.js reuse the iCal parser. No-op in the browser.
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { parseIcal, parseDate, localYmd, parseYmd, isValidYmd, nightsBetween, datesInRange, takenNights, findGaps, historyMonths, latestHistoryYear, fmtFull, SOURCE_LABELS, PLATFORMS_NOT_CHECKED, checkDirectBookingsBlocked, TURNAROUND_GAP_DAYS, findTurnarounds, upcomingSwaps, turnaroundOn, hasTurnaroundOn, countTurnaroundsInMonth, calendarNight, sameCalendarRun };
}
