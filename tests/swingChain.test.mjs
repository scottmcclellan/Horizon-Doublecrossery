import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIntent, createGame, legalIntents, swingTargetOf } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

// Chain Swing rule (2026-12-17): a swing that lands on another swing space forces a second swing that may not go back to any
// space already swung from in the chain (`barred`); with no target left the pawn stays. A move_choice step onto a swing does nothing.

const PLAYERS = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'c', name: 'C' }];
const L = 20;

/** A bare 3-seat board of 20 set tiles; `swings` and `moves` ({tile: dir}) are placed by hand; seat 0 stands on `pos`, ready to roll. */
function build({ swings = [5, 6], moves = {}, pos = 3, across = false } = {}) {
  const s = createGame({ seed: 7, players: PLAYERS, config: { castles: false, swingAcross: across, layaway: false, sideCards: 'none', boardLen: L } });
  for (const t of swings) s.spaces[t] = { t: 'swing', k: 0 };
  for (const [t, dir] of Object.entries(moves)) s.spaces[Number(t)] = { t: 'move', dir };
  s.turn = 0; s.step = 'await_action'; s.phase = 'main';
  s.players[0].pos = pos;
  return s;
}
const roll = (s, a, b) => {
  const t = structuredClone(s);
  t.config.scripted = true; t.diceQueue = [a, b];
  const r = applyIntent(t, 0, { type: 'roll' });
  assert.ok(r.ok, r.reason);
  return r;
};
const swing = (s, dir) => applyIntent(s, 0, { type: 'swing', dir });
const dirs = (s) => legalIntents(s, 0).filter((l) => l.type === 'swing').map((l) => l.dir).sort();

test('a normal landing on a Chain Swing prompts with no barred list and offers ahead and back', () => {
  const r = roll(build({ swings: [5] }), 1, 1);
  const pr = r.state.prompt;
  assert.equal(pr.kind, 'swing');
  assert.equal(pr.tile, 5);
  assert.equal(pr.barred, undefined);
  assert.deepEqual(dirs(r.state), [-1, 1]);
});

test('swinging from A onto the adjacent Chain Swing B prompts on B with A barred, and the way back to A is not offered', () => {
  const landed = roll(build(), 1, 1).state; // lands on 5 (A)
  const r = swing(landed, 1);
  assert.ok(r.ok, r.reason);
  const pr = r.state.prompt;
  assert.equal(r.state.step, 'prompt');
  assert.equal(pr.kind, 'swing');
  assert.equal(pr.tile, 6);
  assert.deepEqual(pr.barred, [5]);
  assert.equal(r.state.players[0].pos, 6);
  assert.deepEqual(dirs(r.state), [1], 'only ahead (7); back (5) is barred');
  assert.equal(swingTargetOf(pr, -1), null);
  assert.equal(swingTargetOf(pr, 1), 7);
});

test('the barred direction is rejected by applyIntent', () => {
  const chained = swing(roll(build(), 1, 1).state, 1).state;
  const r = swing(chained, -1);
  assert.equal(r.ok, false);
  assert.match(r.reason, /cannot swing back to the chain swing you came from/);
});

test('taking the remaining direction ends the chain: pawn lands on the plain space, no further swing prompt', () => {
  const chained = swing(roll(build(), 1, 1).state, 1).state;
  const r = swing(chained, 1);
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.players[0].pos, 7);
  assert.notEqual(r.state.prompt?.kind, 'swing');
  assert.ok(r.events.some((e) => e.type === 'moved' && e.via === 'swing'));
});

test('chain in the other direction: B barred when swinging back from the higher swing', () => {
  const landed = roll(build({ pos: 4 }), 1, 1).state; // lands on 6
  assert.equal(landed.prompt.tile, 6);
  const chained = swing(landed, -1).state; // onto 5
  assert.equal(chained.prompt.tile, 5);
  assert.deepEqual(chained.prompt.barred, [6]);
  assert.deepEqual(dirs(chained), [-1]);
});

test('three consecutive swings: the chain keeps growing barred, and the pawn ends on a plain space', () => {
  const landed = roll(build({ swings: [5, 6, 7] }), 1, 1).state;
  const a = swing(landed, 1).state;
  assert.deepEqual(a.prompt.barred, [5]);
  const b = swing(a, 1).state;
  assert.equal(b.prompt.tile, 7);
  assert.deepEqual(b.prompt.barred, [5, 6]);
  assert.deepEqual(dirs(b), [1]);
  const c = swing(b, 1);
  assert.ok(c.ok);
  assert.equal(c.state.players[0].pos, 8);
  assert.notEqual(c.state.prompt?.kind, 'swing');
});

test('no target left: both directions barred leaves the pawn in place with no prompt', () => {
  // Swing spaces 5, 6 on a board with only these two neighbours swinging: construct a ring-like pocket by making the chain
  // run around swing spaces 5 and 6 where 7 and 4 are also swings that were already swung from (barred set by hand).
  const s = build({ swings: [4, 5, 6, 7] });
  s.players[0].pos = 5;
  s.step = 'prompt';
  s.prompt = { kind: 'swing', seat: 0, tile: 5, ahead: 6, back: 4, barred: [7] };
  // swing ahead onto 6: its ahead (7) is barred, back (5) is barred -> no target, pawn stays on 6, no prompt
  const r = swing(s, 1);
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.players[0].pos, 6);
  assert.equal(r.state.prompt, null);
  assert.notEqual(r.state.step, 'prompt');
});

test('swing across onto the other swing chains with the origin barred', () => {
  // L=20: across of 5 is 14
  const s = build({ swings: [5, 14], across: true });
  const landed = roll(s, 1, 1).state;
  assert.equal(landed.prompt.tile, 5);
  assert.equal(landed.prompt.across, 14);
  const r = swing(landed, 0);
  assert.ok(r.ok, r.reason);
  const pr = r.state.prompt;
  assert.equal(pr.kind, 'swing');
  assert.equal(pr.tile, 14);
  assert.deepEqual(pr.barred, [5]);
  assert.equal(pr.across, 5);
  assert.deepEqual(dirs(r.state), [-1, 1], 'across (back to 5) is barred');
  assert.equal(swing(r.state, 0).ok, false);
});

test('AI: chooseIntent on a chained prompt never picks a barred direction (many seeds, every persona)', () => {
  const personas = Object.keys(GAME_DATA.personas);
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const chained = swing(roll(build({ across: seed % 2 === 0 }), 1, 1).state, 1).state;
    assert.equal(chained.prompt.kind, 'swing');
    for (const persona of personas) {
      const it = chooseIntent(chained, 0, persona, createBotRng(seed, 0));
      assert.equal(it.type, 'swing');
      assert.notEqual(it.dir, -1, `seed ${seed} ${persona}: back to the barred swing`);
      assert.ok(swing(chained, it.dir).ok, `seed ${seed} ${persona}`);
      checked++;
    }
  }
  assert.ok(checked >= 40 * personas.length);
});

test('a swing onto a move space still does nothing further', () => {
  const s = build({ swings: [5], moves: { 6: 1 } });
  const landed = roll(s, 1, 1).state;
  const r = swing(landed, 1);
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.players[0].pos, 6);
  assert.equal(r.state.prompt, null);
  assert.notEqual(r.state.step, 'prompt');
});

test('a move_choice (Cave-In) step onto a swing space forces the swing, like a dice arrival', () => {
  const s = build({ swings: [6], moves: { 5: 1 } });
  const landed = roll(s, 1, 1).state;
  assert.equal(landed.prompt.kind, 'move_choice');
  const r = applyIntent(landed, 0, { type: 'move_choice', move: true });
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.players[0].pos, 6);
  assert.equal(r.state.step, 'prompt');
  assert.equal(r.state.prompt.kind, 'swing');
  assert.equal(r.state.prompt.tile, 6);
  assert.deepEqual(dirs(r.state), [-1, 1]);
  assert.equal(applyIntent(r.state, 0, { type: 'pass' }).ok, false, 'cannot skip the swing');
  const after = swing(r.state, 1);
  assert.ok(after.ok, after.reason);
  assert.equal(after.state.players[0].pos, 7);
});

test('Cave-In backwards onto a swing forces it, and the swing chains onto a second swing', () => {
  const s = build({ swings: [4, 3], moves: { 5: -1 } });
  const landed = roll(s, 1, 1).state;
  const r = applyIntent(landed, 0, { type: 'move_choice', move: true });
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.prompt.kind, 'swing');
  assert.equal(r.state.prompt.tile, 4);
  const chained = swing(r.state, -1);
  assert.ok(chained.ok, chained.reason);
  assert.equal(chained.state.prompt.kind, 'swing');
  assert.deepEqual(chained.state.prompt.barred, [4]);
});

test('declining the Cave-In (paying the fee) opens no swing; a bot on a Cave-In move onto a swing is prompted to swing', () => {
  const s = build({ swings: [6], moves: { 5: 1 } });
  const landed = roll(s, 1, 1).state;
  const stay = applyIntent(landed, 0, { type: 'move_choice', move: false });
  assert.ok(stay.ok, stay.reason);
  assert.equal(stay.state.players[0].pos, 5);
  assert.equal(stay.state.prompt, null);
  const moved = applyIntent(landed, 0, { type: 'move_choice', move: true }).state;
  for (const persona of Object.keys(GAME_DATA.personas)) {
    const it = chooseIntent(moved, 0, persona, createBotRng(3, 0));
    assert.equal(it.type, 'swing', persona);
    assert.ok(swing(moved, it.dir).ok, persona);
  }
});

test('the classic (dungeon) edition lucky bigName is "Treasure Trove"', () => {
  assert.equal(GAME_DATA.editions.dungeon.lucky.bigName, 'Treasure Trove');
});

test('player text says "doublecrossery" (one word), never "double cross", "double-cross" or "doublecross"', async () => {
  const { COACH_TEMPLATES, HINT_TEMPLATES } = await import('../scripts/core/tutorial/coach-text.ts');
  const RD = await import('../scripts/core/runData.ts');
  // Coverage limit: deep string scan of GAME_DATA, the coach and hint templates, and these runData string tables (not LADDER, whose
  // unused `reasoning` field is skipped, and not code comments or identifiers/event kinds such as 'doublecross').
  const tables = {
    GAME_DATA, COACH_TEMPLATES, HINT_TEMPLATES,
    DOUBLE_CROSS_LINE: RD.DOUBLE_CROSS_LINE, LESSON_DONE_LINE: RD.LESSON_DONE_LINE, LESSON_TOLL_PAID_TEXT: RD.LESSON_TOLL_PAID_TEXT,
    LESSON_TEXT: RD.LESSON_TEXT, LESSON_CARDS: RD.LESSON_CARDS, LESSON_WELCOME_CARD: RD.LESSON_WELCOME_CARD, BOSS_PACK_TEXT: RD.BOSS_PACK_TEXT,
    POWER_UPS: RD.POWER_UPS, COIN_PURSE: RD.COIN_PURSE, PERMANENT_ITEMS: RD.PERMANENT_ITEMS, PAWN_SKINS: RD.PAWN_SKINS, BOSS_RESTRICTIONS: RD.BOSS_RESTRICTIONS,
  };
  const bad = [];
  let scanned = 0;
  (function walk(v, path) {
    if (typeof v === 'string') { scanned++; if (/double[ -]?cross(?!ery)/i.test(v)) bad.push(`${path}: ${v}`); }
    else if (v && typeof v === 'object') for (const k of Object.keys(v)) walk(v[k], path + '/' + k);
  })(tables, '');
  assert.ok(scanned > 500, `scan reached the tables (${scanned} strings)`);
  assert.deepEqual(bad, []);
});
