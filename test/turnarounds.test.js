// Which same-day turnarounds the booking list warns about in advance (#62)
const test = require("node:test");
const assert = require("node:assert");
const { findTurnarounds, upcomingSwap } = require("../js/shared.js");

const day = d => new Date(2027, 4, d);
const stay = (from, to, extra = {}) => ({ propertyId: 1, start: day(from), end: day(to), isBlocked: false, ...extra });
const days = (all, b, today) => { const s = upcomingSwap(findTurnarounds(all), b, day(today), 7); return s && s.days; };

test("a swap is announced 1 to 7 days ahead, for both guests", () => {
  const a = stay(1, 10), b = stay(10, 12), all = [a, b];
  for (const guest of all) {
    assert.strictEqual(days(all, guest, 2), null);
    assert.strictEqual(days(all, guest, 3), 7);
    assert.strictEqual(days(all, guest, 9), 1);
    assert.strictEqual(days(all, guest, 10), null);   // the day itself has its own banner
  }
});

test("a checkout with nobody arriving, a block or another property is no swap", () => {
  const a = stay(1, 10);
  for (const next of [stay(11, 12), stay(10, 12, { isBlocked: true }), stay(10, 12, { propertyId: 2 })]) {
    assert.strictEqual(days([a, next], a, 8), null);
  }
});

test("between two swaps, the arrival's still counts once the checkout is too far off", () => {
  const all = [stay(1, 5), stay(5, 20), stay(20, 22)];
  assert.strictEqual(days(all, all[1], 3), 2);
  assert.strictEqual(days(all, all[1], 14), 6);
});
