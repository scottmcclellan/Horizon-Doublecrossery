import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import { Lesson, LESSON_DICE, LESSON_SEED, LESSON_TEXT, createLessonMatch, stepLessonRival } from '../scripts/core/runData.ts';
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

test('board one lesson uses the run ladder config: 12 spaces, one cautious rival, siege off, only the tough trap, bailout on', () => {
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
  assert.deepEqual(m.game.config.sideCards, ['tough']);
  assert.ok(m.game.spaces.every((c) => c.t === 'prop' || c.t === 'tough'), 'only the tough trap besides set tiles');
  assert.equal(m.game.spaces.filter((c) => c.t === 'tough').length, 1);
  assert.ok(m.game.players.every((p) => p.coins === 14), 'no extra gold');
  assert.equal(m.game.config.seatMods, undefined);
  assert.ok(!m.game.config.castles);
  assert.equal(m.game.players[1 - m.humanSeat].persona, 'cautious');
  assert.equal(m.humanSeat, 1, 'the rival moves first, so the lap that ends the bribe phase is the person’s');
  assert.equal(m.game.turn, 0);
  assert.deepEqual(createLessonMatch().game.spaces, m.game.spaces, 'the deal is fixed');
  assert.equal(LESSON_SEED, 107);
});

test('scripted dice produce the landings that teach the beats, in order', () => {
  const { match, beats, landings } = playScript();
  const sp = match.game.spaces;
  // rival 4 -> tile 3 (yellow); person 7 -> tile 6 (dblue); rival 9 -> tile 0 (lap); person 11 -> tile 5 (dblue, lap); rival 5 -> tile 5
  assert.deepEqual(landings.map((l) => l.to), [3, 6, 0, 5, 5]);
  assert.deepEqual(landings.map((l) => l.seat), [0, 1, 0, 1, 0]);
  assert.equal(sp[3].g, 'yellow');
  assert.equal(sp[5].g, 'dblue');
  assert.equal(sp[6].g, 'dblue');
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
  assert.equal(g.owners.dblue, h);
  assert.equal(g.owners.yellow, r);
  // ogre on the person's tile, toll paid by the rival to the person
  assert.deepEqual(g.reinforced, [5]);
  assert.ok(steps.some((s) => s.includes('reinforced')));
  const tollStep = steps.findIndex((s) => s.includes('toll_paid'));
  assert.ok(tollStep > settledAt);
  assert.equal(g.stats.tollGot[h], 3);
  assert.equal(g.stats.tollPaid[r], 3);
  // clearly ahead: a complete set with an ogre on it, and more gold
  assert.equal(g.players[h].coins, 10);
  assert.equal(g.players[r].coins, 7);
  assert.ok(g.players[h].coins - g.players[r].coins >= 3);
  // no double cross, no knockout, no bailout in the scripted part, and the person moves next
  assert.ok(steps.every((s) => !s.includes('doublecross') && !s.includes('knocked_out') && !s.includes('bailout')));
  assert.equal(g.turn, h);
  assert.equal(LESSON_DICE.length, 32, 'sixteen scripted rolls: both players, all 8 rounds');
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
  assert.equal(bid[0].event.amount, 4, 'the weak rival overbids the 2 gold price by 2');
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

// ---------- the whole scripted match: the dice are the only tilt ----------

/** Plays the whole lesson match to its end. policy: 'buy' (always buy / bribe / ogre), 'never' (pass after the lesson), 'random'. */
function playFull(policy, seed) {
  const match = createLessonMatch();
  const lesson = new Lesson(match.humanSeat);
  const h = match.humanSeat;
  const rng = createRng(seed);
  const out = { match, humanTough: 0, humanTollPaid: 0, bailouts: 0, humanKo: false, rivalKoRound: null, doubleCrosses: 0 };
  let guard = 0;
  while (matchResult(match) === null && guard++ < 400) {
    let events = stepLessonRival(match, lesson);
    if (events === null) {
      if (match.game.turn !== h) events = stepAi(match);
      else {
        const opts = humanOptions(match).map((l) => (l.type === 'bribe' ? { type: 'bribe', amount: l.min, max: l.max } : l));
        let pick;
        if (!lesson.isDone) pick = opts.find((i) => lesson.allows(i, match.game));
        else if (policy === 'buy') pick = ['buy', 'reinforce', 'bribe', 'roll', 'pass'].map((t) => opts.find((o) => o.type === t)).find(Boolean);
        else if (policy === 'never') pick = ['roll', 'pass'].map((t) => opts.find((o) => o.type === t)).find(Boolean);
        else {
          pick = opts[Math.floor(rng.next() * opts.length) % opts.length];
          if (pick.type === 'bribe') {
            const span = pick.max - pick.amount + 1;
            pick = { type: 'bribe', amount: pick.amount + (Math.floor(rng.next() * span) % span) };
          }
        }
        assert.ok(pick, `${policy}: an intent exists`);
        const { max, ...intent } = pick;
        const r = applyHuman(match, intent);
        assert.ok(r.ok, r.reason);
        events = r.events;
      }
    }
    lesson.observe(events.map((m) => m.event));
    lesson.advanceOnPopup(false);
    for (const m of events) {
      const e = m.event;
      if (m.kind === 'bailout') out.bailouts++;
      if (e.type === 'tough' && e.seat === h) out.humanTough++;
      if (e.type === 'toll_paid' && e.seat === h) out.humanTollPaid++;
      if (e.type === 'doublecross' && e.seat === h) out.doubleCrosses++;
      if (e.type === 'knocked_out') {
        if (e.seat === h) out.humanKo = true;
        else out.rivalKoRound = match.game.round;
      }
    }
  }
  assert.ok(matchResult(match) !== null, `${policy}: the match ends`);
  return out;
}

function assertHumanWins(out, label) {
  const res = matchResult(out.match);
  assert.equal(res.humanWon, true, `${label}: the human wins`);
  assert.equal(res.reason, 'knockout', `${label}: by knocking the rival out`);
  assert.equal(out.humanKo, false, `${label}: the human is never knocked out`);
  assert.equal(out.bailouts, 0, `${label}: no bailout`);
  assert.equal(out.humanTough, 0, `${label}: the human never lands on the trap`);
  assert.equal(out.humanTollPaid, 0, `${label}: the human never pays a toll`);
  assert.equal(out.doubleCrosses, 0, `${label}: no double cross on the human`);
  assert.ok(out.rivalKoRound >= 5 && out.rivalKoRound <= 7, `${label}: rival out in round ${out.rivalKoRound}, wanted 5-7`);
}

test('always-buy and never-buy players both win by knockout, rival out in rounds 5-7, no trap, no toll, no bailout', () => {
  for (const policy of ['buy', 'never']) assertHumanWins(playFull(policy, 1), policy);
});

test('120 random-choice runs: the human wins every one, is never knocked out and never needs the bailout', () => {
  for (let i = 0; i < 120; i++) assertHumanWins(playFull('random', 5000 + i * 17), `random #${i}`);
});

test('the scripted dice cover the whole match, look natural, and never give the player a double', () => {
  const ps = Array.from({ length: LESSON_DICE.length / 2 }, (_, i) => [LESSON_DICE[2 * i], LESSON_DICE[2 * i + 1]]);
  assert.equal(ps.length, 16, '8 rounds x 2 players');
  assert.ok(LESSON_DICE.every((d) => Number.isInteger(d) && d >= 1 && d <= 6));
  // the rival (seat 0) rolls first: even rolls are the rival's, odd rolls the player's
  ps.forEach(([a, b], i) => {
    if (i % 2 === 1) assert.notEqual(a, b, `player roll #${i} is not a double`);
  });
  const totals = ps.map(([a, b]) => a + b);
  for (let i = 2; i < totals.length; i++) assert.ok(!(totals[i] === totals[i - 1] && totals[i] === totals[i - 2]), `totals ${i - 2}..${i} not all equal`);
  assert.ok(new Set(totals).size >= 7, 'a spread of totals');
});

test('the board holds only set tiles and one tough trap (the lander loses its gold, no owner involved)', () => {
  const m = createLessonMatch();
  assert.deepEqual([...new Set(m.game.spaces.map((c) => c.t))].sort(), ['prop', 'tough']);
  assert.equal(m.game.spaces.findIndex((c) => c.t === 'tough'), 11);
  assert.equal(m.game.spaces[11].amt, 1);
});

test('past the scripted queue the dice fall back to the rng', () => {
  const match = createLessonMatch();
  match.game.diceQueue = [];
  const rival = stepAi(match);
  assert.ok(rival.some((m) => m.event.type === 'rolled'));
  assert.equal(match.game.diceQueue.length, 0);
});
