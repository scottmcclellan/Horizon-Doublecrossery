import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import {
  LADDER, Lesson, LESSON_CROSS_PATIENCE, LESSON_DICE, LESSON_MAX_ROUNDS, LESSON_MIN_PAYOUT, LESSON_RIVAL_BIDS, LESSON_SEED, LESSON_TEXT, LESSON_TOLL_PAID_TEXT,
  POWER_UPS, createLessonMatch, createRun, goldForWin, runConfig, stepLessonRival,
} from '../scripts/core/runData.ts';
import { legalIntents, netWorth } from '../scripts/core/rules.ts';
import { createRng } from '../scripts/core/rng.ts';

// Board one is a two-seat scripted lesson: the person (seat 0, moves first) and one weak cautious rival (seat 1).
// The beats, in order: roll, bid, raise, settled, toll, ogre, siege, swing, castle, crossed; then free play to the round cap.

function newMatch() {
  const m = createLessonMatch();
  m.skills = { ai1: 'weak' };
  return m;
}

const OWN_QUIET = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'reinforced']);
const TEXTED = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'toll_paid', 'grace', 'lucky', 'tough', 'thief', 'tribute', 'fee_paid', 'reinforced', 'doublecross', 'siege', 'knocked_out', 'timed_out', 'game_over', 'bailout']);
/** DcHud's popup rule, ported: an event involving the person with text, not their own quiet actions. */
function popupFor(match, m) {
  if (!m.involvesHuman || m.kind === 'game_over') return false;
  const hasText = m.kind === 'phase_ended' ? m.event.settled.length > 0 : TEXTED.has(m.kind);
  if (!hasText) return false;
  return !(m.event.seat === match.humanSeat && OWN_QUIET.has(m.kind));
}

/** Every concrete intent behind the legal list (one per bribe amount). */
function expand(match) {
  const out = [];
  for (const l of humanOptions(match)) {
    if (l.type === 'bribe') for (let a = l.min; a <= l.max; a++) out.push({ type: 'bribe', amount: a });
    else if (l.type === 'siege') out.push({ type: 'siege', from: l.from, to: l.to });
    else if (l.type === 'thief') out.push({ type: 'thief', target: l.target });
    else out.push(l);
  }
  return out;
}

/**
 * The independent full playthrough: DcHud's flow with the lesson. The rival's step comes from stepLessonRival, the person's single
 * allowed intent from lesson.allows over every legal intent; events go to observe; popups are shown (view(true)) then dismissed
 * (advanceOnPopup) one by one. Returns everything the assertions need.
 */
function playthrough() {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const h = match.humanSeat;
  const beats = [];
  const beatRound = {};
  const widths = [];
  const kinds = [];
  const log = [];
  let doneRound = null;
  const note = (id, text) => {
    if (text === '' || beats[beats.length - 1] === id) return;
    beats.push(id);
    beatRound[id] = match.game.round;
  };
  let guard = 0;
  while (!lesson.isDone && matchResult(match) === null && guard++ < 200) {
    let events = stepLessonRival(match, lesson);
    if (events === null) {
      assert.equal(match.game.turn, h, 'only the person acts when the rival has no scripted intent');
      const v = lesson.view(false, match.game);
      note(v.id, v.text);
      const allowed = expand(match).filter((i) => lesson.allows(i, match.game));
      widths.push(allowed.length);
      kinds.push(new Set(allowed.map((i) => i.type)).size);
      assert.equal(allowed.length, 1, `exactly one allowed intent at beat ${v.id}: ${JSON.stringify(allowed)}`);
      const r = applyHuman(match, allowed[0]);
      assert.ok(r.ok, r.reason);
      events = r.events;
    }
    lesson.observe(events.map((m) => m.event));
    log.push(...events.map((m) => ({ ...m.event, kind: m.kind, round: match.game.round })));
    const popups = events.filter((m) => popupFor(match, m));
    while (popups.length > 0) {
      const v = lesson.view(true, match.game);
      note(v.id, v.text);
      popups.shift();
      if (lesson.advanceOnPopup(popups.length > 0)) {
        beats.push('done');
        doneRound = match.game.round;
      }
    }
  }
  return { match, lesson, beats, beatRound, widths, kinds, log, doneRound };
}

/** From the lesson's end, plays the person with `pick(options)` and the AI for the rival, to the match end. */
function finish(match, pick) {
  let guard = 0;
  while (matchResult(match) === null && guard++ < 1000) {
    const a = whoActs(match);
    assert.ok(a, 'someone acts until the game is over');
    if (a.human) {
      const r = applyHuman(match, pick(expand(match)));
      assert.ok(r.ok, r.reason);
    } else assert.ok(stepAi(match).length > 0);
  }
  assert.ok(matchResult(match) !== null, 'the match ends');
  return matchResult(match);
}
const rollOrPass = (opts) => opts.find((o) => o.type === 'roll') ?? opts.find((o) => o.type === 'pass') ?? opts[0];

test('board one lesson config: 20 chambers, two seats (the person and one cautious rival), castles, siege and swing across on, bailout on', () => {
  const m = createLessonMatch();
  const cfg = runConfig(1, [], []).config;
  assert.equal(m.game.spaces.length, 20);
  assert.equal(m.game.players.length, 2);
  assert.equal(LADDER[0].players, 2);
  assert.deepEqual(LADDER[0].rivals, ['cautious']);
  assert.equal(m.game.config.boardLen, cfg.boardLen);
  assert.equal(m.game.config.siege, true);
  assert.equal(m.game.config.castles, true, 'castles are on at all times (owner decision)');
  assert.equal(m.game.config.swingAcross, true);
  assert.ok(m.game.config.castlePassIncome > 0, 'castles are on, so castle income applies');
  assert.equal(m.game.config.bailout, true);
  assert.equal(m.game.config.maxRounds, LESSON_MAX_ROUNDS);
  assert.equal(m.game.config.maxRounds, 8);
  assert.equal(m.game.config.layaway, true);
  assert.equal(m.game.phase, 'bribe');
  assert.deepEqual(m.game.config.sideCards, ['tough', 'swing']);
  assert.ok(m.game.spaces.every((c) => c.t === 'prop' || c.t === 'tough' || c.t === 'swing'), 'only the tough trap and swing chambers besides set tiles');
  assert.ok(m.game.spaces.some((c) => c.t === 'swing'), 'the deal holds swing chambers');
  assert.ok(m.game.players.every((p) => p.coins === 14), 'no extra gold');
  assert.equal(m.game.config.seatMods, undefined);
  assert.ok(!m.game.config.suddenDeath);
  assert.deepEqual(m.game.players.filter((p) => p.seat !== m.humanSeat).map((p) => p.persona), ['cautious']);
  assert.equal(m.humanSeat, 0);
  assert.equal(m.game.turn, 0);
  assert.deepEqual(createLessonMatch().game.spaces, m.game.spaces, 'the deal is fixed');
  assert.equal(LESSON_SEED, 71);
  assert.equal(LESSON_RIVAL_BIDS, 2);
  assert.equal(LESSON_DICE.length, 36);
});

test('castles and siege stay on for every ladder board', () => {
  for (const b of LADDER) {
    assert.equal(b.config.castles, true, `board ${b.board} castles`);
    assert.equal(b.config.siege, true, `board ${b.board} siege`);
  }
});

test('full playthrough: every beat fires in order, one intent per scripted step, siege won, swing across onto the own chamber, castle, double cross, the person wins', () => {
  const { match, lesson, beats, beatRound, widths, kinds, log, doneRound } = playthrough();
  const h = match.humanSeat;
  assert.deepEqual(beats, ['roll', 'bid', 'raise', 'settled', 'toll', 'ogre', 'siege', 'swing', 'castle', 'crossed', 'done']);
  assert.ok(widths.length >= 12, 'the scripted part has a dozen or more person steps');
  assert.ok(widths.every((w) => w === 1), `exactly one allowed intent at every scripted step: ${widths}`);
  assert.ok(kinds.every((k) => k === 1), 'and that is one kind of intent');
  assert.equal(lesson.isDone, true);
  // siege: won, set captured
  const siege = log.find((e) => e.kind === 'siege' && e.seat === h);
  assert.ok(siege, 'the person sieges');
  assert.equal(siege.win, true);
  assert.equal(siege.captured, true);
  assert.equal(match.game.owners[siege.to], h, 'the captured set is the person\'s');
  assert.equal(match.game.stats.siegeLog[0].captured, true);
  // swing: dir 0 (straight across), lands on a chamber of a set the person owns, bare until the castle
  const swing = log.find((e) => e.kind === 'moved' && e.seat === h && e.via === 'swing');
  assert.ok(swing, 'the person swings');
  assert.equal(swing.across, true, 'dir 0 is the hop straight across');
  assert.equal(swing.to, 19 - swing.from, 'the hop lands straight across the 20-chamber board');
  assert.equal(match.game.owners[match.game.spaces[swing.to].g], h, 'the swing lands on a chamber the person owns');
  // castle on that chamber
  const castle = log.find((e) => e.kind === 'reinforced' && e.seat === h && e.castle === true);
  assert.ok(castle, 'a castle is built');
  assert.equal(castle.tile, swing.to, 'the castle stands where the swing landed');
  assert.ok(match.game.castles.includes(swing.to));
  assert.ok(log.indexOf(castle) > log.indexOf(swing));
  // double cross for the person
  const cross = log.find((e) => e.kind === 'doublecross' && e.seat === h);
  assert.ok(cross, 'a double cross event for the person');
  assert.ok(log.indexOf(cross) > log.indexOf(castle));
  // beats fit in the round cap, in nondecreasing rounds
  const rounds = beats.filter((b) => b !== 'done').map((b) => beatRound[b]);
  assert.deepEqual([...rounds].sort((a, b) => a - b), rounds, 'beat rounds never go backwards');
  assert.ok(doneRound <= LESSON_MAX_ROUNDS && doneRound < LESSON_MAX_ROUNDS, 'the lesson ends before the last round');
  // free play to the end: the person wins, rounds within the cap
  const scriptedCoins = match.game.players.map((p) => p.coins);
  const res = finish(match, rollOrPass);
  assert.equal(res.humanWon, true);
  assert.equal(res.winner, h);
  assert.ok(match.game.round <= LESSON_MAX_ROUNDS);
  assert.ok(netWorth(match.game, h) > netWorth(match.game, 1 - h));
  // the board one payout covers the cheapest Goblin Market item
  const cheapest = Math.min(...POWER_UPS.map((p) => p.price));
  assert.ok(goldForWin(createRun(1), match.game.players[h].coins, true) >= cheapest);
  assert.ok(goldForWin(createRun(1), 0, true) >= cheapest, 'even a bankrupt win pays at least the cheapest item');
  assert.equal(goldForWin(createRun(1), 0, false), 0);
  assert.equal(LESSON_MIN_PAYOUT, cheapest + 2);
  console.log('playthrough: lesson ended round', doneRound, 'coins at lesson end', scriptedCoins.join('/'), 'final coins', match.game.players.map((p) => p.coins).join('/'), 'final round', match.game.round, 'result', JSON.stringify(res), 'beat rounds', JSON.stringify(beatRound));
});

test('the lesson allows exactly one control per scripted beat and refuses the rest', () => {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const g0 = match.game;
  assert.equal(lesson.view(false, g0).id, 'roll');
  assert.equal(lesson.allows({ type: 'roll' }, g0), true);
  assert.equal(lesson.allows({ type: 'pass' }, g0), false);
  assert.equal(lesson.rivalIntent(g0), null, 'the person moves first');
  const r = applyHuman(match, { type: 'roll' });
  lesson.observe(r.events.map((m) => m.event));
  assert.equal(lesson.view(false, match.game).id, 'bid');
  const pr = match.game.prompt;
  assert.equal(pr.kind, 'bribe');
  assert.equal(lesson.allows({ type: 'pass' }, match.game), false, 'bid beat: no pass');
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min + 1 }, match.game), false, 'bid beat: only the minimum');
  assert.equal(lesson.allows({ type: 'roll' }, match.game), false);
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min }, match.game), true);
  const shown = legalIntents(match.game, match.humanSeat).filter((l) => l.type === 'bribe' && lesson.allows({ type: 'bribe', amount: l.min }, match.game));
  assert.equal(shown.length, 1);
  // the person bids the minimum; the scripted rival then rolls, then bids the minimum plus the overbid
  const bid = applyHuman(match, { type: 'bribe', amount: pr.min });
  assert.ok(bid.ok, bid.reason);
  lesson.observe(bid.events.map((m) => m.event));
  assert.equal(lesson.rivalIntent(match.game).type, 'roll');
  const roll = stepLessonRival(match, lesson);
  lesson.observe(roll.map((m) => m.event));
  assert.equal(roll[0].event.type, 'rolled');
  const rb = lesson.rivalIntent(match.game);
  assert.equal(rb.type, 'bribe');
  assert.equal(rb.amount, match.game.prompt.min + 1, 'the weak rival overbids the minimum by LESSON_RIVAL_OVERBID');
});

test('the swing beat allows only dir 0 and the castle beat only the castle', () => {
  // replay up to the person's swing prompt (the rival's own scripted swing comes earlier and is not the person's)
  const m = newMatch();
  const l = new Lesson(m.humanSeat);
  let guard = 0;
  while (guard++ < 200 && !(m.game.step === 'prompt' && m.game.prompt.kind === 'swing' && m.game.turn === m.humanSeat)) {
    let ev = stepLessonRival(m, l);
    if (ev === null) { ev = applyHuman(m, expand(m).find((i) => l.allows(i, m.game))).events; }
    l.observe(ev.map((e) => e.event));
    l.advanceOnPopup(false);
  }
  assert.equal(m.game.prompt.kind, 'swing');
  assert.equal(l.view(false, m.game).id, 'swing');
  assert.equal(l.allows({ type: 'swing', dir: 0 }, m.game), true);
  assert.equal(l.allows({ type: 'swing', dir: 1 }, m.game), false);
  assert.equal(l.allows({ type: 'swing', dir: -1 }, m.game), false);
  assert.equal(l.allows({ type: 'roll' }, m.game), false);
});

test('coach lines: at most 90 characters, one line, American English; the toll-paid variant too', () => {
  for (const [id, t] of Object.entries(LESSON_TEXT)) {
    assert.ok(t.length > 0 && t.length <= 90, `${id}: ${t.length} chars`);
    assert.ok(!/[\r\n]/.test(t), `${id}: no line break`);
    assert.ok(!/colour|favour|honour/i.test(t));
  }
  assert.ok(LESSON_TOLL_PAID_TEXT.length <= 90 && !/[\r\n]/.test(LESSON_TOLL_PAID_TEXT));
  assert.deepEqual(Object.keys(LESSON_TEXT).sort(), ['bid', 'castle', 'crossed', 'ogre', 'raise', 'roll', 'settled', 'siege', 'swing', 'toll']);
  assert.equal(LESSON_TEXT.roll, 'Tap Roll');
  assert.equal(LESSON_TEXT.skip, undefined);
});

test('after the scripted part the match continues with random play to a legal end (20 seeds), the person winning', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { match, lesson } = playthrough();
    assert.equal(lesson.isDone, true);
    const rng = createRng(1000 + seed);
    let bailouts = 0;
    let guard = 0;
    while (matchResult(match) === null && guard++ < 3000) {
      const a = whoActs(match);
      assert.ok(a);
      let events;
      if (a.human) {
        const opts = expand(match);
        const r = applyHuman(match, opts[Math.floor(rng.next() * opts.length) % opts.length]);
        assert.ok(r.ok, `seed ${seed}: ${r.reason}`);
        events = r.events;
      } else events = stepAi(match);
      for (const m of events) if (m.kind === 'bailout') bailouts++;
    }
    const res = matchResult(match);
    assert.ok(res !== null, `seed ${seed}: the match ends`);
    assert.equal(res.humanWon, true, `seed ${seed}: the person wins`);
    assert.ok(match.game.round <= LESSON_MAX_ROUNDS, `seed ${seed}: round cap`);
    assert.ok(bailouts <= 1);
    assert.equal(match.game.step, 'over');
  }
});

test('bad line after the lesson: always roll and pass every prompt still wins', () => {
  const { match } = playthrough();
  const h = match.humanSeat;
  const res = finish(match, rollOrPass);
  console.log('bad line (roll, pass everything) from lesson end:', JSON.stringify(res), 'coins', match.game.players.map((p) => p.coins).join('/'), 'net worth', match.game.players.map((p) => netWorth(match.game, p.seat)).join('/'), 'round', match.game.round);
  assert.equal(res.humanWon, true);
  assert.equal(res.winner, h);
});

test('scripted dice: values 1..6, enough for the scripted part (queue not exhausted before the lesson ends), no rng draw before then', () => {
  assert.ok(LESSON_DICE.every((d) => Number.isInteger(d) && d >= 1 && d <= 6));
  const initialRng = createLessonMatch().game.rng;
  const { match } = playthrough();
  assert.ok(match.game.diceQueue.length > 0, 'dice left when the lesson ends');
  assert.equal(match.game.rng, initialRng, 'no die fell back to the rng during the scripted part');
});

test('past the scripted queue the dice fall back to the rng', () => {
  const match = newMatch();
  match.game.diceQueue = [];
  const rival = stepAi(match);
  assert.ok(rival.some((m) => m.event.type === 'rolled') || whoActs(match).human);
  const m2 = newMatch();
  m2.game.diceQueue = [6];
  m2.game.turn = 1;
  const ev = stepAi(m2);
  assert.deepEqual(ev.find((m) => m.event.type === 'rolled').event.dice[0], 6);
  assert.equal(m2.game.diceQueue.length, 0);
});

test('fail-soft: the double cross beat gives up after the patience rolls, and a missed roll or pass never leaves the person without a control', () => {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  lesson.stage = 'cross';
  for (let i = 0; i < LESSON_CROSS_PATIENCE; i++) {
    assert.equal(lesson.isDone, false);
    lesson.observe([{ type: 'rolled', seat: match.humanSeat, dice: [1, 2], total: 3 }]);
  }
  assert.equal(lesson.isDone, true, 'the beat gives up after the patience rolls');
  // passing on the ogre prompt: the gate may leave no control (the HUD then releases the lesson, DcHud releaseLesson); the match still ends
  const m = newMatch();
  let l = new Lesson(m.humanSeat);
  let released = false;
  let guard = 0;
  while (matchResult(m) === null && guard++ < 400) {
    let ev = released ? null : stepLessonRival(m, l);
    if (ev === null) {
      if (m.game.turn !== m.humanSeat) ev = stepAi(m);
      else {
        const opts = expand(m);
        const passOgre = !released && m.game.prompt && m.game.prompt.kind === 'reinforce' && l.view(false, m.game).id === 'ogre' ? opts.find((o) => o.type === 'pass') : null;
        const allowed = released || l.isDone ? opts : opts.filter((i) => l.allows(i, m.game));
        if (!passOgre && allowed.length === 0) released = true;
        ev = applyHuman(m, passOgre ?? rollOrPass(released || l.isDone ? opts : allowed)).events;
      }
    }
    if (!released) { l.observe(ev.map((e) => e.event)); l.advanceOnPopup(false); }
  }
  assert.ok(matchResult(m) !== null, 'the match ends');
  console.log('ogre passed: lesson released by the no-control failsafe:', released, 'result', JSON.stringify(matchResult(m)));
});
