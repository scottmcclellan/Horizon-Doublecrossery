import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import { Lesson, LESSON_DICE, LESSON_SEED, LESSON_TEXT, createLessonMatch, stepLessonRival } from '../scripts/core/lesson.ts';
import { legalIntents } from '../scripts/core/rules.ts';
import { runConfig } from '../scripts/core/runData.ts';
import { createRng } from '../scripts/core/rng.ts';

/** Plays the scripted part with the lesson's own gating. Returns the beat ids seen (with the event types of each step). */
function playScript() {
  const match = createLessonMatch();
  const lesson = new Lesson(match.humanSeat);
  const beats = [lesson.view(false).id];
  const landings = [];
  const steps = [];
  const feed = (events) => {
    lesson.observe(events.map((m) => m.event));
    for (const m of events) if (m.event.type === 'moved') landings.push({ seat: m.event.seat, to: m.event.to, from: m.event.from });
    steps.push(events.map((m) => m.event.type));
  };
  let guard = 0;
  while (!lesson.isDone && guard++ < 60) {
    const g = match.game;
    const rival = stepLessonRival(match, lesson);
    if (rival !== null) {
      feed(rival);
      continue;
    }
    assert.equal(g.turn, match.humanSeat, 'only the person acts when the rival has no scripted intent');
    // the person: the one intent the lesson allows (a bribe at the minimum)
    const options = humanOptions(match).map((l) => (l.type === 'bribe' ? { type: 'bribe', amount: l.min } : l));
    const allowed = options.filter((i) => lesson.allows(i, g));
    if (allowed.length === 0) {
      // nothing to tap: the toll popup is up. Dismiss it (popupUp false) to finish the lesson.
      assert.equal(lesson.view(true).id, 'toll');
      assert.equal(lesson.advanceOnPopup(false), true);
      beats.push('done');
      break;
    }
    assert.equal(allowed.length, 1, `exactly one allowed intent at beat ${lesson.view(false).id}`);
    const r = applyHuman(match, allowed[0]);
    assert.ok(r.ok, r.reason);
    feed(r.events);
    // after the step, look at the beat as the HUD would (a popup is up when the step produced an involving event)
    const popup = r.events.some((m) => m.involvesHuman && (m.kind === 'phase_ended' || m.kind === 'toll_paid'));
    const id = lesson.view(popup).id;
    if (beats[beats.length - 1] !== id) beats.push(id);
    if (popup && id === 'settled') {
      // dismissing the settled popup reveals the ogre offer
      const next = lesson.view(false).id;
      if (beats[beats.length - 1] !== next) beats.push(next);
    }
  }
  return { match, lesson, beats, landings, steps };
}

test('board one lesson uses the run ladder config: 12 spaces, one cautious rival, siege off, no side cards, bailout on', () => {
  const m = createLessonMatch();
  const cfg = runConfig(1, [], []).config;
  assert.equal(m.game.spaces.length, 12);
  assert.equal(m.game.players.length, 2);
  assert.equal(m.game.config.boardLen, cfg.boardLen);
  assert.equal(m.game.config.siege, false);
  assert.equal(m.game.config.bailout, true);
  assert.equal(m.game.config.maxRounds, 8);
  assert.equal(m.game.config.layaway, true);
  assert.equal(m.game.phase, 'bribe');
  assert.ok(m.game.spaces.every((c) => c.t === 'prop'));
  assert.equal(m.game.players[1 - m.humanSeat].persona, 'cautious');
  assert.equal(m.humanSeat, 1, 'the rival moves first, so the lap that ends the bribe phase is the person’s');
  assert.equal(m.game.turn, 0);
  assert.deepEqual(createLessonMatch().game.spaces, m.game.spaces, 'the deal is fixed');
  assert.equal(LESSON_SEED, 3);
});

test('scripted dice produce the landings that teach the beats, in order', () => {
  const { match, beats, landings } = playScript();
  const sp = match.game.spaces;
  // rival 4 -> tile 3 (dblue); person 7 -> tile 6 (teal); rival 9 -> tile 0 (lap); person 11 -> tile 5 (teal, lap); rival 5 -> tile 5
  assert.deepEqual(landings.map((l) => l.to), [3, 6, 0, 5, 5]);
  assert.deepEqual(landings.map((l) => l.seat), [0, 1, 0, 1, 0]);
  assert.equal(sp[3].g, 'dblue');
  assert.equal(sp[5].g, 'teal');
  assert.equal(sp[6].g, 'teal');
  assert.deepEqual(beats, ['roll', 'bid', 'roll2', 'settled', 'ogre', 'toll', 'done']);
});

test('each beat reaches its expected state and the person ends the scripted part clearly ahead', () => {
  const { match, steps } = playScript();
  const g = match.game;
  const h = match.humanSeat;
  const r = 1 - h;
  // bid then lap end: bribes settled exactly once, in the person's favor, on the person's own landing
  const settledAt = steps.findIndex((s) => s.includes('phase_ended'));
  assert.ok(settledAt > 0);
  assert.deepEqual(steps[settledAt], ['rolled', 'moved', 'phase_ended']);
  assert.equal(g.phase, 'main');
  assert.equal(g.owners.teal, h);
  assert.equal(g.owners.dblue, r);
  // ogre on the person's tile, toll paid by the rival to the person
  assert.deepEqual(g.reinforced, [5]);
  assert.ok(steps.some((s) => s.includes('reinforced')));
  const tollStep = steps.findIndex((s) => s.includes('toll_paid'));
  assert.ok(tollStep > settledAt);
  assert.equal(g.stats.tollGot[h], 3);
  assert.equal(g.stats.tollPaid[r], 3);
  // clearly ahead: a complete set with an ogre on it, and more gold
  assert.equal(g.players[h].coins, 10);
  assert.equal(g.players[r].coins, 6);
  assert.ok(g.players[h].coins - g.players[r].coins >= 3);
  // no double cross, no knockout, no bailout in the scripted part, and the person moves next
  assert.ok(steps.every((s) => !s.includes('doublecross') && !s.includes('knocked_out') && !s.includes('bailout')));
  assert.equal(g.turn, h);
  assert.equal(LESSON_DICE.length, 10, 'five scripted rolls');
});

test('the lesson allows exactly one control per beat and everything else is refused', () => {
  const match = createLessonMatch();
  const lesson = new Lesson(match.humanSeat);
  // rival opens
  assert.equal(lesson.rivalIntent(match.game).type, 'roll');
  assert.equal(lesson.allows({ type: 'roll' }, match.game), true, 'beat roll: roll');
  assert.equal(lesson.allows({ type: 'pass' }, match.game), false);
  lesson.observe(stepLessonRival(match, lesson).map((m) => m.event)); // rival rolls to tile 3
  const bid = stepLessonRival(match, lesson); // and bids
  lesson.observe(bid.map((m) => m.event));
  assert.equal(bid[0].event.type, 'bribed');
  assert.equal(bid[0].event.amount, 5, 'the weak rival overbids the 3 gold price by 2');
  assert.equal(lesson.view(false).id, 'roll');
  applyHuman(match, { type: 'roll' }).events.forEach((m) => lesson.observe([m.event]));
  assert.equal(lesson.view(false).id, 'bid');
  const pr = match.game.prompt;
  assert.equal(pr.kind, 'bribe');
  assert.equal(lesson.allows({ type: 'pass' }, match.game), false, 'bid beat: no pass');
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min + 1 }, match.game), false, 'bid beat: only the minimum');
  assert.equal(lesson.allows({ type: 'roll' }, match.game), false);
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min }, match.game), true);
  // the filtered legal list the HUD shows has just that one bribe
  const shown = legalIntents(match.game, match.humanSeat).filter((l) => l.type === 'bribe' && lesson.allows({ type: 'bribe', amount: l.min }, match.game));
  assert.equal(shown.length, 1);
  // after the lesson everything is allowed
  const { match: m2, lesson: l2 } = playScript();
  assert.equal(l2.isDone, true);
  assert.equal(l2.allows({ type: 'pass' }, m2.game), true);
  assert.equal(l2.rivalIntent(m2.game), null);
  assert.equal(stepLessonRival(m2, l2), null);
  assert.equal(LESSON_TEXT.roll, 'Tap to roll');
});

test('coach lines are short American English', () => {
  for (const [id, t] of Object.entries(LESSON_TEXT)) {
    assert.ok(t.split(/\s+/).filter(Boolean).length <= 6, `${id}: ${t}`);
    assert.ok(!/colour|favour|honour/i.test(t));
  }
});

test('after the scripted part the match continues with random play to a legal end (20 seeds)', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { match, lesson } = playScript();
    assert.equal(lesson.isDone, true);
    const rng = createRng(1000 + seed);
    let guard = 0;
    let bailouts = 0;
    const log = [];
    while (matchResult(match) === null && guard++ < 3000) {
      const a = whoActs(match);
      assert.ok(a, 'someone acts until the game is over');
      let events;
      if (a.human) {
        // a random legal move (a bribe gets a random amount in range)
        const legal = humanOptions(match);
        assert.ok(legal.length > 0);
        const l = legal[Math.floor(rng.next() * legal.length) % legal.length];
        const intent = l.type === 'bribe' ? { type: 'bribe', amount: l.min + (Math.floor(rng.next() * (l.max - l.min + 1)) % (l.max - l.min + 1)) } : l.type === 'siege' ? { type: 'siege', from: l.from, to: l.to } : l.type === 'thief' ? { type: 'thief', target: l.target } : l;
        const r = applyHuman(match, intent);
        assert.ok(r.ok, `seed ${seed}: ${JSON.stringify(intent)} rejected: ${r.reason}`);
        events = r.events;
      } else {
        events = stepAi(match);
        assert.ok(events.length > 0);
      }
      for (const m of events) {
        if (m.kind === 'bailout') bailouts++;
        log.push(m.kind);
      }
    }
    const res = matchResult(match);
    assert.ok(res !== null, `seed ${seed}: the match ends`);
    assert.ok(res.reason === 'rounds' || res.reason === 'knockout', `seed ${seed}: reason ${res.reason}`);
    assert.ok(match.game.round <= 8, `seed ${seed}: round cap`);
    assert.ok(bailouts <= 1, `seed ${seed}: bailout at most once`);
    assert.equal(match.game.step, 'over');
  }
});
