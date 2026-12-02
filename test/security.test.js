// Run with: node --test test/
// Starts the real server from a temporary copy (so a real .env is never read)
// and checks access control and input limits. All data here is fake.
const test = require("node:test");
const assert = require("node:assert");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const ROOT = path.join(__dirname, "..");

function copyApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stayview-test-"));
  for (const f of ["server.js", "booking-diff.js", "index.html", "book.html"]) fs.copyFileSync(path.join(ROOT, f), path.join(dir, f));
  for (const d of ["js", "css"]) fs.cpSync(path.join(ROOT, d), path.join(dir, d), { recursive: true });
  return dir;
}

async function startServer(env) {
  const dir = copyApp();
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, ["server.js"], { cwd: dir, env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", ...env } });
  await new Promise((resolve, reject) => {
    child.stdout.on("data", d => { if (String(d).includes("StayView running")) resolve(); });
    child.on("error", reject);
    setTimeout(() => reject(new Error("server did not start")), 8000);
  });
  return { port, stop: () => { child.kill(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

function request(port, method, urlPath, { headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: urlPath, headers }, res => {
      let data = "";
      res.on("data", c => data += c);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}
const basic = pw => ({ Authorization: "Basic " + Buffer.from("admin:" + pw).toString("base64") });
const OWNER_ROUTES = [["GET", "/"], ["GET", "/config"], ["GET", "/calendars"], ["GET", "/debug"], ["GET", "/last-updated"], ["GET", "/api/bookings"], ["DELETE", "/api/bookings/x"]];

test("with ADMIN_PASSWORD set", async t => {
  const s = await startServer({ ADMIN_PASSWORD: "correct-horse" });
  t.after(s.stop);

  await t.test("owner routes need the password", async () => {
    for (const [m, p] of OWNER_ROUTES) {
      const r = await request(s.port, m, p);
      assert.strictEqual(r.status, 401, `${m} ${p}`);
      assert.match(r.headers["www-authenticate"], /Basic/);
    }
  });

  await t.test("a correct password works, even through a proxy header", async () => {
    for (const [m, p] of OWNER_ROUTES.filter(r => r[0] === "GET")) {
      const r = await request(s.port, m, p, { headers: { ...basic("correct-horse"), "X-Forwarded-For": "203.0.113.5" } });
      assert.strictEqual(r.status, 200, `${m} ${p}`);
    }
  });

  await t.test("public guest routes stay open and send no CORS header", async () => {
    for (const p of ["/book", "/api/property", "/api/availability", "/js/shared.js", "/css/shared.css"]) {
      const r = await request(s.port, "GET", p);
      assert.strictEqual(r.status, 200, p);
      assert.strictEqual(r.headers["access-control-allow-origin"], undefined, p);
    }
  });

  await t.test("owner responses are not cacheable or frameable", async () => {
    const r = await request(s.port, "GET", "/api/bookings", { headers: basic("correct-horse") });
    assert.strictEqual(r.headers["x-frame-options"], "DENY");
    assert.strictEqual(r.headers["cache-control"], "no-store");
  });

  await t.test("repeated wrong passwords get blocked, even the right one afterwards", async () => {
    const proxy = { "X-Forwarded-For": "198.51.100.9" }; // not used for limiting unless TRUST_PROXY=1
    let last;
    for (let i = 0; i < 11; i++) last = await request(s.port, "GET", "/api/bookings", { headers: { ...basic("wrong" + i), ...proxy } });
    assert.strictEqual(last.status, 429);
    const after = await request(s.port, "GET", "/api/bookings", { headers: basic("correct-horse") });
    assert.strictEqual(after.status, 429);
  });
});

test("without ADMIN_PASSWORD", async t => {
  const s = await startServer({});
  t.after(s.stop);

  await t.test("this computer can still use the dashboard", async () => {
    assert.strictEqual((await request(s.port, "GET", "/api/bookings")).status, 200);
  });
  await t.test("requests that came through a proxy are refused", async () => {
    for (const [m, p] of OWNER_ROUTES) {
      const r = await request(s.port, m, p, { headers: { "X-Forwarded-For": "203.0.113.5" } });
      assert.strictEqual(r.status, 403, `${m} ${p}`);
    }
  });
  await t.test("guest pages still work through a proxy", async () => {
    const r = await request(s.port, "GET", "/api/property", { headers: { "X-Forwarded-For": "203.0.113.5" } });
    assert.strictEqual(r.status, 200);
  });
});

test("/debug never reveals calendar URLs", async t => {
  const secret = "SECRETTOKEN123";
  const s = await startServer({
    ICAL_AIRBNB: `https://www.airbnb.com/calendar/ical/1.ics?t=${secret}`,
    PROPERTY_1_NAME: "Test", PROPERTY_1_BOOKING: `https://ical.booking.com/v1/export?t=${secret}`,
  });
  t.after(s.stop);
  const r = await request(s.port, "GET", "/debug");
  assert.strictEqual(r.status, 200);
  assert.ok(!r.body.includes(secret), "token leaked");
  assert.match(r.body, /ical\.booking\.com/);
});

test("POST /api/book input limits", async t => {
  const s = await startServer({});
  t.after(s.stop);
  const post = body => request(s.port, "POST", "/api/book", { headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) });
  const ok = { name: "A", email: "a@example.com", checkin: "2099-01-01", checkout: "2099-01-03", guests: 2 };

  await t.test("rejects bad input with 400", async () => {
    assert.strictEqual((await post("not json")).status, 400);
    assert.strictEqual((await post({ ...ok, email: "nope" })).status, 400);
    assert.strictEqual((await post({ ...ok, name: "x".repeat(101) })).status, 400);
    assert.strictEqual((await post({ ...ok, guests: 0 })).status, 400);
    assert.strictEqual((await post({ ...ok, guests: 1000 })).status, 400);
    assert.strictEqual((await post({ ...ok, message: 5 })).status, 400);
    assert.strictEqual((await post({ ...ok, checkout: "2101-01-03" })).status, 400);
  });
  await t.test("rejects an oversized body with 413", async () => {
    assert.strictEqual((await post({ ...ok, message: "x".repeat(50000) })).status, 413);
  });
  await t.test("rate limits one client", async () => {
    let last;
    for (let i = 0; i < 12; i++) last = await post({});
    assert.strictEqual(last.status, 429);
  });
});
