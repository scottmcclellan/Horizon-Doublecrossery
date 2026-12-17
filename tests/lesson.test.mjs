import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, createMatch, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import {
  LADDER, Lesson, LESSON_CROSS_PATIENCE, LESSON_DICE, LESSON_MAX_ROUNDS, LESSON_BOARD, LESSON_BUFFER_COINS, LESSON_RIVAL_PLAN, LESSON_SEED, LESSON_TEXT, LESSON_TOLL_PAID_TEXT,
  DOUBLE_CROSS_LINE, LESSON_CARDS, LESSON_CARD_BODY_MAX, LESSON_CARD_TITLE_MAX,
  POWER_UPS, createLessonMatch, createRun, goldAfterWin, runConfig, stepLessonRival,
} from '../scripts/core/runData.ts';
import { legalIntents, netWorth } from '../scripts/core/rules.ts';
import { dismissCards, observeAndRead } from './lessonCards.mjs';

// Board one is a two-seat scripted lesson: the person (seat 0, moves first) and one weak cautious rival (seat 1).
// The beats, in order: roll, bid, raise, bid2, keep, thief, bid3, toll, ogre, siege, swing, castle, crossed, swing2, broke. The rival then goes bankrupt (no free play).
// Every beat first shows a card (LESSON_CARDS); while it waits the lesson allows nothing.

const FINGERPRINTS = {};
// computed with the code of commit a0bfc0e (before the hand-built board), so boards 2+ deal exactly as before
const EXPECTED_FINGERPRINTS = { 2: 'a7f25935', 3: 'e0d35a05', 4: '7071bcca', 5: '3f9afb5c', 6: '3f9afb5c', 7: '3f9afb5c', 8: '3f9afb5c' };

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

/** Intents the card must block: every legal one plus a roll, a pass and a thief on the only target. */
function sampleIntents(match) {
  return [...expand(match), { type: 'roll' }, { type: 'pass' }, { type: 'thief', target: 1 - match.humanSeat }];
}

/**
 * The independent full playthrough: DcHud's flow with the lesson and its cards. The rival's step comes from stepLessonRival, the
 * person's single allowed intent from lesson.allows over every legal intent; events go to observe; popups are shown (view(true))
 * then dismissed (advanceOnPopup) one by one, and every card is shown, checked to block all intents, then read with ackCard.
 * Returns everything the assertions need. `seq` is the order of cards, actions and popups ('card:x', 'act:x', 'popup:x').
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
  const seq = [];
  const cardsShown = [];
  const cardRound = {};
  let doneRound = null;
  let doneCount = 0;
  let bailouts = 0;
  const eventCardTurns = {};
  let thiefCoins = null;
  let bid2 = null;
  let swingState = null;
  let bid3 = null;
  let swing2 = null;
  const keeps = [];
  const minCoins = { value: Infinity, at: '' };
  const trackCoins = (tag) => {
    const c = match.game.players[h].coins;
    if (c < minCoins.value) { minCoins.value = c; minCoins.at = `${tag}, round ${match.game.round}`; }
  };
  const note = (id, text) => {
    if (text === '' || beats[beats.length - 1] === id) return;
    beats.push(id);
    beatRound[id] = match.game.round;
  };
  /** Shows the waiting card (if any): blocks everything, then reads it as the HUD does. Returns true when a card was shown. */
  const readCard = () => {
    const v = lesson.view(false, match.game);
    if (v.card === null) return false;
    assert.equal(v.highlight, 'none', `card ${v.id}: no highlight while the card waits`);
    assert.deepEqual(v.card, LESSON_CARDS[v.id]);
    assert.equal(lesson.view(true, match.game).card?.title, v.card.title, 'the card also shows while a popup flag is set');
    for (const i of sampleIntents(match)) assert.equal(lesson.allows(i, match.game), false, `card ${v.id}: ${JSON.stringify(i)} refused`);
    // an action card waits on the person's own turn only; an event card follows its popup, which can fall in the rival's turn
    if (!['toll', 'crossed', 'broke'].includes(v.id)) assert.equal(match.game.turn, h, `card ${v.id} waits on the person's turn only`);
    else eventCardTurns[v.id] = match.game.turn;
    cardsShown.push(v.id);
    cardRound[v.id] = match.game.round;
    seq.push(`card:${v.id}`);
    note(v.id, v.text);
    lesson.ackCard();
    const after = lesson.view(false, match.game);
    assert.equal(after.card, null, `card ${v.id}: shows once`);
    if (['toll', 'crossed', 'broke'].includes(v.id)) {
      if (lesson.advanceOnPopup(false)) {
        doneCount++;
        doneRound = match.game.round;
        beats.push('done');
      }
    } else {
      assert.equal(after.id, v.id, 'after the card the same beat shows its action line');
      assert.equal(after.text, LESSON_TEXT[v.id]);
      assert.equal(after.highlight, 'action');
    }
    return true;
  };
  let guard = 0;
  while (!lesson.isDone && matchResult(match) === null && guard++ < 200) {
    let events = stepLessonRival(match, lesson);
    if (match.game.turn !== h) assert.ok(lesson.view(false, match.game).card === null || ['toll', 'crossed', 'broke'].includes(lesson.view(false, match.game).id), 'no action card is pending on the rival turn');
    if (events === null) {
      assert.equal(match.game.turn, h, 'only the person acts when the rival has no scripted intent');
      while (readCard());
      assert.equal(lesson.view(false, match.game).card, null);
      if (lesson.isDone) break;
      const v = lesson.view(false, match.game);
      note(v.id, v.text);
      const allowed = expand(match).filter((i) => lesson.allows(i, match.game));
      widths.push(allowed.length);
      kinds.push(new Set(allowed.map((i) => i.type)).size);
      assert.equal(allowed.length, 1, `exactly one allowed intent at beat ${v.id}: ${JSON.stringify(allowed)}`);
      if (v.id !== 'wait') seq.push(`act:${v.id}`);
      const before = match.game.players.map((p) => p.coins);
      const bid2Min = match.game.prompt?.min;
      const promptSet = match.game.prompt?.set;
      const r = applyHuman(match, allowed[0]);
      assert.ok(r.ok, r.reason);
      events = r.events;
      if (v.id === 'swing2') swing2 = { events: r.events.map((m) => ({ kind: m.kind, ...m.event })), castles: [...match.game.castles], coinsBefore: before[h], coinsAfter: match.game.players[h].coins };
      if (v.id === 'bid3') bid3 = { intent: allowed[0], min: bid2Min, set: promptSet, coinsBefore: before[h] };
      if (v.id === 'keep') keeps.push({ intent: allowed[0], min: bid2Min, coins: before[h] });
      if (v.id === 'bid2') bid2 = { intent: allowed[0], min: bid2Min };
      if (v.id === 'swing') swingState = { owners: { ...match.game.owners }, spaces: match.game.spaces.map((c) => ({ ...c })) };
      if (v.id === 'thief') thiefCoins = { before, after: match.game.players.map((p) => p.coins), intent: allowed[0] };
    }
    lesson.observe(events.map((m) => m.event));
    trackCoins(events.map((m) => m.kind).join(','));
    log.push(...events.map((m) => ({ ...m.event, kind: m.kind, round: match.game.round })));
    for (const m of events) if (m.kind === 'bailout' && m.event.seat === h) bailouts++;
    const popups = events.filter((m) => popupFor(match, m));
    while (popups.length > 0) {
      const v = lesson.view(true, match.game);
      // the HUD shows a pending card only after the popup closes (an action card may already wait behind a rival popup)
      if (v.card === null) {
        note(v.id, v.text);
        if (v.id !== 'wait') {
          assert.equal(v.highlight, 'popup');
          seq.push(`popup:${v.id}`);
        }
      }
      popups.shift();
      assert.equal(lesson.advanceOnPopup(popups.length > 0), false, 'the lesson never ends on a popup, only on the last card');
    }
    // the popup is gone: the event beat's card comes up now (the call also raises it when there was no popup)
    lesson.advanceOnPopup(false);
    while (readCard());
  }
  return { match, lesson, beats, beatRound, widths, kinds, log, doneRound, doneCount, seq, cardsShown, cardRound, thiefCoins, eventCardTurns, bid2, swingState, minCoins, bailouts, bid3, swing2, keeps };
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
  assert.equal(m.game.config.maxRounds, 12);
  assert.equal(LADDER[0].config.maxRounds, 8, 'the ladder board one (the normal board) caps at 8; the lesson match overrides it');
  assert.equal(LADDER[0].config.swingAcross, true, 'swing across is on for every ladder board, board one included');
  assert.equal(LESSON_BUFFER_COINS, 5);
  assert.equal(m.game.config.layaway, true);
  assert.equal(m.game.phase, 'bribe');
  assert.deepEqual(m.game.config.sideCards, ['tough', 'swing']);
  assert.ok(m.game.spaces.every((c) => c.t === 'prop' || c.t === 'tough' || c.t === 'swing' || c.t === 'thief' || c.t === 'lucky'), 'only the lucky, swing and thief chambers besides set tiles');
  const swings = m.game.spaces.map((c, i) => (c.t === 'swing' ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(swings, [15], 'exactly one swing chamber is left, at chamber 15');
  assert.deepEqual(m.game.spaces[19], { t: 'thief', k: 0 }, 'the last chamber is the thief');
  assert.equal(m.game.spaces.filter((c) => c.t === 'thief').length, 1);
  // the explicit layout: sets contiguous, the swing at 15, the thief at 19
  const layout = m.game.spaces.map((c) => c.g ?? c.t);
  assert.deepEqual(layout, ['pink', 'pink', 'pink', 'sand', 'sand', 'sand', 'lucky', 'olive', 'olive', 'olive', 'teal', 'teal', 'purple', 'purple', 'purple', 'swing', 'red', 'red', 'red', 'thief']);
  assert.deepEqual(m.game.spaces, LESSON_BOARD, 'createLessonMatch lays LESSON_BOARD');
  assert.notEqual(m.game.spaces, LESSON_BOARD, 'the match holds copies');
  assert.deepEqual(LADDER[0].config.sideCards, ['tough', 'swing'], 'the ladder config of board one is unchanged');
  assert.ok(m.game.players.every((p) => p.coins === 14), 'no extra gold');
  assert.equal(m.game.config.seatMods, undefined);
  assert.ok(!m.game.config.suddenDeath);
  assert.deepEqual(m.game.players.filter((p) => p.seat !== m.humanSeat).map((p) => p.persona), ['cautious']);
  assert.equal(m.humanSeat, 0);
  assert.equal(m.game.turn, 0);
  assert.deepEqual(createLessonMatch().game.spaces, m.game.spaces, 'the deal is fixed');
  assert.equal(LESSON_SEED, 71);
  assert.deepEqual(LESSON_RIVAL_PLAN, { sand: 0, purple: 0, red: 0 });
  assert.equal(LESSON_DICE.length, 46);
});

test('other ladder boards deal as before: no lesson board, no thief swap, fixed fingerprints', () => {
  const fnv = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return h.toString(16); };
  for (let b = 2; b <= LADDER.length; b++) {
    const setup = runConfig(b, [], []);
    const g = createMatch({ seed: LESSON_SEED, players: setup.players, personas: setup.personas, config: setup.config }).game;
    assert.notDeepEqual(g.spaces, LESSON_BOARD);
    assert.equal(g.config.maxRounds, LADDER[b - 1].config.maxRounds);
    assert.equal(g.spaces.length, 20);
    FINGERPRINTS[b] = fnv(g.spaces);
  }
  assert.deepEqual(FINGERPRINTS, EXPECTED_FINGERPRINTS);
});

test('castles and siege stay on for every ladder board', () => {
  for (const b of LADDER) {
    assert.equal(b.config.castles, true, `board ${b.board} castles`);
    assert.equal(b.config.siege, true, `board ${b.board} siege`);
  }
});

test('full playthrough: every card shows once before its beat, one intent per scripted step, keep, thief, siege won, castle, Doublecrossery, swing across onto the castle, the rival goes bankrupt and the person wins by knockout', () => {
  const { match, lesson, beats, beatRound, widths, kinds, log, doneRound, doneCount, seq, cardsShown, cardRound, thiefCoins, bid2, swingState, minCoins, bailouts, bid3, swing2, keeps } = playthrough();
  const h = match.humanSeat;
  const ORDER = ['roll', 'bid', 'raise', 'bid2', 'keep', 'thief', 'bid3', 'toll', 'ogre', 'siege', 'swing', 'castle', 'crossed', 'swing2', 'broke'];
  assert.deepEqual(beats, [...ORDER, 'done']);
  assert.deepEqual(beatRound, { roll: 1, bid: 1, raise: 2, bid2: 3, keep: 4, thief: 5, bid3: 6, toll: 7, ogre: 8, siege: 9, swing: 9, castle: 9, crossed: 10, swing2: 11, broke: 11 });
  assert.equal(cardRound.keep, 4, 'the keep card shows in round 4');
  // cards: all sixteen, each exactly once, in beat order; an action beat's card before its action, an event beat's card after its popup
  assert.deepEqual(cardsShown, ORDER, 'every card shows exactly once, in beat order');
  assert.equal(cardsShown.length, 15, 'fifteen cards on the line');
  assert.equal(Object.keys(LESSON_CARDS).length, 15);
  assert.ok(!('settled' in LESSON_CARDS) && !('settled' in LESSON_TEXT) && !beats.includes('settled') && !cardsShown.includes('settled'), 'no settled beat or card: the game own Bribes settled popup is all that shows');
  assert.equal(cardsShown[cardsShown.indexOf('bid3') + 1], 'toll', 'after the bribe phase ends the next card shown is toll');
  assert.deepEqual([...cardsShown].sort(), Object.keys(LESSON_CARDS).sort());
  for (const id of ['roll', 'bid', 'raise', 'bid2', 'keep', 'thief', 'bid3', 'ogre', 'siege', 'swing', 'castle', 'swing2']) {
    assert.ok(seq.indexOf(`card:${id}`) >= 0 && seq.indexOf(`card:${id}`) < seq.indexOf(`act:${id}`), `${id}: the card comes before the action`);
    assert.equal(seq.filter((x) => x === `card:${id}`).length, 1);
  }
  for (const id of ['toll', 'crossed', 'broke']) {
    assert.ok(seq.indexOf(`popup:${id}`) >= 0 && seq.indexOf(`popup:${id}`) < seq.indexOf(`card:${id}`), `${id}: the popup comes first, then the card`);
  }
  assert.equal(doneCount, 1, 'the lesson is done exactly once (advanceOnPopup(false) true once, after the broke card)');
  assert.ok(widths.length >= 12, 'the scripted part has a dozen or more person steps');
  assert.ok(widths.every((w) => w === 1), `exactly one allowed intent at every scripted step, never zero: ${widths}`);
  assert.ok(kinds.every((k) => k === 1), 'and that is one kind of intent');
  assert.equal(lesson.isDone, true);
  assert.equal(lesson.advanceOnPopup(false), false, 'done is reported once only');
  // the board: one swing at 15, the thief at 19, sets contiguous
  assert.deepEqual(match.game.spaces.map((c, i) => (c.t === 'swing' ? i : -1)).filter((i) => i >= 0), [15]);
  assert.equal(match.game.spaces[19].t, 'thief');
  // keep: the person passes (Pass with its card) once, on teal in round 4, because the minimum bribe would leave fewer than LESSON_BUFFER_COINS
  assert.equal(keeps.length, 1, 'one keep pass on the line');
  assert.equal(keeps[0].intent.type, 'pass');
  assert.ok(keeps[0].coins - keeps[0].min < LESSON_BUFFER_COINS, `the bribe (${keeps[0].min} of ${keeps[0].coins}) would leave fewer than ${LESSON_BUFFER_COINS}`);
  // bid3: the third bribe goes in at the minimum on pink and leaves at least LESSON_BUFFER_COINS
  assert.equal(bid3.intent.type, 'bribe');
  assert.equal(bid3.intent.amount, bid3.min, 'bid3 bribes the minimum');
  assert.equal(bid3.set, 'pink');
  assert.ok(bid3.coinsBefore - bid3.min >= LESSON_BUFFER_COINS, 'bid3 leaves a buffer');
  assert.ok(seq.indexOf('card:thief') < seq.indexOf('card:bid3'), 'the buffer comes from the theft: thief before bid3');
  // the thief beat: the person steals 2 on the first lap; the rival never takes gold from the person at the thief
  const thief = log.find((e) => e.kind === 'thief' && e.seat === h);
  assert.ok(thief, 'the person steals');
  assert.equal(thief.tile, 19);
  assert.equal(thief.target, 1 - h);
  assert.equal(thief.amount, 2);
  assert.equal(thief.paid, 2);
  assert.equal(thiefCoins.intent.type, 'thief');
  assert.equal(thiefCoins.after[h] - thiefCoins.before[h], 2, 'the person gains 2 gold');
  assert.equal(thiefCoins.before[1 - h] - thiefCoins.after[1 - h], 2, 'the rival loses 2 gold');
  assert.ok(log.indexOf(thief) < log.findIndex((e) => e.kind === 'phase_ended'), 'the theft happens on lap one, before the bribes settle');
  assert.equal(log.filter((e) => e.kind === 'thief' && e.seat !== h).length, 0, 'the rival never robs the person');
  // bid2: the second bribe goes in at the minimum
  assert.equal(bid2.intent.type, 'bribe');
  assert.equal(bid2.intent.amount, bid2.min, 'bid2 bribes the minimum');
  assert.ok(seq.indexOf('card:raise') < seq.indexOf('card:bid2') && seq.indexOf('card:bid2') < seq.indexOf('card:keep') && seq.indexOf('card:keep') < seq.indexOf('card:thief'), 'raise, bid2, keep, thief in that order');
  // coins: never below 5, no bailout for the person on the line
  console.log('scripted line: minimum person coins', minCoins.value, 'at', minCoins.at, '; person bailouts on the line', bailouts);
  assert.ok(minCoins.value >= 5, `the person never holds fewer than 5 coins: ${minCoins.value} at ${minCoins.at}`);
  assert.equal(minCoins.value, 5, 'the low point is exactly 5 (after the third bribe settles)');
  assert.equal(bailouts, 0, 'no bailout on the scripted line');
  // siege: wins outright, captures purple
  const siege = log.find((e) => e.kind === 'siege' && e.seat === h);
  assert.ok(siege, 'the person sieges');
  assert.equal(siege.win, true);
  assert.equal(siege.captured, true);
  assert.equal(siege.to, 'purple');
  assert.equal(siege.from, 'olive');
  assert.equal(match.game.owners[siege.to], h, 'the captured set belongs to the person');
  assert.equal(match.game.stats.siegeLog[0].captured, true);
  assert.ok(log.indexOf(thief) < log.indexOf(siege));
  // at the swing beat the rival owns all of red (16-18), the one set past the swing chamber
  const wall = Object.keys(swingState.owners).filter((g) => {
    const idx = swingState.spaces.map((c, i) => (c.g === g ? i : -1)).filter((i) => i >= 0);
    return idx.length > 0 && idx.every((i) => i > 15);
  });
  assert.deepEqual(wall, ['red']);
  assert.deepEqual(swingState.spaces.map((c, i) => (c.g === 'red' ? i : -1)).filter((i) => i >= 0), [16, 17, 18]);
  assert.equal(swingState.owners.red, 1 - h, 'the rival owns red');
  // swing: dir 0 (straight across), lands on a chamber of a set the person owns, where the castle then goes
  const swing = log.find((e) => e.kind === 'moved' && e.seat === h && e.via === 'swing');
  assert.ok(swing, 'the person swings');
  assert.equal(swing.across, true, 'dir 0 is the hop straight across');
  assert.equal(swing.from, 15);
  assert.equal(swing.to, 4);
  assert.equal(swing.to, 19 - swing.from, 'the hop lands straight across the 20-chamber board');
  assert.equal(swingState.owners[swingState.spaces[swing.to].g], h, 'the swing lands on a chamber the person owns');
  const castle = log.find((e) => e.kind === 'reinforced' && e.seat === h && e.castle === true);
  assert.ok(castle, 'a castle is built');
  assert.equal(castle.tile, swing.to, 'the castle stands where the swing landed');
  assert.ok(match.game.castles.includes(swing.to));
  assert.ok(log.indexOf(castle) > log.indexOf(swing));
  // swing2 (after the Doublecrossery): a second swing across lands on the castle chamber and the person collects 1 gold in that step; the castle still stands
  const hops = log.filter((e) => e.kind === 'moved' && e.seat === h && e.via === 'swing');
  assert.equal(hops.length, 2, 'two swings on the line');
  assert.equal(hops[1].across, true);
  assert.equal(hops[1].from, 15);
  assert.equal(hops[1].to, castle.tile, 'swing2 lands on the castle chamber');
  assert.ok(log.indexOf(hops[1]) > log.indexOf(castle));
  const mv = swing2.events.findIndex((e) => e.kind === 'moved');
  const inc = swing2.events.findIndex((e) => e.kind === 'castle_income' && e.seat === h);
  assert.ok(mv >= 0 && inc === mv + 1, 'a castle_income for the person follows the swing2 move');
  assert.equal(swing2.events[inc].amount, 1);
  assert.equal(swing2.events[inc].space, castle.tile);
  assert.equal(swing2.coinsAfter - swing2.coinsBefore, 1, 'the person gains exactly the 1 gold');
  assert.ok(swing2.castles.includes(castle.tile), 'the castle still stands at swing2');
  assert.ok(match.game.castles.includes(castle.tile), 'and at the end');
  // Doublecrossery: costs the ogre only, the person keeps the set
  const cross = log.find((e) => e.kind === 'doublecross' && e.seat === h);
  assert.ok(cross, 'a double cross event for the person');
  assert.equal(cross.outcome, 'reinforcement_lost', 'it costs the guard, not the set');
  assert.equal(cross.set, 'olive');
  assert.equal(cross.removedTile, 9, 'the ogre on chamber 9 is the piece lost');
  assert.equal(match.game.owners.olive, h, 'the person keeps the set');
  assert.ok(log.indexOf(cross) > log.indexOf(castle));
  assert.ok(log.indexOf(cross) < log.indexOf(hops[1]), 'the Doublecrossery comes before the second swing');
  assert.ok(seq.indexOf('card:crossed') < seq.indexOf('card:swing2'), 'the crossed card comes before the swing2 card');
  // beats fit in the round cap, in nondecreasing rounds
  const rounds = ['roll', 'bid', 'raise', 'bid2', 'thief', 'toll', 'ogre', 'siege', 'swing', 'castle', 'crossed', 'swing2', 'broke'].map((b) => beatRound[b]);
  assert.deepEqual([...rounds].sort((a, b) => a - b), rounds, 'beat rounds never go backwards');
  assert.ok(doneRound <= LESSON_MAX_ROUNDS, 'the lesson ends within the round cap');
  assert.ok(Object.values(cardRound).every((r) => r <= LESSON_MAX_ROUNDS));
  // the match is already over when the lesson ends: the rival went bankrupt on the toll, there is no free play
  const scriptedCoins = match.game.players.map((p) => p.coins);
  assert.deepEqual(scriptedCoins, [7, 0], 'coins at the lesson end: 7 to 0');
  const res = matchResult(match);
  assert.ok(res !== null, 'the match is over when the lesson ends');
  assert.equal(res.humanWon, true);
  assert.equal(res.winner, h);
  assert.equal(res.reason, 'knockout', 'bankruptcy, not the round cap');
  assert.equal(match.game.round, 11);
  assert.ok(match.game.round < LESSON_MAX_ROUNDS);
  assert.equal(match.game.step, 'over');
  assert.equal(match.game.players[1 - h].coins, 0);
  const ko = log.find((e) => e.kind === 'knocked_out');
  assert.ok(ko, 'a knocked_out event');
  assert.equal(ko.seat, 1 - h);
  assert.equal(ko.cause, 'toll');
  assert.equal(ko.creditor, h);
  assert.equal(log.filter((e) => e.kind === 'knocked_out').length, 1);
  assert.equal(doneRound, 11);
  // the lesson board pays like any board: the worth at the end carries, no floor
  const run1 = createRun(1);
  assert.equal(run1.boardIndex, 1);
  const lessonWorth = netWorth(match.game, h);
  assert.equal(goldAfterWin(run1, lessonWorth, true), Math.floor(lessonWorth));
  assert.equal(goldAfterWin(run1, 0, true), 0, 'a bankrupt win carries 0, no floor');
  assert.equal(goldAfterWin(run1, 9, true), 9);
  assert.equal(goldAfterWin(run1, 9, false), 0);
  console.log('playthrough: lesson ended round', doneRound, 'coins at lesson end', scriptedCoins.join('/'), 'final round', match.game.round, 'result', JSON.stringify(res), 'beat rounds', JSON.stringify(beatRound));
});

test('the lesson allows exactly one control per scripted beat and refuses the rest', () => {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const g0 = match.game;
  const v0 = lesson.view(false, g0);
  assert.equal(v0.id, 'roll');
  assert.deepEqual(v0.card, LESSON_CARDS.roll, 'the roll card waits first');
  assert.equal(v0.highlight, 'none');
  assert.equal(lesson.allows({ type: 'roll' }, g0), false, 'nothing is allowed while the card waits');
  assert.deepEqual(dismissCards(lesson, g0), { shown: ['roll'], ended: false });
  assert.equal(lesson.view(false, g0).card, null, 'each card shows once');
  assert.equal(lesson.view(false, g0).text, LESSON_TEXT.roll);
  assert.equal(lesson.view(false, g0).highlight, 'action');
  assert.equal(lesson.allows({ type: 'roll' }, g0), true);
  assert.equal(lesson.allows({ type: 'pass' }, g0), false);
  assert.equal(lesson.rivalIntent(g0), null, 'the person moves first');
  const r = applyHuman(match, { type: 'roll' });
  lesson.observe(r.events.map((m) => m.event));
  assert.equal(lesson.view(false, match.game).id, 'bid');
  const pr = match.game.prompt;
  assert.equal(pr.kind, 'bribe');
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min }, match.game), false, 'the bid card waits');
  assert.deepEqual(dismissCards(lesson, match.game).shown, ['bid']);
  assert.equal(lesson.allows({ type: 'pass' }, match.game), false, 'bid beat: no pass');
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min + 1 }, match.game), false, 'bid beat: only the minimum');
  assert.equal(lesson.allows({ type: 'roll' }, match.game), false);
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min }, match.game), true);
  const shown = legalIntents(match.game, match.humanSeat).filter((l) => l.type === 'bribe' && lesson.allows({ type: 'bribe', amount: l.min }, match.game));
  assert.equal(shown.length, 1);
  // the person bids the minimum; the scripted rival then rolls, then bribes the minimum on sand (its plan)
  const bid = applyHuman(match, { type: 'bribe', amount: pr.min });
  assert.ok(bid.ok, bid.reason);
  lesson.observe(bid.events.map((m) => m.event));
  assert.equal(lesson.rivalIntent(match.game).type, 'roll');
  const roll = stepLessonRival(match, lesson);
  lesson.observe(roll.map((m) => m.event));
  assert.equal(roll[0].event.type, 'rolled');
  const rb = lesson.rivalIntent(match.game);
  assert.equal(rb.type, 'bribe');
  assert.equal(rb.amount, match.game.prompt.min, 'the scripted rival bribes the minimum on a set of its plan (sand)');
  assert.equal(match.game.prompt.set, 'sand');
});

test('the swing beat allows only dir 0 and the castle beat only the castle', () => {
  // replay up to the person's swing prompt (the rival's own scripted swing comes earlier and is not the person's)
  const m = newMatch();
  const l = new Lesson(m.humanSeat);
  let guard = 0;
  while (guard++ < 200 && !(m.game.step === 'prompt' && m.game.prompt.kind === 'swing' && m.game.turn === m.humanSeat)) {
    let ev = stepLessonRival(m, l);
    if (ev === null) {
      dismissCards(l, m.game);
      ev = applyHuman(m, expand(m).find((i) => l.allows(i, m.game))).events;
    }
    observeAndRead(l, m.game, ev);
  }
  assert.equal(m.game.prompt.kind, 'swing');
  assert.equal(l.view(false, m.game).id, 'swing');
  assert.equal(l.view(false, m.game).card, null, 'the swing card was read');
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
  assert.deepEqual(Object.keys(LESSON_TEXT).sort(), ['bid', 'bid2', 'bid3', 'broke', 'castle', 'crossed', 'keep', 'ogre', 'raise', 'roll', 'siege', 'swing', 'swing2', 'thief', 'toll']);
  assert.equal(LESSON_TEXT.roll, 'Tap Roll');
  assert.equal(LESSON_TEXT.skip, undefined);
});

test('card text: one per beat, title and body within the limits, one line, no double quote, American English', () => {
  assert.equal(LESSON_CARD_TITLE_MAX, 24);
  assert.equal(LESSON_CARD_BODY_MAX, 120);
  assert.deepEqual(Object.keys(LESSON_CARDS).sort(), ['bid', 'bid2', 'bid3', 'broke', 'castle', 'crossed', 'keep', 'ogre', 'raise', 'roll', 'siege', 'swing', 'swing2', 'thief', 'toll']);
  assert.deepEqual(Object.keys(LESSON_CARDS).sort(), Object.keys(LESSON_TEXT).sort(), 'a short line for every card');
  for (const [id, c] of Object.entries(LESSON_CARDS)) {
    assert.ok(c.title.length > 0 && c.title.length <= LESSON_CARD_TITLE_MAX, `${id} title: ${c.title.length} chars`);
    assert.ok(c.body.length > 0 && c.body.length <= LESSON_CARD_BODY_MAX, `${id} body: ${c.body.length} chars`);
    for (const t of [c.title, c.body]) {
      assert.ok(!/[\r\n]/.test(t), `${id}: no line break`);
      assert.ok(!t.includes('"'), `${id}: no double quote`);
      assert.ok(!/colour|favour|honour|armour|centre|defence/i.test(t), `${id}: American English`);
    }
  }
  for (const [id, t] of Object.entries(LESSON_TEXT)) assert.ok(t.length <= 90, `${id} line: ${t.length} chars`);
  for (const t of [LESSON_CARDS.crossed.title, LESSON_CARDS.crossed.body, LESSON_TEXT.crossed, DOUBLE_CROSS_LINE]) assert.ok(t.includes('Doublecrossery'), t);
});

test('card contract: event beats raise their card only after the popup, advanceOnPopup(false) ends the lesson once, after the broke card', () => {
  const { lesson } = playthrough();
  assert.equal(lesson.isDone, true);
  assert.equal(lesson.view(false).card, null);
  // a fresh lesson at the toll stage with the toll seen: popup up shows the line and the popup highlight, no card; after the popup the card comes
  const l = new Lesson(0);
  l.stage = 'toll';
  l.tollSeen = true;
  const up = l.view(true);
  assert.equal(up.id, 'toll');
  assert.equal(up.card, null);
  assert.equal(up.highlight, 'popup');
  assert.equal(l.advanceOnPopup(true), false);
  assert.equal(l.view(true).card, null, 'still the popup');
  assert.equal(l.advanceOnPopup(false), false);
  assert.deepEqual(l.view(false).card, LESSON_CARDS.toll);
  assert.equal(l.view(false).highlight, 'none');
  l.ackCard();
  assert.equal(l.view(false).card, null);
  assert.equal(l.advanceOnPopup(false), false, 'the toll card moved the lesson to the ogre beat, not to its end');
  // the crossed card: ack moves on to the second swing, the lesson goes on
  const x = new Lesson(0);
  x.stage = 'crossed';
  assert.equal(x.advanceOnPopup(false), false);
  assert.deepEqual(x.view(false).card, LESSON_CARDS.crossed);
  x.ackCard();
  assert.equal(x.isDone, false, 'the crossed card no longer ends the lesson');
  assert.equal(x.advanceOnPopup(false), false);
  assert.equal(x.stage, 'swing2');
  // the broke card: ack ends the lesson, reported once
  const c = new Lesson(0);
  c.stage = 'broke';
  assert.equal(c.advanceOnPopup(true), false);
  assert.equal(c.view(true).card, null, 'a popup is still up');
  assert.equal(c.advanceOnPopup(false), false);
  assert.deepEqual(c.view(false).card, LESSON_CARDS.broke);
  assert.equal(c.view(false).highlight, 'none');
  assert.equal(c.isDone, false);
  c.ackCard();
  assert.equal(c.isDone, true, 'done at the ack');
  assert.equal(c.advanceOnPopup(false), true);
  assert.equal(c.advanceOnPopup(false), false);
});

/** A bribe prompt for the person holding `held` set bribes already, as the lesson's gate sees it (a constructed state). */
function bribeState(held, coins = 7) {
  const bribes = {};
  for (let i = 0; i < held; i++) bribes[`set${i}`] = { who: 0, amount: 2 + i };
  return { step: 'prompt', turn: 0, bribes, players: [{ coins }, { coins: 9 }], prompt: { kind: 'bribe', seat: 0, min: 5, max: 9, top: null } };
}

test('keep: holding two set bribes and facing a third bribe prompt shows the keep card, then only Pass is allowed', () => {
  const l = new Lesson(0);
  l.stage = 'bribes';
  const g = bribeState(2);
  const v = l.view(false, g);
  assert.equal(v.id, 'keep');
  assert.deepEqual(v.card, LESSON_CARDS.keep);
  assert.equal(v.highlight, 'none');
  assert.equal(l.allows({ type: 'pass' }, g), false, 'nothing is allowed while the keep card waits');
  assert.equal(l.allows({ type: 'bribe', amount: 5 }, g), false);
  l.ackCard();
  const after = l.view(false, g);
  assert.equal(after.card, null, 'the keep card shows once');
  assert.equal(after.id, 'keep');
  assert.equal(after.text, LESSON_TEXT.keep);
  assert.equal(after.highlight, 'action');
  assert.equal(l.allows({ type: 'pass' }, g), true, 'Pass is the one control');
  assert.equal(l.allows({ type: 'bribe', amount: 5 }, g), false, 'no bribe at the minimum');
  assert.equal(l.allows({ type: 'bribe', amount: 6 }, g), false);
  assert.equal(l.allows({ type: 'roll' }, g), false);
  // with one bribe held it is the bid2 beat: the minimum bribe, no Pass
  const l1 = new Lesson(0);
  l1.stage = 'bribes';
  const g1 = bribeState(1);
  assert.equal(l1.view(false, g1).id, 'bid2');
  l1.ackCard();
  assert.equal(l1.allows({ type: 'bribe', amount: 5 }, g1), true);
  assert.equal(l1.allows({ type: 'bribe', amount: 6 }, g1), false);
  assert.equal(l1.allows({ type: 'pass' }, g1), false);
  // the third bribe: with gold to spare (the minimum leaves at least LESSON_BUFFER_COINS) it is bid3 and the one control is the minimum bribe
  const rich = bribeState(2, 5 + LESSON_BUFFER_COINS);
  const l3 = new Lesson(0);
  l3.stage = 'bribes';
  assert.equal(l3.view(false, rich).id, 'bid3');
  assert.deepEqual(l3.view(false, rich).card, LESSON_CARDS.bid3);
  l3.ackCard();
  assert.equal(l3.allows({ type: 'bribe', amount: 5 }, rich), true);
  assert.equal(l3.allows({ type: 'pass' }, rich), false);
  // one coin less and the same bribe would leave fewer than the buffer: keep, Pass only
  const poor = bribeState(2, 5 + LESSON_BUFFER_COINS - 1);
  const lk = new Lesson(0);
  lk.stage = 'bribes';
  assert.equal(lk.view(false, poor).id, 'keep');
  lk.ackCard();
  assert.equal(lk.allows({ type: 'pass' }, poor), true);
  assert.equal(lk.allows({ type: 'bribe', amount: 5 }, poor), false);
  // the rival's prompt never raises a card
  const gr = { ...bribeState(2), turn: 1 };
  assert.equal(l.view(false, gr).card, null);
});

// The owner's intent for board one: the person never drops below 5 gold on the scripted line and never needs the bailout.
test('scripted line keeps the person at 5 gold or more with no bailout', () => {
  const { minCoins, log, bailouts } = playthrough();
  assert.ok(minCoins.value >= 5, `minimum ${minCoins.value} at ${minCoins.at}`);
  assert.equal(bailouts, 0);
  assert.equal(log.filter((e) => e.kind === 'bailout').length, 0);
});

test('the match ends by the rival\'s bankruptcy in round 11: the rival\'s first roll after swing2, the person never faces an unscripted decision', () => {
  const { match, lesson, log, widths, seq } = playthrough();
  const h = match.humanSeat;
  assert.equal(lesson.isDone, true);
  const res = matchResult(match);
  assert.deepEqual(res, { winner: h, reason: 'knockout', humanWon: true });
  assert.equal(match.game.endReason, 'knockout');
  assert.equal(whoActs(match), null, 'nobody acts: there is no free play');
  // the end follows the second swing at once: after the person's swing2 only the rival rolls, moves, owes the toll and goes out
  const i2 = log.map((e, i) => (e.kind === 'moved' && e.seat === h && e.via === 'swing' ? i : -1)).filter((i) => i >= 0)[1];
  assert.deepEqual(log.slice(i2 + 1).map((e) => e.kind).filter((k) => ['rolled', 'moved', 'toll_paid', 'knocked_out', 'game_over'].includes(k)), ['rolled', 'moved', 'toll_paid', 'knocked_out', 'game_over']);
  assert.equal(log.filter((e) => e.kind === 'rolled' && e.seat === h).length, 11, 'the person rolls eleven times, no more');
  assert.equal(log.filter((e) => e.kind === 'rolled' && e.seat === 1 - h).length, 11);
  const toll = log.find((e) => e.kind === 'toll_paid' && e.seat === 1 - h && e.paid < e.amount);
  assert.ok(toll, 'the rival cannot pay in full');
  assert.deepEqual([toll.set, toll.tile, toll.amount, toll.paid], ['pink', 0, 2, 1]);
  // every person decision on the line had exactly one control; the last person action before the end is the swing2 hop
  assert.ok(widths.every((w) => w === 1));
  assert.equal(seq[seq.length - 1], 'card:broke', 'the broke card is the last thing shown');
  assert.equal(seq.filter((x) => x.startsWith('act:')).pop(), 'act:swing2', 'the last person action is swing2');
  assert.equal(match.game.players[h].coins, 7);
});

test('the broke card says what happened: Bram owes the person a toll he cannot pay', () => {
  assert.deepEqual(LESSON_CARDS.broke, { title: 'Bram is broke', body: 'He cannot pay your toll, so the monsters eat him. Last one standing wins the board.', art: 'lesson_broke' });
  assert.equal(LESSON_TEXT.broke, 'Bram is broke: the last one standing wins the board');
  const { match, log } = playthrough();
  const rival = match.game.players[1 - match.humanSeat];
  assert.equal(rival.name, 'Bram', 'the rival is called Bram');
  const toll = log.find((e) => e.kind === 'toll_paid' && e.seat === rival.seat && e.paid < e.amount);
  assert.ok(toll && toll.owner === match.humanSeat && toll.paid < toll.amount, 'a toll to the person that the rival cannot pay');
  assert.equal(log.filter((e) => e.kind === 'knocked_out').length, 1);
});

test('scripted dice: values 1..6, enough for the scripted part (queue not exhausted before the lesson ends), no rng draw before then', () => {
  assert.ok(LESSON_DICE.every((d) => Number.isInteger(d) && d >= 1 && d <= 6));
  const initialRng = createLessonMatch().game.rng;
  const { match } = playthrough();
  // the 46 scripted dice are used up exactly by the rival's bankrupting roll, none is missing
  assert.equal(match.game.diceQueue.length, 0, 'the whole scripted queue was rolled by the time the lesson ends');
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
