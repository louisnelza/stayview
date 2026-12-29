// ── booking-request.js ───────────────────────────────────────
// Checks on what guests may send to POST /api/book. The booking page makes
// the friendly checks; these also cover requests that don't come from it.

const MAX_BODY_BYTES = 20 * 1024;
const MAX_NIGHTS = 365;
// Same limits as the maxlength values in book.html
const MAX_LENGTH = { name: 100, email: 200, phone: 40, message: 2000 };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// A request that is refused, with the status and text to send back.
class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// A page on another website can send a form here without asking first, but
// not as JSON: for that the browser asks permission, which StayView never gives.
function requireJson(req) {
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new RequestError(415, "Booking requests must be sent as JSON");
}

function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        chunks.length = 0;
        reject(new RequestError(413, "That request is too large. Please shorten your message."));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    // The guest's connection was lost, so there is nobody left to answer
    req.on("error", () => reject(new RequestError(400, "The request was interrupted")));
  });
}

function textField(body, field, required) {
  const value = body[field] ?? "";
  if (typeof value !== "string") throw new RequestError(400, `Please check your ${field}`);
  // Line breaks belong in a message only: elsewhere they could fake log lines
  const text = (field === "message" ? value : value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, " ")).trim();
  if (required && !text) throw new RequestError(400, "Missing required fields");
  if (text.length > MAX_LENGTH[field]) {
    throw new RequestError(400, `Your ${field} is too long (${MAX_LENGTH[field]} characters at most)`);
  }
  return text;
}

// Turns the body into the guest's details, or throws a RequestError. The
// dates are returned as sent: the server checks those itself.
function parseBookingRequest(json, maxGuests) {
  let body;
  try { body = JSON.parse(json); } catch(e) {}
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new RequestError(400, "Invalid request");

  const name = textField(body, "name", true);
  const email = textField(body, "email", true);
  const phone = textField(body, "phone", false);
  const message = textField(body, "message", false);
  if (!EMAIL.test(email)) throw new RequestError(400, "Please enter a valid email address.");

  // The booking page sends the number of guests as text
  const sent = body.guests ?? 1;
  const isCount = typeof sent === "number" || (typeof sent === "string" && /^\d{1,4}$/.test(sent));
  const guests = isCount && Number.isInteger(Number(sent)) ? Number(sent) : 0;
  if (guests < 1 || guests > maxGuests) {
    throw new RequestError(400, `Please choose between 1 and ${maxGuests} guests`);
  }
  return { name, email, phone, message, guests, checkin: body.checkin, checkout: body.checkout };
}

// Allows `max` requests per address in any `windowMs`.
class RateLimiter {
  constructor(max, windowMs) {
    this.max = max;
    this.windowMs = windowMs;
    this.times = new Map();
  }

  allow(address, now = Date.now()) {
    for (const [key, list] of this.times) {
      if (now - list[list.length - 1] >= this.windowMs) this.times.delete(key);
    }
    const recent = (this.times.get(address) || []).filter(t => now - t < this.windowMs);
    if (recent.length >= this.max) return false;
    recent.push(now);
    this.times.set(address, recent);
    return true;
  }
}

module.exports = { MAX_LENGTH, MAX_NIGHTS, RateLimiter, RequestError, parseBookingRequest, readBody, requireJson };
