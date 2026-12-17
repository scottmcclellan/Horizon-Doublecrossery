import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_WEB_SRC } from './ts-resolve.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const core = (f) => pathToFileURL(join(here, '..', 'scripts', 'core', f)).href;
const MC = await import(core('matchController.ts'));
const R = await import(core('rules.ts'));
const A = await import(core('ai.ts'));
const D = await import(core('data.ts'));

const webSrc = (process.env.DC_WEB_SRC || DEFAULT_WEB_SRC).replace(/\\/g, '/').replace(/\/+$/, '');
const webPresent = existsSync(join(webSrc, 'odds.ts')) && existsSync(join(webSrc, 'rules.ts'));
const skipWeb = webPresent ? false : `web game source not found at ${webSrc} (set DC_WEB_SRC); parity test skipped`;

const J = JSON.stringify;
const LIVE = { castles: true, swingAcross: true, suddenDeath: true };
const mkPlayers = (n) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: true }));

/** A game played by the AI for `steps` intents (or to its end). Fixed seed, so fixed state. */
function midGame(n, seed, steps) {
  let s = R.createGame({ seed, config: LIVE, players: mkPlayers(n) });
  const bots = s.players.map((p) => A.createBotRng(seed, p.seat));
  for (let k = 0; k < steps && s.step !== 'over'; k++) {
    const seat = s.turn;
    const r = R.applyIntent(s, seat, A.chooseIntent(s, seat, s.players[seat].persona ?? 'balanced', bots[seat]));
    if (!r.ok) break;
    s = r.state;
  }
  return s;
}
const sum = (a) => a.reduce((x, y) => x + y, 0);
const R_FEW = 12; // small rollout count keeps the suite quick; the properties do not depend on it

test('chances sum to 1, one entry per seat, knocked-out seats exactly 0 (2, 3, 4 seats, several states)', () => {
  let sawOut = false, midStates = 0;
  // AI games last roughly 25-55 intents (2 seats), 35-55 (3), 65-110 (4), so these step counts land mid-game.
  const SPAN = { 2: [6, 10, 13], 3: [12, 20, 28], 4: [25, 40, 55] };
  for (const n of [2, 3, 4]) for (const seed of [1, 2, 3, 5]) for (const steps of SPAN[n]) {
    const s = midGame(n, seed, steps);
    if (s.step === 'over') continue; // this seed finished before `steps`; the finished case has its own test
    midStates++;
    const c = MC.estimateWinChance(s, R_FEW);
    assert.equal(c.length, n, `n ${n} seed ${seed}`);
    assert.ok(Math.abs(sum(c) - 1) < 1e-9, `sum ${sum(c)} n ${n} seed ${seed}`);
    s.players.forEach((p, i) => { assert.ok(c[i] >= 0 && c[i] <= 1); if (p.out) { sawOut = true; assert.equal(c[i], 0); } });
  }
  assert.ok(midStates >= 20, `mid-game states checked: ${midStates}`);
  // Force a knocked-out seat so the zero rule is exercised even if no seeded game produced one.
  const s = midGame(3, 2, 20);
  s.players[1].out = true;
  const c = MC.estimateWinChance(s, R_FEW);
  assert.equal(c[1], 0);
  assert.ok(Math.abs(sum(c) - 1) < 1e-9);
  console.log(`# a natural knocked-out seat appeared in the seeded states: ${sawOut}`);
});

test('the live state is unchanged by an estimate, rng included', () => {
  for (const n of [2, 3, 4]) {
    const s = midGame(n, 7, 20);
    const before = J(s);
    MC.estimateWinChance(s, R_FEW);
    const job = MC.startWinChance(s, R_FEW); job.step(5);
    assert.equal(J(s), before, `n ${n}`);
  }
});

test('determinism: repeat equals repeat; step(7) chunks equal the one-shot; part-way result() is valid', () => {
  const s = midGame(4, 11, 40);
  const a = MC.estimateWinChance(s, 30), b = MC.estimateWinChance(s, 30);
  assert.deepStrictEqual(a, b);
  const job = MC.startWinChance(s, 30);
  assert.equal(job.total, 30); assert.equal(job.completed, 0); assert.equal(job.done, false);
  // before any rollout: even split over live seats
  const live = s.players.filter((p) => !p.out).length;
  job.result().forEach((v, i) => assert.ok(Math.abs(v - (s.players[i].out ? 0 : 1 / live)) < 1e-12));
  let guard = 0;
  while (!job.done && guard++ < 100) {
    job.step(7);
    const part = job.result();
    assert.ok(Math.abs(sum(part) - 1) < 1e-9, `part-way sum ${sum(part)} at ${job.completed}`);
  }
  assert.equal(job.completed, 30);
  assert.deepStrictEqual(job.result(), a);
  job.step(5); // stepping a finished job changes nothing
  assert.equal(job.completed, 30);
  assert.deepStrictEqual(job.result(), a);
  assert.equal(MC.winChanceSeed(s), MC.winChanceSeed(structuredClone(s)));
});

test('a job is a snapshot: later play on the source state does not change its result', () => {
  const s = midGame(3, 4, 20);
  const expect = MC.estimateWinChance(s, 10);
  const job = MC.startWinChance(s, 10);
  s.players[0].coins += 5000; s.round += 3;
  job.step(10);
  assert.deepStrictEqual(job.result(), expect);
});

test('estimateMatchWinChance equals estimateWinChance of match.game', () => {
  const m = MC.createMatch({ seed: 3, players: 3 });
  assert.deepStrictEqual(MC.estimateMatchWinChance(m, 8), MC.estimateWinChance(m.game, 8));
});

test('finished game: documented result is 1 for the winner, 0 for the rest (every rollout ends at once)', () => {
  let s = null;
  for (let seed = 1; seed <= 20 && !s; seed++) { const g = midGame(2, seed, 20000); if (g.step === 'over' && g.winner !== null) s = g; }
  assert.ok(s, 'an AI game finished with a winner');
  const c = MC.estimateWinChance(s, 10);
  assert.deepStrictEqual(c, s.players.map((p) => (p.seat === s.winner ? 1 : 0)));
});

test('rollout count: 0 is the even split of live seats, 1 is a single winner, default equals the web default 60', () => {
  const s = midGame(4, 9, 40);
  const live = s.players.filter((p) => !p.out).length;
  const zero = MC.estimateWinChance(s, 0);
  assert.ok(Math.abs(sum(zero) - 1) < 1e-9);
  zero.forEach((v, i) => assert.ok(Math.abs(v - (s.players[i].out ? 0 : 1 / live)) < 1e-12));
  const j0 = MC.startWinChance(s, 0); assert.equal(j0.done, true); assert.equal(j0.total, 0);
  const one = MC.estimateWinChance(s, 1);
  assert.ok(Math.abs(sum(one) - 1) < 1e-9);
  assert.ok(one.every((v) => v === 0 || v === 1 || Math.abs(v - 1 / live) < 1e-12), `one rollout: ${one}`);
  assert.equal(D.GAME_DATA.odds.rollouts, 60);
  assert.equal(MC.startWinChance(s).total, 60);
  assert.deepStrictEqual(MC.estimateWinChance(s), MC.estimateWinChance(s, 60));
  assert.equal(MC.ROLLOUT_INTENTS_PER_TURN, 60);
});

test('parity with web odds.ts: statistical only (exact equality impossible; web odds.ts cannot load under strip-types)', { skip: skipWeb }, async () => {
  // Why not exact: (1) odds.ts uses a constructor parameter property, which node strip-only mode rejects, so it cannot be imported
  // here; (2) even reimplemented, the web seeds rollout i from createRng(rolloutSeed(matchSeed, round, i)).next(), while this port
  // seeds from winChanceSeed(state) with its own mixer, so the rollouts are different draws. The rollout loop below mirrors
  // odds.ts Rollout/estimateOdds over the WEB rules and ai; the port is then compared with it within sampling noise (300 rollouts
  // each). States are compared only while web and Horizon states are identical (no chained Chain Swing yet).
  const WR = await import(pathToFileURL(join(webSrc, 'rules.ts')).href);
  const WA = await import(pathToFileURL(join(webSrc, 'ai.ts')).href);
  const WRng = await import(pathToFileURL(join(webSrc, 'rng.ts')).href);
  const WJson = (await import(pathToFileURL(join(webSrc, 'data', 'game-data.json')).href, { with: { type: 'json' } })).default;
  assert.equal(WJson.odds.rollouts, 60);
  assert.equal(WJson.odds.maxTurnsPerRollout, D.GAME_DATA.odds.maxTurnsPerRollout);
  const rolloutSeed = (m, round, i) => { let h = (m >>> 0) ^ 0x6f64d5; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (round + 1) * 0x9e3779b1, 0x297a2d39); h = Math.imul(h ^ (h >>> 13) ^ (i + 1) * 0x85ebca6b, 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; };
  const webWinner = (state, matchSeed, i) => {
    const seed = Math.floor(WRng.createRng(rolloutSeed(matchSeed, state.round, i)).next() * 4294967296) >>> 0;
    let s = structuredClone(state); s.rng = seed;
    const bots = s.players.map((p) => WA.createBotRng(seed, p.seat));
    let turns = 0;
    while (s.step !== 'over' && turns < WJson.odds.maxTurnsPerRollout) {
      const seat = s.turn;
      const r = WR.applyIntent(s, seat, WA.chooseIntent(s, seat, s.players[seat].persona ?? 'balanced', bots[seat]));
      if (!r.ok) return null;
      s = r.state;
      if (r.events.some((e) => e.type === 'turn_ended')) turns++;
    }
    return s.step === 'over' ? s.winner : null;
  };
  let maxDiff = 0, compared = 0;
  for (const [n, seed, steps] of [[2, 1, 15], [3, 2, 20], [4, 3, 40], [4, 5, 60]]) {
    let a = WR.createGame({ seed, config: LIVE, players: mkPlayers(n) });
    let b = R.createGame({ seed, config: LIVE, players: mkPlayers(n) });
    const ra = a.players.map((p) => WA.createBotRng(seed, p.seat));
    for (let k = 0; k < steps && a.step !== 'over'; k++) {
      const it = WA.chooseIntent(a, a.turn, a.players[a.turn].persona ?? 'balanced', ra[a.turn]);
      const x = WR.applyIntent(a, a.turn, it), y = R.applyIntent(b, b.turn, it);
      if (!x.ok || !y.ok || J(x.state) !== J(y.state)) break;
      a = x.state; b = y.state;
    }
    if (J(a) !== J(b) || a.step === 'over') continue;
    const wins = a.players.map(() => 0);
    for (let i = 0; i < 300; i++) { const w = webWinner(a, seed, i); if (w !== null) wins[w]++; }
    const tot = sum(wins) || 1;
    const web = a.players.map((p, i) => (p.out ? 0 : wins[i] / tot));
    const ours = MC.estimateWinChance(b, 300);
    web.forEach((v, i) => { maxDiff = Math.max(maxDiff, Math.abs(v - ours[i])); });
    compared++;
  }
  console.log(`# web-reference vs port win chance: ${compared} states, max abs difference per seat ${maxDiff.toFixed(3)}`);
  assert.ok(compared >= 2, `states compared ${compared}`);
  assert.ok(maxDiff < 0.25, `max difference ${maxDiff}`);
});

test('purity: the estimator section imports nothing from meta/worlds (purity.test.mjs also covers the whole file)', () => {
  const src = readFileSync(join(here, '..', 'scripts', 'core', 'matchController.ts'), 'utf8');
  const i = src.indexOf('"Who\'s favored" win-chance estimate');
  assert.ok(i > 0, 'section marker found');
  assert.ok(!/meta\/worlds/.test(src.slice(i)), 'section mentions meta/worlds');
  assert.ok(!/meta\/worlds/.test(src.split(/\n/).filter((l) => /^\s*import\b|\bfrom\s+['"]/.test(l)).join('\n')), 'file imports meta/worlds');
  assert.ok(!/\bstructuredClone\b/.test(src.slice(i).replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, '')), 'uses structuredClone');
});

// Measured 2026-12-17: one default estimate (60 rollouts) on a 20-space, 4-seat state at round 6 took 80-103 ms across runs (not asserted).
test('timing: one default estimate on a 20-space 4-seat mid-game state (not asserted)', () => {
  let s = null;
  for (let seed = 1; seed <= 12 && !s; seed++) { const g = midGame(4, seed, 40); if (g.spaces.length === 20 && g.players.length === 4 && g.step !== 'over') s = g; }
  if (!s) { console.log('# timing: no 4-seat 20-space state found'); return; }
  const t0 = performance.now(); MC.estimateWinChance(s); const ms = performance.now() - t0;
  console.log(`# timing: default estimate (60 rollouts), ${s.spaces.length} spaces, ${s.players.length} seats, round ${s.round}: ${ms.toFixed(0)} ms`);
});
