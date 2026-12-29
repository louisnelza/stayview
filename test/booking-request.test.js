const test = require("node:test");
const assert = require("node:assert");
const { RateLimiter, parseBookingRequest } = require("../booking-request.js");

const good = { name: " Jane ", email: "jane@example.com", phone: "", guests: "2", checkin: "2099-01-01", checkout: "2099-01-03", message: "" };
const parse = (changes = {}) => parseBookingRequest(JSON.stringify({ ...good, ...changes }), 4);

test("a normal request is accepted, with text trimmed and guests as a number", () => {
  assert.deepStrictEqual(parse(), { ...good, name: "Jane", guests: 2 });
  assert.strictEqual(parse({ guests: undefined, phone: undefined, message: null }).guests, 1);
  assert.strictEqual(parse({ message: "x".repeat(2000) }).message.length, 2000);
});

test("bad details are refused with a 400", () => {
  for (const changes of [
    { name: "" }, { name: "   " }, { name: "x".repeat(101) }, { name: { a: 1 } },
    { email: "" }, { email: "nope" }, { phone: "1".repeat(41) }, { message: 5 }, { message: "x".repeat(2001) },
    { guests: 0 }, { guests: 5 }, { guests: -1 }, { guests: 1.5 }, { guests: "many" }, { guests: {} },
  ]) {
    assert.throws(() => parse(changes), { status: 400 }, JSON.stringify(changes).slice(0, 60));
  }
  for (const json of ["", "not json", "null", "[]", "5"]) {
    assert.throws(() => parseBookingRequest(json, 4), { status: 400 }, json);
  }
});

test("the limit is per address and clears as time passes", () => {
  const limiter = new RateLimiter(2, 1000);
  assert.deepStrictEqual([0, 1, 2].map(t => limiter.allow("a", t)), [true, true, false]);
  assert.strictEqual(limiter.allow("b", 3), true);
  assert.strictEqual(limiter.allow("a", 1000), true);
  limiter.allow("c", 5000);
  assert.deepStrictEqual([...limiter.times.keys()], ["c"]);
});
