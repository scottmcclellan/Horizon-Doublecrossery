import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { GAME_DATA } from '../scripts/core/data.ts';
import { createMatch } from '../scripts/core/matchController.ts';
import { LADDER, ladderConfig, BRANCH_MAP_IDS, generateBranchMap } from '../scripts/core/runData.ts';

const dungeon = GAME_DATA.botSeats.map((b) => b.names.dungeon);
const initial = (n) => n.trim().charAt(0).toUpperCase();

test('dungeon rival names: distinct first letters, none starts with Y', () => {
  assert.ok(dungeon.length >= 4);
  const letters = dungeon.map(initial);
  assert.equal(new Set(letters).size, letters.length, letters.join(','));
  assert.ok(!letters.includes('Y'));
  assert.ok(dungeon.includes('Alys'));
});

test('"Ysolde" and "Isolde" appear nowhere in scripts/', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(d, e.name);
    return e.isDirectory() ? walk(p) : [p];
  });
  const root = new URL('../scripts', import.meta.url);
  const hits = walk(root.pathname.replace(/^\/([A-Za-z]:)/, '$1')).filter((f) => /[yi]solde/i.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(hits, []);
});

test('real matches: seat names show distinct initials including the human "Y"', () => {
  const check = (players, personas, seed) => {
    const m = createMatch({ seed, players, personas, theme: 'dungeon' });
    const names = m.game.players.map((p) => p.name);
    assert.ok(names.includes('You'));
    const letters = names.map(initial);
    assert.equal(new Set(letters).size, letters.length, names.join(','));
  };
  for (let b = 1; b <= LADDER.length; b++) {
    const s = ladderConfig(b);
    assert.ok(s.players <= 4);
    check(s.players, s.personas, b);
  }
  let maxRivals = 0;
  for (const id of BRANCH_MAP_IDS) {
    for (const node of generateBranchMap(id, 7).nodes) {
      const r = node.rivals?.length ?? 0;
      maxRivals = Math.max(maxRivals, r);
      if (r > 0) check(1 + r, [undefined, ...node.rivals.map((x) => x.persona)], 3);
    }
  }
  assert.ok(maxRivals <= 3);
});

test('DcHud tab letter comes from the seat name first character; human name is core default "You"', () => {
  const hud = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8');
  assert.ok(hud.includes('sp.ownerName.trim().charAt(0).toUpperCase()'));
  assert.ok(!/humanName/.test(hud));
});
