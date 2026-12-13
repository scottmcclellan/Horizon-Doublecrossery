import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi, whoActs, createMatch } from '../scripts/core/matchController.ts';
import { LESSON_BOARD, LESSON_MAX_ROUNDS, Lesson, LESSON_DICE, LESSON_SEED, createLessonMatch, stepLessonRival } from '../scripts/core/runData.ts';
import { runConfig } from '../scripts/core/runData.ts';
import { createRng } from '../scripts/core/rng.ts';
import { netWorth } from '../scripts/core/rules.ts';
import { dismissCards } from './lessonCards.mjs';

// ---- ports of the DcHud.ts pieces the lesson depends on (kept literal) ----
const OWN_QUIET = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'reinforced']);
const TEXTED = new Set(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'toll_paid', 'grace', 'lucky', 'tough', 'thief', 'tribute', 'fee_paid', 'reinforced', 'doublecross', 'siege', 'knocked_out', 'timed_out', 'game_over', 'bailout']);
function hasText(m) {
  if (m.kind === 'phase_ended') return m.event.settled.length > 0;
  return TEXTED.has(m.kind);
}
function popupFor(match, m) {
  if (!m.involvesHuman || m.kind === 'game_over' || !hasText(m)) return null;
  const seat = m.event.seat;
  if (seat === match.humanSeat && OWN_QUIET.has(m.kind)) return null;
  return { kind: m.kind };
}
// DcHud.lessonLegal, literal
function lessonLegal(lesson, legal, match) {
  const out = [];
  for (const l of legal) {
    if (l.type === 'bribe') {
      if (lesson.allows({ type: 'bribe', amount: l.min }, match.game)) out.push({ type: 'bribe', min: l.min, max: l.min });
    } else if (l.type === 'siege') {
      if (lesson.allows({ type: 'siege', from: l.from, to: l.to }, match.game)) out.push(l);
    } else if (l.type === 'thief') {
      if (lesson.allows({ type: 'thief', target: l.target }, match.game)) out.push(l);
    } else if (lesson.allows(l, match.game)) out.push(l);
  }
  return out;
}

/** Drives like DcHud. rival: 'script' (stepRival) or 'ai' (stepAi always). Returns a log. */
function drive({ rival, rngSeed, freeAfter = true, maxSteps = 4000 }) {
  const match = createLessonMatch();
  match.skills = { ai1: 'weak' };
  const lesson = new Lesson(match.humanSeat);
  const rng = createRng(rngSeed);
  const popups = [];
  const beats = [];
  const stalls = [];
  let doneAt = -1;
  let steps = 0;
  const feed = (events) => {
    lesson.observe(events.map((m) => m.event));
    for (const m of events) {
      const p = popupFor(match, m);
      if (p) popups.push(p);
    }
  };
  const logBeat = (popupUp) => {
    const v = lesson.view(popupUp, match.game);
    if (v.text !== '' && beats[beats.length - 1] !== v.id) beats.push(v.id);
  };
  // the HUD's card step: log the beat the card belongs to, read the card (ackCard, then advanceOnPopup), note the lesson's end
  const readCards = () => {
    if (lesson.view(false, match.game).card === null) return;
    logBeat(false);
    if (dismissCards(lesson, match.game).ended) doneAt = match.step;
  };
  while (matchResult(match) === null && steps++ < maxSteps) {
    if (popups.length > 0) {
      logBeat(true);
      popups.shift();
      if (lesson.advanceOnPopup(popups.length > 0)) doneAt = match.step;
      if (popups.length === 0) readCards();
      continue;
    }
    const a = whoActs(match);
    if (a.human) {
      readCards();
      const lessonOn = !lesson.isDone;
      const all = humanOptions(match);
      const legal = lessonOn ? lessonLegal(lesson, all, match) : all;
      if (legal.length === 0) {
        stalls.push({ step: match.step, stage: lesson.view(false, match.game).id, realLegal: all.map((l) => l.type), lessonOn });
        break;
      }
      if (lessonOn) logBeat(false);
      const l = legal[lessonOn ? 0 : Math.floor(rng.next() * legal.length) % legal.length];
      let intent = l;
      if (l.type === 'bribe') {
        const span = l.max - l.min + 1;
        intent = { type: 'bribe', amount: lessonOn ? l.min : l.min + (Math.floor(rng.next() * span) % span) };
      } else if (l.type === 'siege') intent = { type: 'siege', from: l.from, to: l.to };
      else if (l.type === 'thief') intent = { type: 'thief', target: l.target };
      if (lessonOn) assert.ok(lesson.allows(intent, match.game), 'humanAct gate agrees with the filtered list');
      const r = applyHuman(match, intent);
      assert.ok(r.ok, r.reason);
      feed(r.events);
    } else {
      let ev = null;
      if (rival === 'script') ev = stepLessonRival(match, lesson);
      if (ev === null) ev = stepAi(match);
      feed(ev);
    }
  }
  // the match ended on the rival's step (its bankruptcy): the last popups and the closing card are still to be read
  while (popups.length > 0) {
    logBeat(true);
    popups.shift();
    if (lesson.advanceOnPopup(popups.length > 0)) doneAt = match.step;
  }
  readCards();
  return { match, lesson, beats, stalls, doneAt, popups };
}

test('determinism: DcHud path equals node path (same config, seat, board, dice)', () => {
  const setup = runConfig(1, [], []);
  const a = createLessonMatch();
  const b = createMatch({ seed: LESSON_SEED, players: setup.players, personas: setup.personas, config: { ...setup.config, swingAcross: true, maxRounds: LESSON_MAX_ROUNDS }, diceQueue: LESSON_DICE });
  assert.notDeepEqual(b.game.spaces, LESSON_BOARD, 'the raw deal is not the lesson board');
  b.game.spaces = LESSON_BOARD.map((c) => ({ ...c })); // createLessonMatch lays the hand-built board
  assert.deepEqual(a.game, b.game);
  assert.equal(a.humanSeat, 0);
  assert.equal(a.game.turn, 0);
  assert.equal(a.game.players.length, 2);
  assert.equal(a.game.players[0].persona, undefined);
  assert.equal(a.game.players[1].persona, 'cautious');
  for (let i = 0; i < 5; i++) assert.deepEqual(createLessonMatch().game, a.game);
});

test('scripted rival: 40 continuations, beats in order, never a stall, ends in over, script end state', () => {
  for (let s = 1; s <= 40; s++) {
    const { match, lesson, beats, stalls, doneAt } = drive({ rival: 'script', rngSeed: 500 + s });
    assert.deepEqual(stalls, [], `seed ${s} stalled`);
    assert.ok(matchResult(match) !== null, `seed ${s} ended`);
    assert.ok(lesson.isDone);
    assert.deepEqual(beats, ['roll', 'bid', 'raise', 'bid2', 'keep', 'thief', 'bid3', 'settled', 'toll', 'ogre', 'siege', 'swing', 'castle', 'crossed', 'swing2', 'broke'], `seed ${s}`);
    assert.equal(matchResult(match).reason, 'knockout', `seed ${s}: the rival's bankruptcy ends it`);
    assert.equal(matchResult(match).humanWon, true);
    assert.ok(doneAt > 0);
  }
});

test('end-of-script state: a set bought by bribe, a rival set taken by siege, a castle on the swing landing, ahead of the rival', () => {
  const m = createLessonMatch();
  m.skills = { ai1: 'weak' };
  const l = new Lesson(m.humanSeat);
  const popups = [];
  while (!l.isDone) {
    if (popups.length) { popups.shift(); l.advanceOnPopup(popups.length > 0); if (popups.length === 0) dismissCards(l, m.game); continue; }
    let ev;
    if (whoActs(m).human) {
      dismissCards(l, m.game);
      if (l.isDone) break;
      const legal = lessonLegal(l, humanOptions(m), m);
      assert.ok(legal.length > 0);
      const x = legal[0];
      ev = applyHuman(m, x.type === 'bribe' ? { type: 'bribe', amount: x.min } : x.type === 'siege' ? { type: 'siege', from: x.from, to: x.to } : x).events;
    } else ev = stepLessonRival(m, l);
    l.observe(ev.map((e) => e.event));
    for (const e of ev) { const p = popupFor(m, e); if (p) popups.push(p); }
  }
  const g = m.game, h = m.humanSeat;
  assert.ok(Object.entries(g.owners).filter(([, o]) => o === h).length >= 2, 'the player owns the bribed set and the one taken by siege');
  assert.equal(g.owners.olive, h);
  assert.equal(g.owners.sand, h);
  assert.deepEqual(g.castles, [4], 'the castle stands on the swing landing, a chamber of the captured set');
  assert.equal(g.stats.sieges, 1);
  assert.equal(g.stats.siegeLog[0].captured, true);
  for (const p of g.players) if (p.seat !== h) {
    assert.ok(netWorth(g, h) > netWorth(g, p.seat) + 5, 'clearly ahead of seat ' + p.seat);
  }
  console.log('end of script: coins', g.players.map((p) => p.coins).join('/'), 'round', g.round, 'queue left', g.diceQueue.length, 'turn', g.turn, 'step', g.step);
});

test('free cautious AI instead of the scripted rival: does the script survive or stall', () => {
  const out = { stalled: 0, survived: 0, other: 0, first: null };
  for (let s = 1; s <= 30; s++) {
    const { stalls, beats, lesson, match } = drive({ rival: 'ai', rngSeed: 900 + s });
    if (stalls.length) { out.stalled++; out.first ??= { stalls, beats, rolled: match.step }; }
    else if (lesson.isDone) out.survived++;
    else out.other++;
  }
  console.log('free-AI result', JSON.stringify(out));
});

test('Pace/anim cannot change game state: lesson reads no pace (static check)', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../scripts/core/runData.ts', import.meta.url), 'utf8');
  assert.ok(!/from 'meta\/worlds'/.test(src));
  assert.ok(!/setTimeout|setInterval|Date\.|Math\.random/.test(src.replace(/\/\*[\s\S]*?\*\//g, '')));
});

// ---- DcHud lesson controls: every control a normal match shows stays shown; the lesson only dims (enabled=false) ----
// Mirrors DcHud.buildChoices (labels/chips) + the render() enabled pass (lesson.allows per entry).
function controlsOf(legal) {
  const out = [];
  let sieges = 0;
  for (const l of legal) {
    if (l.type === 'roll') out.push({ label: 'Roll', intent: { type: 'roll' } });
    else if (l.type === 'siege') sieges++;
    else if (l.type === 'bribe') for (let a = l.min; a <= l.max; a++) out.push({ label: `chip${a}`, intent: { type: 'bribe', amount: a } });
    else if (l.type === 'buy') out.push({ label: 'Buy', intent: { type: 'buy' } });
    else if (l.type === 'pass') out.push({ label: 'Pass', intent: { type: 'pass' } });
    else if (l.type === 'reinforce') out.push({ label: l.castle ? 'Add castle' : 'Add ogre', intent: l.castle ? { type: 'reinforce', castle: true } : { type: 'reinforce' } });
    else out.push({ label: l.type, intent: l });
  }
  const sg = legal.filter((l) => l.type === 'siege').map((l) => ({ type: 'siege', from: l.from, to: l.to }));
  if (sieges > 0) out.push({ label: 'Siege...', rows: sg });
  return out;
}
function enabledOf(lesson, c, game) {
  return c.rows ? c.rows.some((i) => lesson.allows(i, game)) : lesson.allows(c.intent, game);
}

test('lesson controls: per beat the shown set equals the non-lesson set and only the beat control is enabled', () => {
  const match = createLessonMatch();
  match.skills = { ai1: 'weak' };
  const lesson = new Lesson(match.humanSeat);
  const popups = [];
  const seen = new Map();
  let cardsSeen = 0;
  const feed = (events) => {
    lesson.observe(events.map((m) => m.event));
    for (const m of events) { const p = popupFor(match, m); if (p) popups.push(p); }
  };
  let steps = 0;
  while (matchResult(match) === null && !lesson.isDone && steps++ < 4000) {
    if (popups.length > 0) { popups.shift(); lesson.advanceOnPopup(popups.length > 0); if (popups.length === 0) dismissCards(lesson, match.game); continue; }
    if (!whoActs(match).human) { feed(stepLessonRival(match, lesson) ?? stepAi(match)); continue; }
    const all = humanOptions(match);
    const controls = controlsOf(all);
    if (lesson.view(false, match.game).card !== null) {
      assert.ok(controls.every((c) => !enabledOf(lesson, c, match.game)), 'while a card waits every control is dimmed');
      cardsSeen++;
      dismissCards(lesson, match.game);
      if (lesson.isDone) break;
    }
    const beat = lesson.view(false, match.game).id;
    const flags = controls.map((c) => enabledOf(lesson, c, match.game));
    // shown set is the non-lesson set by construction (same builder, nothing filtered); the lesson adds no entries and drops none
    assert.deepEqual(controls.map((c) => c.label), controlsOf(humanOptions(match)).map((c) => c.label));
    assert.ok(flags.some(Boolean), `beat ${beat}: something is enabled`);
    const on = controls.filter((_, i) => flags[i]).map((c) => c.label);
    const off = controls.filter((_, i) => !flags[i]).map((c) => c.label);
    if (!seen.has(beat)) seen.set(beat, { shown: controls.map((c) => c.label), on, off });
    // the enabled one(s) is exactly what the old filter kept
    assert.deepEqual(on.length, lessonLegal(lesson, all, match).length, `beat ${beat}: enabled count equals old filtered count`);
    const pick = controls.find((_, i) => flags[i]);
    const intent = pick.rows ? pick.rows.find((i) => lesson.allows(i, match.game)) : pick.intent;
    const r = applyHuman(match, intent);
    assert.ok(r.ok, r.reason);
    feed(r.events);
  }
  console.log('lesson controls per beat: ' + [...seen].map(([b, v]) => `${b}: shown [${v.shown}] enabled [${v.on}]`).join(' | '));
  assert.ok(cardsSeen >= 7, 'the action beats showed their cards');
  for (const b of ['roll', 'bid', 'thief', 'bid2', 'bid3', 'keep', 'raise', 'ogre', 'siege', 'swing', 'castle']) assert.ok(seen.has(b), `beat ${b} visited`);
  assert.deepEqual(seen.get('roll').on, ['Roll']);
  assert.equal(seen.get('bid3').on.length, 1, 'bid3: the one minimum chip');
  assert.ok(seen.get('bid3').off.includes('Pass'), 'bid3 keeps Pass, dimmed');
  assert.equal(seen.get('swing2').on.length, 1, 'swing2: only the across hop');
  assert.deepEqual(seen.get('thief').on, ['thief'], 'thief: the one target');
  assert.equal(seen.get('bid2').on.length, 1, 'bid2: the one minimum chip');
  assert.ok(seen.get('bid2').on[0].startsWith('chip') && seen.get('bid2').off.includes('Pass'), 'bid2 keeps Pass, dimmed'); assert.deepEqual(seen.get('keep').on, ['Pass'], 'keep: only Pass is enabled, the chips are dimmed'); assert.ok(seen.get('keep').off.some((l) => l.startsWith('chip')));
  assert.equal(seen.get('bid').on.length, 1);
  assert.ok(seen.get('bid').shown.length >= 2 && seen.get('bid').shown.some((l) => l === 'Pass'), 'bid shows every amount chip plus Pass');
  assert.equal(seen.get('raise').on.length, 1, 'raise: the one minimum chip');
  assert.ok(seen.get('raise').on[0].startsWith('chip'));
  assert.ok(seen.get('raise').off.includes('Pass'), 'raise beat keeps Pass, dimmed');
  assert.deepEqual(seen.get('ogre').on, ['Add ogre']);
  assert.ok(seen.get('ogre').off.includes('Add castle') && seen.get('ogre').off.includes('Pass'));
  assert.deepEqual(seen.get('siege').on, ['Siege...']);
  assert.equal(seen.get('swing').on.length, 1, 'swing: only the across hop (dir 0)');
  assert.ok(seen.get('swing').shown.length >= 2, 'swing keeps its other directions, dimmed');
  assert.deepEqual(seen.get('castle').on, ['Add castle']);
  assert.ok(seen.get('castle').off.includes('Add ogre') && seen.get('castle').off.includes('Pass'));
});
