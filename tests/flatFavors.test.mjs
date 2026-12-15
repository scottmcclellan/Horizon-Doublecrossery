import test from 'node:test';
import assert from 'node:assert/strict';
import { createRun, runNext, chooseNode, leaveStop, matchResult, runNode, favorsForWin, RUN_ECONOMY, RUN_BOARD_COUNT } from '../scripts/core/runData.ts';

// Flat Favors: a won board pays 3 + 1 per rival the person knocked out themselves, whatever the rivals' skill; a lost board pays 0.

function toMatch(s, pick) {
  for (let i = 0; i < 12 && s.status === 'playing'; i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') return s;
    s = nx.kind === 'choose' ? chooseNode(s, nx.options[Math.min(pick, nx.options.length - 1)].id) : leaveStop(s);
  }
  return s;
}

test('a win with 0 / 1 / 2 own knockouts pays 3 / 4 / 5 on every board index and both routes; a loss pays 0', () => {
  const seenBoards = new Set(), skills = new Set();
  for (let seed = 1; seed <= 12; seed++) for (const pick of [0, 9]) {
    let s = createRun(seed);
    while (s.status === 'playing') {
      s = toMatch(s, pick);
      const node = runNode(s);
      for (const r of node.rivals) skills.add(r.skill);
      seenBoards.add(s.boardIndex);
      [[0, 3], [1, 4], [2, 5]].forEach(([kos, pay]) => {
        assert.equal(favorsForWin(s, kos), pay, `board ${s.boardIndex} kos ${kos}`);
        const w = matchResult(s, { won: true, ownKnockouts: kos });
        assert.equal(w.favors - s.favors, pay, `board ${s.boardIndex} kos ${kos}: favors`);
        assert.equal(w.favorsEarned - s.favorsEarned, pay);
      });
      assert.equal(matchResult(s, { won: true }).favors - s.favors, 3, 'no figure: the flat 3');
      const l = matchResult(s, { won: false, ownKnockouts: 2 });
      assert.equal(l.favors, s.favors, `board ${s.boardIndex}: a loss pays nothing`);
      assert.equal(l.favorsEarned, s.favorsEarned);
      s = matchResult(s, { won: true, ownKnockouts: s.boardIndex % 3 });
    }
  }
  for (let b = 1; b <= RUN_BOARD_COUNT; b++) assert.ok(seenBoards.has(b), `board ${b} exercised`);
  assert.deepEqual([...skills].sort(), ['average', 'sharp', 'weak'], 'every rival skill met, none changes the pay');
  assert.equal(RUN_ECONOMY.favorPerWin, 3);
  assert.equal(RUN_ECONOMY.favorPerOwnKnockout, 1);
});
