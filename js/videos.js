// Shared video helpers for the Videos page and box scores.
// The list lives in data/videos.json (edited by hand). Each video:
//   id: YouTube video id   title, channel: as on YouTube   posted: upload date (YYYY-MM-DD)
//   game: this season's league game id (optional)   gameDate: game day for older games (optional)
//   label: short tag such as "Full game"   embed: false when the owner doesn't allow playing it on other sites
const Videos = (() => {
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const day = (iso, opts = { month: "short", day: "numeric", year: "numeric" }) => {
    const [y, m, d] = String(iso).split("-").map(Number);
    return y ? new Date(y, m - 1, d).toLocaleDateString("en-US", opts) : "";
  };
  const PLAY = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';
  const OPEN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>';

  async function load() {
    try {
      const r = await fetch("data/videos.json", { cache: "no-cache" });
      const list = r.ok ? (await r.json()).videos : [];
      return (list || []).filter((v) => /^[\w-]{11}$/.test(v.id));
    } catch { return []; }
  }

  // A thumbnail that turns into YouTube's player when pressed (or opens YouTube, for
  // videos that can't be played here). `heading` and `meta` are already-escaped HTML.
  function card(v, { heading = "", meta = "" } = {}) {
    const watch = `https://www.youtube.com/watch?v=${v.id}`;
    const thumb = `<img src="https://i.ytimg.com/vi/${v.id}/hqdefault.jpg" alt="" loading="lazy">`;
    const frame = v.embed === false
      ? `<a class="video-frame" href="${watch}" target="_blank" rel="noopener" data-video-out="${v.id}" aria-label="Watch on YouTube: ${esc(v.title)}">
           ${thumb}<span class="video-play is-out" aria-hidden="true">${OPEN}</span>
           <span class="video-note">Plays on YouTube</span></a>`
      : `<button type="button" class="video-frame" data-video="${v.id}" aria-label="Play video: ${esc(v.title)}">
           ${thumb}<span class="video-play" aria-hidden="true">${PLAY}</span></button>`;
    return `
      <figure class="video">
        ${frame}
        <figcaption>
          ${heading ? `<span class="video-heading">${heading}</span>` : ""}
          <span class="video-title">${v.label ? `<span class="video-label">${esc(v.label)}</span>` : ""}${esc(v.title)}</span>
          <span class="video-meta">${meta ? `${meta} · ` : ""}${esc(v.channel)} · <a href="${watch}" target="_blank" rel="noopener">YouTube</a></span>
        </figcaption>
      </figure>`;
  }

  // Swap a thumbnail for the player when it's pressed. onPlay(videoId) is told about it.
  function bind(root, onPlay) {
    root.addEventListener("click", (e) => {
      const out = e.target.closest("[data-video-out]");
      if (out) { onPlay?.(out.dataset.videoOut); return; }
      const btn = e.target.closest("[data-video]");
      if (!btn) return;
      const frame = document.createElement("iframe");
      frame.src = `https://www.youtube-nocookie.com/embed/${btn.dataset.video}?autoplay=1&rel=0`;
      frame.title = btn.getAttribute("aria-label").replace(/^Play video: /, "");
      frame.allow = "accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture";
      frame.allowFullscreen = true;
      frame.className = "video-frame";
      btn.replaceWith(frame);
      onPlay?.(btn.dataset.video);
    });
  }

  return { load, card, bind, day, esc };
})();
