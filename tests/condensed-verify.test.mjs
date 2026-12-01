import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createGame, applyIntent, legalIntents } from '../scripts/core/rules.ts';
import { dealBoardChecked, dealStarterChecked } from '../scripts/core/deal.ts';
import { createRng } from '../scripts/core/rng.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

const mk = (n, humans = 0) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: i >= humans }));
const kinds = (spaces) => new Set(spaces.filter((c) => c.t !== 'prop').map((c) => c.t));
const wholeSets = (spaces) => {
  const n = {};
  for (const c of spaces) if (c.g) n[c.g] = (n[c.g] ?? 0) + 1;
  for (const g of Object.keys(n)) assert.equal(n[g], GAME_DATA.sets[g].size, `set ${g} whole`);
  return spaces.map((c) => c.t + (c.g ?? '') + c.k + (c.amt ?? '') + (c.dir ?? ''));
};

test('verify 1: sideCards none / list on 12, 16, 20 through both deal paths and createGame', () => {
  const all = [...new Set(GAME_DATA.sideDeck.map((c) => c.t))];
  for (const len of [12, 16, 20]) {
    for (let seed = 1; seed <= 100; seed++) {
      assert.equal(kinds(dealBoardChecked(createRng(seed), len, 'none').spaces).size, 0);
      assert.equal(kinds(dealStarterChecked(createRng(seed), len, 'none').spaces).size, 0);
      for (const list of [['swing'], ['thief', 'move'], all]) {
        for (const b of [false, true]) {
          const s = createGame({ seed, starterBoard: b, players: mk(2), config: { boardLen: len, sideCards: list } });
          assert.equal(s.spaces.length, len);
          for (const k of kinds(s.spaces)) assert.ok(list.includes(k), `${k} not in ${list}`);
          wholeSets(s.spaces);
        }
      }
    }
  }
  let swing = 0;
  for (let seed = 1; seed <= 100; seed++) {
    if (kinds(createGame({ seed, players: mk(2), config: { boardLen: 16, sideCards: ['swing'] } }).spaces).has('swing')) swing++;
    assert.equal(kinds(createGame({ seed, players: mk(2), config: { boardLen: 16, sideCards: [] } }).spaces).size, 0);
  }
  assert.ok(swing > 20, `swing dealt in ${swing}/100`);
});

test('verify 3: 12/16 spaces x 2/3 players, 300 seeds, no fallback (plain and starter, all and none)', () => {
  for (const len of [12, 16]) for (const n of [2, 3]) for (const sc of ['all', 'none']) {
    for (let seed = 1; seed <= 300; seed++) {
      for (const starterBoard of [false, true]) {
        const s = createGame({ seed, starterBoard, players: mk(n), config: { boardLen: len, sideCards: sc } });
        assert.equal(s.dealFallback, undefined, `${len}/${n}/${sc}/${seed}`);
        const keys = wholeSets(s.spaces);
        assert.equal(new Set(keys).size, len, 'no duplicate spaces');
      }
    }
  }
});

/** Two-seat game: the seat to move is the lone human; its roll lands on tile 2. */
function setup(config, build) {
  const s = createGame({ seed: 3, players: mk(2), diceQueue: [1, 2, 1, 2], config: { layaway: false, ...config } });
  const seat = s.turn;
  const other = 1 - seat;
  s.players.forEach((p) => { p.isAi = p.seat !== seat; });
  build(s, seat, other);
  return { s, seat, other };
}

test('verify 2: toll knockout with bailout pays the creditor only what the debtor had and does not charge them for the bailout', () => {
  const build = (s, seat, other) => {
    const g = s.spaces.find((c) => c.g).g;
    s.spaces[2] = { t: 'prop', g, k: 0 };
    s.owners[g] = other;
    s.phase = 'main';
    s.players[seat].coins = 1;
  };
  for (const bailout of [false, true]) {
    const { s, seat, other } = setup({ bailout }, build);
    const before = s.players.map((p) => p.coins);
    const r = applyIntent(s, seat, { type: 'roll' });
    assert.ok(r.ok);
    const toll = r.events.find((e) => e.type === 'toll_paid');
    assert.ok(toll, 'toll paid');
    assert.equal(toll.paid, 1);
    assert.equal(r.state.players[other].coins, before[other] + 1);
    if (bailout) {
      const b = r.events.find((e) => e.type === 'bailout');
      assert.ok(b && b.cause === 'toll' && b.creditor === other);
      assert.equal(r.state.players[seat].coins, s.config.start);
      assert.equal(r.state.players[seat].out, false);
    } else {
      assert.ok(r.events.some((e) => e.type === 'knocked_out'));
      assert.equal(r.state.players[seat].out, true);
      assert.equal(r.state.players[seat].coins, 0);
    }
  }
});

test('verify 2: an AI seat is never bailed out', () => {
  const build = (s, seat) => { s.spaces[2] = { t: 'tough', k: 0, amt: 99 }; s.players[seat].isAi = true; };
  const { s, seat } = setup({ bailout: true }, build);
  const r = applyIntent(s, seat, { type: 'roll' });
  assert.ok(r.events.some((e) => e.type === 'knocked_out' && e.seat === seat));
  assert.ok(!r.events.some((e) => e.type === 'bailout'));
  assert.equal(r.state.bailouts, undefined);
});

test('verify 2: random play never bails a seat twice or an AI seat', () => {
  let bailEvents = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const players = [{ id: 'a', name: 'A', isAi: false }, { id: 'b', name: 'B', isAi: true }, { id: 'c', name: 'C', isAi: false }];
    let st = createGame({ seed, players, config: { bailout: true, start: 6 } });
    const seen = [];
    for (let i = 0; i < 400 && st.winner === null && st.endReason === null; i++) {
      const li = legalIntents(st, st.turn);
      if (!li.length) break;
      const pick = li[(seed + i) % li.length];
      const it = pick.type === 'bribe' ? { type: 'bribe', amount: pick.min } : pick;
      const r = applyIntent(st, st.turn, it);
      assert.ok(r.ok);
      for (const e of r.events) if (e.type === 'bailout') {
        assert.ok(!seen.includes(e.seat), 'bailed twice');
        assert.equal(r.state.players[e.seat].isAi, false);
        seen.push(e.seat);
        bailEvents++;
      }
      st = r.state;
    }
    assert.deepEqual([...(st.bailouts ?? [])].sort(), [...seen].sort());
  }
  assert.ok(bailEvents > 0, 'random play exercised the bailout at least once');
});

const headCore = process.env.DC_HEAD_CORE;
test('verify 4: default-config games and turn sequences are identical to HEAD (set DC_HEAD_CORE to HEAD scripts/core)', { skip: headCore ? false : 'DC_HEAD_CORE not set' }, async () => {
  const H = await import(pathToFileURL(headCore + '/rules.ts').href);
  let compared = 0;
  for (const n of [2, 3, 4, 6]) for (const starterBoard of [false, true]) for (const seed of [1, 7, 42, 204, 999]) {
    for (const config of [undefined, { castles: true, swingAcross: true, suddenDeath: true }]) {
      const o = { seed, starterBoard, players: mk(n, 1), config };
      let a = createGame(o), b = H.createGame(o);
      assert.equal(JSON.stringify(a), JSON.stringify(b));
      for (let i = 0; i < 60 && a.winner === null; i++) {
        const li = legalIntents(a, a.turn);
        assert.equal(JSON.stringify(li), JSON.stringify(H.legalIntents(b, b.turn)));
        if (!li.length) break;
        const pick = li[(seed + i * 7) % li.length];
        const it = pick.type === 'bribe' ? { type: 'bribe', amount: pick.min } : pick;
        const ra = applyIntent(a, a.turn, it), rb = H.applyIntent(b, b.turn, it);
        assert.equal(JSON.stringify(ra), JSON.stringify(rb));
        a = ra.state; b = rb.state;
        compared++;
      }
    }
  }
  assert.ok(compared > 1000, `compared ${compared} steps`);
});
