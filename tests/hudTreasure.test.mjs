import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { createMatch } from '../scripts/core/matchController.ts';
import { describeEvent, popupFor, HUD_SRC } from './hudTreasureEval.mjs';

// Treasure panel of scripts/DcHud.ts (TreasureInfo, treasureFor, the treasure branches of pushBattle / tickBattle / finishBattle, describeEvent 'lucky'):
// the real source is sliced out and evaluated (DcHud.ts imports the Horizon SDK and cannot be imported), the class methods run on a fake `this`.
const HUD = HUD_SRC;
const root = new URL('../', import.meta.url);
function between(a, b) {
  const i = HUD.indexOf(a);
  assert.ok(i >= 0, `marker not found: ${a}`);
  const j = HUD.indexOf(b, i + a.length);
  assert.ok(j > i, `end marker not found: ${b}`);
  return HUD.slice(i, j);
}
const methodSrc = (name, next) => between(`  private ${name}(`, next).replace(/^\s*private (\w+)\(([^)]*)\): void \{/, 'function $1(this: any, $2): void {');
const code = [
  between('const BATTLE_INTRO_S', '/** Safety stop'),
  'class DrawingCommandData { v: unknown; constructor(v: unknown = null) { this.v = v; } }',
  'const env: any = { pace: "normal", fb: [] as string[], mine: [] as boolean[], evFb: [] as unknown[] };',
  'const getPace = () => env.pace;',
  'const dcFeedback = (k: string) => { env.fb.push(k); };',
  // main (2026-12-18): rolls go through dcRollFeedback(name, mine); the haptic is only for the person's own roll
  'const dcRollFeedback = (k: string, mine: boolean) => { env.fb.push(k); env.mine.push(mine); };',
  'const dcMatchEventFeedback = (e: unknown, seat: number) => { env.evFb.push([e, seat]); };',
  'const buildDice3D = (vals: number[], roll: number, lift: number) => new DrawingCommandData({ vals, roll, lift });',
  between('/** The treasure panel for the person', 'const END_REASONS'),
  methodSrc('pushBattle', '  /** Advances the battle clock'),
  methodSrc('tickBattle', '  /** Ends the battle'),
  methodSrc('finishBattle', '  private tapPopup'),
  'export { env, treasureFor, pushBattle, tickBattle, finishBattle };',
].join('\n');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-hud-treasure-'));
const f = path.join(dir, 'treasure.mts');
fs.writeFileSync(f, stripTypeScriptTypes(code, { mode: 'strip' }));
fs.renameSync(f, f.replace(/\.mts$/, '.mjs'));
const { env, treasureFor, pushBattle, tickBattle, finishBattle } = await import(pathToFileURL(f.replace(/\.mts$/, '.mjs')).href);
const K = (n) => Number(HUD.match(new RegExp(`const ${n} = ([0-9.]+);`))[1]);
const INTRO = K('BATTLE_INTRO_S'), TUMBLE = K('BATTLE_TUMBLE_S'), PAUSE = K('BATTLE_PAUSE_S'), TAGD = K('BATTLE_TAG_DELAY_S'), HOLD = K('BATTLE_HOLD_S');
const ATT_AT = INTRO + TUMBLE;
const SIEGE_END = ATT_AT + PAUSE + TUMBLE + TAGD + HOLD;
const HI = '#66FFD23F', DIM = '#B80B1020', CLEAR = '#00000000';

const TABLE = [1, 1, 1, 2, 2, 3];
const match = createMatch({ seed: 5, players: 3 });
const human = match.humanSeat;
const rivals = match.game.players.filter((p) => p.isAi).map((p) => p.seat);
const luckyEv = (o) => ({ type: 'lucky', seat: human, tile: 4, amount: 2, roll: 5, table: TABLE, ...o });
const wrap = (event, involvesHuman = true) => ({ kind: event.type, step: 1, involvesHuman, event });
const siegeEv = () => ({
  type: 'siege', seat: 0, defender: 1, from: 'a', to: 'b', attRoll: 4, defRoll: 2, attBonus: 0, defBonus: 0, attTotal: 4, defTotal: 2,
  win: true, captured: true, revenge: false, revengeBonus: 0, fee: 1, feeToDefender: false, removedTile: null, pWin: 0.5,
});
const rowsOf = (roll, table = TABLE) => treasureFor(match, luckyEv({ roll, table, amount: table[roll - 1] }), 'x').treasure.rows;
const FIELDS = ['battleTitle', 'battleAttLabel', 'battleDefLabel', 'battleVs', 'battleTap', 'battleAttName', 'battleDefName', 'battleAttBonus', 'battleDefBonus', 'battleDefCastle',
  'battleAttTotal', 'battleDefTotal', 'battleAttTag', 'battleDefTag', 'battleResult',
  ...[0, 1, 2, 3].flatMap((k) => [`battleRow${k}Text`, `battleRow${k}Hi`, `battleRow${k}Dim`])];
const snap = (vm) => Object.fromEntries(FIELDS.map((k) => [k, vm[k]]));

/** A fake HUD: a view model, the battle run and a one-popup queue; the methods are the real ones. */
function hud(info, pace = 'normal') {
  env.pace = pace; env.fb = []; env.mine = []; env.evFb = [];
  const pop = { title: 'x', body: 'y', battle: info, cardKey: null, heroKey: null };
  const self = {
    viewModel: { showBattle: true }, match, popups: [pop], popupAge: 5, ticker: '', tickerSub: '', lessonAfter: 0, renders: 0,
    battle: { pop, info, t: 0, attRollSound: false, defRollSound: false, attLanded: false, defLanded: false },
    pushBattle, tickBattle, finishBattle,
    lessonAfterPopup() { this.lessonAfter++; }, render() { this.renders++; },
  };
  return self;
}
const siegeInfo = () => ({ setName: 'Crypt', attName: 'You', defName: 'Bram', attRoll: 4, defRoll: 2, attMine: true, defMine: false, attOgres: 1, defOgres: 0, castle: 0, attTotal: 5, defTotal: 2, attWins: true, ticker: 't', event: siegeEv() });
const treasureInfo = (roll = 5) => treasureFor(match, luckyEv({ roll, amount: TABLE[roll - 1] }), 'You rolled a 5 and found 2 gold.');

test('treasureFor: shipped table groups into exactly three rows and flags the row matching each roll 1..6', () => {
  const want = ['1-3   1 gold', '4-5   2 gold', '6   3 gold'];
  for (let roll = 1; roll <= 6; roll++) {
    const info = treasureInfo(roll);
    assert.deepEqual(info.treasure.rows.map((r) => r.text), want);
    const hit = roll <= 3 ? 0 : roll <= 5 ? 1 : 2;
    assert.deepEqual(info.treasure.rows.map((r) => r.hit), [0, 1, 2].map((k) => k === hit), `roll ${roll}`);
    assert.equal(info.treasure.roll, roll);
    assert.equal(info.treasure.gold, TABLE[roll - 1]);
    assert.equal(info.attRoll, roll);
  }
});

test('treasureFor: other tables group consecutive equal faces; beyond four rows the panel drops rows (known limit, never reached by the shipped table)', () => {
  assert.deepEqual(rowsOf(1, [2, 2, 2, 2, 2, 2]).map((r) => r.text), ['1-6   2 gold']);
  assert.deepEqual(rowsOf(6, [3, 1, 1, 1, 1, 3]).map((r) => r.text), ['1   3 gold', '2-5   1 gold', '6   3 gold']);
  const six = rowsOf(5, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(six.map((r) => r.text), ['1   1 gold', '2   2 gold', '3   3 gold', '4   4 gold', '5   5 gold', '6   6 gold']);
  assert.equal(six.filter((r) => r.hit).length, 1);
  // the view model has four row slots: with six groups, a roll of 5 or 6 lights nothing on screen
  const vm = (roll) => { const h = hud(treasureFor(match, luckyEv({ roll, table: [1, 2, 3, 4, 5, 6], amount: roll }), 't')); h.battle.t = ATT_AT + 0.1; h.pushBattle(h.battle); return h.viewModel; };
  assert.equal([0, 1, 2, 3].filter((k) => vm(6)[`battleRow${k}Hi`] === HI).length, 0, 'known limitation: row 6 of 6 has no slot');
  assert.equal(vm(2).battleRow1Hi, HI);
  // the shipped table never needs a dropped row
  for (let roll = 1; roll <= 6; roll++) assert.ok(rowsOf(roll).findIndex((r) => r.hit) < 4);
});

test('treasureFor: null for a rival lander, without roll and without table', () => {
  for (const r of rivals) assert.equal(treasureFor(match, luckyEv({ seat: r }), 't'), null);
  const noRoll = luckyEv(); delete noRoll.roll;
  assert.equal(treasureFor(match, noRoll, 't'), null);
  const noTable = luckyEv(); delete noTable.table;
  assert.equal(treasureFor(match, noTable, 't'), null);
  assert.equal(treasureFor(match, { type: 'lucky', seat: human, tile: 4, amount: 2 }, 't'), null);
});

test('describeEvent lucky: ticker with roll for the person and a rival; unchanged without roll; popup carries the ticker as body', () => {
  const R = match.game.players[rivals[0]].name;
  assert.equal(describeEvent(match, wrap(luckyEv())), 'You rolled a 5 and found 2 gold.');
  assert.equal(describeEvent(match, wrap(luckyEv({ seat: rivals[0] }))), `${R} rolled a 5 and found 2 gold.`);
  assert.equal(describeEvent(match, wrap(luckyEv({ roll: 1, amount: 1 }))), 'You rolled a 1 and found 1 gold.');
  assert.equal(describeEvent(match, wrap({ type: 'lucky', seat: human, tile: 4, amount: 2 })), `${match.game.players[human].name} found 2 gold`);
  assert.equal(describeEvent(match, wrap({ type: 'lucky', seat: rivals[0], tile: 4, amount: 3 })), `${R} found 3 gold`);
  const w = wrap(luckyEv());
  const pop = popupFor(match, w, describeEvent(match, w), []);
  assert.equal(pop.title, 'Lucky!');
  assert.equal(pop.body, 'You rolled a 5 and found 2 gold.');
});

test('treasure panel: before the landing no row is lit or dimmed and no result; after it the matching row is lit, the others dim; result line per gold', () => {
  for (const roll of [1, 4, 6]) {
    const h = hud(treasureInfo(roll));
    h.battle.t = 0.1; h.pushBattle(h.battle);
    const a = snap(h.viewModel);
    assert.equal(a.battleTitle, 'Treasure');
    assert.equal(a.battleResult, '');
    for (let k = 0; k < 4; k++) { assert.equal(a[`battleRow${k}Hi`], CLEAR); assert.equal(a[`battleRow${k}Dim`], CLEAR); }
    assert.equal(a.battleRow0Text, '1-3   1 gold'); assert.equal(a.battleRow1Text, '4-5   2 gold'); assert.equal(a.battleRow2Text, '6   3 gold'); assert.equal(a.battleRow3Text, '');
    h.battle.t = ATT_AT + 0.01; h.pushBattle(h.battle);
    const b = snap(h.viewModel);
    const hit = roll <= 3 ? 0 : roll <= 5 ? 1 : 2;
    for (let k = 0; k < 4; k++) {
      assert.equal(b[`battleRow${k}Hi`], k === hit ? HI : CLEAR, `roll ${roll} row ${k} hi`);
      assert.equal(b[`battleRow${k}Dim`], k < 3 && k !== hit ? DIM : CLEAR, `roll ${roll} row ${k} dim`);
    }
    assert.equal(b.battleResult, `You found ${TABLE[roll - 1]} gold.`);
    assert.equal(b.battleAttLabel, 'Roll'); assert.equal(b.battleDefLabel, 'Results'); assert.equal(b.battleVs, ''); assert.equal(b.battleTap, 'Tap to continue');
    for (const k of ['battleAttName', 'battleDefName', 'battleAttBonus', 'battleDefBonus', 'battleDefCastle', 'battleAttTotal', 'battleDefTotal', 'battleAttTag', 'battleDefTag']) assert.equal(b[k], '', k);
    assert.deepEqual(h.viewModel.battleAttDice.v.vals, [roll]);
    assert.equal(h.viewModel.battleDefDice.v, null);
  }
});

test('siege panel: the four formerly static texts are exactly Attacker / Defender / vs / Tap to skip; treasure rows and result line are hidden throughout', () => {
  const h = hud(siegeInfo());
  for (const t of [0, 0.7, ATT_AT, ATT_AT + PAUSE + TUMBLE, SIEGE_END - 0.01]) {
    h.battle.t = t; h.pushBattle(h.battle);
    const s = snap(h.viewModel);
    assert.equal(s.battleAttLabel, 'Attacker'); assert.equal(s.battleDefLabel, 'Defender'); assert.equal(s.battleVs, 'vs'); assert.equal(s.battleTap, 'Tap to skip');
    assert.equal(s.battleTitle, 'Siege: Crypt');
    assert.equal(s.battleResult, '');
    for (let k = 0; k < 4; k++) { assert.equal(s[`battleRow${k}Text`], ''); assert.equal(s[`battleRow${k}Hi`], CLEAR); assert.equal(s[`battleRow${k}Dim`], CLEAR); }
  }
  assert.equal(h.viewModel.battleAttName, 'You'); assert.equal(h.viewModel.battleDefName, 'Bram');
  assert.equal(h.viewModel.battleAttTag, 'Victory');
});

test('no leftovers: a siege panel after a treasure panel equals a siege panel on a fresh view model, and the other way round', () => {
  const sigAt = (vm, info, t) => { const h = { ...hud(info), viewModel: vm }; h.battle = { ...h.battle, t }; h.pushBattle(h.battle); return JSON.stringify([snap(vm), vm.battleAttDice, vm.battleDefDice]); };
  const T = SIEGE_END - 0.01;
  const fresh = sigAt({}, siegeInfo(), T);
  const vm = {};
  sigAt(vm, treasureInfo(6), ATT_AT + 1); // treasure lit and showing the result first
  assert.equal(vm.battleResult, 'You found 3 gold.');
  assert.equal(sigAt(vm, siegeInfo(), T), fresh, 'siege after treasure');
  // and treasure after siege equals treasure on a fresh view model (Victory tag, totals and names are cleared)
  const freshT = sigAt({}, treasureInfo(2), ATT_AT + 1);
  assert.equal(sigAt(vm, treasureInfo(2), ATT_AT + 1), freshT, 'treasure after siege');
  assert.equal(vm.battleAttTag, ''); assert.equal(vm.battleDefTag, '');
  // an early siege tick (before any landing) right after a treasure panel is clean too
  const early = sigAt({}, siegeInfo(), 0.1);
  sigAt(vm, treasureInfo(1), ATT_AT + 1);
  assert.equal(sigAt(vm, siegeInfo(), 0.1), early);
});

test('tickBattle, treasure: normal pace waits for a tap however long; fast pace closes BATTLE_HOLD_S after the landing (double speed); one die sound, one landing sound', () => {
  const h = hud(treasureInfo(4), 'normal');
  for (let i = 0; i < 40; i++) h.tickBattle(1);
  assert.notEqual(h.battle, null, 'still open after 40 s at normal pace');
  assert.equal(h.popups.length, 1);
  assert.deepEqual(env.fb, ['dieRoll', 'introTileLanded']);
  assert.deepEqual(env.mine, [true, true], 'the person\'s own treasure roll is flagged mine (haptic on)');
  const f = hud(treasureInfo(4), 'fast');
  let steps = 0;
  while (f.battle !== null && steps < 400) { f.tickBattle(0.05); steps++; }
  assert.equal(f.battle, null);
  const secs = steps * 0.05;
  assert.ok(Math.abs(secs - (ATT_AT + HOLD) / 2) < 0.1, `closed after ${secs}s`);
  assert.deepEqual(env.fb, ['dieRoll', 'introTileLanded']);
});

test('tickBattle, siege: unchanged timeline (two die sounds, two landings, closes after the hold) at both paces', () => {
  for (const pace of ['normal', 'fast']) {
    const h = hud(siegeInfo(), pace);
    let t = 0;
    while (h.battle !== null && t < 30) { h.tickBattle(0.05); t += 0.05; }
    assert.equal(h.battle, null);
    assert.ok(Math.abs(t - SIEGE_END / (pace === 'fast' ? 2 : 1)) < 0.12, `${pace} closed at ${t}`);
    assert.deepEqual(env.fb, ['dieRoll', 'introTileLanded', 'dieRoll', 'introTileLanded']);
    assert.deepEqual(env.mine, [true, true, false, false], 'attacker rolls are mine, the rival defender\'s are not');
  }
});

test('finishBattle: a treasure panel removes its popup, plays the held event sound and advances the lesson; a siege keeps its result popup with the battle cleared', () => {
  const t = hud(treasureInfo(5));
  t.finishBattle();
  assert.equal(t.battle, null); assert.equal(t.popups.length, 0); assert.equal(t.lessonAfter, 1); assert.equal(t.popupAge, 0);
  assert.equal(t.ticker, 'You rolled a 5 and found 2 gold.');
  assert.equal(env.evFb.length, 1); assert.equal(env.evFb[0][1], human);
  const s = hud(siegeInfo());
  const pop = s.popups[0];
  s.finishBattle();
  assert.equal(s.battle, null); assert.equal(s.popups.length, 1); assert.equal(s.popups[0], pop); assert.equal(pop.battle, null); assert.equal(s.lessonAfter, 0);
  assert.equal(s.ticker, 't');
  // a treasure panel with a second popup queued behind it leaves that popup alone
  const two = hud(treasureInfo(5));
  const second = { title: 'n', body: 'm', battle: null, cardKey: null, heroKey: null };
  two.popups.push(second);
  two.finishBattle();
  assert.deepEqual(two.popups, [second]);
});

test('bindings: every battle* binding in the XAML is declared on the view model and assigned; every assigned battle* field is bound', () => {
  const xaml = fs.readFileSync(new URL('UI/DcHud.xaml', root), 'utf8');
  const bound = new Set([...xaml.matchAll(/\{Binding (battle\w+)\}/g)].map((m) => m[1]));
  const declared = new Set([...HUD.matchAll(/public (battle\w+): /g)].map((m) => m[1]));
  const assigned = new Set([...HUD.matchAll(/vm\.(battle\w+) =/g)].map((m) => m[1]));
  for (const k of FIELDS) { assert.ok(bound.has(k), `${k} bound in XAML`); assert.ok(declared.has(k), `${k} declared`); assert.ok(assigned.has(k), `${k} assigned`); }
  for (const k of bound) { assert.ok(declared.has(k), `${k} declared`); assert.ok(assigned.has(k), `${k} assigned`); }
  const xs = ['Attacker', 'Defender', 'vs', 'Tap to skip'];
  for (const s of xs) assert.ok(!xaml.includes(`Text="${s}"`), `"${s}" is no longer static in the XAML`);
});

test('XAML: 170 Opacity=, 7 <Trigger, 2 <b:EventTrigger, well formed', () => {
  const xaml = fs.readFileSync(new URL('UI/DcHud.xaml', root), 'utf8');
  assert.equal((xaml.match(/Opacity=/g) ?? []).length, 170);
  assert.equal((xaml.match(/<Trigger/g) ?? []).length, 7);
  assert.equal((xaml.match(/<b:EventTrigger /g) ?? []).length, 2);
  assert.ok(xaml.trimStart().startsWith('<'));
  // balanced tags, a cheap well-formedness check (the PowerShell [xml] parse is run separately)
  const tags = [...xaml.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([A-Za-z][\w.:]*)[^>]*?(\/?)>/g)];
  const stack = [];
  for (const [, close, name, self] of tags) {
    if (self) continue;
    if (close) assert.equal(stack.pop(), name, `closing ${name}`); else stack.push(name);
  }
  assert.equal(stack.length, 0);
});
