const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { recordSource, historyStatus, BookingHistory, HistoryFileError } = require("../history.js");
const { parseYmd } = require("../js/shared.js");

const at = (ymd, hour = 9) => { const d = parseYmd(ymd); d.setHours(hour); return d; };
const stay = (uid, checkin, checkout, isBlocked = false) =>
  ({ uid, start: parseYmd(checkin), end: parseYmd(checkout), isBlocked, summary: "Secret Guest" });
const read = (records, day, bookings, source = "airbnb", propertyId = 1) =>
  recordSource(records, { propertyId, source, bookings, now: typeof day === "string" ? at(day) : day });

const A = stay("a", "2026-12-15", "2026-12-18");

test("a stay is recorded once and lastSeen moves on", () => {
  let r = read([], "2026-12-13", [A]);
  r = read(r, "2026-12-14", [A]);
  assert.equal(r.length, 1);
  assert.equal(r[0].firstSeen, at("2026-12-13").toISOString());
  assert.equal(r[0].lastSeen, at("2026-12-14").toISOString());
  assert.equal(historyStatus(r[0], at("2026-12-14")), "booked");
});

test("gone on or after check-out is completed", () => {
  for (const day of ["2026-12-18", "2026-12-19"]) {
    const r = read(read([], "2026-12-13", [A]), day, []);
    assert.equal(historyStatus(r[0], at("2026-12-20")), "completed");
  }
});

test("gone before check-out is cancelled, and stays cancelled", () => {
  let r = read(read([], "2026-12-13", [A]), "2026-12-14", []);
  r = read(r, "2026-12-30", []);
  assert.equal(r[0].missingSince, at("2026-12-14").toISOString());
  assert.equal(historyStatus(r[0], at("2026-12-30")), "cancelled");
});

test("still in the feed after check-out is completed", () => {
  const r = read([], "2026-12-20", [A]);
  assert.equal(historyStatus(r[0], at("2026-12-20")), "completed");
});

test("a stay that comes back after a glitch is not cancelled", () => {
  let r = read(read([], "2026-12-13", [A]), at("2026-12-14", 8), []);
  r = read(r, at("2026-12-14", 10), [A]);
  assert.equal(r.length, 1);
  assert.equal(historyStatus(r[0], at("2026-12-14")), "booked");
});

test("changed dates update the same stay", () => {
  const r = read(read([], "2026-12-13", [A]), "2026-12-14", [stay("a", "2026-12-15", "2026-12-20")]);
  assert.equal(r.length, 1);
  assert.equal(r[0].checkout, "2026-12-20");
  assert.equal(r[0].nights, 5);
});

test("other sources and properties are left alone", () => {
  let r = read([], "2026-12-13", [A]);
  r = read(r, "2026-12-13", [A], "airbnb", 2);
  r = read(r, "2026-12-14", [], "booking");
  r = read(r, "2026-12-14", [], "airbnb", 2);
  assert.deepEqual(r.map(x => [x.propertyId, historyStatus(x, at("2026-12-14"))]), [[1, "booked"], [2, "cancelled"]]);
});

test("a block removed before it starts is forgotten, part-way it ends that day", () => {
  const b = stay("b", "2026-12-15", "2026-12-20", true);
  assert.deepEqual(read(read([], "2026-12-13", [b]), "2026-12-14", []), []);
  const [r] = read(read([], "2026-12-13", [b]), "2026-12-17", []);
  assert.deepEqual([r.checkout, r.nights, historyStatus(r, at("2026-12-17"))], ["2026-12-17", 2, "completed"]);
});

test("Airbnb's moving end-of-calendar block leaves nothing behind", () => {
  let r = read([], "2026-12-13", [stay("x", "2027-12-13", "2027-12-14", true)]);
  r = read(r, "2026-12-14", [stay("x", "2027-12-14", "2027-12-15", true)]);
  assert.deepEqual(r.map(x => x.checkin), ["2027-12-14"]);
});

test("file: saves, lists without keys or guest names, starts empty when missing", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stayview-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const h = new BookingHistory(path.join(dir, "h.json"));
  assert.deepEqual(h.list(), { since: null, bookings: [] });
  h.record(1, "lekkeslaap", [{ ...A, uid: "" }]);
  assert.doesNotMatch(fs.readFileSync(h.filePath, "utf8"), /secret/i);
  const { since, bookings } = h.list(at("2026-12-14"));
  assert.ok(since);
  assert.deepEqual(Object.keys(bookings[0]).sort(),
    ["checkin", "checkout", "firstSeen", "isBlocked", "lastSeen", "nights", "propertyId", "source", "status"]);
  assert.deepEqual(fs.readdirSync(dir), ["h.json"]);
});

test("file: an unreadable history is never overwritten", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stayview-"));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  t.mock.method(console, "error", () => {});
  const h = new BookingHistory(path.join(dir, "h.json"));
  for (const bad of ["", "{bad", "[]", '{"bookings":[{"checkin":"soon"}]}']) {
    fs.writeFileSync(h.filePath, bad);
    h.record(1, "airbnb", [A]);
    assert.equal(fs.readFileSync(h.filePath, "utf8"), bad);
    assert.throws(() => h.list(), HistoryFileError);
  }
  assert.equal(console.error.mock.callCount(), 4);
});
