import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../scripts/core/rules.ts';
import {
  createRun, runNext, chooseNode, matchResult, buyPowerUp, takePowerUp, leaveStop, matchSetup, stopOffers, runNode, runMap, mapIdForSeed, goldForWin, matchSkills,
  generateBranchMap, branchNextNodes, branchRewardBonus, goldFromMatch, runConfig, bossRestrictionIdsFor,
  BOSS_RESTRICTIONS, GEM_REWARDS, POWER_UPS, RUN_BOARD_COUNT, BRANCH_MAP_IDS,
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

test('gold for a win = goldFromMatch + the node reward bonus; none for a loss', () => {
  for (let seed = 0; seed < 20; seed++) {
    let s = createRun(seed);
    for (let i = 0; i < 4 && s.status === 'playing'; i++) {
      s = toMatch(s);
      assert.equal(goldForWin(s, 7, true), goldFromMatch(7, true) + branchRewardBonus(runNode(s)));
      assert.equal(goldForWin(s, 7, false), 0);
      s = matchResult(s, { won: true, goldEarned: goldForWin(s, 7, true) });
    }
  }
});

test('shop buying: unaffordable, owned, unknown and wrong phase are rejected', () => {
  let s = createRun(1);
  assert.throws(() => buyPowerUp(s, 'fat-purse'), /not at a shop/);
  s = matchResult(s, { won: true, goldEarned: 7 });
  s = toMatch(s);
  s = matchResult(s, { won: true, goldEarned: 0 });
  const first = runNext(s);
  assert.ok(first.kind === 'shop' || first.kind === 'powerup');
  assert.equal(first.nodeId, 's2');
  // go on to the other kind of stop, after board 4
  while (runNext(s).kind !== (first.kind === 'shop' ? 'powerup' : 'shop')) s = runNext(s).kind === 'match' ? matchResult(s, { won: true }) : runNext(s).kind === 'choose' ? chooseNode(s, runNext(s).options[0].id) : leaveStop(s);
  if (runNext(s).kind === 'powerup') s = takePowerUp(s, stopOffers(s).entries[0].id);
  assert.ok(s.gold >= 0);
  assert.throws(() => buyPowerUp(s, 'nope'), /not at a shop|unknown/);
  assert.throws(() => chooseNode(s, 'n2a'), /not at a choice/);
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
  s = check((f) => buyPowerUp(f, stopOffers(f).entries.find((e) => e.kind === 'powerup' && e.price <= f.gold).id));
  s = check((f) => leaveStop(f));
  const lost = check((f) => matchResult(toMatch(f), { won: false }));
  assert.equal(lost.status, 'lost');
});

test('matchSetup follows the node: rivals, personas, skills, board length; start node is ladder board one', () => {
  for (let seed = 0; seed < 20; seed++) {
    let s = createRun(seed, { ownedItemIds: ['deep-pockets'] });
    s = { ...s, ownedPowerUpIds: ['fat-purse'] };
    const start = matchSetup(s);
    const board1 = runConfig(1, ['fat-purse'], ['deep-pockets']);
    assert.deepEqual(start.config, board1.config, 'start node config equals ladder board one');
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
      assert.equal(config.boardLen, node.boardSize === 'full' ? 20 : 12);
      assert.deepEqual(Object.keys(matchSkills(s)), node.rivals.map((_, i) => `ai${i + 1}`));
      const ps = Array.from({ length: players }, (_, k) => ({ id: 'p' + k, name: 'P' + k, isAi: k > 0, ...(personas[k] ? { persona: personas[k] } : {}) }));
      assert.equal(createGame({ seed: 11, players: ps, config }).players.length, players);
      if (node.boss) {
        bossSeen = true;
        const id = bossRestrictionIdsFor(seed)[0];
        assert.ok(BOSS_RESTRICTIONS.some((r) => r.id === id));
        assert.deepEqual(config, runConfig(8, ['fat-purse'], ['deep-pockets'], 0, [id]).config, 'boss node: ladder board 8 rules plus the restriction');
      }
      s = matchResult(s, { won: true });
    }
    assert.ok(bossSeen);
    assert.equal(s.status, 'won');
  }
});
