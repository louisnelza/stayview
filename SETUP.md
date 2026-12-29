# StayView Setup Guide

## What you need

Just **two files** in the same folder:

| File | What it does |
|---|---|
| `stayview-win.exe` / `stayview-macos` / `stayview-linux` | The app (dashboard included) |
| `config.txt` | Your iCal URLs and settings go here |

> **Developers / Raspberry Pi users:** use a `.env` file instead of `config.txt` — same format, same keys. See the README for details.

---

## Step 1 — Add your iCal URLs to config.txt

Open `config.txt` in any text editor (Notepad, TextEdit, etc.) and paste your iCal URLs:

```
ICAL_AIRBNB=https://www.airbnb.com/calendar/ical/...
ICAL_BOOKING=https://ical.booking.com/v1/export?t=...
ICAL_LEKKESLAAP=https://www.lekkeslaap.co.za/suppliers/icalendar.ics?t=...
```

Only fill in the platforms you use. Leave the others blank.

### Optional: turnaround reminders

The dashboard shows a "New guest arriving — confirm the unit is serviced and ready" reminder when a guest checks in within 3 days of the previous checkout. To change the number of days, add this line to `config.txt`:

```
TURNAROUND_GAP_DAYS=3
```

Use 0 to turn this reminder off. Checkout-day and same-day turnaround reminders always appear. After changing it, save `config.txt` and reload the dashboard page in your browser (the Refresh button doesn't pick up this setting). See the README for more.

### Optional: new booking alerts on Telegram

StayView can send you a Telegram message when a new booking comes in, and the day before one guest leaves and the next arrives. It never includes guest details.

1. In Telegram, message **@BotFather**, send `/newbot` and follow the steps. It gives you a token. Keep it private.
2. Open your new bot and send it any message.
3. Add the token to `config.txt`:
   ```
   TELEGRAM_BOT_TOKEN=your token
   ```
4. Open a terminal in the StayView folder and run the command for your computer:
   - **Windows:** `.\stayview-win.exe --test-telegram`
   - **Mac:** `./stayview-macos --test-telegram`
   - **Linux:** `./stayview-linux --test-telegram`
5. It lists the chats that have written to your bot. Check that the name is yours, then add its line to `config.txt`:
   ```
   TELEGRAM_CHAT_ID=your number
   ```
6. Run the command from step 4 again. A test message should arrive. Then start StayView, or restart it if it was running.

See the README for what triggers an alert.

### Where to find your iCal URLs

**Airbnb**
1. Go to airbnb.com → Calendar
2. Click Availability settings
3. Scroll to Export calendar → Copy link

**Booking.com**
1. Go to your property extranet
2. Calendar → Export calendar
3. Copy the iCal link

**Lekkeslaap**
1. Log in to your supplier dashboard
2. Calendar → iCal export
3. Copy the link

---

## Step 2 — Run the app

**Windows:** Double-click `stayview-win.exe`

**Mac:** Open Terminal, drag `stayview-macos` into it, press Enter
> First time only: right-click → Open → Open (to bypass Gatekeeper)

**Linux:** Open a terminal in this folder and run `./stayview-linux`

---

## Step 3 — Open the dashboard

Once running you'll see:
```
StayView running!
  Local:   http://localhost:3456
  Network: http://192.168.x.x:3456
```

Open **http://localhost:3456** in your browser.

- Use the **Local** link on this computer
- Use the **Network** link from your phone or other devices on the same WiFi

---

## Updating your iCal URLs

Just edit `config.txt`, save it, and click **Refresh** in the dashboard header.
No need to restart the app.

---

## Stopping the app

Press `Ctrl+C` in the terminal, or just close the terminal window.

---

## Demo mode

Click **Demo** in the top right to see sample data without setting up any iCal URLs.