import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GAME_DATA } from '../scripts/core/data.ts';
import { createMatch } from '../scripts/core/matchController.ts';
import {
  RIVAL_NAME_POOL, rivalNamesFor, createRun, runNext, chooseNode, matchResult, leaveStop, matchSetup, runNode, runMap,
  branchNextNodes, stopAfterBoard, createLessonMatch, RUN_BOARD_COUNT,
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
        const want = rivalNamesFor(s.seed, s.boardIndex, node.rivals.length);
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
