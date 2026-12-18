import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_WEB_SRC } from './ts-resolve.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const webSrc = (process.env.DC_WEB_SRC || DEFAULT_WEB_SRC).replace(/\\/g, '/').replace(/\/+$/, '');
const webPresent = existsSync(join(webSrc, 'rules.ts')) && existsSync(join(webSrc, 'data', 'game-data.json'));
const skip = webPresent ? false : `web game source not found at ${webSrc} (set DC_WEB_SRC); parity tests skipped`;
if (skip) console.log('# ' + skip);

const coreUrl = (f) => pathToFileURL(join(here, '..', 'scripts', 'core', f)).href;
const webUrl = (f) => pathToFileURL(join(webSrc, f)).href;

let WR, WA, WS, WJson, PR, PA, PS, PD;
if (webPresent) {
  [WR, WA, WS, WJson, PR, PA, PS, PD] = await Promise.all([
    import(webUrl('rules.ts')), import(webUrl('ai.ts')), import(webUrl('ai-seats.ts')), import(webUrl('data/game-data.json')),
    import(coreUrl('rules.ts')), import(coreUrl('ai.ts')), import(coreUrl('ai-seats.ts')), import(coreUrl('data.ts')),
  ]);
}

const J = JSON.stringify;
// Deliberate divergence (spared-toll popup): when the final lander of the bribe phase declines the outbid and another seat then
// owns the set, the Horizon engine emits one extra trailing 'grace' event after a 'pass'. The web engine has no such event. A pass
// never produced a grace in the old rules, so on the Horizon side a trailing grace after a pass is dropped before comparing;
// tests/spared.test.mjs covers the event itself. Everything else is compared exactly.
function dropPassGrace(res, intent) {
  if (!res.ok || intent.type !== 'pass' || !res.events.length) return res;
  const last = res.events[res.events.length - 1];
  return last.type === 'grace' ? { ...res, events: res.events.slice(0, -1) } : res;
}
// Deliberate, owner-approved difference (2026-12-06): in this Horizon game the dungeon rival the web game
// calls "Ysolde" is named "Alys", because the board shows owner initials and the human player is "You".
// Applied to web-side expected data only, to exact string values; everything else is compared exactly.
const HORIZON_NAME_OVERRIDES = {
  Ysolde: 'Alys',
  // Deliberate, owner-approved difference (2026-12-06): Horizon player text says "chamber", the web game still says "spaces".
  // Exact whole-string values only; the web data must still hold each old string exactly once (guard below).
  'Land on {lucky} spaces 3 times in one game.': 'Land on {lucky} chambers 3 times in one game.',
  'Finish owning both ★ single spaces.': 'Finish owning both ★ single chambers.',
  'Land on {tough} spaces 3 times in one game.': 'Land on {tough} chambers 3 times in one game.',
};
const WEB_OVERRIDDEN_NAMES = Object.keys(HORIZON_NAME_OVERRIDES);
function applyOverrides(v) {
  if (typeof v === 'string') return Object.hasOwn(HORIZON_NAME_OVERRIDES, v) ? HORIZON_NAME_OVERRIDES[v] : v;
  if (Array.isArray(v)) return v.map(applyOverrides);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, applyOverrides(x)]));
  return v;
}
const countStrings = (v, str) => (typeof v === 'string' ? (v === str ? 1 : 0)
  : v && typeof v === 'object' ? Object.values(v).reduce((n, x) => n + countStrings(x, str), 0) : 0);
// Deliberate, owner-approved difference (decision of 2026-12-17): when a `swing` intent lands the pawn on another swing space, this
// Horizon game forces a second swing (a swing prompt carrying `barred`); the web game ends the step there. Parity tests compare each
// match exactly up to that point (the events of the chained-swing step are also compared exactly), then stop that match and count it
// as cut short. Only the Horizon result is inspected to detect it; the web side is never altered.
function isChainedSwing(intent, res) {
  // Extended (art-50): the same forced swing now also follows a Cave-In `move_choice` step onto a swing space (empty `barred`).
  return (intent.type === 'swing' || intent.type === 'move_choice') && res.ok && res.state.step === 'prompt' && !!res.state.prompt
    && res.state.prompt.kind === 'swing' && Array.isArray(res.state.prompt.barred);
}
// The web engine ends the turn right after the swing move, so its events carry a trailing 'turn_ended'; Horizon's hold the pawn in a prompt instead.
const webEventsBeforeTurnEnd = (ev) => (ev.length && ev[ev.length - 1].type === 'turn_ended' ? ev.slice(0, -1) : ev);
const SEEDS = 24;
const COUNTS = [2, 3, 4, 5, 6];
const LIVE = { castles: true, swingAcross: true, suddenDeath: true };
// 'live' keeps the web's old default (sudden death on) so that rule stays covered; 'live-2026-12-07' is the Horizon game's live rules
// minus castlePassIncome, which the web rules do not know (see castleIncome.test.mjs and matchController.test.mjs for that option).
const LIVE_NO_SD = { castles: true, swingAcross: true, suddenDeath: false };
const CONFIGS = [['bare', undefined], ['live', LIVE], ['live-2026-12-07', LIVE_NO_SD]];
/** Rule-exercise tallies for a live-config run. */
const newTally = () => ({ suddenDeath: 0, castles: 0, swings: 0, across: 0 });
function tally(t, st) {
  if (st.endReason === 'suddenDeath') t.suddenDeath++;
  if (st.castles && st.castles.length) t.castles++;
  if (st.step === 'prompt' && st.prompt && st.prompt.kind === 'swing') { t.swings++; if (st.prompt.across !== undefined) t.across++; }
}
const mkPlayers = (n, seed, personas) => Array.from({ length: n }, (_, i) => ({
  id: 'p' + i, name: 'P' + i, isAi: true, persona: personas ? personas[(i + seed) % personas.length] : undefined,
}));

function assertExercised(t, label) {
  if (label.includes('no-sd')) assert.equal(t.suddenDeath, 0, `${label}: sudden death is off`);
  else assert.ok(t.suddenDeath > 0, `${label}: no game ended by sudden death`);
  assert.ok(t.castles > 0, `${label}: no castle was built`);
  assert.ok(t.swings > 0, `${label}: no swing prompt occurred`);
}

test('GAME_DATA constant deep-equals the web game-data.json', { skip }, () => {
  // guard: the override must not go stale; web data must still contain "Ysolde" exactly once (dungeon bot seat name)
  for (const name of WEB_OVERRIDDEN_NAMES) assert.equal(countStrings(WJson.default, name), 1, `web data should contain "${name}" exactly once`);
  // Deliberate, owner-approved difference (decision of 2026-12-17): the dungeon edition's lucky bigName is "Treasure Trove" here, "Gem Cache" on the web.
  const webData = structuredClone(applyOverrides(WJson.default));
  const diffs = [];
  (function walk(w, h, path) {
    if (w && h && typeof w === 'object' && typeof h === 'object') { for (const k of new Set([...Object.keys(w), ...Object.keys(h)])) walk(w[k], h[k], path + '/' + k); }
    else if (!Object.is(w, h)) diffs.push(path);
  })(webData, PD.GAME_DATA, '');
  // Owner decision 2026-12-17: player text says "doublecrossery" where the web says "double cross"; exactly these three strings differ.
  const DOUBLECROSSERY = [
    ['/unitDoes', 'Adds +{bonus} to attack and defense rolls for the {set}. Extra {pieces} add no more, but each is a spare life: a doublecrossery or a lost fight takes one {piece} instead of the whole set.'],
    ['/description', 'Have a reinforcement absorb a doublecrossery.'],
    ['/description', 'Suffer doublecrossery twice in one game.'],
  ];
  const at = (root, path) => path.split('/').slice(1).reduce((o, k) => o[k], root);
  const bigDiffs = diffs.filter((d) => d.endsWith('/bigName'));
  const textDiffs = diffs.filter((d) => !d.endsWith('/bigName'));
  assert.equal(bigDiffs.length, 1, `exactly one bigName may differ: ${diffs}`);
  assert.equal(textDiffs.length, DOUBLECROSSERY.length, `exactly three text fields may differ: ${diffs}`);
  const w = at(webData, bigDiffs[0]);
  assert.ok(w === 'Gem Cache' && at(PD.GAME_DATA, bigDiffs[0]) === 'Treasure Trove');
  bigDiffs[0].split('/').slice(1, -1).reduce((o, k) => o[k], webData).bigName = 'Treasure Trove';
  const used = new Set();
  for (const d of textDiffs) {
    const mine = at(PD.GAME_DATA, d), theirs = at(webData, d);
    const i = DOUBLECROSSERY.findIndex(([suffix, text], n) => !used.has(n) && d.endsWith(suffix) && mine === text);
    assert.ok(i >= 0, `unexpected text difference at ${d}: ${mine}`);
    used.add(i);
    assert.ok(/double[ -]?cross(?!ery)/i.test(theirs) && !/doublecrossery/i.test(theirs), `web text at ${d} should still say double cross: ${theirs}`);
    assert.equal(theirs.replace(/a double cross\b/, 'a doublecrossery').replace(/Get double-crossed twice/, 'Suffer doublecrossery twice').replace(/absorb a double cross\b/, 'absorb a doublecrossery'), mine, `only the wording differs at ${d}`);
    const parent = d.split('/').slice(1, -1).reduce((o, k) => o[k], webData);
    parent[d.split('/').pop()] = mine;
  }
  assert.deepStrictEqual(PD.GAME_DATA, webData);
});

for (const [cfgName, cfg] of CONFIGS) test(`rules parity (${cfgName} config): legalIntents/applyIntent/state in lockstep (index-picking policy)`, { skip }, () => {
  const tl = newTally();
  const boardLens = new Set();
  const counts = new Set();
  let games = 0, ended = 0, steps = 0, cut = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    for (const n of COUNTS) {
      const mk = () => ({ seed, config: cfg, starterBoard: seed % 3 === 0, players: mkPlayers(n, seed).map((p, i) => ({ ...p, isAi: i % 2 === 1, persona: undefined })) });
      let a = WR.createGame(mk()), b = PR.createGame(mk());
      boardLens.add(a.spaces.length); counts.add(n);
      assert.equal(J(a), J(b), `createGame seed ${seed} n ${n}`);
      let k = 0, cutShort = false;
      for (; k < 6000 && a.phase !== 'over'; k++) {
        let acted = false;
        for (let seat = 0; seat < n; seat++) {
          const la = WR.legalIntents(a, seat), lb = PR.legalIntents(b, seat);
          assert.equal(J(la), J(lb), `legalIntents seed ${seed} n ${n} step ${k}`);
          if (!la.length) continue;
          const it = la[(k * 7 + seed) % la.length];
          const ra = WR.applyIntent(a, seat, it), rb = dropPassGrace(PR.applyIntent(b, seat, it), it);
          if (isChainedSwing(it, rb)) { // owner decision 2026-12-17: forced second swing; events so far must still match
            assert.ok(ra.ok, `web rejected chained swing seed ${seed} n ${n} step ${k}`);
            assert.equal(J(webEventsBeforeTurnEnd(ra.events)), J(rb.events), `chained-swing events seed ${seed} n ${n} step ${k}`);
            cutShort = true; break;
          }
          assert.equal(J(ra), J(rb), `applyIntent seed ${seed} n ${n} step ${k}`);
          if (ra.ok) { a = ra.state; b = rb.state; }
          acted = true;
          break;
        }
        if (cutShort) break;
        assert.equal(J(a), J(b), `state seed ${seed} n ${n} step ${k}`);
        tally(tl, a);
        if (!acted) break;
      }
      steps += k; games++;
      if (cutShort) { cut++; continue; }
      if (a.phase === 'over') ended++;
      assert.equal(a.phase, b.phase);
    }
  }
  const expectedLens = new Set(Object.values(PD.GAME_DATA.boardLenByPlayers));
  assert.deepStrictEqual([...boardLens].sort(), [...expectedLens].sort(), 'every board length covered');
  assert.ok(ended > 0 && ended === games - cut, `full games ended ${ended}/${games - cut} (cut short at a chained swing: ${cut})`);
  if (cfg) assertExercised(tl, cfg.suddenDeath === false ? 'rules parity no-sd' : 'rules parity');
  console.log(`# rules parity ${cfgName} ${JSON.stringify(tl)}: ${games} games, ${ended} ended, ${steps} steps, ${cut} cut short at chained swing, ${games - cut} compared in full, boardLens ${[...boardLens].sort()}, players ${[...counts]}`);
});

for (const [cfgName, cfg] of CONFIGS) test(`AI parity (${cfgName} config): chooseIntent on every seat, all personas, per-seat seeded rngs`, { skip }, () => {
  const tl = newTally();
  const personas = Object.keys(PD.GAME_DATA.personas);
  assert.equal(personas.length, 5, 'five persona keys');
  const boardLens = new Set(), chosen = new Set(), counts = new Set();
  let games = 0, finished = 0, steps = 0, cut = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    for (const n of COUNTS) {
      // rotate personas so each seed/count pairing seats a different mix; every persona is seated across the run
      const rot = personas.map((_, i) => personas[(i + seed + n) % personas.length]);
      const mk = () => ({ seed, config: cfg, starterBoard: seed % 3 === 0, players: mkPlayers(n, 0, rot) });
      let a = WR.createGame(mk()), b = PR.createGame(mk());
      const ra = a.players.map((p) => WA.createBotRng(seed, p.seat));
      const rb = b.players.map((p) => PA.createBotRng(seed, p.seat));
      boardLens.add(a.spaces.length); counts.add(n);
      assert.equal(J(a), J(b));
      let k = 0, cutShort = false;
      for (; k < 6000 && a.step !== 'over'; k++) {
        const seat = a.turn;
        assert.equal(seat, b.turn);
        const persona = a.players[seat].persona ?? 'balanced';
        chosen.add(persona);
        const ia = WA.chooseIntent(a, seat, persona, ra[seat]);
        const ib = PA.chooseIntent(b, seat, persona, rb[seat]);
        assert.equal(J(ia), J(ib), `intent seed ${seed} n ${n} step ${k}`);
        const xa = WR.applyIntent(a, seat, ia), xb = dropPassGrace(PR.applyIntent(b, seat, ib), ib);
        if (isChainedSwing(ib, xb)) { // owner decision 2026-12-17: forced second swing; events so far must still match
          assert.ok(xa.ok, `web rejected chained swing seed ${seed}`);
          assert.equal(J(webEventsBeforeTurnEnd(xa.events)), J(xb.events), `chained-swing events seed ${seed} n ${n} step ${k}`);
          cutShort = true; break;
        }
        assert.equal(J(xa), J(xb), `apply seed ${seed} n ${n} step ${k}`);
        assert.ok(xa.ok, `rejected intent ${J(ia)} seed ${seed}`);
        a = xa.state; b = xb.state;
        assert.equal(J(a), J(b), `state seed ${seed} n ${n} step ${k}`);
        tally(tl, a);
      }
      games++; steps += k;
      if (cutShort) { cut++; continue; }
      if (a.step === 'over') finished++;
      assert.equal(a.step, b.step);
    }
  }
  assert.equal(finished, games - cut, `full games ended ${finished}/${games - cut} (cut short at a chained swing: ${cut})`);
  assert.ok(finished > 0, 'some matches are compared in full');
  assert.deepStrictEqual([...chosen].sort(), [...personas].sort(), 'all personas drove decisions');
  const expectedLens = new Set(Object.values(PD.GAME_DATA.boardLenByPlayers));
  assert.deepStrictEqual([...boardLens].sort(), [...expectedLens].sort(), 'every board length covered');
  if (cfg) assertExercised(tl, cfg.suddenDeath === false ? 'AI parity no-sd' : 'AI parity');
  console.log(`# AI parity ${cfgName} ${JSON.stringify(tl)}: ${games} games, ${finished} finished, ${steps} steps, ${cut} cut short at chained swing, ${games - cut} compared in full, personas ${[...chosen].sort()}, boardLens ${[...boardLens].sort()}, players ${[...counts]}`);
});

test('playBotGame parity', { skip }, () => {
  for (const config of [undefined, LIVE]) for (const seed of [1, 2, 3]) for (const players of [2, 4, 6]) {
    assert.equal(J(WA.playBotGame({ seed, players, config }).intents), J(PA.playBotGame({ seed, players, config }).intents));
  }
});

test('ai-seats parity', { skip }, () => {
  const raws = [[], null, 'x', [{ id: 'a', strategy: 'random' }, { id: 'a' }, { id: '' }, null, { id: 'b', strategy: 5 }, { id: 'c', strategy: 'aggressive' }], [{ id: 'z', strategy: 'cautious' }]];
  for (const r of raws) assert.equal(J(WS.parseAiSeats(r)), J(PS.parseAiSeats(r)));
  const strategies = ['random', 'nope', ...Object.keys(PD.GAME_DATA.aiSeats.strategyPersonas)];
  for (const st of strategies) for (let i = 0; i < 8; i++) assert.equal(WS.personaFor(st, i), PS.personaFor(st, i));
  for (const th of ['dungeon', 'pirates', 'gangs']) for (let i = 0; i < 8; i++) {
    assert.equal(applyOverrides(WS.aiNameFor(i, th)), PS.aiNameFor(i, th));
    const seats = Array.from({ length: i }, (_, j) => ({ id: 'ai_' + j, strategy: strategies[j % strategies.length] }));
    assert.equal(J(applyOverrides(WS.buildAiPlayers(seats, th))), J(PS.buildAiPlayers(seats, th)));
  }
});
