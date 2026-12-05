import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi, whoActs, createMatch } from '../scripts/core/matchController.ts';
import { Lesson, LESSON_DICE, LESSON_SEED, createLessonMatch, stepLessonRival } from '../scripts/core/runData.ts';
import { runConfig } from '../scripts/core/runData.ts';
import { createRng } from '../scripts/core/rng.ts';
import { netWorth } from '../scripts/core/rules.ts';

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
      // dropped
    } else if (lesson.allows(l, match.game)) out.push(l);
  }
  return out;
}

/** Drives like DcHud. rival: 'script' (stepRival) or 'ai' (stepAi always). Returns a log. */
function drive({ rival, rngSeed, freeAfter = true, maxSteps = 4000 }) {
  const match = createLessonMatch();
  match.skills = { ai1: 'weak', ai2: 'weak' };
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
  while (matchResult(match) === null && steps++ < maxSteps) {
    if (popups.length > 0) {
      logBeat(true);
      popups.shift();
      if (lesson.advanceOnPopup(popups.length > 0)) doneAt = match.step;
      continue;
    }
    const a = whoActs(match);
    if (a.human) {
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
  return { match, lesson, beats, stalls, doneAt, popups };
}

test('determinism: DcHud path equals node path (same config, seat, board, dice)', () => {
  const setup = runConfig(1, [], []);
  const a = createLessonMatch();
  const b = createMatch({ seed: LESSON_SEED, players: setup.players, personas: setup.personas, config: setup.config, diceQueue: LESSON_DICE });
  assert.deepEqual(a.game, b.game);
  assert.equal(a.humanSeat, 2);
  assert.equal(a.game.turn, 0);
  assert.equal(a.game.players.length, 3);
  assert.equal(a.game.players[0].persona, 'cautious');
  assert.equal(a.game.players[1].persona, 'cautious');
  assert.equal(a.game.players[2].persona, undefined);
  for (let i = 0; i < 5; i++) assert.deepEqual(createLessonMatch().game, a.game);
});

test('scripted rival: 40 continuations, beats in order, never a stall, ends in over, script end state', () => {
  for (let s = 1; s <= 40; s++) {
    const { match, lesson, beats, stalls, doneAt } = drive({ rival: 'script', rngSeed: 500 + s });
    assert.deepEqual(stalls, [], `seed ${s} stalled`);
    assert.ok(matchResult(match) !== null, `seed ${s} ended`);
    assert.ok(lesson.isDone);
    assert.deepEqual(beats.slice(0, 12), ['roll', 'bid', 'roll2', 'skip', 'roll2', 'skip', 'roll2', 'settled', 'ogre', 'siege', 'taken', 'toll'], `seed ${s}`);
    assert.ok(doneAt > 0);
  }
});

test('end-of-script state: complete set + ogre, one siege won and a set taken, ahead of both rivals', () => {
  const m = createLessonMatch();
  m.skills = { ai1: 'weak', ai2: 'weak' };
  const l = new Lesson(m.humanSeat);
  const popups = [];
  while (!l.isDone) {
    if (popups.length) { popups.shift(); l.advanceOnPopup(popups.length > 0); continue; }
    let ev;
    if (whoActs(m).human) {
      const legal = lessonLegal(l, humanOptions(m), m);
      assert.ok(legal.length > 0);
      const x = legal[0];
      ev = applyHuman(m, x.type === 'bribe' ? { type: 'bribe', amount: x.min } : x.type === 'siege' ? { type: 'siege', from: x.from, to: x.to } : x).events;
    } else ev = stepLessonRival(m, l);
    l.observe(ev.map((e) => e.event));
    for (const e of ev) { const p = popupFor(m, e); if (p) popups.push(p); }
  }
  const g = m.game, h = m.humanSeat;
  assert.ok(Object.entries(g.owners).filter(([, o]) => o === h).length >= 2, 'the player owns the bought set and the one taken by siege');
  assert.equal(g.owners.olive, h);
  assert.equal(g.owners.orange, h);
  assert.deepEqual(g.reinforced, [3]);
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
