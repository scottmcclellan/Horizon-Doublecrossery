import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, drainEvents, matchResult as playResult } from '../scripts/core/matchController.ts';
import {
  createRun, runNext, chooseNode, matchResult, buyPowerUp, buyCoinPurse, leaveStop, matchSetup, stopOffers, mulberry32,
  createLessonMatch, encodeSave, decodeSave, defaultSave, defaultProfile, snapshotMatch, restoreMatch, saveFromRun, profileAfterRun, createRunFromProfile,
  SAVE_MAX_CHARS, SAVE_VERSION, PERMANENT_ITEMS, PAWN_SKINS, POWER_UPS, RUN_BOARD_COUNT, mapIdForSeed,
} from '../scripts/core/runData.ts';

const rt = (x) => JSON.parse(JSON.stringify(x));
// Saves end with an 8-hex FNV-1a checksum of the JSON; these helpers read and re-seal edited JSON.
const unseal = (t) => JSON.parse(t.slice(0, -8));
const seal = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, "0"); };

function humanIntent(m, rng) {
  const o = humanOptions(m);
  const p = o[Math.floor(rng() * o.length)];
  if (p.type === 'bribe') return { type: 'bribe', amount: p.min };
  if (p.type === 'siege') return { type: 'siege', from: p.from, to: p.to };
  if (p.type === 'thief') return { type: 'thief', target: p.target };
  return p;
}

// One act of the match with a decision policy fed by `rng` (so two copies fed equal rngs act identically).
function act(m, rng) {
  const a = whoActs(m);
  if (a.human) {
    const r = applyHuman(m, humanIntent(m, rng));
    assert.ok(r.ok, r.reason);
    return r.events;
  }
  return stepAi(m);
}

/** Random run states: every board, stops, won, lost, purchases. Returns {run, label}. */
function randomRuns(count) {
  const out = [];
  for (let seed = 1; out.length < count; seed++) {
    const rng = mulberry32(seed * 31 + 5);
    const prof = { ...defaultProfile(), gems: Math.floor(rng() * 40), ownedItemIds: rng() < 0.3 ? [PERMANENT_ITEMS[0].id] : [], runsStarted: rng() < 0.2 ? 0 : 3 };
    let s = createRunFromProfile(seed, prof);
    const stopAt = 1 + Math.floor(rng() * 20);
    for (let i = 0; i < stopAt && s.status === 'playing'; i++) {
      out.push(s);
      const nx = runNext(s);
      if (nx.kind === 'match') s = matchResult(s, { won: rng() < 0.85, siegeWins: Math.floor(rng() * 3), goldEarned: Math.floor(rng() * 25) });
      else if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.floor(rng() * nx.options.length)].id);
      else {
        const offers = stopOffers(s).entries;
        for (const e of offers) {
          if (rng() < 0.5 && !e.owned && e.affordable && s.favors >= e.price) {
            s = e.kind === 'powerup' ? buyPowerUp(s, e.id) : buyCoinPurse(s);
          }
        }
        s = leaveStop(s);
      }
    }
    out.push(s);
  }
  return out.slice(0, count);
}

test('200 varied run states round trip deep-equal and fit; sizes reported', () => {
  const runs = randomRuns(200);
  const sizes = [];
  const kinds = new Set();
  for (const run of runs) {
    const profile = { ...defaultProfile(), gems: 7, ownedItemIds: [PERMANENT_ITEMS[0].id], ownedPawnSkinIds: [], pawnSkinId: 'basic', lessonDone: true, runsStarted: 2, runsWon: 1 }; // every old skin is retired, only 'basic' exists
    const data = saveFromRun(profile, run, null);
    const text = encodeSave(data);
    assert.ok(text.length <= SAVE_MAX_CHARS);
    sizes.push(text.length);
    const r = decodeSave(text);
    assert.equal(r.ok, true);
    assert.deepEqual(r.data, data);
    assert.deepEqual(r.notes, []);
    kinds.add(`${run.boardIndex}:${run.position.phase}:${run.status}`);
  }
  const bs = new Set(runs.map((r) => r.boardIndex));
  for (let b = 1; b <= RUN_BOARD_COUNT; b++) assert.ok(bs.has(b), `board ${b} covered`);
  assert.ok(runs.some((r) => r.status === 'won'));
  assert.ok(runs.some((r) => r.status === 'lost'));
  assert.ok(runs.some((r) => r.position.phase === 'stop'));
  assert.ok(runs.some((r) => r.position.phase === 'choose'));
  assert.ok(runs.some((r) => r.history.some((h) => h.type === 'buy' || h.type === 'take')));
  sizes.sort((a, b) => a - b);
  console.log(`run-only save sizes: min ${sizes[0]} median ${sizes[100]} max ${sizes[199]}`);
});

test('a run on its seed-chosen branch map round trips and a won run round trips', () => {
  let s = createRunFromProfile(11, defaultProfile());
  assert.equal(s.mapId, mapIdForSeed(11));
  for (let i = 0; i < 30 && s.status === 'playing'; i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') s = matchResult(s, { won: true, siegeWins: 1, goldEarned: 5 });
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  assert.equal(s.status, 'won');
  const data = saveFromRun(defaultProfile(), s, null);
  assert.deepEqual(decodeSave(encodeSave(data)).data, data);
});

test('a decoded run keeps working to the end', () => {
  for (let seed = 1; seed <= 40; seed++) {
    const rng = mulberry32(seed);
    let s = createRunFromProfile(seed, { ...defaultProfile(), runsStarted: 1 });
    let guard = 0;
    while (s.status === 'playing' && guard++ < 100) {
      const back = decodeSave(encodeSave(saveFromRun(defaultProfile(), s, null)));
      assert.equal(back.ok, true);
      s = back.data.run;
      const nx = runNext(s);
      if (nx.kind === 'match') { assert.ok(matchSetup(s).players >= 2); s = matchResult(s, { won: true, siegeWins: 1, goldEarned: 6 }); }
      else if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.floor(rng() * nx.options.length)].id);
      else { const aff = stopOffers(s).entries.filter((e) => e.kind === 'powerup' && e.affordable); if (aff.length) s = buyPowerUp(s, aff[0].id); s = leaveStop(s); }
    }
    assert.equal(s.status, 'won');
  }
});

test('empty and whitespace text decode to the default save', () => {
  assert.deepEqual(decodeSave('').data, defaultSave());
  assert.deepEqual(decodeSave('  \n').data, defaultSave());
  assert.deepEqual(decodeSave(encodeSave(defaultSave())).data, defaultSave());
});

test('bad text never throws: rejected', () => {
  const good = encodeSave(saveFromRun(defaultProfile(), createRun(3), null));
  const cases = [
    'not json', '{', good.slice(0, good.length - 5), good.slice(0, 10), 'null', '[]', '12', '"x"', '{}', '{"v":3,"p":[0,[],[],"basic",0,0,0]}',
    '{"v":1}', '{"v":1,"p":"x"}', '{"v":1,"p":[0,[],[]]}', '{"v":1,"p":{"gems":1}}', '{"v":1,"p":[-1,[],[],"basic",0,0,0]}',
    '{"v":1,"p":[1.5,[],[],"basic",0,0,0]}', '{"v":1,"p":[1e999,[],[],"basic",0,0,0]}', '{"v":1,"p":["3",[],[],"basic",0,0,0]}',
    '{"v":1,"p":[0,"x",[],"basic",0,0,0]}', '{"v":1,"p":[0,[1],[],"basic",0,0,0]}', '{"v":1,"p":[0,[],[],"basic",2,0,0]}',
    '{"v":1,"p":[0,[],[],"basic",0,-3,0]}', 'x'.repeat(SAVE_MAX_CHARS + 1),
  ];
  for (const t of cases) {
    let r;
    assert.doesNotThrow(() => { r = decodeSave(t); }, t.slice(0, 40));
    assert.equal(r.ok, false, t.slice(0, 60));
    assert.equal(typeof r.reason, 'string');
  }
  assert.doesNotThrow(() => decodeSave(undefined));
  assert.doesNotThrow(() => decodeSave(5));
  assert.equal(decodeSave(null).ok, false);
});

test('truncating a real save at every length never throws', () => {
  const m = createMatch({ seed: 3, players: 3 });
  for (let i = 0; i < 20; i++) act(m, mulberry32(i));
  drainEvents(m);
  const text = encodeSave(saveFromRun(defaultProfile(), createRun(3), null));
  for (let n = 0; n < text.length; n += 3) assert.doesNotThrow(() => decodeSave(text.slice(0, n)));
});

test('bad run numbers are rejected', () => {
  const base = rt(encodeSaveObj(createRun(5)));
  const patch = (i, v) => { const o = rt(base); o.r[i] = v; return seal(o); };
  for (const [i, v] of [[2, 0], [2, 9], [2, 2.5], [6, -1], [6, 'x'], [6, null], [7, -2], [7, 1e999], [0, -1], [0, 5000000000], [5, 5], [5, -1]]) {
    const r = decodeSave(patch(i, v));
    assert.equal(r.ok, false, `r[${i}]=${v}`);
  }
  assert.equal(decodeSave(patch(6, 1e999 === Infinity ? 1e9 + 1 : 0)).ok, false);
  const o = rt(base); o.r = o.r.slice(0, 5);
  assert.equal(decodeSave(seal(o)).ok, false);
});

function encodeSaveObj(run, profile = defaultProfile()) {
  return unseal(encodeSave(saveFromRun(profile, run, null)));
}

test('unknown ids: profile ids dropped, run with unknown item ids stripped, other unknown ids drop the run, profile kept', () => {
  const o = encodeSaveObj(createRun(5));
  o.p[0] = 9; o.p[1] = ['gone', PERMANENT_ITEMS[1].id, PERMANENT_ITEMS[1].id]; o.p[2] = ['nope']; o.p[3] = 'nope';
  let r = decodeSave(seal(o));
  assert.equal(r.ok, true);
  assert.deepEqual(r.data.profile.ownedItemIds, [PERMANENT_ITEMS[1].id], 'unknown dropped; a one-level item listed twice keeps one copy');
  assert.deepEqual(r.data.profile.ownedPawnSkinIds, []);
  assert.equal(r.data.profile.pawnSkinId, 'basic');
  assert.equal(r.data.profile.gems, 9);
  assert.notEqual(r.data.run, null);

  // unknown permanent-item ids no longer drop the run: they are stripped and the run is kept
  const kept = rt(o); kept.r[9] = ['ghost', PERMANENT_ITEMS[1].id, 'ghost'];
  r = decodeSave(seal(kept));
  assert.equal(r.ok, true);
  assert.notEqual(r.data.run, null, 'a run holding an unknown item id is kept');
  assert.deepEqual(r.data.run.ownedItemIds, [PERMANENT_ITEMS[1].id], 'the unknown id is stripped');
  assert.equal(matchSetup(r.data.run).players >= 2, true, 'a stripped run still sets up its match');

  const bads = [[8, ['ghost']], [13, ['b1:ghost']], [13, ['s1:ghost']]];
  for (const [i, v] of bads) {
    const p = rt(o); p.r[i] = v;
    r = decodeSave(seal(p));
    assert.equal(r.ok, true, `r[${i}]`);
    assert.equal(r.data.run, null);
    assert.equal(r.data.profile.gems, 9);
    assert.ok(r.notes.length >= 1);
  }
  const p = rt(o); p.r[3] = 's'; p.r[4] = 'nowhere';
  r = decodeSave(seal(p));
  assert.equal(r.ok, true); assert.equal(r.data.run, null);
  const q = rt(o); q.r[12] = 'w';
  r = decodeSave(seal(q));
  assert.equal(r.ok, true); assert.equal(r.data.run, null);
});

test('helpers: profileAfterRun, createRunFromProfile', () => {
  const p0 = defaultProfile();
  const first = createRunFromProfile(1, p0);
  assert.equal(first.mapId, mapIdForSeed(1));
  let s = createRunFromProfile(2, { ...p0, runsStarted: 1, gems: 30, ownedItemIds: [PERMANENT_ITEMS[0].id], pawnSkinId: 'basic' });
  assert.equal(s.gems, 30);
  assert.deepEqual(s.ownedItemIds, [PERMANENT_ITEMS[0].id]);
  // pawn skins owned out of run carry into the run and back into the profile
  // (the shipped skins are all retired, so a stand-in id proves the pure carry; decode then drops the unknown id with no gem change)
  const base = { ...p0, runsStarted: 1, gems: 100, ownedPawnSkinIds: ['hero-test'], pawnSkinId: 'hero-test' };
  const r = createRunFromProfile(3, base);
  assert.equal(r.pawnSkinId, 'hero-test');
  assert.deepEqual(r.ownedPawnSkinIds, ['basic', 'hero-test']);
  const after = profileAfterRun(base, r);
  assert.equal(after.gems, r.gems);
  assert.equal(after.pawnSkinId, 'hero-test');
  assert.ok(after.ownedPawnSkinIds.includes('hero-test'));
  assert.equal(after.runsStarted, 2);
  const reloaded = decodeSave(encodeSave(saveFromRun(after, null, null))).data.profile;
  assert.deepEqual(reloaded, { ...after, ownedPawnSkinIds: [], pawnSkinId: 'basic' });
  assert.equal(reloaded.gems, after.gems);
});

test('match snapshot: restore + continue is identical for 30 matches incl. the lesson', () => {
  for (let i = 0; i < 30; i++) {
    const seed = 100 + i;
    const rng0 = mulberry32(seed);
    let m;
    if (i % 5 === 0) m = createLessonMatch();
    else {
      const run = createRun(seed);
      let r = run;
      const toBoard = 1 + (i % RUN_BOARD_COUNT);
      while (r.boardIndex < toBoard) {
        const nx = runNext(r);
        r = nx.kind === 'match' ? matchResult(r, { won: true }) : nx.kind === 'choose' ? chooseNode(r, nx.options[0].id) : leaveStop(r);
      }
      const s = matchSetup(r);
      m = createMatch({ seed, players: s.players, personas: s.personas, config: s.config });
    }
    const cutAt = Math.floor(rng0() * 40);
    const drv = mulberry32(seed + 999);
    for (let k = 0; k < cutAt && whoActs(m); k++) act(m, drv);
    drainEvents(m);
    const snap = restoreSnapshotText(snapshotMatch(m));
    const copy = restoreMatch(snap);
    assert.deepEqual(copy.game, m.game);
    const rngA = mulberry32(seed + 5000);
    const rngB = mulberry32(seed + 5000);
    const evA = [], evB = [];
    for (let k = 0; k < 400 && whoActs(m); k++) { evA.push(...act(m, rngA)); evB.push(...act(copy, rngB)); }
    assert.deepEqual(evB, evA);
    assert.deepEqual(copy.game, m.game);
    assert.deepEqual(copy.botRng, m.botRng);
    assert.equal(copy.step, m.step);
    assert.deepEqual(playResult(copy), playResult(m));
  }
});

function restoreSnapshotText(snap) {
  return JSON.parse(JSON.stringify(snap));
}

test('full save with a mid-match snapshot: sizes over 2-4 seats, 12/16/20 spaces, several points; fallback when too big', () => {
  const sizes = [];
  const matchSizes = [];
  for (const len of [12, 16, 20]) for (const n of [2, 3, 4]) for (const seed of [1, 2, 3]) {
    const m = createMatch({ seed, players: n, config: { boardLen: len, maxRounds: 30 } });
    const drv = mulberry32(seed);
    let k = 0;
    while (whoActs(m) && k++ < 600) {
      act(m, drv);
      drainEvents(m);
      if (k % 7 !== 0) continue;
      // the match belongs to a run in phase 'match' with n seats: use a run whose current board has n seats
      const run = runWithSeats(n);
      const snap = snapshotMatch(m);
      matchSizes.push(JSON.stringify(snap).length);
      const profile = { ...defaultProfile(), gems: 99, ownedItemIds: PERMANENT_ITEMS.map((i) => i.id), ownedPawnSkinIds: PAWN_SKINS.slice(1).map((i) => i.id), pawnSkinId: 'basic', lessonDone: true, runsStarted: 12, runsWon: 5 };
      const text = encodeSave(saveFromRun(profile, run, snap));
      assert.ok(text.length <= SAVE_MAX_CHARS);
      sizes.push(text.length);
    }
  }
  sizes.sort((a, b) => a - b); matchSizes.sort((a, b) => a - b);
  const med = (a) => a[Math.floor(a.length / 2)];
  console.log(`match snapshot sizes (n=${matchSizes.length}): min ${matchSizes[0]} median ${med(matchSizes)} max ${matchSizes[matchSizes.length - 1]}`);
  console.log(`full save sizes with match (n=${sizes.length}): min ${sizes[0]} median ${med(sizes)} max ${sizes[sizes.length - 1]}`);
  assert.ok(sizes[sizes.length - 1] < SAVE_MAX_CHARS - 2000, 'margin of 2000 characters');
});

function runWithSeats(n) {
  for (let seed = 1; seed < 500; seed++) {
    let r = createRun(seed);
    for (let g = 0; g < 40 && r.status === 'playing'; g++) {
      const nx = runNext(r);
      if (nx.kind === 'match') {
        if (matchSetup(r).players === n) return r;
        r = matchResult(r, { won: true, goldEarned: 4 });
      } else if (nx.kind === 'choose') r = chooseNode(r, nx.options[0].id);
      else r = leaveStop(r);
    }
  }
  throw new Error('no run board with ' + n + ' seats');
}

test('save with a match snapshot round trips; wrong-seat or wrong-phase match is dropped; oversize match falls back', () => {
  let run = createRun(21);
  const s = matchSetup(run);
  const m = createMatch({ seed: 21, players: s.players, personas: s.personas, config: s.config });
  const drv = mulberry32(2);
  for (let k = 0; k < 6 && whoActs(m); k++) act(m, drv);
  drainEvents(m);
  const snap = snapshotMatch(m);
  const data = saveFromRun(defaultProfile(), run, snap);
  const r = decodeSave(encodeSave(data));
  assert.equal(r.ok, true);
  assert.deepEqual(r.data, data);
  // run between boards: match dropped
  const mid = matchResult(run, { won: true });
  const o = unseal(encodeSave(saveFromRun(defaultProfile(), mid, null)));
  o.m = unseal(encodeSave(data)).m;
  const r2 = decodeSave(seal(o));
  assert.equal(r2.ok, true); assert.equal(r2.data.match, null); assert.ok(r2.notes.length);
  // garbage match: dropped, run kept
  const o3 = unseal(encodeSave(data));
  for (const bad of [[0, [1], 0, {}], [9, [1, 2], 0, o3.m[3]], 'x', [0, [1, 2], -1, o3.m[3]], [0, [1, 2], 0, { players: [], spaces: [], config: {}, rng: 1 }]]) {
    const o4 = JSON.parse(JSON.stringify(o3)); o4.m = bad;
    const r4 = decodeSave(seal(o4));
    assert.equal(r4.ok, true); assert.equal(r4.data.match, null); assert.notEqual(r4.data.run, null);
  }
  // oversize match: encode falls back to match null with a note
  const big = rt(snap);
  big.g.stats.padding = 'x'.repeat(9000);
  const text = encodeSave(saveFromRun(defaultProfile(), run, big));
  assert.ok(text.length <= SAVE_MAX_CHARS);
  const r5 = decodeSave(text);
  assert.equal(r5.ok, true); assert.equal(r5.data.match, null); assert.notEqual(r5.data.run, null);
  assert.ok(r5.notes.some((x) => x.includes('too large')));
  // a save that cannot fit even without the match throws a clear error
  const huge = saveFromRun(defaultProfile(), run, null);
  huge.profile.ownedItemIds = Array.from({ length: 64 }, () => 'x'.repeat(200));
  assert.throws(() => encodeSave(huge), /over the 9000 limit/);
});

test('the save version is 2; an old version-1 save is rejected like any version mismatch (no throw, no crash)', () => {
  assert.equal(SAVE_VERSION, 2);
  const o = encodeSaveObj(createRun(5));
  assert.equal(o.v, 2);
  const old = { ...o, v: 1 };
  let r;
  assert.doesNotThrow(() => { r = decodeSave(seal(old)); });
  assert.equal(r.ok, false);
  assert.match(r.reason, /unsupported save version 1/);
  assert.equal(decodeSave(seal({ v: 1, p: [0, [], [], 'basic', 0, 0, 0] })).ok, false);
});

test('a saved run stores only seed, mapId, visited path and the pending choice', () => {
  let s = matchResult(createRun(5), { won: true });
  assert.equal(s.position.phase, 'choose');
  const o = encodeSaveObj(s);
  assert.equal(o.r[1], s.mapId);
  assert.deepEqual(o.r[2], s.visited);
  assert.equal(o.r[3], 'c');
  const back = decodeSave(seal(o));
  assert.equal(back.ok, true);
  assert.deepEqual(back.data.run, s);
  // a path that does not fit the map drops the run, keeps the profile
  const bad = rt(o); bad.r[2] = ['n1', 'n6'];
  const r = decodeSave(seal(bad));
  assert.equal(r.ok, true); assert.equal(r.data.run, null); assert.ok(r.notes.length);
});

test('a saved run holding the retired minotaur skin id is kept with the basic pawn', () => {
  const base = encodeSaveObj(createRun(5), { ...defaultProfile(), gems: 9 });
  const variants = {
    current: (o) => { o.r[10] = 'minotaur'; o.r[14] = ['basic', 'minotaur']; },
    owned: (o) => { o.r[14] = ['basic', 'minotaur', 'wyrm']; },
    history: (o) => { o.r[13] = ['b1:minotaur']; },
    all: (o) => { o.r[10] = 'minotaur'; o.r[14] = ['basic', 'minotaur']; o.r[13] = ['b1:minotaur', 't1:minotaur']; o.p[2] = ['minotaur']; o.p[3] = 'minotaur'; },
  };
  for (const [name, edit] of Object.entries(variants)) {
    const o = rt(base); edit(o);
    const r = decodeSave(seal(o));
    assert.equal(r.ok, true, name);
    assert.notEqual(r.data.run, null, `${name}: run kept`);
    assert.equal(r.data.run.pawnSkinId, 'basic', name);
    assert.equal(r.data.run.ownedPawnSkinIds.includes('minotaur'), false, name);
    assert.ok(r.data.run.ownedPawnSkinIds.includes('basic'), name);
    assert.equal(r.data.run.gems, createRun(5).gems, `${name}: run gems unchanged`);
    assert.equal(r.data.profile.gems, 9, `${name}: profile gems unchanged`);
    assert.equal(r.data.profile.pawnSkinId, 'basic', name);
    assert.deepEqual(r.data.profile.ownedPawnSkinIds, [], name);
    // re-encoding the decoded save round-trips
    const again = decodeSave(encodeSave(r.data));
    assert.equal(again.ok, true, name);
    assert.deepEqual(again.data, r.data, name);
  }
  const owned = rt(base); variants.owned(owned);
  assert.deepEqual(decodeSave(seal(owned)).data.run.ownedPawnSkinIds, ['basic'], 'wyrm is retired too, so only basic stays');
  // other unknown history refs still drop the run
  const bad = rt(base); bad.r[13] = ['b1:ghost'];
  assert.equal(decodeSave(seal(bad)).data.run, null);
});
