import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GAME_DATA } from '../scripts/core/data.ts';
import { createMatch } from '../scripts/core/matchController.ts';
import {
  RIVAL_NAME_POOL, rivalNamesFor, createRun, runNext, chooseNode, matchResult, leaveStop, matchSetup, runNode, runMap,
  branchNextNodes, stopAfterBoard, createLessonMatch, RUN_BOARD_COUNT,
  BOSS_NAMES, bossNameFor, mapIdForSeed, BRANCH_BOSS_ICONS, BRANCH_MAP_IDS, generateBranchMap,
} from '../scripts/core/runData.ts';

const DEFAULTS = ['Bram', 'Alys', 'Corvin'];
const SEEDS = [1, 2, 3, 7, 42, 99, 12345, 2026];

test('board-1 default names are Bram, Alys, Corvin', () => {
  assert.deepEqual(GAME_DATA.botSeats.map((b) => b.names.dungeon).slice(0, 3), DEFAULTS);
});

test('pool: no duplicates, none of the default names, each 8 characters or fewer', () => {
  assert.equal(new Set(RIVAL_NAME_POOL).size, RIVAL_NAME_POOL.length);
  for (const d of DEFAULTS) assert.ok(!RIVAL_NAME_POOL.includes(d), d);
  for (const n of RIVAL_NAME_POOL) assert.ok(n.length > 0 && n.length <= 8, n);
});

test('board 1 (or lower) returns no names', () => {
  for (const s of SEEDS) for (const r of [1, 2, 3]) { assert.deepEqual(rivalNamesFor(s, 1, r), []); assert.deepEqual(rivalNamesFor(s, 0, r), []); }
});

test('boards 2..6 draw from the pool, with the requested count', () => {
  for (const s of SEEDS) for (let b = 2; b <= 6; b++) for (const r of [1, 2, 3]) {
    const names = rivalNamesFor(s, b, r);
    assert.equal(names.length, r);
    for (const n of names) assert.ok(RIVAL_NAME_POOL.includes(n), n);
    assert.equal(new Set(names).size, r, 'no repeat on one board');
  }
});

test('no name repeats across boards 2..6 of one run, for 1, 2 and 3 rivals', () => {
  for (const s of SEEDS) for (const r of [1, 2, 3]) {
    const all = [];
    for (let b = 2; b <= 6; b++) all.push(...rivalNamesFor(s, b, r));
    assert.equal(all.length, 5 * r);
    assert.equal(new Set(all).size, all.length, `seed ${s} rivals ${r}: ${all.join(',')}`);
  }
});

test('same seed and board always give the same names', () => {
  for (const s of SEEDS) for (let b = 2; b <= 6; b++) for (const r of [1, 2, 3]) {
    assert.deepEqual(rivalNamesFor(s, b, r), rivalNamesFor(s, b, r));
  }
  // a board's names do not depend on the other boards' rival counts: the 1-rival names are a prefix of the 3-rival names
  for (const s of SEEDS) for (let b = 2; b <= 6; b++) assert.deepEqual(rivalNamesFor(s, b, 3).slice(0, 1), rivalNamesFor(s, b, 1));
});

test('different seeds give different orders', () => {
  const key = (s) => [2, 3, 4, 5, 6].map((b) => rivalNamesFor(s, b, 3).join('/')).join('|');
  const keys = new Set(SEEDS.map(key));
  assert.ok(keys.size > 1);
  assert.ok(keys.size >= SEEDS.length - 1, `only ${keys.size} distinct orders`);
});

/** Walks the first route of a seeded run with every board won; calls fn at each board. */
function walkRun(seed, fn) {
  let s = createRun(seed);
  for (let i = 0; i < RUN_BOARD_COUNT + 2; i++) {
    const node = runNode(s);
    fn(s, node);
    s = matchResult(s, { won: true, goldAfter: 5 });
    if (s.status === 'won' || s.status === 'lost') return;
    if (stopAfterBoard(s.seed, s.boardIndex) && s.position.phase === 'stop') s = leaveStop(s);
    const nx = branchNextNodes(runMap(s), runNode(s).id);
    if (nx.length === 0) return;
    s = chooseNode(s, nx[0]);
  }
}

test('real run: board 1 keeps default names; boards 2+ match rivalNamesFor; no repeats; human name unchanged', () => {
  for (const seed of [3, 11, 58]) {
    const seen = [];
    let boards = 0;
    walkRun(seed, (s, node) => {
      boards++;
      const set = matchSetup(s, 0);
      const m = createMatch({ seed: seed * 10 + s.boardIndex, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config });
      const humans = m.game.players.filter((p) => !p.isAi);
      assert.equal(humans.length, 1);
      assert.equal(humans[0].name, 'You');
      const ai = m.game.players.filter((p) => p.isAi).sort((a, b) => a.id.localeCompare(b.id)).map((p) => p.name);
      assert.equal(ai.length, node.rivals.length);
      if (s.boardIndex === 1) {
        assert.equal(set.config.rivalNames, undefined);
        assert.deepEqual(ai, DEFAULTS.slice(0, ai.length));
      } else {
        const want = rivalNamesFor(s.seed, s.boardIndex, node.rivals.length, node.boss ? bossNameFor(mapIdForSeed(s.seed)) : undefined);
        assert.deepEqual(set.config.rivalNames, want);
        assert.deepEqual(ai, want);
        seen.push(...ai);
      }
      assert.equal(m.game.config.rivalNames, undefined, 'engine config carries no rivalNames');
      assert.ok(!('rivalNames' in m.game.config));
      assert.ok(!JSON.stringify(m.game).includes('rivalNames'));
    });
    assert.ok(boards >= 3);
    assert.equal(new Set(seen).size, seen.length, seen.join(','));
  }
});

test('real board 3 names equal rivalNamesFor output', () => {
  let checked = false;
  walkRun(5, (s, node) => {
    if (s.boardIndex !== 3) return;
    const set = matchSetup(s, 0);
    const m = createMatch({ seed: 1, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config });
    const ai = m.game.players.filter((p) => p.isAi).map((p) => p.name).sort();
    assert.deepEqual(ai, [...rivalNamesFor(s.seed, 3, node.rivals.length)].sort());
    checked = true;
  });
  assert.ok(checked);
});

test('human seat at another index keeps its name; rivals still get the run names', () => {
  const s = createRun(9);
  const m = createMatch({ seed: 1, players: 3, humanIndex: 1, config: { rivalNames: ['Zill', 'Nib'] } });
  assert.equal(m.game.players.find((p) => p.id === 'human').name, 'You');
  assert.deepEqual(m.game.players.filter((p) => p.isAi).sort((a, b) => a.id.localeCompare(b.id)).map((p) => p.name), ['Zill', 'Nib']);
  assert.equal(m.game.config.rivalNames, undefined);
  void s;
});

test('createMatch without rivalNames, or with fewer than rivals, falls back to the defaults', () => {
  const a = createMatch({ seed: 1, players: 3 });
  assert.deepEqual(a.game.players.filter((p) => p.isAi).map((p) => p.name), ['Bram', 'Alys']);
  const b = createMatch({ seed: 1, players: 3, config: { rivalNames: ['Zill'] } });
  assert.deepEqual(b.game.players.filter((p) => p.isAi).map((p) => p.name), ['Zill', 'Alys']);
});

test('lesson match keeps the default names', () => {
  const m = createLessonMatch();
  const ai = m.game.players.filter((p) => p.isAi).map((p) => p.name);
  assert.ok(ai.length >= 1);
  assert.deepEqual(ai, DEFAULTS.slice(0, ai.length));
  assert.ok(!('rivalNames' in m.game.config));
});

// ---------- boss names ----------

const MAPS = ['forest', 'desert', 'mountain'];
/** Seeds 1..60 cover every map (mapIdForSeed is seed mod 3). */
const BOSS_SEEDS = [3, 4, 5, 6, 7, 8, 11, 58];

/** Plays a run along a route (pick(nextIds) chooses each hop), every board won; fn gets (state, node) at each board. */
function walkRoute(seed, pick, fn) {
  let s = createRun(seed);
  for (let i = 0; i < RUN_BOARD_COUNT + 3; i++) {
    const node = runNode(s);
    fn(s, node);
    s = matchResult(s, { won: true, goldAfter: 5 });
    if (s.status === 'won' || s.status === 'lost') return;
    if (stopAfterBoard(s.seed, s.boardIndex) && s.position.phase === 'stop') s = leaveStop(s);
    const nx = branchNextNodes(runMap(s), runNode(s).id);
    if (nx.length === 0) return;
    s = chooseNode(s, pick(nx, runMap(s)));
  }
}
const firstRoute = (nx) => nx[0];
const gauntletRoute = (nx, map) => nx.find((n) => n === 'gauntlet') ?? nx.find((n) => map.nodes.find((m) => m.id === n).links.includes('gauntlet')) ?? nx[0];

function buildBoard(s) {
  const set = matchSetup(s, 0);
  const m = createMatch({ seed: s.seed * 10 + s.boardIndex, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config });
  return { set, m };
}

function bossBoard(seed, pick) {
  let found = null;
  const names = [];
  walkRoute(seed, pick, (s, node) => {
    const { set, m } = buildBoard(s);
    names.push(...m.game.players.filter((p) => p.isAi).map((p) => p.name));
    if (node.boss) found = { s, node, set, m };
  });
  return { found, names };
}

test('boss names: 10 characters or fewer (pool names 8), distinct, not in the pool, one per map', () => {
  assert.deepEqual(Object.keys(BOSS_NAMES).sort(), [...MAPS].sort());
  const vals = Object.values(BOSS_NAMES);
  assert.equal(new Set(vals).size, 3);
  for (const n of vals) { assert.ok(n.length > 0 && n.length <= 10, n); assert.ok(!RIVAL_NAME_POOL.includes(n), n); assert.ok(!DEFAULTS.includes(n), n); }
  assert.deepEqual(MAPS.map(bossNameFor), ['Gorehorn', 'Ssarak', 'Frostbight']);
});

test('mapIdForSeed covers all three maps; each map has a distinct boss name and the documented icon', () => {
  const seen = new Set();
  for (let seed = 1; seed <= 30; seed++) seen.add(mapIdForSeed(seed));
  assert.deepEqual([...seen].sort(), [...MAPS].sort());
  assert.deepEqual([...BRANCH_MAP_IDS].sort(), [...MAPS].sort());
  assert.equal(new Set(MAPS.map(bossNameFor)).size, 3);
  assert.deepEqual(BRANCH_BOSS_ICONS, { forest: 'boss_horned_throne', desert: 'boss_serpent_tomb', mountain: 'boss_ice_citadel' });
  for (const seed of BOSS_SEEDS) assert.equal(generateBranchMap(mapIdForSeed(seed), seed).bossIcon, BRANCH_BOSS_ICONS[mapIdForSeed(seed)]);
});

test('boss board: the boss name sits on the warlord seat (ai1), the other rivals have pool names', () => {
  const maps = new Set();
  for (const seed of BOSS_SEEDS) {
    const { found } = bossBoard(seed, firstRoute);
    assert.ok(found, `seed ${seed} reached the boss`);
    const mapId = mapIdForSeed(seed);
    maps.add(mapId);
    const boss = bossNameFor(mapId);
    assert.equal(found.set.config.rivalNames[0], boss);
    assert.equal(found.set.personas[1], 'warlord', 'node rival 0 is the warlord');
    const ai = found.m.game.players.filter((p) => p.isAi);
    const named = ai.find((p) => p.name === boss);
    assert.ok(named, `seed ${seed}: a seat is named ${boss}`);
    assert.equal(named.id, 'ai1');
    assert.equal(named.persona, 'warlord', `seed ${seed}: ${boss} is the warlord`);
    assert.equal(ai.filter((p) => p.persona === 'warlord').length, 1);
    const others = ai.filter((p) => p !== named).map((p) => p.name);
    assert.equal(others.length, found.node.rivals.length - 1);
    for (const n of others) assert.ok(RIVAL_NAME_POOL.includes(n), n);
  }
  assert.deepEqual([...maps].sort(), [...MAPS].sort());
});

test('boss names never appear on non-boss boards; no name repeats across the whole run including the boss board', () => {
  const bossNames = new Set(Object.values(BOSS_NAMES));
  for (const seed of BOSS_SEEDS) for (const pick of [firstRoute, gauntletRoute]) {
    const { found, names } = bossBoard(seed, pick);
    assert.ok(found);
    assert.equal(new Set(names).size, names.length, `seed ${seed}: ${names.join(',')}`);
    // boards before the boss carry only pool/default names
    const boardNames = [];
    walkRoute(seed, pick, (s, node) => {
      if (node.boss) return;
      boardNames.push(...buildBoard(s).m.game.players.filter((p) => p.isAi).map((p) => p.name));
    });
    for (const n of boardNames) assert.ok(!bossNames.has(n), n);
  }
  for (const s of SEEDS) for (let b = 2; b <= 6; b++) for (const n of rivalNamesFor(s, b, 3)) assert.ok(!bossNames.has(n), n);
});

test('gauntlet route: the boss is board 5 and still carries the territory boss name', () => {
  for (const seed of BOSS_SEEDS) {
    const { found } = bossBoard(seed, gauntletRoute);
    assert.ok(found);
    assert.equal(found.s.boardIndex, RUN_BOARD_COUNT - 1);
    assert.equal(found.set.config.rivalNames[0], bossNameFor(mapIdForSeed(seed)));
    assert.equal(found.m.game.players.find((p) => p.id === 'ai1').name, bossNameFor(mapIdForSeed(seed)));
  }
});

test('boss names are stable: same seed gives the same names on a rebuilt boss board', () => {
  for (const seed of BOSS_SEEDS) {
    const a = bossBoard(seed, firstRoute);
    const b = bossBoard(seed, firstRoute);
    assert.deepEqual(a.names, b.names);
    assert.deepEqual(a.found.set.config.rivalNames, b.found.set.config.rivalNames);
  }
  assert.deepEqual(rivalNamesFor(7, 6, 3, 'Gorehorn'), rivalNamesFor(7, 6, 3, 'Gorehorn'));
  assert.equal(rivalNamesFor(7, 6, 3, 'Gorehorn')[0], 'Gorehorn');
  assert.deepEqual(rivalNamesFor(7, 6, 3, 'Gorehorn').slice(1), rivalNamesFor(7, 6, 3).slice(1));
});

test('DcHud map-selection line is "<boss>: <power> Rule: <name>"; "Boss rule:" is gone from player text', () => {
  const hud = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8');
  assert.ok(hud.includes('`${bossNameFor(run.mapId)}: ${bossPowerText(run.mapId)} Rule: ${plain(rule.name)}`'));
  assert.ok(!hud.includes("'s rule: "));
  assert.ok(!hud.includes('Boss rule:'));
});
