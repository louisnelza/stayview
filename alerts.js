// ── alerts.js ────────────────────────────────────────────────
// Tells the host about new bookings (#2) and, the day before, about same-day
// turnarounds (#62). Alerts wait in pending-alerts.json
// until they have been sent, so one isn't lost when the internet is down or
// StayView restarts; whatever is left is tried again after 5 minutes,
// then less and less often, down to once an hour.
//
// Alerts pass through an outside service, so they hold only the platform,
// the dates and the nights, plus the property's name if there are several.
// Never the guest's name, contact details or the booking reference.

const fs = require("fs");
const { localYmd, SOURCE_LABELS, findTurnarounds, turnaroundOn } = require("./js/shared.js");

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

const REMINDER_FROM_HOUR = 9;   // on the day before, by this computer's clock

// The reminder due now for one property, or null: from 9:00 on the day before
// one guest leaves and the next arrives. bookings: as parseIcal returns them.
function turnaroundReminder(propertyId, bookings, propertyName, now = new Date()) {
  if (now.getHours() < REMINDER_FROM_HOUR) return null;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  const day = localYmd(tomorrow);
  const entry = turnaroundOn(findTurnarounds(bookings), propertyId, day);
  if (!entry || entry.type !== "swap") return null;
  return {
    key: `turnaround|${propertyId}|${day}`,
    text: ["Same-day turnaround tomorrow", propertyName, fmtDay(tomorrow), "One guest leaves and the next arrives."].filter(Boolean).join("\n"),
    until: day,
  };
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
    this.sentKeys = [];      // { sentKey, until }: reminders that must not be sent again
    try {
      const data = JSON.parse(fs.readFileSync(filePath, "utf8"));
      this.sentKeys = data.filter(a => a && typeof a.sentKey === "string" && typeof a.until === "string");
      this.pending = data.filter(a => a && typeof a.text === "string" && typeof a.until === "string");
    } catch(e) {
      if (e.code !== "ENOENT") console.warn(`[alerts] Could not read ${filePath}, so any unsent alerts are lost: ${e.message}`);
    }
  }

  // An unsaved queue still works until StayView restarts, so only warn
  save() {
    this.sentKeys = this.sentKeys.filter(s => s.until > localYmd(new Date()));
    try {
      fs.writeFileSync(this.filePath + ".tmp", JSON.stringify([...this.pending, ...this.sentKeys], null, 2));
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

  // reminders: every one due now, as { key, text, until }. Queues those not yet
  // waiting or sent, and drops waiting ones that no longer apply, such as when
  // the booking was cancelled. Returns whether anything was queued.
  setReminders(reminders) {
    if (!this.getSend()) return false;
    const due = new Set(reminders.map(r => r.key));
    const kept = this.pending.filter(a => !a.key || due.has(a.key));
    const known = new Set([...kept.map(a => a.key), ...this.sentKeys.map(s => s.sentKey)]);
    const added = reminders.filter(r => !known.has(r.key));
    if (added.length === 0 && kept.length === this.pending.length) return false;
    this.pending = [...kept, ...added];
    this.save();
    return added.length > 0;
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
          if (next.key) this.sentKeys.push({ sentKey: next.key, until: next.until });
          console.log(`[alerts] ${next.key ? "Turnaround reminder" : "New booking alert"} sent`);
        } catch(e) {
          console.warn(`[alerts] Not sent: ${e.message}. ${this.pending.length} waiting; will try again.`);
          i++;
          if (e.status !== 400) break;
          continue;   // Telegram refused this message, but may accept the others
        }
      }
      this.pending = this.pending.filter(a => a !== next);   // the list may have changed while sending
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

module.exports = { AlertQueue, alertText, turnaroundReminder };
