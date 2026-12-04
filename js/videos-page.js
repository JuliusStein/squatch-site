// Videos page: every video in data/videos.json, newest season first.
(async function () {
  const { esc, day } = Videos;
  document.getElementById("year").textContent = new Date().getFullYear();
  loadRecord();

  const out = document.getElementById("videos-out");
  const [videos, schedule] = await Promise.all([
    Videos.load(),
    fetch("data/schedule.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  if (!videos.length) { out.innerHTML = '<p class="empty">No videos yet.</p>'; return; }
  const games = new Map((schedule?.games || []).map((g) => [g.id, g]));

  // Each video's date: the game day when known, otherwise the day it was posted.
  const items = videos.map((v) => {
    const g = v.game ? games.get(v.game) : null;
    const date = g?.date || v.gameDate || v.posted || "";
    const [y, m] = date.split("-").map(Number);
    const season = m >= 7 ? y : y - 1;
    let heading = "", meta = "";
    if (g) {
      heading = `${g.home ? "vs" : "@"} ${esc(g.opponent)}${g.score ? ` <span class="video-score score-${g.score.result.toLowerCase()}">${g.score.result} ${g.score.salem}–${g.score.opponent}${g.score.note ? ` ${esc(g.score.note)}` : ""}</span>` : ""}`;
      meta = `${day(g.date, { weekday: "short", month: "short", day: "numeric", year: "numeric" })} · <a href="game.html?id=${encodeURIComponent(g.id)}">Box score</a>`;
    } else if (v.gameDate) {
      meta = `Game on ${day(v.gameDate)}`;
    } else if (v.posted) {
      meta = `Posted ${day(v.posted)}`;
    }
    return { v, date, season, heading, meta };
  }).sort((a, b) => b.date.localeCompare(a.date));

  const seasons = new Map();
  for (const it of items) {
    if (!seasons.has(it.season)) seasons.set(it.season, []);
    seasons.get(it.season).push(it);
  }
  out.innerHTML = [...seasons].map(([s, list]) => `
    <h2 class="division-title">${isNaN(s) ? "Other videos" : `${s}–${String(s + 1).slice(2)} season`}</h2>
    <div class="videos has-many video-grid">
      ${list.map((it) => Videos.card(it.v, { heading: it.heading, meta: it.meta })).join("")}
    </div>`).join("");

  Videos.bind(out, (vid) => window.track && track("video_play", { game_id: videos.find((v) => v.id === vid)?.game || "", video_id: vid, page: "videos" }));
})();
