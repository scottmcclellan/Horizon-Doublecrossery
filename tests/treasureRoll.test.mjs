import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyIntent, createRng } from '../scripts/core/rules.ts';
import { createMatch, whoActs, stepAi, applyHuman, saveMatch, loadMatch, matchResult as playResult } from '../scripts/core/matchController.ts';
import { chooseIntent } from '../scripts/core/ai.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { createLessonMatch, matchSetup, RUN_ECONOMY, runNode } from '../scripts/core/runData.ts';
import { runBoards, buildMatch, clone } from './bossHelpers.mjs';

// Treasure roll: on run boards a lucky chamber rolls one die (the same drawDie path as the siege dice) and pays config.treasureTable[roll - 1].
const TABLE = [1, 1, 1, 2, 2, 3];
const PL = [{ id: 'h', name: 'Hu' }, { id: 'a', name: 'Ai', isAi: true }, { id: 'b', name: 'Bo', isAi: true }];

const luckyTile = (g) => g.spaces.findIndex((c, i) => c.t === 'lucky' && i >= 3);
/** A real run board that has a lucky chamber past tile 2 (route 0, seed 3, board 3). */
const luckyRunState = () => runBoards(3, 0)[2];
/** `seat` is two dice (1 + 2) before the first lucky chamber, awaiting its roll; the queue holds `faces` for the treasure die(s) after the roll dice. */
function scene({ seed = 3, table = TABLE, faces = [], seat = 0 } = {}) {
  if (table === null) table = undefined;
  const config = { sideCards: ['lucky', 'tough'], boardLen: 24 };
  if (table !== undefined) config.treasureTable = table;
  const g = createGame({ seed, players: PL, config, diceQueue: [1, 2, ...faces] });
  const tile = luckyTile(g);
  assert.ok(tile >= 3, 'board has a lucky chamber');
  g.turn = seat; g.step = 'await_action'; g.prompt = null; g.attacked = false; g.phase = 'main';
  g.players[seat].pos = tile - 3; g.players[seat].laps = 1;
  return { g, tile };
}
const luckies = (evs) => evs.filter((e) => e.type === 'lucky');
const rollIt = (g, seat) => { const r = applyIntent(g, seat, { type: 'roll' }); assert.ok(r.ok, r.reason); return r; };

test('each scripted face 1..6 pays exactly 1,1,1,2,2,3; coins rise by that; the event carries roll, table and amount === table[roll - 1]', () => {
  for (let face = 1; face <= 6; face++) {
    const { g, tile } = scene({ faces: [face] });
    const before = g.players[0].coins;
    const r = rollIt(g, 0);
    const l = luckies(r.events);
    assert.equal(l.length, 1, `face ${face}: one lucky event`);
    assert.deepEqual(l[0], { type: 'lucky', seat: 0, tile, amount: TABLE[face - 1], roll: face, table: TABLE });
    assert.equal(l[0].amount, l[0].table[l[0].roll - 1]);
    assert.equal(r.state.players[0].coins - before, TABLE[face - 1], `face ${face}: coins`);
    assert.equal(r.state.diceQueue.length, 0, 'the treasure die consumed exactly one queue entry');
  }
});

test('the table in the event is a copy: mutating it changes neither the config nor a later payout', () => {
  const { g } = scene({ faces: [6, 6] });
  const r = rollIt(g, 0);
  const ev = luckies(r.events)[0];
  assert.notEqual(ev.table, r.state.config.treasureTable);
  ev.table[5] = 99; ev.table.fill(0);
  assert.deepEqual(r.state.config.treasureTable, TABLE);
  // land on the lucky chamber again with face 6 on the same state
  const g2 = r.state;
  g2.turn = 0; g2.step = 'await_action'; g2.prompt = null; g2.phase = 'main'; g2.players[0].pos = luckyTile(g2) - 3; g2.diceQueue = [1, 2, 6];
  const before = g2.players[0].coins;
  const r2 = rollIt(g2, 0);
  assert.equal(luckies(r2.events)[0].amount, 3);
  assert.equal(r2.state.players[0].coins - before, 3);
});

test('an AI lander is paid by the same table (stepAi on a real run match, scripted die)', () => {
  let paid = 0;
  for (const face of [1, 4, 6]) {
    const s0 = luckyRunState();
    const m = buildMatch(s0, 0, 77);
    const g = m.game;
    const ai = g.players.find((p) => p.isAi).seat;
    const tile = luckyTile(g);
    assert.ok(tile >= 3);
    g.config.scripted = true; g.diceQueue = [1, 2, face];
    g.turn = ai; g.step = 'await_action'; g.prompt = null; g.attacked = false; g.phase = 'main';
    g.players[ai].pos = tile - 3; g.players[ai].laps = 1;
    const before = g.players[ai].coins;
    assert.deepEqual(whoActs(m), { seat: ai, human: false });
    const evs = stepAi(m).map((e) => e.event);
    const l = luckies(evs);
    if (l.length === 0) continue; // the AI chose another opening intent; the per-seat test covers a direct roll
    paid++;
    assert.equal(l[0].roll, face);
    assert.equal(l[0].amount, TABLE[face - 1]);
    assert.equal(m.game.players[ai].coins - before, TABLE[face - 1]);
  }
  assert.ok(paid >= 2, `the AI rolled on ${paid} of 3 tries`);
});

test('a lander of every seat (person and both AI seats) draws from the same table', () => {
  for (const seat of [0, 1, 2]) {
    const { g } = scene({ faces: [5], seat });
    const before = g.players[seat].coins;
    const r = rollIt(g, seat);
    assert.deepEqual(luckies(r.events).map((e) => [e.seat, e.roll, e.amount]), [[seat, 5, 2]]);
    assert.equal(r.state.players[seat].coins - before, 2);
  }
});

test('over 1800 seeded landings: faces roughly uniform, mean payout about 1.67', () => {
  const counts = [0, 0, 0, 0, 0, 0];
  let sum = 0, n = 0;
  for (let seed = 1; seed <= 1800; seed++) {
    const config = { sideCards: ['lucky', 'tough'], boardLen: 24, treasureTable: TABLE };
    const g = createGame({ seed, players: PL, config, diceQueue: [1, 2] }); // the queue empties after the roll dice, so the treasure die comes from the rng
    const tile = luckyTile(g);
    if (tile < 3) continue;
    g.turn = 0; g.step = 'await_action'; g.phase = 'main'; g.players[0].pos = tile - 3; g.players[0].laps = 1;
    const l = luckies(rollIt(g, 0).events)[0];
    counts[l.roll - 1]++; sum += l.amount; n++;
  }
  assert.ok(n > 1500, `landings ${n}`);
  for (const c of counts) assert.ok(c > n / 6 * 0.8 && c < n / 6 * 1.2, `face counts ${counts}`);
  assert.ok(Math.abs(sum / n - 10 / 6) < 0.08, `mean ${sum / n}`);
});

test('without config.treasureTable the event has no roll or table and pays the card amount; the dice queue is untouched', () => {
  const { g, tile } = scene({ table: null, faces: [6] });
  assert.equal(g.config.treasureTable, undefined);
  const amt = g.spaces[tile].amt;
  assert.ok(amt >= 1);
  const before = g.players[0].coins;
  const r = rollIt(g, 0);
  assert.deepEqual(luckies(r.events), [{ type: 'lucky', seat: 0, tile, amount: amt }]);
  assert.equal('roll' in luckies(r.events)[0], false);
  assert.equal(r.state.players[0].coins - before, amt);
  assert.deepEqual(r.state.diceQueue, [6], 'no die drawn');
});

test('a malformed table (wrong length) falls back to the card amount without throwing and without drawing a die', () => {
  for (const table of [[], [1], [1, 1, 1, 2, 2], [1, 1, 1, 2, 2, 3, 3]]) {
    const { g, tile } = scene({ table, faces: [6] });
    const amt = g.spaces[tile].amt;
    let r;
    assert.doesNotThrow(() => { r = rollIt(g, 0); });
    assert.deepEqual(luckies(r.events), [{ type: 'lucky', seat: 0, tile, amount: amt }], `table length ${table.length}`);
    assert.deepEqual(r.state.diceQueue, [6]);
  }
});

test('every run board 1-6 on both routes, boss included, carries the table; the lesson board does not', () => {
  let boards = 0, bosses = 0; const seen = new Set();
  for (const pick of [0, 9]) for (const s of runBoards(5, pick)) {
    const set = matchSetup(s, 0);
    assert.deepEqual(set.config.treasureTable, TABLE, `board ${s.boardIndex}`);
    assert.notEqual(set.config.treasureTable, RUN_ECONOMY.treasureTable, 'a copy, not the shared array');
    const m = buildMatch(s, 0);
    assert.deepEqual(m.game.config.treasureTable, TABLE);
    boards++; seen.add(s.boardIndex); if (runNode(s).boss) bosses++;
  }
  assert.ok(boards >= 10 && bosses === 2, `${boards} boards, ${bosses} bosses`);
  assert.deepEqual([...seen].sort(), [1, 2, 3, 4, 5, 6], 'boards 1-6 all seen');
  const lesson = createLessonMatch();
  assert.equal(lesson.game.config.treasureTable, undefined);
  assert.equal(RUN_ECONOMY.treasureTable.length, 6);
});

test('run boards: the chamber shows "+1 to +3"; no table keeps "+amt"; the lesson shows the card amount', () => {
  const m = buildMatch(luckyRunState(), 0);
  const i = luckyTile(m.game);
  assert.equal(buildMatchView(m.game, 0).spaces[i].sideText, '+1 to +3');
  const { g, tile } = scene({ table: null });
  assert.equal(buildMatchView(g, 0).spaces[tile].sideText, `+${g.spaces[tile].amt}`);
  const lesson = createLessonMatch();
  const li = lesson.game.spaces.findIndex((c) => c.t === 'lucky');
  assert.equal(buildMatchView(lesson.game, 0).spaces[li].sideText, `+${lesson.game.spaces[li].amt}`);
});

function eventStream(m, steps, rngSeed) {
  const bot = createRng(rngSeed);
  const out = [];
  for (let i = 0; i < steps && playResult(m) === null; i++) {
    const a = whoActs(m);
    const evs = a.human ? applyHuman(m, chooseIntent(m.game, a.seat, 'balanced', bot, 'sharp')).events : stepAi(m);
    out.push(JSON.stringify([a.seat, evs.map((e) => e.event)]));
  }
  return out;
}

test('save and resume of a run match mid-board: same seed and same intents give the same event stream (lucky rolls included)', () => {
  let rolled = 0;
  for (const seed of [2, 4, 6, 8]) {
    const m = buildMatch(runBoards(3, 0)[3 + (seed % 2)], 0, seed * 7);
    eventStream(m, 10, 5);
    const saved = JSON.parse(JSON.stringify(saveMatch(m)));
    const resumed = loadMatch(saved);
    assert.deepEqual(resumed.game.config.treasureTable, TABLE);
    const a = eventStream(m, 400, 9);
    const b = eventStream(resumed, 400, 9);
    assert.deepEqual(a, b);
    rolled += a.filter((x) => x.includes('"type":"lucky"') && x.includes('"roll"')).length;
  }
  assert.ok(rolled > 0, 'the resumed stretches contained treasure rolls');
});
