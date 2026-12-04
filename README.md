# Salem Sasquatch site

Live at https://salemsasquatch.com (deployed by GitHub Pages).

## Where the data comes from

The schedule, final scores, standings and stats all come from the Salem
Sasquatch pages on [thecohl.com](https://www.thecohl.com/page/show/9440520-salem-sasquatch).
`scripts/update_league_data.py` reads them and writes:

- `data/schedule.json`: every game, with final scores (and OT/SO) once played
- `data/standings.json`: East and West division standings
- `data/stats.json`: skater, goalie and team stats
- `data/games/<id>.json`: box score for each finished game, shown on `game.html?id=<id>` (click a score on the schedule)

The **Update league data** GitHub Action runs every Monday at 9:00 AM EST
(10:00 AM during daylight saving time). If anything changed, it commits the new
files and redeploys the site. To update right away, open the repo's **Actions**
tab, pick **Update league data** and click **Run workflow**.

If a page can't be read, its file is left as it was and the run fails, so
GitHub emails you. Nothing on the site is replaced with incomplete data.

To fix a wrong score or stat, fix it on thecohl.com; the next update picks it up.

## New season

Update `SUBSEASON`, `SEASON`, `SEASON_START_YEAR` and the team page numbers at
the top of `scripts/update_league_data.py` to match the new season's links on
thecohl.com.

## Videos

The **Videos** page (`videos.html`) isn't linked from the menu right now (to bring the tab back, add
`<a href="videos.html">Videos</a>` after the Stats link in each page's `<nav>`). It shows every video in [`data/videos.json`](data/videos.json),
grouped by season, newest first. Videos tied to one of this season's games also show at the
top of that game's box score, and its schedule row reads "Video & box score". The list is
edited by hand; each entry looks like:

```json
{ "id": "abcdefghijk", "game": "45919860", "label": "Full game",
  "title": "Title as on YouTube", "channel": "Scott Isbell", "posted": "2026-10-26" }
```

- `id`: the part after `watch?v=` or `youtu.be/`
- `game`: this season's game id (the number in `game.html?id=...`); leave it out for other videos
- `gameDate`: the game day, for an older game (otherwise the page shows the posted date)
- `label`: a short tag such as "Full game", "Highlight" or "Mic'd up"
- `embed: false`: for a video whose owner doesn't allow playing it on other sites; it
  opens on YouTube instead (the Hudson Valley Reapers video is like this)

YouTube's player loads only when someone presses play.

## Roster

The roster is edited by hand in [`roster.json`](roster.json).

## Tickets

Home-game tickets are $10, paid with PayPal or Venmo through PayPal's buttons
(`js/payments.js`). Each order carries the game, ticket count and buyer's name.

- **Client ID** (public): `PAYPAL_CLIENT_ID` at the top of `js/payments.js`.
  While it's empty, the ticket dialog says online sales are coming soon.
- **Secret key**: only in the repo's GitHub secrets as `PAYPAL_CLIENT_ID` and
  `PAYPAL_CLIENT_SECRET` (Settings > Secrets and variables > Actions). Never in
  the site's files. For sandbox credentials, add a repo variable `PAYPAL_ENV` = `sandbox`.
- The PayPal app needs **Transaction search** turned on in the PayPal developer dashboard.

The **Sync ticket sales** GitHub Action runs every 15 minutes. `scripts/sync_tickets.py`
reads sales from PayPal and writes `data/tickets.json`, which the admin page shows
by game. PayPal can take up to about 3 hours to report a sale. Refunded orders
drop off. Orders whose amount isn't $10 a ticket are flagged.

`data/tickets.json` is public like the rest of the site, so it holds only each
buyer's first initial, last name and ticket count. Emails and payments stay in PayPal.

### Ticket emails and QR codes

Each order gets a random ticket code at checkout (`js/ticket.js`), sent to PayPal in
the order's invoice ID. Right after paying, the buyer lands on `ticket.html#<code>`,
which shows their ticket and, on that device only, a receipt.

The sync also writes `data/ticket-passes.json`: one entry per ticket, keyed by a hash
of its code and encrypted with a key made from the code, so the public file reveals
no codes, names or emails. Scanning a ticket's QR code opens `ticket.html#<code>`,
which decrypts its entry and shows the ticket with **Paid · Confirmed**, **Payment
pending**, or **Refunded · Not valid**, plus how many people it admits (lowered
after a partial refund). A ticket can be scanned any number of times; the site
doesn't track who has already entered.

New paid tickets are emailed to the buyer's PayPal email address once each: a branded
ticket with its QR code, the game, and a receipt. To turn this on:

1. Turn on 2-Step Verification for the team Gmail account, then create an
   **app password** (Google Account > Security > App passwords).
2. Add repo secrets `EMAIL_ADDRESS` (the Gmail address) and `EMAIL_APP_PASSWORD`.

Orders made before ticket codes existed (before Dec 2, 2026) get a code made from the
PayPal secret, so replacing the PayPal secret breaks those older QR codes. Tickets for
games already played aren't emailed.

Until then, tickets still work from the QR page, and the waiting emails go out on the
first run after the secrets are added. Gmail allows about 500 emails a day.
To change the price, change `TICKET_PRICE` in both `js/payments.js` and `scripts/sync_tickets.py`.

## Analytics

Google Analytics 4, set up in `js/analytics.js` (paste the property's Measurement ID,
`G-...`, into `GA_MEASUREMENT_ID`; while it's empty nothing loads). Every public page
loads it; the admin page doesn't. Besides traffic, locations, referrers and engaged
time, it sends these events:

- `ticket_button_click` (game_id): a "Get tickets" button
- `purchase` (value, items, payment_type): a completed PayPal or Venmo payment; no names or emails
- `box_score_click` (game_id) and `instagram_click`
- `video_play` (game_id, video_id): a game video was started

Visits to a copy of the site running on your own computer (localhost) aren't counted.

Pages are reported without the part after `#`, which on `ticket.html` is the ticket's
secret code. Tag links you share (for example `?utm_source=instagram`) so their visits
are credited correctly, including ones that arrive through salemsquatch.com.
