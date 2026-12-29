import * as api from "./sleeper.js?v=5";
import * as E from "./engine.js?v=5";
import * as C from "./claude.js?v=5";

const VERSION = "5", USER = "MoonFox", POLL = 5000, STALE = 20000, LOOKAHEAD = 4, SPEND_CAP = 10;
const app = document.getElementById("app");
const store = { get: (k) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
const h = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; for (const k of kids) if (k != null) e.append(k); return e; };
const show = (...kids) => app.replaceChildren(...kids.filter((k) => k != null));
const btn = (t, f, cls) => { const b = h("button", cls, t); b.type = "button"; b.onclick = f; return b; };
let S = null, timer = null, lock = null;

// ---------- home ----------
async function home(msg) {
  clearInterval(timer); S = null; store.set("dh_open", null);
  const key = h("input"); key.type = "password"; key.placeholder = store.get("dh_key") ? "Key saved on this phone" : "Paste your Anthropic key"; key.autocomplete = "off"; key.setAttribute("aria-label", "Anthropic key");
  const link = h("input"); link.placeholder = "Or paste a Sleeper draft link"; link.setAttribute("aria-label", "Sleeper draft link");
  const list = h("div", "", h("p", "dim small", "Looking for your drafts…"));
  show(h("h1", "", "Draft helper"), msg ? h("p", "bar bad", msg) : null, list, link,
    btn("Open draft", () => { const m = link.value.match(/\d{12,}/); m ? open(m[0]) : home("That link has no draft number in it."); }),
    h("h2", "", "Claude key"), h("p", store.get("dh_key") ? "bar good" : "bar warn", store.get("dh_key") ? "Claude is on. Your key is saved on this phone." : "Claude is off. Paste your key below and tap Save key."), h("p", "dim small", "Stays in this browser. Only sent to Anthropic."), key,
    h("div", "btns", btn("Save key", () => saveKey(key.value.trim())), store.get("dh_key") ? btn("Remove key", () => { store.set("dh_key", null); home(); }) : null), h("p", "note", "Version " + VERSION));
  try {
    const u = await api.getUser(USER), y = new Date().getFullYear();
    const ds = (await Promise.all([y, y - 1].map((s) => api.getUserDrafts(u.user_id, s).catch(() => [])))).flat();
    list.replaceChildren(...(ds.length ? ds.slice(0, 6).map((d) => btn(`${d.metadata?.name || "Draft"} ${d.season}${d.status === "complete" ? " (practice replay)" : ""}`, () => open(d.draft_id), d.status === "complete" ? "" : "main")) : [h("p", "dim small", "No drafts found yet.")]));
    list.querySelectorAll("button").forEach((b) => (b.style.cssText = "width:100%;margin-bottom:8px"));
  } catch { list.replaceChildren(h("p", "bar bad", "Can't reach Sleeper right now.")); }
}

function saveKey(k) {
  if (!k) return home("Paste your key in the box first, then tap Save key.");
  store.set("dh_key", k);
  home(store.get("dh_key") === k ? null : "Your browser wouldn't save the key. If this is a private or incognito tab, open the page in a regular tab.");
}

// ---------- load a draft ----------
const slotsFrom = (s) => Object.entries({ qb: "QB", rb: "RB", wr: "WR", te: "TE", flex: "FLEX", super_flex: "SUPER_FLEX", k: "K", def: "DEF", bn: "BN" }).flatMap(([k, v]) => Array(Number(s["slots_" + k]) || 0).fill(v));
async function open(id, was) {
  app.replaceChildren(h("p", "dim", "Loading the draft…"));
  try {
    const [draft, picks, me] = await Promise.all([api.getDraft(id), api.getPicks(id), api.getUser(USER)]);
    if (was && !was.replay && draft.status === "complete") return home(); // the draft ended while we were away
    if (was) preview(id, was, draft, picks);
    if (draft.type === "auction") return home("Auction drafts aren't supported.");
    const league = draft.league_id ? await api.getLeague(draft.league_id).catch(() => null) : null;
    const [proj, sched, past] = await Promise.all([api.getProjections(draft.season), api.getSchedule(draft.season).catch(() => []), draft.league_id ? api.getPastDrafts(draft.league_id).catch(() => []) : []]);
    const scoring = league?.scoring_settings || null, set = draft.settings;
    S = {
      id, order: { teams: set.teams, rounds: set.rounds, type: draft.type, reversal: set.reversal_round || 0 },
      slots: slotsFrom(set), scoringNote: scoring ? `${scoring.rec ?? 0} per catch, ${scoring.pass_td} per passing touchdown` : "standard full PPR",
      players: E.buildPlayers(proj.rows, scoring, E.byesFromSchedule(sched)), source: proj.source, noByes: !sched.length,
      habits: E.habitsFrom(past), userBySlot: Object.fromEntries(Object.entries(draft.draft_order || {}).map(([u, s]) => [s, u])),
      mySlot: (draft.draft_order || {})[me.user_id] || was?.slot || null, all: picks, replay: draft.status === "complete", cursor: 0, status: draft.status,
      ok: Date.now(), spend: Number(store.get("dh_spend_" + id)) || 0, ai: null, busy: null, err: null, chat: null, retryAt: 0,
    };
    if (S.replay) for (const p of S.players.values()) p.inj = null; // today's injuries don't belong in an old draft
    S.rep = E.replacementLevels(S.players, S.slots, S.order.teams);
    if (!S.mySlot) return chooseSlot();
    start(was);
  } catch (e) { home("Couldn't load that draft. " + e.message); }
}
function chooseSlot() {
  app.replaceChildren(h("h1", "", "Which draft spot is yours?"), h("p", "dim small", "Sleeper hasn't set it yet."), h("div", "slots", ...Array.from({ length: S.order.teams }, (_, i) => btn(String(i + 1), () => { S.mySlot = i + 1; start(); }))));
}
// ---------- pick up where we left off after a reload ----------
const read = (k) => { try { return JSON.parse(store.get(k)); } catch { return null; } };
const remember = () => store.set("dh_open", JSON.stringify({ id: S.id, slot: S.mySlot, replay: S.replay, cursor: S.cursor, at: Date.now() }));
const saveAi = () => { const a = S.ai; store.set("dh_ai_" + S.id, a && JSON.stringify({ ...a, recs: a.recs.map((p) => ({ id: p.id, name: p.name, pos: p.pos, team: p.team, bye: p.bye, why: p.why })) })); };
// Claude's last pick, shown while the rest loads. Checked against Sleeper's live picks first.
function preview(id, was, draft, picks) {
  const a = read("dh_ai_" + id), set = draft.settings, made = was.replay ? picks.filter((p) => p.pick_no <= was.cursor) : picks;
  if (!a || !was.slot) return;
  const gone = new Set(made.map((p) => p.player_id)), next = E.picksForSlot(was.slot, { teams: set.teams, rounds: set.rounds, type: draft.type, reversal: set.reversal_round || 0 }).find((p) => p > made.length);
  const recs = a.recs.filter((p) => !gone.has(p.id));
  if (next !== a.forPick || !recs.length) return;
  const n = next - made.length - 1;
  show(h("p", "away", n ? `${n} pick${n > 1 ? "s" : ""} away` : "Your pick"), h("div", "who", h("span", "", "Claude's last pick · still loading")), ...recs.map(rec));
}
function restoreAi() {
  const a = read("dh_ai_" + S.id);
  if (!a) return;
  S.ai = { ...a, recs: a.recs.filter((p) => S.players.has(p.id)).map((p) => ({ ...S.players.get(p.id), why: p.why })) };
}

function start(was) {
  S.myPicks = E.picksForSlot(S.mySlot, S.order);
  if (S.replay) S.cursor = was ? was.cursor : Math.max(0, S.myPicks[0] - 1 - LOOKAHEAD);
  if (was) restoreAi();
  remember(); setPicks(S.all); update(); keepAwake();
  clearInterval(timer); timer = setInterval(tick, POLL);
}

// ---------- live state ----------
function setPicks(all) {
  S.all = all;
  S.picks = (S.replay ? all.slice(0, S.cursor) : all).slice().sort((a, b) => a.pick_no - b.pick_no);
  S.taken = new Set(S.picks.map((p) => p.player_id));
  S.currentPick = S.picks.length + 1;
  S.mine = S.picks.filter((p) => p.draft_slot === S.mySlot).map((p) => p.player_id);
  S.teamsBySlot = {};
  for (const p of S.picks) {
    const t = (S.teamsBySlot[p.draft_slot] ||= { user: S.userBySlot[p.draft_slot], counts: {} }), pos = S.players.get(p.player_id)?.pos || p.metadata?.position;
    if (pos) t.counts[pos] = (t.counts[pos] || 0) + 1;
  }
  for (let i = 1; i <= S.order.teams; i++) S.teamsBySlot[i] ||= { user: S.userBySlot[i], counts: {} };
}
let polling = false, turn = 0;
async function tick() {
  if (!S || document.hidden) return;
  if (S.replay) return paint();
  if (polling) return paint();
  polling = true;
  const s = S, t = ++turn;
  try {
    const p = await api.getPicks(s.id);
    if (S !== s || t !== turn) return;
    // A shorter list is either an undo by the commissioner or a stale reply. Accept it only if it repeats.
    if (p.length < s.all.length && s.short !== p.length) s.short = p.length;
    else { s.short = null; s.ok = Date.now(); if (p.length !== s.all.length || p.at(-1)?.player_id !== s.all.at(-1)?.player_id) setPicks(p); }
  } catch { /* the "not live" bar covers this */ } finally { if (t === turn) polling = false; }
  if (S === s && t === turn) update();
}
const boardState = () => ({ players: S.players, taken: S.taken, mine: S.mine, slots: S.slots, teams: S.order.teams, rounds: S.order.rounds, currentPick: S.currentPick, myPicks: S.myPicks, rep: S.rep });

function update() {
  S.R = E.rankBoard(boardState());
  if (S.ai) {
    const n = S.ai.recs.length;
    S.ai.recs = S.ai.recs.filter((p) => !S.taken.has(p.id));
    if (S.ai.recs.length < n) { S.chat = null; S.ai.read = S.ai.wait = ""; } // those words may name a drafted player
    if (S.ai.forPick !== S.R.nowPick) { S.ai = null; S.chat = null; }
  }
  if (S.busy && S.busy.forPick !== S.R.nowPick) { S.busy.ctl.abort(); S.busy = null; }
  maybeAsk(); paint();
}
const live = () => S.replay || Date.now() - S.ok < STALE;

// ---------- Claude ----------
function maybeAsk(force) {
  const key = store.get("dh_key"), R = S.R;
  if (!key || R.picksAway == null || S.busy || !live()) return;
  if (S.spend >= SPEND_CAP) { S.err = `Claude paused at the $${SPEND_CAP} limit`; return; }
  if (!force) {
    if (R.picksAway > LOOKAHEAD || Date.now() < S.retryAt) return;
    const a = S.ai;
    // Ask once when his turn gets close, again if one of the three is taken, and once more when he is up.
    const need = !a || a.recs.length < Math.min(3, a.had) || (R.picksAway === 0 && a.atPick !== S.currentPick);
    if (!need) return;
  }
  const ctl = new AbortController(), job = { ctl, forPick: R.nowPick, atPick: S.currentPick }, s = S;
  S.busy = job; S.err = null;
  const kill = setTimeout(() => ctl.abort("slow"), 60000), board = C.describeBoard(S, R);
  C.askPick(key, board, ctl.signal).then((r) => {
    s.spend += r.cost; store.set("dh_spend_" + s.id, String(s.spend));
    if (S !== s || s.busy !== job) return;
    const recs = C.checkAnswer(r.value, s, s.R);
    if (!recs.length) throw new Error("Claude's answer didn't match the board");
    s.chat = null;
    s.ai = { recs, had: recs.length, read: r.value.read, wait: r.value.can_wait, forPick: job.forPick, atPick: job.atPick, board, raw: r.value };
    saveAi();
  }).catch((e) => { if (S === s && s.busy === job) { s.err = e.name === "AbortError" || e === "slow" ? "Claude is slow" : e.message; s.retryAt = Date.now() + (e.status === 401 ? 6e5 : 8000); } })
    .finally(() => { clearTimeout(kill); if (S === s && s.busy === job) { s.busy = null; update(); } });
}
async function ask(q) {
  const key = store.get("dh_key"), a = S.ai, s = S;
  if (!key || !a) return;
  s.chat = "Thinking…"; paint();
  try { const r = await C.askFollowUp(key, a.board, a.raw, q); s.spend += r.cost; store.set("dh_spend_" + s.id, String(s.spend)); if (S === s && s.ai === a) s.chat = r.text; }
  catch (e) { s.chat = e.message; }
  if (S === s) paint();
}

// ---------- screen ----------
// "Amon-Ra St. Brown" -> "St. Brown", "James Cook III" -> "Cook", "Los Angeles Rams" -> "Rams"
const short = (p) => { const w = p.name.replace(/ (Jr\.|Sr\.|II|III|IV)$/, "").split(" "); return p.pos === "DEF" ? w.at(-1) : w.slice(1).join(" ") || p.name; };
function rec(p, i) {
  return h("div", "rec" + (i === 0 ? " one" : ""), h("div", "n", h("span", "", p.name), h("span", "", `${p.pos} ${p.team}${p.bye ? " · bye " + p.bye : ""}`)), h("p", "why", p.why));
}
function paint() {
  if (!S || !S.R) return;
  const R = S.R, age = Math.round((Date.now() - S.ok) / 1000), out = [], key = store.get("dh_key");
  out.push(h("div", "top", h("span", "", `Round ${E.slotForPick(Math.min(S.currentPick, S.order.teams * S.order.rounds), S.order).round}, pick ${S.currentPick}`), h("span", "", S.replay ? "Practice replay" : `Updated ${age}s ago`)));
  if (!live()) out.push(h("p", "bar bad", `Not live. Last update ${age}s ago. Check the TV before you pick.`));
  if (R.picksAway == null) out.push(h("p", "away", "You're done"));
  else {
    out.push(h("p", "away", R.picksAway === 0 ? "Your pick" : R.picksAway === 1 ? "1 pick away" : `${R.picksAway} picks away`));
    out.push(h("p", "dim small", `You pick at ${R.nowPick}${R.nextPick ? `, then ${R.nextPick}` : ", your last"}`));
    const need = [...new Set(R.roster.open)].map((x) => { const n = R.roster.open.filter((y) => y === x).length; return n > 1 ? `${n} ${x}` : x; });
    out.push(h("p", "need", h("span", "dim", "Still need: "), need.join(", ") || "nothing, your lineup is full"));
    const math = R.list.slice(0, 3).map((p) => ({ ...p, why: E.plainReason(p, R.nextPick) }));
    const a = S.ai && S.ai.recs.length ? S.ai : null;
    const label = a ? (S.busy ? "Claude's pick · rechecking" : "Claude's pick") : S.busy ? "Claude is thinking · backup ranking for now" : S.err ? `${S.err} · backup ranking` : !key ? "Claude is off · backup math only" : `Early look · Claude weighs in ${LOOKAHEAD} picks out`;
    out.push(h("div", "who", h("span", "", label), S.spend ? h("span", "", `$${S.spend.toFixed(2)}`) : null));
    out.push(...(a ? a.recs : math).map(rec));
    if (a) {
      if (a.read) out.push(h("p", "note", a.read));
      if (a.wait) out.push(h("p", "note", a.wait));
      if (a.recs[1]) {
        const [x, y] = a.recs, [m, n] = short(x) === short(y) ? [x.name, y.name] : [short(x), short(y)];
        out.push(h("div", "btns", btn(`${m} or ${n}?`, () => ask(`Compare ${x.name} and ${y.name} for his team right now. Say who you'd take, how close it is, and the one thing that would change your mind.`))));
      }
      if (S.chat) out.push(h("p", "ans", S.chat));
    } else if (!key) out.push(h("div", "btns", btn("Turn on Claude", () => home(), "main")));
    else if (key && R.picksAway > LOOKAHEAD && !S.busy) out.push(h("div", "btns", btn("Ask Claude now", () => { maybeAsk(true); paint(); })));
  }
  if (S.replay) out.push(h("div", "btns", btn("Next pick", () => step(1)), btn("Skip to my next turn", () => { const n = S.myPicks.find((p) => p > S.currentPick); step(n ? n - S.currentPick : S.all.length); })));
  const done = R.picksAway == null, open = S.showTeam || done, g = h("div", "ros");
  if (!done) { const t = btn(open ? "Hide my team" : "Show my team", () => { S.showTeam = !S.showTeam; paint(); }); t.setAttribute("aria-expanded", String(!!open)); out.push(h("div", "btns", t)); }
  for (const r of R.roster.rows) g.append(h("span", "s", r.slot), r.player ? h("span", "", r.player.name) : h("span", "o", "Open"), h("span", "b", r.player?.bye ? `bye ${r.player.bye}` : ""));
  for (const p of R.roster.bench) g.append(h("span", "s", "Bench"), h("span", "", `${p.name} ${p.pos}`), h("span", "b", p.bye ? `bye ${p.bye}` : ""));
  if (open) out.push(g);
  if (S.source !== "live") out.push(h("p", "note", `Projections: ${S.source}.`));
  if (S.noByes) out.push(h("p", "note", "Bye weeks couldn't be loaded."));
  out.push(h("div", "btns", btn("Back", () => home())));
  app.className = R.picksAway === 0 ? "now" : "";
  app.replaceChildren(...out);
}
function step(n) { S.cursor = Math.min(S.all.length, S.cursor + n); remember(); setPicks(S.all); update(); }

// ---------- phone behavior ----------
async function keepAwake() { try { lock = await navigator.wakeLock?.request("screen"); } catch {} }
let left = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { left = Date.now(); return; }
  if (!S) return;
  // The phone may have frozen anything in progress, so start fresh instead of waiting for it.
  if (Date.now() - left > 5000) {
    polling = false;
    if (S.busy) { S.busy.ctl.abort(); S.busy = null; }
    if (S.retryAt - Date.now() < 10000) S.retryAt = 0;
  }
  remember(); keepAwake(); tick();
});
window.addEventListener("online", tick);
const was = read("dh_open");
if (was && was.id && Date.now() - was.at < 12 * 3600e3) open(was.id, was); else home();
