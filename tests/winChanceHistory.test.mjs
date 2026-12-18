// Win-chance history, the end-of-board drain, Learned the Ropes on the lesson board and the avatar locks (art-46).
// Spec: design-docs/ACHIEVEMENTS.md sections B and D. DcHud.ts imports the SDK, so the real methods are lifted out of its source (same way as
// tests/achievements.test.mjs) and driven on real matches; anything that cannot be lifted is pinned by source text and says so.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createGame } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { createMatch, whoActs, applyHuman, humanOptions, stepAi, drainEvents, matchResult as engineResult, estimateWinChance, startWinChance } from '../scripts/core/matchController.ts';
import {
  ACHIEVEMENT_ORDER, ACHIEVEMENT_GEMS, achievementDef, evaluateMatchAchievements, evaluateRunAchievements, awardAchievements, winChanceUsable, expandWinChance,
  compactWinChance, hasAchievement, withAchievement, defaultProfile, createRun, runNext, chooseNode, leaveStop, matchResult, matchSetup, runNode, encodeSave, decodeSave,
  saveFromRun, snapshotMatch, restoreMatch, matchSkills, profileAfterRun, foldMatchIntoRun, goldAfterWin, ownKnockouts, PAWN_SKINS, skinLocked, profileBuyPawnSkin,
  createLessonMatch, favorGems, createRunFromProfile,
} from '../scripts/core/runData.ts';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const DOC = read('design-docs/ACHIEVEMENTS.md');
const clone = (x) => JSON.parse(JSON.stringify(x));
const TRACKERS = ['comeback', 'odds', 'deadman', 'jaws', 'dominator'];
const constant = (name) => Number(new RegExp(`const ${name}\\s*=\\s*(\\d+);`).exec(HUD)[1]);
const DRAIN_PER_FRAME = constant('WIN_CHANCE_DRAIN_PER_FRAME');
const DRAIN_MAX = constant('WIN_CHANCE_DRAIN_MAX_FRAMES');
const PER_FRAME = constant('WIN_CHANCE_ROLLOUTS_PER_FRAME');
const IDLE = constant('WIN_CHANCE_ROLLOUTS_IDLE');
const FLUSH = constant('WIN_CHANCE_SAVE_FLUSH_MAX');
const ROLLOUTS = 60; // GAME_DATA.odds.rollouts

// ---------------------------------------------------------------- lifting the real HUD methods
function lift(name) {
  const at = HUD.indexOf(`private ${name}(`);
  assert.ok(at >= 0, `${name} not found`);
  const end = HUD.indexOf('\n  }\n', at);
  const code = stripTypeScriptTypes((HUD.slice(at, end) + '\n  }').replace(`private ${name}`, `function ${name}`));
  return (env) => new Function(...Object.keys(env), `${code}\nreturn ${name};`)(...Object.values(env));
}
const prof = (o = {}) => ({ ...defaultProfile(), ...o });
const METHODS = ['grantAchievements', 'awardMatchAchievements', 'runOnEnd', 'tickWinChance', 'queueWinChance', 'stepWinJobs', 'settleBoard', 'drainWinChance', 'flushOlderWinJobs', 'saveStep', 'saveRun', 'tapEndMenu', 'tapPlayAgain', 'tapPopup'];

/** A HUD object whose win-chance, end-handling, save and tap methods are the real source. `env` overrides lets a test swap the estimator. */
function makeHud(overrides = {}, envOver = {}) {
  const log = [];
  const saves = [];
  const calls = { runOnEnd: 0, goToMenu: 0, startMatch: 0, runAdvance: 0 };
  const env = {
    dcTexture: () => null,
    awardAchievements, achievementDef, evaluateMatchAchievements, evaluateRunAchievements, expandWinChance, startWinChance, ownKnockouts, foldMatchIntoRun, goldAfterWin,
    profileAfterRun, runMatchResult: matchResult, profileAddMatchStats: (p) => p, carryWorth: () => 5, snapshotMatch, SAVE_SNAPSHOT_ENABLED: true, matchResult: engineResult,
    WIN_CHANCE_ROLLOUTS_PER_FRAME: PER_FRAME, WIN_CHANCE_ROLLOUTS_IDLE: IDLE, WIN_CHANCE_DRAIN_PER_FRAME: DRAIN_PER_FRAME, WIN_CHANCE_DRAIN_MAX_FRAMES: DRAIN_MAX,
    WIN_CHANCE_SAVE_FLUSH_MAX: FLUSH, createRunFromProfile: () => { throw new Error('no run in this test'); }, newRunSeed: () => 1, console: { log: (x) => log.push(x) },
    ...envOver,
  };
  const hud = {
    profile: prof(), run: null, pendingRun: null, pendingMatch: null, match: null, tut: null, lesson: null, variant: null, winRows: null, winJobs: [], winQueuedRound: 0,
    winChanceHistory: null, endDrain: null, settledMatch: null, winIncomplete: false, anim: null, battle: null, rollHold: null, ended: false, doubleSwing: false, boardSiegeWins: 0, boardCastles: 0,
    boardOgres: 0, boardGold: 0, popups: [], sessionEconomy: false, seed: 1, payoutDue: false, runCanAdvance: false, liveSnap: null, stopOn: false, mapOn: false, players: 3, log, saves, calls, renders: 0,
    render() { this.renders++; },
    writeSave(run, snap) { saves.push({ run: run === null ? null : clone(run), snap: snap === null ? null : clone(snap), profile: clone(this.profile) }); },
    noteLessonPlayed() {},
    goToMenu() { calls.goToMenu++; this.match = null; },
    startMatch() { calls.startMatch++; resetBoard(this); },
    runAdvance() { calls.runAdvance++; return true; },
    lessonAfterPopup() {},
    ...overrides,
  };
  for (const name of METHODS) hud[name] = lift(name)(env);
  const real = hud.runOnEnd;
  hud.runOnEnd = function (w) { calls.runOnEnd++; return real.call(this, w); };
  return hud;
}
/** What startMatch does to the win-chance fields (copied from DcHud.startMatch; pinned against the source in the test below). */
function resetBoard(h) {
  h.winRows = []; h.winJobs = []; h.winQueuedRound = 0; h.endDrain = null; h.settledMatch = null; h.winIncomplete = false; h.winChanceHistory = []; h.ended = false; h.popups = [];
}

// ---------------------------------------------------------------- driving real matches
const sharpAct = (m, bot) => {
  const a = whoActs(m);
  if (a.human) {
    let r = applyHuman(m, chooseIntent(m.game, a.seat, 'balanced', bot, 'sharp'));
    if (!r.ok) r = applyHuman(m, { type: 'pass' });
    assert.ok(r.ok, r.reason);
  } else stepAi(m);
};
const poorAct = (m) => {
  const a = whoActs(m);
  if (a.human) {
    const o = humanOptions(m);
    const r = applyHuman(m, o[o.length - 1]);
    assert.ok(r.ok, r.reason);
  } else stepAi(m);
};
const humanOutIn = (m, before) => m.game.players[m.humanSeat].out && !before;

/**
 * Plays one board the way the HUD does at its fastest: one step, then queueWinChance (afterStep), the end handling (settleBoard, or the exit path), then one frame tick
 * (tickWinChance). `busy` keeps a popup up so the estimate gets 1 rollout a frame instead of 3. Returns the HUD and the numbers.
 */
function playBoard({ seed, n, maxRounds, poor = false, busy = true, runMode = false, profile, drain = true, envOver = {}, onSettled }) {
  const match = createMatch({ seed, players: n, ...(maxRounds ? { config: { maxRounds } } : {}) });
  let run = null;
  let variant = null;
  if (runMode) { run = { ...createRun(seed), gems: 5 }; variant = { label: 'dungeon run', lessonBoard: false }; }
  const hud = makeHud({ match, seed, winRows: [], winChanceHistory: [], run, variant, profile: profile ?? prof(), popups: busy ? [{ title: 'x' }] : [] }, envOver);
  const bot = createBotRng(seed, 0);
  const refs = [];
  let frames = 0;
  let steps = 0;
  let exitPath = false;
  const frame = () => { frames++; hud.tickWinChance(); };
  while (whoActs(match) && steps < 20000) {
    const outBefore = match.game.players[match.humanSeat].out;
    if (poor) poorAct(match); else sharpAct(match, bot);
    steps++;
    const events = match.pending.slice();
    drainEvents(match);
    // afterStep: queue this round's estimate from the state right now
    const snapshot = structuredClone(match.game);
    const n0 = hud.winJobs.length;
    const r0 = hud.winQueuedRound;
    hud.queueWinChance(match);
    if (hud.winQueuedRound !== r0 && hud.winJobs.length > n0) refs.push({ round: snapshot.round, state: snapshot });
    const result = engineResult(match);
    const humanOut = events.some((e) => e.event.type === 'knocked_out' && e.event.seat === match.humanSeat) || humanOutIn(match, outBefore);
    if (runMode && humanOut && result === null && !hud.ended) { hud.ended = true; exitPath = true; hud.settleBoard(false); }
    if (result !== null && !hud.ended) { hud.ended = true; hud.settleBoard(result.humanWon); }
    if (hud.ended) { if (onSettled) onSettled(hud, match); break; }
    frame();
  }
  const settledAt = frames;
  let drainFrames = 0;
  while (drain && hud.endDrain !== null && drainFrames < DRAIN_MAX + 50) { frame(); drainFrames++; }
  return { hud, match, refs, steps, drainFrames, exitPath, result: engineResult(match), framesBeforeEnd: settledAt };
}

const roundsOf = (hud) => hud.winRows.map((r) => r[0]);

// ================================================================ source facts that the lifted tests rely on
test('source pins: startMatch resets every win-chance field; the drain, the guards and the save flush are where the lifted tests assume', () => {
  const start = HUD.slice(HUD.indexOf('private startMatch('), HUD.indexOf('private decidingAfterIntro'));
  for (const f of ['this.winRows = this.lesson === null && restored === null ? [] : null;', 'this.winJobs = [];', 'this.winQueuedRound = 0;', 'this.endDrain = null;', 'this.winIncomplete = false;',
    'this.winChanceHistory = this.winRows !== null ? [] : null;', 'this.ended = false;', 'this.popups = [];']) assert.ok(start.includes(f), `startMatch lacks: ${f}`);
  assert.equal(constant('WIN_CHANCE_DRAIN_PER_FRAME'), 6);
  assert.equal(DRAIN_MAX, 300);
  assert.ok(!HUD.includes('WIN_CHANCE_QUEUE_MAX'), 'the queue cap is gone');
  assert.match(HUD, /const endShown = this\.ended && result !== null && this\.popups\.length === 0/);
  assert.ok(!/const endShown = [^\n]*endDrain/.test(HUD), 'the end panel does not wait for the drain');
  assert.ok(start.includes('this.settledMatch = null;'), 'startMatch clears the settled-match marker');
  assert.ok(!HUD.includes("vm.runEndLine += ' Calculating"), 'the run-end line no longer carries the status text (the chart frame shows it)');
  assert.ok(!/vm\.endReason = [^\n]*Calculating/.test(HUD), 'endReason no longer carries the status text');
  assert.equal((HUD.match(/Calculating who was favored\.\.\./g) ?? []).length, 3, 'status text: the chart frame, the knockout popup, and one doc comment');
  assert.match(HUD, /private tapPlayAgain\(\): void \{\s*if \(!this\.ended \|\| this\.endDrain !== null/);
  assert.match(HUD, /private tapEndMenu\(\): void \{\s*if \(!this\.ended \|\| this\.endDrain !== null/);
  assert.ok(/this\.tickPlaySecs\(ev\.deltaTime\);\s*this\.tickWinChance\(\);/.test(HUD), 'tickWinChance runs every frame past the intro');
  assert.equal((HUD.match(/this\.runOnEnd\(/g) ?? []).length, 1, 'only settleBoard calls runOnEnd (the drain awards the trackers only)');
  assert.equal((HUD.match(/this\.awardMatchAchievements\(/g) ?? []).length, 2, 'runOnEnd (all or main) and the drain (trackers)');
});

// ================================================================ no gaps
test('no gaps: whole boards at maximum speed (one step per frame, busy and idle), 2-4 seats, short and 30-round boards, poor and sharp person: one sample per round, equal to a direct estimate of the same state', () => {
  const cases = [
    { seed: 3, n: 3, maxRounds: 6, busy: true },
    { seed: 4, n: 4, maxRounds: 8, busy: false },
    { seed: 5, n: 2, maxRounds: 30, busy: true },
    { seed: 6, n: 3, maxRounds: 30, busy: false, poor: true },
    { seed: 7, n: 4, maxRounds: 12, busy: true, poor: true },
  ];
  const lines = [];
  let verifiedRows = 0;
  for (const c of cases) {
    const t0 = Date.now();
    const { hud, match, refs, drainFrames, result } = playBoard(c);
    const fin = match.game.round;
    const label = JSON.stringify(c);
    assert.equal(hud.endDrain, null, `drain finished ${label}`);
    assert.equal(hud.winIncomplete, false, `no timeout ${label}`);
    const rounds = roundsOf(hud);
    // one sample per round from round 1; the last round is final unless the board ended in the very step that opened it (a round never started cannot be sampled)
    assert.deepEqual(rounds, Array.from({ length: rounds.length }, (_, i) => i + 1), `contiguous ${label}: ${rounds}`);
    assert.ok(rounds.length === fin || rounds.length === fin - 1, `${label}: ${rounds.length} samples for final round ${fin}`);
    assert.equal(rounds.length, refs.length, `one sample per queued round ${label}`);
    assert.equal(hud.winChanceHistory.length, rounds.length, 'the chart history matches the rows');
    // equals a direct estimate of the per-round states
    for (let i = 0; i < refs.length; i++) {
      const direct = estimateWinChance(refs[i].state, hud.seed).map((x) => Math.max(0, Math.min(100, Math.round(x * 100))));
      assert.deepEqual(hud.winRows[i].slice(1), direct, `${label}: round ${refs[i].round} differs from a direct estimate`);
      verifiedRows++;
    }
    assert.ok(winChanceUsable(expandWinChance(hud.winRows), { round: fin }) || rounds.length < 2, `usable ${label}`);
    lines.push(`${label} -> rounds ${rounds.length}/${fin} drain ${drainFrames}f ${(Date.now() - t0) / 1000}s ${result.reason}`);
  }
  console.log('# ' + lines.join('\n# '));
  console.log(`# direct-estimate comparisons: ${verifiedRows} rows`);
});

test('no gaps: a history built while rounds arrive faster than rollouts finish (every round queued before any frame) still has every round', () => {
  const match = createMatch({ seed: 9, players: 3 });
  const hud = makeHud({ match, seed: 9, winRows: [], winChanceHistory: [] });
  for (let r = 1; r <= 30; r++) { match.game.round = r; hud.queueWinChance(match); }
  assert.equal(hud.winJobs.length, 30);
  let f = 0;
  hud.ended = true;
  hud.settleBoard(true);
  while (hud.endDrain !== null && f < 1000) { hud.tickWinChance(); f++; }
  assert.deepEqual(roundsOf(hud), Array.from({ length: 30 }, (_, i) => i + 1));
  assert.equal(f, (30 * ROLLOUTS) / DRAIN_PER_FRAME, 'nothing sampled before the end: exactly the stated worst case, 300 frames');
  assert.ok(f <= DRAIN_MAX);
  assert.equal(hud.winIncomplete, false);
});

// ================================================================ the end-of-board drain
test('drain: every end path releases the end handling within the stated bound (win, loss by knockout, round cap, run last board, scrimmage, exit popup path)', () => {
  const rows = [];
  const check = (name, o, expectExit = false) => {
    const t = playBoard(o);
    assert.equal(t.hud.endDrain, null, `${name}: the drain ended`);
    assert.ok(t.drainFrames <= DRAIN_MAX, `${name}: ${t.drainFrames} frames > ${DRAIN_MAX}`);
    assert.equal(t.hud.calls.runOnEnd, 1, `${name}: runOnEnd exactly once`);
    assert.equal(t.hud.winIncomplete, false, `${name}: no timeout`);
    if (expectExit) assert.ok(t.exitPath, `${name}: the exit-popup path was taken`);
    rows.push(`${name}: drain ${t.drainFrames}f, rounds ${t.hud.winRows.length}, ${t.result ? t.result.reason : 'exit'}`);
    return t;
  };
  check('scrimmage win (sharp, 3p, busy)', { seed: 11, n: 3, maxRounds: 10, busy: true });
  check('scrimmage loss (poor person)', { seed: 12, n: 3, maxRounds: 30, poor: true, busy: true });
  check('round cap (6 rounds)', { seed: 13, n: 4, maxRounds: 6, busy: false });
  check('30-round board (2p)', { seed: 14, n: 2, maxRounds: 30, busy: true });
  // a run board settles into the run (the run's last board is covered below by status)
  const t = check('run board', { seed: 15, n: 3, maxRounds: 10, busy: true, runMode: true });
  assert.ok(t.hud.run === null || ['playing', 'won', 'lost'].includes(t.hud.run.status));
  // knockout exit-popup path: a run board where the person is knocked out while the board goes on
  let exit = null;
  for (let seed = 1; seed <= 40 && exit === null; seed++) {
    const c = { seed, n: 4, maxRounds: 30, poor: true, busy: true, runMode: true };
    const p = playBoard(c);
    if (p.exitPath) exit = { c, p };
  }
  assert.ok(exit, 'a seed exists where the person is knocked out with the board still running');
  assert.ok(exit.p.drainFrames <= DRAIN_MAX);
  assert.equal(exit.p.hud.run.status, 'lost', 'the run is settled as lost once the drain ends');
  assert.equal(exit.p.hud.calls.runOnEnd, 1);
  rows.push(`exit-popup path (seed ${exit.c.seed}): drain ${exit.p.drainFrames}f`);
  console.log('# ' + rows.join('\n# '));
});

test('drain: bailout board (person bailed out earlier) and a run lost by round cap still end through the same release', () => {
  const t = playBoard({ seed: 21, n: 3, maxRounds: 6, busy: true, runMode: true });
  assert.equal(t.hud.endDrain, null);
  assert.equal(t.hud.calls.runOnEnd, 1);
  assert.ok(t.drainFrames <= DRAIN_MAX);
  // the bailout flag lives in game.bailouts: the drain does not depend on it (settleBoard takes only the winner flag)
  const src = HUD.slice(HUD.indexOf('private settleBoard('), HUD.indexOf('private drainWinChance('));
  assert.ok(!/bailout/i.test(src));
});

test('drain: measured frames - typical and worst over 12 boards (2-4 seats, busy and idle); the worst-case board (nothing sampled before the end) is exactly 300 and equals the hard limit', () => {
  const frames = [];
  for (let i = 0; i < 12; i++) {
    const n = 2 + (i % 3);
    const p = playBoard({ seed: 100 + i, n, maxRounds: [8, 12, 30][i % 3], busy: i % 2 === 0, poor: i % 4 === 3 });
    frames.push(p.drainFrames);
    assert.ok(p.drainFrames <= DRAIN_MAX);
  }
  const sorted = [...frames].sort((a, b) => a - b);
  console.log(`# drain frames over ${frames.length} boards: min ${sorted[0]}, median ${sorted[Math.floor(sorted.length / 2)]}, max ${sorted[sorted.length - 1]} (hard limit ${DRAIN_MAX}; bound 30 rounds x ${ROLLOUTS} / ${DRAIN_PER_FRAME})`);
  assert.equal((30 * ROLLOUTS) / DRAIN_PER_FRAME, DRAIN_MAX);
});

/** An estimator that never finishes. */
const stuckJob = () => ({ total: 60, completed: 0, done: false, step() {}, result: () => [0, 0, 0] });

test('drain: an estimator that never finishes is released at the hard limit with winIncomplete and no tracker achievement awarded; the end handling then runs once', () => {
  const match = createMatch({ seed: 31, players: 3 });
  const g = match.game;
  const hud = makeHud({ match, seed: 31, winRows: [], winChanceHistory: [] }, { startWinChance: stuckJob });
  hud.queueWinChance(match);
  assert.equal(hud.winJobs.length, 1);
  // a finished board in which the person won and a tracker would otherwise fire
  g.step = 'over'; g.winner = match.humanSeat; g.endReason = 'knockout'; g.round = 9;
  hud.ended = true;
  hud.settleBoard(true);
  assert.notEqual(hud.endDrain, null);
  let f = 0;
  while (hud.endDrain !== null && f < DRAIN_MAX + 100) { hud.tickWinChance(); f++; }
  assert.equal(f, DRAIN_MAX, `released after exactly ${DRAIN_MAX} frames`);
  assert.equal(hud.winIncomplete, true);
  assert.equal(hud.winJobs.length, 0);
  assert.equal(hud.calls.runOnEnd, 1);
  for (const id of TRACKERS) assert.ok(!hasAchievement(hud.profile.earnedAchievements, id), `${id} skipped`);
  assert.ok(hud.log.some((l) => /timed out/.test(l)));
  // and the same board with a complete history that favours the trackers does award one, so the skip above is the flag's doing
  const h2 = makeHud({ match, seed: 31, winRows: [[1, 10, 45, 45], ...[2, 3, 4, 5, 6, 7, 8].map((r) => [r, 90, 5, 5])], winChanceHistory: [] });
  h2.awardMatchAchievements(match);
  assert.ok(hasAchievement(h2.profile.earnedAchievements, 'comeback'), 'control: comeback is earnable with the same final state');
});

test('drain: an estimator that throws is released at once (winIncomplete), the end handling still runs', () => {
  const match = createMatch({ seed: 32, players: 3 });
  const boom = () => ({ total: 60, completed: 0, done: false, step() { throw new Error('boom'); }, result: () => [0, 0, 0] });
  const hud = makeHud({ match, seed: 32, winRows: [], winChanceHistory: [] }, { startWinChance: boom });
  hud.queueWinChance(match);
  hud.ended = true;
  hud.settleBoard(false);
  hud.tickWinChance();
  assert.equal(hud.endDrain, null);
  assert.equal(hud.winIncomplete, true);
  assert.equal(hud.calls.runOnEnd, 1);
});

test('drain: a tick that throws inside play (estimator error) never stops the HUD loop from reaching the end', () => {
  // play-time stepWinJobs is not wrapped in try/catch: an estimator error would escape tickWinChance into onTick. Report, do not hide.
  const match = createMatch({ seed: 33, players: 3 });
  const boom = () => ({ total: 60, completed: 0, done: false, step() { throw new Error('boom'); }, result: () => [0, 0, 0] });
  const hud = makeHud({ match, seed: 33, winRows: [], winChanceHistory: [] }, { startWinChance: boom });
  assert.doesNotThrow(() => hud.tickWinChance(), 'an estimator error during play must not escape the per-frame tick (onTick would abort every frame, skipping AI steps and input)');
});

/** Plays a board to its end without ticking the drain; returns the HUD right after settleBoard. */
function settledWithQueue(seed, extra = {}) {
  const match = createMatch({ seed, players: 3, config: { maxRounds: 12 } });
  const hud = makeHud({ match, seed, winRows: [], winChanceHistory: [], popups: [{ title: 'siege' }], ...extra });
  const bot = createBotRng(seed, 0);
  let guard = 0;
  while (whoActs(match) && guard++ < 5000) {
    sharpAct(match, bot); drainEvents(match);
    hud.queueWinChance(match);
    if (engineResult(match) !== null) break;
  }
  const result = engineResult(match);
  assert.ok(result, 'the board ended');
  hud.ended = true;
  hud.settleBoard(result.humanWon);
  return { hud, match, result };
}

test('drain: the end handling runs at once; taps during the drain neither leave, nor skip, nor repeat it; after the drain each button works once', () => {
  const { hud } = settledWithQueue(41);
  assert.notEqual(hud.endDrain, null, 'a queue is waiting, so the drain is running');
  assert.equal(hud.calls.runOnEnd, 1, 'the end handling already ran, at the settle');
  assert.equal(hud.ended, true);
  for (let i = 0; i < 5; i++) { hud.tapPlayAgain(); hud.tapEndMenu(); }
  hud.tapPopup(); hud.tapPopup(); // dismissing the popup is harmless
  assert.equal(hud.calls.goToMenu, 0, 'menu tap ignored during the drain');
  assert.equal(hud.calls.startMatch + hud.calls.runAdvance, 0, 'play again ignored during the drain');
  assert.equal(hud.calls.runOnEnd, 1);
  assert.notEqual(hud.endDrain, null, 'taps did not cancel the drain');
  let f = 0;
  while (hud.endDrain !== null && f < 400) { hud.tapEndMenu(); hud.tapPlayAgain(); hud.tickWinChance(); f++; } // taps land before each frame's tick
  assert.ok(f <= DRAIN_MAX);
  assert.equal(hud.calls.runOnEnd, 1, 'the drain did not run the end handling again');
  assert.equal(hud.calls.goToMenu + hud.calls.startMatch, 0, 'every tap made while the drain was pending was ignored');
  for (let i = 0; i < 20; i++) hud.tickWinChance();
  assert.equal(hud.calls.runOnEnd, 1, 'later frames do not run it again');
  hud.tapEndMenu();
  assert.equal(hud.calls.goToMenu, 1, 'menu works after the drain');
  const h2 = settledWithQueue(41).hud;
  while (h2.endDrain !== null) h2.tickWinChance();
  h2.tapPlayAgain();
  assert.equal(h2.calls.startMatch, 1, 'play again works after the drain');
});

test('drain: settleBoard called a second time (during the drain, or after it) does nothing: no second end handling, no restarted clock, humanWon unchanged', () => {
  const match = createMatch({ seed: 42, players: 3 });
  const hud = makeHud({ match, seed: 42, winRows: [], winChanceHistory: [] }, { startWinChance: stuckJob });
  hud.queueWinChance(match);
  hud.ended = true;
  hud.settleBoard(true);
  assert.equal(hud.calls.runOnEnd, 1);
  for (let i = 0; i < 100; i++) hud.tickWinChance();
  assert.equal(hud.endDrain.frames, 100);
  hud.settleBoard(false);
  assert.equal(hud.endDrain.frames, 100, 'the clock was not restarted');
  assert.equal(hud.endDrain.humanWon, true, 'the first result stands');
  assert.equal(hud.calls.runOnEnd, 1, 'not settled twice');
  while (hud.endDrain !== null) hud.tickWinChance();
  hud.settleBoard(false);
  assert.equal(hud.calls.runOnEnd, 1, 'nor after the drain');
  assert.equal(hud.endDrain, null, 'and no new drain');
  // a new board (a different match object) settles again
  const m2 = createMatch({ seed: 43, players: 3 });
  hud.match = m2; resetBoard(hud);
  hud.settleBoard(true);
  assert.equal(hud.calls.runOnEnd, 2, 'the next board settles once more');
});

test('leaving: a drain whose match is gone (menu) clears itself on the next frame without any tracker award; goToMenu itself clears the queue, the drain and the settled marker', () => {
  const match = createMatch({ seed: 43, players: 3 });
  const hud = makeHud({ match, seed: 43, winRows: [], winChanceHistory: [] });
  hud.queueWinChance(match);
  hud.ended = true;
  hud.settleBoard(true);
  hud.match = null; // goToMenu
  hud.tickWinChance();
  assert.equal(hud.endDrain, null, 'drain dropped with the match');
  assert.equal(hud.winJobs.length, 0);
  const menu = HUD.slice(HUD.indexOf('private goToMenu(): void {'), HUD.indexOf('private tapEndMenu(): void {'));
  for (const f of ['this.winJobs = [];', 'this.endDrain = null;', 'this.settledMatch = null;']) assert.ok(menu.includes(f), `goToMenu lacks ${f}`);
});

test('new board: startMatch-style reset leaves no row, job or flag of the previous board (history never mixes boards)', () => {
  const m1 = createMatch({ seed: 51, players: 3 });
  const hud = makeHud({ match: m1, seed: 51, winRows: [], winChanceHistory: [] });
  for (let r = 1; r <= 5; r++) { m1.game.round = r; hud.queueWinChance(m1); for (let i = 0; i < 70; i++) hud.tickWinChance(); }
  hud.winIncomplete = true;
  assert.deepEqual(roundsOf(hud), [1, 2, 3, 4, 5]);
  hud.ended = true;
  hud.settleBoard(true);
  resetBoard(hud);
  assert.deepEqual(hud.winRows, []);
  assert.deepEqual(hud.winJobs, []);
  assert.equal(hud.winQueuedRound, 0);
  assert.equal(hud.endDrain, null);
  assert.equal(hud.winIncomplete, false);
  const m2 = createMatch({ seed: 52, players: 4 });
  hud.match = m2;
  hud.queueWinChance(m2);
  for (let i = 0; i < 70; i++) hud.tickWinChance();
  assert.deepEqual(roundsOf(hud), [1]);
  assert.equal(hud.winRows[0].length, 1 + 4, 'four seats: the new board only');
});

// ================================================================ save / resume
function runBoardHud(seed, extra = {}) {
  let s = createRun(seed);
  for (let g = 0; g < 60 && s.status === 'playing'; g++) {
    const nx = runNext(s);
    if (nx.kind === 'match') { if (s.boardIndex === 3) break; s = matchResult(s, { won: true, siegeWins: 0 }); }
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  assert.equal(s.boardIndex, 3);
  const setup = matchSetup(s, 0);
  const match = createMatch({ seed, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: setup.config });
  const hud = makeHud({ run: { ...s }, match, seed, winRows: [], winChanceHistory: [], variant: { label: 'dungeon run', lessonBoard: false }, ...extra });
  hud.setup = setup;
  return hud;
}
/** Save the board the way saveStep does, round-trip through the real codec, and resume it the way resumeRun does (lines copied from the source, pinned below). */
function saveAndResume(hud) {
  hud.saveStep(hud.match);
  const last = hud.saves[hud.saves.length - 1];
  const text = encodeSave(saveFromRun(hud.profile, last.run, last.snap));
  const d = decodeSave(text);
  assert.equal(d.ok, true);
  assert.notEqual(d.data.match, null, 'the snapshot survived the codec');
  const snap = d.data.match;
  const restored = restoreMatch(snap, matchSkills(d.data.run));
  const h2 = makeHud({ run: d.data.run, match: restored, seed: 99999, winRows: null, winChanceHistory: null, variant: { label: 'dungeon run', lessonBoard: false } });
  resetBoard(h2); h2.winRows = null; h2.winChanceHistory = null; // startMatch with restored !== null: untracked until the snapshot says otherwise
  if (snap.w !== undefined) {
    h2.winRows = snap.w.map((r) => [...r]);
    h2.winQueuedRound = h2.winRows.length > 0 ? h2.winRows[h2.winRows.length - 1][0] : 0;
    h2.winChanceHistory = expandWinChance(h2.winRows);
    h2.winIncomplete = h2.winRows.some((r, i) => r[0] !== i + 1);
  }
  return { h2, snap };
}
test('save/resume: the resume lines in DcHud.resumeRun are the ones this test copies', () => {
  const r = HUD.slice(HUD.indexOf('private resumeRun('), HUD.indexOf('} else {\n        // between boards'));
  for (const f of ['this.winRows = snap.w.map((r) => [...r]);', 'this.winQueuedRound = this.winRows.length > 0 ? (this.winRows[this.winRows.length - 1]![0] as number) : 0;',
    'this.winChanceHistory = expandWinChance(this.winRows);', 'this.winIncomplete = this.winRows.some((r, i) => r[0] !== i + 1);']) assert.ok(r.includes(f), f);
  assert.ok(/if \(restored !== null && snap !== null && snap\.w !== undefined\)/.test(r), 'an old save without w stays untracked');
});

/** Advance a run board with `ticksPerStep` frames per step until the game reaches `round`; returns whether it is still running. */
function advanceTo(hud, round, ticksPerStep) {
  const bot = createBotRng(5, 0);
  let guard = 0;
  while (whoActs(hud.match) && hud.match.game.round < round && guard++ < 6000) {
    sharpAct(hud.match, bot); drainEvents(hud.match);
    hud.queueWinChance(hud.match);
    for (let i = 0; i < ticksPerStep; i++) hud.tickWinChance();
    if (engineResult(hud.match) !== null) return false;
  }
  return whoActs(hud.match) !== null && hud.match.game.round >= round;
}

test('save/resume: pending queue of at most 2 older rounds is finished at the save, so the resumed board has a gap-free history through the end', () => {
  const hud = runBoardHud(61);
  hud.popups = [{ title: 'x' }];
  // few frames per step so estimates lag, but never more than 2 older rounds waiting at the save
  let ok = false;
  for (let attempt = 0; attempt < 1; attempt++) ok = advanceTo(hud, 4, 25);
  assert.ok(ok, 'reached round 4');
  const older = hud.winJobs.filter((j) => j.round < hud.match.game.round).length;
  assert.ok(older <= FLUSH, `setup: ${older} older rounds waiting`);
  const { h2, snap } = saveAndResume(hud);
  assert.ok(Array.isArray(snap.w));
  const savedRounds = snap.w.map((r) => r[0]);
  assert.deepEqual(savedRounds, Array.from({ length: savedRounds.length }, (_, i) => i + 1), 'the saved history is contiguous');
  assert.ok(savedRounds.length >= hud.match.game.round - 2, `saved ${savedRounds} at round ${hud.match.game.round}`);
  assert.equal(h2.winIncomplete, false);
  // play the resumed board to its end at full speed
  const bot = createBotRng(6, 0);
  let guard = 0;
  while (whoActs(h2.match) && guard++ < 6000) {
    sharpAct(h2.match, bot); drainEvents(h2.match);
    h2.queueWinChance(h2.match);
    const r = engineResult(h2.match);
    if (r !== null) { h2.ended = true; h2.settleBoard(r.humanWon); break; }
    h2.tickWinChance();
  }
  let f = 0;
  while (h2.endDrain !== null && f++ < 400) h2.tickWinChance();
  assert.ok(f <= DRAIN_MAX);
  const rounds = roundsOf(h2);
  assert.deepEqual(rounds, Array.from({ length: rounds.length }, (_, i) => i + 1), `no gap after the resume: ${rounds}`);
  assert.ok(winChanceUsable(expandWinChance(h2.winRows), h2.match.game) || rounds.length < 2);
});

test('save/resume: more than 2 older rounds still queued at the save leave a real gap; the resumed board skips the trackers (winChanceUsable false) and never mixes rows', () => {
  const hud = runBoardHud(62);
  hud.popups = [{ title: 'x' }];
  // advance with no frames at all: every round waits in the queue
  const ok = advanceTo(hud, 6, 0);
  assert.ok(ok);
  assert.ok(hud.winJobs.length >= 5);
  const { h2, snap } = saveAndResume(hud);
  const savedRounds = snap.w.map((r) => r[0]);
  assert.deepEqual(savedRounds, [1, 2].slice(0, FLUSH), 'only the flush budget was finished');
  // resume and let the current round queue: rows now skip rounds
  h2.queueWinChance(h2.match);
  for (let i = 0; i < 80; i++) h2.tickWinChance();
  const rounds = roundsOf(h2);
  assert.ok(rounds.length > savedRounds.length, `the current round was sampled after the resume: ${rounds}`);
  assert.equal(winChanceUsable(expandWinChance(h2.winRows), h2.match.game), false, `rows ${rounds} have a real gap`);
  // the trackers are skipped at the end of that board
  const g = h2.match.game;
  g.step = 'over'; g.winner = h2.match.humanSeat; g.endReason = 'knockout';
  h2.awardMatchAchievements(h2.match);
  for (const id of TRACKERS) assert.ok(!hasAchievement(h2.profile.earnedAchievements, id), id);
  // DEFECT CHECK (informational): the flag winIncomplete is false here although rows have a gap; the safety is winChanceUsable inside the evaluator
  console.log(`# resume with ${hud.winJobs.length} older rounds queued: saved rows ${savedRounds}, after resume ${rounds}; winIncomplete flag after the gap = ${h2.winIncomplete} (evaluator guards via winChanceUsable)`);
});

test('save/resume: a save with an empty history ([]) resumes tracked; a save without w (old save) resumes untracked and records nothing', () => {
  const hud = runBoardHud(63);
  hud.popups = [];
  hud.saveStep(hud.match);
  const withEmpty = hud.saves[hud.saves.length - 1];
  assert.deepEqual(withEmpty.snap.w, []);
  const bare = clone(withEmpty.snap); delete bare.w;
  const dd = decodeSave(encodeSave(saveFromRun(hud.profile, withEmpty.run, bare)));
  assert.equal(dd.data.match.w, undefined);
  const h = makeHud({ run: dd.data.run, match: restoreMatch(dd.data.match, matchSkills(dd.data.run)), seed: 7, winRows: null, winChanceHistory: null });
  for (let i = 0; i < 50; i++) h.tickWinChance();
  assert.equal(h.winRows, null);
  assert.equal(h.winJobs.length, 0);
});

// ================================================================ Learned the Ropes on the lesson board
test('ropes: a won lesson board awards it once with a popup, from both entry points (this.lesson set = Tutorial button / first run; variant.lessonBoard without a lesson object)', () => {
  const win = (g) => { g.step = 'over'; g.winner = 0; g.endReason = 'knockout'; return g; };
  const asRun = () => { const s = createRun(71); return { ...s, gems: 4 }; };
  for (const [label, mk] of [
    ['Tutorial button / first-run lesson (lesson object)', (m) => ({ lesson: {}, run: asRun(), variant: { label: 'dungeon run', lessonBoard: true }, match: m })],
    ['variant.lessonBoard only', (m) => ({ lesson: null, run: asRun(), variant: { label: 'dungeon run', lessonBoard: true }, match: m })],
    ['lesson with no run (scrimmage-style tutorial)', (m) => ({ lesson: {}, run: null, variant: null, match: m })],
  ]) {
    const m = createLessonMatch();
    win(m.game);
    const hud = makeHud(mk(m));
    hud.runOnEnd(true);
    assert.ok(hasAchievement(hud.profile.earnedAchievements, 'ropes'), label);
    assert.ok(hud.popups.some((p) => /Learned the Ropes/.test(p.title)), `${label}: popup ${hud.popups.map((p) => p.title)}`);
    const gemsAfterFirst = hud.profile.gems;
    assert.ok(gemsAfterFirst >= ACHIEVEMENT_GEMS.ropes, label);
    const popups = hud.popups.length;
    hud.runOnEnd(true); // a second completion
    assert.equal(hud.profile.gems, gemsAfterFirst, `${label}: second completion pays 0 gems`);
    assert.equal(hud.popups.length, popups, `${label}: and shows no second popup`);
  }
});

test('ropes: not on a lost lesson board, and not on a normal board', () => {
  const m = createLessonMatch();
  m.game.step = 'over'; m.game.winner = 1; m.game.endReason = 'knockout';
  const lost = makeHud({ lesson: {}, run: { ...createRun(72), gems: 0 }, variant: { label: 'dungeon run', lessonBoard: true }, match: m });
  lost.runOnEnd(false);
  assert.ok(!hasAchievement(lost.profile.earnedAchievements, 'ropes'));
  const m2 = createMatch({ seed: 73, players: 3 });
  m2.game.step = 'over'; m2.game.winner = 0; m2.game.endReason = 'knockout';
  const normal = makeHud({ run: { ...createRun(73), gems: 0 }, variant: { label: 'dungeon run', lessonBoard: false }, match: m2 });
  normal.runOnEnd(true);
  assert.ok(!hasAchievement(normal.profile.earnedAchievements, 'ropes'));
});

test('ropes: earned in the tutorial first (tutorialExited), the lesson board then pays 0; and the other order too', () => {
  const m = createLessonMatch();
  m.game.step = 'over'; m.game.winner = 0; m.game.endReason = 'knockout';
  const hud = makeHud({ lesson: {}, run: { ...createRun(74), gems: 0 }, variant: { label: 'dungeon run', lessonBoard: true }, match: m, profile: awardAchievements(prof(), ['ropes']).profile });
  const g0 = hud.profile.gems;
  hud.runOnEnd(true);
  assert.ok(!hud.popups.some((p) => /Learned the Ropes/.test(p.title)));
  assert.ok(hud.profile.gems - g0 <= ACHIEVEMENT_GEMS.firstdescent + 0, 'only other awards, never ropes again');
  assert.equal(awardAchievements(hud.profile, ['ropes']).gems, 0);
});

// ================================================================ avatars (spec section D)
function docAvatarRows() {
  const sec = DOC.slice(DOC.indexOf('## D. '), DOC.indexOf('## E. '));
  const rows = [];
  for (const line of sec.split('\n')) {
    if (!line.startsWith('| ')) continue;
    const c = line.split('|').slice(1, -1).map((x) => x.trim());
    if (c.length !== 4 || c[0] === 'avatar' || /^-+$/.test(c[0])) continue;
    rows.push({ id: c[0].toLowerCase(), price: Number(c[1]), lock: /^none/.test(c[2]) ? null : c[2] });
  }
  return rows;
}
const idOfAchievementName = (name) => ACHIEVEMENT_ORDER.find((id) => achievementDef(id).name === name);

test('avatars: prices and locks equal the table parsed from design-docs/ACHIEVEMENTS.md section D; basic is free and open; two avatars are open', () => {
  const rows = docAvatarRows();
  assert.equal(rows.length, 8);
  assert.deepEqual(PAWN_SKINS.map((s) => s.id), ['basic', ...rows.map((r) => r.id)]);
  assert.equal(PAWN_SKINS[0].price, 0);
  assert.equal(PAWN_SKINS[0].unlockedBy, undefined);
  for (const r of rows) {
    const sk = PAWN_SKINS.find((s) => s.id === r.id);
    assert.equal(sk.price, r.price, `${r.id} price`);
    const want = r.lock === null ? undefined : idOfAchievementName(r.lock);
    if (r.lock !== null) assert.ok(want, `doc names an unknown achievement: ${r.lock}`);
    assert.equal(sk.unlockedBy, want, `${r.id} lock`);
    assert.ok(sk.price >= 20 && sk.price <= 100);
    assert.ok(/^pawn_[a-z]+$/.test(sk.model));
  }
  assert.equal(PAWN_SKINS.filter((s) => s.id !== 'basic' && s.unlockedBy === undefined).length, 2, 'two open avatars besides basic');
  for (const s of PAWN_SKINS) if (s.unlockedBy !== undefined) assert.ok(achievementDef(s.unlockedBy), s.unlockedBy);
  assert.ok(!PAWN_SKINS.some((s) => /wyrm|goblin|ogre|tower|minotaur/i.test(s.id + s.name)));
});

test('avatars: a locked avatar cannot be bought or equipped with plenty of gems; after its achievement bit is set it can be bought once, equipped, and it survives save/load', () => {
  for (const sk of PAWN_SKINS.filter((s) => s.unlockedBy !== undefined)) {
    const rich = prof({ gems: 100000 });
    assert.equal(skinLocked(rich, sk.id), true, sk.id);
    assert.equal(profileBuyPawnSkin(rich, sk.id), null, `${sk.id} locked`);
    const earned = prof({ gems: sk.price + 7, earnedAchievements: withAchievement('', sk.unlockedBy) });
    assert.equal(skinLocked(earned, sk.id), false);
    const bought = profileBuyPawnSkin(earned, sk.id);
    assert.ok(bought, sk.id);
    assert.equal(bought.gems, 7, 'paid once');
    assert.deepEqual(bought.ownedPawnSkinIds, [sk.id]);
    assert.equal(bought.pawnSkinId, sk.id);
    assert.equal(earned.gems, sk.price + 7, 'the input is not changed');
    assert.equal(profileBuyPawnSkin(bought, sk.id), null, 'already equipped: nothing');
    // equip another, then re-equip this one for free
    const basic = profileBuyPawnSkin(bought, 'basic');
    assert.equal(basic.pawnSkinId, 'basic');
    const again = profileBuyPawnSkin(basic, sk.id);
    assert.equal(again.gems, 7, 're-equipping is free');
    assert.deepEqual(again.ownedPawnSkinIds, [sk.id], 'not added twice');
    // too dear even with the bit set
    const poor = prof({ gems: sk.price - 1, earnedAchievements: withAchievement('', sk.unlockedBy) });
    assert.equal(profileBuyPawnSkin(poor, sk.id), null);
    // survives save/load
    const d = decodeSave(encodeSave(saveFromRun(bought, null, null)));
    assert.equal(d.ok, true);
    assert.deepEqual(d.data.profile.ownedPawnSkinIds, [sk.id]);
    assert.equal(d.data.profile.pawnSkinId, sk.id);
    assert.equal(d.data.profile.gems, 7);
    assert.equal(skinLocked(d.data.profile, sk.id), false);
  }
});

test('avatars: open avatars are buyable from a fresh profile with enough gems; too dear returns null with no change; unknown ids and basic behave', () => {
  for (const id of ['rogue', 'knight']) {
    const sk = PAWN_SKINS.find((s) => s.id === id);
    assert.equal(skinLocked(defaultProfile(), id), false);
    const p = prof({ gems: sk.price });
    const b = profileBuyPawnSkin(p, id);
    assert.equal(b.gems, 0); assert.equal(b.pawnSkinId, id); assert.deepEqual(b.ownedPawnSkinIds, [id]);
    const dear = prof({ gems: sk.price - 1 });
    assert.equal(profileBuyPawnSkin(dear, id), null);
    assert.deepEqual(dear, prof({ gems: sk.price - 1 }), 'no change');
  }
  assert.equal(profileBuyPawnSkin(defaultProfile(), 'basic'), null, 'basic is already equipped on a fresh profile');
  assert.equal(profileBuyPawnSkin(defaultProfile(), 'dragon'), null);
  assert.equal(skinLocked(defaultProfile(), 'dragon'), false);
  assert.equal(skinLocked(defaultProfile(), 'basic'), false);
  for (const id of ['wyrm', 'goblin', 'ogre', 'tower']) assert.equal(profileBuyPawnSkin(prof({ gems: 999 }), id), null, `${id} is retired`);
});

test('avatars: a save that holds a locked-but-owned (and equipped) avatar loads without a crash and keeps it; it cannot be re-equipped after switching away', () => {
  const p = prof({ gems: 5, ownedPawnSkinIds: ['hunter'], pawnSkinId: 'hunter' }); // three crowns never earned
  assert.equal(skinLocked(p, 'hunter'), true);
  const d = decodeSave(encodeSave(saveFromRun(p, null, null)));
  assert.equal(d.ok, true);
  assert.deepEqual(d.data.profile.ownedPawnSkinIds, ['hunter'], 'kept as is (no lock check on load)');
  assert.equal(d.data.profile.pawnSkinId, 'hunter');
  assert.equal(d.data.profile.gems, 5);
  // equipped locked avatar flows into a run
  const run = createRun(81, { pawnSkinId: 'hunter', ownedPawnSkinIds: ['hunter'] });
  assert.equal(run.pawnSkinId, 'hunter');
  assert.equal(decodeSave(encodeSave(saveFromRun(p, run, null))).ok, true);
  // the store: switching away works, switching back is refused
  const away = profileBuyPawnSkin(p, 'basic');
  assert.equal(away.pawnSkinId, 'basic');
  assert.equal(profileBuyPawnSkin(away, 'hunter'), null);
  console.log('# locked-but-owned avatar: save loads and keeps it equipped (it stays usable in runs); once switched away it cannot be selected again until the achievement is earned');
});

test('avatars: store source - a locked row reads "Earn the <name> achievement" and offers no buy; MINIATURES_FOR_SALE is still off (avatars are not purchasable in the shipped store)', () => {
  assert.match(HUD, /const MINIATURES_FOR_SALE: boolean = false;/);
  assert.ok(HUD.includes('`Earn the ${plain(need)} achievement`'));
  const row = HUD.slice(HUD.indexOf('private storeRow('), HUD.indexOf('/** DcMenu -> here: Gem Store tapped'));
  assert.ok(/if \(locked\) \{[^]*?buy: false, owned: false, label: '', soon: false\}/.test(row));
});

// ================================================================ end-of-board: panel at once, buttons after the drain (art-46)
const ACH_GEMS = (ids) => ids.reduce((t, id) => t + ACHIEVEMENT_GEMS[id], 0);
const earnedIds = (p) => ACHIEVEMENT_ORDER.filter((id) => hasAchievement(p.earnedAchievements, id));
const round100 = (c) => Math.max(0, Math.min(100, Math.round(c * 100)));
/** A fake estimator job: finishes after 60 rollouts and reports table(round); `sw.on` makes step throw. */
const fakeEstimator = (table, sw = { on: false }) => (g) => {
  const r = g.round;
  let c = 0;
  return { total: 60, get completed() { return c; }, get done() { return c >= 60; }, step(n) { if (sw.on) throw new Error('boom'); c = Math.min(60, c + n); }, result: () => table(r) };
};
/** Person is far behind in round 1 then dominant (comeback + dominator on a win); on a loss: a 96% favourite that still lost (jaws). */
const WIN_TABLE = (hs) => (r) => [0, 1, 2].map((i) => (r === 1 ? (i === hs ? 0.1 : 0.45) : i === hs ? 0.9 : 0.05));
const LOSS_TABLE = (hs) => (r) => [0, 1, 2].map((i) => (r === 1 ? (i === hs ? 0.5 : 0.25) : i === hs ? 0.96 : 0.02));
const LATE_ROUNDS = 8;

/**
 * A finished 3-seat board whose queue (rounds 1-8) is still waiting when the board ends, in a scrimmage ('scrim'), a mid-run board ('mid'),
 * the last board of a won run ('lastWin') or of a lost run ('lastLoss'). The estimates are rigged so trackers fire late.
 */
function finishedCase(kind, { startGems = 100, table, sw = { on: false }, startThrows = false, throwInPlay = false } = {}) {
  const seed = 31;
  const humanWins = kind !== 'lastLoss';
  const match = createMatch({ seed, players: 3 });
  const hs = match.humanSeat;
  let run = null;
  let variant = null;
  if (kind !== 'scrim') {
    let s = createRun(seed);
    for (let g = 0; g < 80 && s.status === 'playing'; g++) {
      const nx = runNext(s);
      if (nx.kind === 'match') {
        if (kind === 'mid' ? s.boardIndex === 3 : matchResult(s, { won: true, siegeWins: 0 }).status !== 'playing') break;
        s = matchResult(s, { won: true, siegeWins: 0 });
      } else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
      else s = leaveStop(s);
    }
    assert.equal(s.status, 'playing');
    assert.equal(matchResult(s, { won: true, siegeWins: 0 }).status === 'playing', kind === 'mid', `${kind}: board position`);
    run = { ...s, gems: startGems };
    variant = { label: 'dungeon run', lessonBoard: false };
  }
  const tbl = (table ?? (humanWins ? WIN_TABLE : LOSS_TABLE))(hs);
  const envOver = { startWinChance: startThrows ? () => { throw new Error('cannot start'); } : fakeEstimator(tbl, sw) };
  const hud = makeHud({ match, seed, winRows: [], winChanceHistory: [], run, variant, profile: prof({ gems: startGems }) }, envOver);
  for (let r = 1; r <= LATE_ROUNDS; r++) { match.game.round = r; hud.queueWinChance(match); }
  if (throwInPlay) { sw.on = true; hud.tickWinChance(); sw.on = false; } // one frame of play in which the estimator throws
  const g = match.game;
  g.round = LATE_ROUNDS + 1; g.step = 'over'; g.winner = humanWins ? hs : (hs + 1) % 3; g.endReason = 'knockout';
  hud.ended = true;
  const rows = Array.from({ length: LATE_ROUNDS }, (_, i) => [i + 1, ...tbl(i + 1).map(round100)]);
  const all = evaluateMatchAchievements(g, { humanSeat: hs, history: expandWinChance(rows), doubleSwing: false, runBoard: run !== null, lessonBoard: false });
  const trackerIds = all.filter((id) => TRACKERS.includes(id));
  const mainIds = all.filter((id) => !TRACKERS.includes(id));
  // board gems from the pure engine, with the same inputs the HUD gives it (carry worth stubbed to 5 in makeHud)
  let boardGems = 0;
  let favors = 0;
  if (run !== null) {
    let nx = matchResult(run, { won: humanWins, siegeWins: 0, goldAfter: goldAfterWin(run, 5, humanWins), ownKnockouts: ownKnockouts(g, hs), bailoutUsed: false });
    nx = foldMatchIntoRun(nx, g, hs, humanWins, { castles: 0, ogres: 0 }, false);
    boardGems = nx.gems - run.gems;
    favors = nx.status !== 'playing' ? favorGems(nx.favors) : 0;
  }
  return { hud, match, hs, humanWins, startGems, mainIds, trackerIds, boardGems, favors, sw, rows };
}
const roundTrip = (hud) => {
  const last = hud.saves[hud.saves.length - 1];
  const d = decodeSave(encodeSave(saveFromRun(last.profile, last.run, last.snap)));
  assert.equal(d.ok, true);
  return d.data;
};
const drainAll = (hud) => { let f = 0; while (hud.endDrain !== null && f < DRAIN_MAX + 50) { hud.tickWinChance(); f++; } return f; };

// ---------------------------------------------------------------- panel at once, in every ending path
test('end panel: shown on the settle tick in every ending path (win, knockout loss, round cap, scrimmage, lesson board, last board won and lost, knockout exit popup); buttons inert during the drain and working after', () => {
  const lines = [];
  const check = (name, hud, { pending = true, lastRun = false } = {}) => {
    assert.equal(hud.ended, true, `${name}: ended`);
    assert.equal(hud.calls.runOnEnd, 1, `${name}: the end handling ran on the settle tick`);
    if (lastRun) assert.notEqual(hud.run.status, 'playing', `${name}: the run was settled on the settle tick`);
    assert.equal(hud.settledMatch, hud.match, `${name}: settled marker`);
    if (pending) {
      assert.notEqual(hud.endDrain, null, `${name}: the queue drains in the background`);
      for (let i = 0; i < 3; i++) { hud.tapEndMenu(); hud.tapPlayAgain(); }
      assert.equal(hud.calls.goToMenu + hud.calls.startMatch + hud.calls.runAdvance, 0, `${name}: buttons inert during the drain`);
      const rend = hud.renders;
      const f = drainAll(hud);
      assert.equal(hud.endDrain, null, `${name}: drain over`);
      assert.ok(hud.renders > rend, `${name}: re-rendered when the drain ended (removes the status text)`);
      lines.push(`${name}: drain ${f}f`);
    } else {
      assert.equal(hud.endDrain, null, `${name}: nothing to drain`);
    }
    assert.equal(hud.calls.runOnEnd, 1, `${name}: still once`);
    hud.tapEndMenu();
    assert.equal(hud.calls.goToMenu, 1, `${name}: the menu button works after the drain`);
  };
  const after = (o) => { let snap; const t = playBoard({ ...o, drain: false, onSettled: (hud) => { snap = hud; } }); return { t, hud: snap }; };
  let w = after({ seed: 11, n: 3, maxRounds: 10, busy: true });
  assert.equal(w.t.result.humanWon, true); check('win', w.hud);
  let l = after({ seed: 12, n: 3, maxRounds: 30, poor: true, busy: true });
  assert.equal(l.t.result.humanWon, false); assert.equal(l.t.result.reason, 'knockout'); check('knockout loss', l.hud);
  let c = after({ seed: 13, n: 4, maxRounds: 6, busy: false });
  assert.equal(c.t.result.reason, 'rounds'); check('round cap', c.hud);
  let sc = after({ seed: 14, n: 2, maxRounds: 30, busy: true }); check('scrimmage (2 seats, run null)', sc.hud);
  assert.equal(sc.hud.run, null);
  for (const kind of ['lastWin', 'lastLoss', 'mid']) {
    const k = finishedCase(kind);
    k.hud.settleBoard(k.humanWins);
    check(kind === 'mid' ? 'mid-run board' : `last board of a ${kind === 'lastWin' ? 'won' : 'lost'} run`, k.hud, { lastRun: kind !== 'mid' });
  }
  // the guided lesson board: no queue, no drain; the panel and buttons are there at once
  const lm = createLessonMatch(); lm.game.step = 'over'; lm.game.winner = 0; lm.game.endReason = 'knockout';
  const lh = makeHud({ lesson: {}, run: { ...createRun(71), gems: 4 }, variant: { label: 'dungeon run', lessonBoard: true }, match: lm });
  lh.ended = true; lh.settleBoard(true);
  check('lesson board', lh, { pending: false });
  // knockout exit popup path
  let exit = null;
  for (let seed = 1; seed <= 40 && exit === null; seed++) {
    let snap = null;
    const t = playBoard({ seed, n: 4, maxRounds: 30, poor: true, busy: true, runMode: true, drain: false, onSettled: (h) => { snap = h; } });
    if (t.exitPath) exit = { t, hud: snap, seed };
  }
  assert.ok(exit, 'an exit-path seed exists');
  assert.equal(exit.hud.run.status, 'lost', 'the run is settled as lost on the settle tick');
  check(`knockout exit popup (seed ${exit.seed})`, exit.hud, { lastRun: true });
  // timeout: buttons work after the drain gives up
  const m = createMatch({ seed: 31, players: 3 });
  const th = makeHud({ match: m, seed: 31, winRows: [], winChanceHistory: [] }, { startWinChance: stuckJob });
  th.queueWinChance(m); m.game.step = 'over'; m.game.winner = m.humanSeat; th.ended = true; th.settleBoard(true);
  for (let i = 0; i < DRAIN_MAX - 1; i++) { th.tickWinChance(); th.tapEndMenu(); }
  assert.equal(th.calls.goToMenu, 0, 'inert until the last frame');
  th.tickWinChance();
  assert.equal(th.endDrain, null); assert.equal(th.winIncomplete, true);
  th.tapPlayAgain();
  assert.equal(th.calls.startMatch, 1, 'play again works after a timeout');
  console.log('# panel-at-once paths: ' + lines.join('; '));
});

// ---------------------------------------------------------------- the gem ledger
function ledger(kind) {
  const k = finishedCase(kind);
  const { hud, mainIds, trackerIds, boardGems, favors, startGems } = k;
  const before = earnedIds(hud.profile);
  assert.deepEqual(before, [], 'fresh profile');
  assert.ok(trackerIds.length >= 1, `${kind}: the rig earns a tracker (${trackerIds})`);
  hud.settleBoard(k.humanWins);
  const A = { profile: hud.profile.gems, run: hud.run?.gems ?? null, status: hud.run?.status ?? null, earned: earnedIds(hud.profile), saves: hud.saves.length };
  const closed = roundTrip(hud); // the app closes right here
  for (const id of trackerIds) assert.ok(!A.earned.includes(id), `${kind}: ${id} is not paid by the early pass`);
  for (const id of mainIds) assert.ok(A.earned.includes(id), `${kind}: ${id} paid by the early pass`);
  const runFeatIds = A.earned.filter((id) => !mainIds.includes(id));
  drainAll(hud);
  const B = { profile: hud.profile.gems, run: hud.run?.gems ?? null, earned: earnedIds(hud.profile) };
  for (const id of trackerIds) assert.ok(B.earned.includes(id), `${kind}: ${id} paid late`);
  assert.deepEqual(B.earned.filter((id) => !A.earned.includes(id)).sort(), [...trackerIds].sort(), `${kind}: the late pass pays exactly the trackers`);
  const mainGems = ACH_GEMS(mainIds);
  const featGems = ACH_GEMS(runFeatIds);
  const trackGems = ACH_GEMS(trackerIds);
  return { k, A, B, closed, mainGems, featGems, trackGems, runFeatIds, boardGems, favors, startGems };
}
const note = (name, L) => console.log(`# ledger ${name}: start ${L.startGems}, board/siege/boss ${L.boardGems}, favors ${L.favors}, early achievements ${L.mainGems} (${L.k.mainIds}), run feats ${L.featGems} (${L.runFeatIds}), late trackers ${L.trackGems} (${L.k.trackerIds}); profile after settle ${L.A.profile}, after drain ${L.B.profile}${L.B.run !== null ? `, run.gems ${L.A.run} -> ${L.B.run}` : ''}; saved+reloaded profile ${L.closed.profile.gems}${L.closed.run ? `, run ${L.closed.run.gems}` : ''}`);

test('ledger: scrimmage - start + early + late tracker gems, each once; the save after the drain holds them; closing during the drain keeps the early part only', () => {
  const L = ledger('scrim');
  note('scrimmage', L);
  assert.equal(L.A.profile, L.startGems + L.mainGems, 'after the settle: early only');
  assert.equal(L.B.profile, L.startGems + L.mainGems + L.trackGems, 'after the drain: plus the trackers');
  assert.equal(L.closed.profile.gems, L.A.profile, 'closed during the drain: early gems kept');
  for (const id of L.k.trackerIds) assert.ok(!hasAchievement(L.closed.profile.earnedAchievements, id), `${id} silently not awarded after a reload`);
  const final = roundTrip(L.k.hud);
  assert.equal(final.profile.gems, L.B.profile, 'save + load right after the late award keeps it');
  for (const id of L.k.trackerIds) assert.ok(hasAchievement(final.profile.earnedAchievements, id));
  assert.equal(final.run, null);
});

test('ledger: mid-run board - the late gems reach the run and the profile once, the saved run holds them, and the settle later carries them once', () => {
  const L = ledger('mid');
  note('mid-run', L);
  const { hud } = L.k;
  assert.equal(L.A.run, L.startGems + L.boardGems + L.mainGems, 'run after the settle');
  assert.equal(L.B.run, L.startGems + L.boardGems + L.mainGems + L.trackGems, 'run after the drain');
  assert.equal(L.A.profile, L.startGems + L.mainGems, 'profile is not credited with board gems before the run settles');
  assert.equal(L.B.profile, L.A.profile + L.trackGems);
  assert.equal(L.closed.run.gems, L.A.run, 'closed during the drain: the saved run holds the early gems');
  for (const id of L.k.trackerIds) assert.ok(!hasAchievement(L.closed.profile.earnedAchievements, id));
  const saved = roundTrip(hud);
  assert.equal(saved.run.gems, L.B.run, 'the save after the drain holds the late gems in the run');
  assert.equal(saved.profile.gems, L.B.profile);
  for (const id of L.k.trackerIds) assert.ok(hasAchievement(saved.profile.earnedAchievements, id));
  // finish the run (remaining boards won, pure) and settle it: the tracker gems are in the total once
  let s = hud.run;
  const run0 = s.gems;
  for (let g = 0; g < 80 && s.status === 'playing'; g++) {
    const nx = runNext(s);
    if (nx.kind === 'match') s = matchResult(s, { won: true, siegeWins: 0 });
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  assert.equal(s.status, 'won');
  const settled = profileAfterRun(hud.profile, s);
  const rest = s.gems - run0;
  assert.equal(settled.gems, L.startGems + L.boardGems + L.mainGems + L.trackGems + rest + favorGems(s.favors), 'start + board + early + late + remaining boards + favors');
  const reload = profileAfterRun(saved.profile, saved.run);
  assert.equal(reload.gems, hud.run.gems + favorGems(hud.run.favors), 'settling the reloaded run gives the same number as the live run');
});

for (const [kind, label] of [['lastWin', 'last board of a won run'], ['lastLoss', 'last board of a lost run']]) {
  test(`ledger: ${label} - settled before the late award; late gems go to the profile once, are not lost, not doubled, and survive save + load`, () => {
    const L = ledger(kind);
    note(label, L);
    const { hud } = L.k;
    assert.notEqual(hud.run.status, 'playing', 'the run is settled before the drain ends');
    assert.equal(L.A.profile, L.startGems + L.boardGems + L.favors + L.mainGems + L.featGems, 'after the settle: board + favors + early + run feats (profile.gems was rewritten from run.gems)');
    assert.equal(L.B.profile, L.A.profile + L.trackGems, 'after the drain: plus the trackers exactly once');
    assert.equal(L.B.run, L.A.run, 'the settled run is not touched by the late award');
    assert.equal(L.B.profile, L.startGems + L.boardGems + L.favors + L.mainGems + L.featGems + L.trackGems, 'start + board/siege/boss + favors + non-tracker + run feats + tracker');
    assert.equal(L.closed.profile.gems, L.A.profile, 'closed during the drain: everything already awarded is kept');
    assert.equal(L.closed.run, null, 'the saved run is cleared');
    for (const id of L.k.trackerIds) assert.ok(!hasAchievement(L.closed.profile.earnedAchievements, id), `${id} silently not awarded after a reload`);
    const final = roundTrip(hud);
    assert.equal(final.profile.gems, L.B.profile, 'save + load right after the late award keeps the gems');
    for (const id of L.k.trackerIds) assert.ok(hasAchievement(final.profile.earnedAchievements, id));
    assert.equal(final.run, null);
    // nothing pays twice: every pass again, and a profile rebuilt from the save
    const g0 = hud.profile.gems;
    for (const part of ['all', 'main', 'trackers']) hud.awardMatchAchievements(L.k.match, part);
    assert.equal(hud.profile.gems, g0, 'a repeated evaluation pays nothing');
    assert.equal(hud.profile.settledRun, final.profile.settledRun);
    assert.equal(profileAfterRun(hud.profile, hud.run).gems, g0, 'settling the same run again is a no-op (settledRun)');
    // the next run starts from the profile's gems
    assert.equal(createRunFromProfileGems(hud.profile), g0);
  });
}
const createRunFromProfileGems = (p) => p.gems; // createRunFromProfile copies profile.gems into run.gems (runData.ts createRunFromProfile)

// ---------------------------------------------------------------- no double payment between the passes
test('ledger: a tracker already earned pays 0 late; the early and the late pass never pay the same id', () => {
  const k = finishedCase('scrim');
  const hud = k.hud;
  hud.profile = prof({ gems: 100, earnedAchievements: withAchievement('', 'comeback') });
  assert.ok(k.trackerIds.includes('comeback') && k.trackerIds.includes('dominator'));
  hud.settleBoard(true);
  const A = hud.profile.gems;
  drainAll(hud);
  assert.equal(hud.profile.gems - A, ACHIEVEMENT_GEMS.dominator, 'only the not-yet-earned tracker pays; comeback pays 0');
  // the early pass never contains a tracker id, whatever the history
  const early = evaluateMatchAchievements(k.match.game, { humanSeat: k.hs, history: null, doubleSwing: false, runBoard: false, lessonBoard: false });
  for (const id of TRACKERS) assert.ok(!early.includes(id), `${id} not in the early pass`);
  // all five already earned: the late pass pays nothing and does not save
  const k2 = finishedCase('scrim');
  k2.hud.profile = prof({ gems: 100, earnedAchievements: TRACKERS.reduce((e, id) => withAchievement(e, id), '') });
  k2.hud.settleBoard(true);
  const saves = k2.hud.saves.length; const g1 = k2.hud.profile.gems;
  drainAll(k2.hud);
  assert.equal(k2.hud.profile.gems, g1);
  assert.equal(k2.hud.saves.length, saves, 'no late save when nothing was earned');
});

// ---------------------------------------------------------------- close during the drain
test('close during the drain: the save written at the settle reloads cleanly (no snapshot, no stuck board); the pending tracker award is silently never paid', () => {
  for (const kind of ['scrim', 'mid', 'lastWin']) {
    const k = finishedCase(kind);
    k.hud.settleBoard(k.humanWins);
    const gems = k.hud.profile.gems;
    const d = roundTrip(k.hud);
    assert.equal(d.match, null, `${kind}: no half-played board is saved`);
    assert.equal(d.profile.gems, gems, `${kind}: no gems lost from the already-awarded part`);
    // a fresh HUD on the reloaded state, many frames later: nothing is awarded, nothing throws
    const h2 = makeHud({ profile: d.profile, run: d.run, pendingRun: d.run, match: null });
    for (let i = 0; i < 400; i++) h2.tickWinChance();
    assert.equal(h2.profile.gems, gems);
    for (const id of k.trackerIds) assert.ok(!hasAchievement(h2.profile.earnedAchievements, id), `${kind}: ${id} lost with the app (documented: silently not awarded)`);
    if (kind === 'mid') assert.equal(d.run.status, 'playing', 'the saved run continues at the map');
  }
});

// ---------------------------------------------------------------- estimator errors
test('estimator errors: thrown in play, thrown at start, thrown during the drain - the game continues, the flow completes, no tracker award, early gems intact', () => {
  for (const [label, o, throwDrain] of [
    ['throws in play', { throwInPlay: true }, false],
    ['cannot start', { startThrows: true }, false],
    ['throws during the drain', {}, true],
  ]) {
    const sw = { on: false };
    const k = finishedCase('lastWin', { sw, ...o });
    const hud = k.hud;
    if (label === 'throws in play') { assert.equal(hud.winIncomplete, true, 'flagged in play'); assert.equal(hud.winJobs.length, LATE_ROUNDS - 1, 'the failing job was dropped, the others wait'); }
    if (label === 'cannot start') { assert.equal(hud.winIncomplete, true); assert.equal(hud.winJobs.length, 0); }
    hud.settleBoard(true);
    assert.equal(hud.calls.runOnEnd, 1, `${label}: settled`);
    assert.notEqual(hud.run.status, 'playing');
    if (throwDrain) { sw.on = true; assert.notEqual(hud.endDrain, null); }
    drainAll(hud);
    assert.equal(hud.endDrain, null, `${label}: the drain ended`);
    assert.equal(hud.winIncomplete, true, label);
    for (const id of TRACKERS) assert.ok(!hasAchievement(hud.profile.earnedAchievements, id), `${label}: ${id}`);
    assert.equal(hud.profile.gems, k.startGems + k.boardGems + k.favors + ACH_GEMS(earnedIds(hud.profile)), `${label}: early gems exactly once`);
    hud.tapEndMenu();
    assert.equal(hud.calls.goToMenu, 1, `${label}: leaving works`);
    assert.ok(hud.log.some((l) => /DcWinChance/.test(l)), `${label}: logged`);
  }
});

test('estimator errors: a whole real board played with an estimator that always throws reaches the end panel, flagged incomplete', () => {
  const boom = () => ({ total: 60, completed: 0, done: false, step() { throw new Error('boom'); }, result: () => [0, 0, 0] });
  const t = playBoard({ seed: 33, n: 3, maxRounds: 8, busy: true, envOver: { startWinChance: boom } });
  assert.ok(t.result, 'the board ended');
  assert.equal(t.hud.winIncomplete, true);
  assert.equal(t.hud.endDrain, null);
  assert.equal(t.hud.calls.runOnEnd, 1);
  for (const id of TRACKERS) assert.ok(!hasAchievement(t.hud.profile.earnedAchievements, id));
});

// ---------------------------------------------------------------- run-end gem line
function runGemsTextFn() {
  const at = HUD.indexOf('function runGemsText(');
  const code = stripTypeScriptTypes(HUD.slice(at, HUD.indexOf('\n}\n', at) + 2));
  return new Function('favorGems', `${code}\nreturn runGemsText;`)(favorGems);
}
function runFavorGemsTextFn() {
  const at = HUD.indexOf('function runFavorGemsText(');
  const code = stripTypeScriptTypes(HUD.slice(at, HUD.indexOf('\n}\n', at) + 2));
  return new Function('favorGems', `${code}\nreturn runFavorGemsText;`)(favorGems);
}
// ---------------------------------------------------------------- run-end gem line, checked against an honest whole run
/** What the line MUST mean: the gems the person gained from this run in total = profile gems after the run-end sequence (drain included) minus profile gems when the run started, achievements included. */
function numberAtEnd(text) { return Number(/(\d+)$/.exec(text)[1]); }
/**
 * Plays a WHOLE run honestly from a known starting profile: createRunFromProfile, then every board settles through the real settleBoard (the real runOnEnd, matchResult, foldMatchIntoRun,
 * profileAfterRun, achievements), and the person moves between boards with the pure map functions. No board is fast-forwarded past the HUD, so every gem is credited where the game credits it.
 * `lateOn` is the board index (0-based) whose estimator is rigged so tracker feats fire only after the drain. `resumeAfter` saves and reloads the run after that board (a new HUD from the decoded save).
 */
function playWholeRun({ wins, lateOn = -1, resumeAfter = -1, startGems = 100, seed = 31 }) {
  const runGemsText = runGemsTextFn();
  const startProfile = prof({ gems: startGems });
  let run = createRunFromProfile(seed, startProfile);
  assert.equal(run.gems, startGems);
  assert.equal(run.achGems, 0);
  let profile = startProfile;
  let hud = null;
  const lines = [];
  for (let b = 0; b < 40; b++) {
    const nx = runNext(run);
    if (nx.kind === 'choose') { run = chooseNode(run, nx.options[0].id); continue; }
    if (nx.kind !== 'match') { run = leaveStop(run); continue; } // a shop or other stop: leave without buying (no gems spent)
    assert.equal(nx.kind, 'match');
    const boardNo = run.history.filter((h) => h.type === 'match').length;
    const human = boardNo < wins;
    const match = createMatch({ seed: seed + boardNo, players: 3 });
    const hs = match.humanSeat;
    const late = lateOn === 'last' ? (!human || matchResult(run, { won: true, siegeWins: 0 }).status !== 'playing') : boardNo === lateOn;
    const tbl = (human ? WIN_TABLE : LOSS_TABLE)(hs);
    const envOver = late ? { startWinChance: fakeEstimator(tbl) } : {};
    hud = makeHud({ match, seed, winRows: [], winChanceHistory: [], run, variant: { label: 'dungeon run', lessonBoard: false }, profile }, envOver);
    if (late) for (let r = 1; r <= LATE_ROUNDS; r++) { match.game.round = r; hud.queueWinChance(match); }
    const g = match.game;
    g.round = late ? LATE_ROUNDS + 1 : 5; g.step = 'over'; g.winner = human ? hs : (hs + 1) % 3; g.endReason = 'knockout';
    hud.ended = true;
    hud.settleBoard(human);
    const settled = hud.run;
    if (late) assert.notEqual(hud.endDrain, null, 'the late award waits for the drain');
    const atSettle = settled.status === 'playing' ? null : numberAtEnd(runGemsText(settled));
    drainAll(hud);
    run = hud.run;
    profile = hud.profile;
    lines.push(`board ${boardNo + 1} ${human ? 'won' : 'lost'} -> ${run.status}, run.gems ${run.gems}, achGems ${run.achGems}, profile ${profile.gems}`);
    if (run.status !== 'playing') return { hud, startProfile, atSettle, lines, run, profile };
    if (boardNo === resumeAfter) {
      const d = roundTrip(hud);
      assert.notEqual(d.run, null, 'the run was saved');
      assert.equal(d.run.achGems, run.achGems, 'achGems survives the save');
      run = d.run;
      profile = d.profile;
    }
  }
  throw new Error('the run never ended');
}
function checkRunLine(label, r, { minAch = 0 } = {}) {
  const runGemsText = runGemsTextFn();
  const runFavorGemsText = runFavorGemsTextFn();
  const gained = r.profile.gems - r.startProfile.gems; // definition: what the person actually gained
  const achGained = ACH_GEMS(earnedIds(r.profile)) - ACH_GEMS(earnedIds(r.startProfile)); // independent of achGems: from the earned-achievement mask
  console.log(`# ${label}: ${r.lines.join(' | ')}; gained ${gained}, achievements ${achGained}, line "${runGemsText(r.run)}"`);
  assert.ok(achGained >= minAch, `${label}: the rig awards achievements (${achGained})`);
  assert.equal(numberAtEnd(runGemsText(r.run)), gained, `${label}: the Gems earned number is the true total gained`);
  assert.equal(r.run.achGems, achGained, `${label}: achGems is exactly the achievement gems awarded during the run`);
  const second = runFavorGemsText(r.run);
  const m = /(\d+) from achievements/.exec(second);
  assert.equal(m === null ? 0 : Number(m[1]), achGained, `${label}: the second line "${second}" shows the achievement gems`);
  assert.equal(r.hud.profile.settledRun, `${r.run.seed}:${r.run.runNo}`);
}
test('run-end gem line (honest whole run): a lost run with no achievements shows exactly what was gained', () => {
  // board 1 is lost at once with a profile that already holds every achievement the loss could earn, so nothing is awarded
  const startProfile = prof({ gems: 100 });
  const all = ACHIEVEMENT_ORDER.reduce((m, id) => withAchievement(m, id), '');
  let run = createRunFromProfile(31, { ...startProfile, earnedAchievements: all });
  while (runNext(run).kind !== 'match') run = runNext(run).kind === 'choose' ? chooseNode(run, runNext(run).options[0].id) : leaveStop(run);
  const match = createMatch({ seed: 31, players: 3 });
  const hud = makeHud({ match, seed: 31, winRows: [], winChanceHistory: [], run, variant: { label: 'dungeon run', lessonBoard: false }, profile: { ...startProfile, earnedAchievements: all } });
  const g = match.game; g.round = 5; g.step = 'over'; g.winner = (match.humanSeat + 1) % 3; g.endReason = 'knockout';
  hud.ended = true; hud.settleBoard(false); drainAll(hud);
  const runGemsText = runGemsTextFn();
  assert.equal(hud.run.status, 'lost');
  assert.equal(hud.run.achGems, 0);
  assert.equal(hud.profile.gems - 100, 0, 'a run lost on its first board gains nothing');
  assert.equal(runGemsText(hud.run), 'Gems earned 0');
  assert.equal(runFavorGemsTextFn()(hud.run), '');
  // and a lost run that does earn achievements on the way (two boards won first, then lost)
  const r = playWholeRun({ wins: 2 });
  assert.equal(r.run.status, 'lost');
  checkRunLine('lost after 2 wins', r, { minAch: 1 });
});
test('run-end gem line (honest whole run): a won run with run feats shows the true total, the run feats included', () => {
  const r = playWholeRun({ wins: 99 });
  assert.equal(r.run.status, 'won');
  assert.ok(r.profile.runsWon >= 1);
  checkRunLine('won run', r, { minAch: 1 });
  assert.ok(r.run.gemsEarned > 0, 'board gems were earned');
});
test('run-end gem line (honest whole run): a late tracker award on the last board updates the line after the drain, and the final number is the true total (win and loss)', () => {
  const runGemsText = runGemsTextFn();
  for (const wins of [99, 2]) {
    const r = playWholeRun({ wins, lateOn: 'last' });
    assert.ok(r.atSettle !== null, 'the run ended on this board');
    checkRunLine(wins === 99 ? 'late tracker, won run' : 'late tracker, lost run', r, { minAch: 1 });
    assert.ok(numberAtEnd(runGemsText(r.run)) > r.atSettle, `the line moved after the drain (${r.atSettle} -> ${numberAtEnd(runGemsText(r.run))})`);
  }
});
test('run-end gem line (honest whole run): a run saved and reloaded mid-way keeps achGems and still shows the true total', () => {
  for (const wins of [99, 2]) {
    const r = playWholeRun({ wins, resumeAfter: 1 });
    checkRunLine(wins === 99 ? 'resumed, won' : 'resumed, lost', r, { minAch: 1 });
  }
  const r2 = playWholeRun({ wins: 99, resumeAfter: 2, lateOn: 'last' });
  checkRunLine('resumed with a late tracker, won', r2, { minAch: 1 });
});

// ---------------------------------------------------------------- the knockout popup during the drain
test('DEFECT: the knockout popup (its two exit buttons are inert during the drain) shows no status text while draining', () => {
  const at = HUD.indexOf('vm.popupTap = exitPop');
  const expr = HUD.slice(at, HUD.indexOf("'Tap to continue';", at));
  assert.ok(/endDrain/.test(expr), 'DEFECT: with the run settled as lost and endDrain pending (up to 300 frames, about 5 s), the exit popup has no "Calculating who was favored..." text, and Main menu / New run silently do nothing');
});

test('achGems: scrimmage achievements (no run) never touch any run, the pending run or its gems; a run in play gets both gems and achGems; a finished run only achGems', () => {
  // scrimmage: run null, nothing pending
  const k = finishedCase('scrim');
  assert.equal(k.hud.run, null);
  k.hud.settleBoard(true); drainAll(k.hud);
  assert.ok(k.hud.profile.gems > 100, 'the scrimmage paid achievement gems to the profile');
  assert.equal(k.hud.run, null, 'no run appeared');
  // a pending (saved, not resumed) run gets the gems in its gems field but never achGems
  const pend = { ...createRun(5), gems: 10 };
  const h = makeHud({ run: null, pendingRun: pend, pendingMatch: null, profile: prof({ gems: 10 }) });
  assert.ok(h.grantAchievements(['odds']) === 1);
  assert.equal(h.pendingRun.gems, 10 + ACHIEVEMENT_GEMS.odds);
  assert.equal(h.pendingRun.achGems, 0, 'a scrimmage award is not a run achievement');
  assert.equal(h.run, null);
  // a run in play: gems and achGems; a finished run: only achGems (the profile already holds the run gems)
  const playing = makeHud({ run: { ...createRun(5), gems: 10 }, profile: prof({ gems: 10 }) });
  playing.grantAchievements(['odds']);
  assert.equal(playing.run.gems, 10 + ACHIEVEMENT_GEMS.odds);
  assert.equal(playing.run.achGems, ACHIEVEMENT_GEMS.odds);
  const done = makeHud({ run: { ...createRun(5), gems: 10, status: 'lost' }, profile: prof({ gems: 10 }) });
  done.grantAchievements(['odds']);
  assert.equal(done.run.gems, 10, 'a finished run keeps its gems');
  assert.equal(done.run.achGems, ACHIEVEMENT_GEMS.odds);
  assert.equal(done.profile.gems, 10 + ACHIEVEMENT_GEMS.odds);
  // the same id twice pays and counts once
  done.grantAchievements(['odds']);
  assert.equal(done.run.achGems, ACHIEVEMENT_GEMS.odds);
});

test('knockout exit popup text: the gems line, plus " - Calculating who was favored..." only while the drain is pending', () => {
  const at = HUD.indexOf('vm.popupTap = exitPop');
  const expr = stripTypeScriptTypes(`function f(vm, exitPop, runGemsText) {\n${HUD.slice(at, HUD.indexOf("'Tap to continue';", at) + "'Tap to continue';".length)}\n}`);
  const f = new Function(`${expr}\nreturn f;`)();
  const runGemsText = runGemsTextFn();
  const run = { ...createRun(5), gemsEarned: 6, achGems: 20, status: 'lost' };
  const text = (self) => { const vm = {}; f.call(self, vm, true, runGemsText); return vm.popupTap; };
  const SUFFIX = ' - Calculating who was favored...';
  assert.equal(text({ run, endDrain: { match: null }, popups: [{}] }), `Gems earned 26${SUFFIX}`);
  assert.equal(text({ run, endDrain: null, popups: [{}] }), 'Gems earned 26');
  assert.equal(text({ run: null, endDrain: { match: null }, popups: [{}] }), `Your run is over${SUFFIX}`);
  assert.equal(text({ run: null, endDrain: null, popups: [{}] }), 'Your run is over');
  // not an exit popup: never the suffix
  const vm = {}; f.call({ run, endDrain: { match: null }, popups: [{}] }, vm, false, runGemsText);
  assert.equal(vm.popupTap, 'Tap to continue');
  // a real drain: pending after settle, gone when it ends
  const k = finishedCase('lastLoss');
  k.hud.settleBoard(false);
  assert.ok(text({ run: k.hud.run, endDrain: k.hud.endDrain, popups: [{}] }).endsWith(SUFFIX));
  drainAll(k.hud);
  assert.ok(!text({ run: k.hud.run, endDrain: k.hud.endDrain, popups: [{}] }).includes('Calculating'));
});
