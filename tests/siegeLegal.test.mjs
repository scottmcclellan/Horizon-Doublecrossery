import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIntent, createGame, legalIntents, siegeOptions } from '../scripts/core/rules.ts';
import { adjacentSets } from '../scripts/core/deal.ts';
import { LADDER, ladderConfig } from '../scripts/core/runData.ts';

// 2026-12-10: siege legality and castle legality, pinned against the web rules (D:\ACode\MPGames\...\src\rules.ts, which this
// port matches line for line). Siege needs: main phase, a set the seat owns that holds an ogre, a rival-owned set touching it
// (tile ahead, behind, or straight across the U board: i, i+-1, L-1-i), fee + 2 coins in hand, and no attack yet this turn.

const PLAYERS = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
const L = 20;

/** A bare 20-tile board (props only) in the main phase, seat 0 to act. */
function build(config = {}) {
  const s = createGame({ seed: 7, players: PLAYERS, config: { siege: true, layaway: false, sideCards: 'none', boardLen: L, ...config } });
  assert.ok(s.spaces.every((c) => c.t === 'prop'));
  s.turn = 0; s.step = 'await_action'; s.phase = 'main';
  return s;
}

/** The set id on tile i. */
const setAt = (s, i) => s.spaces[i].g;
/** Gives tile i's set to `seat` (and an ogre on tile i when `ogre`). */
function own(s, i, seat, ogre = false) {
  s.owners[setAt(s, i)] = seat;
  if (ogre) s.reinforced.push(i);
}
/** Every pair of tiles of two different sets that touch by the i, i+-1, L-1-i rule. */
function touchingPairs(s) {
  const out = [];
  for (let i = 0; i < L; i++) for (const j of [i - 1, i + 1, L - 1 - i]) {
    if (j >= 0 && j < L && s.spaces[j].g !== s.spaces[i].g) out.push([i, j]);
  }
  return out;
}

test('siege is legal for every touching pair: ahead, behind, across, including 9/10 (top) and 0/19 (bottom)', () => {
  const base = build();
  const pairs = touchingPairs(base);
  assert.ok(pairs.some(([i, j]) => j === L - 1 - i), 'board has across pairs');
  assert.ok(pairs.some(([i, j]) => Math.abs(i - j) === 1), 'board has ahead/behind pairs');
  for (const [i, j] of pairs) {
    const s = build();
    own(s, i, 0, true);
    own(s, j, 1);
    s.players[0].coins = 3; // fee 1 + 2 left
    const opts = siegeOptions(s, 0);
    assert.ok(opts.some((o) => o.from === setAt(s, i) && o.to === setAt(s, j)), `tile ${i} attacks tile ${j}`);
    assert.ok(legalIntents(s, 0).some((l) => l.type === 'siege' && l.to === setAt(s, j)), `legalIntents offers ${i} -> ${j}`);
  }
});

test('the ends of the U touch: tile 9 with 10 and tile 0 with 19 are adjacent sets when they differ', () => {
  const s = build();
  for (const [i, j] of [[9, 10], [0, 19]]) {
    if (setAt(s, i) === setAt(s, j)) continue;
    assert.ok(adjacentSets(s.spaces, setAt(s, i)).includes(setAt(s, j)));
    assert.ok(adjacentSets(s.spaces, setAt(s, j)).includes(setAt(s, i)));
  }
});

test('siege is never offered for non-touching sets, own sets, unowned sets, or an attacker set without an ogre', () => {
  const base = build();
  const sets = [...new Set(base.spaces.map((c) => c.g))];
  for (const a of sets) {
    const touching = new Set(adjacentSets(base.spaces, a));
    const ai = base.spaces.findIndex((c) => c.g === a);
    for (const h of sets) {
      if (h === a) continue;
      const hi = base.spaces.findIndex((c) => c.g === h);
      const s = build();
      own(s, ai, 0, true);
      own(s, hi, 1);
      s.players[0].coins = 10;
      const got = siegeOptions(s, 0).some((o) => o.from === a && o.to === h);
      assert.equal(got, touching.has(h), `${a} -> ${h}`);
    }
  }
  const [i, j] = touchingPairs(base)[0];
  const noOgre = build(); own(noOgre, i, 0, false); own(noOgre, j, 1); noOgre.players[0].coins = 10;
  assert.deepEqual(siegeOptions(noOgre, 0), []);
  const mine = build(); own(mine, i, 0, true); own(mine, j, 0); mine.players[0].coins = 10;
  assert.deepEqual(siegeOptions(mine, 0), []);
  const unowned = build(); own(unowned, i, 0, true); unowned.players[0].coins = 10;
  assert.deepEqual(siegeOptions(unowned, 0), []);
});

test('fee and reserve: needs fee + 2 coins; seat fee delta and fee 0 move the line', () => {
  const [i, j] = touchingPairs(build())[0];
  const at = (coins, config = {}) => { const s = build(config); own(s, i, 0, true); own(s, j, 1); s.players[0].coins = coins; return siegeOptions(s, 0).length; };
  assert.equal(at(3), 1);
  assert.equal(at(2), 0);
  assert.equal(at(2, { siegeFee: 0 }), 1);
  assert.equal(at(1, { siegeFee: 0 }), 0);
  assert.equal(at(2, { seatMods: { 0: { siegeFeeDelta: -1 }, 1: { siegeFeeDelta: -1 }, 2: { siegeFeeDelta: -1 } } }), 1);
});

test('once per turn: no siege after attacking, in the bribe phase, when out, or off the action step; a new turn resets it', () => {
  const [i, j] = touchingPairs(build())[0];
  const ready = () => { const s = build(); own(s, i, 0, true); own(s, j, 1); s.players[0].coins = 10; return s; };
  const has = (s) => legalIntents(s, 0).some((l) => l.type === 'siege');
  assert.ok(has(ready()));
  const attacked = ready(); attacked.attacked = true;
  assert.ok(!has(attacked));
  const bribe = ready(); bribe.phase = 'bribe';
  assert.ok(!has(bribe));
  const off = build(); off.config.siege = false; own(off, i, 0, true); own(off, j, 1);
  assert.ok(!has(off));
  const s = ready();
  const o = siegeOptions(s, 0)[0];
  const r = applyIntent(s, 0, { type: 'siege', from: o.from, to: o.to });
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.attacked, true);
  assert.equal(r.state.step, 'await_roll');
  const again = applyIntent({ ...r.state, step: 'await_action' }, 0, { type: 'siege', from: o.from, to: o.to });
  assert.equal(again.ok, false);
});

// ---- castles ----

/** Seat 0 at tile 0 with a scripted 1+2 roll onto tile 3, a set it owns (not a double, which would be a doublecross). */
function landOnOwn(config, coins) {
  const s = build(config);
  own(s, 3, 0);
  s.players[0].pos = 0;
  s.players[0].coins = coins;
  s.config.scripted = true; s.diceQueue = [1, 2];
  const r = applyIntent(s, 0, { type: 'roll' });
  assert.ok(r.ok, r.reason);
  return r.state;
}

test('castle is offered on landing on your own bare tile when castles are on and coins > castle price', () => {
  const s = landOnOwn({ castles: true }, 10);
  assert.equal(s.step, 'prompt');
  assert.equal(s.prompt.kind, 'reinforce');
  assert.equal(s.prompt.castlePrice, 3);
  assert.ok(legalIntents(s, 0).some((l) => l.type === 'reinforce' && l.castle === true));
  const built = applyIntent(s, 0, { type: 'reinforce', castle: true });
  assert.ok(built.ok, built.reason);
  assert.deepEqual(built.state.castles, [3]);
  assert.equal(built.state.players[0].coins, 7);
});

test('castle is not offered when castles are off, or with coins <= price; the ogre stays offered', () => {
  const off = landOnOwn({ castles: false }, 10);
  assert.equal(off.prompt.castlePrice, undefined);
  assert.ok(!legalIntents(off, 0).some((l) => l.type === 'reinforce' && l.castle === true));
  assert.ok(legalIntents(off, 0).some((l) => l.type === 'reinforce' && !l.castle));
  const poor = landOnOwn({ castles: true }, 3);
  assert.ok(!legalIntents(poor, 0).some((l) => l.type === 'reinforce' && l.castle === true));
});

test('run ladder: castles and sieges are on for every board (owner decision, runData.ts BASE_RULES)', () => {
  assert.deepEqual(LADDER.map((b) => b.config.castles === true), LADDER.map(() => true));
  assert.deepEqual(LADDER.map((b) => b.config.siege === true), LADDER.map(() => true));
  for (let b = 1; b <= LADDER.length; b++) {
    assert.equal(ladderConfig(b).config.castles, true);
    assert.equal(ladderConfig(b).config.siege, true);
  }
});
