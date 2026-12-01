import test from 'node:test';
import assert from 'node:assert/strict';
import { stepSpaces, hopsFor, planHops, moveTiming, MoveAnimator, viewWithPawnAt, MOVE_STEP_SECONDS } from '../scripts/core/moveSteps.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { createMatch, whoActs, applyHuman, humanOptions, stepAi } from '../scripts/core/matchController.ts';

test('stepSpaces: zero, one and max step counts', () => {
  assert.deepEqual(stepSpaces(3, 0, 12), []);
  assert.deepEqual(stepSpaces(3, 1, 12), [4]);
  assert.deepEqual(stepSpaces(0, 12, 12), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 0]);
  assert.equal(stepSpaces(0, 12, 12).length, 12); // two dice max is 12
});

test('stepSpaces: wraps at 12, 16 and 20 spaces, including the turn and the start', () => {
  for (const L of [12, 16, 20]) {
    assert.deepEqual(stepSpaces(L - 2, 5, L), [L - 1, 0, 1, 2, 3]);
    assert.deepEqual(stepSpaces(L - 1, 1, L), [0]);
    const half = L / 2;
    assert.deepEqual(stepSpaces(half - 2, 4, L), [half - 1, half, half + 1, half + 2]); // over the turn at the top
    const p = stepSpaces(5 % L, 12, L);
    assert.equal(p.length, 12);
    assert.ok(p.every((s) => s >= 0 && s < L));
    for (let i = 1; i < p.length; i++) assert.equal(p[i], (p[i - 1] + 1) % L);
  }
});

test('stepSpaces: off the board (-1) enters on space 0; bad input gives nothing', () => {
  assert.deepEqual(stepSpaces(-1, 3, 12), [0, 1, 2]);
  assert.deepEqual(stepSpaces(2, -4, 12), []);
  assert.deepEqual(stepSpaces(2, 3, 0), []);
});

test('hopsFor / planHops: use the event path, else walk forward', () => {
  assert.deepEqual(hopsFor({ seat: 1, from: 10, to: 1, path: [11, 0, 1] }, 12), [
    { seat: 1, space: 11 },
    { seat: 1, space: 0 },
    { seat: 1, space: 1 },
  ]);
  assert.deepEqual(hopsFor({ seat: 0, from: 18, to: 2, path: [] }, 20).map((h) => h.space), [19, 0, 1, 2]);
  assert.deepEqual(hopsFor({ seat: 0, from: 4, to: 4, path: [] }, 20).map((h) => h.space), [4]);
  assert.deepEqual(hopsFor({ seat: 0, from: 4, to: 99, path: [99] }, 20), []); // out of range is dropped
  assert.equal(planHops([{ seat: 0, from: 0, to: 2, path: [1, 2] }, { seat: 0, from: 2, to: 5, path: [5] }], 12).length, 3);
});

test('moveTiming: Fast = web normal speed, Normal = x1.7', () => {
  const f = moveTiming(false);
  assert.equal(f.step, 0.15);
  assert.equal(f.lead, 0.25);
  assert.equal(f.tail, 0.325);
  const n = moveTiming(true);
  assert.ok(Math.abs(n.step - 0.255) < 1e-9);
  assert.ok(Math.abs(n.lead - 0.425) < 1e-9);
});

test('MoveAnimator: lead, one hop per step, tail, done; no hop is ever skipped', () => {
  const hops = [3, 4, 5].map((space) => ({ seat: 0, space }));
  const a = new MoveAnimator(hops, 0.15, 0.25, 0.3);
  assert.equal(a.shown, 0);
  assert.equal(a.current, null);
  const seen = [];
  let guard = 0;
  while (!a.done && guard++ < 1000) {
    a.advance(5); // a huge frame: still at most one step of time
    seen.push(a.shown);
  }
  assert.ok(a.done);
  // shown only ever rises by at most 1 per advance, and passes through every hop
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i] - seen[i - 1] <= 1);
  assert.ok(seen.includes(1) && seen.includes(2) && seen.includes(3));
  assert.deepEqual(a.current, hops[2]);
});

test('MoveAnimator: hop timing in small frames, zero hops, finish()', () => {
  const a = new MoveAnimator([{ seat: 2, space: 7 }, { seat: 2, space: 8 }], 0.15, 0.25, 0.3);
  let t = 0;
  let firstHopAt = -1;
  let secondHopAt = -1;
  while (!a.done) {
    a.advance(0.01);
    t += 0.01;
    if (a.shown === 1 && firstHopAt < 0) firstHopAt = t;
    if (a.shown === 2 && secondHopAt < 0) secondHopAt = t;
  }
  assert.ok(Math.abs(firstHopAt - 0.25) < 0.03);
  assert.ok(Math.abs(secondHopAt - 0.4) < 0.03);
  assert.ok(Math.abs(t - (0.25 + 0.3 + 0.3)) < 0.03);

  const empty = new MoveAnimator([], 0.15, 0, 0);
  assert.equal(empty.shown, 0);
  assert.ok(empty.done);

  const b = new MoveAnimator([{ seat: 0, space: 1 }, { seat: 0, space: 2 }], MOVE_STEP_SECONDS, 0.25, 0.3);
  assert.equal(b.done, false);
  b.finish();
  assert.ok(b.done);
  assert.equal(b.shown, 2);
  assert.equal(b.advance(1), false);
});

test('viewWithPawnAt: moves one pawn on a copy and leaves the source view alone', () => {
  const match = createMatch({ seed: 7, players: 3 });
  const view = buildMatchView(match.game, match.humanSeat);
  const snapshot = JSON.stringify(view);
  const seat = 1;
  const v2 = viewWithPawnAt(view, seat, 5);
  assert.equal(JSON.stringify(view), snapshot);
  const where = v2.spaces.filter((sp) => sp.pawns.some((p) => p.seat === seat)).map((sp) => sp.index);
  assert.deepEqual(where, [5]);
  assert.ok(!v2.waitingSeats.includes(seat));
  // other seats untouched
  for (const sp of view.spaces) {
    const same = v2.spaces[sp.index].pawns.filter((p) => p.seat !== seat);
    assert.deepEqual(same, sp.pawns.filter((p) => p.seat !== seat));
  }
  const v3 = viewWithPawnAt(v2, seat, 6);
  assert.deepEqual(v3.spaces.filter((sp) => sp.pawns.some((p) => p.seat === seat)).map((sp) => sp.index), [6]);
});

test('real matches: every moved event replays as consecutive hops ending on the landing space (12, 16, 20)', () => {
  for (const boardLen of [12, 16, 20]) {
    const match = createMatch({ seed: 11 + boardLen, players: 3, personas: [undefined, 'balanced', 'balanced'], config: { boardLen } });
    let moves = 0;
    let wraps = 0;
    for (let i = 0; i < 600 && match.game.step !== 'over'; i++) {
      const a = whoActs(match);
      if (!a) break;
      let events;
      if (a.human) {
        const opts = humanOptions(match);
        const pick = opts.find((o) => o.type === 'roll') ?? opts[0];
        const r = applyHuman(match, pick.type === 'bribe' ? { type: 'bribe', amount: pick.min ?? 0 } : pick);
        if (!r.ok) break;
        events = r.events;
      } else events = stepAi(match);
      const recs = events.filter((m) => m.event.type === 'moved').map((m) => m.event);
      for (const e of recs) {
        const hops = hopsFor(e, boardLen);
        assert.equal(hops.length, e.path.length);
        assert.equal(hops[hops.length - 1].space, e.to);
        if (e.via === 'roll') {
          assert.deepEqual(hops.map((h) => h.space), stepSpaces(e.from, e.path.length, boardLen));
          if (hops.some((h, k) => k > 0 && h.space < hops[k - 1].space)) wraps++;
        }
        moves++;
      }
      match.pending.length = 0;
    }
    assert.ok(moves > 5, `board ${boardLen}: moves=${moves}`);
    assert.ok(wraps > 0, `board ${boardLen}: no wrap-around seen`);
  }
});
