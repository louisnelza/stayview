// Runs the real server from a temporary copy, so a real .env or bookings.json
// is never read or changed. All data here is made up.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const SECRET = "PRIVATETOKEN";
const BOOKING = { uid: "direct-1", source: "direct", name: "Test Guest", email: "guest@example.com", checkin: "2099-05-01", checkout: "2099-05-03" };

const freePort = () => new Promise(resolve => {
  const s = net.createServer().listen(0, "127.0.0.1", () => {
    const { port } = s.address();
    s.close(() => resolve(port));
  });
});

async function startServer(t, config = "") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stayview-test-"));
  const port = await freePort();
  for (const f of fs.readdirSync(ROOT)) {
    if (/\.(js|html)$/.test(f)) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  }
  for (const d of ["js", "css"]) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  const code = fs.readFileSync(path.join(dir, "server.js"), "utf8");
  assert.ok(code.includes("const PORT = 3456;"));
  fs.writeFileSync(path.join(dir, "server.js"), code.replace("const PORT = 3456;", `const PORT = ${port};`));
  fs.writeFileSync(path.join(dir, ".env"), config);
  fs.writeFileSync(path.join(dir, "bookings.json"), JSON.stringify([BOOKING]));

  // Only what Node needs, so StayView settings on this computer can't interfere
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(PATH|SYSTEMROOT|TEMP|TMP|TMPDIR|HOME|USERPROFILE)$/i.test(k)));
  const child = spawn(process.execPath, ["server.js"], { cwd: dir, env });
  t.after(async () => {
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await new Promise(r => child.once("exit", r));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  let out = "";
  await new Promise((resolve, reject) => {
    const read = d => { out += d; if (out.includes("StayView running")) resolve(); };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("exit", () => reject(new Error("The server stopped: " + out)));
  });

  const request = (method, url, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers, agent: false }, res => {
      let text = "";
      res.on("data", c => text += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on("error", reject);
    req.end(body);
  });
  const book = (body, type = "application/json") => request("POST", "/api/book", {
    headers: { "Content-Type": type }, body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const saved = () => JSON.parse(fs.readFileSync(path.join(dir, "bookings.json"), "utf8"));
  return { request, book, saved, port, log: () => out };
}

const good = { name: "Jane", email: "jane@example.com", phone: "", guests: "2", checkin: "2099-01-01", checkout: "2099-01-03", message: "Hi é" };

test("other websites get no permission to read or delete", async t => {
  const { request, saved } = await startServer(t);
  const headers = { Origin: "https://other.example" };
  for (const url of ["/", "/book", "/config", "/calendars", "/debug", "/api/bookings", "/api/history", "/api/summary", "/api/property", "/js/shared.js"]) {
    const res = await request("GET", url, { headers });
    assert.strictEqual(res.status, 200, url);
    assert.strictEqual(res.headers["access-control-allow-origin"], undefined, url);
  }
  const asked = await request("OPTIONS", "/api/bookings/direct-1", { headers: { ...headers, "Access-Control-Request-Method": "DELETE" } });
  assert.strictEqual(asked.status, 405);
  assert.ok(!Object.keys(asked.headers).some(h => h.startsWith("access-control-")));
  assert.strictEqual(saved().length, 1);

  // Nor may they show the dashboard inside their own page
  assert.strictEqual((await request("GET", "/")).headers["x-frame-options"], "DENY");
  assert.strictEqual((await request("GET", "/book")).headers["x-frame-options"], undefined);

  // StayView's own dashboard still can
  assert.strictEqual((await request("DELETE", "/api/bookings/direct-1")).status, 200);
  assert.strictEqual(saved().length, 0);
});

test("/debug never shows the private part of a calendar link", async t => {
  // Port 9 on this computer: nothing is contacted outside it
  const { request } = await startServer(t, `PROPERTY_1_NAME=Test\nPROPERTY_1_AIRBNB=https://127.0.0.1:9/${SECRET}.ics?s=${SECRET}\nPROPERTY_1_BOOKING=${SECRET}\nPROPERTY_1_LEKKESLAAP=webcal://127.0.0.1/${SECRET}\n`);
  const { status, text } = await request("GET", "/debug");
  assert.strictEqual(status, 200);
  assert.ok(!text.includes(SECRET), text);
  assert.match(text, /https:\/\/127\.0\.0\.1:9\/…/);
  assert.match(text, /webcal:\/\/127\.0\.0\.1\/…/);
});

test("booking requests are checked before anything is saved", async t => {
  const { book, saved } = await startServer(t);
  for (const type of ["text/plain", "application/x-www-form-urlencoded"]) {
    assert.strictEqual((await book(good, type)).status, 415, type);
  }
  assert.strictEqual((await book({ ...good, message: "x".repeat(50000) })).status, 413);
  for (const bad of ["not json", {}, { ...good, checkin: undefined }, { ...good, checkin: ["2099-01-01"] }, { ...good, guests: 99 }, { ...good, checkout: "2100-06-01" }]) {
    assert.strictEqual((await book(bad)).status, 400, JSON.stringify(bad));
  }
  assert.strictEqual(saved().length, 1);

  assert.strictEqual((await book(good, "application/json; charset=utf-8")).status, 200);
  const booking = saved()[1];
  assert.deepStrictEqual([booking.name, booking.guests, booking.nights, booking.message], ["Jane", 2, 2, "Hi é"]);
  assert.strictEqual((await book(good)).status, 409);
});

test("a guest losing connection is not logged as a server error", async t => {
  const { port, request, log } = await startServer(t);
  await new Promise(resolve => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/book", headers: { "Content-Type": "application/json", "Content-Length": 500 } });
    req.on("error", () => {});
    req.on("close", resolve);
    req.write("{");
    setTimeout(() => req.destroy(), 100);
  });
  await new Promise(r => setTimeout(r, 200));
  assert.strictEqual((await request("GET", "/api/property")).status, 200);
  assert.ok(!log().includes("[error]"), log());
});

test("one address can't keep sending booking requests", async t => {
  const { book, saved } = await startServer(t);
  for (let i = 0; i < 20; i++) assert.strictEqual((await book({})).status, 400);
  const res = await book(good);
  assert.strictEqual(res.status, 429);
  assert.match(res.text, /try again in an hour/);
  assert.strictEqual(saved().length, 1);
});
