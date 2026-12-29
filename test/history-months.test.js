const test = require("node:test");
const assert = require("node:assert/strict");
const { historyMonths, latestHistoryYear, parseYmd, nightsBetween } = require("../js/shared.js");

const stay = (checkin, checkout, extra = {}) => {
  const start = parseYmd(checkin), end = parseYmd(checkout);
  return { source: "airbnb", propertyId: 1, isBlocked: false, start, end, nights: nightsBetween(start, end), ...extra };
};
const NOW = parseYmd("2027-02-10");
const months = (entries, since = "2026-12-13", ids = [1]) => historyMonths(entries, ids, since && parseYmd(since), NOW);
const brief = ms => ms.map(m => [`${m.year}-${m.month + 1}`, m.state, m.nights, m.stays.length]);

test("nights count in their own month, the stay in its check-in month", () => {
  assert.deepEqual(brief(months([stay("2026-12-30", "2027-01-02")])), [
    ["2027-2", "current", 0, 0], ["2027-1", "complete", 1, 0], ["2026-12", "partial", 2, 1],
  ]);
});

test("stays still under way or ahead are left out; one that ended today counts", () => {
  const [feb] = months([stay("2027-02-08", "2027-02-10"), stay("2027-02-09", "2027-02-12"), stay("2027-02-20", "2027-02-22")]);
  assert.deepEqual([feb.nights, feb.stays.length], [2, 1]);
});

test("an empty recorded month is kept, an empty unrecorded one is not", () => {
  assert.deepEqual(brief(months([stay("2026-10-01", "2026-10-03")])), [
    ["2027-2", "current", 0, 0], ["2027-1", "complete", 0, 0], ["2026-10", "partial", 2, 1],
  ]);
});

test("blocks show on the strip but are not booked nights", () => {
  const jan = months([stay("2027-01-04", "2027-01-06", { isBlocked: true }), stay("2027-01-05", "2027-01-07")])[1];
  assert.equal(jan.nights, 2);
  assert.equal(jan.strips[0].nights[3].entry.isBlocked, true);
  assert.equal(jan.strips[0].nights[4].entry.isBlocked, false);
});

test("a night claimed twice counts once; properties count separately", () => {
  const jan = months([stay("2027-01-04", "2027-01-06"), stay("2027-01-05", "2027-01-07", { source: "booking" }),
    stay("2027-01-04", "2027-01-05", { propertyId: 2 })], "2026-12-13", [1, 2])[1];
  assert.equal(jan.nights, 4);
});

test("no history and no stays", () => {
  assert.deepEqual(brief(months([], null)), [["2027-2", "current", 0, 0]]);
});

test("the page opens on the latest year with something in it", () => {
  const stay = { propertyId: 1, source: "airbnb", start: parseYmd("2026-12-10"), end: parseYmd("2026-12-13"), nights: 3, isBlocked: false };
  const newYearsDay = parseYmd("2027-01-01");
  assert.equal(latestHistoryYear(historyMonths([stay], [1], parseYmd("2026-11-01"), newYearsDay)), 2026);
  const january = { ...stay, start: parseYmd("2027-01-02"), end: parseYmd("2027-01-04"), nights: 2 };
  assert.equal(latestHistoryYear(historyMonths([stay, january], [1], parseYmd("2026-11-01"), parseYmd("2027-01-05"))), 2027);
  assert.equal(latestHistoryYear(historyMonths([], [1], newYearsDay, newYearsDay)), 2027);
});
