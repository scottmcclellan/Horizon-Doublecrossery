// A hash of the full event streams of seeded non-boss matches (real runs, real boards, random person, AI seats). tests/bossPack.test.mjs pins
// the value it had on the last commit before the boss work (git archive of e687fdc), so any change to the AI or rules on non-boss boards shows.
import { createHash } from 'node:crypto';
import { runNode } from '../scripts/core/runData.ts';
import { runBoards, buildMatch, playOut } from './bossHelpers.mjs';

export function nonBossStreamHash(seeds, picks = [0, 9]) {
  const h = createHash('sha256');
  let matches = 0, steps = 0;
  for (const seed of seeds) for (const pick of picks) for (const s of runBoards(seed, pick)) {
    if (runNode(s).boss) continue;
    const m = buildMatch(s, 0, seed * 31 + s.boardIndex);
    const n = playOut(m, seed * 17 + s.boardIndex, (before, evs, seat, human) => {
      h.update(JSON.stringify([seat, human, evs.map((e) => e.event)]));
    });
    h.update(JSON.stringify([m.game.players.map((p) => [p.coins, p.out === true]), m.game.round]));
    matches++; steps += n;
  }
  return { hash: h.digest('hex'), matches, steps };
}
