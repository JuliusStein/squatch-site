// ticket.html#<ticket code>: the page a ticket's QR code opens.
// Shows the ticket, whether it's paid and confirmed, and how many people it admits.
// Payment details appear only on the device that bought it (from its local copy).
(async function () {
  const { esc } = Ticket;
  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
  const out = document.getElementById("ticket-out");
  document.getElementById("year").textContent = new Date().getFullYear();
  loadRecord();
  window.addEventListener("hashchange", () => location.reload());

  const code = location.hash.slice(1).trim().toLowerCase();
  const fail = (title, msg) => {
    out.innerHTML = `<div class="ticket-status is-bad"><strong>${title}</strong><span>${msg}</span></div>`;
  };
  if (!Ticket.isCode(code)) return fail("No ticket here", "This link doesn't contain a ticket. Open the link in your ticket email, or scan its QR code.");

  const get = (f) => fetch(f, { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [passes, schedule, id] = await Promise.all([get("data/ticket-passes.json"), get("data/schedule.json"), Ticket.lookupId(code)]);

  let confirmed = null;
  const entry = passes?.passes?.[id];
  if (entry) {
    try { confirmed = await Ticket.decrypt(code, entry); } catch (err) { console.error("Couldn't read ticket:", err); }
  }
  const local = Ticket.loadLocal(code);
  const t = confirmed || local;
  if (!t) {
    return fail("Ticket not confirmed yet",
      "We can't find this ticket yet. New tickets are confirmed within a few hours of purchase, once PayPal reports the sale. Check back later.");
  }

  const game = (schedule?.games || []).find((g) => g.id === t.game) || null;
  const qty = Number(t.qty) || 0;
  const tickets = `${qty} ${qty === 1 ? "ticket" : "tickets"}`;

  let status;
  if (confirmed?.status === "paid") {
    status = { cls: "is-ok", title: "Paid · Confirmed", msg: `${tickets}. Admits ${qty} ${qty === 1 ? "person" : "people"}.` };
  } else if (confirmed?.status === "refunded") {
    status = { cls: "is-bad", title: "Refunded · Not valid", msg: "This order was refunded, so this ticket can't be used." };
  } else if (confirmed?.status === "pending" || local?.pending) {
    status = { cls: "is-wait", title: "Payment pending", msg: `${tickets}. PayPal is still processing this payment, so the ticket isn't confirmed yet.` };
  } else {
    status = { cls: "is-wait", title: "Payment received · Confirming", msg: `${tickets}. PayPal can take a few hours to confirm a sale. Your ticket will be emailed to you once it does.` };
  }

  if (game) {
    document.title = `Ticket: Sasquatch vs ${game.opponent} · Salem Sasquatch Hockey`;
  }

  // The receipt, only from this device's own copy of the purchase.
  let receipt = "";
  if (local?.total) {
    const when = new Date(local.purchased);
    const each = qty ? local.total / qty : 0;
    receipt = `
      <section class="receipt" aria-labelledby="receipt-title">
        <h2 id="receipt-title">Receipt</h2>
        <p class="receipt-note">Only shown on the device you bought with.</p>
        <dl class="receipt-lines">
          <div><dt>Order</dt><dd>${Ticket.orderNumber(id)}</dd></div>
          ${isNaN(when) ? "" : `<div><dt>Purchased</dt><dd>${when.toLocaleString("en-US", { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" })}</dd></div>`}
          <div><dt>Paid with</dt><dd>${esc(local.method || "PayPal")}</dd></div>
          ${local.transaction ? `<div><dt>PayPal transaction</dt><dd>${esc(local.transaction)}</dd></div>` : ""}
        </dl>
        <div class="receipt-items">
          <div><span>Game ticket × ${qty}</span><span>${usd.format(each)} ea</span><span>${usd.format(local.total)}</span></div>
        </div>
        <div class="receipt-total"><span>Total</span><span>${usd.format(local.total)}</span></div>
      </section>`;
  }

  out.innerHTML = `
    <div class="ticket-status ${status.cls}" role="status">
      <strong>${status.title}</strong>
      <span>${status.msg}</span>
    </div>
    ${Ticket.render(t, game, code, id)}
    <p class="ticket-help">Show this ticket's QR code at the game. Bookmark this page or keep your ticket email so you can find it again.</p>
    ${receipt}`;
})();
