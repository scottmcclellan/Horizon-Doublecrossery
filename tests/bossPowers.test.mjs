import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIntent, tileToll } from '../scripts/core/rules.ts';
import { saveMatch, loadMatch } from '../scripts/core/matchController.ts';
import { GAME_DATA } from '../scripts/core/data.ts';
import {
  RUN_ECONOMY, BOSS_POWERS, BOSS_NAMES, bossSeatMods, bossPowerText, bossNameFor, matchSetup, runNode, createRun, createLessonMatch,
  snapshotMatch, restoreMatch,
} from '../scripts/core/runData.ts';
import { describeEvent, popupFor } from './hudEval.mjs';
import { MAPS, bossMatch, buildMatch, runAtBoss, runBoards, seedOfMap, clone, prep, roll, boardSets, tilesOf } from './bossHelpers.mjs';

// Boss powers and the boss bailout, on REAL boss boards (matchSetup -> createMatch) with constructed landings and scripted dice.

const POWER_KEYS = ['housePriceFixed', 'castlePriceFixed', 'tollBonus', 'tollPerOwnedChamber', 'bailoutGold', 'pack'];
const NORMAL_CASTLE = GAME_DATA.castle.price;
const modsOf = (g, seat) => g.config.seatMods?.[seat] ?? {};
const powerKeysOf = (g, seat) => POWER_KEYS.filter((k) => modsOf(g, seat)[k] !== undefined);

/** Reinforce prompt prices (ogre, castle) `seat` sees on the first chamber of the first set, after it owns that set; coins paid are checked against the prompt. */
function buildPrices(g0, seat) {
  const g = clone(g0);
  const set = boardSets(g)[0];
  g.owners[set] = seat;
  for (const p of g.players) p.coins = 50;
  prep(g, seat, tilesOf(g, set)[0]);
  const r = roll(g, seat);
  const pr = r.state.prompt;
  assert.equal(pr.kind, 'reinforce');
  const before = r.state.players[seat].coins;
  const og = applyIntent(clone(r.state), seat, { type: 'reinforce' });
  assert.ok(og.ok, og.reason);
  assert.equal(before - og.state.players[seat].coins, pr.price, 'ogre coins paid = prompt price');
  const ev = og.events.find((e) => e.type === 'reinforced');
  assert.equal(ev.price, pr.price);
  const ca = applyIntent(clone(r.state), seat, { type: 'reinforce', castle: true });
  assert.ok(ca.ok, ca.reason);
  assert.equal(before - ca.state.players[seat].coins, pr.castlePrice, 'castle coins paid = prompt price');
  assert.equal(ca.events.find((e) => e.type === 'reinforced').price, pr.castlePrice);
  return { ogre: pr.price, castle: pr.castlePrice };
}

test('map data: one boss per map, names, power numbers and the bailout come from data', () => {
  assert.equal(RUN_ECONOMY.bossBailout, 6);
  assert.deepEqual(MAPS.map(bossNameFor), ['Gorehorn', 'Ssarak', 'Frostbight']);
  assert.equal(BOSS_NAMES.mountain, 'Frostbight');
  assert.deepEqual(BOSS_POWERS.forest, { kind: 'ogrePrice', price: 3 });
  assert.deepEqual(BOSS_POWERS.mountain, { kind: 'castlePrice', price: 2 });
  assert.deepEqual(BOSS_POWERS.desert, { kind: 'toll', amount: 1, mode: 'flat' });
  assert.deepEqual(bossSeatMods('forest'), { bailoutGold: 6, housePriceFixed: 3 });
  assert.deepEqual(bossSeatMods('mountain'), { bailoutGold: 6, castlePriceFixed: 2 });
  assert.deepEqual(bossSeatMods('desert'), { bailoutGold: 6, tollBonus: 1 });
  assert.equal(bossPowerText('forest'), 'Buys ogres for 3 gold.');
  assert.equal(bossPowerText('mountain'), 'Buys castles for 2 gold.');
  assert.equal(bossPowerText('desert'), 'Every chamber he owns charges 1 extra gold.');
});

test('real boss boards: the boss seat carries its power, the other two rivals and the person nothing (the pack switch is off)', () => {
  for (const mapId of MAPS) for (const humanSeat of [0, 1]) {
    const b = bossMatch(mapId, { humanSeat });
    const g = b.m.game;
    if (humanSeat === 0) assert.equal(g.players[b.boss].persona, 'warlord'); // production always passes humanSeat 0 (DcHud); matchSetup's personas ignore other humanSeats
    assert.equal(g.players[b.boss].name, bossNameFor(mapId));
    const want = { ...bossSeatMods(mapId) }; // BOSS_PACK ships false: no pack flag on any seat
    assert.deepEqual(Object.fromEntries(POWER_KEYS.map((k) => [k, modsOf(g, b.boss)[k]]).filter(([, v]) => v !== undefined)), want, `${mapId} human ${humanSeat}`);
    for (const r of b.rivals) assert.deepEqual(powerKeysOf(g, r), [], `${mapId}: rival ${g.players[r].name}`);
    assert.deepEqual(powerKeysOf(g, b.human), [], `${mapId}: the person`);
    assert.equal(b.rivals.length, 2);
  }
});

test('the boss price: Gorehorn pays 3 for an ogre, Frostbight 2 for a castle; every other seat pays the normal price (ogre 4, castle 3)', () => {
  const normal = {};
  for (const mapId of MAPS) for (const humanSeat of [0, 1]) {
    const b = bossMatch(mapId, { humanSeat });
    const g = b.m.game;
    const ogre = g.config.housePrice;
    assert.equal(ogre, 4, 'the normal ogre price on a boss board');
    assert.equal(NORMAL_CASTLE, 3, 'the normal castle price');
    normal.ogre = ogre; normal.castle = NORMAL_CASTLE;
    const expectBoss = { ogre: mapId === 'forest' ? 3 : ogre, castle: mapId === 'mountain' ? 2 : NORMAL_CASTLE };
    assert.deepEqual(buildPrices(g, b.boss), expectBoss, `${mapId} boss`);
    for (const seat of [...b.rivals, b.human]) assert.deepEqual(buildPrices(g, seat), { ogre, castle: NORMAL_CASTLE }, `${mapId} seat ${g.players[seat].name}`);
  }
  assert.deepEqual(normal, { ogre: 4, castle: 3 });
});

test('no boss mods off the boss node: board 1, every non-boss board of every route and map, the lesson', () => {
  let boards = 0, bossBoards = 0;
  for (const mapId of MAPS) for (const seed of [seedOfMap(mapId), seedOfMap(mapId, seedOfMap(mapId) + 1)]) for (const pick of [0, 1, 9]) {
    for (const s of runBoards(seed, pick)) {
      if (runNode(s).boss) { bossBoards++; continue; }
      const set = matchSetup(s, 0);
      for (const [seat, m] of Object.entries(set.config.seatMods ?? {})) assert.deepEqual(POWER_KEYS.filter((k) => m[k] !== undefined), [], `${mapId} seed ${seed} board ${s.boardIndex} seat ${seat}`);
      const g = buildMatch(s, 0).game;
      for (const p of g.players) assert.deepEqual(powerKeysOf(g, p.seat), []);
      boards++;
    }
  }
  assert.ok(boards >= 20 && bossBoards >= 10, `checked ${boards} non-boss boards, skipped ${bossBoards} boss boards`);
  const board1 = buildMatch(createRun(seedOfMap('forest')), 0).game;
  for (const p of board1.players) assert.deepEqual(powerKeysOf(board1, p.seat), []);
  const lesson = createLessonMatch();
  for (const p of lesson.game.players) assert.deepEqual(powerKeysOf(lesson.game, p.seat), []);
});

test('Ssarak (flat): a toll on a chamber he owns is exactly 1 more than the same chamber charges without the mod, castle or not; tolls on others are unchanged', () => {
  const b = bossMatch('desert');
  const g0 = b.m.game;
  assert.equal(modsOf(g0, b.boss).tollBonus, 1);
  assert.equal(modsOf(g0, b.boss).tollPerOwnedChamber, undefined);
  const sets = boardSets(g0);
  const payers = [b.human, ...b.rivals];
  let checked = 0;
  for (const payer of payers) for (const castle of [false, true]) for (const set of sets) {
    const g = clone(g0);
    g.owners[set] = b.boss;
    for (const p of g.players) p.coins = 100;
    const tile = tilesOf(g, set)[0];
    if (castle) { g.castles = [...(g.castles ?? []), tile]; }
    const plain = clone(g);
    delete plain.config.seatMods[b.boss].tollBonus;
    prep(g, payer, tile); prep(plain, payer, tile);
    const r = roll(g, payer), rp = roll(plain, payer);
    const e = r.events.find((x) => x.type === 'toll_paid'), ep = rp.events.find((x) => x.type === 'toll_paid');
    assert.ok(e && ep, 'a toll was charged');
    assert.equal(ep.amount, tileToll(plain, tile), 'unmodded toll = tileToll');
    assert.equal(e.amount, ep.amount + 1, `set ${set} castle ${castle} payer ${payer}`);
    assert.equal(e.paid, e.amount);
    assert.equal(r.state.players[b.boss].coins - 100, e.paid, 'the boss received the full toll');
    checked++;
  }
  assert.ok(checked >= 3 * 2 * 3);
  // a castle really raises the toll in this setup, so the +1 is checked on top of it
  const g = clone(g0); const set = sets[0]; g.owners[set] = b.boss;
  const t = tilesOf(g, set)[0]; const flat = tileToll(g, t); g.castles = [t];
  assert.ok(tileToll(g, t) > flat, 'castle adds to the toll');
  // tolls on other owners' chambers are unchanged: a rival owns the set; payers include the boss himself
  for (const owner of [...b.rivals, b.human]) for (const payer of [b.boss, ...[...b.rivals, b.human].filter((x) => x !== owner)]) {
    const x = clone(g0);
    x.owners[sets[1]] = owner;
    for (const p of x.players) p.coins = 100;
    const tile = tilesOf(x, sets[1])[0];
    prep(x, payer, tile);
    const r = roll(x, payer);
    const e = r.events.find((y) => y.type === 'toll_paid');
    assert.equal(e.amount, tileToll(x, tile), `owner ${owner} payer ${payer}`);
    assert.equal(e.owner, owner);
  }
});

test('Ssarak (scaling, set by data): each toll he collects rises by 1 per chamber he owns; flat adds exactly 1', () => {
  const was = { ...BOSS_POWERS.desert };
  try {
    BOSS_POWERS.desert.mode = 'scaling';
    assert.deepEqual(bossSeatMods('desert'), { bailoutGold: 6, tollPerOwnedChamber: 1 });
    assert.equal(bossPowerText('desert'), 'His tolls rise by 1 for every chamber he owns.');
    const b = bossMatch('desert');
    const g0 = b.m.game;
    assert.equal(modsOf(g0, b.boss).tollPerOwnedChamber, 1);
    assert.equal(modsOf(g0, b.boss).tollBonus, undefined);
    const sets = boardSets(g0);
    const counts = (g) => g.spaces.filter((c) => c.g !== undefined && g.owners[c.g] === b.boss).length;
    const seen = new Set();
    for (let k = 1; k <= Math.min(3, sets.length); k++) for (const payer of [b.human, b.rivals[0]]) {
      const g = clone(g0);
      for (const set of sets.slice(0, k)) g.owners[set] = b.boss;
      for (const p of g.players) p.coins = 100;
      const owned = counts(g);
      const tile = tilesOf(g, sets[0])[0];
      const base = clone(g);
      delete base.config.seatMods[b.boss].tollPerOwnedChamber;
      prep(g, payer, tile); prep(base, payer, tile);
      const e = roll(g, payer).events.find((x) => x.type === 'toll_paid');
      const eb = roll(base, payer).events.find((x) => x.type === 'toll_paid');
      assert.equal(e.amount, eb.amount + owned, `owns ${k} sets = ${owned} chambers`);
      seen.add(owned);
    }
    assert.ok(seen.size >= 2, 'different chamber counts were exercised: ' + [...seen]);
    // the pure toll of another owner is unchanged in scaling mode too
    const x = clone(g0); x.owners[sets[0]] = b.rivals[0]; for (const p of x.players) p.coins = 100;
    const tile = tilesOf(x, sets[0])[0];
    prep(x, b.human, tile);
    assert.equal(roll(x, b.human).events.find((y) => y.type === 'toll_paid').amount, tileToll(x, tile));
  } finally {
    BOSS_POWERS.desert.mode = was.mode;
  }
  assert.deepEqual(bossSeatMods('desert'), { bailoutGold: 6, tollBonus: 1 }, 'restored to flat');
});

// ---------- bailout ----------

/** `seat` stands on `tile` of a set owned by `owner`, holding `coins`; rolling there charges a toll that bankrupts it. */
function bust(g, seat, owner, coins = 1) {
  const free = boardSets(g).find((k) => g.owners[k] == null);
  g.owners[free] = owner;
  g.players[seat].coins = coins;
  prep(g, seat, tilesOf(g, free)[0]);
  const r = roll(g, seat);
  return r;
}

test('boss bailout: the boss seat busted once is rescued with exactly 6 gold and stays in; the second bust knocks it out; deterministic', () => {
  for (const mapId of MAPS) for (const humanSeat of [0, 1]) {
    const b = bossMatch(mapId, { humanSeat });
    const run = () => {
      const g = clone(b.m.game);
      const r1 = bust(g, b.boss, b.human, 1);
      const bail = r1.events.find((e) => e.type === 'bailout');
      assert.ok(bail, `${mapId}: bailout event`);
      assert.equal(bail.seat, b.boss); assert.equal(bail.coins, 6); assert.equal(bail.creditor, b.human);
      assert.ok(!r1.events.some((e) => e.type === 'knocked_out'));
      assert.equal(r1.state.players[b.boss].coins, 6);
      assert.ok(!r1.state.players[b.boss].out);
      assert.deepEqual(r1.state.bailouts, [b.boss]);
      // second bust (same board, fresh turn): out, no second rescue
      const g2 = clone(r1.state);
      for (const k of Object.keys(g2.owners)) if (g2.owners[k] === b.human) g2.owners[k] = null;
      const r2 = bust(g2, b.boss, b.human, 1);
      assert.ok(!r2.events.some((e) => e.type === 'bailout'));
      assert.ok(r2.events.some((e) => e.type === 'knocked_out' && e.seat === b.boss));
      assert.equal(r2.state.players[b.boss].out, true);
      assert.deepEqual(r2.state.bailouts, [b.boss]);
      return JSON.stringify([r1.events, r2.events]);
    };
    assert.equal(run(), run(), 'same inputs, same events');
  }
});

test('boss bailout: coins at exactly 0 before the toll also rescues; the other two rivals are never bailed out', () => {
  const b = bossMatch('forest');
  const g = clone(b.m.game);
  const r = bust(g, b.boss, b.human, 0);
  // at 0 coins the toll still bankrupts (coins <= 0)
  assert.ok(r.events.some((e) => e.type === 'bailout' && e.seat === b.boss && e.coins === 6));
  for (const rival of b.rivals) {
    const x = clone(b.m.game);
    const rr = bust(x, rival, b.human, 1);
    assert.ok(!rr.events.some((e) => e.type === 'bailout'), 'no bailout for ' + x.players[rival].name);
    assert.ok(rr.events.some((e) => e.type === 'knocked_out' && e.seat === rival));
    assert.equal(rr.state.players[rival].out, true);
    assert.equal(rr.state.bailouts, undefined);
  }
});

test('boss bailout vs the person\'s own bailout: independent, each once, each with its own sum', () => {
  for (const [levels, expectHuman] of [[0, RUN_ECONOMY.bailoutBase], [2, RUN_ECONOMY.bailoutBase + 2]]) {
    const s0 = runAtBoss(seedOfMap('forest'));
    const s = { ...s0, ownedPowerUpIds: ['second-wind'], ownedItemIds: Array(levels).fill('lasting-bailout') };
    const m = buildMatch(s, 0);
    const boss = m.game.players.find((p) => p.name === 'Gorehorn').seat;
    assert.equal(m.game.config.bailout, true);
    assert.equal(m.game.config.bailoutCoins, expectHuman);
    const other = m.game.players.find((p) => p.isAi && p.seat !== boss).seat;
    for (const order of ['boss-first', 'human-first']) {
      let g = clone(m.game);
      const step = (seat, owner) => { const r = bust(g, seat, owner, 1); g = clone(r.state); for (const k of Object.keys(g.owners)) g.owners[k] = null; return r; };
      const first = order === 'boss-first' ? [boss, m.humanSeat] : [m.humanSeat, boss];
      const sums = { [boss]: 6, [m.humanSeat]: expectHuman };
      for (const seat of first) {
        const r = step(seat, seat === boss ? m.humanSeat : other);
        const bail = r.events.find((e) => e.type === 'bailout');
        assert.ok(bail && bail.seat === seat, `${order}: seat ${seat} bailed`);
        assert.equal(bail.coins, sums[seat]);
        assert.equal(g.players[seat].coins, sums[seat]);
      }
      assert.deepEqual([...g.bailouts].sort(), [boss, m.humanSeat].sort());
      // both used: each second bust is a knockout
      for (const seat of first) {
        const x = clone(g);
        const r = bust(x, seat, seat === boss ? m.humanSeat : other, 1);
        assert.ok(!r.events.some((e) => e.type === 'bailout'), `${order}: second bust of ${seat} is not rescued`);
        assert.ok(r.events.some((e) => e.type === 'knocked_out' && e.seat === seat));
      }
    }
    // the person's bailout used first leaves the boss's untouched, and vice versa
    const gh = clone(m.game);
    const rh = bust(gh, m.humanSeat, other, 1);
    assert.deepEqual(rh.state.bailouts, [m.humanSeat]);
    const rb = bust(clone(rh.state), boss, other, 1);
    assert.ok(rb.events.some((e) => e.type === 'bailout' && e.seat === boss && e.coins === 6));
  }
});

test('the person without Second Wind has no bailout on a boss board; the boss still has his', () => {
  const b = bossMatch('desert');
  assert.notEqual(b.m.game.config.bailout, true);
  const r = bust(clone(b.m.game), b.human, b.boss, 1);
  assert.ok(!r.events.some((e) => e.type === 'bailout'));
  assert.ok(r.events.some((e) => e.type === 'knocked_out' && e.seat === b.human));
});

test('the bailout-used state survives a save and load of a match in progress (saveMatch/loadMatch and snapshotMatch/restoreMatch)', () => {
  const b = bossMatch('mountain');
  const g = clone(b.m.game);
  const r1 = bust(g, b.boss, b.human, 1);
  assert.ok(r1.events.some((e) => e.type === 'bailout'));
  b.m.game = clone(r1.state);
  b.m.game.config.scripted = false; b.m.game.diceQueue = [];
  b.m.pending = [];
  const viaSave = loadMatch(JSON.parse(JSON.stringify(saveMatch(b.m))));
  const viaSnap = restoreMatch(JSON.parse(JSON.stringify(snapshotMatch(b.m))));
  for (const loaded of [viaSave, viaSnap]) {
    assert.deepEqual(loaded.game.bailouts, [b.boss]);
    assert.equal(loaded.game.players[b.boss].coins, 6);
    const x = clone(loaded.game);
    for (const k of Object.keys(x.owners)) x.owners[k] = null;
    const r2 = bust(x, b.boss, b.human, 1);
    assert.ok(!r2.events.some((e) => e.type === 'bailout'), 'no second rescue after a load');
    assert.ok(r2.events.some((e) => e.type === 'knocked_out' && e.seat === b.boss));
  }
  // before any bust a loaded match still has the rescue
  const fresh = bossMatch('mountain');
  const loaded = loadMatch(JSON.parse(JSON.stringify(saveMatch(fresh.m))));
  assert.equal(loaded.game.bailouts, undefined);
  assert.ok(bust(clone(loaded.game), fresh.boss, fresh.human, 1).events.some((e) => e.type === 'bailout'));
});

test('HUD text for the bailout: boss ticker and popup name the 6 gold; the person\'s own bailout text is unchanged', () => {
  const b = bossMatch('forest');
  const wrap = (event) => ({ kind: event.type, step: 1, involvesHuman: true, event });
  const bossEv = { type: 'bailout', seat: b.boss, cause: 'toll', creditor: b.human, tile: 2, owed: 5, coins: RUN_ECONOMY.bossBailout };
  assert.equal(describeEvent(b.m, wrap(bossEv)), 'Gorehorn was bailed out with 6 gold.');
  assert.equal(popupFor(b.m, wrap(bossEv), describeEvent(b.m, wrap(bossEv)), []).body, 'Gorehorn was down to nothing and was bailed out with 6 gold.');
  const mine = { ...bossEv, seat: b.human, creditor: b.boss, coins: 2 };
  assert.equal(describeEvent(b.m, wrap(mine)), 'The dungeon pays your debt. Once.');
  assert.equal(popupFor(b.m, wrap(mine), describeEvent(b.m, wrap(mine)), []).body, 'The dungeon pays your debt. Once.');
  // each map's boss name leads the line
  for (const mapId of MAPS) {
    const bm = bossMatch(mapId);
    const ev = { ...bossEv, seat: bm.boss, creditor: bm.human };
    assert.equal(describeEvent(bm.m, wrap(ev)), `${bossNameFor(mapId)} was bailed out with 6 gold.`);
  }
  // a real engine bailout event reaches the HUD with involvesHuman true (matchController.involves), so its popup is shown
  const g = clone(b.m.game);
  const real = bust(g, b.boss, b.human, 1).events.find((e) => e.type === 'bailout');
  assert.equal(describeEvent(b.m, wrap(real)), 'Gorehorn was bailed out with 6 gold.');
});
