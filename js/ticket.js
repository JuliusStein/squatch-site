// Shared ticket helpers: the secret ticket code, looking a ticket up, and drawing it.
//
// Every order gets a random ticket code (made in the buyer's browser at checkout and
// sent to PayPal inside the order's invoice ID). The QR code links to
// ticket.html#<code>. The site never publishes the code itself:
//   * data/ticket-passes.json is keyed by SHA-256("squatch-ticket:id:" + code), and
//   * each ticket's details are encrypted (AES-GCM) with SHA-256("squatch-ticket:key:" + code).
// So only someone holding the QR code (or the emailed link) can see a ticket.
// scripts/sync_tickets.py writes that file with the same rules.
const Ticket = (() => {
  const enc = new TextEncoder();
  const sha = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
  const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // 16 random bytes as 26 lowercase base32 characters.
  function newCode() {
    const abc = "abcdefghijklmnopqrstuvwxyz234567";
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    let bits = 0, val = 0, out = "";
    for (const b of bytes) {
      val = (val << 8) | b; bits += 8;
      while (bits >= 5) { out += abc[(val >>> (bits - 5)) & 31]; bits -= 5; }
    }
    if (bits) out += abc[(val << (5 - bits)) & 31];
    return out;
  }
  const isCode = (c) => /^[a-z2-7]{26}$/.test(c || "");

  const lookupId = async (code) => hex(await sha(`squatch-ticket:id:${code}`));
  const orderNumber = (id) => `SQ-${id.slice(0, 8).toUpperCase()}`;
  const link = (code) => new URL(`ticket.html#${code}`, location.href).href;

  async function decrypt(code, entry) {
    const key = await crypto.subtle.importKey("raw", await sha(`squatch-ticket:key:${code}`), "AES-GCM", false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(entry.iv) }, key, unb64(entry.ct));
    return JSON.parse(new TextDecoder().decode(plain));
  }

  // The buyer's own browser keeps a copy right after checkout, so the ticket shows
  // before PayPal has confirmed the sale to the site.
  const saveLocal = (code, data) => { try { localStorage.setItem(`squatch-ticket:${code}`, JSON.stringify(data)); } catch {} };
  const loadLocal = (code) => { try { return JSON.parse(localStorage.getItem(`squatch-ticket:${code}`)); } catch { return null; } };

  function qrSvg(text) {
    const qr = qrcode(0, "M");
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 0, scalable: true, alt: "Ticket QR code" });
  }

  function gameWhen(game) {
    const [y, m, d] = game.date.split("-").map(Number);
    const date = new Date(y, m - 1, d);
    return {
      weekday: date.toLocaleDateString("en-US", { weekday: "short" }).toUpperCase(),
      day: date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }).toUpperCase(),
      season: m >= 7 ? `${y}–${String(y + 1).slice(2)}` : `${y - 1}–${String(y).slice(2)}`,
    };
  }

  // A ticket in the style of a pro hockey ticket: the main part, and a stub with the QR code.
  //   t: {name, qty}   game: an entry from data/schedule.json (or null)   code, id: the ticket code and lookup id
  function render(t, game, code, id) {
    const when = game ? gameWhen(game) : null;
    const admit = Number(t.qty) || 0;
    return `
      <article class="ticket" aria-label="Ticket">
        <div class="ticket-main">
          <header class="ticket-top">
            <img src="assets/logo.png" alt="" width="44" height="44">
            <span class="ticket-brand">Salem Sasquatch Hockey</span>
            <span class="ticket-season">${when ? `${when.season} Season` : ""}</span>
          </header>
          <div class="ticket-event">
            <span class="ticket-home">Salem Sasquatch</span>
            <span class="ticket-vs">vs</span>
            <span class="ticket-away">${esc(game ? game.opponent : "Home game")}</span>
          </div>
          <div class="ticket-when">
            ${when ? `<span>${when.weekday} ${when.day}</span><span>${esc(game.time)}</span>` : ""}
          </div>
          <div class="ticket-venue">${esc(game ? game.location : "")}</div>
          <dl class="ticket-fields">
            <div><dt>Section</dt><dd>GA</dd></div>
            <div><dt>Admit</dt><dd>${admit}</dd></div>
            <div><dt>Game</dt><dd>${esc(game ? game.id : t.game || "")}</dd></div>
          </dl>
          <div class="ticket-holder"><span>Ticket holder</span><strong>${esc(t.name)}</strong></div>
        </div>
        <div class="ticket-stub">
          <span class="stub-admit">Admit <strong>${admit}</strong></span>
          <div class="stub-qr">${qrSvg(link(code))}</div>
          <span class="stub-order">${orderNumber(id)}</span>
          <span class="stub-ga">General admission</span>
        </div>
      </article>`;
  }

  return { newCode, isCode, lookupId, orderNumber, link, decrypt, saveLocal, loadLocal, render, esc };
})();
