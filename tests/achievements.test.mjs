// Achievements verification (plan task p6-t3): data, web parity, tracker thresholds, the 11 additions, the 15 run feats, awards, history
// storage and the HUD wiring. Spec: design-docs/ACHIEVEMENTS.md sections A, B, C (owner-approved as written).
// The web evaluator (D:\ACode\...\src\meta\achievements.ts) is imported unchanged through tests/ts-resolve.mjs; the parity tests skip without it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { DEFAULT_WEB_SRC } from './ts-resolve.mjs';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { createMatch, whoActs, applyHuman, stepAi, drainEvents, startWinChance } from '../scripts/core/matchController.ts';
import { GAME_DATA } from '../scripts/core/data.ts';
import {
  ACHIEVEMENT_ORDER, ACHIEVEMENT_GEMS, NEW_ACHIEVEMENTS, SPEED_RUN_SECS, achievementDef, evaluateMatchAchievements, evaluateRunAchievements,
  awardAchievements, winChanceUsable, compactWinChance, expandWinChance, hasAchievement, withAchievement, mergeAchievements,
  defaultProfile, createRun, runNext, chooseNode, leaveStop, matchResult, matchSetup, mulberry32, runNode, encodeSave, decodeSave, saveFromRun,
  snapshotMatch, profileAfterRun, foldMatchIntoRun, goldAfterWin, ownKnockouts, favorGems, SAVE_MAX_CHARS, COIN_PURSE, POWER_UPS, PERMANENT_ITEMS,
  BRANCH_MAP_IDS,
} from '../scripts/core/runData.ts';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const DOC = read('design-docs/ACHIEVEMENTS.md');
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------------------------------------------------------------- web evaluator
const webSrc = (process.env.DC_WEB_SRC || DEFAULT_WEB_SRC).replace(/\\/g, '/').replace(/\/+$/, '');
const webPresent = existsSync(join(webSrc, 'meta', 'achievements.ts')) && existsSync(join(webSrc, 'rules.ts'));
const skipWeb = webPresent ? false : `web game source not found at ${webSrc} (set DC_WEB_SRC); web parity tests skipped`;
if (skipWeb) console.log('# ' + skipWeb);
const WA = webPresent ? await import(pathToFileURL(join(webSrc, 'meta', 'achievements.ts')).href) : null;
const TRACKERS = ['comeback', 'odds', 'deadman', 'jaws', 'dominator'];
const WEB_IDS = ACHIEVEMENT_ORDER.slice(0, 44);
const NEW_IDS = ACHIEVEMENT_ORDER.slice(44);

// ---------------------------------------------------------------- helpers
const noFacts = (seat) => ({ humanSeat: seat, history: null, doubleSwing: false, runBoard: false, lessonBoard: false });
const evalM = (G, seat, extra = {}) => evaluateMatchAchievements(G, { ...noFacts(seat), ...extra });
const mkPlayers = (n) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: true }));
const SET_IDS = Object.keys(GAME_DATA.sets);

/** An AI game played to its end (or to the step cap). */
function playGame(n, seed, config) {
  let s = createGame({ seed, config, players: mkPlayers(n) });
  const bots = s.players.map((p) => createBotRng(seed, p.seat));
  for (let k = 0; k < 6000 && s.step !== 'over'; k++) {
    const seat = s.turn;
    const r = applyIntent(s, seat, chooseIntent(s, seat, s.players[seat].persona ?? 'balanced', bots[seat]));
    if (!r.ok) break;
    s = r.state;
  }
  return s;
}
/** A finished game with nothing in its stats, nobody owning anything; seat 0 is the person. */
function blank(n = 3) {
  const g = createGame({ seed: 5, players: mkPlayers(n) });
  g.players[0].isAi = false;
  g.step = 'over';
  g.winner = null;
  g.endReason = 'knockout';
  g.round = 20;
  return g;
}
const won = (g, seat = 0) => { g.winner = seat; return g; };
/** History rows for rounds 1..last with the person's chance given by f(round) and the others sharing the rest. */
const hist = (n, last, f, seat = 0) => Array.from({ length: last }, (_, i) => {
  const p = f(i + 1);
  return { round: i + 1, chances: Array.from({ length: n }, (_, s) => (s === seat ? p : (1 - p) / (n - 1))) };
});
const siege = (o) => ({ att: 0, def: 1, win: true, captured: false, to: 'a', revenge: false, ...o });

// ================================================================ a. data
function parseDocRows() {
  const upto = DOC.slice(0, DOC.indexOf('## D. '));
  const rows = [];
  for (const line of upto.split('\n')) {
    if (!line.startsWith('| ')) continue;
    const c = line.split('|').slice(1, -1).map((x) => x.trim());
    if (c.length !== 8 || !/^[a-z0-9]+$/.test(c[0]) || c[0] === 'id') continue;
    rows.push({ id: c[0], name: c[1], text: c[2], gems: Number(c[5]) });
  }
  return rows;
}

test('data: all 70 ids have a def; gems, names (and the 26 new texts) equal the tables parsed from design-docs/ACHIEVEMENTS.md', () => {
  assert.equal(ACHIEVEMENT_ORDER.length, 70);
  assert.equal(new Set(ACHIEVEMENT_ORDER).size, 70);
  const rows = parseDocRows();
  assert.equal(rows.length, 70, 'the doc tables hold 70 rows');
  assert.deepEqual(rows.map((r) => r.id), [...ACHIEVEMENT_ORDER], 'doc order equals ACHIEVEMENT_ORDER (the save bitmask is positional)');
  for (const r of rows) {
    const d = achievementDef(r.id);
    assert.ok(d, r.id);
    assert.equal(d.id, r.id);
    assert.ok(d.name && d.text && Number.isInteger(d.gems) && d.gems > 0, `${r.id} has name, text and gems`);
    assert.equal(d.gems, r.gems, `${r.id} gems ${d.gems} vs doc ${r.gems}`);
    assert.equal(ACHIEVEMENT_GEMS[r.id], r.gems, `ACHIEVEMENT_GEMS ${r.id}`);
    assert.equal(d.name, r.name, `${r.id} name`);
    if (NEW_IDS.includes(r.id)) assert.equal(d.text, r.text, `${r.id} text`);
  }
  assert.equal(Object.keys(ACHIEVEMENT_GEMS).length, 70);
  assert.equal(NEW_ACHIEVEMENTS.length, 26);
  assert.deepEqual(NEW_ACHIEVEMENTS.map((a) => a.id), NEW_IDS);
  assert.equal(achievementDef('nope'), null);
});

test('data: no player text says "double cross" (only doublecrossery); names are unique; the web texts for saved and cursed are reworded', () => {
  const names = new Set();
  for (const id of ACHIEVEMENT_ORDER) {
    const d = achievementDef(id);
    assert.ok(!/double[ -]?cross(?!ery)/i.test(d.name + ' ' + d.text), `${id}: ${d.name} / ${d.text}`);
    assert.ok(!names.has(d.name), `duplicate name ${d.name}`);
    names.add(d.name);
  }
  assert.equal(achievementDef('saved').text, 'Have a reinforcement absorb a doublecrossery.');
  assert.equal(achievementDef('cursed').text, 'Suffer doublecrossery twice in one game.');
  assert.equal(achievementDef('warlord').name, 'Warlord');
  assert.equal(achievementDef('warlordrun').name, 'Total Warlord');
  assert.equal(SPEED_RUN_SECS, 1800);
});

// ================================================================ b. web parity
/** Random but deterministic perturbation of a finished game's stats and holdings, so rare conditions are exercised on real board shapes. */
function fuzz(G, rng, seat) {
  const g = clone(G);
  const n = g.players.length;
  const ri = (k) => Math.floor(rng() * k);
  const per = () => Object.fromEntries(g.players.map((p) => [p.seat, ri(4) === 0 ? 15 + ri(4) : ri(6)]));
  g.stats.tollHits = per(); g.stats.tollGot = per(); g.stats.tollPaid = per(); g.stats.builds = per();
  g.stats.luckyHits = per(); g.stats.toughHits = per(); g.stats.dxSave = Object.fromEntries(g.players.map((p) => [p.seat, ri(3)]));
  g.stats.dxLost = Object.fromEntries(g.players.map((p) => [p.seat, ri(3) === 0 ? 1 : 0]));
  g.stats.minCash = Object.fromEntries(g.players.map((p) => [p.seat, ri(6)]));
  g.stats.settleTurn = ri(4) === 0 ? null : { round: 1, turn: 0 };
  g.stats.dxSetLost = Object.fromEntries(SET_IDS.filter(() => ri(5) === 0).map((x) => [x, true]));
  g.stats.touched = Object.fromEntries(SET_IDS.filter(() => ri(3) === 0).map((x) => [x, true]));
  const sets = SET_IDS.slice(0, 4 + ri(3));
  g.stats.siegeLog = Array.from({ length: ri(14) }, () => {
    const att = ri(n); const def = (att + 1 + ri(n - 1)) % n; const win = ri(3) > 0;
    return { att, def, win, captured: win && ri(4) > 0, to: sets[ri(sets.length)], revenge: ri(3) === 0 };
  });
  g.stats.bribeLog = Array.from({ length: ri(14) }, () => ({ set: sets[ri(sets.length)], who: ri(n), prev: ri(3) === 0 ? null : ri(n), amount: 1 + ri(5) }));
  g.stats.openWon = Array.from({ length: ri(5) }, () => ({ set: sets[ri(sets.length)], who: ri(n), amount: 1 }));
  for (const id of SET_IDS) if (ri(2) === 0) g.owners[id] = ri(n);
  if (ri(3) === 0) for (const id of ['s1', 's2']) if (g.owners[id] !== undefined || SET_IDS.includes(id)) g.owners[id] = 0;
  if (ri(3) === 0) for (const id of sets) g.owners[id] = 0;
  for (const p of g.players) {
    p.coins = ri(6);
    p.out = ri(5) === 0;
    if (p.out || ri(6) === 0) p.ko = { cause: ['toll', 'tough', 'thief', 'tribute', 'move_fee'][ri(5)], amount: 3, tile: 0, round: 3, creditor: ri(3) === 0 ? null : ri(n), order: 1, inBribe: ri(3) === 0, postTurns: ri(3) };
    else delete p.ko;
  }
  g.winner = ri(5) === 0 ? null : ri(n);
  g.endReason = ['knockout', 'rounds'][ri(2)];
  g.round = 4 + ri(14);
  // targeted shapes for the conditions random stats rarely hit
  const other = (seat + 1) % n;
  const scen = ri(5);
  if (scen === 0 || scen === 1) { // capture chain on one set ending with the person, who owns it
    const X = sets[0]; const len = 2 + ri(6);
    for (let c = 0; c < len; c++) g.stats.siegeLog.push({ att: c === len - 1 ? seat : (c % 2 === 0 ? other : seat), def: other, win: true, captured: true, to: X, revenge: false });
    g.owners[X] = ri(6) === 0 ? other : seat;
  } else if (scen === 2) { // bribes on 3 sets, none won
    g.stats.settleTurn = { round: 1, turn: 0 };
    g.stats.openWon = g.stats.openWon.filter((x) => x.who !== seat);
    for (const X of sets.slice(0, 3 + ri(2))) g.stats.bribeLog.push({ set: X, who: seat, prev: null, amount: 1 });
  } else if (scen === 3) { // a bribe-phase set held to the end untouched
    const Y = sets[sets.length - 1];
    g.stats.openWon.push({ set: Y, who: seat, amount: 1 });
    g.stats.siegeLog = g.stats.siegeLog.filter((e) => e.to !== Y);
    g.owners[Y] = seat; delete g.stats.touched[Y]; delete g.stats.dxSetLost[Y];
  }
  return g;
}
const ids39 = (ids) => ids.filter((id) => WEB_IDS.includes(id) && id !== 'ropes' && !TRACKERS.includes(id));
const sameIds = (a, b) => JSON.stringify(a) === JSON.stringify(b);

test('web parity: the 39 non-tracker web achievements equal the web evaluator on AI-played finished games, every seat as the person', { skip: skipWeb }, () => {
  const fired = {};
  let games = 0, evals = 0;
  const configs = [undefined, 6, 8, 10, 14].map((mr) => ({ swingAcross: true, castles: false, suddenDeath: false, ...(mr ? { maxRounds: mr } : {}) }));
  for (const n of [2, 3, 4]) for (let seed = 1; seed <= 45; seed++) for (const config of configs) {
    const G = playGame(n, seed, config);
    if (G.step !== 'over') continue;
    games++;
    for (let seat = 0; seat < n; seat++) {
      const g = clone(G);
      g.players[seat].isAi = false;
      const web = WA.evaluateAchievements({ state: g, seat }).filter((id) => !TRACKERS.includes(id));
      const mine = ids39(evalM(g, seat));
      evals++;
      assert.deepEqual(mine, web, `n ${n} seed ${seed} seat ${seat} cfg ${JSON.stringify(config)}`);
      for (const id of web) fired[id] = (fired[id] ?? 0) + 1;
    }
  }
  const natural = ids39(WEB_IDS);
  const never = natural.filter((id) => !fired[id]);
  console.log(`# parity natural sample: ${games} finished games, ${evals} seat evaluations; never fired: ${never.join(',') || 'none'}`);
  assert.ok(games >= 300, `games ${games}`);
  for (const id of ['untouchable', 'blitz', 'tycoon', 'wire', 'trophy', 'baron', 'saved', 'warlord', 'revenge', 'hattrick', 'landlord', 'block']) assert.ok(fired[id] > 0, `${id} should fire in the natural sample`);
});

test('web parity: fuzzed stats and holdings on real finished boards (covers every non-tracker web achievement, incl. those that never fire naturally)', { skip: skipWeb }, () => {
  const rng = mulberry32(20261217);
  const fired = {};
  const bases = [];
  for (const n of [2, 3, 4]) for (let seed = 1; seed <= 6; seed++) { const G = playGame(n, seed, { swingAcross: true, castles: false, suddenDeath: false }); if (G.step === 'over') bases.push(G); }
  assert.ok(bases.length >= 12);
  let k = 0;
  for (let i = 0; i < 2500; i++) {
    const G = fuzz(bases[i % bases.length], rng, i % bases[i % bases.length].players.length);
    const n = G.players.length;
    const seat = i % n;
    G.players[seat].isAi = false;
    for (const p of G.players) if (p.seat !== seat) p.isAi = true;
    const web = WA.evaluateAchievements({ state: G, seat }).filter((id) => !TRACKERS.includes(id));
    const mine = ids39(evalM(G, seat));
    assert.deepEqual(mine, web, `fuzz ${i} seat ${seat}`);
    for (const id of web) fired[id] = (fired[id] ?? 0) + 1;
    k++;
  }
  const missing = ids39(WEB_IDS).filter((id) => !fired[id]);
  console.log(`# parity fuzz: ${k} states; never fired: ${missing.join(',') || 'none'}`);
  assert.deepEqual(missing, [], 'every non-tracker web achievement fired at least once in the fuzz (else it is untested)');
});

test('web parity: the five tracker achievements with random histories on the same states (Horizon history {round, chances} vs web {r, p})', { skip: skipWeb }, () => {
  const rng = mulberry32(99);
  const fired = {};
  const bases = [];
  for (const n of [2, 3, 4]) for (let seed = 1; seed <= 6; seed++) { const G = playGame(n, seed, { swingAcross: true, castles: false, suddenDeath: false }); if (G.step === 'over') bases.push(G); }
  for (let i = 0; i < 2500; i++) {
    const G = fuzz(bases[i % bases.length], rng, i % bases[i % bases.length].players.length);
    const n = G.players.length;
    const seat = i % n;
    G.players[seat].isAi = false;
    const last = Math.max(2, G.round);
    const mode = i % 5;
    const H = [];
    for (let r = 1; r <= last; r++) {
      let p = rng();
      if (mode === 0) p = rng() * 0.04;
      else if (mode === 1) p = rng() < 0.7 ? 0.02 : rng();
      else if (mode === 2) p = 0.9 + rng() * 0.1;
      else if (mode === 3) p = 0.4 + rng() * 0.6;
      const others = Array.from({ length: n - 1 }, () => rng());
      const tot = others.reduce((a, b) => a + b, 0) || 1;
      let o = 0;
      H.push({ round: r, chances: Array.from({ length: n }, (_, s) => (s === seat ? p : (1 - p) * others[o++] / tot)) });
    }
    const web = WA.evaluateAchievements({ state: G, seat, oddsHistory: H.map((h) => ({ r: h.round, p: h.chances })) }).filter((id) => TRACKERS.includes(id));
    const mine = evalM(G, seat, { history: H }).filter((id) => TRACKERS.includes(id));
    assert.deepEqual(mine, web, `tracker fuzz ${i}`);
    for (const id of web) fired[id] = (fired[id] ?? 0) + 1;
  }
  console.log(`# tracker parity fired: ${JSON.stringify(fired)}`);
  for (const id of TRACKERS) assert.ok(fired[id] > 0, `${id} never fired in the tracker fuzz`);
});

// ================================================================ c. tracker five
test('trackers: Comeback Kid needs a win and a minimum chance strictly under 20%', () => {
  const g = won(blank());
  const f = (min) => evalM(g, 0, { history: hist(3, 20, (r) => (r === 7 ? min : 0.5)) }).includes('comeback');
  assert.equal(f(0.19), true);
  assert.equal(f(0.2), false);
  const lost = blank(); lost.winner = 1;
  assert.equal(evalM(lost, 0, { history: hist(3, 20, (r) => (r === 7 ? 0.05 : 0.5)) }).includes('comeback'), false, 'a lost game');
});

test('trackers: Against All Odds needs a win, a minimum chance of 5% or less and minCash of 2 or less', () => {
  const g = won(blank());
  const run = (min, cash) => { g.stats.minCash = { 0: cash, 1: 9, 2: 9 }; return evalM(g, 0, { history: hist(3, 20, (r) => (r === 7 ? min : 0.5)) }).includes('odds'); };
  assert.equal(run(0.05, 2), true);
  assert.equal(run(0.06, 2), false, '6% is outside');
  assert.equal(run(0.05, 3), false, 'minCash 3 is outside');
  assert.equal(run(0.01, 0), true);
});

test('trackers: Back from the Dead needs 2 consecutive samples at 2% or less during a win', () => {
  const g = won(blank());
  const f = (fn) => evalM(g, 0, { history: hist(3, 20, fn) }).includes('deadman');
  assert.equal(f((r) => (r === 6 || r === 7 ? 0.02 : 0.5)), true);
  assert.equal(f((r) => (r === 6 || r === 7 ? 0.021 : 0.5)), false, '2.1% is outside');
  assert.equal(f((r) => (r === 6 || r === 8 ? 0.02 : 0.5)), false, 'not consecutive');
  assert.equal(f((r) => (r === 6 ? 0.02 : 0.5)), false, 'only one');
  const lost = blank(); lost.winner = 1;
  assert.equal(evalM(lost, 0, { history: hist(3, 20, () => 0.01) }).includes('deadman'), false, 'a loss');
});

test('trackers: Jaws of Victory needs a loss with a winner and a chance of 95% or more', () => {
  const g = blank(); g.winner = 1;
  const f = (mx) => evalM(g, 0, { history: hist(3, 20, (r) => (r === 9 ? mx : 0.3)) }).includes('jaws');
  assert.equal(f(0.95), true);
  assert.equal(f(0.94), false);
  const nobody = blank(); nobody.winner = null;
  assert.equal(evalM(nobody, 0, { history: hist(3, 20, () => 0.99) }).includes('jaws'), false, 'no winner');
  assert.equal(evalM(won(blank()), 0, { history: hist(3, 20, () => 0.99) }).includes('jaws'), false, 'a win');
});

test('trackers: Dominator needs a win with 3 or more samples from round 5 on, each the top chance (a tie counts)', () => {
  const g = won(blank());
  const f = (last, fn, n = 3) => { g.round = last; return evalM(g, 0, { history: hist(n, last, fn) }).includes('dominator'); };
  assert.equal(f(7, (r) => (r >= 5 ? 0.6 : 0.1)), true, 'rounds 5, 6, 7');
  assert.equal(f(6, (r) => (r >= 5 ? 0.6 : 0.1)), false, 'rounds 5, 6 only');
  assert.equal(f(7, (r) => (r === 6 ? 0.2 : r >= 5 ? 0.6 : 0.1)), false, 'one round not on top');
  assert.equal(f(7, (r) => (r >= 5 ? 0.5 : 0.1), 2), true, 'an exact tie (0.5 vs 0.5) is still the max');
  assert.equal(f(7, (r) => (r >= 5 ? 0.6 : 0.9)), true, 'rounds before 5 do not matter');
});

test('trackers: skipped when the history is null, has a gap, stops early, or is shorter than 2 samples', () => {
  const g = won(blank()); g.round = 10;
  const all = (H) => evalM(g, 0, { history: H }).filter((id) => TRACKERS.includes(id));
  const strong = (r) => 0.01; // would earn comeback, odds (with cash), deadman, not dominator
  g.stats.minCash = { 0: 1, 1: 9, 2: 9 };
  assert.deepEqual(all(hist(3, 10, strong)), ['comeback', 'odds', 'deadman'], 'complete history');
  assert.deepEqual(all(hist(3, 9, strong)), ['comeback', 'odds', 'deadman'], 'stops at round-1: usable');
  assert.deepEqual(all(hist(3, 8, strong)), [], 'stops 2 early');
  assert.deepEqual(all(null), [], 'null');
  assert.deepEqual(all([]), [], 'empty');
  assert.deepEqual(all(hist(3, 1, strong)), [], 'one sample');
  const gap = hist(3, 10, strong).filter((h) => h.round !== 4);
  assert.deepEqual(all(gap), [], 'gap at round 4');
  const late = hist(3, 10, strong).slice(1);
  assert.deepEqual(all(late), [], 'starts at round 2');
  assert.equal(winChanceUsable(hist(3, 10, strong), g), true);
  assert.equal(winChanceUsable(gap, g), false);
  assert.equal(winChanceUsable(null, g), false);
  // jaws and dominator are skipped too
  const lost = blank(); lost.winner = 1; lost.round = 10;
  assert.deepEqual(evalM(lost, 0, { history: hist(3, 8, () => 0.99) }).filter((id) => TRACKERS.includes(id)), []);
});

// ================================================================ d. additions
const OWNER_SETS = () => {
  const sets = createGame({ seed: 5, players: mkPlayers(3) });
  return sets;
};

test('First Descent: a won run board earns it; a loss, a scrimmage win or no board do not; the lesson board earns only it', () => {
  const g = won(blank());
  assert.ok(evalM(g, 0, { runBoard: true }).includes('firstdescent'));
  assert.ok(!evalM(g, 0, { runBoard: false }).includes('firstdescent'), 'scrimmage');
  const lost = blank(); lost.winner = 1;
  assert.ok(!evalM(lost, 0, { runBoard: true }).includes('firstdescent'), 'lost board');
  // lesson board: nothing but First Descent, even with other conditions true
  const rich = won(blank()); rich.stats.dxSave = { 0: 3, 1: 0, 2: 0 }; rich.round = 5;
  assert.deepEqual(evalM(rich, 0, { runBoard: true, lessonBoard: true }), ['firstdescent']);
  assert.deepEqual(evalM(rich, 0, { runBoard: true, lessonBoard: false }).filter((x) => x !== 'untouchable'), ['blitz', 'saved', 'cursed', 'firstdescent', 'wire'].filter((x) => evalM(rich, 0, { runBoard: true }).includes(x)));
  const lessonLost = blank(); lessonLost.winner = 1;
  assert.deepEqual(evalM(lessonLost, 0, { runBoard: true, lessonBoard: true }), []);
});

test('Boss Slayer: the boss seat was knocked out by the person; another creditor, no boss or a live boss do not', () => {
  const g = blank(4);
  g.bossChamber = { set: 'a', seat: 2, name: 'Boss' };
  g.players[2].ko = { cause: 'toll', amount: 3, tile: 0, round: 3, creditor: 0, order: 1, inBribe: false, postTurns: 2 };
  assert.ok(evalM(g, 0).includes('bossslayer'));
  g.players[2].ko.creditor = 1;
  assert.ok(!evalM(g, 0).includes('bossslayer'), 'a rival took the boss out');
  g.players[2].ko.creditor = null;
  assert.ok(!evalM(g, 0).includes('bossslayer'), 'no creditor');
  delete g.players[2].ko;
  assert.ok(!evalM(g, 0).includes('bossslayer'), 'boss alive');
  const plain = blank(4); plain.players[2].ko = { cause: 'toll', amount: 3, tile: 0, round: 3, creditor: 0, order: 1, inBribe: false, postTurns: 2 };
  assert.ok(!evalM(plain, 0).includes('bossslayer'), 'a board with no boss');
  // an unfinished game with the person still in is not evaluated
  const live = blank(4); live.step = 'roll'; live.bossChamber = g.bossChamber;
  assert.deepEqual(evalM(live, 0), []);
});

test('Monster Chow: the person knocked out by a toll; another cause or another seat does not', () => {
  const g = blank(); g.players[0].out = true;
  g.players[0].ko = { cause: 'toll', amount: 3, tile: 0, round: 3, creditor: 1, order: 1, inBribe: false, postTurns: 1 };
  assert.ok(evalM(g, 0).includes('monsterchow'));
  g.players[0].ko.cause = 'tough';
  assert.ok(!evalM(g, 0).includes('monsterchow'));
  g.players[0].ko.cause = 'toll';
  assert.ok(!evalM(g, 1).includes('monsterchow') || g.players[1].isAi, 'an AI seat earns nothing');
  assert.deepEqual(evalM(g, 1), []);
  // a person knocked out while the game is still going is evaluated too
  const live = blank(); live.step = 'roll'; live.players[0].out = true; live.players[0].ko = g.players[0].ko;
  assert.ok(evalM(live, 0).includes('monsterchow'));
});

test('Double Swing: only when the HUD reports two swings in one turn', () => {
  const g = blank();
  assert.ok(evalM(g, 0, { doubleSwing: true }).includes('doubleswing'));
  assert.ok(!evalM(g, 0, { doubleSwing: false }).includes('doubleswing'));
});

test('Castle Builder: 3 castle tiles on sets the person owns at the end; 2, or a third on another seat\'s set, do not', () => {
  const g = blank();
  const tiles = g.spaces.map((s, i) => ({ g: s.g, i })).filter((t) => t.g !== undefined && t.g !== null && t.g !== '');
  const bySet = {};
  for (const t of tiles) (bySet[t.g] ??= []).push(t.i);
  const sets = Object.keys(bySet).filter((s) => bySet[s].length >= 1);
  assert.ok(sets.length >= 3);
  const pick = [bySet[sets[0]][0], bySet[sets[1]][0], bySet[sets[2]][0]];
  g.castles = pick;
  g.owners[sets[0]] = 0; g.owners[sets[1]] = 0; g.owners[sets[2]] = 0;
  assert.ok(evalM(g, 0).includes('castlebuilder'));
  g.owners[sets[2]] = 1;
  assert.ok(!evalM(g, 0).includes('castlebuilder'), 'a castle of a captured set crumbles');
  g.owners[sets[2]] = null;
  assert.ok(!evalM(g, 0).includes('castlebuilder'), 'unowned');
  g.owners[sets[2]] = 0; g.castles = pick.slice(0, 2);
  assert.ok(!evalM(g, 0).includes('castlebuilder'), 'two castles');
  delete g.castles;
  assert.ok(!evalM(g, 0).includes('castlebuilder'), 'no castles field');
});

// ---------------------------------------------------------------- run feats
function wonRun(over = {}) {
  const r = createRun(3, { mapId: 'forest' });
  Object.assign(r, { status: 'won', boardIndex: 6, siegesTried: 2, siegeWinBoards: 0, dxHits: 2, castles: 1, ogres: 1, tollsPaid: 5, feedAll: false, flawless: false, lessonRun: false, bailoutUsed: true, playSecs: 5000, visited: ['n1', 'n2a'], history: [], ownedItemIds: [PERMANENT_ITEMS[0].id] });
  return Object.assign(r, over);
}
const prof = (over = {}) => ({ ...defaultProfile(), ...over });
const feats = (run, p = prof()) => evaluateRunAchievements(run, p);
const has = (ids, id) => ids.includes(id);

test('run feats: the three slayers need a won run on that map; a lost run or another map does not', () => {
  for (const [map, id] of [['forest', 'gorehorn'], ['desert', 'ssarak'], ['mountain', 'frostbight']]) {
    const ids = feats(wonRun({ mapId: map }));
    assert.ok(has(ids, id), id);
    for (const other of ['gorehorn', 'ssarak', 'frostbight']) if (other !== id) assert.ok(!has(ids, other), `${map} must not earn ${other}`);
    assert.ok(!has(feats(wonRun({ mapId: map, status: 'lost' })), id), 'lost');
  }
});

test('run feats: No Safety Net needs a won run with the bailout unused', () => {
  assert.ok(has(feats(wonRun({ bailoutUsed: false })), 'nosafetynet'));
  assert.ok(!has(feats(wonRun({ bailoutUsed: true })), 'nosafetynet'));
  assert.ok(!has(feats(wonRun({ bailoutUsed: false, status: 'lost' })), 'nosafetynet'));
});

test('run feats: Flawless Run needs the flag on a won run', () => {
  assert.ok(has(feats(wonRun({ flawless: true })), 'flawlessrun'));
  assert.ok(!has(feats(wonRun({ flawless: false })), 'flawlessrun'));
  assert.ok(!has(feats(wonRun({ flawless: true, status: 'lost' })), 'flawlessrun'));
});

test('run feats: Pacifist, Clean Hands, Open Door, No Hired Muscle need zero counters on a won run and are closed to the lesson run', () => {
  const cases = [['pacifist', 'siegesTried'], ['cleanhands', 'dxHits'], ['opendoor', 'castles'], ['nohiredmuscle', 'ogres']];
  for (const [id, field] of cases) {
    const all0 = { siegesTried: 0, dxHits: 0, castles: 0, ogres: 0 };
    assert.ok(has(feats(wonRun(all0)), id), `${id} with ${field} 0`);
    assert.ok(!has(feats(wonRun({ ...all0, [field]: 1 })), id), `${id} with ${field} 1`);
    assert.ok(!has(feats(wonRun({ ...all0, lessonRun: true })), id), `${id} lesson run`);
    assert.ok(!has(feats(wonRun({ ...all0, status: 'lost' })), id), `${id} lost run`);
  }
  // the exemption touches only those four
  const lesson = feats(wonRun({ siegesTried: 0, dxHits: 0, castles: 0, ogres: 0, lessonRun: true, tollsPaid: 0, flawless: true, bailoutUsed: false }));
  for (const id of ['pacifist', 'cleanhands', 'opendoor', 'nohiredmuscle']) assert.ok(!has(lesson, id), id);
  for (const id of ['tollfree', 'flawlessrun', 'nosafetynet', 'gorehorn']) assert.ok(has(lesson, id), `${id} is still open to the lesson run`);
});

test('run feats: Total Warlord needs a siege won on every board played', () => {
  assert.ok(has(feats(wonRun({ boardIndex: 6, siegeWinBoards: 6 })), 'warlordrun'));
  assert.ok(!has(feats(wonRun({ boardIndex: 6, siegeWinBoards: 5 })), 'warlordrun'));
  assert.ok(has(feats(wonRun({ boardIndex: 5, siegeWinBoards: 5 })), 'warlordrun'), 'a gauntlet run is one board shorter');
  assert.ok(!has(feats(wonRun({ boardIndex: 6, siegeWinBoards: 6, status: 'lost' })), 'warlordrun'));
  assert.ok(!has(feats(wonRun({ boardIndex: 0, siegeWinBoards: 0 })), 'warlordrun'), 'no boards is not a feat');
});

test('run feats: Bare Hands needs no Gem Store items and no power-up bought; the Coin Purse and skins are allowed', () => {
  const base = { ownedItemIds: [], history: [] };
  assert.ok(has(feats(wonRun(base)), 'barehands'));
  assert.ok(has(feats(wonRun({ ...base, history: [{ type: 'buy', boardIndex: 2, ref: COIN_PURSE.id }] })), 'barehands'), 'purse allowed');
  assert.ok(has(feats(wonRun({ ...base, pawnSkinId: 'wyrm', ownedPawnSkinIds: ['basic', 'wyrm'] })), 'barehands'), 'skins allowed');
  assert.ok(!has(feats(wonRun({ ...base, history: [{ type: 'buy', boardIndex: 2, ref: POWER_UPS[0].id }] })), 'barehands'), 'power-up');
  assert.ok(!has(feats(wonRun({ ...base, ownedItemIds: [PERMANENT_ITEMS[0].id] })), 'barehands'), 'permanent item');
  assert.ok(!has(feats(wonRun({ ...base, status: 'lost' })), 'barehands'));
});

test('run feats: Penny Pincher needs no buy at all (the Coin Purse counts as a buy)', () => {
  assert.ok(has(feats(wonRun({ history: [{ type: 'match', boardIndex: 1, won: true }, { type: 'leave', boardIndex: 2 }] })), 'pennypincher'));
  assert.ok(!has(feats(wonRun({ history: [{ type: 'buy', boardIndex: 2, ref: COIN_PURSE.id }] })), 'pennypincher'));
  assert.ok(!has(feats(wonRun({ history: [{ type: 'buy', boardIndex: 2, ref: POWER_UPS[0].id }] })), 'pennypincher'));
  assert.ok(!has(feats(wonRun({ history: [], status: 'lost' })), 'pennypincher'));
});

test('run feats: Toll Free, Feeding Time, Speed Run (1800 yes, 1801 no) and Gauntlet Runner', () => {
  assert.ok(has(feats(wonRun({ tollsPaid: 0 })), 'tollfree'));
  assert.ok(!has(feats(wonRun({ tollsPaid: 1 })), 'tollfree'));
  assert.ok(has(feats(wonRun({ feedAll: true })), 'feedingtime'));
  assert.ok(!has(feats(wonRun({ feedAll: false })), 'feedingtime'));
  assert.ok(has(feats(wonRun({ playSecs: 1800 })), 'speedrun'));
  assert.ok(!has(feats(wonRun({ playSecs: 1801 })), 'speedrun'));
  assert.ok(has(feats(wonRun({ playSecs: 0 })), 'speedrun'));
  assert.ok(!has(feats(wonRun({ playSecs: 1 , status: 'lost' })), 'speedrun'));
  assert.ok(has(feats(wonRun({ visited: ['n1', 'n2a', 'gauntlet', 'n4'] })), 'gauntletrunner'));
  assert.ok(!has(feats(wonRun({ visited: ['n1', 'n2a', 'n3a', 'n4'] })), 'gauntletrunner'));
  assert.ok(!has(feats(wonRun({ visited: ['n1', 'gauntlet'], status: 'lost' })), 'gauntletrunner'));
});

test('run feats: lost runs earn none of the 13 won-run feats; a run still playing earns nothing', () => {
  const WON_ONLY = ['gorehorn', 'ssarak', 'frostbight', 'nosafetynet', 'flawlessrun', 'pacifist', 'warlordrun', 'cleanhands', 'opendoor', 'nohiredmuscle', 'barehands', 'pennypincher', 'tollfree', 'feedingtime', 'speedrun', 'gauntletrunner'];
  const perfect = { siegesTried: 0, siegeWinBoards: 6, dxHits: 0, castles: 0, ogres: 0, tollsPaid: 0, feedAll: true, flawless: true, bailoutUsed: false, playSecs: 10, visited: ['n1', 'gauntlet'], history: [], ownedItemIds: [] };
  const MAPID = { gorehorn: 'forest', ssarak: 'desert', frostbight: 'mountain' };
  for (const id of WON_ONLY) assert.ok(has(feats(wonRun({ ...perfect, mapId: MAPID[id] ?? 'forest' })), id), `a perfect won run earns ${id}`);
  for (const id of WON_ONLY) assert.ok(!has(feats(wonRun({ ...perfect, mapId: MAPID[id] ?? 'forest', status: 'lost' })), id), `a lost run must not earn ${id}`);
  assert.deepEqual(feats(wonRun({ ...perfect, status: 'playing' }), prof({ runsStarted: 99, winStreak: 9, bossesBeaten: 7 })), []);
});

test('run feats: Three Crowns needs all three bits; Back for More at 4/5/9/10; Hot Streak at 1/2/3', () => {
  for (const [bits, yes] of [[0, false], [1, false], [2, false], [3, false], [4, false], [5, false], [6, false], [7, true]]) assert.equal(has(feats(wonRun(), prof({ bossesBeaten: bits })), 'threecrowns'), yes, `bits ${bits}`);
  for (const [n, a, b] of [[4, false, false], [5, true, false], [9, true, false], [10, true, true]]) {
    const ids = feats(wonRun(), prof({ runsStarted: n }));
    assert.equal(has(ids, 'back5'), a, `back5 at ${n}`);
    assert.equal(has(ids, 'back10'), b, `back10 at ${n}`);
  }
  for (const [n, a, b] of [[1, false, false], [2, true, false], [3, true, true]]) {
    const ids = feats(wonRun(), prof({ winStreak: n }));
    assert.equal(has(ids, 'hot2'), a, `hot2 at ${n}`);
    assert.equal(has(ids, 'hot3'), b, `hot3 at ${n}`);
  }
  // the lifetime counts come from profileAfterRun: a lost run counts toward Back for More but breaks the streak
  let p = prof({ runsStarted: 4, winStreak: 2 });
  const lostRun = wonRun({ status: 'lost', runNo: 4, seed: 101 });
  p = profileAfterRun(p, lostRun);
  const ids = feats(lostRun, p);
  assert.ok(has(ids, 'back5') && !has(ids, 'hot2'), `${ids}`);
  const wonR = wonRun({ runNo: 5, seed: 102, mapId: 'desert' });
  p = profileAfterRun(p, wonR);
  assert.equal(p.winStreak, 1);
  assert.ok(!has(feats(wonR, p), 'hot2'));
  p = profileAfterRun(p, wonRun({ runNo: 6, seed: 103, mapId: 'mountain' }));
  assert.equal(p.winStreak, 2);
  assert.ok(has(feats(wonR, p), 'hot2'));
  // Three Crowns through three real settles on the three maps
  let q = prof();
  const out = [];
  BRANCH_MAP_IDS.forEach((m, i) => { const r = wonRun({ mapId: m, runNo: i, seed: 200 + i }); q = profileAfterRun(q, r); out.push(has(feats(r, q), 'threecrowns')); });
  assert.deepEqual(out, [false, false, true]);
});

// ================================================================ e. awardAchievements
test('awardAchievements: first time sets the bit and adds gems; second time adds nothing; unknown ignored; several in one call', () => {
  const p0 = prof({ gems: 7 });
  const a = awardAchievements(p0, ['revenge']);
  assert.equal(a.gems, 2);
  assert.equal(a.profile.gems, 9);
  assert.ok(hasAchievement(a.profile.earnedAchievements, 'revenge'));
  assert.deepEqual(a.newlyEarned, [{ id: 'revenge', name: 'Sweet Revenge', gems: 2 }]);
  assert.equal(p0.gems, 7, 'the input profile is not changed');
  assert.equal(p0.earnedAchievements, '');
  const b = awardAchievements(a.profile, ['revenge']);
  assert.equal(b.gems, 0); assert.equal(b.profile.gems, 9); assert.deepEqual(b.newlyEarned, []);
  assert.equal(b.profile, a.profile, 'unchanged profile returned');
  const c = awardAchievements(a.profile, ['nope', '', 'ropes']);
  assert.equal(c.gems, 2); assert.equal(c.profile.gems, 11);
  assert.deepEqual(c.newlyEarned.map((x) => x.id), ['ropes']);
  const d = awardAchievements(prof(), ['threecrowns', 'comeback', 'hot3', 'back5']);
  assert.equal(d.gems, 30 + 8 + 20 + 4);
  assert.equal(d.profile.gems, 62);
  assert.deepEqual(d.newlyEarned.map((x) => x.id), ['threecrowns', 'comeback', 'hot3', 'back5'], 'in the order given');
  const dup = awardAchievements(prof(), ['odds', 'odds', 'odds']);
  assert.equal(dup.gems, 12, 'a repeated id in one call pays once');
  const all = awardAchievements(prof(), [...ACHIEVEMENT_ORDER]);
  assert.equal(all.gems, ACHIEVEMENT_ORDER.reduce((s, id) => s + ACHIEVEMENT_GEMS[id], 0));
  assert.equal(all.newlyEarned.length, 70);
  for (const id of ACHIEVEMENT_ORDER) assert.ok(hasAchievement(all.profile.earnedAchievements, id), id);
  assert.equal(awardAchievements(all.profile, [...ACHIEVEMENT_ORDER]).gems, 0);
});

test('awardAchievements: the bits survive a save round trip and mergeAchievements; the gem sum never exceeds the cap', () => {
  const all = awardAchievements(prof(), ACHIEVEMENT_ORDER.filter((_, i) => i % 3 === 0));
  const t = encodeSave(saveFromRun(all.profile, null, null));
  const d = decodeSave(t);
  assert.equal(d.ok, true);
  assert.equal(d.data.profile.earnedAchievements, all.profile.earnedAchievements);
  assert.equal(d.data.profile.gems, all.profile.gems);
  assert.equal(awardAchievements(d.data.profile, ACHIEVEMENT_ORDER).newlyEarned.length, 70 - ACHIEVEMENT_ORDER.filter((_, i) => i % 3 === 0).length, 'only the not yet earned pay after a reload');
  const x = awardAchievements(prof(), ['comeback', 'hot3']).profile.earnedAchievements;
  const y = awardAchievements(prof(), ['odds', 'back5']).profile.earnedAchievements;
  const m = mergeAchievements(x, y);
  for (const id of ['comeback', 'hot3', 'odds', 'back5']) assert.ok(hasAchievement(m, id), id);
  assert.ok(!hasAchievement(m, 'ropes'));
  // merging then awarding pays nothing for what either side had
  assert.equal(awardAchievements({ ...prof(), earnedAchievements: m }, ['comeback', 'odds', 'hot3', 'back5']).gems, 0);
  assert.equal(awardAchievements(prof({ gems: 1e9 - 1 }), ['threecrowns']).profile.gems, 1e9, 'capped');
});

// ================================================================ f. history storage
test('history storage: compactWinChance / expandWinChance round trip (whole percents), clamped', () => {
  const rows = [{ round: 1, chances: [0.5, 0.25, 0.25] }, { round: 2, chances: [0.01, 0.99, 0] }, { round: 12, chances: [1, 0, 0] }];
  const c = compactWinChance(rows);
  assert.deepEqual(c, [[1, 50, 25, 25], [2, 1, 99, 0], [12, 100, 0, 0]]);
  assert.deepEqual(expandWinChance(c), rows);
  assert.deepEqual(compactWinChance(expandWinChance(c)), c);
  assert.deepEqual(compactWinChance([{ round: 3, chances: [-0.2, 1.4, 0.333] }]), [[3, 0, 100, 33]]);
  assert.deepEqual(compactWinChance([]), []);
  assert.deepEqual(expandWinChance([]), []);
});

function runAtBoard(seed, target) {
  let s = createRun(seed);
  for (let g = 0; g < 60 && s.status === 'playing'; g++) {
    const nx = runNext(s);
    if (nx.kind === 'match') { if (s.boardIndex === target) return s; s = matchResult(s, { won: true, siegeWins: 0 }); }
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  return null;
}
function runAtBoss(seed) {
  let s = createRun(seed);
  for (let g = 0; g < 80 && s.status === 'playing'; g++) {
    const nx = runNext(s);
    if (nx.kind === 'match') { if (runNode(s).boss) return s; s = matchResult(s, { won: true, siegeWins: 0 }); }
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  return null;
}
function matchFor(run, seed) {
  const setup = matchSetup(run, 0);
  return createMatch({ seed, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: setup.config });
}
/** One action of the match; the person is played by the sharp AI. */
function actOnce(m, bot) {
  const a = whoActs(m);
  if (a.human) {
    let r = applyHuman(m, chooseIntent(m.game, a.seat, 'balanced', bot, 'sharp'));
    if (!r.ok) r = applyHuman(m, { type: 'pass' });
    assert.ok(r.ok, r.reason);
  } else stepAi(m);
  drainEvents(m);
}
const fullProfile = () => ({ ...defaultProfile(), gems: 999999, ownedItemIds: PERMANENT_ITEMS.flatMap((it) => it.prices.map(() => it.id)), goldEarned: 999999999, playSecs: 999999999, knockouts: 999999999, runsStarted: 999999999, runsWon: 999999999, bossesBeaten: 7, winStreak: 999999999, earnedAchievements: awardAchievements(prof(), ACHIEVEMENT_ORDER).profile.earnedAchievements, settledRun: '4294967295:999999999' });

test('history storage: MatchSnapshot.w survives save/load; [] too; old 4- and 5-element snapshots load without it', () => {
  const s = runAtBoard(3, 2);
  assert.ok(s);
  const m = matchFor(s, 5);
  const bot = createBotRng(1, 0);
  for (let i = 0; i < 8; i++) actOnce(m, bot);
  const snap = snapshotMatch(m);
  const n = m.game.players.length;
  const w = [[1, ...Array(n).fill(33)], [2, 50, ...Array(n - 1).fill(7)], [3, 0, 100, ...Array(n - 2).fill(0)]].map((r) => r.slice(0, n + 1));
  const withW = encodeSave(saveFromRun(prof(), s, { ...snap, a: [3, 1, 2], w }));
  const d = decodeSave(withW);
  assert.equal(d.ok, true);
  assert.notEqual(d.data.match, null);
  assert.deepEqual(d.data.match.w, w);
  assert.deepEqual(d.data.match.a, [3, 1, 2]);
  assert.deepEqual(d.data.match.h, snap.h);
  // an empty history ("tracking on, nothing sampled") stays an empty list, which differs from absent
  const dEmpty = decodeSave(encodeSave(saveFromRun(prof(), s, { ...snap, w: [] })));
  assert.equal(dEmpty.ok, true);
  assert.deepEqual(dEmpty.data.match.w, []);
  // snapshots from before: no accumulators, no history
  const four = decodeSave(encodeSave(saveFromRun(prof(), s, snap)));
  assert.equal(four.ok, true); assert.notEqual(four.data.match, null); assert.equal(four.data.match.w, undefined); assert.equal(four.data.match.a, undefined);
  const five = decodeSave(encodeSave(saveFromRun(prof(), s, { ...snap, a: [1, 2, 3] })));
  assert.equal(five.ok, true); assert.notEqual(five.data.match, null); assert.equal(five.data.match.w, undefined); assert.deepEqual(five.data.match.a, [1, 2, 3]);
  // hostile histories refuse the snapshot, keep the run
  const seal = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, '0'); };
  const raw = JSON.parse(withW.slice(0, -8));
  for (const bad of [[[1, 50]], [[1, 101, 0, 0].slice(0, n + 1)], 'x', Array.from({ length: 61 }, (_, i) => [i + 1, ...Array(n).fill(1)])]) {
    const o = clone(raw); o.m[5] = bad;
    const dd = decodeSave(seal(o));
    assert.equal(dd.ok, true, JSON.stringify(bad).slice(0, 40));
    assert.notEqual(dd.data.run, null);
    assert.equal(dd.data.match, null, `refused ${JSON.stringify(bad).slice(0, 40)}`);
  }
});

test('history storage: worst-case save with history (full profile, long run, late 4-seat boss board, 20 history rows) stays under SAVE_MAX_CHARS', () => {
  const run = runAtBoss(7);
  assert.ok(run, 'a run reached its boss board');
  Object.assign(run, { siegesTried: 99999, siegeWinBoards: 6, dxHits: 99999, castles: 99999, ogres: 99999, tollsPaid: 99999, feedAll: false, flawless: false, lessonRun: true, playSecs: 9999999, gems: 999999, gold: 999, favors: 99 });
  const m = matchFor(run, 11);
  const n = m.game.players.length;
  assert.equal(n, 4, 'a boss board has 4 seats');
  const bot = createBotRng(3, 0);
  const rowsFor = (k) => Array.from({ length: k }, (_, i) => [i + 1, ...Array.from({ length: n }, (_, s) => (i * 7 + s * 13) % 101)]);
  let worst = 0, worstNoW = 0, worstStep = 0, maxW60 = 0, dropped = 0, taken = 0;
  for (let i = 0; i < 4000 && whoActs(m); i++) {
    actOnce(m, bot);
    if (i % 25 !== 0) continue;
    const snap = snapshotMatch(m);
    snap.a = [999999, 99999, 99999];
    const base = encodeSave(saveFromRun(fullProfile(), run, snap)).length;
    const withW = encodeSave(saveFromRun(fullProfile(), run, { ...snap, w: rowsFor(20) }));
    const d = decodeSave(withW);
    taken++;
    if (d.ok && d.data.match === null) dropped++;
    assert.ok(withW.length <= SAVE_MAX_CHARS, `save is ${withW.length} chars at step ${i}`);
    assert.equal(d.ok, true);
    if (withW.length > worst) { worst = withW.length; worstStep = i; worstNoW = base; }
    maxW60 = Math.max(maxW60, encodeSave(saveFromRun(fullProfile(), run, { ...snap, w: rowsFor(60) })).length);
  }
  console.log(`# worst-case save with 20-row history: ${worst} chars (same state without history: ${worstNoW}; history adds ${worst - worstNoW}); 60 rows: ${maxW60}; cap ${SAVE_MAX_CHARS}; at step ${worstStep}; snapshots taken ${taken}, dropped by the codec ${dropped}`);
  assert.ok(worst > 0 && worst <= SAVE_MAX_CHARS);
  assert.ok(maxW60 <= SAVE_MAX_CHARS, `60 history rows: ${maxW60}`);
  assert.equal(dropped, 0, 'no snapshot was dropped for size');
  // HUD level guard (wrapped text limit), for the record
  const wrapped = JSON.stringify({ v: 1, d: encodeSave(saveFromRun(fullProfile(), run, { ...snapshotMatch(m), w: rowsFor(20) })) }).length;
  const lim = Number(/const SAVE_WRAPPED_MAX_CHARS: number = (\d+);/.exec(HUD)[1]);
  console.log(`# wrapped worst-case text at the end of that board: ${wrapped} of ${lim}`);
  assert.ok(wrapped <= lim, `wrapped ${wrapped} > ${lim}: the HUD would drop the snapshot`);
});

// ================================================================ g. HUD wiring
function lift(name, params, free) {
  const at = HUD.indexOf(`private ${name}(`);
  assert.ok(at >= 0, `${name} not found`);
  const end = HUD.indexOf('\n  }\n', at);
  const src = HUD.slice(at, end) + '\n  }';
  const code = stripTypeScriptTypes(src.replace(`private ${name}`, `function ${name}`));
  return (env) => new Function(...Object.keys(env), `${code}\nreturn ${name};`)(...Object.values(env));
}

function makeHud(overrides = {}) {
  const log = [];
  const saves = [];
  const env = {
    dcTexture: () => null, awardAchievements, achievementDef, evaluateMatchAchievements, evaluateRunAchievements, expandWinChance, startWinChance, ownKnockouts,
    foldMatchIntoRun, goldAfterWin, profileAfterRun, runMatchResult: matchResult,
    profileAddMatchStats: (p) => p, carryWorth: () => 5, WIN_CHANCE_ROLLOUTS_PER_FRAME: 1, WIN_CHANCE_ROLLOUTS_IDLE: 3, WIN_CHANCE_DRAIN_PER_FRAME: 6, WIN_CHANCE_DRAIN_MAX_FRAMES: 300, WIN_CHANCE_SAVE_FLUSH_MAX: 2, console: { log: (x) => log.push(x) },
  };
  const hud = {
    profile: prof(), run: null, pendingRun: null, pendingMatch: null, match: null, tut: null, lesson: null, variant: null, winRows: null, winJobs: [], winQueuedRound: 0,
    winChanceHistory: null, endDrain: null, winIncomplete: false, anim: null, battle: null, rollHold: null, ended: false, doubleSwing: false, boardSiegeWins: 0, boardCastles: 0, boardOgres: 0, boardGold: 0, popups: [], sessionEconomy: false, seed: 1,
    payoutDue: false, runCanAdvance: false, liveSnap: null, log, saves, renders: 0, render() { this.renders++; },
    writeSave(run, snap) { saves.push({ run: run === null ? null : clone(run), profile: clone(this.profile) }); },
    saveRun() { saves.push({ run: clone(this.run), profile: clone(this.profile) }); },
    noteLessonPlayed() {},
    ...overrides,
  };
  for (const name of ['grantAchievements', 'awardMatchAchievements', 'runOnEnd', 'tickWinChance', 'queueWinChance', 'stepWinJobs', 'settleBoard', 'drainWinChance', 'flushOlderWinJobs']) hud[name] = lift(name)(env);
  return hud;
}

/** A finished game where the person (seat 0) wins and earns several match achievements. */
function winningGame(n = 3) {
  const g = won(blank(n));
  g.round = 9; // untouchable, blitz-able knockout win
  g.stats.dxSave = { 0: 2, 1: 0, 2: 0 }; // saved + cursed
  g.stats.siegeLog = [siege({ win: true, captured: true, to: 'a', revenge: true }), siege({ win: true, captured: true, to: 'b' }), siege({ win: true, captured: true, to: 'c' })];
  return g;
}
const MATCH_IDS = (g, extra = {}) => evalM(g, 0, extra);

test('HUD wiring: source facts (stamp art-49, ropes, double swing count, run feats after profileAfterRun, tickWinChance in onTick)', () => {
  assert.ok(HUD.includes("const BUILD_STAMP = '2026-12-18-art-59';"));
  assert.match(HUD, /this\.profile = profileAfterRun\(this\.profile, this\.run\);\s+this\.writeSave\(null, null\);\s+try \{[^]*?evaluateRunAchievements\(this\.run, this\.profile\)/);
  assert.match(HUD, /if \(m\.event\.type === 'moved' && m\.event\.via === 'swing' && m\.event\.seat === match\.humanSeat\) \{\s+this\.swingsThisTurn \+= 1;\s+if \(this\.swingsThisTurn >= 2\) this\.doubleSwing = true;\s+\} else if \(m\.event\.type === 'turn_ended'\) \{\s+this\.swingsThisTurn = 0;/);
  assert.ok(HUD.includes("this.grantAchievements(['ropes'], false)"));
  assert.ok(HUD.includes('this.tickWinChance();'));
  assert.equal((HUD.match(/\bevaluateMatchAchievements\(/g) ?? []).length, 1, 'one match-level evaluation site');
  assert.equal((HUD.match(/\bevaluateRunAchievements\(/g) ?? []).length, 1, 'one run-level evaluation site');
  assert.equal((HUD.match(/\bawardAchievements\(/g) ?? []).length, 1, 'one award site');
  assert.equal((HUD.match(/this\.awardMatchAchievements\(/g) ?? []).length, 2, 'runOnEnd (all or main) and the drain (trackers)');
  assert.equal((HUD.match(/this\.doubleSwing = false;/g) ?? []).length, 1, 'reset once per board start');
  assert.ok(HUD.includes("const lessonBoard = this.lesson !== null || this.variant?.lessonBoard === true;"));
  assert.ok(HUD.includes('runBoard: this.run !== null && this.variant !== null'));
  assert.ok(/if \(this\.tut !== null\) return;\s+try \{\s+const lessonBoard/.test(HUD), 'the guided tutorial never awards match achievements');
});

test('HUD wiring: scrimmage — achievement gems go to the profile once, and a second evaluation pays nothing', () => {
  const g = winningGame();
  const ids = MATCH_IDS(g);
  assert.ok(ids.length >= 3, `${ids}`);
  const hud = makeHud({ profile: prof({ gems: 10 }), match: { game: g, humanSeat: 0 } });
  hud.awardMatchAchievements(hud.match);
  const gems = ids.reduce((s, id) => s + ACHIEVEMENT_GEMS[id], 0);
  assert.equal(hud.profile.gems, 10 + gems);
  for (const id of ids) assert.ok(hasAchievement(hud.profile.earnedAchievements, id));
  assert.equal(hud.saves.length, 1, 'a scrimmage saves the profile at once');
  hud.awardMatchAchievements(hud.match);
  assert.equal(hud.profile.gems, 10 + gems, 'the same achievements again pay nothing');
  assert.equal(hud.saves.length, 1, 'and do not save again');
  assert.equal(hud.popups.length, ids.length, 'one popup each, no repeats');
  // First Descent is not for scrimmages
  assert.ok(!ids.includes('firstdescent'));
});

test('HUD wiring: scrimmage while a saved run waits — the waiting run gets the gems too, and settling it later counts them once', () => {
  const g = winningGame();
  const ids = MATCH_IDS(g);
  const gems = ids.reduce((s, id) => s + ACHIEVEMENT_GEMS[id], 0);
  const run = { ...createRun(3), gems: 10 };
  const hud = makeHud({ profile: prof({ gems: 10 }), pendingRun: run, match: { game: g, humanSeat: 0 } });
  hud.awardMatchAchievements(hud.match);
  assert.equal(hud.profile.gems, 10 + gems);
  assert.equal(hud.pendingRun.gems, 10 + gems);
  assert.equal(hud.saves[0].run.gems, 10 + gems, 'the run is saved with its gems');
  const settled = profileAfterRun(hud.profile, { ...hud.pendingRun, status: 'lost', favors: 0 });
  assert.equal(settled.gems, 10 + gems, 'settling takes the run gems: neither lost nor doubled');
});

function runHud(run, game, humanWon, profile) {
  const hud = makeHud({ profile, run, match: { game, humanSeat: 0 }, variant: { label: 'dungeon run', lessonBoard: false } });
  hud.runOnEnd(humanWon);
  return hud;
}

test('HUD wiring: mid-run board — match achievements land in the run, survive to the settle, and are not paid twice', () => {
  const s = runAtBoard(3, 3);
  assert.ok(s);
  const g = winningGame();
  const ids = MATCH_IDS(g, { runBoard: true });
  assert.ok(ids.includes('firstdescent'));
  const gems = ids.reduce((x, id) => x + ACHIEVEMENT_GEMS[id], 0);
  const run = { ...s, gems: 20 };
  const hud = runHud(run, g, true, prof({ gems: 20 }));
  assert.equal(hud.run.status, 'playing');
  const matchAward = hud.run.gemsEarned - run.gemsEarned;
  assert.ok(matchAward >= 3);
  assert.equal(hud.run.gems, 20 + gems + matchAward, 'run gems = start + achievements + board award, each once');
  assert.equal(hud.profile.gems, 20 + gems, 'the profile copy got the achievements once (it is replaced from the run at the settle)');
  // the run ends later (lost on a later board): the profile gems come from the run, with the achievements inside, once
  const lost = { ...hud.run, status: 'lost' };
  const after = profileAfterRun(hud.profile, lost);
  assert.equal(after.gems, 20 + gems + matchAward + favorGems(lost.favors));
  for (const id of ids) assert.ok(hasAchievement(after.earnedAchievements, id), `${id} kept`);
  // a replay of the same wins pays nothing: every id is already in the mask
  assert.equal(awardAchievements(after, ids).gems, 0);
});

test('HUD wiring: lost board in a run — the gems earned on the losing board are kept by the settle', () => {
  const s = runAtBoard(3, 3);
  const g = blank(); g.winner = 1;
  g.players[0].out = true;
  g.players[0].ko = { cause: 'toll', amount: 3, tile: 0, round: 3, creditor: 1, order: 1, inBribe: false, postTurns: 1 };
  assert.ok(MATCH_IDS(g, { runBoard: true }).includes('monsterchow'));
  const hud = runHud({ ...s, gems: 20 }, g, false, prof({ gems: 20 }));
  assert.equal(hud.run.status, 'lost');
  const gain = ACHIEVEMENT_GEMS.monsterchow + ACHIEVEMENT_GEMS.bribed * 0;
  const ids = MATCH_IDS(g, { runBoard: true });
  const expect = ids.reduce((x, id) => x + ACHIEVEMENT_GEMS[id], 0);
  assert.ok(expect >= gain);
  assert.equal(hud.profile.gems, 20 + expect + favorGems(hud.run.favors), 'the settled profile holds the start gems plus the achievements (once) plus leftover favors');
  assert.equal(hud.profile.runsStarted, 1);
  assert.ok(hasAchievement(hud.profile.earnedAchievements, 'monsterchow'));
});

test('HUD wiring: last board of a won run — board achievements, the board award and the run feats are each paid once, with the earned mask saved', () => {
  const s = runAtBoss(7);
  assert.ok(s);
  const g = winningGame(4);
  g.bossChamber = { set: 'a', seat: 2, name: 'Boss' };
  g.players[2].ko = { cause: 'toll', amount: 3, tile: 0, round: 3, creditor: 0, order: 1, inBribe: false, postTurns: 2 };
  const ids = MATCH_IDS(g, { runBoard: true });
  assert.ok(ids.includes('bossslayer') && ids.includes('firstdescent'));
  const matchGems = ids.reduce((x, id) => x + ACHIEVEMENT_GEMS[id], 0);
  const run = { ...s, gems: 50, favors: 0, siegesTried: 0, dxHits: 0, castles: 0, ogres: 0, tollsPaid: 0, ownedItemIds: [], history: [] };
  const start = prof({ gems: 50, runsStarted: 4 });
  const hud = runHud(run, g, true, start);
  assert.equal(hud.run.status, 'won');
  // independent reference: board award from the run state, then run feats against the settled profile
  const ref = matchResult({ ...run, gems: 50 + matchGems }, { won: true, siegeWins: 0, goldAfter: 0, ownKnockouts: ownKnockouts(g, 0) });
  const refRun = foldMatchIntoRun(ref, g, 0, true, { castles: 0, ogres: 0 }, false);
  const settled = profileAfterRun(awardAchievements(start, ids).profile, refRun);
  const feats = evaluateRunAchievements(refRun, settled);
  assert.ok(feats.includes('back5') && feats.includes('nosafetynet') || feats.length >= 2, `${feats}`);
  assert.ok(feats.every((f) => !ids.includes(f)), 'match-level and run-level ids never overlap, so no id can pay twice in one board end');
  const featGems = feats.reduce((x, id) => x + ACHIEVEMENT_GEMS[id], 0);
  assert.equal(hud.profile.gems, refRun.gems + favorGems(refRun.favors) + featGems, 'gems = run gems (achievements inside) + favors + run feats, no loss, no double');
  assert.equal(hud.run.gems, refRun.gems, 'the HUD run holds the start gems, the match achievements and the board award exactly once');
  for (const id of [...ids, ...feats]) assert.ok(hasAchievement(hud.profile.earnedAchievements, id), `${id} in the saved mask`);
  assert.equal(hud.profile.runsStarted, 5);
  // the last save holds the final profile (a feat earned after the settle is saved again), and no run
  const last = hud.saves[hud.saves.length - 1];
  assert.equal(last.run, null);
  assert.equal(last.profile.gems, hud.profile.gems);
  assert.equal(last.profile.earnedAchievements, hud.profile.earnedAchievements);
  // paying the same run's feats again (any later evaluation) pays nothing
  assert.equal(awardAchievements(hud.profile, [...ids, ...feats]).gems, 0);
});

test('HUD wiring: a run feat already earned in an earlier run pays nothing the second time; the first time pays', () => {
  const s = runAtBoss(7);
  const g = winningGame(4);
  const run = { ...s, gems: 50, favors: 0, siegesTried: 0, dxHits: 0, castles: 0, ogres: 0, tollsPaid: 0, ownedItemIds: [], history: [] };
  const first = runHud(run, g, true, prof({ gems: 50 }));
  const second = runHud({ ...run, gems: first.profile.gems, runNo: 1, seed: run.seed }, g, true, { ...first.profile });
  // the second run pays: its board award, leftover favors and the one feat that is new (Hot Streak, streak 2); nothing of the first run again
  const before = first.profile;
  const newFeats = evaluateRunAchievements(second.run, second.profile).filter((id) => !hasAchievement(before.earnedAchievements, id));
  assert.deepEqual(newFeats, ['hot2'], 'only Hot Streak is new in the second run; every other feat was already paid in the first');
  assert.ok(hasAchievement(second.profile.earnedAchievements, 'hot2'), 'the second consecutive win earns Hot Streak');
  const hotPaid = second.profile.gems - (second.run.gems + favorGems(second.run.favors));
  assert.equal(hotPaid, ACHIEVEMENT_GEMS.hot2, 'only Hot Streak was paid on top of the run gems');
  assert.equal(first.run.gems - 50 - favorGems(0) > 0, true);
  const again = awardAchievements(first.profile, evaluateRunAchievements(first.run, first.profile));
  assert.equal(again.gems, 0);
});

test('HUD wiring: the first-run lesson board — only First Descent is earned, run feats stay closed to the lesson run', () => {
  const g = winningGame();
  const s = runAtBoard(3, 1);
  assert.ok(s);
  const hud = makeHud({ profile: prof({ gems: 0 }), run: { ...s, gems: 0 }, match: { game: g, humanSeat: 0 }, variant: { label: 'dungeon run', lessonBoard: true } });
  hud.awardMatchAchievements(hud.match);
  assert.deepEqual(hud.popups.map((p) => p.title), ['Achievement: First Descent +2 gems']);
  assert.equal(hud.run.gems, 2);
  assert.equal(hud.profile.gems, 2);
  const tut = makeHud({ profile: prof(), tut: {}, match: { game: g, humanSeat: 0 } });
  tut.awardMatchAchievements(tut.match);
  assert.equal(tut.profile.gems, 0, 'the guided tutorial awards nothing');
});

test('HUD wiring: tickWinChance samples round 1, one row per round in order, nothing for the lesson, the tutorial, an ended match or an untracked board; fast rounds leave no gap (nothing is dropped)', () => {
  const g0 = createGame({ seed: 4, players: mkPlayers(3) });
  const match = { game: g0, humanSeat: 0 };
  const hud = makeHud({ match, winRows: [], winChanceHistory: [], seed: 77 });
  let frames = 0;
  while (hud.winRows.length < 1 && frames++ < 400) hud.tickWinChance();
  assert.equal(hud.winRows.length, 1);
  assert.equal(hud.winRows[0][0], 1);
  assert.equal(hud.winRows[0].length, 1 + 3);
  assert.ok(Math.abs(hud.winRows[0].slice(1).reduce((a, b) => a + b, 0) - 100) <= 2);
  assert.deepEqual(hud.winChanceHistory.map((h) => h.round), [1]);
  for (const o of [{ lesson: {} }, { tut: {} }, { ended: true }, { winRows: null }]) {
    const h = makeHud({ match, winRows: [], seed: 5, ...o });
    for (let i = 0; i < 100; i++) h.tickWinChance();
    assert.equal(h.winRows === null ? 0 : h.winRows.length, 0, JSON.stringify(Object.keys(o)));
    assert.equal(h.winJobs.length, 0);
  }
  // rounds advance faster than the rollouts finish (12 rounds, 10 frames each): every round is queued, none dropped, all finish in order
  const h3 = makeHud({ match: { game: createGame({ seed: 4, players: mkPlayers(3) }), humanSeat: 0 }, winRows: [], seed: 9 });
  for (let r = 1; r <= 12; r++) { h3.match.game.round = r; for (let i = 0; i < 10; i++) h3.tickWinChance(); }
  for (let i = 0; i < 2000 && h3.winJobs.length > 0; i++) h3.tickWinChance();
  assert.deepEqual(h3.winRows.map((x) => x[0]), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 'no gap, no repeat, in order');
  assert.equal(winChanceUsable(expandWinChance(h3.winRows), { round: 13 }), true);
});

test('HUD wiring: Learned the Ropes — awarded once when the tutorial finishes (no banner, saved), not on a skip or an early exit, never twice', () => {
  const marks = [];
  const mk = (view, extra = {}) => {
    const hud = makeHud({ tut: { awaiting: () => 'exited', view: () => view }, profile: prof({ gems: 5 }), ...extra });
    let menu = 0;
    hud.goToMenu = () => { menu++; };
    const f = lift('tutorialExited')({ markTutorialHandled: () => marks.push(1), console: { log() {} } });
    hud.tutorialExited = f;
    return { hud, menus: () => menu };
  };
  const a = mk({ finished: true, exitReason: 'finished' });
  assert.equal(a.hud.tutorialExited(), true);
  assert.equal(a.hud.profile.gems, 7);
  assert.ok(hasAchievement(a.hud.profile.earnedAchievements, 'ropes'));
  assert.deepEqual(a.hud.popups, [], 'no banner: the menu follows at once');
  assert.equal(a.hud.saves.length, 1);
  assert.equal(a.menus(), 1);
  // again (replaying the tutorial): nothing more
  a.hud.tut = { awaiting: () => 'exited', view: () => ({ finished: true, exitReason: 'finished' }) };
  a.hud.tutorialExited();
  assert.equal(a.hud.profile.gems, 7);
  assert.equal(a.hud.saves.length, 1);
  for (const view of [{ finished: false, exitReason: 'skip' }, { finished: false, exitReason: 'exit' }]) {
    const b = mk(view);
    b.hud.tutorialExited();
    assert.equal(b.hud.profile.gems, 5, JSON.stringify(view));
    assert.equal(b.hud.saves.length, 0);
  }
  // a saved run waiting in the menu gets the two gems too (its settle would otherwise overwrite them)
  const run = { ...createRun(3), gems: 5 };
  const c = mk({ finished: true, exitReason: 'finished' }, { pendingRun: run });
  c.hud.tutorialExited();
  assert.equal(c.hud.pendingRun.gems, 7);
  assert.equal(profileAfterRun(c.hud.profile, { ...c.hud.pendingRun, status: 'lost', favors: 0 }).gems, 7);
});

test('runs end to end: every map, shortcut or not, boards all won with a siege won on each — Total Warlord, Gauntlet Runner and the board count agree with the real run flow', () => {
  const perfect = () => { const g = blank(2); g.winner = 0; g.stats.siegeLog = [siege({ att: 0, def: 1, win: true })]; g.players[1].out = true; g.players[1].ko = { cause: 'toll', amount: 2, tile: 0, round: 2, creditor: 0, order: 1, inBribe: false, postTurns: 1 }; return g; };
  const seen = { gauntlet: 0, plain: 0 };
  for (let seed = 1; seed <= 40; seed++) for (const viaGauntlet of [true, false]) {
    let s = createRun(seed);
    let boards = 0;
    for (let guard = 0; guard < 60 && s.status === 'playing'; guard++) {
      const nx = runNext(s);
      if (nx.kind === 'match') {
        boards++;
        s = matchResult(s, { won: true, siegeWins: 1 });
        s = foldMatchIntoRun(s, perfect(), 0, true, { castles: 0, ogres: 0 }, false);
      } else if (nx.kind === 'choose') {
        const opt = nx.options.find((o) => (o.id === 'gauntlet') === viaGauntlet) ?? nx.options[0];
        s = chooseNode(s, opt.id);
      } else s = leaveStop(s);
    }
    assert.equal(s.status, 'won', `seed ${seed}`);
    assert.equal(s.boardIndex, boards, 'boardIndex equals boards played');
    assert.equal(s.siegeWinBoards, boards);
    const p = profileAfterRun(defaultProfile(), s);
    const ids = evaluateRunAchievements(s, p);
    assert.ok(ids.includes('warlordrun'), `seed ${seed} boards ${boards}`);
    assert.equal(ids.includes('gauntletrunner'), s.visited.includes('gauntlet'), `seed ${seed}`);
    seen[s.visited.includes('gauntlet') ? 'gauntlet' : 'plain']++;
    assert.ok(!ids.includes('nosafetynet') === s.bailoutUsed);
    assert.ok(!ids.includes('pennypincher') === s.history.some((h) => h.type === 'buy'));
  }
  assert.ok(seen.gauntlet > 0 && seen.plain > 0, JSON.stringify(seen));
  assert.deepEqual(BRANCH_MAP_IDS, ['forest', 'desert', 'mountain']);
});

test('DEFECT ropes: Learned the Ropes must be reachable from the shipped menu (the guided tutorial is started by an event that something sends, or the lesson-board end awards it)', () => {
  const dir = new URL('../scripts/', import.meta.url);
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  let sent = 0;
  for (const f of files) sent += (read('scripts/' + f).match(/sendLocally\(\s*DcStartTutorialEvent/g) ?? []).length;
  // the menu's Tutorial button sends DcStartDungeonRunEvent {tutorial: true}: the scripted lesson board, not the guided session that awards 'ropes'
  const awardedByLesson = /noteLessonPlayed\(\): void \{[^]*?'ropes'[^]*?\n  \}/.test(HUD) || /runOnEnd\(humanWon: boolean\): void \{[^]*?'ropes'[^]*?\n  \}/.test(HUD);
  assert.ok(sent > 0 || awardedByLesson, 'nothing sends DcStartTutorialEvent and the lesson-board end does not award ropes: the only award site (tutorialExited) is unreachable, so Learned the Ropes can never be earned');
});

test('every achievement id has a registered ach_<id> texture in DcAssets.ts (icon slots and the earned popup resolve it)', () => {
  const assets = read('scripts/DcAssets.ts');
  for (const id of ACHIEVEMENT_ORDER) {
    const m = assets.match(new RegExp(`^\\s*ach_${id}: new TextureAsset\\("trashbyrdsteam/ach_${id}_png_[0-9a-f]+@ach_${id}\\.png"\\)`, 'm'));
    assert.ok(m, `ach_${id} is not registered in DC_TEXTURES`);
  }
  assert.equal((assets.match(/^\s*ach_\w+: new TextureAsset/gm) ?? []).length, ACHIEVEMENT_ORDER.length, 'no stray ach_ keys');
});

test('unearned achievement rows fade: 0.4 unearned, 1 earned, bound once per row on the icon-and-text container', () => {
  const hud = fs.readFileSync('scripts/DcHud.ts', 'utf8');
  const xaml = fs.readFileSync('UI/DcHud.xaml', 'utf8');
  assert.match(hud, /const ACH_UNEARNED_FADE = 0\.4;/);
  assert.match(hud, /fade: done \? 1 : ACH_UNEARNED_FADE/);
  for (let i = 0; i < 12; i++) {
    assert.match(hud, new RegExp(`public ach${i}Fade: number = 1;`));
    assert.ok(hud.includes(`vm.ach${i}Fade = rows[${i}]?.fade ?? 1;`), `row ${i} fills fade`);
    assert.equal([...xaml.matchAll(new RegExp(`Opacity="\\{Binding ach${i}Fade\\}"`, 'g'))].length, 1, `row ${i} bound once`);
  }
});
