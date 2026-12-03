import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../scripts/core/rules.ts';
import {
  generateRunMap, firstRunMap, createRun, runNext, chooseStop, matchResult, buyPowerUp, takePowerUp, leaveStop, matchSetup, stopOffers,
  BOSS_RESTRICTIONS, GEM_REWARDS, POWER_UPS, RUN_BOARD_COUNT, FIRST_RUN_STOPS,
} from '../scripts/core/runData.ts';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) deepFreeze(o[k]); }
  return o;
}

// Advances through forks (first option) and stops until a match is next.
function toMatch(s) {
  for (let i = 0; i < 10 && s.status === 'playing'; i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') return s;
    if (nx.kind === 'fork') s = chooseStop(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  return s;
}

test('same seed gives a deep-equal map, seeds differ', () => {
  assert.deepEqual(generateRunMap(42), generateRunMap(42));
  const set = new Set();
  for (let i = 0; i < 50; i++) set.add(JSON.stringify(generateRunMap(i)));
  assert.ok(set.size >= 2);
});

test('500 maps: boards in order, every fork option routable, valid boss restriction', () => {
  for (let seed = 0; seed < 500; seed++) {
    const m = generateRunMap(seed);
    assert.equal(m.layers.length, RUN_BOARD_COUNT);
    m.layers.forEach((l, i) => assert.equal(l.match.boardIndex, i + 1));
    assert.equal(m.layers[7].match.kind, 'boss');
    assert.equal(m.bossRestrictionIds.length, 1);
    assert.ok(BOSS_RESTRICTIONS.some((r) => r.id === m.bossRestrictionIds[0]));
    const kinds = new Set();
    for (const l of m.layers) {
      if (l.stops.length === 2) assert.notEqual(l.stops[0].kind, l.stops[1].kind);
      for (const st of l.stops) {
        kinds.add(st.kind);
        // route: reach this layer's match, win it, pick this option, leave, and play on to the boss
        let s = createRun(seed);
        while (s.position.layer < l.match.boardIndex) s = toMatch(matchResult(s, { won: true }));
        s = matchResult(s, { won: true });
        if (s.position.phase === 'fork') s = chooseStop(s, st.id);
        assert.equal(runNext(s).nodeId, st.id);
        s = leaveStop(s);
        while (s.status === 'playing') s = toMatch(matchResult(toMatch(s), { won: true }));
        assert.equal(s.status, 'won');
      }
    }
    assert.ok(kinds.has('shop') && kinds.has('powerup'));
  }
});

test('first-run map follows the listed stops', () => {
  const m = firstRunMap();
  const listed = FIRST_RUN_STOPS.filter((n) => n.type === 'shop' || n.type === 'powerup').map((n) => [n.boardIndex, n.type]);
  const got = m.layers.flatMap((l) => l.stops.map((n) => [n.boardIndex, n.kind]));
  assert.deepEqual(got, listed);
  assert.ok(m.layers.every((l) => l.stops.length <= 1));
});

test('full won run reaches won with the expected gems', () => {
  let s = createRun(7);
  let wins = 0;
  while (s.status === 'playing') {
    s = toMatch(s);
    s = matchResult(s, { won: true, siegeWins: wins === 4 ? 2 : 0, goldEarned: 5 });
    wins++;
  }
  assert.equal(s.status, 'won');
  assert.equal(wins, 8);
  assert.equal(s.gems, 8 * GEM_REWARDS.matchWin + 2 * GEM_REWARDS.siegeWin + GEM_REWARDS.boss);
  assert.equal(s.gold, 40);
  assert.deepEqual(runNext(s), { kind: 'end', won: true });
});

test('a loss at boards 1, 4 and 8 ends the run and later transitions throw', () => {
  for (const board of [1, 4, 8]) {
    let s = createRun(3);
    while (s.boardIndex < board) s = matchResult(toMatch(s), { won: true });
    s = matchResult(toMatch(s), { won: false });
    assert.equal(s.status, 'lost');
    assert.deepEqual(runNext(s), { kind: 'end', won: false });
    assert.throws(() => matchResult(s, { won: true }), /over/);
    assert.throws(() => leaveStop(s), /over/);
    assert.throws(() => matchSetup(s), /over/);
  }
});

test('shop buying: unaffordable, owned, unknown and wrong phase are rejected', () => {
  let s = createRun(1, { firstRun: true });
  assert.throws(() => buyPowerUp(s, 'fat-purse'), /not at a shop/);
  s = matchResult(s, { won: true, goldEarned: 7 });
  s = matchResult(s, { won: true, goldEarned: 0 });
  assert.deepEqual(runNext(s), { kind: 'powerup', nodeId: 's2a' });
  const offer = stopOffers(s).entries.map((e) => e.id);
  s = takePowerUp(s, offer[0]);
  assert.throws(() => takePowerUp(s, offer[1]), /no picks/);
  s = leaveStop(s);
  while (runNext(s).kind !== 'shop') s = runNext(s).kind === 'match' ? matchResult(s, { won: true }) : leaveStop(s);
  assert.equal(s.gold, 7);
  const dear = stopOffers(s).entries.find((p) => p.kind === 'powerup' && !p.owned);
  assert.throws(() => buyPowerUp({ ...s, gold: dear.price - 1 }, dear.id), /costs/);
  assert.throws(() => buyPowerUp(s, 'nope'), /unknown/);
  assert.throws(() => chooseStop(s, 'x'), /not at a fork/);
  const cheap = stopOffers(s).entries.find((p) => p.kind === 'powerup' && p.price <= s.gold);
  const bought = buyPowerUp(s, cheap.id);
  assert.equal(bought.gold, 7 - POWER_UPS.find((p) => p.id === cheap.id).price);
  assert.throws(() => buyPowerUp(bought, cheap.id), /already owned/);
});

test('transitions do not mutate their input', () => {
  let s = createRun(9, { ownedItemIds: ['deep-pockets'] });
  const check = (fn) => { const f = deepFreeze(structuredClone(s)); const out = fn(f); assert.notEqual(out, f); return out; };
  runNext(deepFreeze(structuredClone(s)));
  matchSetup(deepFreeze(structuredClone(s)));
  s = check((f) => matchResult(f, { won: true, goldEarned: 30 }));
  while (runNext(s).kind !== 'shop') {
    const k = runNext(s).kind;
    if (k === 'fork') s = check((f) => chooseStop(f, runNext(f).options[0].id));
    else if (k === 'match') s = check((f) => matchResult(f, { won: true, goldEarned: 30 }));
    else s = check((f) => leaveStop(f));
  }
  s = check((f) => buyPowerUp(f, stopOffers(f).entries.find((e) => e.kind === 'powerup' && e.price <= f.gold).id));
  s = check((f) => leaveStop(f));
  const lost = check((f) => matchResult(f, { won: false }));
  assert.equal(lost.status, 'lost');
});

test('matchSetup builds a game for each of the 8 boards', () => {
  let s = createRun(5, { ownedItemIds: ['deep-pockets'] });
  s = { ...s, ownedPowerUpIds: ['fat-purse'] };
  for (let b = 1; b <= 8; b++) {
    s = toMatch(s);
    assert.equal(s.boardIndex, b);
    const { players, personas, config } = matchSetup(s);
    const ps = Array.from({ length: players }, (_, k) => ({ id: 'p' + k, name: 'P' + k, isAi: k > 0, ...(personas[k] ? { persona: personas[k] } : {}) }));
    const g = createGame({ seed: 11, players: ps, config });
    assert.equal(g.players.length, players);
    s = matchResult(s, { won: true });
  }
  assert.equal(s.status, 'won');
});
