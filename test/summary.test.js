const test = require("node:test");
const assert = require("node:assert/strict");
const { parseSummaryRange, summariseProperty } = require("../summary.js");

const NOW = new Date(2026, 11, 1, 9, 0, 0);
const HOUR = 60 * 60 * 1000;

// events: [checkin, checkout, summary]
const ical = events => ["BEGIN:VCALENDAR", ...events.flatMap(([start, end, summary], i) => [
  "BEGIN:VEVENT", `UID:secret-uid-${i}`, `DTSTART;VALUE=DATE:${start.replace(/-/g, "")}`,
  `DTEND;VALUE=DATE:${end.replace(/-/g, "")}`, `SUMMARY:${summary}`, "END:VEVENT",
]), "END:VCALENDAR"].join("\r\n");

const feed = (platform, events, ageHours = 1) =>
  ({ platform, text: ical(events), fetchedAt: new Date(NOW - ageHours * HOUR) });

const summarise = (feeds, { directBookings = [], from = "2026-12-01", to = "2026-12-31" } = {}) =>
  summariseProperty({ property: { id: 1, name: "Cottage" }, feeds, directBookings, from, to, staleAfterMs: 4 * HOUR, now: NOW });

const RESERVED = "Reserved", CLOSED = "CLOSED - Not available", BLOCKED = "Airbnb (Not available)";

test("same-day swap is one turnover, marked as a swap", () => {
  const s = summarise([
    feed("airbnb", [["2026-12-02", "2026-12-05", RESERVED]]),
    feed("booking", [["2026-12-05", "2026-12-08", CLOSED]]),
  ]);
  assert.deepEqual(s.turnovers, [
    { date: "2026-12-05", sameDaySwap: true },
    { date: "2026-12-08", sameDaySwap: false },
  ]);
  assert.deepEqual(s.gaps, []);
});

test("one-night gap, with the arrival after it not counted as a turnover", () => {
  const s = summarise([feed("airbnb", [["2026-12-02", "2026-12-05", RESERVED], ["2026-12-06", "2026-12-08", RESERVED]])]);
  assert.deepEqual(s.gaps, [{ checkin: "2026-12-05", checkout: "2026-12-06", nights: 1 }]);
  assert.ok(s.openNights.includes("2026-12-05"));
  assert.deepEqual(s.turnovers.map(t => t.date), ["2026-12-05", "2026-12-08"]);
});

test("cancelled stay frees its nights", () => {
  const kept = ["2026-12-02", "2026-12-04", RESERVED];
  const before = summarise([feed("airbnb", [kept, ["2026-12-10", "2026-12-12", RESERVED]])]);
  const after = summarise([feed("airbnb", [kept])]);
  assert.ok(!before.openNights.includes("2026-12-10"));
  assert.deepEqual(after.openNights.filter(d => !before.openNights.includes(d)), ["2026-12-10", "2026-12-11"]);
  assert.equal(after.stays.length, 1);
});

test("stale feed is still used, and marked", () => {
  const s = summarise([feed("airbnb", [["2026-12-02", "2026-12-05", RESERVED]], 5)]);
  assert.equal(s.feeds[0].stale, true);
  assert.equal(s.complete, true);
  assert.equal(s.stays.length, 1);
});

test("unreadable feed or bookings.json makes the result incomplete", () => {
  for (const text of [null, "<html>Link expired</html>"]) {
    const s = summarise([{ platform: "airbnb", text, fetchedAt: text && NOW }, feed("booking", [])]);
    assert.equal(s.complete, false);
    assert.deepEqual(s.feeds[0], { platform: "airbnb", readable: false, lastFetchedAt: null, stale: null });
  }
  assert.equal(summarise([feed("airbnb", [])], { directBookings: null }).complete, false);
  assert.equal(summarise([feed("airbnb", [])]).complete, true);
});

test("a stay synced to another platform as a block is counted once", () => {
  const s = summarise([
    feed("booking", [["2026-12-02", "2026-12-05", CLOSED]]),
    feed("airbnb", [["2026-12-02", "2026-12-07", BLOCKED]]),
    feed("lekkeslaap", [["2026-12-05", "2026-12-07", "Blocked dates"]]),
  ]);
  assert.equal(s.stays.length, 1);
  assert.deepEqual(s.blocks, [{ checkin: "2026-12-05", checkout: "2026-12-07", nights: 2 }]);
  assert.deepEqual(s.overlappingNights, []);
});

test("open nights next to a block are not a gap between stays", () => {
  const s = summarise([feed("airbnb", [
    ["2026-12-02", "2026-12-04", RESERVED], ["2026-12-05", "2026-12-06", BLOCKED], ["2026-12-07", "2026-12-09", RESERVED],
  ])]);
  assert.deepEqual(s.gaps, []);
});

test("double booking shows up in overlappingNights", () => {
  const s = summarise([feed("airbnb", [["2026-12-02", "2026-12-05", RESERVED]])],
    { directBookings: [{ checkin: "2026-12-04", checkout: "2026-12-06" }] });
  assert.deepEqual(s.overlappingNights, ["2026-12-04"]);
});

test("range edges: both days included, stays keep their full dates", () => {
  const s = summarise([feed("airbnb", [["2026-12-02", "2026-12-05", RESERVED], ["2026-12-08", "2026-12-12", RESERVED]])],
    { from: "2026-12-05", to: "2026-12-08" });
  assert.deepEqual(s.stays.map(x => x.checkin), ["2026-12-08"]);
  assert.equal(s.stays[0].checkout, "2026-12-12");
  assert.deepEqual(s.openNights, ["2026-12-05", "2026-12-06", "2026-12-07"]);
  assert.deepEqual(s.turnovers.map(t => t.date), ["2026-12-05"]);
});

test("past nights are never open, and gaps start today at the earliest", () => {
  const s = summarise([feed("airbnb", [["2026-11-25", "2026-11-28", RESERVED], ["2026-12-03", "2026-12-05", RESERVED]])],
    { from: "2026-11-20", to: "2026-12-04" });
  assert.deepEqual(s.openNights, ["2026-12-01", "2026-12-02"]);
  assert.deepEqual(s.gaps, [{ checkin: "2026-12-01", checkout: "2026-12-03", nights: 2 }]);
});

test("guest details and references are left out", () => {
  const s = summarise(
    [feed("lekkeslaap", [["2026-12-02", "2026-12-05", "Reference: LS-SECRET \\nCustomer: Secret Guest \\nEmail: secret@example.com"]])],
    { directBookings: [{ uid: "direct-secret", name: "Secret Guest", email: "secret@example.com", checkin: "2026-12-10", checkout: "2026-12-12" }] });
  assert.equal(s.stays.length, 2);
  assert.doesNotMatch(JSON.stringify(s), /secret/i);
});

test("range validation", () => {
  const range = (from, to) => parseSummaryRange(from, to, "2026-12-01");
  assert.deepEqual(range(null, null), { from: "2026-12-01", to: "2027-03-01" });
  assert.deepEqual(range("2026-12-05", "2026-12-05"), { from: "2026-12-05", to: "2026-12-05" });
  assert.ok(range("2026-01-01", "2027-01-01").to);      // 366 days
  assert.ok(range("2026-01-01", "2027-01-02").error);   // 367 days
  assert.ok(range("2026-02-30", null).error);
  assert.ok(range("", null).error);
  assert.ok(range("2026-12-05", "2026-12-04").error);
});
