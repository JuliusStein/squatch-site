// Google Analytics 4: traffic, locations, where visitors came from, time on page,
// and a few button clicks. The Measurement ID is public and meant to be in web pages.
// While it's empty, nothing loads and nothing is tracked.
const GA_MEASUREMENT_ID = "G-R689FP408S"; // looks like "G-XXXXXXXXXX"

window.dataLayer = window.dataLayer || [];
function gtag() { dataLayer.push(arguments); }

// Sends an event. Returns a promise that settles when it's sent (or after a short wait),
// so a page can send one right before navigating away.
window.track = function (name, params = {}) {
  if (!GA_MEASUREMENT_ID || /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => resolve();
    setTimeout(done, 800);
    gtag("event", name, { ...params, transport_type: "beacon", event_callback: done });
  });
};

(function () {
  if (!GA_MEASUREMENT_ID) return;
  // Don't count visits to a copy running on this computer.
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname)) return;
  const s = document.createElement("script");
  s.async = true;
  s.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GA_MEASUREMENT_ID)}`;
  document.head.appendChild(s);
  gtag("js", new Date());
  // Report pages without the part after "#": on ticket.html that's the ticket's secret code.
  gtag("config", GA_MEASUREMENT_ID, {
    page_location: location.origin + location.pathname + location.search,
    page_referrer: document.referrer,
  });

  // Button clicks worth counting. (GA also counts outbound links and scrolling by itself.)
  document.addEventListener("click", (e) => {
    const buy = e.target.closest("[data-buy]");
    if (buy) return track("ticket_button_click", { game_id: buy.dataset.buy });
    const box = e.target.closest("a.game-link");
    if (box) return track("box_score_click", { game_id: new URL(box.href).searchParams.get("id") || "" });
    const insta = e.target.closest('a[href*="instagram.com"]');
    if (insta) return track("instagram_click", { link_location: insta.closest("header") ? "header" : "page" });
  }, { capture: true });
})();
