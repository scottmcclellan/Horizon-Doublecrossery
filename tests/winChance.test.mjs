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
const R_FEW = 12;
const MS = 4242; // match seed passed to the estimator // small rollout count keeps the suite quick; the properties do not depend on it

test('chances sum to 1 (when any rollout produced a winner), one entry per seat, knocked-out seats exactly 0 (2, 3, 4 seats, several states)', () => {
  let sawOut = false, midStates = 0, sawWinner = 0;
  // AI games last roughly 25-55 intents (2 seats), 35-55 (3), 65-110 (4), so these step counts land mid-game.
  const SPAN = { 2: [6, 10, 13], 3: [12, 20, 28], 4: [25, 40, 55] };
  for (const n of [2, 3, 4]) for (const seed of [1, 2, 3, 5]) for (const steps of SPAN[n]) {
    const s = midGame(n, seed, steps);
    if (s.step === 'over') continue; // this seed finished before `steps`; the finished case has its own test
    midStates++;
    const c = MC.estimateWinChance(s, MS, R_FEW);
    assert.equal(c.length, n, `n ${n} seed ${seed}`);
    assert.ok(Math.abs(sum(c) - 1) < 1e-9 || sum(c) === 0, `sum ${sum(c)} n ${n} seed ${seed}`); // 0 only if no rollout produced a winner
    if (sum(c) !== 0) sawWinner++;
    s.players.forEach((p, i) => { assert.ok(c[i] >= 0 && c[i] <= 1); if (p.out) { sawOut = true; assert.equal(c[i], 0); } });
  }
  assert.ok(midStates >= 20, `mid-game states checked: ${midStates}`);
  assert.ok(sawWinner >= midStates - 2, `states with a winning rollout: ${sawWinner}/${midStates}`);
  // Force a knocked-out seat so the zero rule is exercised even if no seeded game produced one.
  const s = midGame(3, 2, 20);
  s.players[1].out = true;
  const c = MC.estimateWinChance(s, MS, R_FEW);
  assert.equal(c[1], 0);
  assert.ok(Math.abs(sum(c) - 1) < 1e-9);
  console.log(`# a natural knocked-out seat appeared in the seeded states: ${sawOut}`);
});

test('the live state is unchanged by an estimate, rng included', () => {
  for (const n of [2, 3, 4]) {
    const s = midGame(n, 7, 20);
    const before = J(s);
    MC.estimateWinChance(s, MS, R_FEW);
    const job = MC.startWinChance(s, MS, R_FEW); job.step(5);
    assert.equal(J(s), before, `n ${n}`);
  }
});

test('determinism: repeat equals repeat; step(7) chunks equal the one-shot; part-way result() is valid', () => {
  const s = midGame(4, 11, 40);
  const a = MC.estimateWinChance(s, MS, 30), b = MC.estimateWinChance(s, MS, 30);
  assert.deepStrictEqual(a, b);
  const job = MC.startWinChance(s, MS, 30);
  assert.equal(job.total, 30); assert.equal(job.completed, 0); assert.equal(job.done, false);
  // before any rollout: all zeros (the web's `sum || 1`)
  assert.deepStrictEqual(job.result(), s.players.map(() => 0));
  let guard = 0;
  while (!job.done && guard++ < 100) {
    job.step(7);
    const part = job.result();
    assert.ok(Math.abs(sum(part) - 1) < 1e-9 || sum(part) === 0, `part-way sum ${sum(part)} at ${job.completed}`);
  }
  assert.equal(job.completed, 30);
  assert.deepStrictEqual(job.result(), a);
  job.step(5); // stepping a finished job changes nothing
  assert.equal(job.completed, 30);
  assert.deepStrictEqual(job.result(), a);
  assert.notDeepStrictEqual(MC.estimateWinChance(s, MS + 1, 30).concat(0), a.concat(0), 'a different match seed gives different rollouts (very likely different numbers)');
});

test('a job is a snapshot: later play on the source state does not change its result', () => {
  const s = midGame(3, 4, 20);
  const expect = MC.estimateWinChance(s, MS, 10);
  const job = MC.startWinChance(s, MS, 10);
  s.players[0].coins += 5000; s.round += 3;
  job.step(10);
  assert.deepStrictEqual(job.result(), expect);
});

test('estimateMatchWinChance equals estimateWinChance of match.game', () => {
  const m = MC.createMatch({ seed: 3, players: 3 });
  assert.deepStrictEqual(MC.estimateMatchWinChance(m, 77, 8), MC.estimateWinChance(m.game, 77, 8));
});

test('finished game: documented result is 1 for the winner, 0 for the rest (every rollout ends at once)', () => {
  let s = null;
  for (let seed = 1; seed <= 20 && !s; seed++) { const g = midGame(2, seed, 20000); if (g.step === 'over' && g.winner !== null) s = g; }
  assert.ok(s, 'an AI game finished with a winner');
  const c = MC.estimateWinChance(s, MS, 10);
  assert.deepStrictEqual(c, s.players.map((p) => (p.seat === s.winner ? 1 : 0)));
});

test('rollout count: 0 is all zeros (as the web), 1 is a single winner, default equals the web default 60', () => {
  const s = midGame(4, 9, 40);
  const live = s.players.filter((p) => !p.out).length;
  const zero = MC.estimateWinChance(s, MS, 0);
  assert.deepStrictEqual(zero, s.players.map(() => 0));
  const j0 = MC.startWinChance(s, MS, 0); assert.equal(j0.done, true); assert.equal(j0.total, 0);
  const one = MC.estimateWinChance(s, MS, 1);
  assert.ok(Math.abs(sum(one) - 1) < 1e-9 || sum(one) === 0, `one rollout: ${one}`);
  assert.ok(one.every((v) => v === 0 || v === 1), `one rollout: ${one}`);
  assert.equal(D.GAME_DATA.odds.rollouts, 60);
  assert.equal(MC.startWinChance(s, MS).total, 60);
  assert.deepStrictEqual(MC.estimateWinChance(s, MS), MC.estimateWinChance(s, MS, 60));
  assert.equal(MC.ROLLOUT_INTENTS_PER_TURN, 60);
});

test('rolloutSeed equals the web formula (copied from web odds.ts) for a table of inputs', () => {
  const webSeed = (matchSeed, round, index) => { let h = (matchSeed >>> 0) ^ 0x6f64d5; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (round + 1) * 0x9e3779b1, 0x297a2d39); h = Math.imul(h ^ (h >>> 13) ^ (index + 1) * 0x85ebca6b, 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; };
  let n = 0;
  for (const m of [0, 1, 2, 7, 12345, 0x7fffffff, 0xffffffff, 4294967296 + 5, -3]) for (const r of [0, 1, 2, 9, 40]) for (const i of [0, 1, 59, 299]) {
    assert.equal(MC.rolloutSeed(m, r, i), webSeed(m, r, i), `m ${m} r ${r} i ${i}`);
    n++;
  }
  assert.ok(n >= 100);
  assert.equal(MC.winChanceSeed, undefined);
});

test('parity with web odds.ts: per-seat win chances at 60 rollouts are strictly equal while the rule sets agree', { skip: skipWeb }, async () => {
  // odds.ts cannot be imported under strip-types (constructor parameter property), so its Rollout/estimateOdds loop is mirrored
  // here over the WEB rules and ai, seeded with the web's rolloutSeed (formula copied, not the port's). Each state is compared
  // only while web and Horizon states are JSON-identical. A state's rollouts are also run in lockstep on both rule sets: if any
  // rollout's states ever differ (a chained Chain Swing, the approved rule difference) the numbers may legitimately differ, and
  // that state is counted as "diverged"; every state with no divergence must match bit for bit.
  const WR = await import(pathToFileURL(join(webSrc, 'rules.ts')).href);
  const WA = await import(pathToFileURL(join(webSrc, 'ai.ts')).href);
  const WRng = await import(pathToFileURL(join(webSrc, 'rng.ts')).href);
  const WJson = (await import(pathToFileURL(join(webSrc, 'data', 'game-data.json')).href, { with: { type: 'json' } })).default;
  assert.equal(WJson.odds.rollouts, 60);
  assert.equal(WJson.odds.maxTurnsPerRollout, D.GAME_DATA.odds.maxTurnsPerRollout);
  const webSeed = (m, round, i) => { let h = (m >>> 0) ^ 0x6f64d5; h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d); h = Math.imul(h ^ (round + 1) * 0x9e3779b1, 0x297a2d39); h = Math.imul(h ^ (h >>> 13) ^ (i + 1) * 0x85ebca6b, 0xc2b2ae35); return (h ^ (h >>> 16)) >>> 0; };
  const N = 60;
  // Mirror of web Rollout: returns the winner, and whether the Horizon rules ever produced a different state in lockstep.
  const webRollout = (state, bstate, matchSeed, i) => {
    const seed = Math.floor(WRng.createRng(webSeed(matchSeed, state.round, i)).next() * 4294967296) >>> 0;
    let s = structuredClone(state); s.rng = seed;
    let b = structuredClone(bstate); b.rng = seed;
    let diverged = false;
    const bots = s.players.map((p) => WA.createBotRng(seed, p.seat));
    let turns = 0;
    while (s.step !== 'over' && turns < WJson.odds.maxTurnsPerRollout) {
      const seat = s.turn;
      const it = WA.chooseIntent(s, seat, s.players[seat].persona ?? 'balanced', bots[seat]);
      const r = WR.applyIntent(s, seat, it);
      if (!r.ok) return { winner: null, diverged };
      s = r.state;
      if (!diverged) {
        const q = R.applyIntent(b, seat, it);
        if (!q.ok || J(q.state) !== J(s)) diverged = true; else b = q.state;
      }
      if (r.events.some((e) => e.type === 'turn_ended')) turns++;
    }
    return { winner: s.step === 'over' ? s.winner : null, diverged };
  };
  const webOdds = (a, b, matchSeed) => {
    const wins = a.players.map(() => 0); let diverged = 0, first = -1;
    for (let i = 0; i < N; i++) { const r = webRollout(a, b, matchSeed, i); if (r.winner !== null) wins[r.winner]++; if (r.diverged) { diverged++; if (first < 0) first = i; } }
    const tot = sum(wins) || 1;
    return { p: a.players.map((p, k) => (p.out ? 0 : wins[k] / tot)), diverged, first };
  };
  const CASES = [[2, 1, 8], [2, 2, 12], [2, 3, 6], [2, 5, 15], [3, 1, 14], [3, 2, 20], [3, 4, 26], [3, 6, 10], [4, 3, 40], [4, 5, 60], [4, 1, 30], [4, 7, 50], [2, 7, 4], [3, 8, 30], [4, 2, 20], [4, 9, 70]];
  const report = []; let identical = 0, exact = 0, diverged = 0;
  for (const [n, seed, steps] of CASES) {
    let a = WR.createGame({ seed, config: LIVE, players: mkPlayers(n) });
    let b = R.createGame({ seed, config: LIVE, players: mkPlayers(n) });
    const ra = a.players.map((p) => WA.createBotRng(seed, p.seat));
    for (let k = 0; k < steps && a.step !== 'over'; k++) {
      const it = WA.chooseIntent(a, a.turn, a.players[a.turn].persona ?? 'balanced', ra[a.turn]);
      const x = WR.applyIntent(a, a.turn, it), y = R.applyIntent(b, b.turn, it);
      if (!x.ok || !y.ok || J(x.state) !== J(y.state)) break;
      a = x.state; b = y.state;
    }
    if (J(a) !== J(b) || a.step === 'over') { report.push(`n${n} seed${seed} steps${steps}: states differ or game over, skipped`); continue; }
    identical++;
    const web = webOdds(a, b, seed);
    const ours = MC.estimateWinChance(b, seed, N);
    const same = web.p.every((v, k) => v === ours[k]);
    if (web.diverged === 0) {
      assert.deepStrictEqual(ours, web.p, `DEFECT: no rollout diverged in rule sets but numbers differ: n ${n} seed ${seed} steps ${steps} round ${a.round}; web ${J(web.p)} port ${J(ours)}`);
      exact++;
    } else {
      diverged++;
      report.push(`n${n} seed${seed} steps${steps} round${a.round}: ${web.diverged}/${N} rollouts diverge (first at i=${web.first}); equal anyway: ${same}`);
    }
  }
  console.log(`# web vs port win chance at ${N} rollouts: ${CASES.length} candidates, ${identical} identical states, ${exact} bit-for-bit equal, ${diverged} had rule-set divergence in some rollout`);
  report.forEach((l) => console.log('#   ' + l));
  assert.ok(exact >= 6, `bit-for-bit matched states: ${exact} (identical ${identical}, diverged ${diverged}); ${report.join(' | ')}`);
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
  const t0 = performance.now(); MC.estimateWinChance(s, MS); const ms = performance.now() - t0;
  console.log(`# timing: default estimate (60 rollouts), ${s.spaces.length} spaces, ${s.players.length} seats, round ${s.round}: ${ms.toFixed(0)} ms`);
});
