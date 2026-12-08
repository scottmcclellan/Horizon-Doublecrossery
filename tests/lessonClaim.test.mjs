import test from 'node:test';
import assert from 'node:assert/strict';
import { applyHuman, humanOptions, matchResult, stepAi } from '../scripts/core/matchController.ts';
import { Lesson, LESSON_MAX_ROUNDS, createLessonMatch, stepLessonRival } from '../scripts/core/runData.ts';
import { createRng } from '../scripts/core/rng.ts';

// Board one's claim (owner decision 2026-12-07): the person wins by eliminating both scripted rivals, in round 6, whatever they do
// with the controls the lesson leaves free. Independent of lesson.test.mjs: every free decision is enumerated, not sampled.

const toI = (l) => (l.type === 'bribe' ? { type: 'bribe', amount: l.min } : l.type === 'siege' ? { type: 'siege', from: l.from, to: l.to } : l.type === 'thief' ? { type: 'thief', target: l.target } : l);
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
  m.skills = { ai1: 'weak', ai2: 'weak' };
  const l = new Lesson(m.humanSeat);
  const h = m.humanSeat;
  const out = { decisions: 0, bailouts: 0, humanOut: false, koRounds: {}, humanDoubles: 0, tough: 0 };
  let guard = 0;
  while (matchResult(m) === null && guard++ < 600) {
    const g = m.game;
    const round = g.round;
    let ev = stepLessonRival(m, l);
    if (ev === null) {
      if (g.turn !== h) ev = stepAi(m);
      else {
        const all = expand(humanOptions(m));
        let ex = all;
        if (gated && !l.isDone) { const f = all.filter((i) => l.allows(i, g)); if (f.length > 0) ex = f; }
        const forced = override ? override(g, all) : null;
        if (!forced) out.decisions += ex.length > 1 ? 1 : 0;
        const r = applyHuman(m, forced ?? ex[choose(ex)]);
        assert.ok(r.ok, r.reason);
        ev = r.events;
      }
    }
    for (const x of ev) {
      const e = x.event;
      if (x.kind === 'bailout') out.bailouts++;
      if (e.type === 'knocked_out') { out.koRounds[e.seat] = round; if (e.seat === h) out.humanOut = true; }
      if (e.type === 'doublecross' && e.seat === h) out.humanDoubles++;
      if (e.type === 'tough' && e.seat === h) out.tough++;
    }
    l.observe(ev.map((x) => x.event));
    l.advanceOnPopup(false);
  }
  assert.ok(guard < 600, 'the match ends');
  return { ...out, res: matchResult(m), round: m.game.round, game: m.game, h };
}

const wins = (r) => r.res !== null && r.res.humanWon === true && r.res.reason === 'knockout' && r.round === 6 && r.bailouts === 0 && !r.humanOut && r.humanDoubles === 0 && r.tough === 0;
const rngPick = (seed) => { const r = createRng(seed); return (ex) => Math.floor(r.next() * ex.length) % ex.length; };

test('every free decision the lesson leaves is enumerated (depth-first): the person wins by knockout in round 6 on every path', () => {
  const leaves = [];
  const dfs = (prefix) => {
    const widths = [];
    let pos = 0;
    const r = run((ex) => { widths.push(ex.length); const i = pos < prefix.length ? prefix[pos] : 0; pos++; return i; }, true);
    leaves.push({ prefix, r });
    for (let k = prefix.length; k < widths.length; k++) for (let c = 1; c < widths[k]; c++) { const p = prefix.slice(); while (p.length < k) p.push(0); p.push(c); dfs(p); }
  };
  dfs([]);
  assert.ok(leaves.length >= 2, 'the lesson leaves at least one real choice (buy or pass on the closing landing)');
  assert.ok(leaves.length < 500, 'a small tree');
  for (const { prefix, r } of leaves) assert.ok(wins(r), `path ${JSON.stringify(prefix)}: ${JSON.stringify({ res: r.res, round: r.round, bail: r.bailouts, out: r.humanOut })}`);
  console.log(`lesson claim: ${leaves.length} enumerated paths, latest rival knockout round ${Math.max(...leaves.flatMap(({ r }) => Object.values(r.koRounds)))}`);
});

test('300 random policies through the HUD gating: always a knockout win in round 6, never a bailout or a human knockout', () => {
  for (let i = 0; i < 300; i++) { const r = run(rngPick(9000 + i * 31), true); assert.ok(wins(r), `policy ${i}: ${JSON.stringify({ res: r.res, round: r.round })}`); }
});

test('the rivals are both out in round 6 on every path (latest round a rival survives: 5)', () => {
  const r = run(() => 0, true);
  assert.deepEqual(Object.keys(r.koRounds).sort(), ['0', '1']);
  assert.ok(Object.values(r.koRounds).every((rd) => rd === 6));
  assert.ok(r.round < LESSON_MAX_ROUNDS);
});

test('fail-soft: passing on the ogre (past the gate) keeps the person safe and winning, but the round cap decides, not a knockout', () => {
  const passOgre = (g, all) => (g.prompt && g.prompt.kind === 'reinforce' ? all.find((o) => o.type === 'pass') : null);
  const r = run(() => 0, true, passOgre);
  assert.equal(r.res.humanWon, true);
  assert.equal(r.res.reason, 'rounds', 'without the ogre the siege never happens and the rivals survive to the cap');
  assert.equal(r.round, LESSON_MAX_ROUNDS);
  assert.equal(r.humanOut, false);
  assert.equal(r.bailouts, 0);
  // a person who also plays randomly afterwards is no longer protected by the script: report, only require a legal end
  let lost = 0;
  for (let i = 0; i < 100; i++) { const x = run(rngPick(777 + i * 13), true, passOgre); assert.ok(x.res !== null); if (!x.res.humanWon) lost++; }
  console.log(`lesson fail-soft (ogre passed, then random play): person lost ${lost} of 100; the knockout win is not guaranteed on this path`);
});
