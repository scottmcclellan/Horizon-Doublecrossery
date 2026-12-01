import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, whoActs, applyHuman, stepAi } from '../scripts/core/matchController.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';

// Regression: the Dungeon Run (12 space) match crashed in buildMatchView ("Cannot read properties of undefined (reading 't')")
// because it looped 20 spaces over a 12 entry board. The HUD indexes view.spaces by slotToSpace, so the view must have exactly boardLen spaces.
const SPACE_FIELDS = ['index', 'cardKey', 'name', 'setColor', 'ownerColor', 'ogres', 'hasCastle', 'pawns', 'isCurrentPlayerHere'];

function check(view, L) {
  assert.equal(view.spaces.length, L);
  view.spaces.forEach((sp, i) => {
    assert.ok(sp, `space ${i} defined`);
    assert.equal(sp.index, i);
    for (const f of SPACE_FIELDS) assert.ok(f in sp, `field ${f}`);
    assert.equal(typeof sp.cardKey, 'string');
    assert.equal(typeof sp.name, 'string');
    assert.ok(Array.isArray(sp.pawns));
  });
  assert.ok(view.seats.length >= 2);
}

for (const L of [12, 16, 20]) {
  test(`buildMatchView on a ${L} space Dungeon Run style match, 20 seeds, through first moves`, () => {
    for (let k = 0; k < 20; k++) {
      const m = createMatch({
        seed: 20000 + k,
        players: 2,
        personas: [undefined, 'cautious'],
        config: { boardLen: L, siege: false, maxRounds: 8, sideCards: 'none', bailout: true },
      });
      assert.equal(m.game.spaces.length, L);
      check(buildMatchView(m.game, m.humanSeat), L);
      for (let n = 0; n < 40; n++) {
        const a = whoActs(m);
        if (!a) break;
        if (a.kind === 'ai') stepAi(m);
        else break;
        check(buildMatchView(m.game, m.humanSeat), L);
      }
    }
  });
}
