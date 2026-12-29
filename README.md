# StayView — Rental Dashboard

A self-hosted dashboard that aggregates bookings from **Airbnb**, **Booking.com** and **Lekkeslaap** into one place. Accept direct bookings commission-free. Built with vanilla JS and a lightweight Node.js server — no framework, no database, no npm dependencies.

[![Demo](https://img.shields.io/badge/demo-live-brightgreen)](https://stayview.onrender.com)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Release](https://img.shields.io/github/v/release/louisnelza/stayview)](https://github.com/louisnelza/stayview/releases)

![screenshot](screenshot.png)

## Live Demo

👉 [stayview.onrender.com](https://stayview.onrender.com) — click **Demo** in the header to see sample data without any credentials.

## Features

- **Multi-platform** — Airbnb, Booking.com and Lekkeslaap iCal feeds in one view
- **Multi-property** — manage multiple rentals from one dashboard with a property switcher
- **Direct booking engine** — guest-facing `/book` page so guests can book without platform commissions
- **Manual booking capture** — add walk-in or phone bookings directly to the dashboard
- **Platform block check** — warns when a direct booking's nights aren't blocked on Airbnb or Lekkeslaap yet, or clash with a booking there ([details](#blocking-direct-bookings-on-the-platforms))
- **Today briefing** — a one-line summary of today's arrivals, departures and same-day turnarounds
- **Stay timeline** — one row per property, one bar per stay, colour-coded by platform; click a bar to jump to its booking
- **Calendar view** — colour-coded by platform with turnaround day indicators
- **Granular booking status** — Arrives today / In house / Leaves today / In N days / Past
- **Turnaround reminders** — banners and calendar dots for checkout days, same-day swaps (one guest leaves, the next arrives) and arrivals soon after a checkout, tracked per property ([details](#turnaround-reminders))
- **Occupancy stats** — night-by-night occupancy strip for the next 30 days, guests in house, upcoming arrivals and turnarounds this month
- **Platform filters** — only shows filters for platforms you have configured, plus direct bookings
- **Auto-refresh** — server-side polling keeps data current without manual refresh
- **Platform downtime resilience** — cached iCal data served when a platform is temporarily unavailable
- **New booking alerts** — an optional Telegram message when a booking comes in ([details](#new-booking-alerts))
- **Lekkeslaap booking link** — opens the booking on Lekkeslaap from its card. Guest name, reference, email and cell are shown only if the calendar includes them; since November 2026 Lekkeslaap has been leaving them out
- **Booking history** — past stays stay on the dashboard after the platforms drop them, on a History page that shows each month at a glance ([details](#booking-history))
- **Summary endpoint** — stays, open nights, gaps and turnovers as JSON for scripts and AI agents ([details](#summary-endpoint))
- **Demo mode** — realistic sample data, works without any credentials
- **Self-hosted** — runs on a Raspberry Pi, no cloud subscription required

## Getting Started

### 1. Clone the repo

```bash
git clone https://github.com/louisnelza/stayview.git
cd stayview
```

### 2. Configure your iCal URLs

Copy the example env file and fill in your iCal URLs:

```bash
cp .env.example .env
```

Edit `.env` — multi-property format (recommended):

```
PROPERTY_1_NAME=Scottburgh Beach House
PROPERTY_1_LOCATION=Scottburgh, KwaZulu-Natal
PROPERTY_1_AIRBNB=https://www.airbnb.com/calendar/ical/YOUR_ID.ics?t=YOUR_TOKEN
PROPERTY_1_BOOKING=https://ical.booking.com/v1/export?t=YOUR_TOKEN
PROPERTY_1_LEKKESLAAP=https://www.lekkeslaap.co.za/suppliers/icalendar.ics?t=YOUR_TOKEN
PROPERTY_1_NIGHTLY_RATE=1200
PROPERTY_1_CURRENCY=ZAR
PROPERTY_1_MIN_NIGHTS=2
PROPERTY_1_MAX_GUESTS=8
PROPERTY_1_TURNAROUND_GAP_DAYS=3

# Add a second property by uncommenting and filling in:
# PROPERTY_2_NAME=Durban City Apartment
# PROPERTY_2_AIRBNB=
# PROPERTY_2_BOOKING=
# PROPERTY_2_LEKKESLAAP=

POLL_INTERVAL_MINUTES=120
```

Legacy single-property format still works too — see `.env.example` for details.

#### Turnaround reminders

The dashboard marks the days a unit needs attention between guests, with a dot on the calendar and a banner above the booking on the day. Same-day turnarounds also get a banner up to 7 days ahead, so you can plan the cleaning, and a [Telegram message](#new-booking-alerts) the day before if you have set that up:

| Reminder | When it appears |
|---|---|
| **Same-day turnaround** | One guest checks out and the next checks in on the same day |
| **Checkout today** | A guest checks out and nobody arrives that day — clean and prepare the unit |
| **New guest arriving** | A guest checks in a few days after the previous checkout — confirm the unit is still serviced and ready |

How many days counts as "a few" is the **turnaround gap**, set per property with `PROPERTY_1_TURNAROUND_GAP_DAYS`, `PROPERTY_2_TURNAROUND_GAP_DAYS` and so on (`TURNAROUND_GAP_DAYS` in the single-property format). With the default of 3, an arrival up to 3 days after a checkout gets the reminder; a longer gap does not. Use a smaller number for a unit that stays clean when empty, a larger one for a unit that needs airing or a top-up clean after standing empty for a while, or 0 to turn this reminder off. Whole numbers from 0 to 30 are accepted; anything else falls back to 3. The other two reminders always appear. After changing the gap, reload the dashboard page — the Refresh button re-fetches calendars but not settings.

On the month calendar, a day when one guest leaves and the next arrives is split diagonally: the departing guest's platform colour on the left, the arriving guest's on the right. With several properties on show, each has its own row inside the day, in the same order as the property switcher.

A night in solid red with a **!** is a possible double booking: two or more stays on the same night at the same property. Blocked dates don't count, because platforms that import each other's calendars block the nights booked elsewhere. Booking.com can label a date you closed by hand the same way as a booking, so check there first if a warning is unexpected. A direct booking whose nights you closed on Booking.com is the most likely case; blocking on Airbnb or Lekkeslaap instead avoids it.

The **Turnarounds this month** figure counts all three kinds for the current calendar month, for the property selected in the switcher.

#### New booking alerts

StayView can send you a Telegram message when a new booking appears on a platform or someone sends a request through `/book`:

```
New Airbnb booking
Fri, 07 May 2027 to Sun, 09 May 2027
2 nights
```

Alerts are off until you set them up:

1. In Telegram, open a chat with [@BotFather](https://t.me/BotFather), send `/newbot` and follow the steps. It gives you a token. Keep it private, because anyone who has it controls the bot.
2. Open your new bot and send it any message. A bot can't write to you first.
3. Add the token to `.env` (or `config.txt`): `TELEGRAM_BOT_TOKEN=...`
4. Run `node server.js --test-telegram` in the StayView folder. It lists the chats that have written to the bot. Anyone can write to it, so check that the name is yours, then add it: `TELEGRAM_CHAT_ID=...`
5. Run the same command again. A test message should arrive.
6. Restart StayView.

With an executable, use its name instead of `node server.js`, for example `./stayview-linux --test-telegram`, or `.\stayview-win.exe --test-telegram` in a Windows terminal.

Good to know:

- **Same-day turnarounds** — you also get a message the day before one guest leaves and the next arrives, from 09:00 by the clock of the computer StayView runs on. It is sent once. If the booking that causes it only appears later that day, it is sent then. If a booking is cancelled afterwards, there is no follow-up.
- **They aren't instant.** A platform has to update its calendar first, and StayView checks every 2 hours unless you change `POLL_INTERVAL_MINUTES`. Requests through `/book` are sent straight away.
- **What is sent** — the platform, the dates and the number of nights, plus the property's name if you have more than one. Guest names, contact details and booking references are left out, because the message passes through Telegram.
- **If it can't be sent**, it waits in `pending-alerts.json` and is tried again until the stay is over: after 5 minutes at first, then less often, at most an hour apart. A turnaround reminder is dropped at midnight, when it no longer applies.
- **Dates you close by hand on Booking.com** can trigger an alert or a turnaround reminder too, because its calendar labels them the same way as a booking.
- **Cancellations and changed dates** don't have alerts of their own. If a platform gives a booking a new ID when its dates change, it arrives as a new booking.
- **A booking that drops out of a calendar and comes back** within a day, with the same dates, isn't announced again.
- **No alert** for bookings that were already there when a calendar was first read.

> Your `.env` file is listed in `.gitignore` and will never be committed.

### 3. Run

```bash
node server.js
```

Open `http://localhost:3456` in your browser.

## Direct Booking Engine

Guests can book directly at `http://your-server:3456/book` without going through a platform.

> **⚠️ Don't put StayView on the internet as it is.** It has no login. Anyone who can open the booking page can also open the dashboard, and see and delete your direct bookings with the guests' contact details. Keep it on your home network. To offer `/book` to guests, put a reverse proxy in front that asks for a password on everything except `/book`, `/js/`, `/css/`, `/api/property`, `/api/availability` and `/api/book`. Match those `/api/` paths exactly: `/api/bookings` holds the guest details.

**Double-booking protection.** The page shows a night as taken if it is booked or blocked on any platform feed, or already has a direct booking. When a guest sends a request, the server fetches every platform feed again before accepting it:

- If a platform can't be reached, its cached copy is used only if it is under an hour old. Otherwise the request is refused with "We can't confirm availability right now", rather than treating that platform's nights as free.
- To keep the page fast, it reuses feeds fetched in the last 10 minutes. If a platform has never been read successfully, the page tells guests that some dates shown as free may already be taken.

**Limits on booking requests.** One address can send 20 requests an hour, for up to 365 nights each. Behind a reverse proxy, all guests share one address, so they share that limit.

**Other websites are kept out.** Browsers only let StayView's own pages read it, book or delete bookings, and the dashboard can't be shown inside another page. This isn't a login: other programs on your network can still use StayView, and so can a website that manages to pose as StayView's own address. A script that sends bookings to `/api/book` must use `Content-Type: application/json`.

To manually capture a walk-in or phone booking, add an entry to `bookings.json` in the same folder as `server.js`:

```json
[
  {
    "uid": "direct-1234567890",
    "source": "direct",
    "name": "Guest Name",
    "email": "guest@email.com",
    "phone": "+27821234567",
    "guests": 2,
    "checkin": "2026-08-01",
    "checkout": "2026-08-05",
    "nights": 4,
    "total": 4800,
    "currency": "ZAR",
    "status": "confirmed",
    "created": "2026-07-17T08:00:00.000Z"
  }
]
```

Give every booking its own `uid`, and write dates as `YYYY-MM-DD`. Click **Refresh** in the dashboard header to load the new booking. Direct bookings appear in purple and can be deleted from the dashboard with the bin button on their card.

### Blocking direct bookings on the platforms

A direct booking only exists in StayView — Airbnb, Booking.com and Lekkeslaap don't know about it, so block its nights on the platforms yourself. If your platforms import each other's calendars, blocking on one is usually enough: the others pick it up when they next sync, typically within a few hours.

The dashboard checks this for you. For every upcoming direct booking it compares the nights with each platform's calendar and shows:

| Shown | Meaning |
|---|---|
| **Not yet blocked on …** | The platform's calendar doesn't show those nights as taken yet. Block them, or wait for the platforms to sync |
| **… has its own booking on this night — possible double booking** (red) | The platform has a guest booked on a night the direct booking also uses |
| **Blocked on Airbnb and Lekkeslaap** (green badge) | Every platform StayView can check shows the nights as taken |

Booking.com can't be checked: its calendar doesn't list dates it closed through a sync with another platform, and it labels everything it does list as "CLOSED - Not available". The check updates whenever StayView reads the calendars again — click **Refresh** after blocking. See [#77](https://github.com/louisnelza/stayview/issues/77) for options to make blocking automatic.

If `bookings.json` can't be used after an edit — a missing comma, a stray bracket, a date like `2027-1-5`, or anything that isn't a list of bookings — StayView pauses direct bookings rather than risk overwriting the file. The dashboard shows a warning, guests are asked to try again later, and the file is left exactly as it is. Fix the mistake (a JSON validator will point to it) and click **Refresh**.

## Booking History

Platforms drop a stay from their calendar soon after it ends. StayView keeps every stay, direct booking and blocked period it sees in `bookings-history.json`, and shows them on the dashboard's **History** page: one block per month, with a strip of booked nights and a list of stays. Cancelled stays are listed separately at the bottom and don't count towards any figure.

A month only shows how full it was once it is over and StayView recorded all of it. Until then it shows the nights counted so far. Past stays also stay in the month calendar on the Today page.

- **It starts the day you install this version.** Stays that had already left the platforms' calendars aren't included.
- **Keep StayView running.** It only knows what it sees when it reads the calendars, every two hours by default. With `POLL_INTERVAL_MINUTES=0` the history is only updated when you click **Refresh**.
- **Completed or cancelled?** A stay that leaves the calendar before its check-out date is listed as cancelled; one that leaves on or after that date is completed. If a stay is cancelled and its check-out passes while StayView is switched off, it is recorded as completed.
- **A platform being down changes nothing.** Only a calendar that was read successfully can mark a stay as cancelled, and a stay that comes back is no longer cancelled.
- **Booking.com closures look like stays**, because its calendar labels both the same way. They are kept as stays.
- **No guest names or contact details** are kept in the history. Past platform stays are shown as "Airbnb Guest" and so on.
- **Back the file up.** It can't be rebuilt. On hosts that wipe their disk on each deploy, such as Render's free plan, it starts again every time.

If the file can't be read, for example after a hand edit, StayView stops recording, shows a warning on the dashboard, and leaves the file as it is until you fix it.

`GET /api/history` returns the same records as JSON: `propertyId`, `source`, `checkin`, `checkout`, `nights`, `isBlocked`, `firstSeen`, `lastSeen` and `status` (`booked`, `completed` or `cancelled`).

## Summary Endpoint

`GET /api/summary` gives scripts and AI agents the worked-out answers as JSON, so they don't have to read the raw calendars:

```bash
curl "http://your-server:3456/api/summary?from=2026-12-01&to=2026-12-14"
```

Both dates are included. `from` defaults to today and `to` to 90 days after `from`; the longest range is 366 days. Invalid dates get a 400 with an `error` message.

```json
{
  "from": "2026-12-01",
  "to": "2026-12-14",
  "complete": true,
  "properties": [
    {
      "id": 1,
      "name": "Beach Cottage",
      "complete": true,
      "feeds": [
        { "platform": "airbnb", "readable": true, "lastFetchedAt": "2026-12-01T06:00:00.000Z", "stale": false },
        { "platform": "booking", "readable": true, "lastFetchedAt": "2026-12-01T06:00:00.000Z", "stale": false }
      ],
      "directBookingsReadable": true,
      "stays": [
        { "source": "airbnb", "checkin": "2026-12-01", "checkout": "2026-12-04", "nights": 3 },
        { "source": "booking", "checkin": "2026-12-04", "checkout": "2026-12-07", "nights": 3 },
        { "source": "direct", "checkin": "2026-12-08", "checkout": "2026-12-11", "nights": 3 }
      ],
      "blocks": [
        { "checkin": "2026-12-12", "checkout": "2026-12-14", "nights": 2 }
      ],
      "openNights": ["2026-12-07", "2026-12-11", "2026-12-14"],
      "gaps": [
        { "checkin": "2026-12-07", "checkout": "2026-12-08", "nights": 1 }
      ],
      "turnovers": [
        { "date": "2026-12-04", "sameDaySwap": true },
        { "date": "2026-12-07", "sameDaySwap": false },
        { "date": "2026-12-11", "sameDaySwap": false }
      ],
      "overlappingNights": []
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `complete` | `false` if a platform has never been read or `bookings.json` can't be read. Some taken nights may then be missing, so don't trust `openNights` |
| `feeds` | When each calendar was last read. `stale` is `true` once it is older than two polling intervals; the last good copy is still used |
| `stays` | Every stay with a night in the range, with its full dates even if it runs past the range |
| `blocks` | Nights blocked on a platform that no stay accounts for. If your platforms import each other's calendars, a stay on one is a block on the others; it is listed once, as a stay |
| `openNights` | Nights from today on that nothing takes, the same nights the booking page offers. Past nights are never listed, because platforms drop past stays from their calendars |
| `gaps` | Open nights from today on with a stay directly on both sides |
| `turnovers` | Checkout days. `sameDaySwap` means the next guest arrives that day |
| `overlappingNights` | Nights claimed by more than one stay: a possible double booking |

**Booking.com closures look like stays.** Its calendar labels everything "CLOSED - Not available", so StayView can't tell dates you closed by hand from a reservation and lists both under `stays`. Check the extranet before counting on one.

The endpoint only reads what StayView has already cached, and never contacts the platforms itself. StayView refreshes them every two hours by default (`POLL_INTERVAL_MINUTES`); check `stale` before relying on an answer. Guest names, contact details, booking references and iCal URLs are never included.

## Where to find your iCal URLs

| Platform | Location |
|---|---|
| **Airbnb** | Calendar → Availability settings → Export calendar |
| **Booking.com** | Property → Calendar → Export calendar |
| **Lekkeslaap** | Supplier dashboard → Calendar → iCal export |

## Deploying to a Raspberry Pi

Run StayView as a systemd service so it starts on boot and is restarted automatically if it ever stops.

### 1. Install Node.js and get the code

```bash
sudo apt update && sudo apt install -y nodejs git
git clone https://github.com/louisnelza/stayview.git ~/stayview
cd ~/stayview
cp .env.example .env   # then add your iCal URLs
```

StayView needs Node.js 18 or newer — check with `node --version`.

### 2. Edit the service file

The repo includes `stayview.service`:

```ini
[Unit]
Description=StayView rental dashboard
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=pi
WorkingDirectory=/home/pi/stayview
ExecStart=/usr/bin/node /home/pi/stayview/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Change three things to match your Pi:

- `User` — the account that owns the `stayview` folder (run `whoami`)
- `WorkingDirectory` and the path in `ExecStart` — where you cloned the repo
- `/usr/bin/node` — the output of `which node`

### 3. Install and start it

```bash
sudo cp stayview.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now stayview
```

`enable` makes it start on every boot; `--now` also starts it straight away. Open `http://<your-pi-address>:3456` from any device on the same network.

### How it stays alive

- **On boot** — `WantedBy=multi-user.target` starts the service whenever the Pi powers up, and `After=network-online.target` waits for the network so the first calendar fetch can succeed.
- **After a crash** — `Restart=always` brings the server back five seconds (`RestartSec=5`) after it exits for any reason.
- **After a power cut** — nothing to do; the Pi boots and the service starts itself.

### Day-to-day commands

```bash
systemctl status stayview          # is it running?
journalctl -u stayview -f          # follow the logs
sudo systemctl restart stayview    # restart after changing .env or updating
sudo systemctl stop stayview       # stop it
sudo systemctl disable stayview    # stop it starting on boot
```

To update to a newer version:

```bash
cd ~/stayview && git pull && sudo systemctl restart stayview
```

## Deploying to Render (live URL)

> **⚠️ A Render address is public and StayView has no login.** If you add your real calendar links, anyone with the address can see your bookings. Use Render for the demo, and see the [warning about the booking page](#direct-booking-engine).

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy)

1. Go to [render.com](https://render.com) and sign in with GitHub
2. **New → Web Service → Connect** your `stayview` repo
3. Settings:
   - **Runtime**: Node
   - **Build command**: *(leave empty)*
   - **Start command**: `node server.js`
4. For a demo with sample data, skip this step. Under **Environment**, add your property variables (e.g. `PROPERTY_1_NAME`, `PROPERTY_1_AIRBNB` etc.)
5. Click **Deploy**

> Render's free tier spins down after inactivity — first load may take ~30 seconds. Fine for a demo, use a paid tier for production.

## Running as an Executable (no Node.js required)

Download the latest release for your platform from [Releases](https://github.com/louisnelza/stayview/releases):

| File | Platform |
|---|---|
| `stayview-win.exe` | Windows |
| `stayview-macos` | macOS |
| `stayview-linux` | Linux |

Place the executable and `config.txt` in the same folder. Edit `config.txt` with your iCal URLs, then double-click (Windows) or run from terminal (Mac/Linux).

See `SETUP.md` for detailed instructions.

### Building the executables from source

The release files are built with [pkg](https://github.com/vercel/pkg), which is the project's only dev dependency:

```bash
npm install      # installs pkg
npm run build    # writes the three executables to dist/
```

This produces `dist/stayview-win.exe`, `dist/stayview-macos` and `dist/stayview-linux`.

## Runtime Files

These files are created automatically and are listed in `.gitignore`:

| File | Contents |
|---|---|
| `.env` | Your private iCal URLs and config |
| `config.txt` | Same as `.env` but for executable users |
| `bookings.json` | Direct bookings made through `/book` or manually added |
| `ical-cache.json` | Cached iCal data — serves stale data during platform outages |
| `bookings-history.json` | Every stay and blocked period seen so far. Back it up: it can't be rebuilt from the platforms |
| `known-uids.json` | Booking UIDs already seen per source — used to detect new bookings |
| `pending-alerts.json` | New booking alerts that haven't been sent yet |

## Stack

- **Frontend**: Vanilla HTML/CSS/JS, Geist + Geist Mono fonts (loaded from Google Fonts)
- **Backend**: Node.js built-in `http` / `https` modules — zero npm dependencies
- **Hosting**: Raspberry Pi with systemd, any Node.js host, or packaged executable
- **Config**: `.env` file (developers/Pi) or `config.txt` (executable users)