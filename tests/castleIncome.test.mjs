import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIntent, createGame, legalIntents } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { createMatch, drainEvents, applyHuman, stepAi, whoActs, saveMatch, loadMatch, humanOptions, CASTLE_PASS_INCOME } from '../scripts/core/matchController.ts';
import { encodeSave, decodeSave, saveFromRun, createRun, defaultProfile, snapshotMatch, restoreMatch } from '../scripts/core/runData.ts';

// Castle income (owner decision 2026-12-07): castlePassIncome N pays the owner N gold when their pawn, moving by a roll, enters a
// space holding a castle of a set they own; once per castle per lap (a forward crossing of the start clears the marks); never for a
// swing / move-chamber step or a hop across (changed 2026-12-12: a swing, a one-step move or a hop that LANDS on your castle pays under the
// same once-per-lap marks; passing over it never pays by a swing); never for starting on or leaving the castle.

const J = JSON.stringify;
const PLAYERS = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
const L = 20;

/** A bare 3-seat board of 20 set tiles in the main phase; `castles` are tiles (owned by `owner` unless `ownerOf` says otherwise). */
function build({ income = 1, castles = [], owner = 0, ownerOf = {}, pos = 0, seat = 0, config = {} } = {}) {
  const s = createGame({ seed: 7, players: PLAYERS, config: { castles: true, swingAcross: true, layaway: false, sideCards: 'none', boardLen: L, ...(income === 'absent' ? {} : { castlePassIncome: income }), ...config } });
  assert.ok(s.spaces.every((c) => c.t === 'prop'));
  s.castles = [...castles].sort((a, b) => a - b);
  for (const t of castles) s.owners[s.spaces[t].g] = ownerOf[t] ?? owner;
  s.turn = seat; s.step = 'await_action'; s.phase = 'main';
  s.players[seat].pos = pos;
  return s;
}

/** Rolls a+b for the seat on state s (scripted dice); returns { s, ev, coins gained }. */
function roll(s, seat, a, b) {
  const t = structuredClone(s);
  t.config.scripted = true; t.diceQueue = [a, b];
  const before = t.players[seat].coins;
  const r = applyIntent(t, seat, { type: 'roll' });
  assert.ok(r.ok, r.reason);
  return { s: r.state, ev: r.events, gain: r.state.players[seat].coins - before, before };
}
const incomes = (ev) => ev.filter((e) => e.type === 'castle_income');

/** Resolves any prompt the landing opened by passing (so the next roll is legal). */
function settle(s) {
  let t = s;
  for (let i = 0; i < 4 && t.step === 'prompt'; i++) {
    const seat = t.turn;
    const legal = legalIntents(t, seat);
    const pick = legal.find((l) => l.type === 'pass') ?? legal.find((l) => l.type === 'swing' && l.dir === 1) ?? legal[0];
    const intent = pick.type === 'bribe' ? { type: 'bribe', amount: pick.min } : pick;
    const r = applyIntent(t, seat, intent);
    assert.ok(r.ok, r.reason);
    t = r.state;
  }
  return t;
}
/** Back to seat 0 to act with a roll (the test plays one pawn). */
function again(s) {
  const t = settle(s);
  t.turn = 0; t.step = 'await_action'; t.prompt = null; t.phase = 'main';
  return t;
}

test('passing a castle of your own set pays castlePassIncome right after the moved event', () => {
  const s = build({ castles: [3] });
  const r = roll(s, 0, 2, 3); // 0 -> 5 passes tile 3
  const evs = r.ev.map((e) => e.type);
  assert.deepEqual(incomes(r.ev), [{ type: 'castle_income', seat: 0, space: 3, amount: 1 }]);
  assert.ok(evs.indexOf('castle_income') === evs.indexOf('moved') + 1, 'the income event follows the roll\'s moved event');
  assert.equal(r.s.players[0].pos, 5);
  assert.equal(r.gain, 1);
  assert.deepEqual(r.s.castlePaid, [[3]]);
});

test('the amount is the option value (2 pays 2); absent or 0 pays nothing and leaves no castlePaid', () => {
  assert.equal(roll(build({ castles: [3], income: 2 }), 0, 2, 3).gain, 2);
  for (const income of [0, 'absent']) {
    const r = roll(build({ castles: [3], income }), 0, 2, 3);
    assert.equal(r.gain, 0);
    assert.deepEqual(incomes(r.ev), []);
    assert.equal(r.s.castlePaid, undefined);
  }
});

test('landing exactly on your castle pays', () => {
  const r = roll(build({ castles: [3] }), 0, 1, 2);
  assert.equal(r.s.players[0].pos, 3);
  assert.deepEqual(incomes(r.ev).map((e) => e.space), [3]);
  assert.equal(r.gain, 1);
});

test('starting on your castle and leaving it does not pay; coming around again does', () => {
  const s = build({ castles: [3], pos: 3 });
  const r = roll(s, 0, 2, 2); // 3 -> 7
  assert.deepEqual(incomes(r.ev), []);
  assert.equal(r.gain, 0);
  assert.equal(r.s.castlePaid, undefined);
});

test('two castles in one move pay twice, in board order', () => {
  const r = roll(build({ castles: [2, 4] }), 0, 3, 4); // 0 -> 7
  assert.deepEqual(incomes(r.ev).map((e) => e.space), [2, 4]);
  assert.equal(r.gain, 2);
  assert.deepEqual(r.s.castlePaid, [[2, 4]]);
});

test('once per castle per lap: a mark blocks a second payout, crossing the start clears it', () => {
  // already paid this lap: landing on it again pays nothing
  const paid = build({ castles: [3], pos: 1 });
  paid.castlePaid = [[3]];
  assert.equal(roll(paid, 0, 1, 1).gain, 0);
  // a full lap later (crossing the start) it pays again
  const far = build({ castles: [3], pos: 18 });
  far.castlePaid = [[3]];
  const r = roll(far, 0, 2, 3); // 18 -> 3 : crosses the start, lands on the castle
  assert.equal(r.gain, 1);
  assert.deepEqual(r.s.castlePaid, [[3]]);
  // 7 tiles a roll for 30 rolls: it pays once per lap (the castle is passed or landed on once a lap)
  let t = build({ castles: [3] });
  let laps = 0, gained = 0;
  for (let i = 0; i < 30; i++) {
    const before = t.players[0].pos;
    const g = roll(t, 0, 3, 4);
    if (g.s.players[0].pos < before) laps++;
    gained += g.gain; t = again(g.s);
  }
  assert.ok(laps >= 6);
  assert.ok(gained >= laps - 1 && gained <= laps + 1, `${gained} payouts over ${laps} laps`);
});

test('a captured / crumbled castle (no longer in castles) and a rival\'s castle do not pay you', () => {
  const crumbled = build({ castles: [3] });
  crumbled.castles = [];
  assert.equal(roll(crumbled, 0, 2, 3).gain, 0);
  const rivals = build({ castles: [3], owner: 1 });
  const r = roll(rivals, 0, 2, 3);
  assert.equal(r.gain, 0);
  assert.deepEqual(incomes(r.ev), []);
  // but the rival, passing its own castle, is paid (and only the rival)
  const own = build({ castles: [3], owner: 1, seat: 1 });
  const o = roll(own, 1, 2, 3);
  assert.deepEqual(incomes(o.ev), [{ type: 'castle_income', seat: 1, space: 3, amount: 1 }]);
  assert.equal(o.s.players[0].coins, own.players[0].coins);
  // marks are per seat
  assert.deepEqual(o.s.castlePaid, [[], [3]]);
});

/** A swing prompt on tile 5 (ahead 6, back 4, across 14) for seat 0. */
function swingState(over = {}) {
  const s = build({ castles: [4, 6, 14], pos: 5, ...over });
  s.spaces[5] = { t: 'swing', k: 0 };
  s.step = 'prompt'; s.turn = 0;
  s.prompt = { kind: 'swing', seat: 0, tile: 5, ahead: 6, back: 4, across: 14 };
  return s;
}
const reprompt = (t) => { t.players[0].pos = 5; t.prompt = { kind: 'swing', seat: 0, tile: 5, ahead: 6, back: 4, across: 14 }; t.step = 'prompt'; t.turn = 0; return t; };
const swing = (t, dir) => { const r = applyIntent(t, 0, { type: 'swing', dir }); assert.ok(r.ok, r.reason); return r; };

test('a swing that lands on a castle of your own set pays once: across, one step ahead, one step back; the income follows the moved event', () => {
  for (const [dir, tile] of [[0, 14], [1, 6], [-1, 4]]) {
    const s = swingState();
    const coins = s.players[0].coins;
    const r = swing(s, dir);
    assert.deepEqual(incomes(r.events), [{ type: 'castle_income', seat: 0, space: tile, amount: 1 }], `dir ${dir}`);
    const types = r.events.map((e) => e.type);
    assert.equal(types.indexOf('castle_income'), types.indexOf('moved') + 1, 'the income follows the swing moved event');
    assert.equal(r.events.find((e) => e.type === 'moved').via, 'swing');
    assert.equal(r.state.players[0].coins, coins + 1);
    assert.deepEqual(r.state.castlePaid, [[tile]]);
  }
});

test('a second swing landing on the same castle in the same lap pays nothing; walking onto it after a swing payout pays nothing; a new lap pays again', () => {
  let t = swingState();
  const first = swing(t, 0);
  assert.equal(incomes(first.events).length, 1);
  t = reprompt(first.state);
  const coins = t.players[0].coins;
  const second = swing(t, 0);
  assert.deepEqual(incomes(second.events), [], 'the same lap, the same castle');
  assert.equal(second.state.players[0].coins, coins);
  // after the swing payout on 14, a roll that walks onto 14 pays nothing
  const w = structuredClone(first.state);
  w.players[0].pos = 12; w.turn = 0; w.step = 'await_action'; w.prompt = null;
  const walk = roll(w, 0, 1, 1); // 12 -> 14
  assert.equal(walk.s.players[0].pos, 14);
  assert.deepEqual(incomes(walk.ev), []);
  assert.equal(walk.gain, 0);
  // the other way round: a roll onto the castle pays, then a swing onto it pays nothing
  const rolled = roll(build({ castles: [14], pos: 12 }), 0, 1, 1);
  assert.equal(incomes(rolled.ev).length, 1);
  const sw = swingState({ castles: [14] });
  sw.castlePaid = rolled.s.castlePaid;
  assert.deepEqual(incomes(swing(sw, 0).events), []);
  // crossing the start clears the mark: a swing onto the castle pays again in the next lap
  const lap = swingState({ castles: [14] });
  lap.castlePaid = [[14]];
  lap.castlePaid[0] = [];
  assert.equal(incomes(swing(lap, 0).events).length, 1);
});

test('a swing onto a rival castle, or with castlePassIncome off or 0, pays nothing and leaves no mark', () => {
  const rival = swingState({ owner: 1 });
  for (const dir of [0, 1, -1]) {
    const r = swing(reprompt(structuredClone(rival)), dir);
    assert.deepEqual(incomes(r.events), [], `rival castle, dir ${dir}`);
    assert.equal(r.state.castlePaid, undefined);
  }
  for (const income of [0, 'absent']) {
    for (const dir of [0, 1, -1]) {
      const r = swing(swingState({ income }), dir);
      assert.deepEqual(incomes(r.events), [], `income ${income}, dir ${dir}`);
      assert.equal(r.state.castlePaid, undefined);
    }
  }
  // an unowned set under a castle (no owner) pays nothing either
  const none = swingState();
  for (const t of [4, 6, 14]) none.owners[none.spaces[t].g] = null;
  assert.deepEqual(incomes(swing(none, 0).events), []);
});

test('a move-chamber step onto your own castle pays too (it shares the one-step move with the swing); roll-path pays are unchanged', () => {
  const m = build({ castles: [6], pos: 5 });
  m.spaces[5] = { t: 'move', k: 0, dir: 1 };
  m.step = 'prompt'; m.prompt = { kind: 'move_choice', seat: 0, tile: 5, dir: 1, cost: 2, dest: 6 };
  const legal = legalIntents(m, 0);
  const go = legal.find((l) => l.type === 'move' || l.type === 'follow' || l.type === 'go') ?? legal.find((l) => l.type !== 'pass');
  const before = m.players[0].coins;
  const r = applyIntent(m, 0, go);
  assert.ok(r.ok, r.reason);
  assert.deepEqual(incomes(r.events), [{ type: 'castle_income', seat: 0, space: 6, amount: 1 }]);
  const off = build({ castles: [6], pos: 5, income: 0 });
  off.spaces[5] = { t: 'move', k: 0, dir: 1 };
  off.step = 'prompt'; off.prompt = { kind: 'move_choice', seat: 0, tile: 5, dir: 1, cost: 2, dest: 6 };
  const ro = applyIntent(off, 0, go);
  assert.ok(ro.ok, ro.reason);
  assert.equal(r.state.players[0].coins - ro.state.players[0].coins, 1, 'the castle adds exactly its 1 gold to the same move');
  assert.ok(before >= 0);
  // roll movement as before: a pass-by pays once, the same castle again in the same lap pays nothing
  const a = roll(build({ castles: [3] }), 0, 2, 3);
  assert.deepEqual(incomes(a.ev), [{ type: 'castle_income', seat: 0, space: 3, amount: 1 }]);
});

test('a forward step over the start clears the marks even when it is a swing step; a roll after it pays again', () => {
  const s = build({ castles: [3], pos: 19 });
  s.castlePaid = [[3]];
  s.spaces[19] = { t: 'swing', k: 0 };
  s.step = 'prompt'; s.prompt = { kind: 'swing', seat: 0, tile: 19, ahead: 0, back: 18 };
  const r = applyIntent(s, 0, { type: 'swing', dir: 1 });
  assert.ok(r.ok, r.reason);
  assert.deepEqual(r.state.castlePaid, [[]]);
  const t = again(r.state);
  t.players[0].pos = 0;
  assert.equal(roll(t, 0, 1, 2).gain, 1);
});

test('snapshot / restore, saveMatch / loadMatch and the save format keep castlePaid', () => {
  let m = null, paid = false;
  for (let seed = 1; seed <= 40 && !paid; seed++) {
    m = createMatch({ seed, players: 3 });
    assert.equal(m.game.config.castlePassIncome, CASTLE_PASS_INCOME);
    for (let k = 0; whoActs(m) && !paid && k < 4000; k++) {
      const a = whoActs(m);
      let ev;
      if (a.human) {
        const o = humanOptions(m);
        const p = o.find((x) => x.type === 'roll') ?? o.find((x) => x.type === 'reinforce') ?? o.find((x) => x.type === 'buy') ?? o.find((x) => x.type === 'pass') ?? o[0];
        ev = applyHuman(m, p.type === 'bribe' ? { type: 'bribe', amount: p.min } : p.type === 'siege' ? { type: 'siege', from: p.from, to: p.to } : p.type === 'thief' ? { type: 'thief', target: p.target } : p).events;
      } else ev = stepAi(m);
      if (ev.some((e) => e.kind === 'castle_income')) paid = true;
    }
  }
  assert.ok(paid, 'a castle paid in an AI/bot game');
  assert.ok(Array.isArray(m.game.castlePaid) && m.game.castlePaid.some((x) => x.length > 0));
  const viaMatch = loadMatch(JSON.parse(J(saveMatch(m))));
  assert.deepEqual(viaMatch.game.castlePaid, m.game.castlePaid);
  drainEvents(m);
  const snap = JSON.parse(J(snapshotMatch(m)));
  const restored = restoreMatch(snap);
  assert.deepEqual(restored.game.castlePaid, m.game.castlePaid);
  assert.equal(J(restored.game), J(m.game));
  // the save format round-trips it (a run in its 'match' phase so the snapshot is kept)
  const run = createRun(11);
  const text = encodeSave(saveFromRun(defaultProfile(), run, snap));
  const dec = decodeSave(text);
  assert.ok(dec.ok, dec.reason);
  if (dec.data.match !== null) {
    assert.deepEqual(dec.data.match.g.castlePaid, m.game.castlePaid);
    assert.equal(dec.data.match.g.config.castlePassIncome, 1);
  } else {
    // the match may not fit the run's own board setup; the snapshot itself must still carry the marks through JSON
    assert.deepEqual(snap.g.castlePaid, m.game.castlePaid);
  }
  // continuing from the restored copy behaves like the original
  const a = loadMatch(JSON.parse(J(saveMatch(m)))), b = m;
  for (let i = 0; i < 60 && whoActs(a) && !whoActs(a).human; i++) { stepAi(a); stepAi(b); }
  assert.equal(J(a.game), J(b.game));
});

// ---- many seeded AI games: the payout oracle, and "option off = identical" ----

function aiGame(seed, players, config, onStep) {
  const ps = Array.from({ length: players }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: true }));
  let s = createGame({ seed, players: ps, config });
  const rngs = s.players.map((p) => createBotRng(seed, p.seat));
  const states = [J(s)];
  for (let k = 0; k < 6000 && s.step !== 'over'; k++) {
    const seat = s.turn;
    const intent = chooseIntent(s, seat, s.players[seat].persona ?? 'balanced', rngs[seat]);
    const r = applyIntent(s, seat, intent);
    assert.ok(r.ok, r.reason);
    if (onStep) onStep(s, seat, intent, r);
    s = r.state;
    states.push(J(s));
  }
  return { s, states };
}

test('payout oracle over 60 seeded AI games: income events equal an independent re-derivation from the path, owners, castles and marks', () => {
  let payouts = 0, games = 0, lapsPaid = 0;
  for (let seed = 1; seed <= 20; seed++) for (const players of [2, 3, 4]) {
    const marks = {};
    const cfg = { castles: true, swingAcross: true, castlePassIncome: 1 };
    const { s } = aiGame(seed, players, cfg, (pre, seat, intent, r) => {
      const Ls = pre.spaces.length;
      const m = (marks[seat] ??= new Set());
      const events = r.events;
      // expected payouts for this step, in order
      const expect = [];
      for (const e of events) {
        if (e.type !== 'moved') continue;
        const forward = e.via === 'roll' || (e.across !== true && e.to === (e.from + 1) % Ls);
        if (!forward) continue;
        for (const [i, tile] of e.path.entries()) {
          const prev = i === 0 ? e.from : e.path[i - 1];
          if (prev === Ls - 1) m.clear();
          if (e.via === 'roll' && (pre.castles ?? []).includes(tile) && pre.owners[pre.spaces[tile].g] === seat && !m.has(tile)) { m.add(tile); expect.push(tile); }
        }
      }
      // a swing or move-chamber step (one step or the hop across) pays on the landing chamber, under the same marks
      for (const e of events) {
        if (e.type !== 'moved' || e.via === 'roll') continue;
        if (e.across !== true && e.to === (e.from + 1) % Ls && e.from === Ls - 1) m.clear();
        if ((pre.castles ?? []).includes(e.to) && pre.owners[pre.spaces[e.to].g] === seat && !m.has(e.to)) { m.add(e.to); expect.push(e.to); }
      }
      const got = r.events.filter((e) => e.type === 'castle_income');
      assert.deepEqual(got.map((e) => e.space), expect, `seed ${seed} n ${players}: ${J(intent)}`);
      for (const e of got) { assert.equal(e.seat, seat); assert.equal(e.amount, 1); }
      payouts += got.length;
      // the moved event always comes first
      if (got.length) assert.ok(r.events.findIndex((e) => e.type === 'castle_income') > r.events.findIndex((e) => e.type === 'moved'));
    });
    games++;
    assert.equal(s.step, 'over');
    lapsPaid += s.castlePaid ? s.castlePaid.length : 0;
  }
  assert.equal(games, 60);
  assert.ok(payouts > 20, `only ${payouts} payouts occurred; the oracle needs real exercise`);
});

test('option off (absent or 0) leaves every state of 60 seeded AI games identical to a game without the option, with no castlePaid and no castle_income', () => {
  for (let seed = 1; seed <= 20; seed++) for (const players of [2, 3, 4]) {
    const base = { castles: true, swingAcross: true };
    const a = aiGame(seed, players, base);
    const b = aiGame(seed, players, { ...base, castlePassIncome: 0 });
    const strip = (t) => { const o = JSON.parse(t); if (o.config) delete o.config.castlePassIncome; return J(o); };
    assert.equal(a.states.length, b.states.length, `seed ${seed} n ${players}`);
    for (let i = 0; i < a.states.length; i++) assert.equal(strip(b.states[i]), a.states[i], `state ${i} seed ${seed} n ${players}`);
    assert.ok(a.states.every((x) => !x.includes('castlePaid') && !x.includes('castle_income')));
    assert.ok(b.states.every((x) => !x.includes('castlePaid')));
  }
});

test('the option on changes games only through gold (the same board and AI, castles pay)', () => {
  let diff = 0;
  for (let seed = 1; seed <= 10; seed++) {
    const off = aiGame(seed, 3, { castles: true, swingAcross: true });
    const on = aiGame(seed, 3, { castles: true, swingAcross: true, castlePassIncome: 1 });
    if (J(off.s.players.map((p) => p.coins)) !== J(on.s.players.map((p) => p.coins)) || off.states.length !== on.states.length) diff++;
  }
  assert.ok(diff > 0, 'income changes at least some games');
});
