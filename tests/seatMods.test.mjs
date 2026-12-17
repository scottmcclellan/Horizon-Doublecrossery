import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createGame, applyIntent, legalIntents, siegeOptions } from '../scripts/core/rules.ts';
import { adjacentSets } from '../scripts/core/deal.ts';
import { GAME_DATA, DEFAULTS } from '../scripts/core/data.ts';
import { runConfig, ladderConfig, POWER_UPS, PERMANENT_ITEMS } from '../scripts/core/runData.ts';

const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: i >= 1 }));
const C = GAME_DATA.castle.price;
const other = (seat) => (seat === 0 ? 1 : 0);

/** A 2-seat main-phase game on a plain board; seat 0 gets `mods`, seat 1 never does. */
function game(mods, extra = {}) {
  const s = createGame({ seed: 3, players: mk(2), config: { layaway: false, castles: true, siege: true, sideCards: 'none', ...extra } });
  if (mods) s.config.seatMods = { 0: mods };
  return s;
}
/** Make `seat` roll onto `tile` next (two scripted dice that are not doubles). */
function prep(s, seat, tile, dice = [1, 2]) {
  const L = s.spaces.length;
  s.turn = seat; s.step = 'await_action'; s.prompt = null; s.attacked = false;
  s.config.scripted = true; s.diceQueue = [...dice];
  s.players[seat].pos = (((tile - dice[0] - dice[1]) % L) + L) % L;
  return s;
}
const roll = (s, seat) => { const r = applyIntent(s, seat, { type: 'roll' }); assert.ok(r.ok, r.reason); return r; };
const ev = (r, type) => r.events.find((e) => e.type === type);
const triple = (s) => {
  const g = Object.keys(GAME_DATA.sets).find((k) => GAME_DATA.sets[k].size === 3 && s.spaces.some((c) => c.g === k));
  return { g, tiles: s.spaces.map((c, i) => (c.g === g ? i : -1)).filter((i) => i >= 0) };
};
/** `seat` owns a triple and lands on its three tiles in turn; returns the prompt price (guard or castle) each time. */
function buildPrices(seat, mods, castle) {
  let s = game(mods);
  const { g, tiles } = triple(s);
  s.owners[g] = seat;
  const prices = [];
  for (const t of tiles) {
    prep(s, seat, t);
    const r = roll(s, seat);
    const pr = r.state.prompt;
    assert.equal(pr.kind, 'reinforce');
    prices.push(castle ? pr.castlePrice : pr.price);
    const b = r.state.players[seat].coins;
    const r2 = applyIntent(r.state, seat, castle ? { type: 'reinforce', castle: true } : { type: 'reinforce' });
    assert.ok(r2.ok);
    assert.equal(b - r2.state.players[seat].coins, prices.at(-1), 'the coins paid equal the prompt price');
    s = r2.state;
  }
  return { prices, used: s.seatUsed };
}

test('seatMods absent: config and state carry no trace', () => {
  const s = createGame({ seed: 3, players: mk(3) });
  assert.equal('seatMods' in s.config, false);
  assert.equal('seatUsed' in s, false);
  assert.equal(DEFAULTS.seatMods, undefined);
});

test('startCoins: only the modded player starts richer; input index is re-keyed to the shuffled seat', () => {
  for (const seed of [1, 2, 3, 4, 5]) {
    const s = createGame({ seed, players: mk(3), config: { seatMods: { 1: { startCoins: 3 } } } });
    const me = s.players.find((p) => p.id === 'p1');
    assert.equal(me.coins, DEFAULTS.start + 3);
    for (const p of s.players) if (p !== me) assert.equal(p.coins, DEFAULTS.start);
    assert.deepEqual(s.config.seatMods, { [me.seat]: { startCoins: 3 } });
  }
});

test('housePriceDelta and freeOgres: price drops for seat 0 only, free ones count down then the normal price', () => {
  const H = DEFAULTS.housePrice;
  const mine = buildPrices(0, { housePriceDelta: -1, freeOgres: 2 });
  assert.deepEqual(mine.prices, [0, 0, H - 1]);
  assert.equal(mine.used[0].ogres, 2);
  const theirs = buildPrices(1, { housePriceDelta: -1, freeOgres: 2 });
  assert.deepEqual(theirs.prices, [H, H, H]);
  assert.equal(theirs.used, undefined);
  // The price never goes below zero, and a price already zero does not burn a free ogre.
  const floor = buildPrices(0, { housePriceDelta: -99, freeOgres: 1 });
  assert.deepEqual(floor.prices, [0, 0, 0]);
  assert.equal(floor.used, undefined);
});

test('castlePriceDelta and freeCastles: castle price drops for seat 0 only, free ones count down', () => {
  const mine = buildPrices(0, { castlePriceDelta: -1, freeCastles: 1 }, true);
  assert.deepEqual(mine.prices, [0, C - 1, C - 1]);
  assert.equal(mine.used[0].castles, 1);
  const theirs = buildPrices(1, { castlePriceDelta: -1, freeCastles: 1 }, true);
  assert.deepEqual(theirs.prices, [C, C, C]);
  assert.equal(theirs.used, undefined);
});

/** Two adjacent sets: `att` owns `from` with one guard on it, `def` owns `to`; the attacker rolls `dice` in the siege. */
function siegeGame(mods, att, dice) {
  const s = game(mods);
  let pair = null;
  for (const g of new Set(s.spaces.map((c) => c.g).filter(Boolean))) {
    const h = adjacentSets(s.spaces, g)[0];
    if (h) { pair = [g, h]; break; }
  }
  const [from, to] = pair;
  const def = other(att);
  s.owners[from] = att; s.owners[to] = def;
  s.reinforced = [s.spaces.findIndex((c) => c.g === from)];
  s.stats.lost[to] = { from: att, by: def };
  s.turn = att; s.step = 'await_action'; s.config.scripted = true; s.diceQueue = [...dice];
  assert.ok(siegeOptions(s, att).some((o) => o.from === from && o.to === to));
  return { s, from, to, def };
}

test('siegeFeeDelta: seat 0 pays one less, seat 1 pays the table fee (fee goes to the defender on a hold)', () => {
  const F = DEFAULTS.siegeFee;
  for (const [att, expect] of [[0, F - 1], [1, F]]) {
    const { s, from, to } = siegeGame({ siegeFeeDelta: -1 }, att, [1, 6]);
    const before = s.players[att].coins;
    const r = applyIntent(s, att, { type: 'siege', from, to });
    assert.ok(r.ok, r.reason);
    assert.equal(ev(r, 'siege').fee, expect);
    assert.equal(before - r.state.players[att].coins, expect);
  }
  const { s, from, to } = siegeGame({ siegeFeeDelta: -99 }, 0, [1, 6]);
  assert.equal(ev(applyIntent(s, 0, { type: 'siege', from, to }), 'siege').fee, 0, 'fee floors at zero');
});

test('revengeBonus: only the modded seat gets the extra when it takes back a set', () => {
  for (const [att, bonus] of [[0, DEFAULTS.revengeBonus + 2], [1, DEFAULTS.revengeBonus]]) {
    const { s, from, to } = siegeGame({ revengeBonus: 2 }, att, [6, 1]);
    const r = applyIntent(s, att, { type: 'siege', from, to });
    assert.ok(r.ok, r.reason);
    const e = ev(r, 'siege');
    assert.equal(e.revenge, true);
    assert.equal(e.revengeBonus, bonus);
  }
});

test('moveCostDelta: the stay fee drops for seat 0 only', () => {
  const M = DEFAULTS.moveCost;
  for (const [seat, expect] of [[0, M - 1], [1, M]]) {
    const s = game({ moveCostDelta: -1 });
    s.spaces[6] = { t: 'move', dir: 1, k: 0 };
    prep(s, seat, 6);
    const r = roll(s, seat);
    assert.equal(r.state.prompt.kind, 'move_choice');
    assert.equal(r.state.prompt.cost, expect);
    const before = r.state.players[seat].coins;
    const r2 = applyIntent(r.state, seat, { type: 'move_choice', move: false });
    assert.equal(before - r2.state.players[seat].coins, expect);
  }
});

test('tollBonus: tolls collected by seat 0 are higher, tolls collected by seat 1 are not', () => {
  for (const [payer, expectExtra] of [[1, 2], [0, 0]]) {
    const s = game({ tollBonus: 2 });
    const { g, tiles } = triple(s);
    const collector = other(payer);
    s.owners[g] = collector;
    prep(s, payer, tiles[0]);
    const r = roll(s, payer);
    const e = ev(r, 'toll_paid');
    assert.equal(e.amount, GAME_DATA.defaults.rent3 + expectExtra);
    assert.equal(e.paid, e.amount);
  }
});

test('tributeBonus: tribute cards pay seat 0 more per rival, seat 1 the table amount', () => {
  for (const [seat, expect] of [[0, DEFAULTS.tribute + 3], [1, DEFAULTS.tribute]]) {
    const s = game({ tributeBonus: 3 });
    s.spaces[6] = { t: 'tribute', k: 0 };
    prep(s, seat, 6);
    const r = roll(s, seat);
    const e = ev(r, 'tribute');
    assert.equal(e.each, expect);
    assert.equal(r.state.players[seat].coins, DEFAULTS.start + expect);
  }
});

test('thiefStealBonus: a thief space steals more for seat 0 only', () => {
  for (const [seat, expect] of [[0, GAME_DATA.thief.steal + 1], [1, GAME_DATA.thief.steal]]) {
    const s = game({ thiefStealBonus: 1 });
    s.spaces[6] = { t: 'thief', k: 0 };
    prep(s, seat, 6);
    const r = roll(s, seat);
    assert.equal(r.state.prompt.steal, expect);
    const r2 = applyIntent(r.state, seat, { type: 'thief', target: other(seat) });
    assert.equal(ev(r2, 'thief').paid, expect);
  }
});

test('thiefCards: seat 0 gets a thief prompt on its first rival-owned landing only; seat 1 never does', () => {
  // Seat 0 lands on a rival set: toll, then a thief prompt, usable once.
  const s = game({ thiefCards: 1 });
  const { g, tiles } = triple(s);
  s.owners[g] = 1;
  prep(s, 0, tiles[0]);
  const r = roll(s, 0);
  assert.ok(ev(r, 'toll_paid'));
  assert.equal(r.state.prompt.kind, 'thief');
  assert.deepEqual(r.state.prompt.targets.map((t) => t.seat), [1]);
  const before = r.state.players[0].coins;
  const r2 = applyIntent(r.state, 0, { type: 'thief', target: 1 });
  assert.ok(r2.ok);
  assert.equal(r2.state.players[0].coins - before, GAME_DATA.thief.steal);
  assert.equal(r2.state.seatUsed[0].thief, 1);
  // The card is spent: the next rival landing is a plain toll.
  const t = r2.state;
  prep(t, 0, tiles[1]);
  const r3 = roll(t, 0);
  assert.ok(ev(r3, 'toll_paid'));
  assert.equal(r3.state.prompt, null);
  // Seat 1 has no card: landing on seat 0's set is a plain toll.
  const u = game({ thiefCards: 1 });
  u.owners[g] = 0;
  prep(u, 1, tiles[0]);
  const r4 = roll(u, 1);
  assert.ok(ev(r4, 'toll_paid'));
  assert.equal(r4.state.prompt, null);
  assert.equal(r4.state.seatUsed, undefined);
});

test('runConfig: stacks effects, keeps table switches in config, mods go to the person only', () => {
  const setup = runConfig(6, ['cheap-ogres', 'cheap-ogres', 'free-ogre', 'toll-collector'], ['ogre-discount', 'deep-pockets', 'deep-pockets', 'thief-bounty'], 0);
  const base = ladderConfig(6);
  assert.equal(setup.players, base.players);
  assert.deepEqual(setup.personas, base.personas);
  assert.deepEqual(setup.config.seatMods, { 0: { housePriceDelta: -3, freeOgres: 1, tollBonus: 1, startCoins: 2, thiefStealBonus: 1 } });
  assert.equal(setup.config.swingAcross, true, 'a table switch stays in config (swing across is on from the base rules since Wide Roads was retired)');
  assert.equal(setup.config.housePrice, undefined, 'ogre prices are no longer table-wide');
  assert.equal(setup.config.start, undefined);
  // Through createGame: the person (input index 0) and only the person feels it, after the shuffle.
  const ps = Array.from({ length: setup.players }, (_, k) => ({ id: 'p' + k, name: 'P' + k, isAi: k > 0, ...(setup.personas[k] ? { persona: setup.personas[k] } : {}) }));
  for (const seed of [1, 2, 3, 4]) {
    const s = createGame({ seed, players: ps, config: setup.config });
    const me = s.players.find((p) => p.id === 'p0');
    assert.equal(me.coins, DEFAULTS.start + 2);
    assert.deepEqual(Object.keys(s.config.seatMods), [String(me.seat)]);
    for (const p of s.players) if (p !== me) assert.equal(p.coins, DEFAULTS.start);
  }
  // Nothing owned: identical to the plain ladder board, no seatMods key.
  assert.deepEqual(runConfig(6, [], []), base);
  assert.equal('seatMods' in runConfig(3, [], ['lasting-bailout']).config, false);
  assert.throws(() => runConfig(1, ['nope'], []));
  // Config-only items still stack through applyChanges.
  assert.equal(runConfig(1, ['second-wind'], ['lasting-bailout']).config.bailoutCoins, 3);
});

test('every power-up and item is supported by the rules (no needsRules left); seat keys are real SeatMods fields', () => {
  const KEYS = ['startCoins', 'housePriceDelta', 'siegeFeeDelta', 'moveCostDelta', 'castlePriceDelta', 'freeOgres', 'freeCastles', 'tollBonus', 'tributeBonus', 'revengeBonus', 'thiefStealBonus', 'thiefCards'];
  for (const it of [...POWER_UPS, ...PERMANENT_ITEMS]) {
    assert.ok(!it.needsRules, it.id);
    for (const k of Object.keys(it.seat ?? {})) assert.ok(KEYS.includes(k), `${it.id}: ${k}`);
    if (it.seat) assert.equal(it.scope, 'person', it.id);
  }
});

// ---- default parity: captured from the engine BEFORE seatMods existed (scripted 60-step walks, sampled every 6th step) ----
const sha = (o) => createHash('sha1').update(JSON.stringify(o)).digest('hex');
const PARITY = {
  2: {
    players: 2, config: undefined,
    create: '371b4b3308b11609ae22239fe99746cf51da33e8',
    sig: ['1bribe8:13,14:4', '0bribe11:7,7:15', '0main7:15,8:11', '1main9:0,8:12', '1main5:19,4:7'],
    final: 'd80df7afcc0146dee2fe28306a199c83b61a37f7',
  },
  3: {
    players: 3, config: undefined,
    create: '30e6e85012f6ea7f33f6cae7a2ea15896f10700b',
    sig: ['0bribe11:7,14:3,11:5', '0bribe12:12,14:13,8:15', '1bribe8:6,14:17,8:5', '2main6:13,8:14,15:16', '0main3:4,14:5,13:12', '1main0:16,12:14,14:18', '1main0:16,11:10,11:15', '1main0:16,8:3,7:13', '2main0:16,2:3,4:5'],
    final: '65adb5b9a4d5e398db817fdb3cdb793a31dfed76',
  },
  4: {
    players: 4, config: { castles: true, siege: true },
    create: '07f27ae957663460a391a4da6cbeebfb2ebaeefd',
    sig: ['3bribe11:3,13:8,12:5,14:4', '3bribe10:8,13:14,9:10,14:4', '2bribe10:17,10:0,9:10,12:16', '1bribe6:1,10:0,4:14,12:7', '1main4:7,5:11,12:4,9:14', '3main2:11,5:7,12:16,11:5', '2main0:18,2:14,15:5,10:15', '2main0:18,0:18,20:14,7:13', '3main0:18,0:18,17:0,4:15', '3main0:18,0:18,13:18,3:4'],
    final: 'd61276ef6d84565d449a3ea7f7e60e49b884b5e2',
  },
};

for (const [seed, exp] of Object.entries(PARITY)) {
  test(`default parity: ${exp.players} players, seed ${seed}: createGame and a 60-step walk match the pre-seatMods engine`, () => {
    let st = createGame({ seed: Number(seed), players: mk(exp.players), ...(exp.config ? { config: exp.config } : {}) });
    assert.equal(sha(st), exp.create);
    const sig = [];
    for (let i = 0; i < 60 && st.step !== 'over'; i++) {
      const li = legalIntents(st, st.turn);
      let it = li[i % 3 === 0 ? li.length - 1 : 0];
      if (it.type === 'bribe') it = { type: 'bribe', amount: it.min };
      const r = applyIntent(st, st.turn, it);
      assert.ok(r.ok, r.reason);
      st = r.state;
      sig.push(st.turn + st.phase + st.players.map((p) => p.coins + ':' + p.pos).join(','));
    }
    assert.deepEqual(sig.filter((_, i) => i % 6 === 5), exp.sig);
    assert.equal(sha(st), exp.final);
    assert.equal('seatUsed' in st, false);
    assert.equal('seatMods' in st.config, false);
  });
}
