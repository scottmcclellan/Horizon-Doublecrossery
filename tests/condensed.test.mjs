import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyIntent, legalIntents } from '../scripts/core/rules.ts';
import { dealBoardChecked } from '../scripts/core/deal.ts';
import { createRng } from '../scripts/core/rng.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

const mk = (n, humans = 0) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: i >= humans }));
const sideKinds = (state) => new Set(state.spaces.filter((c) => c.t !== 'prop').map((c) => c.t));
const checkBoard = (spaces, len) => {
  assert.equal(spaces.length, len);
  const counts = {};
  for (const c of spaces) if (c.g) counts[c.g] = (counts[c.g] ?? 0) + 1;
  for (const g of Object.keys(counts)) assert.equal(counts[g], GAME_DATA.sets[g].size, `set ${g} is whole`);
  assert.ok(spaces.filter((c) => c.t !== 'prop').length <= GAME_DATA.sideCardCap);
};

for (const len of [12, 16, 20]) {
  test(`sideCards 'none' deals only set tiles on ${len} spaces`, () => {
    for (let seed = 1; seed <= 50; seed++) {
      for (const starterBoard of [false, true]) {
        const s = createGame({ seed, starterBoard, players: mk(2), config: { boardLen: len, sideCards: 'none' } });
        checkBoard(s.spaces, len);
        assert.equal(sideKinds(s).size, 0);
        assert.equal(s.dealFallback, undefined);
      }
    }
  });
  test(`sideCards list keeps only the listed kinds on ${len} spaces`, () => {
    const allowed = ['lucky', 'tough'];
    let seen = 0;
    for (let seed = 1; seed <= 50; seed++) {
      const s = createGame({ seed, players: mk(3), config: { boardLen: len, sideCards: allowed } });
      checkBoard(s.spaces, len);
      for (const k of sideKinds(s)) assert.ok(allowed.includes(k), `unexpected ${k}`);
      seen += sideKinds(s).size;
    }
    assert.ok(seen > 0, 'some side cards were dealt');
  });
}

test('sideCards "all" and absent give the same board', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const a = createGame({ seed, players: mk(3) });
    const b = createGame({ seed, players: mk(3), config: { sideCards: 'all' } });
    assert.deepEqual(a.spaces, b.spaces);
    assert.deepEqual(a.players, b.players);
  }
});

for (const len of [12, 16]) for (const n of [2, 3]) {
  test(`${len} spaces, ${n} players: 250 seeds deal without the fallback`, () => {
    for (let seed = 1; seed <= 250; seed++) {
      const s = createGame({ seed, players: mk(n), config: { boardLen: len } });
      assert.equal(s.dealFallback, undefined, `seed ${seed} fell back`);
      checkBoard(s.spaces, len);
      assert.equal(dealBoardChecked(createRng(seed), len).fallback, false);
    }
  });
}

/** A two-seat game where the seat to move is the human and its next roll lands on a heavy trap. */
function trapGame(config) {
  const s = createGame({ seed: 3, players: mk(2), diceQueue: [1, 2, 1, 2], config: { layaway: false, ...config } });
  const seat = s.turn;
  s.players.forEach((p) => { p.isAi = p.seat !== seat; });
  s.spaces[2] = { t: 'tough', k: 0, amt: 99 };
  return { s, seat };
}

test('bailout: the first knockout restores the human once, the second goes through', () => {
  const { s, seat } = trapGame({ bailout: true });
  const r1 = applyIntent(s, seat, { type: 'roll' });
  assert.ok(r1.ok);
  const bail = r1.events.find((e) => e.type === 'bailout');
  assert.ok(bail, 'bailout event');
  assert.equal(bail.seat, seat);
  assert.equal(bail.owed, 99);
  assert.equal(bail.coins, s.config.start);
  assert.ok(!r1.events.some((e) => e.type === 'knocked_out'));
  assert.equal(r1.state.players[seat].out, false);
  assert.equal(r1.state.players[seat].coins, s.config.start);
  assert.deepEqual(r1.state.bailouts, [seat]);
  // Second trap for the same seat.
  const t = r1.state;
  t.turn = seat; t.step = 'await_action'; t.prompt = null; t.players[seat].pos = -1; t.diceQueue = [1, 2];
  const r2 = applyIntent(t, seat, { type: 'roll' });
  assert.ok(r2.ok);
  assert.ok(r2.events.some((e) => e.type === 'knocked_out' && e.seat === seat));
  assert.ok(!r2.events.some((e) => e.type === 'bailout'));
  assert.equal(r2.state.players[seat].out, true);
});

test('bailout: custom coins, seat limit, AI seats get none', () => {
  const a = trapGame({ bailout: true, bailoutCoins: 5 });
  assert.equal(applyIntent(a.s, a.seat, { type: 'roll' }).state.players[a.seat].coins, 5);
  const b = trapGame({ bailout: true });
  b.s.config.bailoutSeat = b.seat === 1 ? 0 : 1;
  assert.equal(applyIntent(b.s, b.seat, { type: 'roll' }).state.players[b.seat].out, true);
  const c = trapGame({ bailout: true });
  c.s.players[c.seat].isAi = true;
  assert.equal(applyIntent(c.s, c.seat, { type: 'roll' }).state.players[c.seat].out, true);
});

test('bailout off (absent or false): the knockout is unchanged', () => {
  for (const config of [undefined, { bailout: false }]) {
    const { s, seat } = trapGame(config);
    const r = applyIntent(s, seat, { type: 'roll' });
    assert.ok(r.events.some((e) => e.type === 'knocked_out' && e.seat === seat));
    assert.ok(!r.events.some((e) => e.type === 'bailout'));
    assert.equal(r.state.bailouts, undefined);
    assert.equal(r.state.players[seat].out, true);
  }
});

test('default config: boards and first turns match the pre-change engine (fixed seeds)', () => {
  // Captured from the unmodified engine before the condensed-board change.
  const EXPECT = {
    7: {
      spaces: 'propgreen0|propgreen1|propgreen2|thief0|lucky1|propolive0|propolive1|propolive2|move0|tough0|swing1|propmaroon0|propmaroon1|propyellow0|propyellow1|propyellow2|proporange0|proporange1|proporange2|props10',
      sig: ['0bribe14:5,14:-1', '1bribe12:5,14:-1', '0bribe12:5,13:9', '0bribe12:14,13:9', '1bribe9:14,13:9', '1bribe9:14,13:19', '0bribe9:14,13:19', '1bribe9:5,13:19', '1bribe9:5,13:2', '0main9:5,13:2'],
    },
    42: {
      spaces: 'proplblue0|proplblue1|proplblue2|propsand0|propsand1|propsand2|proppurple0|proppurple1|proppurple2|propgray0|propgray1|lucky2|lucky0|tough0|proporange0|proporange1|proporange2|propbrown0|propbrown1|props10',
      sig: ['0bribe14:4,14:-1,14:-1', '1bribe12:4,14:-1,14:-1', '1bribe12:4,14:7,14:-1', '2bribe12:4,14:7,14:-1', '2bribe12:4,14:7,14:7', '0bribe12:4,14:7,12:7', '0bribe12:9,14:7,12:7', '1bribe8:9,14:7,12:7', '1bribe8:9,14:9,12:7', '2bribe8:9,14:9,12:7'],
    },
  };
  for (const [seed, n, starterBoard] of [[7, 2, false], [42, 3, true]]) {
    let st = createGame({ seed, starterBoard, players: mk(n, 1) });
    assert.equal(st.spaces.map((c) => c.t + (c.g || '') + c.k).join('|'), EXPECT[seed].spaces);
    assert.equal(st.dealFallback, undefined);
    assert.equal(st.bailouts, undefined);
    const sig = [];
    for (let i = 0; i < 10; i++) {
      const li = legalIntents(st, st.turn);
      let it = li[i % 3 === 0 ? li.length - 1 : 0];
      if (it.type === 'bribe') it = { type: 'bribe', amount: it.min };
      const r = applyIntent(st, st.turn, it);
      assert.ok(r.ok);
      st = r.state;
      sig.push(st.turn + st.phase + st.players.map((p) => p.coins + ':' + p.pos).join(','));
    }
    assert.deepEqual(sig, EXPECT[seed].sig);
  }
});
