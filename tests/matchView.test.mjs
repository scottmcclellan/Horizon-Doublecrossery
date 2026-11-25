import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardLayout20, buildMatchView, BOARD_X, BOARD_Y, BOARD_W, BOARD_H, STAGE_W, STAGE_H } from '../scripts/core/matchView.ts';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { createMatch, whoActs, applyHuman, stepAi } from '../scripts/core/matchController.ts';

const here = dirname(fileURLToPath(import.meta.url));
const spritesDir = join(here, '..', 'sprites');
const SEEDS = [1, 2, 3, 4];
const COUNTS = [2, 3, 4];

function mk(seed, n) {
  return createGame({
    seed,
    players: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: i !== 0, persona: i === 0 ? 'balanced' : undefined })),
  });
}

/** Yields (state) for every Nth step of a bot-driven game, including the first and final states. */
function* walk(seed, n, every = 7) {
  let s = mk(seed, n);
  const rngs = s.players.map((p) => createBotRng(seed, p.seat));
  let k = 0;
  yield s;
  while (s.step !== 'over' && k < 20000) {
    const seat = s.turn;
    const r = applyIntent(s, seat, chooseIntent(s, seat, s.players[seat].persona ?? 'balanced', rngs[seat]));
    assert.ok(r.ok);
    s = r.state;
    if (++k % every === 0 || s.step === 'over') yield s;
  }
}

test('boardLayout20: 20 non-overlapping rects inside the board region, U order', () => {
  const L = boardLayout20();
  assert.equal(L.length, 20);
  assert.ok(BOARD_X >= 0 && BOARD_Y >= 0 && BOARD_X + BOARD_W <= STAGE_W && BOARD_Y + BOARD_H <= STAGE_H);
  assert.deepEqual([BOARD_X, BOARD_Y, BOARD_W, BOARD_H], [24, 564, 1032, 1370]);
  L.forEach((r, i) => {
    assert.equal(r.index, i);
    assert.ok(r.w > 0 && r.h > 0);
    assert.ok(r.x >= BOARD_X && r.y >= BOARD_Y && r.x + r.w <= BOARD_X + BOARD_W && r.y + r.h <= BOARD_Y + BOARD_H, `rect ${i} inside board`);
  });
  for (let i = 0; i < 20; i++) {
    for (let j = i + 1; j < 20; j++) {
      const a = L[i], b = L[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.ok(!overlap, `rects ${i} and ${j} overlap`);
    }
  }
  // left column: 0 at bottom ... 9 at top, same x
  for (let i = 0; i < 9; i++) assert.ok(L[i].y > L[i + 1].y, `left ${i} below ${i + 1}`);
  for (let i = 0; i < 10; i++) assert.equal(L[i].x, L[0].x);
  // right column: 10 at top ... 19 at bottom
  for (let i = 10; i < 19; i++) assert.ok(L[i].y < L[i + 1].y, `right ${i} above ${i + 1}`);
  for (let i = 10; i < 20; i++) assert.equal(L[i].x, L[10].x);
  assert.ok(L[10].x > L[0].x);
  // U shape: the ends meet at the top (9 beside 10) and both columns span the same rows
  assert.equal(L[9].y, L[10].y);
  assert.equal(L[0].y, L[19].y);
});

test('boardLayout20 is deterministic and returns fresh objects', () => {
  assert.deepStrictEqual(boardLayout20(), boardLayout20());
  assert.notStrictEqual(boardLayout20()[0], boardLayout20()[0]);
});

test('buildMatchView: structure, sprites, turn, pawns, owners, prompt over full games', () => {
  let views = 0;
  for (const n of COUNTS) {
    for (const seed of SEEDS) {
      for (const s of walk(seed, n)) {
        const before = JSON.stringify(s);
        for (let local = 0; local < n; local++) {
          const v = buildMatchView(s, local);
          const tag = `n=${n} seed=${seed} step=${s.step} local=${local}`;
          views++;
          assert.equal(JSON.stringify(s), before, `state mutated ${tag}`);
          assert.equal(v.spaces.length, 20, tag);
          assert.equal(v.seats.length, n, tag);
          assert.deepStrictEqual(v.spaces.map((x) => x.rect), boardLayout20(), tag);
          v.spaces.forEach((sp, i) => {
            assert.equal(sp.index, i);
            assert.ok(/^cards_[a-z0-9_]+_640$/.test(sp.cardKey), `${sp.cardKey} ${tag}`);
            assert.ok(existsSync(join(spritesDir, sp.cardKey + '.png')), `missing sprite ${sp.cardKey} ${tag}`);
            if (sp.ownerSeat !== null) {
              const g = s.spaces[i].g;
              assert.ok(g, tag);
              assert.equal(s.owners[g], sp.ownerSeat, tag);
              assert.equal(sp.ownerName, s.players[sp.ownerSeat].name);
              assert.equal(sp.ownerColor, s.players[sp.ownerSeat].color);
              assert.equal(sp.bribe, null);
            } else {
              assert.equal(sp.ownerName, null);
              assert.equal(sp.ownerColor, null);
            }
            for (const p of sp.pawns) assert.equal(s.players[p.seat].pos, i, tag);
            assert.equal(sp.isCurrentPlayerHere, sp.pawns.some((p) => p.seat === s.turn));
          });
          // every property tile of an owned set reports that owner
          s.spaces.forEach((sp, i) => {
            if (sp.t === 'prop') {
              const o = s.owners[sp.g];
              assert.equal(v.spaces[i].ownerSeat, o === null || o === undefined ? null : o, tag);
            }
          });
          const placed = v.spaces.flatMap((x) => x.pawns.map((p) => p.seat));
          const all = [...placed, ...v.waitingSeats].sort((a, b) => a - b);
          const alive = s.players.filter((p) => !p.out).map((p) => p.seat);
          assert.deepStrictEqual(all, alive, `pawn accounting ${tag}`);
          const turns = v.seats.filter((x) => x.isTurn).length;
          assert.equal(turns, s.step === 'over' ? 0 : 1, `isTurn count ${tag}`);
          assert.equal(v.seats.filter((x) => x.isLocal).length, 1);
          assert.equal(v.seats.find((x) => x.isLocal).seat, local);
          v.seats.forEach((x, i) => {
            assert.equal(x.seat, i);
            assert.equal(x.gold, s.players[i].coins);
            assert.equal(x.isOut, s.players[i].out);
          });
          const mine = s.step === 'prompt' && s.prompt && s.prompt.seat === local;
          if (mine) {
            assert.equal(v.prompt, s.prompt.kind, tag);
            assert.ok(v.promptData, tag);
          } else {
            assert.equal(v.prompt, null, `prompt must be null ${tag}`);
            assert.equal(v.promptData, null);
          }
        }
      }
    }
  }
  assert.ok(views > 200, `only ${views} views checked`);
});

test('buildMatchView: prompt is non-null only for the prompted local seat (seen at least once)', () => {
  let seen = 0;
  for (const s of walk(5, 3, 1)) {
    if (s.step !== 'prompt' || !s.prompt) continue;
    for (let local = 0; local < 3; local++) {
      const v = buildMatchView(s, local);
      if (local === s.prompt.seat) { seen++; assert.equal(v.prompt, s.prompt.kind); } else assert.equal(v.prompt, null);
    }
  }
  assert.ok(seen > 0);
});

test('buildMatchView with live config: built castle shows as hasCastle on the right space; view is pure', () => {
  let sawCastle = 0;
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const m = createMatch({ seed, players: 3, humanIndex: 0, personas: ['balanced', 'careful', 'bold'] });
    let k = 0;
    while (whoActs(m) && k++ < 20000) {
      const g = m.game;
      const castles = g.castles ?? [];
      if (castles.length && k % 3 === 0) {
        const before = JSON.stringify(g);
        for (let local = 0; local < 3; local++) {
          const v = buildMatchView(g, local);
          assert.equal(JSON.stringify(g), before, 'state mutated');
          v.spaces.forEach((sp, i) => assert.equal(sp.hasCastle, castles.includes(i), `seed ${seed} space ${i}`));
          assert.equal(v.seats.reduce((a, x) => a + x.castlesPlaced, 0), castles.filter((t) => g.owners[g.spaces[t].g] != null).length);
        }
        sawCastle++;
      }
      if (whoActs(m).human) {
        const rng = createBotRng(seed, m.humanSeat);
        rng.setState(m.botRng[m.humanSeat]);
        const it = chooseIntent(g, m.humanSeat, 'balanced', rng);
        m.botRng[m.humanSeat] = rng.getState();
        assert.ok(applyHuman(m, it).ok);
      } else stepAi(m);
    }
  }
  assert.ok(sawCastle > 0, 'no castle observed');
});
