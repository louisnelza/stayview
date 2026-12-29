const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { fetchUrl } = require("../fetch-url.js");

async function withServer(handler, run) {
  const server = http.createServer(handler);
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
  }
}
const fast = { get: http.get, idleMs: 150, totalMs: 400 };

test("returns the text, following a relative redirect", () => withServer((req, res) => {
  if (req.url === "/old") { res.writeHead(302, { Location: "/new" }); res.end(); return; }
  res.end("BEGIN:VCALENDAR");
}, async base => {
  assert.equal(await fetchUrl(`${base}/old`, fast), "BEGIN:VCALENDAR");
}));

test("an error status is an error", () => withServer((req, res) => {
  res.writeHead(404); res.end("gone");
}, base => assert.rejects(fetchUrl(base, fast), /HTTP 404/)));

test("a connection dropped part-way through is an error, not an endless wait", () => withServer((req, res) => {
  res.writeHead(200, { "Content-Length": "1000" });
  res.write("BEGIN:VCALENDAR");
  setTimeout(() => res.destroy(), 30);
}, base => assert.rejects(fetchUrl(base, { ...fast, idleMs: 5000, totalMs: 5000 }), /Connection lost/)));

test("silence part-way through times out", () => withServer((req, res) => {
  res.writeHead(200, { "Content-Length": "1000" });
  res.write("BEGIN:VCALENDAR");
}, base => assert.rejects(fetchUrl(base, { ...fast, totalMs: 5000 }), /timed out/)));

test("a download that keeps trickling is cut off", () => withServer((req, res) => {
  const timer = setInterval(() => res.write("x"), 40);
  res.on("close", () => clearInterval(timer));
}, base => assert.rejects(fetchUrl(base, fast), /timed out/)));
