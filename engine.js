// Pure draft math. No network, no page. Everything here can be tested with `node`.
// Snake math follows the approach in travispotterAZ/sleeper-draft-mcp (MIT per its package.json).

export const POS = ["QB", "RB", "WR", "TE", "K", "DEF"];
const FLEX = { FLEX: ["RB", "WR", "TE"], WRRB_FLEX: ["RB", "WR"], REC_FLEX: ["WR", "TE"], SUPER_FLEX: ["QB", "RB", "WR", "TE"] };
const BENCH = new Set(["BN", "IR", "TAXI"]);

// ---------- snake order ----------
export function slotForPick(pickNo, o) {
  const z = pickNo - 1, round = Math.floor(z / o.teams) + 1, i = z % o.teams;
  let fwd = o.type === "linear" ? true : round % 2 === 1;
  if (o.type !== "linear" && o.reversal > 0 && round >= o.reversal) fwd = !fwd;
  return { round, slot: (fwd ? i : o.teams - 1 - i) + 1 };
}
export function picksForSlot(slot, o) {
  const out = [];
  for (let p = 1; p <= o.teams * o.rounds; p++) if (slotForPick(p, o).slot === slot) out.push(p);
  return out;
}

// ---------- players ----------
export function leaguePoints(stats, scoring) {
  if (!stats) return 0;
  if (!scoring) return stats.pts_ppr || 0;
  let t = 0, used = false;
  for (const k in scoring) if (typeof stats[k] === "number") { t += stats[k] * scoring[k]; used = true; }
  return used ? t : stats.pts_ppr || 0;
}
export function buildPlayers(rows, scoring, byes) {
  const out = new Map();
  for (const r of rows) {
    const p = r.player, s = r.stats;
    if (!p || !s) continue;
    const pos = POS.includes(p.position) ? p.position : (p.fantasy_positions || []).find((x) => POS.includes(x));
    if (!pos) continue;
    const pts = leaguePoints(s, scoring), adp = s.adp_ppr && s.adp_ppr < 900 ? s.adp_ppr : 400;
    if (!(pts > 0) && adp > 250) continue;
    out.set(r.player_id, {
      id: r.player_id, name: `${p.first_name} ${p.last_name}`.trim(), pos, team: p.team || "",
      pts: Math.round(pts * 10) / 10, adp, bye: (byes && byes[p.team]) || null, inj: p.injury_status || null,
    });
  }
  return out;
}
export function byesFromSchedule(games) {
  const seen = {};
  let last = 0;
  for (const g of games) {
    last = Math.max(last, g.week);
    for (const t of [g.home, g.away]) (seen[t] ||= new Set()).add(g.week);
  }
  const out = {};
  for (const t in seen) for (let w = 1; w <= last; w++) if (!seen[t].has(w)) { out[t] = w; break; }
  return out;
}

// ---------- roster ----------
export function rosterStatus(slots, mine) {
  const starters = slots.filter((s) => !BENCH.has(s));
  const rows = starters.map((s) => ({ slot: s, player: null }));
  const left = [...mine].sort((a, b) => b.pts - a.pts);
  const take = (row, ok) => { const i = left.findIndex(ok); if (i >= 0) row.player = left.splice(i, 1)[0]; };
  for (const r of rows) if (!FLEX[r.slot]) take(r, (p) => p.pos === r.slot);
  for (const r of rows) if (FLEX[r.slot]) take(r, (p) => FLEX[r.slot].includes(p.pos));
  return { rows, bench: left, open: rows.filter((r) => !r.player).map((r) => r.slot) };
}
const fits = (slot, pos) => slot === pos || (FLEX[slot] || []).includes(pos);
export const fillsStarter = (open, pos) => open.find((s) => s === pos) || open.find((s) => fits(s, pos)) || null;

// ---------- value ----------
export function replacementLevels(players, slots, teams) {
  const n = Object.fromEntries(POS.map((p) => [p, slots.filter((s) => s === p).length * teams]));
  const flex = slots.filter((s) => s === "FLEX").length * teams;
  n.RB += Math.round(flex * 0.45); n.WR += Math.round(flex * 0.5); n.TE += Math.round(flex * 0.05);
  const out = {};
  for (const p of POS) {
    const l = [...players.values()].filter((x) => x.pos === p).sort((a, b) => b.pts - a.pts);
    out[p] = l.length ? l[Math.min(Math.max(n[p], 1), l.length) - 1].pts : 0;
  }
  return out;
}
// Rough chance a player is still there at `pick`, from average draft position.
export const surviveChance = (adp, pick) => 1 / (1 + Math.exp((pick - adp) / (3 + adp * 0.07)));

// The backup ranking. Used as evidence for Claude, and shown alone if Claude can't answer.
export function rankBoard(st) {
  const { players, taken, mine, slots, teams, rounds, currentPick, myPicks } = st;
  const avail = [...players.values()].filter((p) => !taken.has(p.id));
  const mineP = mine.map((id) => players.get(id)).filter(Boolean);
  const roster = rosterStatus(slots, mineP);
  const upcoming = myPicks.filter((p) => p >= currentPick);
  const nowPick = upcoming[0] ?? null, nextPick = upcoming[1] ?? null;
  const round = nowPick ? slotForPick(nowPick, { teams, rounds }).round : rounds;
  const rep = st.rep || replacementLevels(players, slots, teams);
  const mustFill = upcoming.length <= roster.open.length;

  // Best player I can expect at each position if I wait until my next pick.
  const later = {};
  for (const pos of POS) {
    const l = avail.filter((p) => p.pos === pos).sort((a, b) => b.pts - a.pts);
    let e = 0, none = 1;
    for (const p of l) { const s = nextPick ? surviveChance(p.adp, nextPick) : 0; e += none * s * p.pts; none *= 1 - s; if (none < 0.01) break; }
    later[pos] = e + none * (rep[pos] * 0.8);
  }

  const out = [];
  for (const p of avail) {
    const slot = fillsStarter(roster.open, p.pos);
    if (mustFill && !slot) continue;
    if ((p.pos === "K" || p.pos === "DEF") && !mustFill && (!slot || round < rounds - 2)) continue;
    const vor = p.pts - rep[p.pos], drop = nextPick ? Math.max(0, p.pts - later[p.pos]) : 0;
    const have = mineP.filter((m) => m.pos === p.pos).length;
    if (!slot && (p.pos === "QB" || p.pos === "TE") && have >= 2) continue; // never a third
    let w = slot ? (FLEX[slot] ? 0.85 : 1) : p.pos === "QB" || p.pos === "TE" ? 0.2 : 0.45;
    if (p.pos === "QB" && slot && round < 7) w *= 0.6; // lesson: quarterback can wait
    const clash = p.bye ? mineP.filter((m) => m.bye === p.bye && m.pos === p.pos).map((m) => m.name) : [];
    const depth = !slot && (p.pos === "RB" || p.pos === "WR") ? 6 : 0; // small bench: backs and receivers first
    const score = w * (0.6 * vor + 0.8 * drop) + depth - clash.length * 5 - (["Out", "IR", "PUP"].includes(p.inj) ? 25 : 0);
    out.push({ ...p, slot, vor: Math.round(vor), drop: Math.round(drop), score, clash, survive: nextPick ? surviveChance(p.adp, nextPick) : null });
  }
  out.sort((a, b) => b.score - a.score);
  return { list: out, roster, nowPick, nextPick, round, picksAway: nowPick ? nowPick - currentPick : null, mineP };
}

export function plainReason(p, nextPick) {
  const bits = [];
  bits.push(p.slot ? `Fills your open ${p.slot} spot.` : "Bench depth.");
  if (p.drop >= 12) bits.push(`About a ${p.drop}-point drop if you wait.`);
  else if (nextPick && p.survive > 0.7) bits.push(`Likely still there at ${nextPick}.`);
  if (p.clash.length) bits.push(`Shares bye ${p.bye} with ${p.clash[0]}.`);
  if (p.inj) bits.push(`Listed ${p.inj}.`);
  return bits.join(" ");
}

// ---------- friends' habits, from past drafts ----------
export function habitsFrom(drafts) {
  const acc = {};
  for (const picks of drafts) {
    const first = {};
    for (const p of [...picks].sort((a, b) => a.pick_no - b.pick_no)) {
      const u = p.picked_by, pos = p.metadata && p.metadata.position;
      if (u && (pos === "QB" || pos === "TE") && !(first[u] ||= {})[pos]) first[u][pos] = p.round;
    }
    for (const u in first) for (const pos in first[u]) ((acc[u] ||= {})[pos] ||= []).push(first[u][pos]);
  }
  return acc;
}
