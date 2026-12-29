// ── Booking history ──────────────────────────────────────────
// Platforms drop a stay from their feed soon after it ends. This keeps a
// record of every stay and blocked period StayView has seen, in
// bookings-history.json:
//
//   { "version": 1, "bookings": [
//     { "key": "…", "propertyId": 1, "source": "airbnb",
//       "checkin": "2026-12-15", "checkout": "2026-12-18", "nights": 3,
//       "isBlocked": false, "firstSeen": "…", "lastSeen": "…",
//       "missingSince": null } ] }
//
// Rules:
//   - Only a successful read of a source updates it, so a platform being
//     down never makes its bookings look cancelled.
//   - A booking missing from its source gets missingSince; if it comes
//     back, that is cleared. Its status is worked out from that date, so a
//     feed that briefly leaves something out corrects itself.
//   - Gone before check-out → cancelled. Gone on or after → completed.
//   - A block that goes before it starts is forgotten, and one that goes
//     part-way ends that day. Neither counts as a stay.
//   - No guest names or contact details are stored.
//
// Unlike known-uids.json this can't be rebuilt from the feeds, so a file
// that can't be read is left alone: nothing is recorded until it is fixed.

const fs = require("fs");
const { localYmd, parseYmd, isValidYmd, nightsBetween } = require("./js/shared.js");

class HistoryFileError extends Error {}

const RETURNING_WITHIN_MS = 24 * 60 * 60 * 1000;

// Stays keep their UID when their dates change. Blocks are keyed by date as
// well, because platforms reuse or reissue their UIDs as dates move on.
// Never built from the summary, which can hold a guest's name.
function historyKey(b, checkin, checkout) {
  if (b.uid && !b.isBlocked) return String(b.uid);
  return `${b.uid || "nouid"}|${checkin}|${checkout}`;
}

// Pure — returns the new list of records for all sources after one
// successful read of one source.
function recordSource(records, { propertyId, source, bookings, now = new Date() }) {
  const at = now.toISOString(), today = localYmd(now);
  const current = new Map();
  for (const b of bookings) {
    const nights = nightsBetween(b.start, b.end);
    if (!(nights > 0)) continue;
    const checkin = localYmd(b.start), checkout = localYmd(b.end);
    const key = historyKey(b, checkin, checkout);
    current.set(key, { key, propertyId, source, checkin, checkout, nights, isBlocked: !!b.isBlocked });
  }

  const next = [];
  for (const r of records) {
    if (r.propertyId !== propertyId || r.source !== source) { next.push(r); continue; }
    const seen = current.get(r.key);
    if (seen) {
      current.delete(r.key);
      next.push({ ...r, ...seen, lastSeen: at, missingSince: null });
    } else if (r.missingSince) {
      next.push(r);
    } else if (!r.isBlocked || r.checkout <= today) {
      next.push({ ...r, missingSince: at });
    } else if (r.checkin < today) {
      next.push({ ...r, checkout: today, nights: nightsBetween(parseYmd(r.checkin), parseYmd(today)), missingSince: at });
    }
  }
  for (const seen of current.values()) next.push({ ...seen, firstSeen: at, lastSeen: at, missingSince: null });
  return next;
}

// "booked" until check-out, then "completed"; or "cancelled".
function historyStatus(r, now = new Date()) {
  if (r.missingSince && localYmd(new Date(r.missingSince)) < r.checkout) return "cancelled";
  return r.checkout <= localYmd(now) ? "completed" : "booked";
}

class BookingHistory {
  constructor(filePath) {
    this.filePath = filePath;
  }

  // Read every time rather than kept in memory, so a repaired or
  // hand-edited file is picked up without a restart.
  load() {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return [];
      throw new HistoryFileError(e.message);
    }
    const ok = data && Array.isArray(data.bookings) &&
      data.bookings.every(r => r && isValidYmd(r.checkin) && isValidYmd(r.checkout));
    if (!ok) throw new HistoryFileError("not a StayView history file");
    return data.bookings;
  }

  // Write to a temporary file and rename it, so a crash mid-save can't
  // leave a half-written history.
  save(bookings) {
    const tmp = this.filePath + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, bookings }, null, 2));
    fs.renameSync(tmp, this.filePath);
  }

  // Never throws: a problem with the history must not stop a feed refresh
  // or a direct booking.
  record(propertyId, source, bookings) {
    try {
      this.save(recordSource(this.load(), { propertyId, source, bookings }));
    } catch (e) {
      console.error(`[history] ${this.filePath} could not be ${e instanceof HistoryFileError ? "read" : "saved"} (${e.message}). ` +
        `Nothing was recorded for ${propertyId}:${source}; the file has not been changed.`);
    }
  }

  // Which of these stays are back after a gap in the platform's calendar, so
  // they aren't new. Call it before record(), which clears missingSince.
  // Kept narrow, because missing a new booking is worse than repeating an old
  // one: gone for a longer time or back with other dates counts as new, and
  // so does everything if the history can't be read.
  returning(propertyId, source, bookings, now = new Date()) {
    let records;
    try {
      records = this.load().filter(r => r.propertyId === propertyId && r.source === source && !r.isBlocked && r.missingSince);
    } catch (e) {
      return [];
    }
    return bookings.filter(b => {
      const checkin = localYmd(b.start), checkout = localYmd(b.end);
      const key = historyKey(b, checkin, checkout);
      return records.some(r => {
        const goneMs = now - new Date(r.missingSince);
        return r.key === key && r.checkin === checkin && r.checkout === checkout && goneMs >= 0 && goneMs < RETURNING_WITHIN_MS;
      });
    });
  }

  // For /api/history: earliest check-in first, without the booking keys.
  list(now = new Date()) {
    const records = this.load();
    const since = records.map(r => r.firstSeen).filter(Boolean).sort()[0] || null;
    const bookings = records
      .map(({ key, missingSince, ...r }) => ({ ...r, status: historyStatus({ ...r, missingSince }, now) }))
      .sort((a, b) => (a.checkin < b.checkin ? -1 : a.checkin > b.checkin ? 1 : 0));
    return { since, bookings };
  }
}

module.exports = { recordSource, historyStatus, BookingHistory, HistoryFileError };
