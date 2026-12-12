import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi } from '../scripts/core/matchController.ts';
import { Lesson, LESSON_MAX_ROUNDS, createLessonMatch, stepLessonRival } from '../scripts/core/runData.ts';
import { createRng } from '../scripts/core/rng.ts';
import { dismissCards } from './lessonCards.mjs';

// Board one's claim (owner decision 2026-12-11): two seats, the scripted part is ONE fixed line of play (the lesson allows exactly one
// control at every person decision), and the person wins the match whatever they do with the free play that follows.
// Independent of lesson.test.mjs: the scripted part is checked decision by decision, the free play is sampled with many policies.

const toI = (l) => (l.type === 'bribe' ? { type: 'bribe', amount: l.min } : l.type === 'siege' ? { type: 'siege', from: l.from, to: l.to } : l.type === 'thief' ? { type: 'thief', target: l.target } : l.type === 'swing' ? { type: 'swing', dir: l.dir } : l);
function expand(opts) {
  const out = [];
  for (const l of opts) {
    if (l.type === 'bribe') for (let a = l.min; a <= l.max; a++) out.push({ type: 'bribe', amount: a });
    else out.push(toI(l));
  }
  return out;
}

/**
 * One whole lesson match. `choose(options)` picks an index at every person decision; with `gated` the options are filtered through
 * lesson.allows (what the HUD enables) while the lesson runs; `override(game, allOptions)` may force an intent (a fail-soft path).
 */
function run(choose, gated, override = null) {
  const m = createLessonMatch();
  m.skills = { ai1: 'weak' };
  const l = new Lesson(m.humanSeat);
  const h = m.humanSeat;
  const out = { gatedWidths: [], bailouts: 0, bailoutsAtDone: null, humanOut: false, humanDoubles: 0, atDone: null, doneRound: null };
  let guard = 0;
  // the HUD shows each card the moment it waits and reads it (ackCard); the lesson's end is noted when that read ends it
  const readCards = () => {
    const was = l.isDone;
    dismissCards(l, m.game);
    if (!was && l.isDone) { out.atDone = JSON.stringify(m.game); out.doneRound = m.game.round; out.bailoutsAtDone = out.bailouts; }
  };
  readCards();
  while (matchResult(m) === null && guard++ < 600) {
    const g = m.game;
    let ev = stepLessonRival(m, l);
    if (ev === null) {
      if (g.turn !== h) ev = stepAi(m);
      else {
        const all = expand(humanOptions(m));
        let ex = all;
        const scripted = gated && !l.isDone;
        if (scripted) { const f = all.filter((i) => l.allows(i, g)); if (f.length > 0) ex = f; }
        const forced = override ? override(g, all) : null;
        if (scripted && !forced) out.gatedWidths.push(ex.length);
        const r = applyHuman(m, forced ?? ex[choose(ex)]);
        assert.ok(r.ok, r.reason);
        ev = r.events;
      }
    }
    for (const x of ev) {
      const e = x.event;
      if (x.kind === 'bailout') out.bailouts++;
      if (e.type === 'knocked_out' && e.seat === h) out.humanOut = true;
      if (e.type === 'doublecross' && e.seat === h && out.atDone === null) out.humanDoubles++;
    }
    l.observe(ev.map((x) => x.event));
    l.advanceOnPopup(false);
    readCards();
  }
  assert.ok(guard < 600, 'the match ends');
  return { ...out, res: matchResult(m), round: m.game.round, game: m.game, h };
}

// the scripted line needs no bailout; random free play after it may (counted and printed below), but the person is never knocked out
const wins = (r) => r.res !== null && r.res.humanWon === true && (r.bailoutsAtDone ?? 0) === 0 && !r.humanOut;
const rngPick = (seed) => { const r = createRng(seed); return (ex) => Math.floor(r.next() * ex.length) % ex.length; };
const firstPick = () => 0;

test('the scripted part is one fixed line: exactly one allowed intent at every person decision, the same end state whatever the pick', () => {
  const base = run(firstPick, true);
  assert.ok(base.gatedWidths.length >= 10, 'the scripted part has at least ten person decisions');
  assert.ok(base.gatedWidths.every((w) => w === 1), `every scripted decision is a single control: ${base.gatedWidths}`);
  assert.ok(base.atDone !== null, 'the lesson ends');
  assert.equal(base.bailoutsAtDone, 0, 'the scripted line needs no bailout');
  for (let i = 0; i < 20; i++) {
    const r = run(rngPick(31 + i * 7), true);
    assert.equal(r.atDone, base.atDone, `pick policy ${i}: the lesson ends in the same state`);
    assert.equal(r.doneRound, base.doneRound);
  }
});

test('300 random policies through the HUD gating: the person always wins, is never knocked out and never needs the bailout', () => {
  let bailedAfterScript = 0;
  for (let i = 0; i < 300; i++) {
    const r = run(rngPick(9000 + i * 31), true);
    if (r.bailouts > 0) bailedAfterScript++;
    assert.ok(wins(r), `policy ${i}: ${JSON.stringify({ res: r.res, round: r.round })}`);
    assert.ok(r.round <= LESSON_MAX_ROUNDS, `policy ${i}: round cap`);
  }
  console.log(`random free play after the script: ${bailedAfterScript} of 300 policies hit a bailout`);
});

test('the match runs to the round cap (the rival is never knocked out by the script), and the person wins on the count', () => {
  const r = run(firstPick, true);
  assert.equal(r.res.humanWon, true);
  assert.equal(r.res.reason, 'rounds');
  assert.equal(r.round, LESSON_MAX_ROUNDS);
  assert.ok(r.doneRound <= LESSON_MAX_ROUNDS, 'the beats fit inside the round cap (the double cross card is read in the last round)');
});

test('fail-soft: passing on the ogre (past the gate) keeps the person safe and winning on the count', () => {
  const passOgre = (g, all) => (g.prompt && g.prompt.kind === 'reinforce' ? all.find((o) => o.type === 'pass') : null);
  const r = run(firstPick, true, passOgre);
  assert.equal(r.res.humanWon, true);
  assert.equal(r.humanOut, false);
  assert.ok(r.bailouts <= 1, 'at most the one bailout of the scripted line');
  // a person who also plays randomly afterwards is no longer protected by the script: report, only require a legal end
  let lost = 0;
  for (let i = 0; i < 100; i++) { const x = run(rngPick(777 + i * 13), true, passOgre); assert.ok(x.res !== null); if (!x.res.humanWon) lost++; }
  console.log(`lesson fail-soft (ogre passed, then random play): person lost ${lost} of 100`);
});
