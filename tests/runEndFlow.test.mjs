import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, createMatch, drainEvents, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import {
  Lesson, createLessonMatch, stepLessonRival, createRunFromProfile, defaultProfile, matchResult as runMatchResult, goldForWin, goldAfterWin,
  ownKnockouts, runNext, runNode, matchSetup, matchSkills, profileAfterRun, saveFromRun, encodeSave, decodeSave, snapshotMatch, restoreMatch,
  chooseNode, leaveStop, PERMANENT_ITEMS,
} from '../scripts/core/runData.ts';
import { netWorth } from '../scripts/core/rules.ts';
import { dismissCards } from './lessonCards.mjs';

// Why does the end panel sometimes say "Play again" after a WON board? DcHud labels it `runCanAdvance && run !== null ? 'Next board' : 'Play again'`,
// and runOnEnd sets runCanAdvance only after its try block settled the run. settle() below is DcHud.runOnEnd's try block, call for call.

const OWN_QUIET = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'reinforced']);
const TEXTED = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'toll_paid', 'grace', 'lucky', 'tough', 'thief', 'tribute', 'fee_paid', 'reinforced', 'doublecross', 'siege', 'knocked_out', 'timed_out', 'game_over', 'bailout']);
function popupFor(match, m) {
  if (!m.involvesHuman || m.kind === 'game_over') return false;
  const hasText = m.kind === 'phase_ended' ? m.event.settled.length > 0 : TEXTED.has(m.kind);
  return hasText && !(m.event.seat === match.humanSeat && OWN_QUIET.has(m.kind));
}

function lessonLegal(lesson, legal, match) {
  const out = [];
  for (const l of legal) {
    if (l.type === 'bribe') { if (lesson.allows({ type: 'bribe', amount: l.min }, match.game)) out.push({ type: 'bribe', min: l.min, max: l.min }); }
    else if (l.type === 'siege') { if (lesson.allows({ type: 'siege', from: l.from, to: l.to }, match.game)) out.push(l); }
    else if (l.type === 'thief') { if (lesson.allows({ type: 'thief', target: l.target }, match.game)) out.push(l); }
    else if (lesson.allows(l, match.game)) out.push(l);
  }
  return out;
}
const toIntent = (l) => (l.type === 'bribe' ? { type: 'bribe', amount: l.min } : l.type === 'siege' ? { type: 'siege', from: l.from, to: l.to } : l.type === 'thief' ? { type: 'thief', target: l.target } : l);

/** DcHud's lesson flow to the match end (the rival's bankruptcy); every popup and card is read. */
function playLesson(opts = {}) {
  const match = createLessonMatch();
  match.skills = { ai1: 'weak' };
  const lesson = new Lesson(match.humanSeat);
  const popups = [];
  const feed = (events) => {
    lesson.observe(events.map((m) => m.event));
    for (const m of events) if (popupFor(match, m)) popups.push(m);
  };
  let guard = 0;
  while (matchResult(match) === null && guard++ < 4000) {
    if (popups.length > 0) { popups.shift(); lesson.advanceOnPopup(popups.length > 0); if (popups.length === 0) dismissCards(lesson, match.game); continue; }
    if (whoActs(match).human) {
      dismissCards(lesson, match.game);
      const legal = lessonLegal(lesson, humanOptions(match), match);
      assert.ok(legal.length > 0, 'lesson never stalls');
      feed(applyHuman(match, toIntent(legal[0])).events);
    } else feed(stepLessonRival(match, lesson) ?? stepAi(match));
  }
  while (popups.length > 0) { popups.shift(); lesson.advanceOnPopup(popups.length > 0); }
  dismissCards(lesson, match.game);
  assert.ok(matchResult(match) !== null, 'the lesson board ended');
  void opts;
  return { match, lesson };
}

/** A normal (non-lesson) run board played to its end by a random human; returns the match. */
function playNormal(run, rngSeed) {
  const setup = matchSetup(run, 0);
  const match = createMatch({ seed: 1000 + rngSeed, players: setup.players, personas: [...setup.personas], skills: [...(setup.skills ?? [])], config: setup.config });
  let x = rngSeed * 2654435761 >>> 0;
  const rnd = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
  let guard = 0;
  while (matchResult(match) === null && guard++ < 20000) {
    if (whoActs(match).human) {
      const opts = humanOptions(match);
      if (opts.length === 0) break;
      const l = opts[Math.floor(rnd() * opts.length)];
      const r = applyHuman(match, l.type === 'bribe' ? { type: 'bribe', amount: l.min } : toIntent(l));
      if (!r.ok) { const rr = applyHuman(match, { type: 'pass' }); if (!rr.ok) break; }
    } else stepAi(match);
  }
  return match;
}

/** DcHud.runOnEnd's try block (the lesson flag picks the old coin payout). Returns what DcHud would hold afterwards. */
function settle(run, match, humanWon, lessonOn, boardSiegeWins = 0) {
  const humanCoins = match.game.players[match.humanSeat]?.coins ?? 0;
  const goldAfter = lessonOn ? run.gold + goldForWin(run, humanCoins, humanWon) : goldAfterWin(run, netWorth(match.game, match.humanSeat), humanWon);
  const ownKos = ownKnockouts(match.game, match.humanSeat);
  const bailoutUsed = (match.game.bailouts ?? []).includes(match.humanSeat);
  const next = runMatchResult(run, { won: humanWon, siegeWins: boardSiegeWins, goldAfter, ownKnockouts: ownKos, bailoutUsed });
  const runCanAdvance = humanWon && next.status === 'playing';
  let profile = null;
  if (next.status !== 'playing') profile = profileAfterRun(defaultProfile(), next);
  return { run: next, runCanAdvance, profile };
}

/** DcHud.tapPlayAgain -> runAdvance -> runContinue(false): the walk to the next board (auto stops, first map option). Returns the next 'match' or throws. */
function advance(run) {
  let s = run;
  for (let g = 0; g < 8; g++) {
    const n = runNext(s);
    if (n.kind === 'match') return s;
    if (n.kind === 'choose') s = chooseNode(s, n.options[0].id);
    else if (n.kind === 'shop' || n.kind === 'powerup') s = leaveStop(s);
    else throw new Error('cannot advance: ' + n.kind);
  }
  throw new Error('advance guard');
}

function assertAdvances(r, label) {
  assert.equal(r.runCanAdvance, true, `${label}: runCanAdvance (the end panel says Next board)`);
  assert.equal(r.run.status, 'playing', label);
  assert.notEqual(r.run.position.phase, 'match', `${label}: board settled, position moved off the finished board`);
  const nxt = advance(r.run);
  assert.equal(runNext(nxt).kind, 'match', label);
  assert.equal(nxt.boardIndex, r.run.boardIndex + 1, label);
}

test('lesson board won by knockout: settling the first-ever run lets it advance, for 60 run seeds', () => {
  const { match } = playLesson();
  const res = matchResult(match);
  assert.equal(res.humanWon, true);
  assert.equal(res.reason, 'knockout');
  for (let seed = 1; seed <= 60; seed++) {
    const run = createRunFromProfile(seed, defaultProfile());
    assert.equal(run.boardIndex, 1);
    assert.equal(run.position.phase, 'match');
    const r = settle(run, match, true, true, 1);
    assertAdvances(r, `seed ${seed}`);
    assert.ok(r.run.gold >= 6, 'lesson pays at least LESSON_MIN_PAYOUT');
  }
});

test('lesson board won: 400 run seeds, with a profile that owns every permanent item and many gems and runs', () => {
  const { match } = playLesson();
  const rich = { ...defaultProfile(), gems: 999, runsStarted: 7, lessonDone: false, ownedItemIds: PERMANENT_ITEMS.map((i) => i.id) };
  const maps = new Set();
  for (let seed = 1; seed <= 400; seed++) {
    for (const prof of [defaultProfile(), rich]) {
      const run = createRunFromProfile(seed, prof);
      maps.add(run.mapId);
      assertAdvances(settle(run, match, true, true, 2), `seed ${seed}`);
    }
  }
  assert.equal(maps.size, 3, 'all three maps covered');
});

test('lesson board won with the bailout recorded, and with the run saved/decoded around the settle', () => {
  const { match } = playLesson();
  match.game.bailouts = [match.humanSeat];
  for (let seed = 1; seed <= 20; seed++) {
    const run = createRunFromProfile(seed, defaultProfile());
    const r = settle(run, match, true, true, 0);
    assertAdvances(r, `bailout seed ${seed}`);
    // save at match start (what saveRun writes before the board) and after settling, then decode
    for (const [label, state] of [['start', run], ['settled', r.run]]) {
      const d = decodeSave(encodeSave(saveFromRun(defaultProfile(), state, null)));
      assert.ok(d.ok, `${label}: ${d.ok ? '' : d.reason}`);
      assert.deepEqual(d.data.run, state, `${label}: round trip`);
    }
    const d = decodeSave(encodeSave(saveFromRun(defaultProfile(), run, null)));
    const again = settle(d.data.run, match, true, true, 0);
    assertAdvances(again, `decoded seed ${seed}`);
  }
});

test('normal board 1 (lesson already done) and later boards: won boards advance; run settled both with and without the lesson payout path', () => {
  let wins = 0;
  let losses = 0;
  let capped = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const run = createRunFromProfile(seed, { ...defaultProfile(), lessonDone: true });
    const match = playNormal(run, seed);
    const res = matchResult(match);
    assert.ok(res !== null, `seed ${seed} ended`);
    if (res.reason !== 'knockout') capped++;
    const r = settle(run, match, res.humanWon, false);
    if (res.humanWon) { wins++; assertAdvances(r, `normal seed ${seed} (${res.reason})`); } else { losses++; assert.equal(r.runCanAdvance, false); assert.equal(r.run.status, 'lost'); }
    // the same ended board settled via the lesson payout (a released lesson leaves lesson null, but the reverse is also covered)
    if (res.humanWon) assertAdvances(settle(run, match, true, true), `normal seed ${seed} lesson path`);
  }
  console.log(`normal boards: ${wins} won, ${losses} lost, ${capped} ended other than by knockout`);
  assert.ok(wins > 0);
});

test('round-cap win and a mid-board snapshot restored from an encoded save settle and advance', () => {
  for (let seed = 1; seed <= 25; seed++) {
    const run = createRunFromProfile(seed, { ...defaultProfile(), lessonDone: true });
    const setup = matchSetup(run, 0);
    const match = createMatch({ seed: 5000 + seed, players: setup.players, personas: [...setup.personas], skills: [...(setup.skills ?? [])], config: setup.config });
    // play a few steps, snapshot mid-board, save, decode, restore, finish
    for (let i = 0; i < 12 && matchResult(match) === null; i++) { if (whoActs(match).human) { const o = humanOptions(match)[0]; applyHuman(match, o.type === 'bribe' ? { type: 'bribe', amount: o.min } : toIntent(o)); } else stepAi(match); }
    if (matchResult(match) !== null) continue;
    drainEvents(match);
    const snap = snapshotMatch(match);
    const d = decodeSave(encodeSave(saveFromRun(defaultProfile(), run, snap)));
    assert.ok(d.ok, d.ok ? '' : d.reason);
    const restored = restoreMatch(d.data.match, matchSkills(d.data.run));
    let guard = 0;
    while (matchResult(restored) === null && guard++ < 20000) { if (whoActs(restored).human) { const o = humanOptions(restored)[0]; applyHuman(restored, o.type === 'bribe' ? { type: 'bribe', amount: o.min } : toIntent(o)); } else stepAi(restored); }
    const res = matchResult(restored);
    assert.ok(res !== null);
    const r = settle(d.data.run, restored, res.humanWon, false);
    if (res.humanWon) assertAdvances(r, `restored seed ${seed} (${res.reason})`); else assert.equal(r.runCanAdvance, false);
  }
});

test('the end-panel label logic: Next board needs runCanAdvance and a run; both set by the settle above (static check of DcHud)', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8').split('\r\n').join('\n');
  // runCanAdvance is assigned true exactly once, in runOnEnd, after runMatchResult
  const trues = src.match(/runCanAdvance = (?!false)[^;]+;/g) ?? [];
  assert.equal(trues.length, 1, trues.join(' | '));
  assert.ok(src.indexOf('this.runCanAdvance = humanWon') > src.indexOf('this.run = runMatchResult('));
  // runOnEnd runs from afterStep before render() on the same call, so the label cannot be computed ahead of it
  const i = src.indexOf('this.runOnEnd(result.humanWon)');
  assert.ok(i > 0 && src.indexOf('this.render();', i) > i);
  // ... but the whole of runOnEnd's body is guarded by the noteLessonPlayed try/catch only when it is wrapped
  const body = src.slice(src.indexOf('private runOnEnd('), src.indexOf('private runAdvance('));
  assert.match(body, /try \{\s*this\.noteLessonPlayed\(\);/, 'noteLessonPlayed cannot abort runOnEnd');
});
