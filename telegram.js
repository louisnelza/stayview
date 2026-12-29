// ── telegram.js ──────────────────────────────────────────────
// Sends messages through the host's own Telegram bot (#54). Optional:
// without both settings, nothing is ever sent to Telegram.
//
//   TELEGRAM_BOT_TOKEN   from @BotFather. Private: it controls the bot
//   TELEGRAM_CHAT_ID     the chat the alerts go to
//
// The token is part of the web address Telegram expects, so an address must
// never be logged or put in an error message.

const https = require("https");

const TIMEOUT_MS = 20 * 1000;
// Newer versions of Node give each of a site's addresses only 0.25 seconds to
// connect, which is too short for Telegram from South Africa
const CONNECT_ATTEMPT_MS = 5 * 1000;
const MAX_REPLY_BYTES = 1024 * 1024;

// { token, chatId } when both are usable; otherwise { problem }, which is
// null when Telegram simply isn't set up. Never includes the token itself.
function telegramSettings(env = process.env) {
  const token  = (env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (env.TELEGRAM_CHAT_ID || "").trim();
  if (!token && !chatId) return { problem: null };
  if (!token) return { problem: "TELEGRAM_BOT_TOKEN is missing" };
  if (!/^\d+:[\w-]+$/.test(token)) return { problem: "TELEGRAM_BOT_TOKEN doesn't look like a bot token" };
  if (!chatId) return { token, problem: "TELEGRAM_CHAT_ID is missing" };
  return { token, chatId, problem: null };
}

// Calls one Bot API method. Resolves with its result; always settles.
function callTelegram(token, method, params = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(params);
    const req = https.request({
      hostname: "api.telegram.org",
      path: `/bot${token}/${method}`,
      method: "POST",
      autoSelectFamilyAttemptTimeout: CONNECT_ATTEMPT_MS,
      headers: { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) },
    }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("error", () => reject(new Error("Connection lost")));
      res.on("data", chunk => {
        text += chunk;
        if (text.length > MAX_REPLY_BYTES) req.destroy(new Error("The reply was too long"));
      });
      res.on("end", () => {
        let reply = null;
        try { reply = JSON.parse(text); } catch(e) {}
        if (reply && reply.ok) return resolve(reply.result);
        const why = reply && typeof reply.description === "string" ? `: ${reply.description}` : "";
        reject(Object.assign(new Error(`Telegram answered ${res.statusCode}${why}`), { status: res.statusCode }));
      });
    });
    const limit = setTimeout(() => req.destroy(new Error("Telegram took too long to answer")), TIMEOUT_MS);
    // When every address fails, Node's error has a code but no message
    req.on("error", e => reject(new Error(e.message || `Could not connect (${e.code || "unknown reason"})`)));
    req.on("close", () => {
      clearTimeout(limit);
      reject(new Error("Connection lost"));   // no effect if already settled
    });
    req.end(body);
  });
}

// Plain text on purpose (no parse_mode), so nothing in it is read as markup
function sendTelegram({ token, chatId }, text) {
  return callTelegram(token, "sendMessage", { chat_id: chatId, text });
}

// `--test-telegram`: sends a test message, or, before the chat ID is known,
// lists the chats that have written to the bot. Returns the exit code.
async function testTelegram(settings = telegramSettings(), log = console.log) {
  const { token, chatId, problem } = settings;
  if (!token) {
    log(problem || "Telegram isn't set up: TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are missing.");
    return 1;
  }
  try {
    if (chatId) {
      await sendTelegram(settings, "StayView test message. New booking alerts will arrive here.");
      log("Test message sent. Check Telegram.");
      return 0;
    }
    const chats = new Map();
    for (const update of await callTelegram(token, "getUpdates")) {
      const chat = update.message && update.message.chat;
      if (!chat) continue;
      const name = chat.title || [chat.first_name, chat.last_name].filter(Boolean).join(" ");
      chats.set(chat.id, name.replace(/\p{C}+/gu, " "));   // whoever wrote chose it, so no line breaks
    }
    if (chats.size === 0) {
      log("The token works, but nobody has written to the bot yet. Send it any message in Telegram, then run this again.");
      return 1;
    }
    log("These chats have written to the bot. Anyone can, so check that the name is yours. Add yours to the settings, then run this again:");
    for (const [id, name] of chats) log(`  TELEGRAM_CHAT_ID=${id}   (${name})`);
    return 0;
  } catch(e) {
    log(`That didn't work. ${e.message}`);
    return 1;
  }
}

module.exports = { telegramSettings, sendTelegram, testTelegram };
