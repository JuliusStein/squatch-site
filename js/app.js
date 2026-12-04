(async function () {
  // Read from thecohl.com by scripts/update_league_data.py (every Monday).
  // Home games are the only ones with ticket sales.
  const SCHEDULE_URL = "data/schedule.json";

  const ICON_CLOCK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';
  const ICON_PIN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>';

  const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

  const listEl = document.getElementById("game-list");
  let games;
  // Games with a YouTube video (data/videos.json, edited by hand). Optional.
  const videosReq = fetch("data/videos.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  try {
    const res = await fetch(SCHEDULE_URL, { cache: "no-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    games = (await res.json()).games.map((g) => {
      const [y, m, d] = g.date.split("-").map(Number);
      return {
        ...g,
        // Calendar day at the rink, for display; `startsAt` is the real instant.
        start: new Date(y, m - 1, d),
        startsAt: new Date(g.start),
        isHome: g.home,
        // A game stays "upcoming" (and on sale) until ~3h after puck drop.
        isPast: new Date(g.start).getTime() + 3 * 3600e3 < Date.now(),
      };
    }).sort((a, b) => a.startsAt - b.startsAt);
  } catch (err) {
    console.error("Could not load schedule:", err);
    listEl.innerHTML = '<p class="empty">The schedule couldn\'t be loaded right now. Please try again shortly.</p>';
    return;
  }
  const withVideo = new Set(((await videosReq).videos || []).map((v) => v.game).filter(Boolean));

  const fmt = {
    dow: (d) => d.toLocaleDateString("en-US", { weekday: "short" }),
    mon: (d) => d.toLocaleDateString("en-US", { month: "short" }),
    month: (d) => d.toLocaleDateString("en-US", { month: "long", year: "numeric" }),
    long: (d) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
  };

  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // ---- Schedule list ----
  let filter = "all";

  function renderList() {
    const shown = games.filter((g) => filter === "all" || (filter === "home") === g.isHome);
    if (!shown.length) {
      listEl.innerHTML = '<p class="empty">No games to show.</p>';
      return;
    }
    const byMonth = new Map();
    for (const g of shown) {
      const key = fmt.month(g.start);
      if (!byMonth.has(key)) byMonth.set(key, []);
      byMonth.get(key).push(g);
    }
    listEl.innerHTML = [...byMonth].map(([month, list]) => `
      <h3 class="month">${month}</h3>
      <ul class="games">${list.map(gameRow).join("")}</ul>
    `).join("");
  }

  function gameRow(g) {
    let action;
    if (g.score) {
      const s = g.score;
      action = `<a class="game-link" href="game.html?id=${encodeURIComponent(g.id)}" aria-label="Box score: ${s.result === "W" ? "win" : s.result === "L" ? "loss" : "tie"}, ${s.salem} to ${s.opponent}${g.isHome ? " vs " : " at "}${esc(g.opponent)}">
        <span class="score score-${s.result.toLowerCase()}">
          <span class="score-result">${s.result}</span> ${s.salem}–${s.opponent}${s.note ? ` <small>${esc(s.note)}</small>` : ""}
        </span>
        <span class="box-link">${withVideo.has(g.id) ? '<span class="box-video"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>Video &amp; box score ›</span>' : "Box score ›"}</span>
      </a>`;
    }
    else if (g.status) action = `<span class="status-text">${esc(g.status)}</span>`;
    else if (g.isPast) action = '<span class="status-text">Final</span>';
    else if (g.isHome) action = `<button class="btn btn-primary" data-buy="${esc(g.id)}">Buy tickets</button>`;
    else action = '<span class="status-text">Away game</span>';

    return `
      <li class="game ${g.isHome ? "is-home" : "is-away"} ${g.isPast ? "is-past" : ""}${g.score ? " has-box" : ""}">
        <div class="date-block" aria-hidden="true">
          <div class="dow">${fmt.dow(g.start)}</div>
          <div class="day">${g.start.getDate()}</div>
          <div class="mon">${fmt.mon(g.start)}</div>
        </div>
        <div class="game-main">
          <p class="matchup">
            <span class="vs">${g.isHome ? "vs" : "@"}</span>${esc(g.opponent)}
            <span class="tag ${g.isHome ? "tag-home" : "tag-away"}">${g.isHome ? "Home" : "Away"}</span>
          </p>
          <p class="details">
            ${g.time ? `<span>${ICON_CLOCK}${esc(g.time)}</span>` : ""}
            <span>${ICON_PIN}${esc(g.location)}</span>
          </p>
        </div>
        <div class="game-action">${action}</div>
      </li>`;
  }

  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => setFilter(btn.dataset.filter));
  });

  function setFilter(f) {
    filter = f;
    document.querySelectorAll("[data-filter]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.filter === f)));
    renderList();
  }

  showRecord(games);

  // ---- Next home game callout ----
  const nextHome = games.find((g) => g.isHome && !g.isPast);
  if (nextHome) {
    const el = document.getElementById("next-home");
    el.innerHTML = `
      <div>
        <div class="label">Next home game</div>
        <div class="what">vs ${esc(nextHome.opponent)}</div>
        <div>${fmt.long(nextHome.start)} · ${esc(nextHome.time)}</div>
      </div>
      <button class="btn btn-primary" data-buy="${esc(nextHome.id)}">Get tickets</button>`;
    el.hidden = false;
  }

  // ---- Ticket dialog ----
  const dialog = document.getElementById("ticket-dialog");
  const form = document.getElementById("ticket-form");
  const qtyInput = form.elements.quantity;
  const statusEl = document.getElementById("form-status");
  const buttonsEl = document.getElementById("paypal-buttons");
  let currentGame = null;
  let buttonsShown = false;

  document.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-buy]");
    if (btn) openDialog(games.find((g) => g.id === btn.dataset.buy));
  });

  function openDialog(g) {
    currentGame = g;
    document.getElementById("ticket-title").textContent = `Sasquatch vs ${g.opponent}`;
    document.getElementById("ticket-meta").textContent = `${fmt.long(g.start)} · ${g.time} · ${g.location}`;
    document.getElementById("unit-price").textContent = usd.format(TICKET_PRICE);
    qtyInput.max = MAX_TICKETS_PER_ORDER;
    clearErrors();
    setStatus("");
    updateTotal();
    dialog.showModal();
    // The PayPal/Venmo buttons are drawn once; they read the form when clicked.
    if (!buttonsShown) {
      buttonsShown = true;
      Payments.render(buttonsEl, { getOrder, onPaid, onProblem: (msg) => setStatus(msg) });
    }
  }

  dialog.querySelector("[data-close]").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (e) => { if (e.target === dialog) dialog.close(); });

  form.querySelectorAll("[data-step]").forEach((b) => {
    b.addEventListener("click", () => {
      qtyInput.value = clampQty(Number(qtyInput.value || 0) + Number(b.dataset.step));
      updateTotal();
    });
  });
  qtyInput.addEventListener("input", updateTotal);
  qtyInput.addEventListener("blur", () => { qtyInput.value = clampQty(qtyInput.value); updateTotal(); });

  function clampQty(n) {
    n = Math.floor(Number(n)) || 1;
    return Math.min(MAX_TICKETS_PER_ORDER, Math.max(1, n));
  }
  function updateTotal() {
    const q = Math.max(0, Math.floor(Number(qtyInput.value)) || 0);
    document.getElementById("total").textContent = usd.format(q * TICKET_PRICE);
  }

  function validate() {
    const d = Object.fromEntries(new FormData(form));
    const errs = {};
    const name = d.name.trim().replace(/\s+/g, " ");
    if (!/\S+\s+\S+/.test(name)) errs.name = "Please enter your first and last name.";
    const q = Number(d.quantity);
    if (!Number.isInteger(q) || q < 1 || q > MAX_TICKETS_PER_ORDER) errs.quantity = `Choose between 1 and ${MAX_TICKETS_PER_ORDER} tickets.`;
    return { name, quantity: q, errs };
  }

  // Called when a PayPal or Venmo button is clicked: the order, or null (and errors shown).
  function getOrder() {
    clearErrors();
    setStatus("");
    const { name, quantity, errs } = validate();
    const keys = Object.keys(errs);
    if (keys.length) {
      for (const k of keys) {
        form.querySelector(`.error[data-for="${k}"]`).textContent = errs[k];
        form.elements[k].setAttribute("aria-invalid", "true");
      }
      form.elements[keys[0]].focus();
      return null;
    }
    return {
      gameId: currentGame.id,
      gameLabel: `Sasquatch vs ${currentGame.opponent}, ${fmt.long(currentGame.start)}`,
      name,
      quantity,
    };
  }

  // Payment captured: keep a copy of the ticket in this browser and open it.
  function onPaid(details, order) {
    const capture = details?.purchase_units?.[0]?.payments?.captures?.[0] || {};
    Ticket.saveLocal(order.code, {
      name: order.name,
      qty: order.quantity,
      game: order.gameId,
      pending: capture.status === "PENDING",
      purchased: capture.create_time || new Date().toISOString(),
      method: details?.payment_source?.venmo ? "Venmo" : "PayPal",
      transaction: capture.id || "",
      total: Number(capture.amount?.value) || order.quantity * TICKET_PRICE,
    });
    const q = order.quantity;
    setStatus(`Payment complete! Opening your ${q === 1 ? "ticket" : "tickets"}…`, true);
    form.reset();
    updateTotal();
    // Count the sale in analytics (no names or emails), then open the ticket.
    const sent = window.track ? track("purchase", {
      transaction_id: capture.id || `web-${Date.now()}`,
      value: q * TICKET_PRICE,
      currency: "USD",
      payment_type: details?.payment_source?.venmo ? "Venmo" : "PayPal",
      items: [{ item_id: order.gameId, item_name: `Ticket: vs ${currentGame.opponent}`, price: TICKET_PRICE, quantity: q }],
    }) : Promise.resolve();
    sent.finally(() => { location.href = `ticket.html#${order.code}`; });
  }

  function clearErrors() {
    form.querySelectorAll(".error").forEach((p) => (p.textContent = ""));
    form.querySelectorAll("[aria-invalid]").forEach((i) => i.removeAttribute("aria-invalid"));
  }
  function setStatus(msg, ok) {
    statusEl.textContent = msg;
    statusEl.hidden = !msg;
    statusEl.classList.toggle("ok", !!ok);
  }

  form.addEventListener("submit", (e) => e.preventDefault());

  document.getElementById("year").textContent = new Date().getFullYear();
  renderList();
})();
