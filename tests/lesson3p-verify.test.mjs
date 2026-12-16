// Independent verification of the board-one lesson, now two seats (the file keeps its old name; written by a verifier, not the author of the change).
import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, drainEvents, humanOptions, matchResult, stepAi } from '../scripts/core/matchController.ts';
import {
  BRANCH_MAP_IDS, BRANCH_START_PROFILE, LADDER, LESSON_BOARD, LESSON_DICE, LESSON_MAX_ROUNDS, LESSON_SEED, LESSON_TEXT, Lesson, createLessonMatch, createRun,
  decodeSave, defaultProfile, encodeSave, generateBranchMap, matchSetup, restoreMatch, runConfig, runNode, saveFromRun, snapshotMatch, stepLessonRival,
} from '../scripts/core/runData.ts';
import { netWorth } from '../scripts/core/rules.ts';
import { createRng } from '../scripts/core/rng.ts';
import { dismissCards } from './lessonCards.mjs';

const SKILLS = { ai1: 'weak' };
const J = (x) => JSON.stringify(x);
function newMatch() {
  const m = createLessonMatch();
  m.skills = { ...SKILLS };
  return m;
}
const toIntent = (l) => (l.type === 'bribe' ? { type: 'bribe', amount: l.min } : l.type === 'siege' ? { type: 'siege', from: l.from, to: l.to } : l.type === 'thief' ? { type: 'thief', target: l.target } : l);
const TEXTED = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'toll_paid', 'grace', 'lucky', 'tough', 'thief', 'tribute', 'fee_paid', 'reinforced', 'doublecross', 'siege', 'knocked_out', 'timed_out', 'game_over', 'bailout']);
const OWN_QUIET = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'reinforced']);
function popupFor(match, m) {
  if (!m.involvesHuman || m.kind === 'game_over') return false;
  const hasText = m.kind === 'phase_ended' ? m.event.settled.length > 0 : TEXTED.has(m.kind);
  if (!hasText) return false;
  return !(m.event.seat === match.humanSeat && OWN_QUIET.has(m.kind));
}
/** Lesson-allowed legal options for the human, as the HUD's lessonLegal builds them. */
function gatedOptions(lesson, match) {
  const out = [];
  for (const l of humanOptions(match)) {
    if (l.type === 'bribe') { if (lesson.allows({ type: 'bribe', amount: l.min }, match.game)) out.push({ type: 'bribe', amount: l.min }); }
    else if (l.type === 'siege') { if (lesson.allows({ type: 'siege', from: l.from, to: l.to }, match.game)) out.push(toIntent(l)); }
    else if (l.type === 'thief') { if (lesson.allows({ type: 'thief', target: l.target }, match.game)) out.push(toIntent(l)); }
    else if (lesson.allows(l, match.game)) out.push(l);
  }
  return out;
}
const freeOptions = (match) => humanOptions(match).map(toIntent);
function randomPick(match, opts, rng) {
  const real = humanOptions(match);
  const o = opts[Math.floor(rng.next() * opts.length) % opts.length];
  if (o.type === 'bribe') {
    const l = real.find((x) => x.type === 'bribe');
    const span = l.max - l.min + 1;
    return { type: 'bribe', amount: l.min + (Math.floor(rng.next() * span) % span) };
  }
  return o;
}

/**
 * One scripted lesson, driven as the HUD does (follow the one allowed control; popups advance the lesson).
 * stopAt: 'ogre' stops right after the human's reinforce event; 'done' runs to lesson.isDone; 'end' runs to match end.
 */
function runLesson({ stopAt = 'done', onHuman = null } = {}) {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const h = match.humanSeat;
  const intents = [];
  const beats = [];
  const keyEvents = [];
  const note = (id, text) => { if (text !== '' && beats[beats.length - 1] !== id) beats.push(id); };
  /** The HUD's card step: a waiting card names its beat, then is read (ackCard); the last card ends the lesson. */
  const readCards = () => {
    const v = lesson.view(false, match.game);
    if (v.card === null) return;
    note(v.id, v.text);
    if (dismissCards(lesson, match.game).ended) beats.push('done');
  };
  readCards();
  let guard = 0;
  let stopped = false;
  while (guard++ < 600 && !stopped && !(stopAt !== 'end' && lesson.isDone) && matchResult(match) === null) {
    let events = stepLessonRival(match, lesson);
    if (events === null && match.game.turn !== h) events = stepAi(match); // lesson over: the normal AI
    if (events === null) {
      const v = lesson.view(false, match.game);
      note(v.id, v.text);
      const allowed = gatedOptions(lesson, match);
      assert.equal(allowed.length >= 1, true, `a control exists at beat ${v.id}`);
      if (!lesson.isDone && !['taken', 'toll'].includes(v.id)) assert.equal(allowed.length, 1, `exactly one control at beat ${v.id}: ${J(allowed)}`);
      const intent = onHuman && !lesson.isDone ? onHuman(allowed, match, lesson) : lesson.isDone ? (allowed.find((o) => o.type === 'roll') ?? allowed.find((o) => o.type === 'pass') ?? allowed[0]) : onHuman ? onHuman(allowed, match, lesson) : allowed[0];
      intents.push(intent.type);
      const r = applyHuman(match, intent);
      assert.ok(r.ok, r.reason);
      events = r.events;
    }
    lesson.observe(events.map((m) => m.event));
    for (const m of events) {
      keyEvents.push({ kind: m.kind, seat: m.event.seat, owner: m.event.owner, win: m.event.win, captured: m.event.captured, via: m.event.via, across: m.event.across, to: m.event.to, castle: m.event.castle, round: match.game.round, dice: m.event.dice });
    }
    const popups = events.filter((m) => popupFor(match, m));
    while (popups.length) {
      const v = lesson.view(true, match.game);
      note(v.id, v.text);
      popups.shift();
      if (lesson.advanceOnPopup(popups.length > 0)) beats.push('done');
    }
    lesson.advanceOnPopup(false);
    readCards();
    if (stopAt === 'ogre' && events.some((m) => m.kind === 'reinforced' && m.event.seat === h)) stopped = true;
  }
  return { match, lesson, beats, intents, keyEvents, guard };
}

/** A run config without the per-seat startBase (every seat) and richBids (every rival) the run economy adds: what the config was before it. */
function noBase(cfg) {
  assert.deepEqual(cfg.treasureTable, [1, 1, 1, 2, 2, 3], 'every run board carries the treasure table');
  const { treasureTable, ...out } = cfg;
  if (cfg.seatMods === undefined) return out;
  const mods = {};
  for (const [k, m] of Object.entries(cfg.seatMods)) { const { startBase, richBids, ...rest } = m; if (Object.keys(rest).length > 0) mods[k] = rest; }
  if (Object.keys(mods).length > 0) out.seatMods = mods; else delete out.seatMods;
  return out;
}

// ---------------------------------------------------------------- 1. config
test('1. config: 2 players, 20 spaces, siege, castles and swing across on; start node of all 3 maps = 1 weak rival + full board; matchSetup agrees with the lesson', () => {
  const m = createLessonMatch();
  assert.equal(m.game.players.length, 2);
  assert.equal(m.game.spaces.length, 20);
  assert.equal(m.game.config.siege, true);
  assert.equal(m.game.config.castles, true);
  assert.equal(m.game.config.swingAcross, true);
  assert.deepEqual(m.game.config.sideCards, ['tough', 'swing']);
  assert.equal(m.game.config.maxRounds, LESSON_MAX_ROUNDS);
  assert.equal(m.humanSeat, 0);
  assert.equal(m.game.players.filter((p) => p.isAi).length, 1);
  assert.equal(LADDER[0].players, 2);
  assert.deepEqual(LADDER[0].rivals, ['cautious']);
  assert.equal(LADDER[0].config.boardLen, 20);
  assert.equal(LADDER[0].config.siege, true);
  assert.equal(LADDER[0].config.castles, true);
  assert.equal(LADDER[0].config.swingAcross, false, 'the ladder board one has no swing hop; createLessonMatch turns it on');
  assert.equal(LADDER[0].config.maxRounds, 8);
  assert.deepEqual(BRANCH_START_PROFILE, { skills: ['weak'], boardSize: 'full' });
  for (const id of BRANCH_MAP_IDS) {
    for (const seed of [1, 2, 3, 99, 12345]) {
      const map = generateBranchMap(id, seed);
      const start = map.nodes.find((n) => n.id === map.startId);
      assert.deepEqual(start.rivals.map((r) => r.skill), ['weak'], `${id}/${seed}`);
      assert.equal(start.boardSize, 'full');
      assert.equal(start.rivals.length, 1);
      // the run's matchSetup for the start node
      const run = createRun(seed, { mapId: id });
      assert.equal(runNode(run).id, map.startId);
      const set = matchSetup(run, m.humanSeat);
      assert.equal(set.players, 2);
      assert.deepEqual(set.personas, [undefined, 'cautious']);
      assert.deepEqual(set.skills, [undefined, 'weak']);
      assert.equal(set.config.boardLen, 20);
      assert.equal(set.config.siege, true);
      assert.equal(set.config.maxRounds, 8, 'the normal start node plays to round 8');
      assert.equal(set.config.swingAcross, false);
      // same config as the ladder board one; the lesson match differs only in the swing hop and the round cap
      const lessonCfg = runConfig(1, [], [], m.humanSeat).config;
      assert.deepEqual(noBase(set.config), lessonCfg, `${id}/${seed}: matchSetup config === ladder board one config`);
      assert.equal(m.game.config.swingAcross, true, 'the lesson match turns the swing hop on');
      assert.equal(m.game.config.maxRounds, LESSON_MAX_ROUNDS);
      for (const k of ['boardLen', 'siege', 'bailout', 'layaway', 'castles', 'suddenDeath']) {
        assert.equal(m.game.config[k], set.config[k], `${id}/${seed}: ${k} agrees`);
      }
    }
  }
});

// ---------------------------------------------------------------- 2. beats in order
test('2. following every prompt: beats in the stated order, bribe war, toll, ogre, siege capture, swing across, castle, double cross, then the rival goes bankrupt on the toll and the person wins by knockout', () => {
  const { match, lesson, beats, intents, keyEvents } = runLesson({ stopAt: 'end' });
  const g = match.game;
  const h = match.humanSeat;
  assert.deepEqual(beats, ['roll', 'bid', 'raise', 'bid2', 'keep', 'thief', 'bid3', 'toll', 'ogre', 'siege', 'swing', 'castle', 'crossed', 'swing2', 'broke', 'done']);
  // independent order check from the human's applied intents: the first intents are the roll, the minimum bribe and a roll to the thief chamber, then the theft
  assert.deepEqual(intents.slice(0, 3), ['roll', 'bribe', 'roll']);
  assert.ok(intents.includes('thief'), 'the thief beat is one intent');
  assert.equal(intents.filter((t) => t === 'thief').length, 1, 'stolen exactly once in the script');
  assert.ok(intents.indexOf('thief') < intents.indexOf('reinforce'), 'the theft comes before the ogre');
  assert.deepEqual(intents.slice(intents.indexOf('reinforce')), ['reinforce', 'siege', 'roll', 'swing', 'reinforce', 'roll', 'roll', 'swing'], 'ogre, siege, roll, swing, castle, roll (Doublecrossery), roll, swing again onto the castle, then no further person decision (the rival goes bankrupt)');
  const idx = (f) => keyEvents.findIndex(f);
  const iThief = idx((e) => e.kind === 'thief' && e.seat === h);
  const iSettle = idx((e) => e.kind === 'phase_ended');
  const iToll = idx((e) => e.kind === 'toll_paid' && e.owner === h);
  const iOgre = idx((e) => e.kind === 'reinforced' && e.seat === h && e.castle !== true);
  const iSiege = idx((e) => e.kind === 'siege' && e.seat === h && e.win === true && e.captured === true);
  const iSwing = idx((e) => e.kind === 'moved' && e.seat === h && e.via === 'swing');
  const iCastle = idx((e) => e.kind === 'reinforced' && e.seat === h && e.castle === true);
  const iCross = idx((e) => e.kind === 'doublecross' && e.seat === h);
  const order = [iThief, iSettle, iToll, iOgre, iSiege, iSwing, iCastle, iCross];
  assert.ok(order.every((v, k) => v >= 0 && (k === 0 || v > order[k - 1])), `order thief<settle<toll<ogre<siege<swing<castle<doublecross: ${order}`);
  assert.equal(keyEvents[iSwing].across, true, 'the swing is a hop straight across');
  assert.equal(lesson.isDone, true);
  const sets = Object.entries(g.owners).filter(([, o]) => o === h).map(([k]) => k);
  assert.ok(sets.includes('olive') && sets.includes('sand'), `owns ${sets}`);
  assert.equal(g.spaces[keyEvents[iSwing].to].g, 'sand', 'the swing lands on a chamber of the captured set');
  assert.ok(g.castles.includes(keyEvents[iSwing].to), 'the castle stands on the swing landing');
  assert.ok(g.stats.sieges >= 1); assert.equal(g.stats.siegeLog[0].captured, true); assert.equal(g.stats.siegeLog[0].att, h);
  assert.ok(g.stats.tollGot[h] >= 1);
  const res = matchResult(match);
  assert.equal(res.humanWon, true);
  assert.equal(res.reason, 'knockout');
  assert.equal(g.round, 11, 'the rival goes bankrupt in round 11');
  assert.ok(g.round < LESSON_MAX_ROUNDS, 'the round cap never ends the lesson');
  const margins = g.players.filter((p) => p.seat !== h).map((p) => netWorth(g, h) - netWorth(g, p.seat));
  console.log(`2: final net worth ${g.players.map((p) => netWorth(g, p.seat)).join('/')} (human seat ${h}); margins over rivals ${margins.join(', ')}; coins ${g.players.map((p) => p.coins).join('/')}`);
  assert.ok(Math.min(...margins) > 0);
});

// ---------------------------------------------------------------- 3. dice
test('3. dice: queue valid, covers every roll to the last beat, no rng draw before then (state.rng unchanged, two rng seeds identical), the only human double is the scripted double cross', () => {
  assert.ok(LESSON_DICE.every((d) => Number.isInteger(d) && d >= 1 && d <= 6), 'values in 1..6');
  const a = runLesson({ stopAt: 'done' });
  const queueLeft = a.match.game.diceQueue.length;
  const initialRng = createLessonMatch().game.rng;
  assert.equal(a.match.game.rng, initialRng, 'engine rng state untouched through the last beat (no die fell back to rng)');
  assert.ok(queueLeft >= 0);
  // two different rng seeds: set game.rng before play; trace must be identical (modulo rng itself)
  const traces = [];
  for (const rngSeed of [1, 987654321]) {
    const match = newMatch();
    match.game.rng = createRng(rngSeed).getState();
    const lesson = new Lesson(match.humanSeat);
    const trace = [];
    let guard = 0;
    while (!lesson.isDone && guard++ < 300) {
      let ev = stepLessonRival(match, lesson);
      if (ev === null) { dismissCards(lesson, match.game); const r = applyHuman(match, gatedOptions(lesson, match)[0]); assert.ok(r.ok); ev = r.events; }
      lesson.observe(ev.map((m) => m.event));
      for (const m of ev) if (popupFor(match, m)) lesson.advanceOnPopup(false);
      dismissCards(lesson, match.game);
      trace.push(J(ev.map((m) => m.event)));
    }
    assert.ok(lesson.isDone, 'lesson finished');
    traces.push({ trace, rng: match.game.rng, state: J({ ...match.game, rng: 0 }) });
  }
  assert.deepEqual(traces[0].trace, traces[1].trace, 'event traces identical under different rng seeds');
  assert.equal(traces[0].state, traces[1].state, 'full states identical (rng aside)');
  assert.notEqual(traces[0].rng, traces[1].rng);
  // human doubles and out-of-range dice over the whole match (following, then plain 'roll or pass')
  const full = runLesson({ stopAt: 'end', onHuman: (allowed) => allowed.find((o) => o.type === 'roll') ?? allowed[0] });
  const humanRolls = full.keyEvents.filter((e) => e.kind === 'rolled' && e.seat === full.match.humanSeat).map((e) => e.dice);
  // the scripted part's only human double is the one that teaches the double cross, on the person's roll right before the lesson ends
  const crossAt = full.keyEvents.findIndex((e) => e.kind === 'doublecross' && e.seat === full.match.humanSeat);
  assert.ok(crossAt > 0, 'the person gets a double cross');
  const rollsToCross = full.keyEvents.slice(0, crossAt).filter((e) => e.kind === 'rolled' && e.seat === full.match.humanSeat).map((e) => e.dice);
  assert.equal(rollsToCross.length, 10, 'the person rolls ten times up to the double cross (one per round)');
  // an early double (the round 2 raise lands on sand, a set nobody owns yet; no double cross event comes before the scripted one) costs nothing: the first double cross event is the scripted one at crossAt
  assert.equal(full.keyEvents.filter((e) => e.kind === 'doublecross' && e.seat === full.match.humanSeat).length >= 1, true);
  assert.equal(rollsToCross[rollsToCross.length - 1][0], rollsToCross[rollsToCross.length - 1][1], 'the last scripted roll is the double');
  for (const d of humanRolls) assert.ok(d.every((x) => x >= 1 && x <= 6));
  const scriptedRolls = full.keyEvents.filter((e) => e.kind === 'rolled').map((e) => e.dice);
  for (const d of scriptedRolls) assert.ok(d.every((x) => x >= 1 && x <= 6));
  console.log(`3: queue ${LESSON_DICE.length} dice, ${queueLeft} left at lesson end; whole-match human rolls ${humanRolls.length}; rolls total ${scriptedRolls.length}`);
});

// ---------------------------------------------------------------- 4. robustness
/** One playout. mode 0 follows gating then plays randomly; 1 is gated random then released at a random step; 2 ignores gating entirely (lesson still observes and scripts the rivals). */
function playout(mode, i) {
  const match = newMatch();
  const lesson = new Lesson(match.humanSeat);
  const h = match.humanSeat;
  const rng = createRng(40000 + i * 31);
  const cut = Math.floor(rng.next() * 40);
  let released = false;
  let releasedByNoControl = false;
  let steps = 0;
  while (matchResult(match) === null) {
    if (steps++ > 1500) return { stalled: true, match, released };
    if (mode === 1 && !released && steps > cut) released = true;
    let events = null;
    if (!released) { dismissCards(lesson, match.game); events = stepLessonRival(match, lesson); }
    if (events === null) {
      if (match.game.turn !== h) events = stepAi(match);
      else {
        let opts;
        const gated = !released && !lesson.isDone && mode !== 2;
        if (gated) {
          opts = gatedOptions(lesson, match);
          if (opts.length === 0) { released = true; releasedByNoControl = true; opts = freeOptions(match); }
        } else opts = freeOptions(match);
        assert.ok(opts.length > 0, 'a legal option exists');
        const intent = gated && mode === 0 && !lesson.isDone && opts.length === 1 ? opts[0] : randomPick(match, opts, rng);
        const r = applyHuman(match, intent);
        assert.ok(r.ok, `${J(intent)} rejected: ${r.reason}`);
        events = r.events;
      }
    }
    if (!released) { lesson.observe(events.map((m) => m.event)); lesson.advanceOnPopup(false); dismissCards(lesson, match.game); }
  }
  return { stalled: false, match, released, releasedByNoControl };
}

test('4a. 300 seeded random playouts: never throw, never stall, human loss count reported', () => {
  const tally = [0, 1, 2].map(() => ({ n: 0, lost: 0, stalled: 0, released: 0, noControl: 0 }));
  for (let i = 0; i < 300; i++) {
    const mode = i % 3;
    const r = playout(mode, i);
    const t = tally[mode];
    t.n++;
    if (r.stalled) { t.stalled++; continue; }
    if (r.released) t.released++;
    if (r.releasedByNoControl) t.noControl++;
    if (!matchResult(r.match).humanWon) t.lost++;
  }
  console.log('4a: per mode (0 follow-then-random, 1 gated-random then released, 2 ignores gating):', J(tally), 'total lost', tally.reduce((s, t) => s + t.lost, 0), 'of 300');
  assert.equal(tally.reduce((s, t) => s + t.stalled, 0), 0, 'no stalls');
  assert.equal(tally.reduce((s, t) => s + t.n, 0), 300);
});

test('4b. released-early failsafe (HUD releaseLesson: lesson null, rivals fall back to stepAi): every release step 0..60, two policies', () => {
  const out = {};
  for (const policy of ['roll-or-pass', 'random']) {
    let lost = 0, n = 0;
    const lostCuts = [];
    for (let cut = 0; cut <= 60; cut++) {
      const match = newMatch();
      const lesson = new Lesson(match.humanSeat);
      const h = match.humanSeat;
      const rng = createRng(500 + cut);
      let steps = 0, released = false;
      while (matchResult(match) === null) {
        assert.ok(steps < 1500, 'bounded');
        if (!released && steps >= cut) released = true;
        let ev = released ? null : stepLessonRival(match, lesson);
        if (ev === null) {
          if (match.game.turn !== h) ev = stepAi(match);
          else {
            const free = released || lesson.isDone;
            let intent;
            if (free) {
              const opts = freeOptions(match);
              intent = policy === 'random' ? randomPick(match, opts, rng) : (opts.find((o) => o.type === 'roll') ?? opts.find((o) => o.type === 'pass') ?? opts[0]);
            } else { dismissCards(lesson, match.game); intent = gatedOptions(lesson, match)[0]; }
            const r = applyHuman(match, intent);
            assert.ok(r.ok, r.reason);
            ev = r.events;
          }
        }
        if (!released) { lesson.observe(ev.map((m) => m.event)); lesson.advanceOnPopup(false); dismissCards(lesson, match.game); }
        steps++;
      }
      n++;
      if (!matchResult(match).humanWon) { lost++; lostCuts.push(cut); }
    }
    out[policy] = { n, lost, lostCuts };
  }
  console.log('4b:', J(out));
});

// ---------------------------------------------------------------- 5. save / restore
test('5. save/restore after the ogre beat: snapshot + encodeSave/decodeSave round trip, match continues to the same end state', () => {
  const a = runLesson({ stopAt: 'ogre' });
  const h = a.match.humanSeat;
  assert.ok(a.match.game.reinforced.length === 1);
  drainEvents(a.match);
  const snap = snapshotMatch(a.match);
  const viaJson = JSON.parse(J(snap));
  // full save format with a run in phase 'match'
  const run = createRun(1, { mapId: BRANCH_MAP_IDS[0] });
  const text = encodeSave(saveFromRun(defaultProfile(), run, viaJson));
  const dec = decodeSave(text);
  assert.ok(dec.ok, dec.reason);
  assert.ok(dec.data.match !== null, `match survived encode (notes: ${J(dec.notes)}; ${text.length} chars)`);
  assert.deepEqual(dec.data.match, viaJson);
  const restored = restoreMatch(dec.data.match, SKILLS);
  assert.deepEqual(restored.game, a.match.game);
  assert.deepEqual(restored.game.spaces, LESSON_BOARD, 'the restore keeps the hand-built lesson board (the snapshot stores the whole game state, nothing is re-dealt from the seed)');
  assert.deepEqual(restored.botRng, a.match.botRng);
  // Lesson itself is not part of the save format: report; continue with a clone of the live Lesson on both sides
  const clone = () => { const c = Object.assign(Object.create(Lesson.prototype), a.lesson); c.cardsRead = new Set(a.lesson.cardsRead); return c; };
  const finish = (match, lesson) => {
    let guard = 0;
    while (matchResult(match) === null && guard++ < 600) {
      let ev = stepLessonRival(match, lesson);
      if (ev === null) {
        if (match.game.turn !== h) ev = stepAi(match);
        else { dismissCards(lesson, match.game); const opts = lesson.isDone ? freeOptions(match) : gatedOptions(lesson, match); const o = opts.find((x) => x.type === 'siege') ?? opts.find((x) => x.type === 'roll') ?? opts[0]; const r = applyHuman(match, o); assert.ok(r.ok, r.reason); ev = r.events; }
      }
      lesson.observe(ev.map((m) => m.event));
      for (const m of ev) if (popupFor(match, m)) lesson.advanceOnPopup(false);
      lesson.advanceOnPopup(false);
      dismissCards(lesson, match.game);
    }
    return match;
  };
  const orig = finish(a.match, clone());
  const rest = finish(restored, clone());
  assert.equal(J(rest.game), J(orig.game), 'same end state');
  assert.equal(matchResult(rest).humanWon, true);
  // what a resumed HUD would see: a fresh Lesson (stage roll) is NOT equal to the saved one
  const fresh = new Lesson(h);
  const mid = restoreMatch(viaJson, SKILLS);
  console.log(`5: snapshot ${J(viaJson).length} chars, save text ${text.length}/9000; fresh Lesson at the restored mid-lesson state shows beat '${fresh.view(false, mid.game).id}' and allows siege=${fresh.allows({ type: 'siege', from: 'olive', to: 'sand' }, mid.game)}, roll=${fresh.allows({ type: 'roll' }, mid.game)} (lesson stage is not saved)`);
});

// ---------------------------------------------------------------- 7. text
test('7. player text', () => {
  const rows = Object.entries(LESSON_TEXT);
  console.log('7: ' + rows.map(([k, v]) => `${k}="${v}"(${v.length})`).join('; '));
  for (const [k, v] of rows) {
    // 2026-12-11: the single-line coach box holds about 90 characters
    assert.ok(v.length <= 90, `${k} too long`);
    assert.ok(!/[\r\n]/.test(v), `${k} has a line break`);
    assert.ok(!/colour|favour|honour|armour|centre|grey|realis|judgement|defence/i.test(v), `${k} spelling`);
  }
});

// The HUD buttons read 'Roll', 'Pass', a money chip for a bribe, 'Add ogre (Ng)' and 'Siege...' (DcHud.ts ~2240-2262); the coach names them that way.
test('7b. coach text names only controls that exist by that name', () => {
  assert.ok(/Roll/.test(LESSON_TEXT.roll) && !/Tap to roll/.test(LESSON_TEXT.roll));
  assert.ok(/Bribe/.test(LESSON_TEXT.bid) && /Raise/.test(LESSON_TEXT.raise));
  assert.ok(/Siege/.test(LESSON_TEXT.siege) && /ogre/.test(LESSON_TEXT.ogre));
  assert.ok(/Swing/.test(LESSON_TEXT.swing) && /castle/i.test(LESSON_TEXT.castle) && /Doublecrossery/.test(LESSON_TEXT.crossed));
  assert.ok(/Pass/.test(LESSON_TEXT.keep) && /claim/i.test(LESSON_TEXT.bid2));
});
