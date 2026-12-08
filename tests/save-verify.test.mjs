import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, drainEvents, matchResult as playResult } from '../scripts/core/matchController.ts';
import {
  createRun, runNext, chooseNode, matchResult, buyPowerUp, takePowerUp, buyItem, leaveStop, matchSetup, matchSkills, stopOffers, mulberry32,
  encodeSave, decodeSave, defaultProfile, snapshotMatch, restoreMatch, saveFromRun, createRunFromProfile,
  SAVE_MAX_CHARS, PERMANENT_ITEMS, PAWN_SKINS, POWER_UPS,
} from '../scripts/core/runData.ts';

// 2026-12-07 independent review of the persistence layer (save-1): pure round trips, rejection of bad text, size measurement,
// and text checks of the DcHud / DcGameComponent save wiring (those files import the SDK so they cannot run under node).
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const seal = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, '0'); };
const unseal = (t) => JSON.parse(t.slice(0, -8));
const wrapped = (text) => JSON.stringify({ v: 1, d: text }).length;

/** Intent for the person: `build` prefers ogres/castles (for the size sample), otherwise a seeded random legal option. */
function humanIntent(m, rng, build) {
  const o = humanOptions(m);
  if (build) {
    const r = o.find((x) => x.type === 'reinforce');
    if (r) return rng() < 0.5 && r.castle !== undefined ? { type: 'reinforce', castle: true } : { type: 'reinforce' };
    const b = o.find((x) => x.type === 'buy');
    if (b) return b;
  }
  const p = o[Math.floor(rng() * o.length)];
  if (p.type === 'bribe') return { type: 'bribe', amount: p.min };
  if (p.type === 'siege') return { type: 'siege', from: p.from, to: p.to };
  if (p.type === 'thief') return { type: 'thief', target: p.target };
  return p;
}
function act(m, rng, build = false) {
  const a = whoActs(m);
  if (a.human) {
    const intent = humanIntent(m, rng, build);
    let r = applyHuman(m, intent);
    if (!r.ok) r = applyHuman(m, { type: 'pass' });
    assert.ok(r.ok, r.reason);
    return r.events;
  }
  return stepAi(m);
}

/** Run states waiting on a match, with power-ups / items bought along the way. Returns [{run}] over many seeds and boards. */
function matchRuns(count) {
  const out = [];
  for (let seed = 1; out.length < count && seed < 4000; seed++) {
    const rng = mulberry32(seed * 17 + 3);
    const prof = { ...defaultProfile(), gems: 40, ownedItemIds: seed % 3 === 0 ? PERMANENT_ITEMS.slice(0, 1 + (seed % 9)).map((i) => i.id) : [], runsStarted: 1 };
    let s = createRunFromProfile(seed, prof);
    for (let g = 0; g < 40 && s.status === 'playing'; g++) {
      const nx = runNext(s);
      if (nx.kind === 'match') {
        if (rng() < 0.5) out.push(s);
        s = matchResult(s, { won: true, siegeWins: 1, goldEarned: 12 });
      } else if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.floor(rng() * nx.options.length)].id);
      else {
        for (const e of stopOffers(s).entries) {
          try {
            if (nx.kind === 'powerup') { if (s.position.picks < 1 && !e.owned) s = takePowerUp(s, e.id); }
            else if (e.kind === 'powerup' && !e.owned && e.affordable) s = buyPowerUp(s, e.id);
            else if (e.kind === 'item' && !e.owned && e.affordable) s = buyItem(s, e.id);
          } catch { /* not affordable now */ }
        }
        s = leaveStop(s);
      }
    }
  }
  return out;
}
const newMatchFor = (run) => {
  const setup = matchSetup(run, 0);
  return createMatch({ seed: run.seed + run.boardIndex * 101, players: setup.players, personas: setup.personas, skills: setup.skills, config: setup.config });
};

test('mid-match snapshot through encode/decode: restored and original finish identically (state, rng, pending, seat mods, bailout)', () => {
  const runs = matchRuns(60);
  let checked = 0;
  let withMods = 0;
  let withBailout = 0;
  let dropped = 0;
  for (const [i, run] of runs.entries()) {
    const m = newMatchFor(run);
    const drv = mulberry32(i + 11);
    let k = 0;
    while (whoActs(m) && k < 500) {
      act(m, drv, i % 2 === 0);
      drainEvents(m);
      k++;
      if (k % 9 !== 1) continue;
      const profile = { ...defaultProfile(), gems: run.gems, ownedItemIds: run.ownedItemIds.slice() };
      const snap = snapshotMatch(m);
      const text = encodeSave(saveFromRun(profile, run, snap));
      const res = decodeSave(text);
      assert.equal(res.ok, true, `decode failed seed ${run.seed} step ${k}`);
      assert.deepEqual(res.data.run, run, 'run (bailoutUsed, power-ups, history) round trips');
      if (res.data.match === null) { dropped++; continue; }
      assert.deepEqual(res.data.match, snap);
      const copy = restoreMatch(res.data.match, matchSkills(run));
      assert.deepEqual(copy.game, m.game);
      assert.deepEqual(copy.skills, m.skills);
      assert.equal(copy.humanSeat, m.humanSeat);
      if (m.game.config.seatMods && Object.keys(m.game.config.seatMods).length) withMods++;
      if (m.game.bailouts && m.game.bailouts.length) withBailout++;
      const a = mulberry32(k * 7 + i), b = mulberry32(k * 7 + i);
      const mm = JSON.parse(JSON.stringify({ game: m.game, botRng: m.botRng, step: m.step }));
      const mc = restoreMatch(JSON.parse(JSON.stringify(snap)), matchSkills(run));
      const evA = [], evB = [];
      for (let n = 0; n < 600 && whoActs(m); n++) { evA.push(...act(m, a)); evB.push(...act(mc, b)); }
      assert.deepEqual(evB, evA, `events diverge seed ${run.seed} cut ${k}`);
      assert.deepEqual(mc.game, m.game);
      assert.deepEqual(mc.botRng, m.botRng);
      assert.equal(mc.step, m.step);
      assert.deepEqual(playResult(mc), playResult(m));
      // rewind the original to the cut so the outer loop keeps playing the same match from the cut point
      m.game = mm.game; m.botRng = mm.botRng; m.step = mm.step; m.pending = [];
      checked++;
    }
  }
  console.log(`save-verify: ${checked} restore-and-continue comparisons over ${runs.length} runs (${withMods} with seat mods, ${withBailout} after a bailout, ${dropped} saves fell back to no match)`);
  assert.ok(checked >= 200, 'enough comparisons');
});

test('bad save text is rejected without throwing', () => {
  const run = matchRuns(1)[0];
  const m = newMatchFor(run);
  const drv = mulberry32(5);
  for (let k = 0; k < 20 && whoActs(m); k++) { act(m, drv); drainEvents(m); }
  const good = encodeSave(saveFromRun(defaultProfile(), run, snapshotMatch(m)));
  assert.equal(decodeSave(good).ok, true);
  // truncated at every 7th length
  for (let n = 1; n < good.length; n += 7) assert.equal(decodeSave(good.slice(0, n)).ok, false, `truncated to ${n}`);
  // one character changed
  for (let n = 0; n < good.length; n += 11) {
    const c = good[n] === 'x' ? 'y' : 'x';
    assert.equal(decodeSave(good.slice(0, n) + c + good.slice(n + 1)).ok, false, `changed at ${n}`);
  }
  // wrong versions with a valid checksum
  const o = unseal(good);
  for (const v of [0, 1, 3, '2', null, 2.5]) assert.equal(decodeSave(seal({ ...o, v })).ok, false, `v=${String(v)}`);
  // oversized
  assert.equal(decodeSave(good + 'a'.repeat(SAVE_MAX_CHARS)).ok, false);
  assert.equal(decodeSave('x'.repeat(SAVE_MAX_CHARS + 1)).ok, false);
  // junk and non-strings never throw
  for (const junk of ['{', '}', 'null', '[]', '12345678', '{"v":2}', '"a"', '\u0000\u0000', 'not a save at all', null, undefined, 7, {}, []]) {
    const r = decodeSave(junk);
    assert.equal(typeof r.ok, 'boolean');
  }
  // empty / whitespace is "a new player", ok with the default profile (documented)
  for (const e of ['', '   ', '\n']) { const r = decodeSave(e); assert.equal(r.ok, true); assert.equal(r.data.run, null); }
  // checksum-valid structural fuzz: decode never throws, and anything it accepts can be played
  const rng = mulberry32(99);
  let accepted = 0;
  for (let n = 0; n < 400; n++) {
    const copy = JSON.parse(JSON.stringify(o));
    const mutate = (node, depth) => {
      if (node === null || typeof node !== 'object') return;
      const keys = Object.keys(node);
      const key = keys[Math.floor(rng() * keys.length)];
      if (key === undefined) return;
      const v = node[key];
      if (depth > 0 && typeof v === 'object' && v !== null && rng() < 0.7) return mutate(v, depth - 1);
      const choices = [-1, 1e9, 0.5, null, 'x', [], {}, true, NaN, v];
      const pick = choices[Math.floor(rng() * choices.length)];
      if (Array.isArray(node) && rng() < 0.15) node.splice(Number(key), 1); else node[key] = pick;
    };
    mutate(copy, 3 + Math.floor(rng() * 3));
    let r;
    assert.doesNotThrow(() => { r = decodeSave(seal(copy)); }, `fuzz ${n}`);
    if (r.ok) {
      accepted++;
      if (r.data.match && r.data.run) {
        const mc = restoreMatch(r.data.match, matchSkills(r.data.run));
        for (let s = 0; s < 40 && whoActs(mc); s++) act(mc, rng);
      }
      assert.doesNotThrow(() => encodeSave(r.data), `re-encode of accepted fuzz ${n}`);
    }
  }
  console.log(`save-verify: fuzz accepted ${accepted} of 400 mutated saves`);
});

test('size of late-game saves: 120 states incl. 4 seats with castles and many ogres', () => {
  const sizes = [];
  let four = 0;
  let maxOgres = 0;
  let maxCastles = 0;
  let maxWrappedNoDrop = 0;
  let falls = 0;
  const runs = matchRuns(1500).filter((r) => matchSetup(r, 0).players === 4).slice(0, 40);
  assert.ok(runs.length >= 4, 'found 4-seat boards');
  for (const [i, run] of runs.entries()) {
    // every other board is a stress case: the person is rich (300 extra start coins) so ogres and castles pile up
    const setup = matchSetup(run, 0);
    const rich = i % 2 === 1 ? { ...setup.config, maxRounds: 60, seatMods: { 0: { ...(setup.config.seatMods?.[0] ?? {}), startCoins: 300 } } } : setup.config;
    const m = createMatch({ seed: run.seed + run.boardIndex * 101, players: setup.players, personas: setup.personas, skills: setup.skills, config: rich });
    const drv = mulberry32(i + 1);
    let k = 0;
    while (whoActs(m) && k < 700) {
      act(m, drv, true);
      drainEvents(m);
      k++;
      if (k < 30 || k % 3 !== 0) continue;
      const profile = { ...defaultProfile(), gems: 99, ownedItemIds: PERMANENT_ITEMS.map((x) => x.id), ownedPawnSkinIds: PAWN_SKINS.slice(1).map((x) => x.id), pawnSkinId: PAWN_SKINS[1].id, lessonDone: true, runsStarted: 30, runsWon: 9, settledRun: '9999:99' };
      const full = { ...run, history: run.history, ownedPowerUpIds: POWER_UPS.map((x) => x.id), ownedItemIds: PERMANENT_ITEMS.map((x) => x.id) };
      const snap = snapshotMatch(m);
      let text;
      try { text = encodeSave(saveFromRun(profile, run, snap)); } catch (e) { assert.fail(`encode threw ${e.message}`); }
      const res = decodeSave(text);
      assert.equal(res.ok, true);
      if (res.data.match === null) falls++;
      const w = wrapped(text);
      sizes.push(w);
      if (res.data.match !== null) maxWrappedNoDrop = Math.max(maxWrappedNoDrop, w);
      four++;
      maxOgres = Math.max(maxOgres, m.game.reinforced.length);
      maxCastles = Math.max(maxCastles, (m.game.castles ?? []).length);
      void full;
    }
  }
  sizes.sort((a, b) => a - b);
  console.log(`save-verify: ${sizes.length} 4-seat late-game states, wrapped size min ${sizes[0]} median ${sizes[sizes.length >> 1]} max ${sizes[sizes.length - 1]}; max ogres ${maxOgres}, max castles ${maxCastles}; ${falls} fell back to no match; max wrapped with match ${maxWrappedNoDrop}`);
  assert.ok(sizes.length >= 100, `sample of ${sizes.length} (need 100)`);
  assert.ok(sizes[sizes.length - 1] <= 10000, 'wrapped save stays inside the 10,000 character limit');
});

test('DcHud save wiring (text check): no write before load, run end clears the run, scrimmage/tutorial never write', () => {
  const hud = read('scripts/DcHud.ts');
  const comp = read('scripts/DcGameComponent.ts');
  assert.match(hud, /private saveRun\(\)[\s\S]*?this\.tut !== null\) return;/);
  assert.match(hud, /this\.writeSave\(null, null\)/);
  assert.match(comp, /Refused until the load has finished/);
});
