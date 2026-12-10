import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import { Lesson, LESSON_DICE, LESSON_MAX_ROUNDS, LESSON_RIVAL_BIDS, LESSON_SEED, LESSON_TEXT, LESSON_TOLL_PATIENCE, createLessonMatch, stepLessonRival } from '../scripts/core/runData.ts';
import { legalIntents, netWorth, siegeOptions } from '../scripts/core/rules.ts';
import { runConfig } from '../scripts/core/runData.ts';
import { createRng } from '../scripts/core/rng.ts';

// The match as the HUD runs it: the lesson deal and dice, both rivals weak (the HUD attaches the skills from the start node).
function newMatch() {
  const m = createLessonMatch();
  m.skills = { ai1: 'weak', ai2: 'weak' };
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

const toIntent = (l) => (l.type === 'bribe' ? { type: 'bribe', amount: l.min } : l.type === 'siege' ? { type: 'siege', from: l.from, to: l.to } : l.type === 'thief' ? { type: 'thief', target: l.target } : l);

/** The person follows the lesson's one control; once nothing is gated, the named policy ('never': roll or pass, 'buy': take everything). */
function pickHuman(match, lesson, policy, rng) {
  const opts = humanOptions(match).map((l) => (l.type === 'bribe' ? { ...toIntent(l), max: l.max } : toIntent(l)));
  let pick;
  const gated = !lesson.isDone;
  const allowed = gated ? opts.filter((i) => lesson.allows(i.type === 'bribe' ? { type: 'bribe', amount: i.amount } : i, match.game)) : opts;
  if (gated && lesson.view(false, match.game).id !== 'toll' && lesson.view(false, match.game).id !== 'taken') {
    assert.equal(allowed.length, 1, `exactly one allowed intent at beat ${lesson.view(false, match.game).id}`);
    pick = allowed[0];
  } else if (policy === 'buy') pick = ['siege', 'buy', 'reinforce', 'bribe', 'roll', 'pass'].map((t) => allowed.find((o) => o.type === t)).find(Boolean);
  else if (policy === 'never') pick = ['roll', 'pass'].map((t) => allowed.find((o) => o.type === t)).find(Boolean);
  else {
    pick = allowed[Math.floor(rng.next() * allowed.length) % allowed.length];
    if (pick.type === 'bribe') {
      const span = pick.max - pick.amount + 1;
      pick = { type: 'bribe', amount: pick.amount + (Math.floor(rng.next() * span) % span) };
    }
  }
  assert.ok(pick, `${policy}: an intent exists`);
  const { max, ...intent } = pick;
  return intent;
}

/** Plays the scripted part with the lesson's own gating and the HUD's popup flow. Returns the beats seen and the state at key moments. */
function playScript() {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const h = match.humanSeat;
  const beats = [];
  const note = (id, text) => { if (text !== '' && beats[beats.length - 1] !== id) beats.push(id); };
  const at = {};
  const log = [];
  let guard = 0;
  while (!lesson.isDone && guard++ < 200) {
    const g = match.game;
    let events = stepLessonRival(match, lesson);
    let actor = 'rival';
    if (events === null) {
      assert.equal(g.turn, h, 'only the person acts when the rival has no scripted intent');
      const v = lesson.view(false, g);
      note(v.id, v.text);
      const intent = pickHuman(match, lesson, 'never');
      const r = applyHuman(match, intent);
      assert.ok(r.ok, r.reason);
      events = r.events;
      actor = 'human';
    }
    lesson.observe(events.map((m) => m.event));
    log.push({ actor, round: g.round, types: events.map((m) => m.kind), events: events.map((m) => m.event) });
    const popups = events.filter((m) => popupFor(match, m));
    while (popups.length) {
      const v = lesson.view(true, match.game);
      note(v.id, v.text);
      const m = popups.shift();
      if (m.kind === 'phase_ended') at.settled = { owners: { ...match.game.owners }, prompt: match.game.prompt, round: match.game.round };
      if (m.kind === 'siege') at.siege = { ...m.event };
      if (m.kind === 'toll_paid' && m.event.owner === h) at.toll = { ...m.event };
      if (lesson.advanceOnPopup(popups.length > 0)) {
        beats.push('done');
        at.end = { round: match.game.round, step: match.game.step, turn: match.game.turn };
      }
    }
    if (events.some((m) => m.kind === 'reinforced' && m.event.seat === h)) at.ogre = { reinforced: [...match.game.reinforced], coins: match.game.players[h].coins };
  }
  return { match, lesson, beats, at, log };
}

test('board one lesson config: full 20 spaces, three seats (the person and two cautious rivals), siege on, tough trap the only side card, bailout on', () => {
  const m = createLessonMatch();
  const cfg = runConfig(1, [], []).config;
  assert.equal(m.game.spaces.length, 20);
  assert.equal(m.game.players.length, 3);
  assert.equal(m.game.config.boardLen, cfg.boardLen);
  assert.equal(m.game.config.siege, true);
  assert.equal(m.game.config.bailout, true);
  assert.equal(m.game.config.maxRounds, LESSON_MAX_ROUNDS);
  assert.equal(m.game.config.maxRounds, 8);
  assert.equal(m.game.config.layaway, true);
  assert.equal(m.game.phase, 'bribe');
  assert.deepEqual(m.game.config.sideCards, ['tough']);
  assert.ok(m.game.spaces.every((c) => c.t === 'prop' || c.t === 'tough'), 'only the tough trap besides set tiles');
  assert.ok(m.game.spaces.filter((c) => c.t === 'tough').length <= 1);
  assert.ok(m.game.players.every((p) => p.coins === 14), 'no extra gold');
  assert.equal(m.game.config.seatMods, undefined);
  assert.equal(m.game.config.castles, true, 'castles are on at all times (owner decision)');
  assert.ok(!m.game.config.suddenDeath);
  assert.deepEqual(m.game.players.filter((p) => p.seat !== m.humanSeat).map((p) => p.persona), ['cautious', 'cautious']);
  assert.equal(m.humanSeat, 2, 'the person moves last in a round, so the lap that ends the bribe phase is theirs');
  assert.equal(m.game.turn, 0);
  assert.deepEqual(createLessonMatch().game.spaces, m.game.spaces, 'the deal is fixed');
  assert.equal(LESSON_SEED, 14);
  assert.equal(LESSON_RIVAL_BIDS, 3);
  assert.equal(LESSON_DICE.length, 60);
  assert.deepEqual(m.game.spaces.map((c, i) => (c.t === 'tough' ? i : -1)).filter((i) => i >= 0), [14], 'one tough trap on chamber 14');
  assert.ok(m.game.config.castlePassIncome > 0, 'castles are on, so castle income applies');
});

test('scripted dice produce the landings that teach the beats, in order', () => {
  const { match, beats, log, at } = playScript();
  const h = match.humanSeat;
  const sp = match.game.spaces;
  assert.deepEqual(beats, ['roll', 'bid', 'roll2', 'skip', 'roll2', 'skip', 'roll2', 'settled', 'ogre', 'siege', 'taken', 'toll', 'done']);
  const landings = [];
  for (const e of log) for (const ev of e.events) if (ev.type === 'moved') landings.push({ seat: ev.seat, to: ev.to });
  const mine = landings.filter((l) => l.seat === h);
  // the person: lblue (bid), green (pass), sand (pass), lblue again (lap, settle, ogre), then the siege turn, then a roll to green
  assert.deepEqual(mine.slice(0, 4).map((l) => sp[l.to].g), ['lblue', 'green', 'sand', 'lblue']);
  assert.equal(mine[3].to, 8);
  assert.equal(at.settled.owners.lblue, h);
  assert.equal(at.ogre.reinforced.length, 1);
  assert.deepEqual(at.ogre.reinforced, [8]);
  assert.equal(at.siege.seat, h);
  assert.equal(at.siege.from, 'lblue');
  assert.equal(at.siege.to, 'gray');
  assert.equal(at.siege.win, true);
  assert.equal(at.siege.captured, true);
  assert.equal(at.toll.owner, h);
  assert.ok(at.toll.paid >= 2);
});

test('each beat reaches its expected state and the person ends the scripted part clearly ahead', () => {
  const { match, at, log } = playScript();
  const g = match.game;
  const h = match.humanSeat;
  const steps = log.map((s) => s.types);
  // bribes settled exactly once, in the person's favor, on the person's own landing; the person also holds the ogre offer then
  assert.equal(steps.filter((s) => s.includes('phase_ended')).length, 1);
  const settledAt = steps.findIndex((s) => s.includes('phase_ended'));
  assert.deepEqual(steps[settledAt], ['rolled', 'moved', 'phase_ended']);
  assert.equal(log[settledAt].actor, 'human');
  assert.equal(g.phase, 'main');
  assert.equal(at.settled.prompt.kind, 'reinforce', 'the settling landing offers the ogre');
  // the ogre stands on the person's own set; the person then attacks the neighbor and wins it
  assert.ok(g.reinforced.includes(8));
  assert.equal(g.spaces[8].g, 'lblue');
  assert.equal(g.owners.lblue, h);
  assert.equal(g.owners.gray, h, 'the siege took the rival set');
  assert.equal(g.stats.sieges, 1);
  assert.equal(g.stats.siegeLog[0].win, true);
  assert.equal(g.stats.siegeLog[0].captured, true);
  assert.equal(g.stats.siegeLog[0].att, h);
  assert.equal(at.siege.fee, 1);
  // a rival pays the person a toll after the capture
  const tollStep = steps.findIndex((s) => s.includes('toll_paid'));
  assert.ok(tollStep > steps.findIndex((s) => s.includes('siege')));
  assert.equal(g.stats.tollGot[h] >= 2, true);
  // clearly ahead of both rivals: net worth and gold
  const rivals = g.players.filter((p) => p.seat !== h);
  for (const r of rivals) {
    assert.ok(netWorth(g, h) - netWorth(g, r.seat) >= 6, `net worth lead over seat ${r.seat}`);
    assert.ok(g.players[h].coins >= r.coins, `gold lead over seat ${r.seat}`);
  }
  // nobody is knocked out or bailed out in the scripted part, nobody gets a double cross, the person never lands on the trap or pays a toll
  const all = log.flatMap((s) => s.events);
  assert.ok(all.every((e) => e.type !== 'doublecross' && !(e.type === 'knocked_out' && e.seat === h) && e.type !== 'bailout'));
  // the scripted part closes on the toll that knocks the first rival out (round 6, turn 0); the second rival falls on the next step (checked by the full-match tests)
  const outs = all.filter((e) => e.type === 'knocked_out');
  assert.deepEqual(outs.map((e) => e.seat), [0]);
  assert.ok(outs.every((e) => e.cause === 'toll' && e.creditor === h));
  assert.equal(g.round, 6);
  assert.ok(all.every((e) => !(e.type === 'tough' && e.seat === h) && !(e.type === 'toll_paid' && e.seat === h)));
  assert.ok(g.round <= 6, 'the scripted part is over by round 6');
});

test('the lesson allows exactly one control per beat and everything else is refused', () => {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  // rivals open: scripted roll, then the weak rival overbids the price by 2
  assert.equal(lesson.rivalIntent(match.game).type, 'roll');
  assert.equal(lesson.allows({ type: 'roll' }, match.game), true, 'beat roll: roll');
  assert.equal(lesson.allows({ type: 'pass' }, match.game), false);
  lesson.observe(stepLessonRival(match, lesson).map((m) => m.event));
  const bid = stepLessonRival(match, lesson);
  lesson.observe(bid.map((m) => m.event));
  assert.equal(bid[0].event.type, 'bribed');
  assert.equal(bid[0].event.amount, 5, 'the weak rival overbids the 3 gold price by 2');
  assert.equal(bid[0].event.amount, match.game.bribes[bid[0].event.set].amount);
  // play the second rival, then the person's first roll
  while (match.game.turn !== match.humanSeat) {
    const ev = stepLessonRival(match, lesson);
    lesson.observe(ev.map((m) => m.event));
  }
  assert.equal(lesson.view(false, match.game).id, 'roll');
  applyHuman(match, { type: 'roll' }).events.forEach((m) => lesson.observe([m.event]));
  assert.equal(lesson.view(false, match.game).id, 'bid');
  const pr = match.game.prompt;
  assert.equal(pr.kind, 'bribe');
  assert.equal(lesson.allows({ type: 'pass' }, match.game), false, 'bid beat: no pass');
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min + 1 }, match.game), false, 'bid beat: only the minimum');
  assert.equal(lesson.allows({ type: 'roll' }, match.game), false);
  assert.equal(lesson.allows({ type: 'bribe', amount: pr.min }, match.game), true);
  const shown = legalIntents(match.game, match.humanSeat).filter((l) => l.type === 'bribe' && lesson.allows({ type: 'bribe', amount: l.min }, match.game));
  assert.equal(shown.length, 1);
  // after the lesson everything is allowed and the rivals are the normal AI
  const { match: m2, lesson: l2 } = playScript();
  assert.equal(l2.isDone, true);
  assert.equal(l2.allows({ type: 'pass' }, m2.game), true);
  assert.equal(l2.rivalIntent(m2.game), null);
  assert.equal(stepLessonRival(m2, l2), null);
  assert.equal(LESSON_TEXT.roll, 'Tap Roll');
});

test('siege beat: only the attack is offered; the capture and toll beats read from popups; no roll while an attack exists', () => {
  const { match, lesson } = (() => {
    const match = newMatch();
    const lesson = new Lesson(match.humanSeat);
    let guard = 0;
    while (lesson.view(false, match.game).id !== 'siege' && guard++ < 100) {
      let ev = stepLessonRival(match, lesson);
      if (ev === null) ev = applyHuman(match, pickHuman(match, lesson, 'never')).events;
      lesson.observe(ev.map((m) => m.event));
    }
    return { match, lesson };
  })();
  // rivals take their turns until the person is to act at the siege beat
  let guard = 0;
  while (match.game.turn !== match.humanSeat && guard++ < 10) lesson.observe(stepLessonRival(match, lesson).map((m) => m.event));
  const g = match.game;
  const h = match.humanSeat;
  assert.equal(lesson.view(false, g).id, 'siege');
  assert.equal(lesson.view(false, g).text, 'Tap Siege to attack with your ogre');
  const opts = siegeOptions(g, h);
  assert.equal(opts.length, 1);
  assert.equal(opts[0].to, 'gray');
  assert.equal(opts[0].att, 1);
  assert.equal(opts[0].def, 0);
  assert.equal(lesson.allows({ type: 'siege', from: opts[0].from, to: opts[0].to }, g), true);
  assert.equal(lesson.allows({ type: 'siege', from: 'olive', to: 'nowhere' }, g), false);
  assert.equal(lesson.allows({ type: 'roll' }, g), false, 'no rolling past the attack');
  assert.equal(lesson.allows({ type: 'pass' }, g), false);
  const r = applyHuman(match, { type: 'siege', from: opts[0].from, to: opts[0].to });
  assert.ok(r.ok);
  lesson.observe(r.events.map((m) => m.event));
  const se = r.events.find((m) => m.kind === 'siege').event;
  assert.equal(se.win, true);
  assert.equal(se.captured, true);
  assert.equal(lesson.view(true, match.game).id, 'taken');
  assert.equal(lesson.view(true, match.game).text, 'You took their set');
  assert.equal(lesson.view(false, match.game).text, '', 'no capture line without the popup');
  assert.equal(lesson.advanceOnPopup(false), false, 'the capture popup does not end the lesson');
  assert.equal(lesson.view(false, match.game).id, 'toll');
});

test('the closing flow: the first rival falls on the toll popup, the lesson ends with those popups, the second rival falls and the match ends by knockout with its own toll popups', () => {
  const { match, lesson, log } = playScript();
  const h = match.humanSeat;
  assert.equal(lesson.isDone, true);
  const last = log[log.length - 1];
  assert.deepEqual(last.types, ['rolled', 'moved', 'toll_paid', 'knocked_out', 'turn_ended'], 'the scripted part ends on the first rival toll and knockout');
  assert.equal(match.game.step === 'over', false, 'the match is not over yet: the second rival has not moved');
  assert.equal(matchResult(match), null);
  // the person sees two popups for that step (toll, knocked out); the lesson ends when the last is dismissed
  const second = stepAi(match);
  assert.deepEqual(second.map((m) => m.kind), ['rolled', 'moved', 'toll_paid', 'knocked_out', 'turn_ended', 'game_over']);
  assert.deepEqual(second.filter((m) => popupFor(match, m)).map((m) => m.kind), ['toll_paid', 'knocked_out'], 'game_over has no popup; the end panel follows the popups');
  const res = matchResult(match);
  assert.deepEqual({ ...res }, { winner: h, reason: 'knockout', humanWon: true });
  assert.equal(match.game.round, 6);
});

test('coach lines are short American English', () => {
  for (const [id, t] of Object.entries(LESSON_TEXT)) {
    // 2026-12-06: single-line prompt box holds ~56 chars; owner asked for the reason in the pass prompt (10 words).
    assert.ok(t.split(/\s+/).filter(Boolean).length <= 10, `${id}: ${t}`);
    assert.ok(t.length <= 56, `${id}: ${t}`);
    assert.ok(!/colour|favour|honour/i.test(t));
  }
  assert.equal(LESSON_TEXT.siege, 'Tap Siege to attack with your ogre');
  assert.equal(LESSON_TEXT.taken, 'You took their set');
  assert.equal(LESSON_TEXT.skip, "Pass: save your coins. Run out and you're knocked out");
});

test('after the scripted part the match continues with random play to a legal end (20 seeds)', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { match, lesson } = playScript();
    assert.equal(lesson.isDone, true);
    const rng = createRng(1000 + seed);
    let guard = 0;
    let bailouts = 0;
    while (matchResult(match) === null && guard++ < 3000) {
      const a = whoActs(match);
      assert.ok(a, 'someone acts until the game is over');
      let events;
      if (a.human) {
        const legal = humanOptions(match);
        assert.ok(legal.length > 0);
        const l = legal[Math.floor(rng.next() * legal.length) % legal.length];
        const intent = l.type === 'bribe' ? { type: 'bribe', amount: l.min + (Math.floor(rng.next() * (l.max - l.min + 1)) % (l.max - l.min + 1)) } : toIntent(l);
        const r = applyHuman(match, intent);
        assert.ok(r.ok, `seed ${seed}: ${JSON.stringify(intent)} rejected: ${r.reason}`);
        events = r.events;
      } else {
        events = stepAi(match);
        assert.ok(events.length > 0);
      }
      for (const m of events) if (m.kind === 'bailout') bailouts++;
    }
    const res = matchResult(match);
    assert.ok(res !== null, `seed ${seed}: the match ends`);
    assert.ok(res.reason === 'rounds' || res.reason === 'knockout', `seed ${seed}: reason ${res.reason}`);
    assert.ok(match.game.round <= LESSON_MAX_ROUNDS, `seed ${seed}: round cap`);
    assert.ok(bailouts <= 1, `seed ${seed}: bailout at most once`);
    assert.equal(match.game.step, 'over');
  }
});

// ---------- the whole scripted match: the dice are the only tilt ----------

/** Plays the whole lesson match to its end. policy: 'buy' (always buy / bribe / ogre / siege), 'never' (pass after the lesson), 'random'. */
function playFull(policy, seed) {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const h = match.humanSeat;
  const rng = createRng(seed);
  const out = { match, humanTough: 0, humanTollPaid: 0, bailouts: 0, humanKo: false, doubleCrosses: 0, humanRolls: [], queueStart: match.game.diceQueue.length };
  let guard = 0;
  while (matchResult(match) === null && guard++ < 400) {
    let events = stepLessonRival(match, lesson);
    if (events === null) {
      if (match.game.turn !== h) events = stepAi(match);
      else {
        const r = applyHuman(match, pickHuman(match, lesson, policy, rng));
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
      if (e.type === 'rolled' && e.seat === h) out.humanRolls.push(e.dice);
      if (e.type === 'knocked_out' && e.seat === h) out.humanKo = true;
    }
  }
  assert.ok(matchResult(match) !== null, `${policy}: the match ends`);
  out.queueLeft = match.game.diceQueue.length;
  return out;
}

function assertHumanWins(out, label) {
  const res = matchResult(out.match);
  const g = out.match.game;
  const h = out.match.humanSeat;
  assert.equal(res.humanWon, true, `${label}: the human wins`);
  assert.equal(res.reason, 'knockout', `${label}: by knockout`);
  assert.equal(g.round, 6, `${label}: both rivals are out in round 6`);
  assert.equal(g.players.filter((p) => p.seat !== h && !p.out).length, 0, `${label}: every rival is out`);
  assert.equal(out.humanKo, false, `${label}: the human is never knocked out`);
  assert.equal(out.bailouts, 0, `${label}: no bailout`);
  assert.equal(out.humanTough, 0, `${label}: the human never lands on the trap`);
  assert.equal(out.doubleCrosses, 0, `${label}: no double cross on the human`);
  for (const p of g.players) if (p.seat !== h) assert.ok(netWorth(g, h) - netWorth(g, p.seat) >= 8, `${label}: clearly ahead of seat ${p.seat} (${netWorth(g, h)} vs ${netWorth(g, p.seat)})`);
}

test('always-buy and never-buy players both win by knockout, clearly ahead, no trap, no bailout, queue never runs dry', () => {
  for (const policy of ['buy', 'never']) {
    const out = playFull(policy, 1);
    assertHumanWins(out, policy);
    assert.ok(out.queueLeft > 0, `${policy}: the scripted queue covers the whole match`);
    assert.ok(out.humanRolls.every(([a, b]) => a !== b), `${policy}: the person never rolls a double`);
  }
});

test('120 random-choice runs after the beats: the human wins every one, is never knocked out and never needs the bailout', () => {
  for (let i = 0; i < 120; i++) assertHumanWins(playFull('random', 5000 + i * 17), `random #${i}`);
});

test('the scripted dice cover the whole match, look natural, and never give the player a double', () => {
  assert.ok(LESSON_DICE.every((d) => Number.isInteger(d) && d >= 1 && d <= 6));
  // 8 rounds x 3 seats x 2 dice, plus the siege's two
  assert.ok(LESSON_DICE.length >= LESSON_MAX_ROUNDS * 3 * 2 + 2, `dice cover every roll: ${LESSON_DICE.length}`);
  const totals = [];
  for (let i = 0; i + 1 < LESSON_DICE.length; i += 2) totals.push(LESSON_DICE[i] + LESSON_DICE[i + 1]);
  for (let i = 2; i < totals.length; i++) assert.ok(!(totals[i] === totals[i - 1] && totals[i] === totals[i - 2]), `totals ${i - 2}..${i} not all equal`);
  for (let i = 3; i < LESSON_DICE.length; i++) assert.ok(!(LESSON_DICE[i] === LESSON_DICE[i - 1] && LESSON_DICE[i] === LESSON_DICE[i - 2] && LESSON_DICE[i] === LESSON_DICE[i - 3]), `no four equal dice in a row at ${i}`);
  assert.ok(new Set(totals).size >= 7, 'a spread of totals');
  // the person's own rolls (scripted part and after) are never doubles
  for (const policy of ['never', 'buy']) assert.ok(playFull(policy, 3).humanRolls.every(([a, b]) => a !== b), policy);
});

test('the board holds set tiles and one tough trap (chamber 14) that the scripted dice never send the person to', () => {
  const m = createLessonMatch();
  assert.deepEqual([...new Set(m.game.spaces.map((c) => c.t))].sort(), ['prop', 'tough']);
  assert.equal(m.game.spaces.filter((c) => c.t === 'tough').length, 1);
  assert.equal(m.game.spaces.length, 20);
});

test('past the scripted queue the dice fall back to the rng', () => {
  const match = newMatch();
  match.game.diceQueue = [];
  const rival = stepAi(match);
  assert.ok(rival.some((m) => m.event.type === 'rolled'));
  assert.equal(match.game.diceQueue.length, 0);
  // and a scripted roll with one die left uses it first, then the rng
  const m2 = newMatch();
  m2.game.diceQueue = [6];
  const ev = stepAi(m2);
  assert.deepEqual(ev.find((m) => m.event.type === 'rolled').event.dice[0], 6);
  assert.equal(m2.game.diceQueue.length, 0);
});

// ---------- hard to lose: a person who ignores the prompts ----------

test('fail-soft: passing on the ogre, never attacking: no stall, the beats skip forward and the lesson ends', () => {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const h = match.humanSeat;
  let guard = 0;
  let stalls = 0;
  let passedOgre = false;
  while (matchResult(match) === null && guard++ < 400) {
    let events = stepLessonRival(match, lesson);
    if (events === null) {
      if (match.game.turn !== h) events = stepAi(match);
      else {
        const opts = humanOptions(match).map(toIntent);
        const pr = match.game.prompt;
        let intent;
        if (pr && pr.kind === 'reinforce' && !passedOgre) { intent = { type: 'pass' }; passedOgre = true; } // refuses the lesson's gate on purpose
        else if (!lesson.isDone) {
          const allowed = opts.filter((i) => lesson.allows(i, match.game));
          if (allowed.length === 0) { stalls++; intent = opts.find((o) => o.type === 'roll') ?? opts.find((o) => o.type === 'pass'); }
          else intent = allowed.find((o) => o.type !== 'siege') ?? allowed[0];
        } else intent = opts.find((o) => o.type === 'roll') ?? opts.find((o) => o.type === 'pass');
        const r = applyHuman(match, intent);
        assert.ok(r.ok, r.reason);
        events = r.events;
      }
    }
    lesson.observe(events.map((m) => m.event));
    lesson.advanceOnPopup(false);
  }
  assert.ok(matchResult(match) !== null, 'the match ends');
  assert.equal(passedOgre, true);
  assert.equal(stalls, 0, 'the lesson always left the person a control');
  assert.equal(match.game.reinforced.filter((t) => match.game.spaces[t].g === 'olive').length, 0, 'no ogre was bought');
  assert.equal(lesson.isDone, true, 'the lesson ended by itself (toll beat patience or the toll)');
});

test('fail-soft: a lesson without a siege option lets the person roll (nothing to attack)', () => {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  lesson.stage = 'siege';
  assert.equal(siegeOptions(match.game, match.humanSeat).length, 0);
  match.game.turn = match.humanSeat;
  assert.equal(lesson.allows({ type: 'roll' }, match.game), true);
  lesson.observe([{ type: 'rolled', seat: match.humanSeat, dice: [1, 2], total: 3 }]);
  assert.equal(lesson.view(false, match.game).id, 'toll');
  for (let i = 0; i < LESSON_TOLL_PATIENCE; i++) {
    assert.equal(lesson.isDone, false);
    lesson.observe([{ type: 'rolled', seat: match.humanSeat, dice: [1, 2], total: 3 }]);
  }
  assert.equal(lesson.isDone, true, 'the toll beat gives up after the patience rolls');
});

test('the lesson released at any step (a person playing freely): the match always ends; the result is reported', () => {
  const tally = { never: { win: 0, lose: 0, lostCuts: [] }, random: { win: 0, lose: 0, lostCuts: [] } };
  for (const policy of ['never', 'random']) {
    for (let cut = 0; cut <= 40; cut++) {
      const match = newMatch();
      const lesson = new Lesson(match.humanSeat);
      const h = match.humanSeat;
      const rng = createRng(77 + cut);
      let guard = 0;
      let steps = 0;
      let released = false;
      while (matchResult(match) === null && guard++ < 600) {
        let events = null;
        if (!released && steps >= cut) released = true;
        if (!released) events = stepLessonRival(match, lesson);
        if (events === null) {
          if (match.game.turn !== h) events = stepAi(match);
          else {
            const intent = released || lesson.isDone ? pickFree(match, policy, rng) : pickHuman(match, lesson, 'never', rng);
            const r = applyHuman(match, intent);
            assert.ok(r.ok, r.reason);
            events = r.events;
          }
        }
        if (!released) lesson.observe(events.map((m) => m.event));
        steps++;
      }
      const res = matchResult(match);
      assert.ok(res !== null, `${policy} cut ${cut}: the match ends`);
      if (res.humanWon) tally[policy].win++;
      else { tally[policy].lose++; tally[policy].lostCuts.push(cut); }
    }
  }
  console.log('lesson released at steps 0..40:', JSON.stringify(tally));
});

function pickFree(match, policy, rng) {
  const opts = humanOptions(match).map(toIntent);
  if (policy === 'never') return opts.find((o) => o.type === 'roll') ?? opts.find((o) => o.type === 'pass') ?? opts[0];
  const l = opts[Math.floor(rng.next() * opts.length) % opts.length];
  if (l.type === 'bribe') return { type: 'bribe', amount: l.amount };
  return l;
}
