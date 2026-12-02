"""Read ticket sales from PayPal, publish tickets, and email each buyer their ticket.

Each online order (made by js/payments.js) carries:
  custom_id   "gameId|quantity|full name|paypal or venmo"
  invoice_id  "SQ-gameId-<ticket code>"   the secret code behind the ticket's QR code

This script lists the account's transactions with PayPal's Transaction Search API,
keeps the ticket sales, accounts for refunds, and writes two public files:

  data/tickets.json         buyer list for the admin page: first initial, last name, count
  data/ticket-passes.json   one encrypted entry per ticket, for ticket.html (the QR code page)

ticket-passes.json never contains a ticket code, name or email in readable form. Each
entry is keyed by SHA-256("squatch-ticket:id:" + code) and encrypted with AES-GCM under
SHA-256("squatch-ticket:key:" + code), so only someone with the QR code can open it
(js/ticket.js does the same in the browser).

New paid tickets are emailed to the PayPal account's email address, once each. Emails,
amounts and payment details are never written to the repo or printed in the logs.

Environment variables (GitHub repo secrets in the "Sync ticket sales" workflow):
  PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET   the PayPal app's API credentials
  PAYPAL_ENV                               "live" (default) or "sandbox"
  EMAIL_ADDRESS, EMAIL_APP_PASSWORD        Gmail address and app password that send tickets;
                                           without them, tickets are published but not emailed
                                           (they're emailed on the first run after they're added)
  SMTP_HOST                                optional; default smtp.gmail.com (tries port 465, then 587)
  SITE_URL                                 optional; default https://salemsasquatch.com

Orders made before checkout created ticket codes get one made from the PayPal secret
(see legacy_code), so replacing that secret breaks those older orders' QR codes.
Tickets for games already played aren't emailed.

PayPal can take up to about 3 hours to list a new sale in Transaction Search, and the
app must have "Transaction search" turned on in the PayPal developer dashboard.

Needs: pip install cryptography segno
Usage: python scripts/sync_tickets.py [data_dir]
"""
import base64
import hashlib
import hmac
import html
import io
import json
import os
import re
import smtplib
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta, timezone
from email.message import EmailMessage
from email.utils import formataddr, make_msgid
from pathlib import Path
from zoneinfo import ZoneInfo

TICKET_PRICE = 10.00                                  # must match js/payments.js
SALES_START = datetime(2026, 11, 1, tzinfo=timezone.utc)  # first day online sales could exist
ORDER = re.compile(r"^(\d+)\|(\d+)\|([^|]+?)(?:\|(paypal|venmo))?$")  # gameId|quantity|full name|method
INVOICE = re.compile(r"^SQ-(\d+)-([a-z2-7]{26})$")     # SQ-gameId-<ticket code>
SUFFIXES = {"jr", "jr.", "sr", "sr.", "ii", "iii", "iv"}
ROOT = Path(__file__).resolve().parent.parent


def api_base():
    return "https://api-m.sandbox.paypal.com" if os.environ.get("PAYPAL_ENV", "").lower() == "sandbox" \
        else "https://api-m.paypal.com"


def request(url, *, data=None, headers=None):
    req = urllib.request.Request(url, data=data, headers=headers or {})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        body = err.read().decode("utf-8", "replace")[:500]
        raise RuntimeError(f"PayPal said {err.code} for {url.split('?')[0]}: {body}") from None


def token(client_id, secret):
    auth = base64.b64encode(f"{client_id}:{secret}".encode()).decode()
    res = request(f"{api_base()}/v1/oauth2/token", data=b"grant_type=client_credentials",
                  headers={"Authorization": f"Basic {auth}", "Content-Type": "application/x-www-form-urlencoded"})
    return res["access_token"]


def transactions(access_token):
    """Every transaction since SALES_START, in 31-day windows (PayPal's limit).

    Windows run backwards from now, so only the newest window touches recent hours."""
    end = datetime.now(timezone.utc).replace(microsecond=0)
    fmt = lambda d: d.strftime("%Y-%m-%dT%H:%M:%SZ")
    while end > SALES_START:
        start = max(end - timedelta(days=31) + timedelta(seconds=1), SALES_START)
        page, pages = 1, 1
        while page <= pages:
            q = urllib.parse.urlencode({"start_date": fmt(start), "end_date": fmt(end),
                                        "fields": "transaction_info,payer_info", "page_size": 500, "page": page})
            res = request(f"{api_base()}/v1/reporting/transactions?{q}",
                          headers={"Authorization": f"Bearer {access_token}"})
            yield from res.get("transaction_details", [])
            pages = res.get("total_pages", 1) or 1
            page += 1
        end = start - timedelta(seconds=1)


def short_name(full):
    """'Mary Ann Smith Jr.' -> 'M. Smith Jr.'"""
    words = tidy_name(full).split()
    if len(words) < 2:
        return full
    last = words[-1]
    if last.lower() in SUFFIXES and len(words) > 2:
        last = f"{words[-2]} {last}"
    return f"{words[0][0].upper()}. {last}"


def tidy_name(full):
    # Capitalize words typed in all lowercase ("jane smith"), leave others ("McDonald") alone.
    return " ".join(w[0].upper() + w[1:] if w.islower() else w for w in full.split())


# ---- Reading sales ----

def read_orders(details):
    """Ticket orders from PayPal transactions, oldest first, with refunds applied."""
    sales, refunds = {}, {}
    for d in details:
        t = d.get("transaction_info", {})
        amount = float(t.get("transaction_amount", {}).get("value", 0) or 0)
        if amount < 0 and t.get("paypal_reference_id"):
            refunds[t["paypal_reference_id"]] = refunds.get(t["paypal_reference_id"], 0) - amount
            continue
        m = ORDER.match((t.get("custom_field") or "").strip())
        if not m or amount <= 0 or t.get("transaction_status") not in ("S", "P"):
            continue
        inv = INVOICE.match((t.get("invoice_id") or "").strip())
        sales[t["transaction_id"]] = {
            "transaction": t["transaction_id"],
            "game": m.group(1), "qty": int(m.group(2)), "fullName": tidy_name(m.group(3).strip()),
            "method": {"venmo": "Venmo", "paypal": "PayPal"}.get(m.group(4), "PayPal or Venmo"),
            "code": inv.group(2) if inv and inv.group(1) == m.group(1) else legacy_code(t["transaction_id"]),
            "amount": amount, "pending": t.get("transaction_status") == "P",
            "when": t.get("transaction_initiation_date", ""),
            "email": (d.get("payer_info") or {}).get("email_address"),
        }
    orders = []
    for s in sorted(sales.values(), key=lambda s: s["when"]):
        s["refunded"] = refunds.get(s["transaction"], 0)
        # People the ticket still admits after any partial refund.
        s["admit"] = max(0, min(s["qty"], int((s["amount"] - s["refunded"]) / TICKET_PRICE + 0.005)))
        if s["refunded"] >= s["amount"] - 0.005:
            s["admit"] = 0
        s["status"] = "refunded" if s["admit"] == 0 else "pending" if s["pending"] else "paid"
        orders.append(s)
    return orders


def buyer_list(orders):
    games = {}
    for s in orders:
        if s["status"] == "refunded":
            continue
        row = {"name": short_name(s["fullName"]), "qty": s["qty"]}
        notes = []
        expected = s["qty"] * TICKET_PRICE
        if abs(s["amount"] - expected) > 0.005:
            notes.append(f"paid ${s['amount']:.2f}, expected ${expected:.2f}")
        if s["refunded"]:
            notes.append(f"${s['refunded']:.2f} refunded")
        if s["pending"]:
            notes.append("payment pending")
        if notes:
            row["note"] = "; ".join(notes)
        games.setdefault(s["game"], []).append(row)
    return {"games": games}


# ---- Encrypted ticket entries ----

def legacy_code(transaction_id):
    """A ticket code for an order made before checkout created one (before Dec 2, 2026).

    Made from the transaction ID and the PayPal app's secret key, so it's the same on every
    run but can't be worked out without that secret. If the PayPal secret is ever replaced,
    these older orders' QR codes stop working (orders with their own code are unaffected)."""
    key = os.environ.get("PAYPAL_CLIENT_SECRET")
    if not key:
        return None
    digest = hmac.new(key.encode(), f"legacy-ticket:{transaction_id}".encode(), hashlib.sha256).digest()[:16]
    return base64.b32encode(digest).decode().rstrip("=").lower()


def sha(text):
    return hashlib.sha256(text.encode("utf-8")).digest()


def lookup_id(code):
    return sha(f"squatch-ticket:id:{code}").hex()


def order_number(code):
    return f"SQ-{lookup_id(code)[:8].upper()}"


def ticket_url(code):
    return f"{os.environ.get('SITE_URL', 'https://salemsasquatch.com').rstrip('/')}/ticket.html#{code}"


def pass_data(s):
    return {"name": s["fullName"], "qty": s["admit"] or s["qty"], "game": s["game"],
            "status": s["status"], "purchased": s["when"]}


def encrypt(code, data):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    iv = os.urandom(12)
    ct = AESGCM(sha(f"squatch-ticket:key:{code}")).encrypt(iv, json.dumps(data, sort_keys=True).encode(), None)
    return {"iv": base64.b64encode(iv).decode(), "ct": base64.b64encode(ct).decode()}


def decrypt(code, entry):
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    try:
        plain = AESGCM(sha(f"squatch-ticket:key:{code}")).decrypt(
            base64.b64decode(entry["iv"]), base64.b64decode(entry["ct"]), None)
        return json.loads(plain)
    except Exception:
        return None


def build_passes(orders, old):
    """Encrypted entries for every order with a ticket code. An entry whose details
    haven't changed keeps its old ciphertext, so the file only changes when a ticket does."""
    passes = {}
    for s in orders:
        if not s["code"]:
            continue
        key, data = lookup_id(s["code"]), pass_data(s)
        prev = old.get(key)
        entry = {k: prev[k] for k in ("iv", "ct")} if prev and decrypt(s["code"], prev) == data else encrypt(s["code"], data)
        if prev and prev.get("emailed"):
            entry["emailed"] = True
        passes[key] = entry
    return passes


# ---- Emailing tickets ----

def fmt_game(game):
    d = date.fromisoformat(game["date"])
    return {"weekday": d.strftime("%a").upper(), "day": f"{d.strftime('%b')} {d.day}, {d.year}".upper(),
            "long": f"{d.strftime('%A, %B')} {d.day}, {d.year}", "short": f"{d.strftime('%a, %b')} {d.day}",
            "season": f"{d.year}–{str(d.year + 1)[2:]}" if d.month >= 7 else f"{d.year - 1}–{str(d.year)[2:]}"}


def fmt_purchased(when):
    try:
        t = datetime.strptime(when, "%Y-%m-%dT%H:%M:%S%z")
    except ValueError:
        return when
    try:
        t = t.astimezone(ZoneInfo("America/New_York"))
    except Exception:  # no time zone data on this machine
        t = t.astimezone(timezone(timedelta(hours=-5)))
    return f"{t.strftime('%b')} {t.day}, {t.year}, {t.strftime('%I:%M %p').lstrip('0')}"


def qr_png(text):
    import segno
    buf = io.BytesIO()
    segno.make(text, error="m").save(buf, kind="png", scale=8, border=2, dark="#2a1942")
    return buf.getvalue()


def email_html(s, game, g):
    e = html.escape
    qty, admit = s["qty"], s["admit"]
    each = s["amount"] / qty if qty else TICKET_PRICE
    url = ticket_url(s["code"])
    oswald = "Oswald, 'Arial Narrow', 'Helvetica Neue', Arial, sans-serif"
    label = f"font-family:{oswald};font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#d9cfe6;"
    box = "border:1px solid #6d5a88;border-radius:6px;padding:6px 10px;"
    big = f"font-family:{oswald};font-size:22px;font-weight:bold;color:#f8f1e3;line-height:1.1;"
    row = lambda k, v: (f'<tr><td style="padding:3px 0;color:#6b6076;">{k}</td>'
                        f'<td style="padding:3px 0;text-align:right;">{v}</td></tr>')
    return f"""<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<link href="https://fonts.googleapis.com/css2?family=Oswald:wght@500;700&display=swap" rel="stylesheet"></head>
<body style="margin:0;padding:0;background:#f8f1e3;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f8f1e3;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;font-family:Arial,Helvetica,sans-serif;color:#1d1428;">

<tr><td style="padding:0 4px 16px;">
  <table role="presentation" cellpadding="0" cellspacing="0"><tr>
    <td><img src="cid:logo" width="56" height="56" alt="Salem Sasquatch" style="display:block;border-radius:50%;"></td>
    <td style="padding-left:12px;font-family:{oswald};font-size:22px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#402761;">
      Salem <span style="color:#c4561b;">Sasquatch</span></td>
  </tr></table>
</td></tr>

<tr><td style="padding:0 4px 18px;font-size:16px;line-height:1.5;">
  <p style="margin:0 0 8px;font-family:{oswald};font-size:26px;text-transform:uppercase;color:#402761;">You're going to the game!</p>
  <p style="margin:0;">Thanks, {e(s["fullName"].split()[0])}. Here {"is your ticket" if admit == 1 else f"are your {admit} tickets"} for
  Sasquatch vs {e(game["opponent"])}. Show the QR code at the game, on your phone or printed.</p>
</td></tr>

<tr><td>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-radius:14px;overflow:hidden;background:#fffdf8;border:1px solid #ddd2bf;">
<tr>
  <td valign="top" style="background:#2f1d4a;background-image:linear-gradient(160deg,#402761,#2a1942);border-left:8px solid #c4561b;padding:16px 18px 18px;color:#f8f1e3;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px solid #5d4a78;"><tr>
      <td style="padding-bottom:10px;font-family:{oswald};font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#f8f1e3;">Salem Sasquatch Hockey</td>
      <td align="right" style="padding-bottom:10px;{label}">{g["season"]} Season</td>
    </tr></table>
    <div style="font-family:{oswald};text-transform:uppercase;line-height:1.05;padding:14px 0 6px;">
      <div style="font-size:30px;font-weight:bold;color:#f8f1e3;">Salem Sasquatch</div>
      <div style="font-size:12px;letter-spacing:4px;color:#f0a070;padding:3px 0;">VS</div>
      <div style="font-size:24px;font-weight:bold;color:#f8f1e3;">{e(game["opponent"])}</div>
    </div>
    <div style="font-family:{oswald};font-size:17px;letter-spacing:1px;color:#f8f1e3;">{g["weekday"]} {g["day"]} &nbsp; <span style="color:#f0a070;">{e(game["time"])}</span></div>
    <div style="font-size:12px;letter-spacing:2px;text-transform:uppercase;color:#d9cfe6;padding-top:2px;">{e(game["location"])}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:14px 0 10px;"><tr>
      <td width="33%" style="padding-right:6px;"><div style="{box}"><div style="{label}">Section</div><div style="{big}">GA</div></div></td>
      <td width="33%" style="padding:0 3px;"><div style="{box}"><div style="{label}">Admit</div><div style="{big}">{admit}</div></div></td>
      <td width="33%" style="padding-left:6px;"><div style="{box}"><div style="{label}">Game</div><div style="{big}">{e(game["id"])}</div></div></td>
    </tr></table>
    <div style="{label}">Ticket holder</div>
    <div style="font-family:{oswald};font-size:19px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:#f8f1e3;">{e(s["fullName"])}</div>
  </td>
  <td valign="middle" align="center" width="180" style="width:180px;border-left:2px dashed #ddd2bf;padding:16px 12px;text-align:center;">
    <div style="font-family:{oswald};font-size:13px;letter-spacing:2px;text-transform:uppercase;color:#6b6076;">Admit <span style="font-size:24px;color:#402761;font-weight:bold;">{admit}</span></div>
    <a href="{e(url)}"><img src="cid:qr" width="150" height="150" alt="Ticket QR code" style="display:block;margin:8px auto;border:1px solid #ddd2bf;border-radius:6px;"></a>
    <div style="font-family:{oswald};font-size:15px;font-weight:bold;letter-spacing:1px;color:#402761;">{order_number(s["code"])}</div>
    <div style="font-family:{oswald};font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#6b6076;">General admission</div>
  </td>
</tr>
</table>
</td></tr>

<tr><td align="center" style="padding:18px 0 6px;">
  <a href="{e(url)}" style="display:inline-block;background:#c4561b;color:#ffffff;text-decoration:none;font-family:{oswald};font-size:16px;letter-spacing:1px;text-transform:uppercase;padding:12px 26px;border-radius:8px;">View your ticket</a>
</td></tr>

<tr><td align="center" style="padding:18px 0 0;">
<table role="presentation" width="380" cellpadding="0" cellspacing="0" style="max-width:380px;width:100%;background:#ffffff;border:1px solid #ddd2bf;font-family:'Courier New',Courier,monospace;font-size:14px;color:#1d1428;">
<tr><td style="padding:18px 20px;">
  <div style="text-align:center;font-weight:bold;font-size:17px;letter-spacing:5px;color:#402761;">RECEIPT</div>
  <div style="text-align:center;color:#6b6076;font-size:12px;padding:2px 0 12px;">Salem Sasquatch Hockey</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px dashed #6b6076;font-family:'Courier New',Courier,monospace;font-size:14px;">
    {row("Order", order_number(s["code"]))}
    {row("Purchased", e(fmt_purchased(s["when"])))}
    {row("Paid with", s["method"])}
    {row("PayPal transaction", e(s["transaction"]))}
    <tr><td style="padding-bottom:8px;"></td><td></td></tr>
  </table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-bottom:1px dashed #6b6076;font-family:'Courier New',Courier,monospace;font-size:14px;">
    <tr><td style="padding:8px 0;">Game ticket &times; {qty}<br><span style="color:#6b6076;">${each:.2f} each</span></td>
        <td style="padding:8px 0;text-align:right;" valign="top">${s["amount"]:.2f}</td></tr>
    {f'<tr><td style="padding:0 0 8px;">Refunded</td><td style="padding:0 0 8px;text-align:right;">&minus;${s["refunded"]:.2f}</td></tr>' if s["refunded"] else ""}
  </table>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:'Courier New',Courier,monospace;font-size:16px;font-weight:bold;">
    <tr><td style="padding-top:10px;">TOTAL</td><td style="padding-top:10px;text-align:right;">${s["amount"] - s["refunded"]:.2f}</td></tr>
  </table>
</td></tr>
</table>
</td></tr>

<tr><td style="padding:22px 4px 0;font-size:12px;line-height:1.5;color:#6b6076;text-align:center;">
  {e(game["location"])} &middot; {e(g["long"])} &middot; {e(game["time"])}<br>
  Your ticket's QR code is your entry, so don't share it. You can always open your ticket at
  <a href="{e(url)}" style="color:#402761;">salemsasquatch.com</a>.
</td></tr>

</table>
</td></tr>
</table>
</body></html>"""


def email_text(s, game, g):
    return "\n".join([
        f"You're going to the game! Here {'is your ticket' if s['admit'] == 1 else 'are your tickets'} for "
        f"Salem Sasquatch vs {game['opponent']}.",
        "",
        f"{g['long']}, {game['time']}",
        game["location"],
        f"Ticket holder: {s['fullName']}",
        f"Admit: {s['admit']} (general admission)",
        "",
        f"Open your ticket and its QR code: {ticket_url(s['code'])}",
        "",
        "RECEIPT",
        f"Order: {order_number(s['code'])}",
        f"Purchased: {fmt_purchased(s['when'])}",
        f"Paid with: {s['method']}",
        f"PayPal transaction: {s['transaction']}",
        f"Game ticket x {s['qty']}: ${s['amount']:.2f}",
        *([f"Refunded: -${s['refunded']:.2f}"] if s["refunded"] else []),
        f"Total: ${s['amount'] - s['refunded']:.2f}",
        "",
        "Salem Sasquatch Hockey",
    ])


def make_email(s, game, sender):
    g = fmt_game(game)
    msg = EmailMessage()
    msg["Subject"] = f"Your Sasquatch tickets: vs {game['opponent']}, {g['short']}"
    msg["From"] = formataddr(("Salem Sasquatch Hockey", sender))
    msg["To"] = s["email"]
    msg["Message-ID"] = make_msgid(domain="salemsasquatch.com")
    msg.set_content(email_text(s, game, g))
    msg.add_alternative(email_html(s, game, g), subtype="html")
    body = msg.get_payload()[1]
    body.add_related((ROOT / "assets" / "logo-email.png").read_bytes(), "image", "png", cid="<logo>", filename="logo.png")
    body.add_related(qr_png(ticket_url(s["code"])), "image", "png", cid="<qr>", filename="ticket-qr.png")
    return msg


def send_emails(orders, passes, schedule):
    sender, password = os.environ.get("EMAIL_ADDRESS"), os.environ.get("EMAIL_APP_PASSWORD")
    games = {g["id"]: g for g in schedule.get("games", [])}
    today = datetime.now(timezone.utc).astimezone(timezone(timedelta(hours=-5))).date().isoformat()
    played = lambda s: s["game"] in games and games[s["game"]]["date"] < today
    due = [s for s in orders if s["code"] and s["status"] == "paid" and s["email"] and not played(s)
           and not passes[lookup_id(s["code"])].get("emailed")]
    if not due:
        return
    if not sender or not password:
        print(f"{len(due)} ticket email(s) waiting: add EMAIL_ADDRESS and EMAIL_APP_PASSWORD to send them.")
        return
    host = os.environ.get("SMTP_HOST", "smtp.gmail.com")
    sender = sender.strip()
    password = "".join(password.split())  # Gmail shows app passwords with spaces; it wants them without
    # What kind of address and password these are, without revealing either.
    domain = sender.rsplit("@", 1)[1] if "@" in sender else "(no @ in the address)"
    print(f"Email sign-in: address at {domain}; password is {len(password)} characters, "
          f"letters only: {'yes' if password.isalpha() else 'no'}, "
          f"lowercase: {'yes' if password.islower() else 'no'}, plain ASCII: {'yes' if password.isascii() else 'no'}.")

    def ssl_465():
        return smtplib.SMTP_SSL(host, 465, context=ssl.create_default_context(), timeout=60)

    def starttls_587():
        smtp = smtplib.SMTP(host, 587, timeout=60)
        smtp.ehlo()
        smtp.starttls(context=ssl.create_default_context())
        smtp.ehlo()
        return smtp

    errors = []
    for name, connect in (("port 465", ssl_465), ("port 587", starttls_587)):
        try:
            with connect() as smtp:
                print(f"Connected to {host} on {name}; it offers sign-in by: {smtp.esmtp_features.get('auth', '?').strip()}")
                smtp.login(sender, password)
                print(f"Signed in on {name}.")
                deliver(smtp, due, games, passes, sender)
            return
        except smtplib.SMTPAuthenticationError as err:
            msg = err.smtp_error.decode("utf-8", "replace") if isinstance(err.smtp_error, bytes) else str(err.smtp_error)
            errors.append(f"{name}: Gmail said {err.smtp_code} {' '.join(msg.split())[:300]}")
            break  # wrong address or password; trying the other port won't help
        except (smtplib.SMTPException, OSError) as err:
            errors.append(f"{name}: {type(err).__name__}: {str(err)[:200]}")
    # Don't stop the sync: tickets still publish, and unsent emails are retried next run.
    print(f"::warning::Couldn't send ticket emails ({'; '.join(errors)}). "
          "Check the EMAIL_ADDRESS and EMAIL_APP_PASSWORD secrets. Unsent emails will be retried next run.")


def deliver(smtp, due, games, passes, sender):
    for s in due:
        game = games.get(s["game"])
        if not game:
            print(f"::warning::Order {order_number(s['code'])}: game {s['game']} isn't in the schedule; not emailed.")
            continue
        try:
            smtp.send_message(make_email(s, game, sender))
        except smtplib.SMTPException as err:
            print(f"::warning::Order {order_number(s['code'])}: email failed ({type(err).__name__}); will retry next run.")
            continue
        passes[lookup_id(s["code"])]["emailed"] = True
        print(f"Emailed order {order_number(s['code'])}.")


# ---- Main ----

def save(path, data):
    old = json.loads(path.read_text(encoding="utf-8")) if path.exists() else {}
    if {k: v for k, v in old.items() if k != "updated"} == data:
        print(f"{path.name}: no changes")
        return
    now = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    path.write_text(json.dumps({"updated": now, **data}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{path.name}: updated")


def main():
    data_dir = Path(sys.argv[1] if len(sys.argv) > 1 else "data")
    client_id, secret = os.environ.get("PAYPAL_CLIENT_ID"), os.environ.get("PAYPAL_CLIENT_SECRET")
    if not client_id or not secret:
        print("PayPal credentials aren't set up yet (PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET); nothing to do.")
        return
    orders = read_orders(transactions(token(client_id, secret)))
    run(orders, data_dir)


def run(orders, data_dir):
    data_dir.mkdir(parents=True, exist_ok=True)
    passes_path = data_dir / "ticket-passes.json"
    old = json.loads(passes_path.read_text(encoding="utf-8")).get("passes", {}) if passes_path.exists() else {}
    passes = build_passes(orders, old)
    schedule_path = data_dir / "schedule.json"
    schedule = json.loads(schedule_path.read_text(encoding="utf-8")) if schedule_path.exists() else {}
    send_emails(orders, passes, schedule)

    save(data_dir / "tickets.json", buyer_list(orders))
    save(passes_path, {"passes": passes})
    sold = sum(s["qty"] for s in orders if s["status"] != "refunded")
    print(f"{sold} ticket(s) sold online so far.")


if __name__ == "__main__":
    main()
