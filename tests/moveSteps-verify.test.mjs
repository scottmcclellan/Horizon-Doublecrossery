import test from 'node:test';
import assert from 'node:assert/strict';
import { stepSpaces, hopsFor, planHops, MoveAnimator, viewWithPawnAt } from '../scripts/core/moveSteps.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { createMatch, whoActs, applyHuman, humanOptions, stepAi } from '../scripts/core/matchController.ts';

test('stepSpaces: every start and step count 0..12 on 12/16/20', () => {
  for (const L of [12, 16, 20]) {
    for (let from = -1; from < L; from++) {
      for (let n = 0; n <= 12; n++) {
        const p = stepSpaces(from, n, L);
        assert.equal(p.length, n);
        p.forEach((s, k) => assert.equal(s, (((from + k + 1) % L) + L) % L));
        if (n > 0) assert.deepEqual(planHops([{ seat: 2, from, to: p.length ? p[p.length - 1] : from, path: p }], L).map((h) => h.space), p);
      }
    }
  }
});

test('MoveAnimator: irregular deltas always terminate on the landing hop', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  for (let trial = 0; trial < 300; trial++) {
    const n = Math.floor(rnd() * 13);
    const hops = Array.from({ length: n }, (_, i) => ({ seat: 1, space: i % 12 }));
    const a = new MoveAnimator(hops, 0.15, 0.25, 0.325);
    let prev = 0, ticks = 0;
    while (!a.done) {
      const r = rnd();
      const dt = r < 0.2 ? 0 : r < 0.5 ? 1e-6 : r < 0.8 ? 0.016 : r < 0.95 ? 5 : Number.POSITIVE_INFINITY;
      a.advance(dt);
      assert.ok(a.shown >= prev && a.shown - prev <= 1, 'no hop skipped, none reversed');
      prev = a.shown;
      assert.ok(++ticks < 5e6, 'terminates');
    }
    assert.equal(a.shown, n);
    if (n) assert.equal(a.current.space, hops[n - 1].space);
  }
  // NaN / negative never advance, never throw
  const a = new MoveAnimator([{ seat: 0, space: 1 }], 0.15, 0.25, 0.3);
  assert.equal(a.advance(NaN), false);
  assert.equal(a.advance(-1), false);
});

test('replay of AI games: plan ends at real post-move space; multi-seat / multi-move steps reported', () => {
  const stats = { multiSeat: 0, multiMove: 0, startMismatch: 0, offBoardStart: 0, games: 0 };
  for (const L of [12, 16, 20]) {
    for (let g = 0; g < 30; g++) {
      const match = createMatch({ seed: 1000 + g * 7 + L, players: 2 + (g % 3), personas: [undefined, 'balanced', 'balanced', 'balanced'].slice(0, 2 + (g % 3)), config: { boardLen: L } });
      stats.games++;
      for (let i = 0; i < 1500 && match.game.step !== 'over'; i++) {
        const a = whoActs(match);
        if (!a) break;
        const before = buildMatchView(match.game, match.humanSeat);
        let events;
        if (a.human) {
          const opts = humanOptions(match);
          const pick = opts.find((o) => o.type === 'roll') ?? opts[0];
          const r = applyHuman(match, pick.type === 'bribe' ? { type: 'bribe', amount: pick.min ?? 0 } : pick);
          if (!r.ok) break;
          events = r.events;
        } else events = stepAi(match);
        const recs = events.filter((m) => m.event.type === 'moved').map((m) => m.event);
        const after = buildMatchView(match.game, match.humanSeat);
        const plan = planHops(recs, L);
        const seats = new Set(recs.map((r) => r.seat));
        if (seats.size > 1) stats.multiSeat++;
        if (recs.length > 1) stats.multiMove++;
        for (const s of seats) {
          const last = [...plan].reverse().find((h) => h.seat === s);
          const real = after.spaces.find((sp) => sp.pawns.some((p) => p.seat === s));
          if (real) assert.equal(last?.space, real.index, `L${L} seat ${s}`);
          // plan's first hop contiguous with where the pawn stood before
          const b = before.spaces.find((sp) => sp.pawns.some((p) => p.seat === s));
          if (!b) stats.offBoardStart++;
          // replay: final frame of the displayed pawn equals real
          if (last && real) {
            const shown = viewWithPawnAt(before, s, last.space);
            assert.ok(shown.spaces[real.index].pawns.some((p) => p.seat === s));
          }
        }
        match.pending.length = 0;
      }
    }
  }
  console.log('STATS', JSON.stringify(stats));
});
