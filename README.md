# Multiplayer Puzzle (MVP1)

A turn-based jigsaw to play on your own or with up to 5 friends, over days. The host uploads a picture and picks 50, 100, 300 or 500 pieces. Players take turns dropping pieces on the board. A correct piece scores a point and earns another go. A wrong one goes back to your tray and passes the turn. Most correct pieces wins, and level scores are a draw.

## What's in MVP1

| Area | How it works |
| --- | --- |
| Create | Any JPEG, PNG or phone photo. It is checked on the device by NSFW.js before upload, cropped to fit the grid exactly, then cut into real jigsaw shapes. |
| Invite | Share link, QR code or email invite. 5 players max. You can also play on your own: a wrong piece just goes back to your tray and you try again, and solo games have no time limit. Turn order is random. |
| Late joiners | They join through the link and wait until the host lets them in. They go to the end of the turn order. |
| Sorting | Each player has their own tray, saved in their browser. You can sort any time, even when it isn't your turn. Hold a piece briefly on a phone to pick it up; a quick swipe scrolls. |
| Tray zoom | The tray zooms on its own, separately from the board: **− / +** buttons, pinch on a phone, or ctrl + scroll on a computer. A piece resizes to match when you drag it onto the board. |
| Sort into rows | **Sort ▾** sets your pieces out in neat, labelled rows: *corners & edges first* (Corners, Edges, Middle) or *by colour* (one row group per colour family). The rows reflow to fit when you zoom. Moving a piece by hand keeps it where you put it. **Shuffle** goes back to a loose pile. |
| Inspect | Double-tap (or double-click) a piece to see it large and sharp, with whether it's a corner, edge or middle piece. |
| Turns | Dropping a piece on the board is your attempt. It drops into the highlighted square. Dropping it back in your own tray is free. On a phone, the piece floats above your finger and stays big enough to see, and the board scrolls when you drag near its edge. |
| Faint picture | The picture shows faintly on the board as a guide. **Faint** turns it on or off (remembered per device). **Picture** shows the full picture. |
| Alerts | If you have the game open, you get a 5-4-3-2-1 countdown. If not, you get an email, plus a push alert if you turned those on. Extra turns send nothing. |
| Time per turn | The host picks 6, 12, 24 or 48 hours (default 12). Any move restarts the clock. The current player gets a reminder 2 hours before. If time runs out, their turn is skipped. If every player is skipped in a row, the game closes: everyone with an email gets the final results, and the game and its picture are deleted. Opening the link afterwards just shows the results. |
| Saving | Every move is saved on the server as it happens. The game shows **✓ Saved**, or **Reconnecting…** if the connection drops. |
| Leaving | A player can leave, or the host can remove them. Their pieces and score stay, tagged "left game". They can watch and ask to rejoin. |
| Devices | **Menu → Play on another device** gives you a personal link. Your tray starts fresh on each new device. |

Parked for MVP2: WhatsApp alerts.

## Run it locally

```bash
npm install
npm start            # http://localhost:3000
```

With no settings, games are saved to `./data` and emails are printed to the console.

## Deploy for free (Render + Supabase + Brevo)

### 1. Supabase (database)
1. Sign in at supabase.com (GitHub sign-in works) and create a new project. The free plan is fine.
2. Click **Connect**, then copy the **Session pooler** connection string. Use the pooler one, because Render can't reach the direct connection. Put your database password into it.
3. That's all. The app creates its own tables the first time it starts.

Note: free Supabase projects pause after a week with no activity. If that happens, restore the project from the Supabase dashboard.

### 2. Brevo (emails)
Render's free plan blocks normal email (SMTP), so the app sends through Brevo's web API instead. The free plan covers 300 emails a day.
1. Create a free account at brevo.com.
2. Under **Senders**, add and verify the email address you want to send from. A Gmail address works.
3. Under **SMTP & API → API keys**, create a key.

### 3. Render (hosting)
1. Push this folder to a GitHub repo, e.g. `multiplayer-puzzle`.
2. On Render, choose **New → Web Service**, pick the repo, then set:
   - Runtime: Node · Build: `npm install` · Start: `npm start` · Plan: Free
3. Add these environment variables:

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | the Supabase session pooler string |
| `DATABASE_PASSWORD` | optional: your database password. If set, it's used instead of whatever password is in the string, so you can leave `[YOUR-PASSWORD]` in it. Symbols in the password are fine either way. |
| `BREVO_API_KEY` | your Brevo API key |
| `EMAIL_FROM` | the sender address you verified in Brevo |
| `EMAIL_FROM_NAME` | `Multiplayer Puzzle` (optional) |
| `VAPID_SUBJECT` | `mailto:` + your email (used for push alerts) |
| `PUBLIC_URL` | optional: the site address, if Render's own isn't used |

Push alert keys are made automatically and saved in the database. Render provides the site address itself, so links in emails point to the right place.

The free plan sleeps after about 15 minutes idle, so the first visit can take up to a minute to load. Games are kept safe in Supabase while it sleeps.

### 4. Keep the turn clock ticking (free)
Render's free server sleeps when nobody is playing, so it can't send reminders or skip turns on time by itself. A free scheduler fixes that:
1. Create a free account at cron-job.org.
2. Add a job that opens `https://multiplayer-puzzle.onrender.com/api/tick` every 30 minutes.

Without it, nothing is lost: the clock catches up the moment anyone opens the game. Reminders and skips just arrive late. Waking the server every 30 minutes uses roughly half of Render's 750 free hours a month, which your other free services share.

Alternative: set `RESEND_API_KEY` instead of Brevo. Resend only emails your own address until you verify a domain.

## Tests

`tests/acceptance.test.js` plays a full game in up to 7 browsers at once and checks the Given/When/Then criteria AC1 to AC10, positive and negative. `tests/sorting.test.js` checks the tray: separate zoom, pinch, sorting into rows, and inspecting pieces on desktop and phone.

```bash
npm i -D playwright && npx playwright install chromium
DEV_EMAIL_LOG=1 PORT=3100 npm start      # in one terminal
node tests/acceptance.test.js            # in another
node tests/sorting.test.js
```

Never set `DEV_EMAIL_LOG` on the live site. It exposes the list of sent emails.

## Project layout

```
server/server.js   web server, live updates (Socket.IO), alerts
server/game.js     the game rules: turns, scoring, joining, leaving, end of game
server/store.js    saving games: Postgres/Supabase, or local files
server/notify.js   email (Brevo/Resend) and push alerts
public/js/         the app: screens, jigsaw cutting, board and tray
```
