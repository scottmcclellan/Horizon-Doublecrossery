import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';

// Final lander of the bribe phase: prompted, passes, and another seat then owns the set -> exactly one 'grace' after the settle events.

const PL3 = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];

/** Seat 0 at tile 0 about to roll `total` (2..12) in the bribe phase; every seat lapped unless `unlapped` names one. Seat 1 leads every set. */
function scene({ total, sideCards = 'none', coins = 40, unlapped = null, seed = 5, leaders = true }) {
  const s = createGame({ seed, players: PL3, config: { layaway: true, boardLen: 24, sideCards }, diceQueue: [1, 1] });
  s.diceQueue = [Math.min(6, total - 1), total - Math.min(6, total - 1)];
  s.turn = 0; s.step = 'await_action'; s.phase = 'bribe';
  for (const p of s.players) { p.laps = 1; p.pos = 0; p.coins = coins; }
  if (unlapped !== null) s.players[unlapped].laps = 0;
  if (leaders) for (const sp of s.spaces) if (sp.g && !s.bribes[sp.g]) s.bribes[sp.g] = { who: 1, amount: 3 };
  return s;
}
function tileTypeAt(total, opts) { return scene({ total, ...opts }).spaces[total]; }
function totalFor(pred, opts) {
  for (let t = 2; t <= 12; t++) if (pred(tileTypeAt(t, opts))) return t;
  throw new Error('no such tile in reach');
}
const isProp = (sp) => sp.t === 'prop';
const roll = (s) => { const r = applyIntent(s, 0, { type: 'roll' }); assert.ok(r.ok, r.reason); return r; };
const graces = (evs) => evs.filter((e) => e.type === 'grace');

test('1. final lander prompted, passes: exactly one grace (seat, set, owner), after the settlement, no toll, phase main', () => {
  const total = totalFor(isProp, {});
  const s = scene({ total });
  const r1 = roll(s);
  assert.equal(r1.state.prompt?.kind, 'bribe');
  const g = r1.state.prompt.set;
  assert.equal(graces(r1.events).length, 0, 'no grace while the prompt is open');
  const before = r1.state.players.map((p) => p.coins);
  const r2 = applyIntent(r1.state, 0, { type: 'pass' });
  assert.ok(r2.ok, r2.reason);
  const ev = r2.events;
  assert.equal(graces(ev).length, 1);
  assert.deepEqual(graces(ev)[0], { type: 'grace', seat: 0, set: g, owner: 1 });
  assert.ok(ev.findIndex((e) => e.type === 'grace') > ev.findIndex((e) => e.type === 'phase_ended'), 'grace after phase_ended');
  assert.ok(ev.findIndex((e) => e.type === 'grace') > ev.findIndex((e) => e.type === 'turn_ended'));
  assert.equal(ev.filter((e) => e.type === 'toll_paid').length, 0);
  assert.deepEqual(r2.state.players.map((p) => p.coins), before);
  assert.equal(r2.state.phase, 'main');
  assert.equal(r2.state.owners[g], 1);
});

test('2. final lander prompted and bids (wins the set): no grace', () => {
  const s = scene({ total: totalFor(isProp, {}) });
  const r1 = roll(s);
  const pr = r1.state.prompt;
  const r2 = applyIntent(r1.state, 0, { type: 'bribe', amount: pr.min });
  assert.ok(r2.ok, r2.reason);
  assert.equal(graces(r2.events).length, 0);
  assert.equal(r2.state.owners[pr.set], 0);
  assert.equal(r2.state.phase, 'main');
});

test('3. a bid on the final landing always makes the bidder top bidder, so owner is the lander and no grace can follow', () => {
  // Every bid amount the prompt allows (min..max) leaves the lander owning the set.
  const s0 = scene({ total: totalFor(isProp, {}) });
  const pr0 = roll(s0).state.prompt;
  for (let amt = pr0.min; amt <= pr0.max; amt++) {
    const r1 = roll(scene({ total: totalFor(isProp, {}) }));
    const r2 = applyIntent(r1.state, 0, { type: 'bribe', amount: amt });
    assert.ok(r2.ok, r2.reason);
    assert.equal(r2.state.owners[r1.state.prompt.set], 0);
    assert.equal(graces(r2.events).length, 0);
  }
});

test('4. non-final bribe landing (another seat has not lapped) with a pass: no grace, phase stays bribe', () => {
  const s = scene({ total: totalFor(isProp, {}), unlapped: 2 });
  const r1 = roll(s);
  assert.equal(r1.state.prompt?.kind, 'bribe');
  const r2 = applyIntent(r1.state, 0, { type: 'pass' });
  assert.ok(r2.ok, r2.reason);
  assert.equal(graces(r2.events).length, 0);
  assert.equal(r2.state.phase, 'bribe');
  assert.equal(r2.events.filter((e) => e.type === 'phase_ended').length, 0);
});

test('4b. pass when nobody leads the set (no owner after settle): no grace', () => {
  const s = scene({ total: totalFor(isProp, {}), leaders: false });
  const r1 = roll(s);
  assert.equal(r1.state.prompt?.kind, 'bribe');
  const r2 = applyIntent(r1.state, 0, { type: 'pass' });
  assert.ok(r2.ok, r2.reason);
  assert.equal(graces(r2.events).length, 0);
  assert.equal(r2.state.owners[r1.state.prompt.set] ?? null, null);
});

test('5. final landing where no bribe is affordable: the pre-existing single grace, not two', () => {
  const s = scene({ total: totalFor(isProp, {}), coins: 3 });
  const r1 = roll(s);
  assert.equal(r1.state.prompt, null);
  assert.equal(graces(r1.events).length, 1);
  const g = graces(r1.events)[0];
  assert.equal(g.seat, 0); assert.equal(g.owner, 1);
  assert.equal(r1.events.filter((e) => e.type === 'toll_paid').length, 0);
  assert.equal(r1.state.phase, 'main');
});

test('6. final landing on a special space: no grace', () => {
  const total = totalFor((sp) => sp.t !== 'prop', { sideCards: 'all' });
  const s = scene({ total, sideCards: 'all' });
  const sp = s.spaces[total];
  const r1 = roll(s);
  let evs = [...r1.events];
  let st = r1.state;
  // answer any prompt with a pass-like option so the turn resolves
  for (let i = 0; i < 4 && st.step === 'prompt'; i++) {
    const pr = st.prompt;
    const intent = pr.kind === 'move_choice' ? { type: 'move', move: false } : pr.kind === 'swing' ? { type: 'swing', dir: 1 }
      : pr.kind === 'thief' ? { type: 'thief', target: pr.targets?.[0]?.seat ?? 1 } : { type: 'pass' };
    const r = applyIntent(st, st.turn, intent);
    if (!r.ok) break;
    evs = evs.concat(r.events); st = r.state;
  }
  assert.ok(sp.t !== 'prop');
  assert.equal(graces(evs).filter((e) => e.seat === 0).length, 0, 'special space ' + sp.t);
});

test('7. an AI lander (chooseIntent) that passes the final prompt gets the same single grace', () => {
  let found = 0;
  for (let seed = 1; seed <= 60 && found < 3; seed++) {
    const total = totalFor(isProp, { seed });
    const s = scene({ total, seed, coins: 12 });
    s.players[0].isAi = true;
    const r1 = roll(s);
    if (r1.state.prompt?.kind !== 'bribe') continue;
    const rng = createBotRng(seed, 0);
    const intent = chooseIntent(r1.state, 0, 'balanced', rng, 'sharp');
    if (intent.type !== 'pass') continue;
    const r2 = applyIntent(r1.state, 0, intent);
    assert.ok(r2.ok, r2.reason);
    assert.equal(graces(r2.events).length, 1);
    assert.deepEqual(graces(r2.events)[0], { type: 'grace', seat: 0, set: r1.state.prompt.set, owner: 1 });
    assert.equal(r2.events.filter((e) => e.type === 'toll_paid').length, 0);
    found++;
  }
  assert.ok(found > 0, 'no seed made the AI pass');
});

test('8. 150 seeded full AI matches: one grace per seat per turn, owner really owns the set and differs, no toll for the same seat/set that turn', () => {
  let total = 0, sparedPass = 0;
  for (let seed = 1; seed <= 150; seed++) {
    const n = 2 + (seed % 3);
    const ps = Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: true }));
    let s = createGame({ seed, players: ps, config: { layaway: true } });
    const rngs = s.players.map((p) => createBotRng(seed, p.seat));
    let turnEvents = [];
    for (let k = 0; k < 6000 && s.step !== 'over'; k++) {
      const seat = s.turn;
      const intent = chooseIntent(s, seat, s.players[seat].persona ?? 'balanced', rngs[seat]);
      const r = applyIntent(s, seat, intent);
      assert.ok(r.ok, r.reason);
      // owner at the moment of the event: check against state after this step (settle happens before the grace event, nothing changes owners after)
      for (const e of r.events) {
        if (e.type !== 'grace') continue;
        total++;
        if (intent.type === 'pass') sparedPass++;
        assert.notEqual(e.owner, e.seat, `seed ${seed}`);
        assert.equal(r.state.owners[e.set], e.owner, `seed ${seed}: grace owner owns ${e.set}`);
      }
      turnEvents = turnEvents.concat(r.events);
      if (r.events.some((e) => e.type === 'turn_ended' || e.type === 'game_over')) {
        const gs = graces(turnEvents);
        const keys = gs.map((e) => e.seat);
        assert.equal(new Set(keys).size, keys.length, `seed ${seed}: two graces for one seat in one turn`);
        for (const g of gs) {
          assert.ok(!turnEvents.some((e) => e.type === 'toll_paid' && e.seat === g.seat && e.set === g.set), `seed ${seed}: toll beside grace`);
        }
        turnEvents = [];
      }
      s = r.state;
    }
  }
  assert.ok(total > 0, 'no grace events at all across 150 matches');
  assert.ok(sparedPass > 0, 'the pass path was never exercised');
});
