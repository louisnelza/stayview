// ── bookings-file.js ─────────────────────────────────────────
// Reads and writes bookings.json, the list of direct bookings.

const fs = require("fs");
const { isValidYmd } = require("./js/shared.js");

// bookings.json exists but can't be used as a list of bookings — for
// example a typo after editing it by hand. It must never be treated as
// empty: the next save would overwrite it and lose every direct booking.
class BookingsFileError extends Error {}

// What is wrong with one entry, or null. A booking whose dates can't be read
// would leave its nights open to other guests, so it can't just be skipped.
function bookingProblem(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return "is not a booking";
  for (const field of ["checkin", "checkout"]) {
    if (!isValidYmd(b[field])) return `needs a real "${field}" date written as YYYY-MM-DD`;
  }
  if (b.checkout <= b.checkin) return `has a "checkout" date that is not after "checkin"`;
  return null;
}

// No file yet means no direct bookings. Throws BookingsFileError if the file
// exists but can't be read, isn't a list, or has an entry that can't be used.
function readBookingsFile(file) {
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch(e) {
    if (e.code === "ENOENT") return [];
    throw new BookingsFileError("it could not be read as JSON");
  }
  if (!Array.isArray(data)) throw new BookingsFileError("it is not a list of bookings");
  data.forEach((b, i) => {
    const problem = bookingProblem(b);
    if (problem) throw new BookingsFileError(`booking ${i + 1} in the file ${problem}`);
  });
  return data;
}

// Write to a temporary file, then rename it over bookings.json, so a crash
// or power cut mid-save leaves either the old file or the new one, never a
// half-written one. The file holds guests' contact details: a new one is
// readable by its owner only, and an existing one keeps its permissions.
function writeBookingsFile(file, bookings) {
  const tmp = file + ".tmp";
  let mode = 0o600;
  try { mode = fs.statSync(file).mode & 0o777; } catch(e) { if (e.code !== "ENOENT") throw e; }
  fs.rmSync(tmp, { force: true });   // left by an earlier crash
  fs.writeFileSync(tmp, JSON.stringify(bookings, null, 2), { mode: 0o600 });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, file);
}

module.exports = { BookingsFileError, readBookingsFile, writeBookingsFile };
