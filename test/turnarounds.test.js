// Which same-day turnarounds the booking list warns about in advance (#62)
const test = require("node:test");
const assert = require("node:assert");
const { findTurnarounds, upcomingSwaps } = require("../js/shared.js");

const day = d => new Date(2027, 4, d);
const stay = (from, to, extra = {}) => ({ propertyId: 1, start: day(from), end: day(to), isBlocked: false, ...extra });
const days = (all, b, today) => upcomingSwaps(findTurnarounds(all), b, day(today), 7).map(s => s.days);

test("a swap is announced 1 to 7 days ahead, for both guests", () => {
  const a = stay(1, 10), b = stay(10, 12), all = [a, b];
  for (const guest of all) {
    assert.deepStrictEqual(days(all, guest, 2), []);
    assert.deepStrictEqual(days(all, guest, 3), [7]);
    assert.deepStrictEqual(days(all, guest, 9), [1]);
    assert.deepStrictEqual(days(all, guest, 10), []);   // the day itself has its own banner
  }
});

test("a checkout with nobody arriving, a block, another property or an event with no nights is no swap", () => {
  const a = stay(1, 10);
  for (const next of [stay(11, 12), stay(10, 12, { isBlocked: true }), stay(10, 12, { propertyId: 2 }), stay(10, 10)]) {
    assert.deepStrictEqual(days([a, next], a, 8), []);
  }
});

test("a guest between two swaps gets both, earliest first", () => {
  const all = [stay(1, 5), stay(5, 8), stay(8, 10)];
  assert.deepStrictEqual(days(all, all[1], 4), [1, 4]);
  assert.deepStrictEqual(days(all, all[1], 6), [2]);
});
