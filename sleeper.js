// Read-only calls to Sleeper. No login and no key.
const V1 = "https://api.sleeper.app/v1", COM = "https://api.sleeper.com";

async function get(url, { fresh = false, timeout = 12000 } = {}) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), timeout);
  try {
    const u = fresh ? url + (url.includes("?") ? "&" : "?") + "_t=" + Date.now() : url;
    const r = await fetch(u, { cache: "no-store", signal: c.signal });
    if (!r.ok) throw new Error(`Sleeper answered ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
export const getUser = (n) => get(`${V1}/user/${encodeURIComponent(n)}`);
export const getUserDrafts = (id, season) => get(`${V1}/user/${id}/drafts/nfl/${season}`);
export const getDraft = (id) => get(`${V1}/draft/${id}`, { fresh: true });
export const getPicks = (id) => get(`${V1}/draft/${id}/picks`, { fresh: true });
export const getLeague = (id) => get(`${V1}/league/${id}`);
export const getLeagueUsers = (id) => get(`${V1}/league/${id}/users`);
export const getSchedule = (season) => get(`${COM}/schedule/nfl/regular/${season}`);

const slim = (rows) => rows
  .filter((r) => r.stats && r.player && (r.stats.adp_ppr < 400 || ["K", "DEF"].includes(r.player.position)))
  .map((r) => ({ player_id: r.player_id, stats: Object.fromEntries(Object.entries(r.stats).filter(([k, v]) => typeof v === "number" && (!/^(adp|pts)_/.test(k) || k === "adp_ppr" || k === "pts_ppr"))),
    player: { first_name: r.player.first_name, last_name: r.player.last_name, position: r.player.position, fantasy_positions: r.player.fantasy_positions, team: r.player.team, injury_status: r.player.injury_status } }));

// This feed is not in Sleeper's public docs, so keep two fallbacks:
// the last good copy on this phone, then a copy saved beside the page in draft week.
export async function getProjections(season) {
  const key = `dh_proj_${season}`;
  try {
    const q = ["QB", "RB", "WR", "TE", "K", "DEF"].map((p) => `position[]=${p}`).join("&");
    const rows = slim(await get(`${COM}/projections/nfl/${season}?season_type=regular&${q}&order_by=adp_ppr`, { timeout: 25000 }));
    if (rows.length < 150) throw new Error("Projections came back short");
    try { localStorage.setItem(key, JSON.stringify({ at: Date.now(), rows })); } catch {}
    return { rows, source: "live" };
  } catch (e) {
    try { const c = JSON.parse(localStorage.getItem(key)); if (c) return { rows: c.rows, source: "saved copy from " + new Date(c.at).toLocaleDateString() }; } catch {}
    const r = await fetch(`./backup-${season}.json`).catch(() => null);
    if (r && r.ok) return { rows: await r.json(), source: "draft-week backup" };
    throw e;
  }
}

// Walk back through the league's earlier seasons for draft habits.
export async function getPastDrafts(leagueId, max = 4) {
  const out = [];
  let lg = await getLeague(leagueId);
  while (lg && lg.previous_league_id && lg.previous_league_id !== "0" && out.length < max) {
    lg = await getLeague(lg.previous_league_id);
    if (lg && lg.draft_id) { const p = await getPicks(lg.draft_id); if (p.length) out.push(p); }
  }
  return out;
}
