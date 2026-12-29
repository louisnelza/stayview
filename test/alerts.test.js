// Nothing here contacts Telegram: https is replaced, in the server too.
// All data is made up.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { spawn } = require("node:child_process");
const { AlertQueue, alertText, turnaroundReminder } = require("../alerts.js");
const { telegramSettings, sendTelegram, testTelegram } = require("../telegram.js");

const ROOT = path.join(__dirname, "..");
const TOKEN = "123456:SECRET-token_x";
const stay = (y = 2099) => ({ start: new Date(y, 4, 1), end: new Date(y, 4, 3), nights: 2, summary: "Jane Guest", uid: "REF123" });

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stayview-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("an alert holds the platform, dates and nights, never the guest", () => {
  const text = alertText("airbnb", stay(), null);
  assert.match(text, /^New Airbnb booking\n.*1.* May 2099 to .*3.* May 2099\n2 nights$/);
  assert.ok(!/Jane|REF123/.test(text));
  assert.match(alertText("direct", { ...stay(), nights: 1 }, "Beach House"), /^New direct booking request\nBeach House\n.*\n1 night$/);
});

test("unsent alerts survive a restart and are sent once, in order", async t => {
  const file = path.join(tempDir(t), "pending-alerts.json");
  const down = new AlertQueue(file, () => async () => { throw new Error("offline"); });
  down.add("airbnb", [stay()], null);
  down.add("booking", [stay()], null);
  await down.flush();
  assert.strictEqual(down.pending.length, 2);

  const sent = [];
  const up = new AlertQueue(file, () => async text => { await new Promise(r => setTimeout(r, 5)); sent.push(text.split("\n")[0]); });
  await Promise.all([up.flush(), up.flush()]);
  await up.flush();
  assert.deepStrictEqual(sent, ["New Airbnb booking", "New Booking.com booking"]);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")), []);
});

test("stays that are over, and bookings made while alerts are off, are not sent", async t => {
  const file = path.join(tempDir(t), "pending-alerts.json");
  const sent = [];
  const q = new AlertQueue(file, () => async text => sent.push(text));
  q.add("airbnb", [stay(2020)], null);
  assert.strictEqual(fs.existsSync(file), false);
  q.pending.push({ text: "old", until: "2020-05-03" });
  await q.flush();
  assert.deepStrictEqual([sent, q.pending], [[], []]);

  const off = new AlertQueue(file, () => null);
  off.add("airbnb", [stay()], null);
  assert.strictEqual(off.pending.length, 0);
});

test("a stay that ends today is over; one that ends tomorrow is not", t => {
  const q = new AlertQueue(path.join(tempDir(t), "pending-alerts.json"), () => async () => {});
  const now = new Date(2099, 4, 3, 9);
  q.add("airbnb", [stay()], null, now);
  assert.strictEqual(q.pending.length, 0);
  q.add("airbnb", [{ ...stay(), end: new Date(2099, 4, 4) }], null, now);
  assert.strictEqual(q.pending.length, 1);
});

test("waiting alerts are retried without a calendar check", async t => {
  let up = false;
  const sent = [];
  const q = new AlertQueue(path.join(tempDir(t), "pending-alerts.json"), () => async text => { if (!up) throw new Error("offline"); sent.push(text); }, 20);
  const keepAlive = setInterval(() => {}, 1000);   // the retry timer doesn't
  t.after(() => clearInterval(keepAlive));
  q.add("airbnb", [stay()], null);
  await q.flush();
  assert.strictEqual(sent.length, 0);
  up = true;
  for (let i = 0; i < 100 && sent.length === 0; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepStrictEqual([sent.length, q.pending.length], [1, 0]);
});

test("retries slow down to once an hour, and speed up again after a success", async t => {
  const waits = [];
  t.mock.method(globalThis, "setTimeout", (fn, ms) => { waits.push(ms / 60000); return { unref() {} }; });
  let up = false;
  const q = new AlertQueue(path.join(tempDir(t), "pending-alerts.json"), () => async () => { if (!up) throw new Error("offline"); });
  q.add("airbnb", [stay()], null);
  for (let i = 0; i < 6; i++) await q.flush();
  assert.deepStrictEqual(waits, [5, 10, 20, 40, 60, 60]);
  up = true;
  await q.flush();
  up = false;
  q.add("airbnb", [stay()], null);
  await q.flush();
  assert.deepStrictEqual(waits.slice(6), [5]);
});

test("a message Telegram refuses doesn't hold up the others; an outage stops the round", async t => {
  const tried = [];
  let status = 400;
  const q = new AlertQueue(path.join(tempDir(t), "pending-alerts.json"), () => async text => {
    tried.push(text.split("\n")[0]);
    if (text.includes("Airbnb")) throw Object.assign(new Error("no"), { status });
  });
  q.add("airbnb", [stay()], null);
  q.add("booking", [stay()], null);
  await q.flush();
  assert.deepStrictEqual([tried.length, q.pending.length], [2, 1]);
  assert.match(q.pending[0].text, /Airbnb/);
  status = 429;
  q.add("booking", [stay()], null);
  await q.flush();
  assert.deepStrictEqual([tried.length, q.pending.length], [3, 2]);
});

test("a damaged file of unsent alerts doesn't stop StayView", t => {
  const file = path.join(tempDir(t), "pending-alerts.json");
  for (const text of ["not json", "{}", "null"]) {
    fs.writeFileSync(file, text);
    assert.deepStrictEqual(new AlertQueue(file, () => null).pending, []);
  }
});

test("settings: off by default, and problems never show the token", () => {
  assert.deepStrictEqual(telegramSettings({}), { problem: null });
  assert.strictEqual(telegramSettings({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "-42" }).chatId, "-42");
  for (const env of [{ TELEGRAM_BOT_TOKEN: TOKEN }, { TELEGRAM_CHAT_ID: "42" }, { TELEGRAM_BOT_TOKEN: "SECRET /x", TELEGRAM_CHAT_ID: "42" }]) {
    const { problem, chatId } = telegramSettings(env);
    assert.ok(problem && !problem.includes("SECRET"));
    assert.strictEqual(chatId, undefined);
  }
});

// Sends https requests to a local server that answers as Telegram would
async function fakeTelegram(t, answer) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => { calls.push({ path: req.url, body: JSON.parse(body) }); answer(res); });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  t.mock.method(https, "request", (options, cb) => {
    assert.strictEqual(options.hostname, "api.telegram.org");
    return http.request({ ...options, hostname: "127.0.0.1", port: server.address().port }, cb);
  });
  return calls;
}
const reply = (status, data) => res => { res.writeHead(status); res.end(typeof data === "string" ? data : JSON.stringify(data)); };

test("sending: the right request, and failures that never show the token", async t => {
  const settings = { token: TOKEN, chatId: "42" };
  await t.test("sent", async t => {
    const calls = await fakeTelegram(t, reply(200, { ok: true, result: {} }));
    await sendTelegram(settings, "Hé <b>");
    assert.deepStrictEqual(calls, [{ path: `/bot${TOKEN}/sendMessage`, body: { chat_id: "42", text: "Hé <b>" } }]);
  });
  for (const [name, answer, expected] of [
    ["refused", reply(401, { ok: false, description: "Unauthorized" }), /401: Unauthorized/],
    ["not Telegram", reply(502, "<html>"), /answered 502/],
    ["dropped", res => res.destroy(), /./],
    ["dropped part-way", res => { res.writeHead(200, { "Content-Length": 99 }); res.write("{"); setTimeout(() => res.destroy(), 20); }, /Connection lost/],
  ]) {
    await t.test(name, async t => {
      await fakeTelegram(t, answer);
      await assert.rejects(sendTelegram(settings, "x"), e => expected.test(e.message) && !e.message.includes("SECRET"));
    });
  }
});

test("a silent or endless answer is given up on", async t => {
  const settings = { token: TOKEN, chatId: "42" };
  await t.test("silent", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    t.mock.method(https, "request", () => {
      const req = new EventEmitter();
      req.end = () => {};
      req.destroy = e => { req.emit("error", e); req.emit("close"); };
      return req;
    });
    const sending = sendTelegram(settings, "x");
    t.mock.timers.tick(20 * 1000);
    await assert.rejects(sending, /took too long/);
  });
  await t.test("endless", async t => {
    await fakeTelegram(t, res => { res.writeHead(200); res.end("x".repeat(2 * 1024 * 1024)); });
    await assert.rejects(sendTelegram(settings, "x"), /too long/);
  });
});

test("a failed connection always gives a reason", async t => {
  t.mock.method(https, "request", options => {
    assert.ok(options.autoSelectFamilyAttemptTimeout >= 1000);
    const req = new EventEmitter();
    req.end = () => setImmediate(() => { req.emit("error", Object.assign(new AggregateError([]), { code: "ETIMEDOUT" })); req.emit("close"); });
    return req;
  });
  await assert.rejects(sendTelegram({ token: TOKEN, chatId: "42" }, "x"), /Could not connect \(ETIMEDOUT\)/);
});

test("--test-telegram lists chats until the chat ID is set, then sends", async t => {
  const lines = [];
  const log = line => lines.push(line);
  const calls = await fakeTelegram(t, reply(200, { ok: true, result: [{ message: { chat: { id: 42, first_name: "Ho\nst" } } }, { edited_message: {} }] }));
  assert.strictEqual(await testTelegram(telegramSettings({}), log), 1);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(await testTelegram(telegramSettings({ TELEGRAM_BOT_TOKEN: TOKEN }), log), 0);
  assert.match(lines.join("\n"), /TELEGRAM_CHAT_ID=42 {3}\(Ho st\)/);
  assert.strictEqual(await testTelegram(telegramSettings({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "42" }), log), 0);
  assert.deepStrictEqual(calls.map(c => c.path.split("/").pop()), ["getUpdates", "sendMessage"]);
  assert.ok(!lines.join("\n").includes("SECRET"));
});

// The real server, in a temporary folder. Calendars come from feed.ics and
// Telegram is down for as long as a file named "down" exists.
// If clock.txt exists, the server's clock starts at the time in it.
const PRELOAD = `
if (require("fs").existsSync("clock.txt")) {
  const RealDate = Date, shift = new RealDate(require("fs").readFileSync("clock.txt", "utf8")) - RealDate.now();
  globalThis.Date = class extends RealDate {
    constructor(...a) { a.length ? super(...a) : super(RealDate.now() + shift); }
    static now() { return RealDate.now() + shift; }
  };
}
const fs = require("fs"), https = require("https"), { EventEmitter } = require("events"), { PassThrough } = require("stream");
const answer = (cb, status, text) => { const res = new PassThrough(); res.statusCode = status; res.headers = {}; cb(res); res.end(text); };
https.get = (o, cb) => { const req = new EventEmitter(); setImmediate(() => { answer(cb, 200, fs.readFileSync("feed.ics", "utf8")); req.emit("close"); }); return req; };
https.request = (o, cb) => {
  const req = new EventEmitter();
  req.destroy = e => req.emit("error", e);
  req.end = body => setImmediate(() => {
    if (fs.existsSync("down")) return req.destroy(new Error("offline"));
    fs.appendFileSync("sent.txt", o.path + " " + body + "\\n");
    answer(cb, 200, '{"ok":true,"result":{}}');
  });
  return req;
};`;
const feed = (...events) => ["BEGIN:VCALENDAR", ...events.flatMap(([uid, from, to, summary]) =>
  ["BEGIN:VEVENT", `UID:${uid}`, `DTSTART;VALUE=DATE:${from}`, `DTEND;VALUE=DATE:${to}`, `SUMMARY:${summary}`, "END:VEVENT"]), "END:VCALENDAR"].join("\r\n");

const FIRST = ["a", "20990501", "20990503", "Reserved"];
async function startServer(t, config = "", files = {}, edit = code => code) {
  const dir = tempDir(t);
  const file = name => path.join(dir, name);
  for (const f of fs.readdirSync(ROOT)) if (/\.(js|html)$/.test(f)) fs.copyFileSync(path.join(ROOT, f), file(f));
  fs.cpSync(path.join(ROOT, "js"), file("js"), { recursive: true });
  const port = await new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const code = fs.readFileSync(file("server.js"), "utf8");
  fs.writeFileSync(file("server.js"), edit(code.replace("const PORT = 3456;", `const PORT = ${port};`)));
  fs.writeFileSync(file("preload.js"), PRELOAD);
  fs.writeFileSync(file(".env"), `PROPERTY_1_NAME=Test\nPROPERTY_1_AIRBNB=https://calendar.example/x.ics\nTELEGRAM_BOT_TOKEN=${TOKEN}\nTELEGRAM_CHAT_ID=42\n${config}`);
  fs.writeFileSync(file("feed.ics"), feed(FIRST));
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(file(name), text);

  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|TEMP|TMP|TMPDIR|HOME|USERPROFILE)$/i.test(k)));
  const child = spawn(process.execPath, ["--require", "./preload.js", "server.js"], { cwd: dir, env });
  let log = "";
  child.stdout.on("data", d => log += d);
  child.stderr.on("data", d => log += d);
  t.after(async () => { child.kill(); if (child.exitCode === null && child.signalCode === null) await new Promise(r => child.once("exit", r)); });

  const until = async (ok, what) => {
    for (let i = 0; i < 200; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 25)); }
    assert.fail(`${what}\n${log}`);
  };
  const base = `http://127.0.0.1:${port}`;
  const refresh = () => fetch(`${base}/calendars?force=1`).then(r => r.text());
  const sent = () => fs.existsSync(file("sent.txt")) ? fs.readFileSync(file("sent.txt"), "utf8").trim().split("\n").map(l => JSON.parse(l.slice(l.indexOf(" "))).text) : [];
  const waiting = () => fs.existsSync(file("pending-alerts.json")) ? JSON.parse(fs.readFileSync(file("pending-alerts.json"), "utf8")).length : 0;
  await until(() => log.includes("StayView running"), "The server did not start");
  return { base, file, until, refresh, sent, waiting, log: () => log };
}

test("the server alerts once for each new booking, retries, and never holds up a guest", async t => {
  const { base, file, until, refresh, sent, waiting, log } = await startServer(t);
  await until(() => log().includes("baseline set"), "The first read did not finish");
  assert.match(log(), /alerts go to Telegram/);

  // Telegram is down: the alert waits, and blocked dates don't cause one
  fs.writeFileSync(file("down"), "");
  fs.writeFileSync(file("feed.ics"), feed(FIRST, ["b", "20990601", "20990604", "Reserved"], ["c", "20990701", "20990704", "Airbnb (Not available)"]));
  await refresh();
  await until(() => log().includes("Not sent: offline"), "No failed attempt");
  assert.strictEqual(waiting(), 1);

  // A guest's request still goes through
  const booked = await fetch(`${base}/api/book`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Jane Guest", email: "jane@example.com", phone: "0821234567", guests: 2, checkin: "2099-08-01", checkout: "2099-08-02", message: "Hi" }),
  });
  assert.strictEqual(booked.status, 200);
  assert.deepStrictEqual([sent().length, waiting()], [0, 2]);

  // Back up: both arrive, once
  fs.rmSync(file("down"));
  await refresh();
  await until(() => sent().length === 2 && waiting() === 0, "The waiting alerts were not sent");
  await refresh();
  await new Promise(r => setTimeout(r, 200));
  assert.deepStrictEqual(sent().map(s => s.split("\n")[0]), ["New Airbnb booking", "New direct booking request"]);
  assert.ok(!/Jane|082|example/.test(sent().join()));

  // The token stays out of the log and the diagnostics page
  const debug = await fetch(`${base}/debug`).then(r => r.text());
  const config = await fetch(`${base}/config`).then(r => r.text());
  assert.ok(![log(), debug, config].some(text => text.includes("SECRET")));
});

test("a booking that leaves the calendar and comes back is not new", async t => {
  const { file, until, refresh, sent, log } = await startServer(t);
  await until(() => log().includes("baseline set"), "The first read did not finish");
  const b = ["b", "20990601", "20990604", "Reserved"];
  for (const events of [[FIRST, b], [FIRST], [FIRST, b], [b], [FIRST, b]]) {
    await new Promise(r => setTimeout(r, 5));
    fs.writeFileSync(file("feed.ics"), feed(...events));
    await refresh();
  }
  assert.strictEqual(log().split("back in the feed: 1").length - 1, 2);
  // A new booking still gets through afterwards, and so does the same ID
  // coming back with other dates
  const c = ["c", "20990701", "20990704", "Reserved"];
  for (const events of [[FIRST, b, c], [FIRST, c], [FIRST, c, ["b", "20990901", "20990904", "Reserved"]]]) {
    fs.writeFileSync(file("feed.ics"), feed(...events));
    await refresh();
  }
  await until(() => sent().length >= 3, "The alerts were not sent");
  assert.deepStrictEqual(sent().map(s => s.split("\n").length), [3, 3, 3]);   // one property, so no name
  assert.deepStrictEqual(sent().map(s => s.match(/ (Jun|Jul|Sept?) /)[1].slice(0, 3)), ["Jun", "Jul", "Sep"]);
});

test("alerts left from before a restart are sent at startup, with no calendar checks", async t => {
  const left = JSON.stringify([{ text: "left over", until: "2099-01-01" }]);
  const { until, sent } = await startServer(t, "POLL_INTERVAL_MINUTES=0\n", { "pending-alerts.json": left });
  await until(() => sent().length === 1, "The alert was not sent");
  assert.deepStrictEqual(sent(), ["left over"]);
});

test("with several properties, the alert says which one", async t => {
  const { file, until, refresh, sent, log } = await startServer(t, "PROPERTY_2_NAME=Second\nPROPERTY_2_AIRBNB=https://calendar.example/y.ics\n");
  await until(() => log().split("baseline set").length === 3, "The first read did not finish");
  fs.writeFileSync(file("feed.ics"), feed(FIRST, ["b", "20990601", "20990604", "Reserved"]));
  await refresh();
  await until(() => sent().length === 2, "The alerts were not sent");
  assert.deepStrictEqual(sent().map(s => s.split("\n")[1]).sort(), ["Second", "Test"]);
});

const on = (from, to, extra = {}) => ({ propertyId: 1, start: new Date(2027, 4, from), end: new Date(2027, 4, to), isBlocked: false, summary: "Jane Guest", uid: `REF${from}`, ...extra });

test("a same-day turnaround gives one reminder, from 09:00 the day before", () => {
  const swap = [on(1, 5), on(5, 8)];
  const at = (day, hour) => turnaroundReminder(1, swap, null, new Date(2027, 4, day, hour));
  assert.deepStrictEqual([at(3, 12), at(4, 8), at(5, 9)], [null, null, null]);
  const due = at(4, 9);
  assert.match(due.text, /^Same-day turnaround tomorrow\n.*5.* May 2027\nOne guest leaves and the next arrives\.$/);
  assert.ok(!/Jane|REF/.test(due.text));
  assert.strictEqual(due.until, "2027-05-05");
  assert.deepStrictEqual(at(4, 23), due);
  assert.match(turnaroundReminder(1, swap, "Beach House", new Date(2027, 4, 4, 9)).text, /tomorrow\nBeach House\n/);
});

test("no reminder without a guest on both sides, or for another property", () => {
  const eve = new Date(2027, 4, 4, 12);
  const remind = (...bookings) => turnaroundReminder(1, bookings, null, eve);
  assert.strictEqual(remind(on(1, 5)), null);
  assert.strictEqual(remind(on(1, 5), on(6, 8)), null);
  assert.strictEqual(remind(on(1, 5), on(5, 8, { isBlocked: true })), null);
  assert.strictEqual(remind(on(1, 5), on(5, 8, { propertyId: 2 })), null);
});

test("a reminder is sent once, even after a restart, and dropped when it is too late", async t => {
  const file = path.join(tempDir(t), "pending-alerts.json");
  const sent = [];
  const reminder = { key: "turnaround|1|2099-05-05", text: "tomorrow", until: "2099-05-05" };
  const open = () => new AlertQueue(file, () => async text => { sent.push(text); });
  const first = open();
  assert.deepStrictEqual([first.setReminders([reminder]), first.setReminders([reminder])], [true, false]);
  await first.flush();
  const second = open();
  assert.strictEqual(second.setReminders([reminder]), false);
  second.add("airbnb", [stay()], null);   // saving something else keeps the record
  await second.flush();
  const third = open();
  third.setReminders([reminder, { key: "old", text: "too late", until: "2020-01-01" }]);
  third.sentKeys.push({ sentKey: "older", until: "2020-01-01" });
  await third.flush();
  assert.deepStrictEqual(sent.map(s => s.split("\n")[0]), ["tomorrow", "New Airbnb booking"]);
  assert.deepStrictEqual(third.pending, []);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, "utf8")).map(a => a.sentKey), [reminder.key]);   // old records go
});

test("a reminder is dropped when its turnaround falls away, and takes no other alert with it", async t => {
  const reminder = { key: "turnaround|1|2099-05-05", text: "tomorrow", until: "2099-05-05" };
  const waiting = new AlertQueue(path.join(tempDir(t), "a.json"), () => async () => {});
  waiting.add("airbnb", [stay()], null);
  waiting.setReminders([reminder]);
  waiting.setReminders([]);
  assert.deepStrictEqual(waiting.pending.map(a => a.key), [undefined]);

  // It falls away while it is being sent: the alert behind it must still go
  const sent = [];
  const q = new AlertQueue(path.join(tempDir(t), "b.json"), () => async text => { if (sent.length === 0) q.setReminders([]); sent.push(text.split("\n")[0]); });
  q.setReminders([reminder]);
  q.add("airbnb", [stay()], null);
  await q.flush();
  assert.deepStrictEqual([sent, q.pending], [["tomorrow", "New Airbnb booking"], []]);
});

// Resolves once the reminder is sent and that is on record
const reminded = s => s.until(() => s.log().includes("Turnaround reminder sent") && fs.readFileSync(s.file("pending-alerts.json"), "utf8").includes("sentKey"), "The reminder was not sent");
const EVE = { "clock.txt": "2099-05-02T10:00:00" };   // FIRST ends on 3 May

test("the server sends the reminder once, with a direct booking on one side", async t => {
  const files = { ...EVE, "bookings.json": JSON.stringify([{ uid: "d1", name: "Jane Guest", checkin: "2099-05-03", checkout: "2099-05-06" }]) };
  const first = await startServer(t, "", files);
  await reminded(first);
  assert.strictEqual(first.sent().length, 1);
  assert.match(first.sent()[0], /^Same-day turnaround tomorrow\n.*3.* May 2099\n/);
  assert.ok(!/Jane/.test(first.sent().join()));
  // A restart reads the same file and stays quiet
  const again = await startServer(t, "", { ...files, "pending-alerts.json": fs.readFileSync(first.file("pending-alerts.json"), "utf8") });
  await again.until(() => again.log().includes("[server poll] Done"), "The first read did not finish");
  await new Promise(r => setTimeout(r, 200));
  assert.deepStrictEqual(again.sent(), []);
});

test("reminders also come from the timer, name the property and survive a broken bookings.json", async t => {
  const swap = feed(FIRST, ["b", "20990503", "20990506", "Reserved"]);
  const cache = JSON.stringify({ "2:airbnb": { result: { name: "airbnb", propertyId: 2, success: true, data: swap }, fetchedAt: "2099-05-02T07:00:00Z" } });
  const s = await startServer(t, "POLL_INTERVAL_MINUTES=0\nPROPERTY_2_NAME=Second\nPROPERTY_2_AIRBNB=https://calendar.example/y.ics\n",
    { ...EVE, "ical-cache.json": cache, "bookings.json": "not json" }, code => code.replace("10 * 60 * 1000;\nlet reminderTimer", "50;\nlet reminderTimer"));
  await reminded(s);
  await new Promise(r => setTimeout(r, 200));   // a few more checks
  assert.strictEqual(s.sent().length, 1);
  assert.match(s.sent()[0], /tomorrow\nSecond\n/);
  assert.ok(!s.log().includes("[bookings]"));   // the timer doesn't repeat the problem
});

test("repeated checks don't hurry the retries", async t => {
  const files = { ...EVE, "down": "", "pending-alerts.json": JSON.stringify([{ text: "waiting", until: "2099-06-01" }]) };
  const s = await startServer(t, "POLL_INTERVAL_MINUTES=0\n", files, code => code.replace("10 * 60 * 1000;\nlet reminderTimer", "20;\nlet reminderTimer"));
  await s.until(() => s.log().includes("Not sent"), "No first attempt");
  await new Promise(r => setTimeout(r, 300));
  assert.strictEqual(s.log().split("Not sent").length - 1, 1);
});
