// ── alerts.js ────────────────────────────────────────────────
// Tells the host about new bookings (#2). Alerts wait in pending-alerts.json
// until they have been sent, so one isn't lost when the internet is down or
// StayView restarts; whatever is left is tried again after 5 minutes,
// then less and less often, down to once an hour.
//
// Alerts pass through an outside service, so they hold only the platform,
// the dates and the nights, plus the property's name if there are several.
// Never the guest's name, contact details or the booking reference.

const fs = require("fs");
const { localYmd, SOURCE_LABELS } = require("./js/shared.js");

const fmtDay = d => d.toLocaleDateString("en-ZA", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

// booking: { start, end, nights }. propertyName: null to leave it out.
function alertText(source, booking, propertyName) {
  const { start, end, nights } = booking;
  return [
    source === "direct" ? "New direct booking request" : `New ${SOURCE_LABELS[source] || source} booking`,
    propertyName,
    `${fmtDay(start)} to ${fmtDay(end)}`,
    `${nights} night${nights !== 1 ? "s" : ""}`,
  ].filter(Boolean).join("\n");
}

const RETRY_MS = 5 * 60 * 1000;
const MAX_RETRY_MS = 60 * 60 * 1000;

class AlertQueue {
  // getSend() returns a function that sends one text, or null if alerts are off
  constructor(filePath, getSend, retryMs = RETRY_MS) {
    this.filePath = filePath;
    this.getSend = getSend;
    this.retryMs = retryMs;
    this.retryTimer = null;
    this.failedRounds = 0;   // in a row, with nothing sent
    this.flushing = null;
    this.pending = [];
    try {
      const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
      this.pending = data.filter(a => a && typeof a.text === "string" && typeof a.until === "string");
    } catch(e) {
      if (e.code !== "ENOENT") console.warn(`[alerts] Could not read ${filePath}, so any unsent alerts are lost: ${e.message}`);
    }
  }

  // An unsaved queue still works until StayView restarts, so only warn
  save() {
    try {
      fs.writeFileSync(this.filePath + ".tmp", JSON.stringify(this.pending, null, 2));
      fs.renameSync(this.filePath + ".tmp", this.filePath);
    } catch(e) {
      console.warn("[alerts] Could not save unsent alerts:", e.message);
    }
  }

  // Queue an alert for each stay that isn't over yet. Does nothing when
  // alerts are off, so turning them on later doesn't send old news.
  add(source, bookings, propertyName, now = new Date()) {
    if (!this.getSend()) return;
    const fresh = bookings.filter(b => localYmd(b.end) > localYmd(now));
    if (fresh.length === 0) return;
    for (const b of fresh) this.pending.push({ text: alertText(source, b, propertyName), until: localYmd(b.end) });
    this.save();
  }

  // Send what is waiting, oldest first. Never throws, and only one runs at a
  // time, so an alert can't be sent twice by two calendars finishing together.
  flush() {
    if (!this.flushing) this.flushing = this.sendAll().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  async sendAll() {
    let i = 0;   // alerts before this one were refused in this round
    while (i < this.pending.length) {
      const send = this.getSend();
      if (!send) return;
      const next = this.pending[i];
      if (next.until > localYmd(new Date())) {   // too late to be news otherwise
        try {
          await send(next.text);
          this.failedRounds = 0;
          console.log("[alerts] New booking alert sent");
        } catch(e) {
          console.warn(`[alerts] Not sent: ${e.message}. ${this.pending.length} waiting; will try again.`);
          i++;
          if (e.status !== 400) break;
          continue;   // Telegram refused this message, but may accept the others
        }
      }
      this.pending.splice(i, 1);
      this.save();
    }
    if (i > 0) this.retryLater();
  }

  retryLater() {
    clearTimeout(this.retryTimer);
    const wait = Math.min(this.retryMs * 2 ** this.failedRounds, MAX_RETRY_MS);
    this.failedRounds++;
    this.retryTimer = setTimeout(() => this.flush(), wait);
    this.retryTimer.unref();
  }
}

module.exports = { AlertQueue, alertText };
