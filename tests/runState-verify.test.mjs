import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, matchResult as playResult } from '../scripts/core/matchController.ts';
import {
  createRun, runNext, chooseNode, matchResult, buyPowerUp, takePowerUp, leaveStop, matchSetup, mulberry32, stopOffers, runNode, runMap, matchSkills,
  POWER_UPS, GEM_REWARDS, BOSS_RESTRICTIONS, STOP_AFTER_BOARDS, stopAfterBoard,
} from '../scripts/core/runData.ts';

const freeze = (o) => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(freeze); } return o; };
const rt = (s) => JSON.parse(JSON.stringify(s));

// random-legal-choice driver
function drive(seed, winAll, json = false) {
  const rng = mulberry32(seed * 7 + 1);
  let s = createRun(seed);
  let gemExpect = 0, steps = 0;
  while (s.status === 'playing' && steps++ < 200) {
    if (json) s = rt(s);
    const nx = runNext(s);
    if (nx.kind === 'match') {
      const siege = Math.floor(rng() * 3);
      gemExpect += GEM_REWARDS.matchWin + siege * GEM_REWARDS.siegeWin + (runNode(s).boss ? GEM_REWARDS.boss : 0);
      s = matchResult(s, { won: winAll || rng() < 0.7, siegeWins: siege, goldEarned: Math.floor(rng() * 10) });
      if (s.status === 'lost') return { s, gemExpect: null };
    } else if (nx.kind === 'choose') {
      s = chooseNode(s, nx.options[Math.floor(rng() * nx.options.length)].id);
    } else if (nx.kind === 'shop') {
      const aff = stopOffers(s).entries.filter((p) => p.kind === 'powerup' && !p.owned && p.price <= s.gold);
      if (aff.length && rng() < 0.7) { const g0 = s.gold; s = buyPowerUp(s, aff[Math.floor(rng() * aff.length)].id); assert.ok(s.gold >= 0 && s.gold < g0); }
      s = leaveStop(s);
    } else if (nx.kind === 'powerup') {
      if (rng() < 0.8) { s = takePowerUp(s, stopOffers(s).entries[0].id); }
      s = leaveStop(s);
    } else assert.fail('end while playing');
  }
  return { s, gemExpect };
}

test('runMap is deterministic from (mapId, seed); odd seeds do not throw', () => {
  for (let i = 0; i < 100; i++) assert.deepEqual(runMap(createRun(i)), runMap(createRun(i)));
  assert.equal(new Set(Array.from({ length: 100 }, (_, i) => JSON.stringify(runMap(createRun(i))))).size > 5, true);
  assert.deepEqual(runMap(createRun(-1)), runMap(createRun(-1)));
  assert.doesNotThrow(() => createRun(1.5));
});

test('stop cadence over 300 seeds: stops only after boards 2 and 4, never after the boss, kinds differ', () => {
  for (let seed = 0; seed < 300; seed++) {
    const { s } = drive(seed, true);
    const stops = s.history.filter((h) => h.type === 'stop');
    assert.deepEqual(stops.map((h) => h.boardIndex), [...STOP_AFTER_BOARDS]);
    assert.deepEqual(stops.map((h) => h.ref), STOP_AFTER_BOARDS.map((b) => stopAfterBoard(seed, b).id));
    assert.notEqual(stopAfterBoard(seed, 2).kind, stopAfterBoard(seed, 4).kind);
  }
});

test('300 seeds all won: ends won, gems equal data-implied sum, 5 or 6 boards', () => {
  for (let seed = 0; seed < 300; seed++) {
    const { s, gemExpect } = drive(seed, true);
    assert.equal(s.status, 'won', `seed ${seed}`);
    assert.equal(s.gems, gemExpect);
    assert.deepEqual(runNext(s), { kind: 'end', won: true });
    const n = s.history.filter((h) => h.type === 'match').length;
    assert.ok(n === 5 || n === 6, `boards ${n}`);
    assert.equal(n, s.visited.length);
    assert.ok(runNode(s).boss);
    assert.ok(s.gold >= 0);
  }
});

test('300 seeds with losses and JSON round trip every step', () => {
  let lost = 0;
  for (let seed = 0; seed < 300; seed++) {
    const a = drive(seed, false, false), b = drive(seed, false, true);
    assert.deepEqual(a.s, b.s);
    if (a.s.status === 'lost') { lost++; assert.deepEqual(runNext(a.s), { kind: 'end', won: false }); }
  }
  assert.ok(lost > 50);
});

test('terminal states: every transition throws after loss and after win', () => {
  for (const won of [false, true]) {
    let s = createRun(3);
    if (!won) s = matchResult(s, { won: false });
    else s = drive(3, true).s;
    assert.equal(s.status, won ? 'won' : 'lost');
    const id = POWER_UPS[0].id;
    for (const f of [() => matchResult(s, { won: true }), () => matchResult(s, { won: false }), () => chooseNode(s, 'n2a'), () => buyPowerUp(s, id), () => takePowerUp(s, id), () => leaveStop(s), () => matchSetup(s)])
      assert.throws(f);
  }
});

test('illegal calls throw; frozen inputs never mutated', () => {
  const s0 = freeze(createRun(9));
  const id = POWER_UPS[0].id;
  assert.throws(() => chooseNode(s0, 'n2a'));
  assert.throws(() => leaveStop(s0));
  assert.throws(() => buyPowerUp(s0, id));
  assert.throws(() => takePowerUp(s0, id));
  let s = freeze(matchResult(s0, { won: true }));
  assert.equal(s.position.phase, 'choose');
  assert.throws(() => matchResult(s, { won: true }));
  assert.throws(() => matchSetup(s));
  assert.throws(() => leaveStop(s));
  assert.throws(() => chooseNode(s, 'zzz'));
  assert.throws(() => chooseNode(s, 'n1'));
  assert.throws(() => chooseNode(s, 'n6'));
  s = freeze(chooseNode(s, runNext(s).options[0].id));
  assert.equal(s.position.phase, 'match');
  s = freeze(matchResult(s, { won: true, goldEarned: 100, siegeWins: 2 }));
  assert.equal(s.position.phase, 'stop');
  assert.equal(s.gold, 100);
  assert.throws(() => matchResult(s, { won: true }));
  assert.throws(() => matchSetup(s));
  assert.throws(() => chooseNode(s, 'n3a'));
  const kind = runNext(s).kind;
  const wrong = kind === 'shop' ? takePowerUp : buyPowerUp;
  assert.throws(() => wrong(s, id));
  assert.throws(() => buyPowerUp(s, 'nope'));
  const offer = stopOffers(s).entries.map((e) => e.id);
  assert.throws(() => (kind === 'shop' ? buyPowerUp : takePowerUp)(s, POWER_UPS.find((p) => !offer.includes(p.id)).id), /not in this (shop's|stop's) offer/);
  if (kind === 'powerup') {
    const t1 = freeze(takePowerUp(s, offer[0]));
    assert.throws(() => takePowerUp(t1, offer[1]));
    assert.throws(() => takePowerUp(t1, offer[0]));
    s = t1;
  } else {
    const buy = stopOffers(s).entries.find((e) => e.kind === 'powerup' && e.price <= s.gold);
    assert.ok(buy, 'shop offers an affordable power-up at 100 gold');
    const b1 = freeze(buyPowerUp(s, buy.id));
    assert.equal(b1.gold, s.gold - buy.price);
    assert.throws(() => buyPowerUp(b1, buy.id));
    s = b1;
  }
  const nl = freeze(leaveStop(s));
  assert.equal(nl.position.phase, 'choose');
  assert.throws(() => leaveStop(nl));
  assert.throws(() => takePowerUp(nl, id));
  assert.throws(() => buyPowerUp(nl, id));
});

test('gold edge cases', () => {
  let s = matchResult(createRun(9), { won: true });
  s = chooseNode(s, runNext(s).options[0].id);
  s = matchResult(s, { won: true, goldEarned: 6 });
  while (runNext(s).kind !== 'shop') s = runNext(s).kind === 'match' ? matchResult(s, { won: true }) : runNext(s).kind === 'choose' ? chooseNode(s, runNext(s).options[0].id) : leaveStop(s);
  const first = stopOffers(s).entries.find((e) => e.kind === 'powerup');
  s = { ...s, gold: first.price };
  s = buyPowerUp(s, first.id);
  assert.equal(s.gold, 0);
  assert.throws(() => buyPowerUp(s, stopOffers(s).entries.find((e) => e.kind === 'powerup' && !e.owned).id));
  const n = matchResult(createRun(1), { won: true, goldEarned: -5, siegeWins: -3 });
  assert.equal(n.gold, 0); assert.equal(n.gems, GEM_REWARDS.matchWin);
  const nan = matchResult(createRun(1), { won: true, goldEarned: NaN });
  assert.ok(Number.isFinite(nan.gold), 'NaN goldEarned poisons gold');
  const nan2 = matchResult(createRun(1), { won: true, siegeWins: NaN });
  assert.ok(Number.isFinite(nan2.gems), 'NaN siegeWins poisons gems');
});

test('matchSetup for every node of a run with power-ups; matches play to the end with the node skills', () => {
  for (let seed = 0; seed < 12; seed++) {
    let s = createRun(seed);
    s.ownedPowerUpIds = ['fat-purse', 'free-ogre', 'second-wind'].slice(0, 1 + (seed % 3));
    const rng = mulberry32(seed + 99);
    let b = 0;
    while (s.status === 'playing') {
      b++;
      while (runNext(s).kind !== 'match') { const nx = runNext(s); s = nx.kind === 'choose' ? chooseNode(s, nx.options[(b + seed) % nx.options.length].id) : leaveStop(s); }
      const set = matchSetup(s);
      if (runNode(s).boss) {
        const plain = matchSetup({ ...s, seed: s.seed }, 0);
        assert.deepEqual(set, plain);
      }
      const m = createMatch({ seed: seed * 10 + b, players: set.players, personas: set.personas, skills: set.skills, config: set.config });
      assert.deepEqual(m.skills ?? {}, matchSkills(s));
      let n = 0;
      while (whoActs(m) && n++ < 20000) {
        if (whoActs(m).human) {
          const o = humanOptions(m); assert.ok(o.length);
          const x = o[Math.floor(rng() * o.length)];
          const r = applyHuman(m, x.type === 'bribe' ? { type: 'bribe', amount: x.min } : x);
          assert.ok(r.ok, JSON.stringify(x));
        } else stepAi(m);
      }
      assert.ok(playResult(m), `board ${b} seed ${seed} ended in ${n}`);
      s = matchResult(s, { won: true });
    }
    assert.equal(s.status, 'won');
  }
});

test('JSON round trip mid-run; source purity', () => {
  let s = rt(matchResult(createRun(4), { won: true }));
  s = rt(chooseNode(s, runNext(s).options[1].id));
  s = rt(matchResult(s, { won: true }));
  assert.ok(['shop', 'powerup'].includes(runNext(s).kind));
  assert.deepEqual(rt(s), s);
  const src = readFileSync(new URL('../scripts/core/runData.ts', import.meta.url), 'utf8');
  assert.ok(!/Math\.random|\bDate\b|meta\/worlds/.test(src));
});
