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
const { AlertQueue, alertText } = require("../alerts.js");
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
  const calls = await fakeTelegram(t, reply(200, { ok: true, result: [{ message: { chat: { id: 42, first_name: "Host" } } }, { edited_message: {} }] }));
  assert.strictEqual(await testTelegram(telegramSettings({}), log), 1);
  assert.strictEqual(calls.length, 0);
  assert.strictEqual(await testTelegram(telegramSettings({ TELEGRAM_BOT_TOKEN: TOKEN }), log), 0);
  assert.match(lines.join("\n"), /TELEGRAM_CHAT_ID=42 {3}\(Host\)/);
  assert.strictEqual(await testTelegram(telegramSettings({ TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "42" }), log), 0);
  assert.deepStrictEqual(calls.map(c => c.path.split("/").pop()), ["getUpdates", "sendMessage"]);
  assert.ok(!lines.join("\n").includes("SECRET"));
});

// The real server, in a temporary folder. Calendars come from feed.ics and
// Telegram is down for as long as a file named "down" exists.
const PRELOAD = `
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

test("the server alerts once for each new booking, retries, and never holds up a guest", async t => {
  const dir = tempDir(t);
  const file = name => path.join(dir, name);
  for (const f of fs.readdirSync(ROOT)) if (/\.(js|html)$/.test(f)) fs.copyFileSync(path.join(ROOT, f), file(f));
  fs.cpSync(path.join(ROOT, "js"), file("js"), { recursive: true });
  const port = await new Promise(r => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const code = fs.readFileSync(file("server.js"), "utf8");
  fs.writeFileSync(file("server.js"), code.replace("const PORT = 3456;", `const PORT = ${port};`));
  fs.writeFileSync(file("preload.js"), PRELOAD);
  fs.writeFileSync(file(".env"), `PROPERTY_1_NAME=Test\nPROPERTY_1_AIRBNB=https://calendar.example/x.ics\nTELEGRAM_BOT_TOKEN=${TOKEN}\nTELEGRAM_CHAT_ID=42\n`);
  const first = ["a", "20990501", "20990503", "Reserved"];
  fs.writeFileSync(file("feed.ics"), feed(first));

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

  await until(() => log.includes("baseline set"), "The first read did not finish");
  assert.match(log, /alerts go to Telegram/);

  // Telegram is down: the alert waits, and blocked dates don't cause one
  fs.writeFileSync(file("down"), "");
  fs.writeFileSync(file("feed.ics"), feed(first, ["b", "20990601", "20990604", "Reserved"], ["c", "20990701", "20990704", "Airbnb (Not available)"]));
  await refresh();
  await until(() => log.includes("Not sent: offline"), "No failed attempt");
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
  assert.ok(![log, debug, config].some(text => text.includes("SECRET")));
});
