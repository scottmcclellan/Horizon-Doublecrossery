import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

const SRC = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8');
const XAML = fs.readFileSync(new URL('../UI/DcHud.xaml', import.meta.url), 'utf8');

// Lift colorIndex + outlineIndex from DcHud.ts text (strip the TS annotations) so the real source is what runs.
const grab = (name) => {
  const i = SRC.indexOf(`function ${name}(`);
  assert.ok(i >= 0, name);
  return SRC.slice(i, SRC.indexOf('\n}\n', i) + 3).replace(/\(([a-z]+): (string|SpaceView)\): number/, '($1)');
};
const {outlineIndex} = new Function('GAME_DATA', `${grab('colorIndex')}\n${grab('outlineIndex')}\nreturn {outlineIndex};`)(GAME_DATA);

function mk(seed, n) {
  return createGame({ seed, players: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: true, persona: 'balanced' })) });
}
const ownerIdx = (view, i) => GAME_DATA.playerColors.indexOf(view.seats?.[0]?.color ?? '') * 0 + i;
void ownerIdx;

test('outlineIndex: pending bid -> bidder, settled -> owner, none -> -1, owner beats bid', () => {
  let sawBid = 0, sawOwned = 0, sawNone = 0;
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    let s = mk(seed, 3);
    const rngs = s.players.map((p) => createBotRng(seed, p.seat));
    const bidSets = new Map(); // space index -> bidder color index
    for (let k = 0; k < 20000 && s.step !== 'over'; k++) {
      const seat = s.turn;
      const r = applyIntent(s, seat, chooseIntent(s, seat, 'balanced', rngs[seat]));
      assert.ok(r.ok);
      s = r.state;
      const v = buildMatchView(s);
      for (const sp of v.spaces) {
        const o = outlineIndex(sp);
        if (sp.ownerColor !== null) {
          assert.equal(o, GAME_DATA.playerColors.indexOf(sp.ownerColor));
          assert.ok(o >= 0);
          sawOwned++;
        } else if (sp.bribe !== null) {
          assert.equal(sp.ownerColor, null);
          assert.equal(sp.bribe.color, s.players[sp.bribe.seat].color);
          assert.equal(o, GAME_DATA.playerColors.indexOf(sp.bribe.color));
          assert.ok(o >= 0);
          assert.equal(s.phase, 'bribe');
          bidSets.set(sp.index, o);
          sawBid++;
        } else {
          assert.equal(o, -1);
          sawNone++;
        }
      }
    }
    // after settle every space with a bid at some point and now owned reports its owner's index
    const fin = buildMatchView(s);
    for (const [idx] of bidSets) {
      const sp = fin.spaces[idx];
      if (sp.ownerColor !== null) assert.equal(outlineIndex(sp), GAME_DATA.playerColors.indexOf(sp.ownerColor));
    }
  }
  console.log(`outline oracle: bid=${sawBid} owned=${sawOwned} none=${sawNone}`);
  assert.ok(sawBid > 0, 'a pending bid was observed');
  assert.ok(sawOwned > 0 && sawNone > 0);
});

test('outlineIndex: owner wins over a (hypothetical) bribe on the same space', () => {
  const [a, b] = GAME_DATA.playerColors;
  assert.equal(outlineIndex({ ownerColor: b, bribe: { color: a } }), 1);
  assert.equal(outlineIndex({ ownerColor: null, bribe: { color: b } }), 1);
  assert.equal(outlineIndex({ ownerColor: null, bribe: null }), -1);
});

test('rules engine never reports a bribe on an owned space (view invariant)', () => {
  const s = mk(1, 3);
  for (const sp of buildMatchView(s).spaces) assert.ok(sp.ownerColor === null || sp.bribe === null);
});

test('XAML: 80 owner Borders at BorderThickness 14, drawn before name pill and seat tags', () => {
  const re = /<Border\b[^>]*Binding s(\d+)O([0-3])\b[^>]*>/g;
  const found = [...XAML.matchAll(re)];
  assert.equal(found.length, 80);
  const keys = new Set(found.map((m) => `${m[1]}_${m[2]}`));
  assert.equal(keys.size, 80);
  for (let n = 0; n < 20; n++) for (let c = 0; c < 4; c++) assert.ok(keys.has(`${n}_${c}`), `s${n}O${c}`);
  for (const m of found) assert.match(m[0], /BorderThickness="14"/);
  for (let n = 0; n < 20; n++) {
    const first = XAML.indexOf(`Binding s${n}O0`);
    const last = XAML.indexOf(`Binding s${n}O3`);
    const pill = [...XAML.matchAll(new RegExp("Binding s" + n + "(Name|L2|T[0-3])[}]", "g"))].map((m) => m.index);
    assert.ok(pill.length > 0, `s${n} text elements`);
    assert.ok(last < Math.min(...pill), `s${n}: owner borders precede name/tag (last O3 ${last} vs first text ${Math.min(...pill)})`);
    assert.ok(first > 0);
  }
});
