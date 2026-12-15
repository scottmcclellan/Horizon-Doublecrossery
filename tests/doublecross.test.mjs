import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIntent, createGame } from '../scripts/core/rules.ts';
import { runConfig, BOSS_RESTRICTIONS, LADDER } from '../scripts/core/runData.ts';

// The Doublecrossery (config.favor): doubles on the roller's own set, in the main phase, cost the roller one piece of that set
// (the one on the landing tile if it has one, else the lowest-numbered one), or the set itself when it has none.
// It stays on under every boss restriction (No Mercy only stops refunds) and on every board of the run ladder.

const PLAYERS = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
const RESTRICTIONS = [null, ...BOSS_RESTRICTIONS.map((r) => r.id)];

/** A game on this run board with seat 0 two tiles before a tile of a set that has another tile, in the main phase, about to roll [d, d]. */
function setup(board, restriction, d = 1, minTiles = 2) {
  const config = runConfig(board, [], [], 0, restriction === null ? [] : [restriction]).config;
  const s = createGame({ seed: 5, players: PLAYERS, config });
  assert.equal(s.config.favor, true, `board ${board} ${restriction}: the Doublecrossery is on`);
  const L = s.spaces.length;
  let T = -1;
  for (let i = 2 * d; i < L - 1 && T < 0; i++) {
    if (s.spaces[i].t === 'prop' && s.spaces.filter((c) => c.t === 'prop' && c.g === s.spaces[i].g).length >= minTiles) T = i;
  }
  assert.ok(T >= 0);
  const g = s.spaces[T].g;
  const others = s.spaces.map((c, j) => (j !== T && c.t === 'prop' && c.g === g ? j : -1)).filter((j) => j >= 0);
  s.turn = 0; s.step = 'await_action'; s.phase = 'main';
  s.owners[g] = 0;
  s.players[0].pos = T - 2 * d;
  s.players[0].coins = 40;
  s.config.scripted = true; s.diceQueue = [d, d];
  if (s.castles === undefined) s.castles = [];
  return { s, T, g, others };
}
const roll = (s) => { const r = applyIntent(s, 0, { type: 'roll' }); assert.ok(r.ok, r.reason); return r; };
const cross = (r) => r.events.filter((e) => e.type === 'doublecross');

for (const restriction of RESTRICTIONS) {
  test(`Doublecrossery under restriction ${restriction}: an ogre, a castle or the set is lost, on every run board`, () => {
    for (let board = 1; board <= LADDER.length; board++) {
      // an ogre on another tile of the set: it goes, the set stays
      {
        const { s, T, g, others } = setup(board, restriction);
        s.reinforced.push(others[0]);
        const r = roll(s);
        const x = cross(r);
        assert.equal(x.length, 1, `board ${board}: one doublecross`);
        assert.equal(x[0].outcome, 'reinforcement_lost');
        assert.equal(x[0].removedTile, others[0]);
        assert.equal(x[0].tile, T);
        assert.deepEqual(r.state.reinforced, []);
        assert.equal(r.state.owners[g], 0);
      }
      // a castle only: it goes, and it was a castle (not in `reinforced`)
      {
        const { s, g, others } = setup(board, restriction);
        s.castles.push(others[0]);
        const r = roll(s);
        const x = cross(r);
        assert.equal(x.length, 1);
        assert.equal(x[0].outcome, 'reinforcement_lost');
        assert.equal(x[0].removedTile, others[0]);
        assert.deepEqual(r.state.castles, []);
        assert.equal(r.state.owners[g], 0);
      }
      // nothing on the set: the set itself is lost
      {
        const { s, g } = setup(board, restriction);
        const r = roll(s);
        const x = cross(r);
        assert.equal(x.length, 1);
        assert.equal(x[0].outcome, 'set_lost');
        assert.equal(x[0].removedTile, null);
        assert.equal(r.state.owners[g], null);
      }
      // not doubles: nothing is lost (the same landing with a 1 and a 2 on the next tile pair is covered by the other tests; here 1+2 moves 3)
      {
        const { s, T } = setup(board, restriction);
        s.players[0].pos = T - 3;
        s.diceQueue = [1, 2];
        if (s.spaces[T].t === 'prop') {
          const r = roll(s);
          assert.equal(cross(r).length, 0, 'no doubles, no doublecross');
        }
      }
    }
  });
}

test('Doublecrossery: the piece on the landing tile goes first, else the lowest-numbered piece of the set (ogres and castles alike)', () => {
  // Rules as they stand (rules.ts land(): hs.includes(tile) ? tile : hs[0], hs = ogres and castles of the set in tile order).
  // The brief said "ogre, else castle"; the engine does not rank the two kinds.
  const { s, T, others } = setup(2, null);
  assert.ok(others.length >= 1);
  s.reinforced.push(T);
  s.castles.push(others[0]);
  const on = roll(s);
  assert.equal(cross(on)[0].removedTile, T, 'landing tile first');
  assert.deepEqual(on.state.castles, [others[0]]);
  // three tiles in the set: a castle and an ogre on the two others, nothing on the landing tile: the lower-numbered one goes
  for (const castleLow of [true, false]) {
    const b = setup(2, null, 1, 3);
    assert.ok(b.others.length >= 2);
    const [lo, hi] = [Math.min(...b.others), Math.max(...b.others)];
    if (castleLow) { b.s.castles.push(lo); b.s.reinforced.push(hi); } else { b.s.reinforced.push(lo); b.s.castles.push(hi); }
    const r = roll(b.s);
    assert.equal(cross(r)[0].removedTile, lo, 'lowest tile first, whichever kind it is');
  }
});

test('Doublecrossery: in the bribe phase doubles on your own set do nothing', () => {
  const { s, g } = setup(2, null);
  s.phase = 'bribe';
  const r = roll(s);
  assert.equal(cross(r).length, 0);
  assert.equal(r.state.owners[g], 0);
});

test('Doublecrossery: favor false (the old No Mercy) would switch it off; no restriction does that now', () => {
  for (const r of BOSS_RESTRICTIONS) assert.ok(!r.changes.some((c) => c.field === 'favor'), r.id);
  const nm = BOSS_RESTRICTIONS.find((r) => r.id === 'no-mercy');
  assert.deepEqual(nm.changes, [{ field: 'refund', op: 'set', value: false }]);
  assert.equal(nm.text, 'Outbid bribes are not refunded.');
});
