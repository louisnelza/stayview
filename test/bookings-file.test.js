const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { BookingsFileError, readBookingsFile, writeBookingsFile } = require("../bookings-file.js");

const good = { uid: "direct-1", name: "Test", checkin: "2027-01-05", checkout: "2027-01-08" };

function inTempDir(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stayview-"));
  try { run(path.join(dir, "bookings.json"), dir); } finally { fs.rmSync(dir, { recursive: true }); }
}

test("no file means no bookings; a saved list reads back the same", () => inTempDir((file, dir) => {
  assert.deepEqual(readBookingsFile(file), []);
  writeBookingsFile(file, [good]);
  assert.deepEqual(readBookingsFile(file), [good]);
  assert.deepEqual(fs.readdirSync(dir), ["bookings.json"]);
}));

test("anything that can't be used is an error and the file is left alone", () => {
  const cases = [
    ["[{bad", /JSON/],
    ['{"a":1}', /not a list/],
    ["[null]", /booking 1 in the file is not a booking/],
    [JSON.stringify([good, { ...good, checkin: "2027-1-5" }]), /booking 2 in the file needs a real "checkin"/],
    [JSON.stringify([{ ...good, checkout: "2027-02-30" }]), /real "checkout"/],
    [JSON.stringify([{ ...good, checkout: "2027-01-05" }]), /not after "checkin"/],
  ];
  for (const [text, message] of cases) {
    inTempDir(file => {
      fs.writeFileSync(file, text);
      assert.throws(() => readBookingsFile(file), e => e instanceof BookingsFileError && message.test(e.message), text);
      assert.equal(fs.readFileSync(file, "utf8"), text);
    });
  }
});

test("saving keeps the file private", { skip: process.platform === "win32" }, () => inTempDir(file => {
  const mode = () => fs.statSync(file).mode & 0o777;
  writeBookingsFile(file, [good]);
  assert.equal(mode(), 0o600);
  fs.chmodSync(file, 0o640);
  fs.writeFileSync(file + ".tmp", "left by a crash", { mode: 0o644 });
  writeBookingsFile(file, []);
  assert.equal(mode(), 0o640);
}));
