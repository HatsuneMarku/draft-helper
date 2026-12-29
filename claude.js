// Asks Claude for the pick. The key lives only in this browser and goes only to api.anthropic.com.
import { POS, slotForPick, fillsStarter } from "./engine.js?v=3";
import { LESSONS } from "./lessons.js?v=3";

export const MODEL = "claude-opus-5-6";
const PRICE = { in: 4, out: 20, write: 5, read: 0.2 }; // dollars per million tokens, checked 2026-12-29

const SYSTEM = `You are the draft advisor for one manager in a live fantasy football snake draft. He is glancing at his phone in a living room, and this was only his second season or so, so be decisive and plain.

You make the call. The board data includes a simple math ranking ("math rank"). Treat it as evidence, not the answer: overrule it whenever your judgment about roles, health, offenses, roster construction, scarcity or what the other managers will do says so.

Hard rules:
- Recommend only players in AVAILABLE, by their exact id. Everyone else is gone or unknown.
- Give one pick and two backups, all three different, in the order he should take them.
- Player teams, injuries and projections in the data are current. If they conflict with what you remember, trust the data.
- Each reason: one or two short sentences, under 30 words, about THIS roster. No jargon without a plain meaning.
- If a pick shares a bye with a starter at the same position, say so.

Lessons from his earlier draft (leanings, not laws):
${LESSONS.map((l) => "- " + l).join("\n")}`;

const SCHEMA = {
  type: "object", additionalProperties: false, required: ["pick", "backups", "read", "can_wait"],
  properties: {
    pick: { $ref: "#/$defs/rec" },
    backups: { type: "array", items: { $ref: "#/$defs/rec" } },
    read: { type: "string", description: "One short sentence on what the board is doing right now." },
    can_wait: { type: "string", description: "One short sentence: which position or player can wait until his next pick, and why." },
  },
  $defs: { rec: { type: "object", additionalProperties: false, required: ["id", "why"], properties: { id: { type: "string" }, why: { type: "string" } } } },
};

export function describeBoard(S, R) {
  const L = [];
  const o = S.order, take = { QB: 8, RB: 16, WR: 18, TE: 8, K: 5, DEF: 5 };
  L.push(`FORMAT: ${o.teams} teams, ${o.rounds} rounds, ${o.type}. Starting spots: ${S.slots.filter((s) => s !== "BN").join(", ")}. Bench: ${S.slots.filter((s) => s === "BN").length}. Projections use this league's own scoring (${S.scoringNote}).`);
  L.push(`NOW: pick ${S.currentPick} is on the clock. His next pick is ${R.nowPick} (round ${R.round}), ${R.picksAway === 0 ? "ON THE CLOCK NOW" : R.picksAway + " away"}. The one after that is ${R.nextPick ?? "none, this is his last"}.`);
  L.push("HIS ROSTER:\n" + (R.mineP.length ? R.mineP.map((p) => `  ${p.pos} ${p.name} ${p.team}, bye ${p.bye ?? "?"}, ${p.pts} pts`).join("\n") : "  (empty)"));
  L.push(`OPEN STARTING SPOTS: ${R.roster.open.join(", ") || "none"}`);
  const rank = new Map(R.list.map((p, i) => [p.id, i + 1]));
  const all = [...S.players.values()].filter((p) => !S.taken.has(p.id));
  L.push("AVAILABLE (id | name | team | bye | projected pts | avg draft position | chance still there at his following pick | math rank | flags)");
  for (const pos of POS) {
    const l = all.filter((p) => p.pos === pos).sort((a, b) => b.pts - a.pts).slice(0, take[pos]);
    L.push(`${pos}:`);
    for (const p of l) {
      const r = R.list.find((x) => x.id === p.id);
      const f = [p.inj, r && r.clash.length ? `same bye as ${r.clash.join(", ")}` : null].filter(Boolean).join("; ");
      L.push(`  ${p.id} | ${p.name} | ${p.team || "no team"} | ${p.bye ?? "?"} | ${p.pts} | ${p.adp >= 400 ? "undrafted" : p.adp} | ${r && r.survive != null ? Math.round(r.survive * 100) + "%" : "-"} | ${rank.get(p.id) ?? "-"} | ${f || "-"}`);
    }
  }
  if (R.nowPick && R.nextPick) {
    const seen = new Set(), rows = [];
    for (let p = Math.max(S.currentPick, 1); p < R.nextPick; p++) {
      const { slot } = slotForPick(p, o);
      if (slot === S.mySlot || seen.has(slot)) continue;
      seen.add(slot);
      const t = S.teamsBySlot[slot] || { counts: {} }, h = S.habits[t.user] || {};
      const hab = ["QB", "TE"].filter((x) => h[x]).map((x) => `first ${x} in rounds ${h[x].join(", ")} in past years`).join("; ");
      rows.push(`  Slot ${slot}: has ${POS.map((x) => `${t.counts[x] || 0} ${x}`).join(", ")}${hab ? ". Habit: " + hab : ""}`);
    }
    L.push("MANAGERS PICKING BEFORE HIS FOLLOWING PICK:\n" + rows.join("\n"));
  }
  L.push("LAST PICKS: " + (S.picks.slice(-10).map((p) => { const x = S.players.get(p.player_id); return `${p.pick_no} ${x ? x.name + " " + x.pos : (p.metadata?.last_name || "?")}`; }).join("; ") || "none"));
  return L.join("\n");
}

async function call(key, body, signal) {
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", signal,
    headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2026-10-21", "anthropic-dangerous-direct-browser-access": "true" },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const m = r.status === 401 ? "Claude rejected the key" : r.status === 429 ? "Claude is rate limited" : /credit|billing/i.test(j?.error?.message || "") ? "The key is out of credit" : `Claude error ${r.status}`;
    throw Object.assign(new Error(m), { status: r.status });
  }
  const u = j.usage || {};
  const cost = ((u.input_tokens || 0) * PRICE.in + (u.output_tokens || 0) * PRICE.out + (u.cache_creation_input_tokens || 0) * PRICE.write + (u.cache_read_input_tokens || 0) * PRICE.read) / 1e6;
  const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("").trim();
  return { text, cost, stop: j.stop_reason };
}

const base = (board) => ({
  model: MODEL, max_tokens: 8000,
  system: [{ type: "text", text: SYSTEM, cache_control: { type: "ephemeral" } }],
  messages: [{ role: "user", content: board }],
});

export async function askPick(key, board, signal) {
  const b = base(board);
  b.output_config = { effort: "medium", format: { type: "json_schema", schema: SCHEMA } };
  const r = await call(key, b, signal);
  let v = null;
  try { v = JSON.parse(r.text); } catch {}
  return { value: v, cost: r.cost };
}
export async function askFollowUp(key, board, answer, question, signal) {
  const b = base(board);
  b.messages.push({ role: "assistant", content: JSON.stringify(answer) }, { role: "user", content: question + "\n\nAnswer in plain text, no formatting, under 60 words." });
  b.output_config = { effort: "low" };
  return call(key, b, signal);
}

// The safety check. Drops anyone who is not on the live board, repeats, and unusable positions.
export function checkAnswer(v, S, R) {
  if (!v || !v.pick) return [];
  const seen = new Set(), must = R.roster.open.length >= S.myPicks.filter((p) => p >= S.currentPick).length;
  return [v.pick, ...(Array.isArray(v.backups) ? v.backups : [])].filter((r) => {
    const p = r && S.players.get(String(r.id));
    if (!p || S.taken.has(p.id) || seen.has(p.id)) return false;
    if (must && !fillsStarter(R.roster.open, p.pos)) return false;
    seen.add(p.id);
    return true;
  }).slice(0, 3).map((r) => ({ ...S.players.get(String(r.id)), why: String(r.why || "") }));
}
