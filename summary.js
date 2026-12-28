// ── Summary for scripts and AI agents ────────────────────────
// Works out one property's stays, blocks, open nights, gaps and
// turnovers from its cached feeds and direct bookings. Pure: it fetches
// and reads nothing itself, so server.js passes in what it has cached.
//
// Guest names, contact details, booking references and iCal URLs are
// deliberately left out of everything returned here.

const {
  parseIcal, localYmd, parseYmd, isValidYmd, nightsBetween, datesInRange,
  takenNights, findGaps, findTurnarounds,
} = require("./js/shared.js");

const DEFAULT_DAYS_AHEAD = 90;
const MAX_RANGE_DAYS = 366;

function addDays(ymd, days) {
  const d = parseYmd(ymd);
  d.setDate(d.getDate() + days);
  return localYmd(d);
}

// Reads the from/to query values; both days are included in the range.
// Returns { from, to } or { error }.
function parseSummaryRange(fromParam, toParam, today = localYmd(new Date())) {
  const from = fromParam === null ? today : fromParam;
  if (!isValidYmd(from)) return { error: "from must be a real date written as YYYY-MM-DD" };
  const to = toParam === null ? addDays(from, DEFAULT_DAYS_AHEAD) : toParam;
  if (!isValidYmd(to)) return { error: "to must be a real date written as YYYY-MM-DD" };
  if (to < from) return { error: "to must not be before from" };
  if (nightsBetween(parseYmd(from), parseYmd(to)) + 1 > MAX_RANGE_DAYS) {
    return { error: `The range can be at most ${MAX_RANGE_DAYS} days` };
  }
  return { from, to };
}

// Consecutive nights joined into { checkin, checkout, nights } runs.
function joinNights(nights) {
  const runs = [];
  for (const night of [...nights].sort()) {
    const last = runs[runs.length - 1];
    if (last && last.checkout === night) {
      last.checkout = addDays(night, 1);
      last.nights++;
    } else {
      runs.push({ checkin: night, checkout: addDays(night, 1), nights: 1 });
    }
  }
  return runs;
}

// feeds: [{ platform, text, fetchedAt }] — one per configured platform,
//   with text null if it has never been read successfully
// directBookings: this property's entries from bookings.json, or null if
//   the file can't be read
function summariseProperty({ property, feeds, directBookings, from, to, staleAfterMs, now = new Date() }) {
  const today = localYmd(now);
  const inRange = ymd => ymd >= from && ymd <= to;
  const touchesRange = (checkin, checkout) => checkin <= to && checkout > from;

  const entries = [];
  const feedStatus = feeds.map(({ platform, text, fetchedAt }) => {
    const readable = typeof text === "string" && text.includes("BEGIN:VCALENDAR");
    if (readable) entries.push(...parseIcal(text, platform, property.id));
    const ageMs = readable ? now - fetchedAt : null;
    return {
      platform,
      readable,
      lastFetchedAt: readable ? fetchedAt.toISOString() : null,
      stale: readable ? ageMs > staleAfterMs : null,
    };
  });
  for (const b of directBookings || []) {
    if (!isValidYmd(b.checkin) || !isValidYmd(b.checkout)) continue;
    const start = parseYmd(b.checkin), end = parseYmd(b.checkout);
    entries.push({ source: "direct", start, end, nights: nightsBetween(start, end), isBlocked: false, propertyId: property.id });
  }

  const real = entries.filter(b => !b.isBlocked && b.nights > 0).sort((a, b) => a.start - b.start || a.end - b.end);
  const taken = takenNights(entries);
  const stayNights = takenNights(real);

  const stays = real
    .map(b => ({ source: b.source, checkin: localYmd(b.start), checkout: localYmd(b.end), nights: b.nights }))
    .filter(s => touchesRange(s.checkin, s.checkout));

  // When the platforms import each other's calendars, a stay on one shows
  // up as a block on the others. Only nights no stay accounts for are
  // reported as blocks, once each however many platforms block them.
  const blocks = joinNights([...taken].filter(d => !stayNights.has(d)))
    .filter(b => touchesRange(b.checkin, b.checkout));

  const counts = new Map();
  for (const b of real) for (const d of datesInRange(b.start, b.end)) counts.set(d, (counts.get(d) || 0) + 1);
  const overlappingNights = [...counts].filter(([d, n]) => n > 1 && inRange(d)).map(([d]) => d).sort();

  // Platforms drop past stays from their feeds, so a past night with
  // nothing on it proves nothing. Only nights from today on count as open.
  const openNights = datesInRange(from, addDays(to, 1)).filter(d => d >= today && !taken.has(d));
  const gaps = findGaps(real, taken)
    .map(g => (g.from < today ? { ...g, from: today } : g))
    .filter(g => g.to > today && touchesRange(g.from, g.to))
    .map(g => ({ checkin: g.from, checkout: g.to, nights: nightsBetween(parseYmd(g.from), parseYmd(g.to)) }));

  // Same turnaround days as the dashboard, minus its "arriving soon after a
  // checkout" reminders, which aren't turnovers. A gap setting of 0 turns
  // those off.
  const days = findTurnarounds(real, () => 0).get(property.id) || new Map();
  const turnovers = [...days]
    .filter(([date]) => inRange(date))
    .map(([date, t]) => ({ date, sameDaySwap: t.type === "swap" }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  return {
    id: property.id,
    name: property.name,
    complete: directBookings !== null && feedStatus.every(f => f.readable),
    feeds: feedStatus,
    directBookingsReadable: directBookings !== null,
    stays, blocks, openNights, gaps, turnovers, overlappingNights,
  };
}

module.exports = { parseSummaryRange, summariseProperty, MAX_RANGE_DAYS };
