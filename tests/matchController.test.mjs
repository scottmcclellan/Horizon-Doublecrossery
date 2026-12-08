import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createMatch, whoActs, humanOptions, applyHuman, stepAi, matchResult, drainEvents, saveMatch, loadMatch, LIVE_MATCH_CONFIG, CASTLE_PASS_INCOME,
} from '../scripts/core/matchController.ts';
import { chooseIntent, playBotGame } from '../scripts/core/ai.ts';
import { createRng } from '../scripts/core/rng.ts';

const J = JSON.stringify;
const SEEDS = [1, 2, 3, 4];
const COUNTS = [2, 3, 4];
const CAP = 20000;
const PERSONAS = ['balanced', 'bold', 'warlord', 'careful'];

function personasFor(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(PERSONAS[i % PERSONAS.length]);
  return out;
}

/** Human decision via the bot policy, advancing the match's own bot rng stream for the human seat. */
function humanBotIntent(m) {
  const seat = m.humanSeat;
  const rng = createRng(0);
  rng.setState(m.botRng[seat]);
  const intent = chooseIntent(m.game, seat, m.game.players[seat].persona ?? 'balanced', rng);
  m.botRng[seat] = rng.getState();
  return intent;
}

function runToEnd(m) {
  let k = 0;
  while (whoActs(m)) {
    if (++k > CAP) assert.fail('game did not end');
    if (whoActs(m).human) {
      const r = applyHuman(m, humanBotIntent(m));
      assert.ok(r.ok, r.reason);
    } else stepAi(m);
  }
  return k;
}

const norm = (g) => {
  const c = JSON.parse(J(g));
  for (const p of c.players) { delete p.id; delete p.name; delete p.isAi; }
  return c;
};

test('createMatch: 2-4 players, human seat resolved by id, bad args throw', () => {
  for (const n of COUNTS) {
    for (const seed of SEEDS) {
      for (let hi = 0; hi < n; hi++) {
        const m = createMatch({ seed, players: n, humanIndex: hi });
        assert.equal(m.game.players.length, n);
        assert.equal(m.botRng.length, n);
        assert.equal(m.game.players[m.humanSeat].id, 'human');
        assert.equal(m.game.players.filter((p) => !p.isAi).length, 1);
        assert.equal(m.step, 0);
        assert.deepEqual(m.pending, []);
        assert.equal(matchResult(m), null);
      }
    }
  }
  assert.throws(() => createMatch({ seed: 1, players: 1 }));
  assert.throws(() => createMatch({ seed: 1, players: 5 }));
  assert.throws(() => createMatch({ seed: 1, players: 3, humanIndex: 3 }));
});

test('whoActs agrees with game.turn; humanOptions empty off the human turn; stepAi no-op on human turn', () => {
  for (const n of COUNTS) {
    for (const seed of SEEDS) {
      const m = createMatch({ seed, players: n, humanIndex: seed % n });
      let k = 0;
      while (whoActs(m) && k++ < CAP) {
        const a = whoActs(m);
        assert.equal(a.seat, m.game.turn);
        assert.equal(a.human, a.seat === m.humanSeat);
        if (a.human) {
          assert.ok(humanOptions(m).length > 0);
          const snap = J(saveMatch(m));
          assert.deepEqual(stepAi(m), []);
          assert.equal(J(saveMatch(m)), snap, 'stepAi mutated on human turn');
          assert.ok(applyHuman(m, humanBotIntent(m)).ok);
        } else {
          assert.deepEqual(humanOptions(m), []);
          stepAi(m);
        }
      }
      assert.equal(whoActs(m), null);
      assert.deepEqual(humanOptions(m), []);
    }
  }
});

test('applyHuman rejects illegal intents and leaves the match unchanged', () => {
  const m = createMatch({ seed: 3, players: 3, humanIndex: 0 });
  const bad = [
    { type: 'nonsense' }, null, undefined, 5, { type: 'bribe', amount: -1 },
    { type: 'bribe', amount: 1e9 }, { type: 'siege', from: 99, to: 98 }, { type: 'thief', target: 99 },
  ];
  let human = 0;
  for (let k = 0; k < 400 && whoActs(m); k++) {
    if (!whoActs(m).human) { stepAi(m); continue; }
    human++;
    const legal = humanOptions(m);
    const snap = J(saveMatch(m));
    for (const b of bad) {
      if (b && b.type && legal.some((l) => l.type === b.type)) continue; // may be legal here
      const r = applyHuman(m, b);
      assert.equal(r.ok, false, J(b));
      assert.equal(typeof r.reason, 'string');
      assert.equal(J(saveMatch(m)), snap);
    }
    const bribe = legal.find((l) => l.type === 'bribe');
    if (bribe) {
      for (const amt of [bribe.min - 1, bribe.max + 1, bribe.min + 0.5]) {
        assert.equal(applyHuman(m, { type: 'bribe', amount: amt }).ok, false, `bribe ${amt}`);
        assert.equal(J(saveMatch(m)), snap);
      }
    }
    assert.ok(applyHuman(m, humanBotIntent(m)).ok);
  }
  assert.ok(human > 10);

  // off the human's turn even a plausible intent is rejected
  const m2 = createMatch({ seed: 3, players: 3, humanIndex: 0 });
  while (whoActs(m2).human) applyHuman(m2, humanBotIntent(m2));
  const snap2 = J(saveMatch(m2));
  const r2 = applyHuman(m2, { type: 'roll' });
  assert.equal(r2.ok, false);
  assert.equal(J(saveMatch(m2)), snap2);
});

test('applyHuman accepts bribes at both ends of the legal range', () => {
  let checked = 0;
  for (const seed of SEEDS) {
    const m = createMatch({ seed, players: 2, humanIndex: 0 });
    let k = 0;
    while (whoActs(m) && k++ < CAP) {
      if (!whoActs(m).human) { stepAi(m); continue; }
      const b = humanOptions(m).find((o) => o.type === 'bribe');
      if (b) {
        for (const amt of new Set([b.min, b.max])) {
          const c = loadMatch(JSON.parse(J(saveMatch(m))));
          assert.ok(applyHuman(c, { type: 'bribe', amount: amt }).ok, `bribe ${amt}`);
          checked++;
        }
      }
      assert.ok(applyHuman(m, humanBotIntent(m)).ok);
    }
  }
  assert.ok(checked > 0, 'no bribe prompt reached');
});

test('human driven by chooseIntent + bot rng reproduces playBotGame final state (12 games)', () => {
  let checked = 0;
  for (const n of COUNTS) {
    for (const seed of SEEDS) {
      const personas = personasFor(n);
      const ref = playBotGame({ seed, personas, config: LIVE_MATCH_CONFIG });
      const m = createMatch({ seed, players: n, humanIndex: seed % n, personas });
      const steps = runToEnd(m);
      assert.equal(steps, ref.steps, `n=${n} seed=${seed}`);
      assert.equal(m.step, ref.steps);
      assert.deepStrictEqual(norm(m.game), norm(ref.state), `n=${n} seed=${seed}`);
      checked++;
    }
  }
  assert.equal(checked, 12);
});

test('every game ends and matchResult agrees with the state; stepAi/applyHuman inert at end', () => {
  for (const n of COUNTS) {
    for (const seed of SEEDS) {
      const m = createMatch({ seed: seed + 100, players: n, humanIndex: 0 });
      assert.equal(matchResult(m), null);
      runToEnd(m);
      const g = m.game;
      assert.equal(g.step, 'over');
      const r = matchResult(m);
      assert.ok(r);
      assert.equal(r.winner, g.winner);
      assert.equal(r.reason, g.endReason);
      assert.equal(r.humanWon, g.winner !== null && g.winner === m.humanSeat);
      assert.equal(whoActs(m), null);
      const snap = J(saveMatch(m));
      assert.deepEqual(stepAi(m), []);
      assert.equal(applyHuman(m, { type: 'roll' }).ok, false);
      assert.equal(J(saveMatch(m)), snap);
    }
  }
});

test('saveMatch/loadMatch mid-game: JSON round trip gives identical continuation (incl. scripted dice)', () => {
  for (const scripted of [false, true]) {
    for (const n of COUNTS) {
      for (const seed of SEEDS) {
        const diceQueue = scripted ? [3, 4, 2, 6, 1, 5, 4, 4, 3, 2, 6, 5] : undefined;
        const a = createMatch({ seed, players: n, humanIndex: 0, diceQueue });
        const cut = 15 + seed * 9;
        for (let k = 0; whoActs(a) && k < cut; k++) {
          if (whoActs(a).human) assert.ok(applyHuman(a, humanBotIntent(a)).ok);
          else stepAi(a);
        }
        const saved = J(saveMatch(a));
        const b = loadMatch(JSON.parse(saved));
        assert.equal(J(saveMatch(b)), saved, 'save of loaded differs');
        assert.deepStrictEqual(b.game, a.game);
        runToEnd(a);
        runToEnd(b);
        assert.equal(J(saveMatch(a)), J(saveMatch(b)), `continuation diverged scripted=${scripted} n=${n} seed=${seed}`);
        assert.equal(a.step, b.step);
      }
    }
  }
  assert.throws(() => loadMatch({ formatVersion: 2 }));
  assert.throws(() => loadMatch(null));
});

test('scripted diceQueue turns on config.scripted and survives save/load', () => {
  const m = createMatch({ seed: 9, players: 2, humanIndex: 0, diceQueue: [3, 3, 3, 3, 3, 3] });
  assert.equal(m.game.config.scripted, true);
  const l = loadMatch(JSON.parse(J(saveMatch(m))));
  assert.equal(l.game.config.scripted, true);
  assert.deepStrictEqual(l.game, m.game);
});

test('involvesHuman: true iff the human seat is in a seat-bearing field of the event (game_over always true)', () => {
  const expected = (H, e) => {
    switch (e.type) {
      case 'toll_paid': case 'grace': return e.seat === H || e.owner === H;
      case 'bribe_raised': return e.seat === H || e.previous === H;
      case 'thief': return e.seat === H || e.target === H;
      case 'tribute': return e.seat === H || e.payers.some((p) => p.seat === H);
      case 'siege': return e.seat === H || e.defender === H;
      case 'knocked_out': return e.seat === H || e.creditor === H;
      case 'turn_ended': return e.seat === H || e.next === H;
      case 'phase_ended': return e.settled.some((x) => x.who === H);
      case 'game_over': return true;
      default: return e.seat === H;
    }
  };
  let total = 0, yes = 0, no = 0;
  const kinds = new Set();
  for (const n of COUNTS) {
    for (const seed of SEEDS) {
      const m = createMatch({ seed, players: n, humanIndex: seed % n });
      const all = [];
      for (let k = 0; whoActs(m) && k < CAP; k++) {
        const before = m.step;
        const evs = whoActs(m).human ? applyHuman(m, humanBotIntent(m)).events : stepAi(m);
        for (const ev of evs) {
          assert.equal(ev.kind, ev.event.type);
          assert.equal(ev.step, before + 1);
          assert.equal(typeof ev.involvesHuman, 'boolean');
          assert.equal(ev.involvesHuman, expected(m.humanSeat, ev.event), `${ev.kind} n=${n} seed=${seed}: ${J(ev.event)}`);
          total++; kinds.add(ev.kind);
          if (ev.involvesHuman) yes++; else no++;
        }
        all.push(...evs);
      }
      assert.deepStrictEqual(drainEvents(m), all);
      assert.deepEqual(drainEvents(m), []);
    }
  }
  assert.ok(total > 100 && yes > 0 && no > 0, `events=${total} yes=${yes} no=${no}`);
  assert.ok(kinds.has('game_over'));
});

test('createMatch defaults to the live rules; an explicit opts.config overrides them', () => {
  const m = createMatch({ seed: 1, players: 3 });
  assert.equal(m.game.config.castles, true);
  assert.equal(m.game.config.swingAcross, true);
  assert.equal(m.game.config.suddenDeath, false, 'sudden death is removed from this version');
  assert.equal(m.game.config.castlePassIncome, 1);
  const o = createMatch({ seed: 1, players: 3, config: { castles: false } });
  assert.equal(o.game.config.castles, false);
  assert.equal(o.game.config.swingAcross, true);
  assert.equal(o.game.config.suddenDeath, false);
  assert.equal(o.game.config.castlePassIncome, 1, 'an override of another field keeps the castle income');
  const p = createMatch({ seed: 1, players: 3, config: { castlePassIncome: 0 } });
  assert.equal(p.game.config.castlePassIncome, 0, 'the income can be turned off by an override');
});

test('LIVE_MATCH_CONFIG pins the live rule set (the web rules know nothing of castlePassIncome, so web parity runs on its own config)', () => {
  assert.deepEqual({ ...LIVE_MATCH_CONFIG }, { castles: true, swingAcross: true, suddenDeath: false, castlePassIncome: CASTLE_PASS_INCOME });
  assert.equal(CASTLE_PASS_INCOME, 1);
});
