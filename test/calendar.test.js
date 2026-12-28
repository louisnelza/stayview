const test = require("node:test");
const assert = require("node:assert/strict");
const { calendarNight, sameCalendarRun, parseYmd } = require("../js/shared.js");

const entry = (source, checkin, checkout, isBlocked = false) =>
  ({ source, isBlocked, start: parseYmd(checkin), end: parseYmd(checkout) });
const night = (entries, d) => calendarNight(entries, parseYmd(d));

const A = entry("booking", "2026-12-24", "2026-12-28");
const B = entry("booking", "2026-12-28", "2026-12-30");

test("same-day changeover on one platform shows both guests", () => {
  assert.deepEqual(night([A, B], "2026-12-28"), { kind: "stay", entry: B, leaving: A });
  assert.deepEqual(night([A, B], "2026-12-27"), { kind: "stay", entry: A, leaving: null });
  assert.deepEqual(night([A, B], "2026-12-29"), { kind: "stay", entry: B, leaving: null });
  assert.equal(night([A, B], "2026-12-30"), null);
});

test("two stays on one night are a double booking, even on one platform", () => {
  const clash = entry("booking", "2026-12-26", "2026-12-29");
  assert.deepEqual(night([A, clash], "2026-12-26"), { kind: "double", stays: [A, clash] });
  assert.equal(night([A, clash], "2026-12-25").kind, "stay");
  assert.deepEqual(night([A, clash], "2026-12-28"), { kind: "stay", entry: clash, leaving: null });
});

test("a matching block on another platform is not a double booking", () => {
  const block = entry("airbnb", "2026-12-24", "2026-12-28", true);
  assert.deepEqual(night([block, A], "2026-12-25"), { kind: "stay", entry: A, leaving: null });
  assert.deepEqual(night([block], "2026-12-25"), { kind: "blocked", entry: block });
});

test("a block ending or starting on the day is not a changeover", () => {
  const before = entry("airbnb", "2026-12-20", "2026-12-24", true);
  const after = entry("airbnb", "2026-12-28", "2026-12-31", true);
  assert.equal(night([before, A], "2026-12-24").leaving, null);
  assert.deepEqual(night([A, after], "2026-12-28"), { kind: "blocked", entry: after });
});

test("runs join within a stay and across a changeover, and end elsewhere", () => {
  const block = entry("airbnb", "2026-12-30", "2027-01-02", true);
  const all = [A, B, block];
  const joined = d => {
    const next = parseYmd(d);
    next.setDate(next.getDate() + 1);
    return sameCalendarRun(night(all, d), calendarNight(all, next));
  };
  assert.equal(joined("2026-12-23"), false); // open night, then a stay
  assert.equal(joined("2026-12-24"), true);  // same stay
  assert.equal(joined("2026-12-27"), true);  // into the changeover day
  assert.equal(joined("2026-12-28"), true);  // out of the changeover day
  assert.equal(joined("2026-12-29"), false); // stay, then a block
  assert.equal(joined("2026-12-30"), true);  // same block
  assert.equal(joined("2027-01-01"), false); // block, then an open night
});
