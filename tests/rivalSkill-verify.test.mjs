import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { applyIntent, createGame, createRng } from '../scripts/core/rules.ts';

const PERSONAS = ['balanced', 'bold', 'cautious', 'balanced'];
const LIVE = { castles: true, swingAcross: true, suddenDeath: true };
const J = JSON.stringify;

/**
 * Plays a full game. skillOf(playerIndex) gives the skill; omit => 'omit' means call without the 5th argument.
 * onDecision(info) sees every decision: { state, seat, skill, intent, rngBefore, rngAfter }.
 */
function play(seed, n, skillOf, opts = {}) {
  const players = Array.from({ length: n }, (_, i) => ({ id: `bot${i}`, name: `Bot ${i}`, isAi: true, persona: opts.persona ?? PERSONAS[i % PERSONAS.length] }));
  let state = createGame({ seed, players, config: opts.config });
  const rngs = state.players.map((p) => createBotRng(seed, p.seat));
  let steps = 0;
  while (state.step !== 'over') {
    assert.ok(steps++ < 20000, `seed ${seed} did not terminate`);
    const seat = state.turn;
    const idx = Number(state.players[seat].id.slice(3));
    const skill = skillOf(idx);
    const rngBefore = rngs[seat].getState();
    const persona = state.players[seat].persona;
    const intent = skill === 'omit' ? chooseIntent(state, seat, persona, rngs[seat]) : chooseIntent(state, seat, persona, rngs[seat], skill);
    const rngAfter = rngs[seat].getState();
    opts.onDecision?.({ state, seat, skill, intent, rngBefore, rngAfter, persona });
    const r = applyIntent(state, seat, intent);
    assert.ok(r.ok, `seed ${seed} seat ${seat} ${J(intent)} rejected: ${r.reason}`);
    for (const p of r.state.players) assert.ok(p.coins >= 0, `negative coins seed ${seed}: ${p.coins}`);
    state = r.state;
  }
  return state;
}

test('sharp parity: omitted skill and "sharp" give identical intents and rng state', () => {
  let decisions = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const n = 2 + (seed % 3);
    const config = seed % 2 ? LIVE : undefined;
    // Drive the game with the omitted-skill call; shadow every decision with an explicit 'sharp' call on a cloned rng.
    play(seed, n, () => 'omit', {
      config,
      onDecision: ({ state, seat, intent, rngBefore, rngAfter, persona }) => {
        const clone = createRng(0);
        clone.setState(rngBefore);
        const alt = chooseIntent(state, seat, persona, clone, 'sharp');
        assert.equal(J(alt), J(intent), `seed ${seed}`);
        assert.equal(clone.getState(), rngAfter, `rng state seed ${seed}`);
        decisions++;
      },
    });
  }
  assert.ok(decisions > 500);
});

test('every rng draw added by the change sits behind a skill !== "sharp" guard (diff reading)', () => {
  const src = readFileSync(new URL('../scripts/core/ai.ts', import.meta.url), 'utf8');
  const hits = src.split('\n').filter((l) => l.includes('blunderChance[skill]'));
  assert.equal(hits.length, 3);
  const guards = src.match(/if \(skill !== 'sharp'\) \{/g) ?? [];
  assert.equal(guards.length, 2);
  assert.equal(src.match(/blunderChance: \{[^}]*sharp: 0/)?.length, 1);
});

const WEAK_GAMES = 120;
test(`legality: ${WEAK_GAMES} all-weak games terminate with no rejected intent, no negative coins`, () => {
  for (let seed = 1; seed <= WEAK_GAMES; seed++) {
    const state = play(1000 + seed, 2 + (seed % 5), () => 'weak', { config: seed % 2 ? LIVE : undefined });
    assert.equal(state.step, 'over');
  }
});

/** Counts decisions where a non-sharp skill acted differently from what the sharp logic would have done. */
function blunderRate(skill, seeds) {
  let blunders = 0, decisions = 0, aggressive = 0;
  for (const seed of seeds) {
    play(seed, 4, () => skill, {
      config: LIVE,
      onDecision: ({ state, seat, intent, rngBefore, persona }) => {
        decisions++;
        if (intent.type === 'siege' || intent.type === 'buy' || intent.type === 'bribe') aggressive++;
        const c0 = createRng(0); c0.setState(rngBefore);
        const c1 = createRng(0); c1.setState(rngBefore); c1.next();
        const a = J(chooseIntent(state, seat, persona, c0, 'sharp'));
        const b = J(chooseIntent(state, seat, persona, c1, 'sharp'));
        const act = J(intent);
        if (act !== a && act !== b) {
          blunders++;
          const p = state.players[seat];
          if (intent.type === 'bribe') assert.ok(intent.amount <= p.coins && intent.amount <= state.prompt.max && intent.amount >= state.prompt.min);
          if (intent.type === 'buy') assert.ok(p.coins > state.prompt.price);
        }
      },
    });
  }
  return { blunders, decisions, aggressive };
}

test('effect: blunder rate weak > average > sharp (sharp exactly 0)', () => {
  const seeds = Array.from({ length: 40 }, (_, i) => 5000 + i);
  const w = blunderRate('weak', seeds), a = blunderRate('average', seeds), s = blunderRate('sharp', seeds);
  console.log(`# blunders/decisions over ${seeds.length} games: weak ${w.blunders}/${w.decisions}, average ${a.blunders}/${a.decisions}, sharp ${s.blunders}/${s.decisions}`);
  assert.equal(s.blunders, 0);
  assert.ok(a.blunders > 0);
  assert.ok(w.blunders > a.blunders, `weak ${w.blunders} vs average ${a.blunders}`);
});

test('head-to-head: sharp beats weak more often than not (seats swapped each seed)', () => {
  const N = 300;
  let sharpWins = 0, weakWins = 0, none = 0;
  for (let seed = 1; seed <= N; seed++) {
    const sharpIdx = seed % 2;
    const state = play(9000 + seed, 2, (i) => (i === sharpIdx ? 'sharp' : 'weak'), { persona: 'balanced' });
    if (state.winner == null) none++;
    else if (Number(state.players[state.winner].id.slice(3)) === sharpIdx) sharpWins++;
    else weakWins++;
  }
  console.log(`# head-to-head over ${N} games: sharp ${sharpWins}, weak ${weakWins}, no winner ${none}`);
  assert.ok(sharpWins > weakWins, `sharp ${sharpWins} vs weak ${weakWins}`);
});
