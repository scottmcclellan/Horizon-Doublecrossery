import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../scripts/core/rules.ts';
import {
  createRun, runNext, chooseNode, matchResult, buyPowerUp, buyCoinPurse, leaveStop, matchSetup, stopOffers, runNode, runMap, mapIdForSeed, goldAfterWin, matchSkills,
  generateBranchMap, branchNextNodes, branchRewardBonus, goldFromMatch, runConfig, bossRestrictionIdsFor,
  BOSS_RESTRICTIONS, GEM_REWARDS, bossSeatMods, bossChamberNameFor, bossNameFor, bossPowerText, bossArtKeyFor, stopAfterBoard, POWER_UPS, RUN_BOARD_COUNT, BRANCH_MAP_IDS,
} from '../scripts/core/runData.ts';

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) deepFreeze(o[k]); }
  return o;
}

// Advances through choices (option `pick`, default first) and stops until a match is next.
function toMatch(s, pick = 0) {
  for (let i = 0; i < 10 && s.status === 'playing'; i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') return s;
    if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.min(pick, nx.options.length - 1)].id);
    else s = leaveStop(s);
  }
  return s;
}

test('the map id comes from the seed; the run stores only mapId, seed, visited and rebuilds the map', () => {
  const ids = new Set();
  for (let seed = 0; seed < 30; seed++) {
    const s = createRun(seed);
    assert.equal(s.mapId, mapIdForSeed(seed));
    assert.ok(BRANCH_MAP_IDS.includes(s.mapId));
    ids.add(s.mapId);
    assert.deepEqual(runMap(s), generateBranchMap(s.mapId, seed));
    assert.deepEqual(s.visited, [runMap(s).startId]);
    assert.equal(s.map, undefined);
    assert.equal(s.position.phase, 'match');
  }
  assert.equal(ids.size, 3);
});

test('a choice must be one of the cleared node links; the pick extends the path', () => {
  for (let seed = 0; seed < 60; seed++) {
    let s = matchResult(createRun(seed), { won: true });
    assert.equal(runNext(s).kind, 'choose');
    const links = branchNextNodes(runMap(s), runNode(s).id);
    assert.deepEqual(runNext(s).options.map((o) => o.id), links);
    assert.throws(() => chooseNode(s, 'zzz'), /not an option/);
    assert.throws(() => chooseNode(s, runMap(s).startId), /not an option/);
    const bad = runMap(s).nodes.find((n) => !links.includes(n.id));
    assert.throws(() => chooseNode(s, bad.id), /not an option/);
    s = chooseNode(s, links[links.length - 1]);
    assert.equal(s.boardIndex, 2);
    assert.equal(s.visited.length, 2);
    assert.equal(s.position.phase, 'match');
    assert.equal(runNode(s).id, links[links.length - 1]);
    assert.throws(() => chooseNode(s, links[0]), /not at a choice/);
  }
});

/** A run config without the per-seat startBase (every seat) and richBids (every rival) the run economy adds: what the config was before it. */
function noBase(cfg) {
  assert.deepEqual(cfg.treasureTable, [1, 1, 1, 2, 2, 3], 'every run board carries the treasure table');
  const { rivalNames, treasureTable, ...out } = cfg; // rivalNames: display names matchSetup adds for boards 2+ (see tests/rivalNames.test.mjs)
  if (cfg.seatMods === undefined) return out;
  const mods = {};
  for (const [k, m] of Object.entries(cfg.seatMods)) { const { startBase, richBids, ...rest } = m; if (Object.keys(rest).length > 0) mods[k] = rest; }
  if (Object.keys(mods).length > 0) out.seatMods = mods; else delete out.seatMods;
  return out;
}

/**
 * noBase for a boss board: first asserts the intended boss seat mods (seat 1 = the named boss with its territory power and bailout; every
 * non-human seat NOT in the pack while BOSS_PACK is off; the person with neither), then strips exactly those so the rest compares with the ladder config.
 */
function noBossBase(cfg, mapId) {
  const copy = {};
  for (const [k, m] of Object.entries(cfg.seatMods ?? {})) copy[k] = { ...m };
  const boss = bossSeatMods(mapId);
  assert.ok(Object.keys(boss).includes('bailoutGold'));
  assert.equal(copy[0]?.pack, undefined, 'the person is not in the pack');
  assert.equal(copy[0]?.bailoutGold, undefined);
  for (const k of ['1', '2', '3']) assert.equal(copy[k].pack, undefined, 'rival seat ' + k + ' is not in the pack (BOSS_PACK ships off)');
  // boss-board start gold: the boss seat 60, the other two rivals 16..20 (both shifted by a boss restriction that lowers config.start)
  const delta = (cfg.start ?? 14) - 14;
  assert.equal(copy[1].startBase, Math.max(1, 60 + delta), 'boss seat starts with 60');
  for (const k of ['2', '3']) assert.ok(copy[k].startBase >= 16 + delta && copy[k].startBase <= 20 + delta, 'rival ' + k + ' start ' + copy[k].startBase);
  for (const [key, val] of Object.entries(boss)) assert.equal(copy[1][key], val, 'boss seat ' + key);
  for (const k of ['2', '3']) for (const key of Object.keys(boss)) assert.equal(copy[k][key], undefined, 'rival ' + k + ' has no boss ' + key);
  assert.equal(copy[1].bossChamber, bossChamberNameFor(mapId), 'the boss seat carries its chamber name');
  for (const k of ['0', '2', '3']) assert.equal(copy[k]?.bossChamber, undefined, 'only the boss seat owns a boss chamber');
  delete copy[1].bossChamber;
  for (const key of Object.keys(boss)) delete copy[1][key];
  return noBase({ ...cfg, seatMods: copy });
}

test('boss match: 4 players (3 rivals sharp, sharp, average) with the boss restriction, 3 maps x 20 seeds', () => {
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 0; seed < 20; seed++) {
    let s = createRun(seed, { mapId });
    for (let i = 0; i < 12 && s.status === 'playing'; i++) { s = toMatch(s); if (runNode(s).boss) break; s = matchResult(s, { won: true }); }
    assert.ok(runNode(s).boss, `${mapId} ${seed} reached the boss`);
    const setup = matchSetup(s);
    assert.equal(setup.players, 4);
    assert.deepEqual(setup.skills, [undefined, 'sharp', 'sharp', 'average']);
    assert.equal(setup.personas.length, 4);
    assert.deepEqual(Object.values(matchSkills(s)), ['sharp', 'sharp', 'average']);
    assert.deepEqual(noBossBase(setup.config, s.mapId), runConfig(8, [], [], 0, bossRestrictionIdsFor(s.seed)).config, 'boss restriction still applies');
    const ps = Array.from({ length: 4 }, (_, k) => ({ id: 'p' + k, name: 'P' + k, isAi: k > 0, ...(setup.personas[k] ? { persona: setup.personas[k] } : {}) }));
    assert.equal(createGame({ seed: 11, players: ps, config: setup.config }).players.length, 4);
  }
});

test("boss match: a run created with an explicit mapId different from its seed's map gets the boss of ITS OWN map (name, power, art, seat mods)", () => {
  let checked = 0;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 0; seed < 20; seed++) {
    if (mapIdForSeed(seed) === mapId) continue;
    let s = createRun(seed, { mapId });
    assert.equal(s.mapId, mapId);
    for (let i = 0; i < 12 && s.status === 'playing'; i++) { s = toMatch(s); if (runNode(s).boss) break; s = matchResult(s, { won: true }); }
    assert.ok(runNode(s).boss);
    const setup = matchSetup(s);
    const own = bossSeatMods(mapId), other = bossSeatMods(mapIdForSeed(seed));
    assert.notDeepEqual(own, other, 'maps have different boss powers');
    for (const [k, v] of Object.entries(own)) assert.deepEqual(setup.config.seatMods[1][k], v, `${mapId} ${seed} seat mod ${k}`);
    assert.equal(setup.config.seatMods[1].tollBonus === undefined, own.tollBonus === undefined);
    assert.ok(JSON.stringify(setup).includes(bossNameFor(mapId)), `${mapId} ${seed} boss name`);
    assert.notEqual(bossNameFor(mapId), bossNameFor(mapIdForSeed(seed)));
    assert.notEqual(bossPowerText(mapId), bossPowerText(mapIdForSeed(seed)));
    assert.notEqual(bossArtKeyFor(mapId), bossArtKeyFor(mapIdForSeed(seed)));
    checked++;
  }
  assert.ok(checked > 0);
});

test('all-win runs: 6 boards on a normal route, 5 through the gauntlet; the boss wins the run with its gems', () => {
  let normal = 0, shortcut = 0;
  for (let seed = 0; seed < 60; seed++) {
    for (const pick of [0, 9]) {
      let s = createRun(seed), wins = 0;
      while (s.status === 'playing') { s = toMatch(s, pick); s = matchResult(s, { won: true, goldEarned: 5 }); wins++; }
      assert.equal(s.status, 'won');
      assert.ok(runNode(s).boss);
      assert.equal(s.gems, wins * GEM_REWARDS.matchWin + GEM_REWARDS.boss);
      assert.equal(s.gold, wins * 5);
      assert.equal(s.visited.length, wins);
      assert.deepEqual(runNext(s), { kind: 'end', won: true });
      if (wins === RUN_BOARD_COUNT) normal++;
      else { assert.equal(wins, RUN_BOARD_COUNT - 1); assert.ok(s.visited.includes('gauntlet')); shortcut++; }
    }
  }
  assert.ok(normal > 0 && shortcut > 0);
});

test('a loss at any board ends the run and later transitions throw', () => {
  for (const board of [1, 3, 6]) {
    let s = createRun(3);
    for (;;) { s = toMatch(s); if (s.boardIndex === board) break; s = matchResult(s, { won: true }); }
    s = matchResult(s, { won: false });
    assert.equal(s.status, 'lost');
    assert.deepEqual(runNext(s), { kind: 'end', won: false });
    assert.throws(() => matchResult(s, { won: true }), /over/);
    assert.throws(() => leaveStop(s), /over/);
    assert.throws(() => chooseNode(s, 'n2a'), /over/);
    assert.throws(() => matchSetup(s), /over/);
  }
});

test('gold after a win = the worth at the end (no node bonus); none for a loss', () => {
  for (let seed = 0; seed < 20; seed++) {
    let s = createRun(seed);
    for (let i = 0; i < 4 && s.status === 'playing'; i++) {
      s = toMatch(s);
      assert.equal(goldAfterWin(s, 7, true), 7);
      assert.equal(goldAfterWin(s, 7, false), 0);
      s = matchResult(s, { won: true, goldAfter: goldAfterWin(s, 7, true) });
      assert.equal(s.gold, 7);
    }
  }
});

// Wins through the new chooseNode API (first option) until the stop after `board` (2 or 4) is reached.
function toStopAfter(s, board) {
  for (let i = 0; i < 20 && !(s.position.phase === 'stop' && s.boardIndex === board); i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') s = matchResult(s, { won: true, goldEarned: 0 });
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  return s;
}
const seedWithKind = (board, kind) => { for (let seed = 0; seed < 200; seed++) if (stopAfterBoard(seed, board).kind === kind) return seed; throw new Error('no seed'); };

test('shop buying: unaffordable, owned, unknown, no picks left and wrong phase are rejected', () => {
  // wrong phase, before any stop
  let s = createRun(seedWithKind(2, 'shop'));
  assert.throws(() => buyPowerUp(s, 'fat-purse'), /not at a shop/);

  // shop after board 2: win board 1 with 7 gold, board 2 with 0
  s = matchResult(s, { won: true, goldEarned: 7 });
  s = toStopAfter(s, 2);
  assert.equal(runNext(s).kind, 'shop');
  assert.equal(runNext(s).nodeId, 's2');
  assert.equal(s.gold, 7);
  assert.throws(() => chooseNode(s, 'n2a'), /not at a choice/);
  const dear = stopOffers(s).entries.find((p) => p.kind === 'powerup' && !p.owned);
  assert.throws(() => buyPowerUp({ ...s, favors: dear.price - 1, gold: 500 }, dear.id), /costs/, 'gold cannot pay for a power-up');
  assert.throws(() => buyPowerUp(s, 'nope'), /unknown power-up nope/);
  const cheap = stopOffers(s).entries.find((p) => p.kind === 'powerup' && p.price <= s.favors);
  const rich = { ...s, favors: 100 };
  const pick = cheap ?? stopOffers(rich).entries.find((p) => p.kind === 'powerup' && !p.owned);
  const base = cheap ? s : rich;
  const bought = buyPowerUp(base, pick.id);
  assert.equal(bought.favors, base.favors - POWER_UPS.find((p) => p.id === pick.id).price);
  assert.equal(bought.gold, base.gold, 'gold is not spent');
  assert.throws(() => buyPowerUp(bought, pick.id), /already owned/);

  // every stop is a market: after board 4 too, and leaving without buying works
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    let m = toStopAfter(createRun(seed), 2);
    assert.equal(runNext(m).kind, 'shop');
    assert.equal(stopOffers(m).entries.filter((e) => e.kind === 'powerup').length >= 3, true);
    m = leaveStop(m);
    assert.equal(m.favors, toStopAfter(createRun(seed), 2).favors, 'leaving costs nothing');
    const four = toStopAfter(m, 4);
    assert.equal(runNext(four).kind, 'shop');
    assert.equal(runNext(four).nodeId, 's4');
  }
});

test('transitions do not mutate their input', () => {
  let s = createRun(9, { ownedItemIds: ['deep-pockets'] });
  const check = (fn) => { const f = deepFreeze(structuredClone(s)); const out = fn(f); assert.notEqual(out, f); return out; };
  runNext(deepFreeze(structuredClone(s)));
  matchSetup(deepFreeze(structuredClone(s)));
  s = check((f) => matchResult(f, { won: true, goldEarned: 30 }));
  while (runNext(s).kind !== 'shop') {
    const k = runNext(s).kind;
    if (k === 'choose') s = check((f) => chooseNode(f, runNext(f).options[0].id));
    else if (k === 'match') s = check((f) => matchResult(f, { won: true, goldEarned: 30 }));
    else s = check((f) => leaveStop(f));
  }
  s = { ...s, favors: 100 };
  s = check((f) => buyPowerUp(f, stopOffers(f).entries.find((e) => e.kind === 'powerup').id));
  s = check((f) => buyCoinPurse(f));
  s = check((f) => leaveStop(f));
  const lost = check((f) => matchResult(toMatch(f), { won: false }));
  assert.equal(lost.status, 'lost');
});

test('matchSetup follows the node: rivals, personas, skills, board length; start node is ladder board one', () => {
  for (let seed = 0; seed < 20; seed++) {
    let s = createRun(seed, { ownedItemIds: ['deep-pockets'] });
    s = { ...s, ownedPowerUpIds: ['free-ogre'] };
    const start = matchSetup(s);
    const board1 = runConfig(1, ['free-ogre'], ['deep-pockets']);
    assert.deepEqual(noBase(start.config), board1.config, 'start node config equals ladder board one');
    assert.deepEqual(start.personas, board1.personas);
    assert.deepEqual(start.skills, [undefined, 'weak']);
    let bossSeen = false;
    for (let b = 1; b <= RUN_BOARD_COUNT && s.status === 'playing'; b++) {
      s = toMatch(s, b % 2);
      const node = runNode(s);
      const { players, personas, skills, config } = matchSetup(s);
      assert.equal(players, 1 + node.rivals.length);
      assert.deepEqual(personas, [undefined, ...node.rivals.map((r) => r.persona)]);
      assert.deepEqual(skills, [undefined, ...node.rivals.map((r) => r.skill)]);
      assert.equal(config.boardLen, 20);
      assert.deepEqual(Object.keys(matchSkills(s)), node.rivals.map((_, i) => `ai${i + 1}`));
      const ps = Array.from({ length: players }, (_, k) => ({ id: 'p' + k, name: 'P' + k, isAi: k > 0, ...(personas[k] ? { persona: personas[k] } : {}) }));
      assert.equal(createGame({ seed: 11, players: ps, config }).players.length, players);
      if (node.boss) {
        bossSeen = true;
        const id = bossRestrictionIdsFor(seed)[0];
        assert.ok(BOSS_RESTRICTIONS.some((r) => r.id === id));
        assert.deepEqual(noBossBase(config, mapIdForSeed(s.seed)), runConfig(8, [], ['deep-pockets'], 0, [id]).config, 'boss node: ladder board 8 rules plus the restriction (the power-up expired after board 1)');
      }
      s = matchResult(s, { won: true });
    }
    assert.ok(bossSeen);
    assert.equal(s.status, 'won');
  }
});
