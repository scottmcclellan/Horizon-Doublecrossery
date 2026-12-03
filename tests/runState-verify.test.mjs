import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, matchResult as playResult } from '../scripts/core/matchController.ts';
import {
  generateRunMap, firstRunMap, createRun, runNext, chooseStop, matchResult, buyPowerUp, takePowerUp, leaveStop, matchSetup, mulberry32, stopOffers,
  POWER_UPS, GEM_REWARDS, FIRST_RUN_STOPS, BOSS_RESTRICTIONS,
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
      gemExpect += GEM_REWARDS.matchWin + siege * GEM_REWARDS.siegeWin + (nx.boardIndex === 8 ? GEM_REWARDS.boss : 0);
      s = matchResult(s, { won: winAll || rng() < 0.7, siegeWins: siege, goldEarned: Math.floor(rng() * 10) });
      if (s.status === 'lost') return { s, gemExpect: null };
    } else if (nx.kind === 'fork') {
      s = chooseStop(s, nx.options[Math.floor(rng() * nx.options.length)].id);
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

test('same seed same map; maps differ; odd seeds', () => {
  for (let i = 0; i < 100; i++) assert.deepEqual(generateRunMap(i), generateRunMap(i));
  assert.equal(new Set(Array.from({ length: 100 }, (_, i) => JSON.stringify(generateRunMap(i)))).size > 5, true);
  assert.deepEqual(generateRunMap(-1), generateRunMap(-1));
  assert.doesNotThrow(() => generateRunMap(1.5));
});

test('map structure over 300 seeds', () => {
  const pos = FIRST_RUN_STOPS.filter((n) => n.type === 'shop' || n.type === 'powerup').map((n) => n.boardIndex);
  for (let seed = 0; seed < 300; seed++) {
    const m = generateRunMap(seed);
    assert.equal(m.layers.length, 8);
    const ids = new Set();
    m.layers.forEach((l, i) => {
      assert.equal(l.match.boardIndex, i + 1);
      assert.equal(l.match.kind, i === 7 ? 'boss' : 'match');
      ids.add(l.match.id);
      assert.equal(l.stops.length, pos.includes(i + 1) ? 2 : 0);
      for (const st of l.stops) { assert.equal(st.boardIndex, i + 1); ids.add(st.id); }
      if (l.stops.length) assert.notEqual(l.stops[0].kind, l.stops[1].kind);
    });
    assert.equal(ids.size, 8 + pos.length * 2);
    assert.equal(m.bossRestrictionIds.length, 1);
    assert.ok(BOSS_RESTRICTIONS.some((r) => r.id === m.bossRestrictionIds[0]));
  }
});

test('first-run map equals FIRST_RUN_STOPS sequence', () => {
  const m = firstRunMap();
  const seq = [];
  for (const l of m.layers) { seq.push(l.match.kind === 'boss' ? 'boss' : 'match'); for (const st of l.stops) seq.push(st.kind); assert.ok(l.stops.length <= 1); }
  assert.deepEqual(seq, FIRST_RUN_STOPS.map((n) => n.type));
  const bids = m.layers.flatMap((l) => [l.match, ...l.stops]).map((n) => n.boardIndex);
  assert.deepEqual(bids, FIRST_RUN_STOPS.map((n) => n.boardIndex));
  assert.deepEqual(createRun(5, { firstRun: true }).map, m);
});

test('300 seeds all won: ends won, gems equal data-implied sum', () => {
  for (let seed = 0; seed < 300; seed++) {
    const { s, gemExpect } = drive(seed, true);
    assert.equal(s.status, 'won', `seed ${seed}`);
    assert.equal(s.gems, gemExpect);
    assert.deepEqual(runNext(s), { kind: 'end', won: true });
    assert.equal(s.history.filter((h) => h.type === 'match').length, 8);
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
    for (const f of [() => matchResult(s, { won: true }), () => matchResult(s, { won: false }), () => chooseStop(s, 's2a'), () => buyPowerUp(s, id), () => takePowerUp(s, id), () => leaveStop(s), () => matchSetup(s)])
      assert.throws(f);
  }
});

test('illegal calls throw; frozen inputs never mutated', () => {
  const s0 = freeze(createRun(9));
  const id = POWER_UPS[0].id;
  assert.throws(() => chooseStop(s0, 's2a'));
  assert.throws(() => leaveStop(s0));
  assert.throws(() => buyPowerUp(s0, id));
  assert.throws(() => takePowerUp(s0, id));
  let s = freeze(matchResult(s0, { won: true }));
  assert.equal(s.position.phase, 'match');
  s = freeze(matchResult(s, { won: true, goldEarned: 100, siegeWins: 2 }));
  assert.equal(s.position.phase, 'fork');
  assert.throws(() => matchResult(s, { won: true }));
  assert.throws(() => matchSetup(s));
  assert.throws(() => leaveStop(s));
  const opts = runNext(s).options;
  assert.throws(() => chooseStop(s, 'zzz'));
  const other = generateRunMap(9).layers.find((l, i) => i > 1 && l.stops.length).stops[0].id;
  assert.throws(() => chooseStop(s, other), 'other-fork id');
  assert.throws(() => chooseStop(s, 'm3'));
  const shop = opts.find((o) => o.kind === 'shop'), pu = opts.find((o) => o.kind === 'powerup');
  const sh = freeze(chooseStop(s, shop.id));
  assert.throws(() => takePowerUp(sh, id));
  assert.throws(() => chooseStop(sh, shop.id));
  assert.throws(() => matchResult(sh, { won: true }));
  assert.throws(() => matchSetup(sh));
  assert.throws(() => buyPowerUp(sh, 'nope'));
  const buy = stopOffers(sh).entries.find((e) => e.kind === 'powerup' && e.price <= sh.gold);
  assert.ok(buy, 'shop offers an affordable power-up');
  assert.throws(() => buyPowerUp(sh, POWER_UPS.find((p) => !stopOffers(sh).entries.some((e) => e.id === p.id)).id), /not in this shop's offer/);
  const b1 = freeze(buyPowerUp(sh, buy.id));
  assert.equal(b1.gold, sh.gold - buy.price);
  assert.throws(() => buyPowerUp(b1, buy.id));
  const poor = freeze(chooseStop(freeze(matchResult(freeze(matchResult(createRun(9), { won: true })), { won: true })), shop.id));
  assert.equal(poor.gold, 0);
  assert.throws(() => buyPowerUp(poor, stopOffers(poor).entries.find((e) => e.kind === 'powerup').id));
  const pp = freeze(chooseStop(s, pu.id));
  assert.throws(() => buyPowerUp(pp, id));
  const offer = stopOffers(pp).entries.map((e) => e.id);
  const t1 = freeze(takePowerUp(pp, offer[0]));
  assert.throws(() => takePowerUp(t1, offer[1]));
  assert.throws(() => takePowerUp(t1, offer[0]));
  assert.throws(() => takePowerUp(pp, POWER_UPS.find((p) => !offer.includes(p.id)).id), /not in this stop's offer/);
  assert.throws(() => takePowerUp(pp, 'nope'));
  const nl = freeze(leaveStop(t1));
  assert.equal(nl.position.phase, 'match');
  assert.throws(() => leaveStop(nl));
  assert.throws(() => takePowerUp(nl, id));
});

test('gold edge cases', () => {
  let s = matchResult(matchResult(createRun(9), { won: true }), { won: true, goldEarned: 6 });
  const shop = runNext(s).options.find((o) => o.kind === 'shop');
  s = chooseStop(s, shop.id);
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

test('matchSetup for all 8 boards with power-ups and boss restriction; matches play to the end', () => {
  for (let seed = 0; seed < 12; seed++) {
    let s = createRun(seed);
    s.ownedPowerUpIds = ['fat-purse', 'free-ogre', 'second-wind'].slice(0, 1 + (seed % 3));
    const rng = mulberry32(seed + 99);
    for (let b = 1; b <= 8; b++) {
      while (runNext(s).kind !== 'match') { const nx = runNext(s); s = nx.kind === 'fork' ? chooseStop(s, nx.options[0].id) : leaveStop(s); }
      const set = matchSetup(s);
      const withH = matchSetup({ ...s, map: { ...s.map, bossRestrictionIds: ['heavy-tolls'] } });
      if (b === 8) {
        const plain = matchSetup({ ...s, map: { ...s.map, bossRestrictionIds: [] } });
        assert.notDeepEqual(set.config, plain.config, 'boss restriction applied: ' + s.map.bossRestrictionIds[0]);
      } else assert.deepEqual(set.config, withH.config);
      const m = createMatch({ seed: seed * 10 + b, players: set.players, personas: set.personas, config: set.config });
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
      if (s.status === 'won') break;
    }
    assert.equal(s.status, 'won');
  }
});

test('JSON round trip mid-run; source purity', () => {
  let s = rt(matchResult(createRun(4), { won: true }));
  s = rt(matchResult(s, { won: true }));
  s = rt(chooseStop(s, runNext(s).options[1].id));
  assert.ok(['shop', 'powerup'].includes(runNext(s).kind));
  assert.deepEqual(rt(s), s);
  const src = readFileSync(new URL('../scripts/core/runData.ts', import.meta.url), 'utf8');
  assert.ok(!/Math\.random|\bDate\b|meta\/worlds/.test(src));
});
