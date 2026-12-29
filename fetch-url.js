// ── fetch-url.js ─────────────────────────────────────────────
// Downloads one calendar. Always settles: with the text, or with an error.
// Several requests can wait on the same download (see refreshSource in
// server.js), so one that never finished would block them all until StayView
// was restarted.

const https = require("https");

const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
  "Accept": "text/calendar, text/plain, */*",
  "Accept-Language": "en-US,en;q=0.9",
  "Cache-Control": "no-cache",
};
const IDLE_TIMEOUT_MS  = 15 * 1000;   // nothing received for this long
const TOTAL_TIMEOUT_MS = 60 * 1000;   // whole download, however slowly it trickles in

// `options` is for tests: another `get` (such as http.get) and shorter limits
function fetchUrl(targetUrl, options = {}, redirectCount = 0) {
  const { get = https.get, idleMs = IDLE_TIMEOUT_MS, totalMs = TOTAL_TIMEOUT_MS } = options;
  return new Promise((resolve, reject) => {
    if (redirectCount > 10) return reject(new Error("Too many redirects"));
    const parsed = new URL(targetUrl);
    const req = get({
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      headers: HEADERS,
      timeout: idleMs,
    }, (res) => {
      // A connection dropped part-way is reported on the response, not the request
      res.on("error", () => reject(new Error("Connection lost during download")));
      console.log(`  [${parsed.hostname}] HTTP ${res.statusCode}`);
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // Resolve relative redirects against the current URL (keeps host and port)
        const location = new URL(res.headers.location, targetUrl).href;
        res.resume();
        return fetchUrl(location, options, redirectCount + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve(data));
    });
    const giveUp = () => {
      const err = new Error("Request timed out");
      reject(err);
      req.destroy(err);
    };
    const limit = setTimeout(giveUp, totalMs);
    req.on("timeout", giveUp);
    req.on("error", reject);
    req.on("close", () => clearTimeout(limit));
  });
}

module.exports = { fetchUrl };
