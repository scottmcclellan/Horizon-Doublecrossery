import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, drainEvents, matchResult as playResult } from '../scripts/core/matchController.ts';
import {
  createRun, runNext, chooseNode, matchResult, buyPowerUp, takePowerUp, buyItem, buyPawnSkin, leaveStop, matchSetup, stopOffers, mulberry32,
  createLessonMatch, encodeSave, decodeSave, defaultSave, defaultProfile, snapshotMatch, restoreMatch, saveFromRun, profileAfterRun, createRunFromProfile, favorGems,
  SAVE_MAX_CHARS, PERMANENT_ITEMS, PAWN_SKINS, POWER_UPS, matchSkills, RUN_BOARD_COUNT, mapIdForSeed, runMap, runNode, stopAfterBoard, SAVE_VERSION,
} from '../scripts/core/runData.ts';

const stats = { maxLen: 0, maxLenWhat: '' };
const noteSize = (t, what) => { if (t.length > stats.maxLen) { stats.maxLen = t.length; stats.maxLenWhat = what; } };

function pick(rnd, a) { return a[Math.floor(rnd() * a.length)]; }

// ---- run generation ----
function tryBuy(s, rnd) {
  try {
    const off = stopOffers(s);
    for (const e of off.entries) {
      if (rnd() < 0.6) continue;
      try {
        if (e.kind === 'powerup') s = off.kind === 'shop' || s.position.phase === 'stop' ? (stopKind(s) === 'shop' ? buyPowerUp(s, e.id) : takePowerUp(s, e.id)) : s;
        else if (e.kind === 'item') s = buyItem(s, e.id);
        else if (e.kind === 'pawn') s = buyPawnSkin(s, e.id);
      } catch { /* not affordable etc. */ }
    }
  } catch { /* ignore */ }
  return s;
}
function stopKind(s) { return stopAfterBoard(s.seed, s.boardIndex).kind; }

/** Walks a run for `steps` transitions, randomly. */
function randomRun(seed, steps, _unused, richGems) {
  const rnd = mulberry32(seed * 977 + 13);
  let s = createRun(seed);
  s.gems = richGems ? 200 : Math.floor(rnd() * 5);
  s.gold = richGems ? 500 : 0;
  for (let i = 0; i < steps && s.status === 'playing'; i++) {
    const n = runNext(s);
    if (n.kind === 'match') s = matchResult(s, { won: rnd() > 0.06, siegeWins: Math.floor(rnd() * 3), goldEarned: Math.floor(rnd() * 20) + (rnd() < 0.3 ? 0.5 : 0) });
    else if (n.kind === 'choose') s = chooseNode(s, pick(rnd, n.options).id);
    else if (n.kind === 'shop' || n.kind === 'powerup') { s = tryBuy(s, rnd); s = leaveStop(s); }
    else break;
    if (rnd() < 0.3 && s.status === 'playing' && s.position.phase === 'stop') s = tryBuy(s, rnd);
  }
  return s;
}

// ---- structural validity ----
const isInt = (n, lo, hi) => Number.isInteger(n) && n >= lo && n <= hi;
function validSave(d, ctx) {
  const where = (m) => `${ctx}: ${m}`;
  assert.equal(d.v, 2);
  const p = d.profile;
  assert.ok(isInt(p.gems, 0, 1e9), where('gems'));
  assert.ok(isInt(p.runsStarted, 0, 1e9) && isInt(p.runsWon, 0, 1e9));
  assert.equal(typeof p.lessonDone, 'boolean');
  for (const id of p.ownedItemIds) assert.ok(PERMANENT_ITEMS.some((i) => i.id === id));
  for (const id of p.ownedPawnSkinIds) assert.ok(PAWN_SKINS.some((i) => i.id === id));
  assert.ok(p.pawnSkinId === 'basic' || p.ownedPawnSkinIds.includes(p.pawnSkinId));
  if (d.run === null) { assert.equal(d.match, null, where('match without run')); return; }
  const r = d.run;
  assert.ok(isInt(r.boardIndex, 1, RUN_BOARD_COUNT));
  assert.ok(isInt(r.seed, 0, 4294967295));
  assert.ok(Number.isFinite(r.gold) && r.gold >= 0 && isInt(r.gems, 0, 1e9));
  assert.ok(['playing', 'won', 'lost'].includes(r.status));
  assert.ok(['match', 'choose', 'stop', 'done'].includes(r.position.phase));
  assert.equal(r.visited.length, r.boardIndex);
  assert.equal(r.mapId, mapIdForSeed(r.seed));
  assert.ok(isInt(r.position.picks, 0, 9));
  assert.ok(runNode(r));
  if (r.position.phase === 'match') assert.equal(r.position.nodeId, runNode(r).id);
  if (r.position.phase === 'stop') assert.equal(r.position.nodeId, stopAfterBoard(r.seed, r.boardIndex).id);
  if (r.position.phase === 'done') assert.notEqual(r.status, 'playing');
  if (r.status !== 'playing') assert.equal(r.position.phase, 'done');
  for (const id of r.ownedPowerUpIds) assert.ok(POWER_UPS.some((i) => i.id === id));
  for (const id of r.ownedItemIds) assert.ok(PERMANENT_ITEMS.some((i) => i.id === id));
  assert.ok(PAWN_SKINS.some((i) => i.id === r.pawnSkinId));
  for (const h of r.history) assert.ok(isInt(h.boardIndex, 1, RUN_BOARD_COUNT));
  if (d.match) {
    assert.equal(r.position.phase, 'match');
    const g = d.match.g;
    assert.equal(g.players.length, matchSetup(r).players);
    assert.ok(isInt(d.match.h, 0, g.players.length - 1));
    assert.equal(d.match.b.length, g.players.length);
  }
}

/** Drives the run to its end using only run transitions; throws on any error. */
function driveRun(run) {
  let s = run;
  for (let guard = 0; guard < 80; guard++) {
    const n = runNext(s);
    if (n.kind === 'end') return s;
    if (n.kind === 'match') { matchSetup(s); s = matchResult(s, { won: guard % 7 !== 6, siegeWins: 0 }); }
    else if (n.kind === 'choose') { assert.ok(n.options.length > 0); s = chooseNode(s, n.options[guard % n.options.length].id); }
    else { stopOffers(s); s = leaveStop(s); }
  }
  throw new Error('run did not end in 80 transitions');
}

// ---- match helpers ----
function policyIntent(m) {
  const o = humanOptions(m);
  const p = o[(Math.imul(m.step + 1, 2654435761) >>> 0) % o.length];
  if (p.type === 'bribe') return { type: 'bribe', amount: p.min };
  if (p.type === 'siege') return { type: 'siege', from: p.from, to: p.to };
  if (p.type === 'thief') return { type: 'thief', target: p.target };
  return p;
}
function act(m) {
  const a = whoActs(m);
  if (a.human) { const r = applyHuman(m, policyIntent(m)); assert.ok(r.ok, r.reason); return r.events; }
  return stepAi(m);
}
function runToBoard(b, seed) {
  const rnd = mulberry32(seed);
  let s = createRun(seed);
  s.gold = 100;
  while (s.boardIndex < b) {
    s = matchResult(s, { won: true, goldEarned: 3 });
    for (let g = 0; g < 8; g++) {
      const n = runNext(s);
      if (n.kind === 'match') break;
      if (n.kind === 'choose') s = chooseNode(s, pick(rnd, n.options.filter((o) => !o.gauntlet)).id);
      else if (n.kind === 'powerup') { const o = stopOffers(s).entries.find((e) => !s.ownedPowerUpIds.includes(e.id)); if (o) s = takePowerUp(s, o.id); s = leaveStop(s); }
      else s = leaveStop(s);
    }
  }
  return s;
}
function newMatch(run, seed) {
  if (run.boardIndex === 1) { const lm = createLessonMatch(); lm.skills = matchSkills(run); return lm; }
  const setup = matchSetup(run, 0);
  return createMatch({ seed, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: setup.config });
}
function playOut(m, cap = 20000) {
  let g = 0;
  const log = [];
  while (playResult(m) === null) { if (++g > cap) throw new Error('match did not end'); log.push(JSON.stringify(act(m))); }
  return log;
}

// ================= 1. fuzz =================
test('1. decodeSave fuzz: never throws, ok results are valid and playable', () => {
  const rnd = mulberry32(424242);
  const bases = [];
  // valid saves, with and without matches
  for (let i = 0; i < 30; i++) {
    const run = randomRun(i + 1, 3 + (i % 20), i % 5 === 0, i % 2 === 0);
    const prof = { ...defaultProfile(), gems: i, runsStarted: i % 4 };
    bases.push(encodeSave(saveFromRun(prof, run, null)));
    if (run.status === 'playing' && run.position.phase === 'match') {
      const m = newMatch(run, 900 + i);
      const k = Math.floor(rnd() * 30);
      for (let j = 0; j < k && playResult(m) === null; j++) act(m);
      drainEvents(m);
      bases.push(encodeSave(saveFromRun(prof, run, snapshotMatch(m))));
    }
  }
  bases.push(encodeSave(defaultSave()));
  let total = 0, okCount = 0, failCount = 0, matchKept = 0, runDropped = 0;
  const defects = [];
  const garbage = (n) => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(Math.floor(rnd() * 0xffff)); return s; };
  const deep = (n) => '['.repeat(n) + ']'.repeat(n);
  const inputs = [];
  for (let i = 0; i < 500; i++) inputs.push(garbage(Math.floor(rnd() * 200)));
  inputs.push('null', '[]', '1', '"x"', 'true', '{}', '{"v":1}', '{"v":1,"p":null}', '{"v":1,"p":[]}', '{"v":2,"p":[0,[],[],"basic",0,0,0]}', '{"v":"1","p":[0,[],[],"basic",0,0,0]}',
    deep(2000), '{"a":'.repeat(2000) + '1' + '}'.repeat(2000), 'x'.repeat(100000), '{"v":1,"p":[0,[],[],"basic",0,0,0],"r":null}',
    '{"v":1,"p":[0,[],[],"basic",0,0,0],"r":{}}', '{"v":1,"p":[0,[],[],"basic",0,0,0],"m":[]}', '{"v":1,"p":[0,[],[],"basic",0,0,0],"m":null}',
    '{"__proto__":{"polluted":1},"v":1,"p":[0,[],[],"basic",0,0,0]}', '{"constructor":{"prototype":{"polluted2":1}},"v":1,"p":[0,[],[],"basic",0,0,0]}',
    '{"v":1,"p":[0,["__proto__","constructor","toString"],["hasOwnProperty"],"constructor",0,0,0]}',
    '{"v":1,"p":[1e999,[],[],"basic",0,0,0]}', '{"v":1,"p":[-0,[],[],"basic",0,0,0]}', '{"v":1,"p":[0.5,[],[],"basic",0,0,0]}',
    '  \n\t ', '', '\u0000', '{"v":1,"p":[0,[],[],"basic",0,0,0],"d":1}', '{"v":1,"p":[0,[],[],"basic",0,0,0],"d":1,"r":[1,0,1,"x","",0,0,0,[],[],"basic",0,"p",[]]}');
  // run entries with odd tokens / codes
  const goodP = '"p":[0,[],[],"basic",0,0,0]';
  for (const r of [
    '[1,0,1,"m","",0,0,0,[],[],"basic",0,"p",[]]', '[1,0,1,"__proto__","",0,0,0,[],[],"basic",0,"p",[]]', '[1,0,1,"m","",0,0,0,[],[],"basic",0,"constructor",[]]',
    '[1,0,1,"m","",0,0,0,[],[],"basic",0,"p",["m1w"]]', '[1,0,1,"m","",0,0,0,[],[],"basic",0,"p",["__proto__"]]', '[1,0,1,"m","",0,0,0,[],[],"basic",0,"p",["b1:__proto__"]]',
    '[1,0,1,"m","",0,0,0,[],[],"basic",0,"p",["s1:"]]', '[1,0,1,"m","",0,0,0,[],[],"basic",0,"p",["m099"]]', '[1,0,8,"d","",0,0,0,[],[],"basic",0,"w",[]]', '[1,0,8,"d","",0,0,0,[],[],"basic",0,"p",[]]',
    '[4294967296,0,1,"m","",0,0,0,[],[],"basic",0,"p",[]]', '[1,0,9,"m","",0,0,0,[],[],"basic",0,"p",[]]', '[1,0,1,"f","",0,0,0,[],[],"basic",0,"p",[]]', '[1,1,3,"f","",0,0,0,[],[],"basic",0,"p",[]]',
    '[1,0,3,"s","nope",0,0,0,[],[],"basic",0,"p",[]]', '[1,0,3,"s","",0,0,0,[],[],"basic",0,"p",[]]', '[1,0,1,"m","",0,"5",0,[],[],"basic",0,"p",[]]', '[1,0,1,"m","",0,0.25,0,[],[],"basic",0,"p",[]]',
  ]) inputs.push(`{"v":1,${goodP},"r":${r}}`);
  // mutations of valid saves at every 10th position
  const letters = '0123456789[]{}",:-.abcxyz\\ ';
  for (const base of bases) {
    for (let i = 0; i < base.length; i += 10) {
      inputs.push(base.slice(0, i) + letters[Math.floor(rnd() * letters.length)] + base.slice(i + 1));
      inputs.push(base.slice(0, i) + base.slice(i + 1));
      inputs.push(base.slice(0, i));
    }
  }
  for (const base of bases) inputs.push(base + base.slice(0, 5), base.replace('"v":2', '"v":0'), base.replace('"v":2', '"v":1'));
  const matchBase = bases.find((b) => /"m":\[/.test(b));
  // targeted mutations inside the match part: change numbers
  if (matchBase) for (let i = 0; i < 400; i++) {
    const idx = matchBase.indexOf('"m":[');
    const pos = idx + Math.floor(rnd() * (matchBase.length - idx));
    const ch = matchBase[pos];
    if (/[0-9]/.test(ch)) inputs.push(matchBase.slice(0, pos) + String((Number(ch) + 1 + Math.floor(rnd() * 8)) % 10) + matchBase.slice(pos + 1));
  }
  const playMatchGuard = [];
  for (const text of inputs) {
    total++;
    let res;
    try { res = decodeSave(text); } catch (e) { defects.push(`THROW ${e.message} on ${text.slice(0, 80)}`); continue; }
    assert.ok(res && typeof res.ok === 'boolean');
    if (!res.ok) { failCount++; assert.equal(typeof res.reason, 'string'); continue; }
    okCount++;
    try {
      validSave(res.data, 'fuzz');
      if (res.data.run) driveRun(res.data.run);
      if (res.data.match) {
        matchKept++;
        const m = restoreMatch(res.data.match);
        // a decoded match must play to the end without throwing or hanging
        let g = 0;
        while (playResult(m) === null) { if (++g > 20000) throw new Error('decoded match did not end'); act(m); }
      }
      if (!res.data.run && res.data.profile) { /* ok */ }
      // re-encode then decode again
      const t2 = encodeSave(res.data);
      const r2 = decodeSave(t2);
      assert.ok(r2.ok, 're-decode failed');
      assert.equal(encodeSave(r2.data), t2, 're-encode not stable');
    } catch (e) {
      defects.push(`INVALID/PLAY ${e.message.split('\n')[0]} on ${text.slice(0, 100)}`);
    }
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(({}).polluted2, undefined);
  console.log(`fuzz inputs ${total}, ok ${okCount}, rejected ${failCount}, matches kept+played ${matchKept}, defects ${defects.length}`);
  { const c = {}; for (const d of defects) { const k = d.split(" on ")[0]; c[k] = (c[k]||0)+1; } console.log(JSON.stringify(c, null, 1)); }
  assert.ok(total >= 3000, `only ${total} inputs`);
  assert.equal(defects.length, 0);
});

// ================= 2. round trip =================
test('2. round trip: 300 states, decode(encode(x)) deep-equals x, re-encode byte-identical', () => {
  let n = 0, withMatch = 0, kinds = new Set();
  for (let i = 0; n < 300; i++) {
    const seed = i + 1;
    const rnd = mulberry32(seed * 3 + 1);
    const run = randomRun(seed, Math.floor(rnd() * 24), i % 6 === 0, i % 2 === 0);
    const prof = { ...defaultProfile(), gems: Math.floor(rnd() * 100), runsStarted: Math.floor(rnd() * 5), runsWon: 0, lessonDone: i % 3 === 0,
      ownedItemIds: i % 4 === 0 ? PERMANENT_ITEMS.map((x) => x.id) : [], ownedPawnSkinIds: i % 5 === 0 ? PAWN_SKINS.map((x) => x.id).filter((x) => x !== 'basic') : [] };
    prof.runsWon = Math.min(prof.runsStarted, 1);
    if (prof.ownedPawnSkinIds.length && i % 10 === 0) prof.pawnSkinId = prof.ownedPawnSkinIds[0];
    let match = null;
    if (run.status === 'playing' && run.position.phase === 'match' && i % 2 === 0) {
      const m = newMatch(run, 3000 + seed);
      const k = Math.floor(rnd() * 60);
      for (let j = 0; j < k && playResult(m) === null; j++) act(m);
      drainEvents(m);
      match = snapshotMatch(m);
      withMatch++;
    }
    const data = saveFromRun(prof, run, match);
    const text = encodeSave(data);
    noteSize(text, `roundtrip i=${i} board=${run.boardIndex} match=${!!match}`);
    const d = decodeSave(text);
    assert.ok(d.ok, d.reason);
    if (text.length > 0 && !/"d":1/.test(text)) assert.deepStrictEqual(d.data, data, `state ${i}`);
    assert.deepEqual(d.notes, []);
    assert.equal(encodeSave(d.data), text, `re-encode ${i}`);
    kinds.add(`${run.status}/${run.position.phase}/${match ? 'm' : '-'}`);
    n++;
  }
  console.log(`round trip: ${n} states, ${withMatch} with match; kinds ${[...kinds].sort().join(' ')}`);
});

// ================= 3. mid-match resume =================
test('3. mid-match resume equals the uninterrupted match (30 matches, every board of a normal route)', () => {
  let count = 0, humanPending = 0, lessonPartial = 0;
  for (let b = 1; b <= RUN_BOARD_COUNT; b++) for (let v = 0; v < 5; v++) {
    const seed = 100 * b + v;
    const run = runToBoard(b, seed + 7);
    assert.equal(run.boardIndex, b);
    const ref = newMatch(run, 5000 + seed);
    const refLog = playOut(ref);
    const total = refLog.length;
    // choose snapshot step
    const probe = newMatch(run, 5000 + seed);
    let k;
    const rnd = mulberry32(seed);
    if (v === 0) k = 0;
    else if (v === 1) { // first human-pending decision after a few steps
      k = 0; const p = newMatch(run, 5000 + seed);
      while (playResult(p) === null && !(whoActs(p).human && p.step >= 3)) { act(p); k++; }
    } else if (v === 2) k = Math.floor(total / 2);
    else if (v === 3) k = Math.max(0, total - 1 - Math.floor(rnd() * 3));
    else k = 1 + Math.floor(rnd() * Math.max(1, total - 1));
    if (b === 1 && v === 4) k = 3;
    for (let j = 0; j < k && playResult(probe) === null; j++) act(probe);
    const wasHuman = playResult(probe) === null && whoActs(probe).human;
    if (wasHuman) humanPending++;
    if (b === 1 && k > 0 && k < 6) lessonPartial++;
    drainEvents(probe);
    const data = saveFromRun(defaultProfile(), run, snapshotMatch(probe));
    const text = encodeSave(data);
    noteSize(text, `resume board ${b} v${v} k${k}`);
    assert.ok(!/"d":1/.test(text), `match dropped for size, board ${b} v${v}`);
    const dec = decodeSave(text);
    assert.ok(dec.ok && dec.data.match, `match survived decode board ${b} v${v}: ${JSON.stringify(dec.notes ?? dec.reason)}`);
    const m2 = restoreMatch(dec.data.match, matchSkills(dec.data.run));
    assert.deepStrictEqual(m2.game, probe.game, 'game state equal after restore');
    const tailLog = playOut(m2);
    assert.deepEqual(tailLog, refLog.slice(k), `board ${b} v${v} k=${k} events differ`);
    assert.deepStrictEqual(m2.game, ref.game, 'final state');
    assert.equal(m2.step, ref.step);
    assert.deepEqual(m2.botRng, ref.botRng);
    count++;
  }
  console.log(`resume: ${count} matches OK, ${humanPending} snapshots with human decision pending, ${lessonPartial} lesson snapshots with partly consumed scripted dice`);
  assert.equal(count, RUN_BOARD_COUNT * 5);
});

test('3b. snapshot with pending events throws "drain events first"; after draining it succeeds and resume matches', () => {
  const m = createLessonMatch();
  for (let i = 0; i < 4; i++) act(m);
  assert.ok(m.pending.length > 0, 'pending exists');
  assert.throws(() => snapshotMatch(m), /drain events first/);
  const drained = drainEvents(m);
  assert.ok(drained.length > 0);
  const snap = snapshotMatch(m);
  const m2 = restoreMatch(snap);
  assert.equal(m2.pending.length, 0);
  const a = playOut(m), b = playOut(m2);
  assert.deepEqual(b, a);
  assert.deepStrictEqual(m2.game, m.game);
});

test('3c. a save with its last hex character changed is rejected with reason checksum', () => {
  const text = encodeSave(defaultSave());
  const last = text[text.length - 1];
  const bad = text.slice(0, -1) + (last === '0' ? '1' : '0');
  const res = decodeSave(bad);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'checksum');
});

// ================= 4. size =================
test('4. size limit and over-limit path', () => {
  // largest encodings seen so far across a broad sweep: all boards, long matches at their fullest
  for (let b = 1; b <= RUN_BOARD_COUNT; b++) for (let v = 0; v < 6; v++) {
    const run = runToBoard(b, 77 + b * 5 + v);
    run.ownedPowerUpIds = run.ownedPowerUpIds.length ? run.ownedPowerUpIds : [];
    const m = newMatch(run, 8000 + b * 10 + v);
    let j = 0;
    const log = [];
    while (playResult(m) === null) {
      drainEvents(m);
      const t = encodeSave(saveFromRun({ ...defaultProfile(), ownedItemIds: PERMANENT_ITEMS.map((x) => x.id), ownedPawnSkinIds: PAWN_SKINS.map((x) => x.id).filter((x) => x !== 'basic') }, run, snapshotMatch(m)));
      noteSize(t, `size board ${b} v${v} step ${j}`);
      log.push(t.length);
      act(m); j++;
      if (j > 20000) throw new Error('no end');
    }
  }
  console.log(`largest encoded save over every step of 48 matches: ${stats.maxLen} chars (${stats.maxLenWhat})`);
  assert.ok(stats.maxLen <= SAVE_MAX_CHARS);

  // forced over-limit
  const run = runToBoard(3, 5);
  const m = newMatch(run, 1);
  for (let i = 0; i < 5; i++) act(m);
  drainEvents(m);
  const snap = snapshotMatch(m);
  snap.g.junk = 'x'.repeat(SAVE_MAX_CHARS);
  const data = saveFromRun(defaultProfile(), run, snap);
  let text;
  assert.doesNotThrow(() => { text = encodeSave(data); });
  assert.ok(text.length <= SAVE_MAX_CHARS);
  assert.ok(/"d":1/.test(text) && !/"m":/.test(text));
  const d = decodeSave(text);
  assert.ok(d.ok);
  assert.equal(d.data.match, null);
  assert.ok(d.data.run);
  assert.ok(d.notes.some((n) => /too large/.test(n)), JSON.stringify(d.notes));
  assert.equal(d.data.run.boardIndex, 3);
  driveRun(d.data.run);
  // even the match-less save too big: documented clear throw
  const fat = { ...defaultProfile(), ownedItemIds: [] };
  fat.ownedItemIds = new Array(2000).fill('some-long-id-here-xxxxxxxxxxxxxxxx');
  assert.throws(() => encodeSave({ v: 2, profile: fat, run: null, match: null }), /limit/);
  // over-limit text rejected on decode
  assert.equal(decodeSave('x'.repeat(SAVE_MAX_CHARS + 1)).ok, false);
  // run with huge history: length in range?
  const rr = randomRun(9, 40, false, true);
  const t = encodeSave(saveFromRun(defaultProfile(), rr, null));
  noteSize(t, 'bare run');
});

// ================= 5. version / pollution =================
test('5. version handling and prototype pollution', () => {
  const good = encodeSave(saveFromRun(defaultProfile(), createRun(5), null));
  for (const v of [0, 1, -1, 1.5, '2', null, 99]) {
    const r = decodeSave(good.replace('"v":2', `"v":${JSON.stringify(v)}`));
    assert.equal(r.ok, false, `v=${v}`);
  }
  assert.equal(decodeSave(good.replace('"v":2,', '')).ok, false);
  const before = Object.getOwnPropertyNames(Object.prototype).sort().join();
  const evil = [
    '{"__proto__":{"isAdmin":true},"v":1,"p":[0,[],[],"basic",0,0,0]}',
    '{"v":1,"p":[0,[],[],"basic",0,0,0],"r":{"__proto__":{"isAdmin":true}}}',
    '{"v":1,"p":[0,[],[],"basic",0,0,0],"m":{"__proto__":{"isAdmin":true}}}',
    '{"v":1,"p":{"__proto__":{"isAdmin":true}}}',
    '{"v":1,"p":[0,[],[],"basic",0,0,0],"__proto__":{"v":2},"constructor":{"prototype":{"isAdmin":true}}}',
  ];
  for (const e of evil) decodeSave(e);
  // a match whose game state carries __proto__ keys
  const run = runToBoard(2, 3);
  const m = newMatch(run, 2);
  const text = encodeSave(saveFromRun(defaultProfile(), run, snapshotMatch(m)));
  const poisoned = text.replace('"config":{', '"config":{"__proto__":{"isAdmin":true},');
  assert.notEqual(poisoned, text);
  const r = decodeSave(poisoned);
  if (r.ok && r.data.match) { const mm = restoreMatch(r.data.match); while (playResult(mm) === null) act(mm); }
  assert.equal(({}).isAdmin, undefined);
  assert.equal(Object.getOwnPropertyNames(Object.prototype).sort().join(), before);
  console.log(`poisoned game config: decode ok=${r.ok} matchKept=${r.ok && !!r.data.match}`);
});

// ================= 6. profile / run =================
test('6. profileAfterRun and createRunFromProfile', () => {
  // every run is on the branch map its seed picks
  const p0 = defaultProfile();
  const r0 = createRunFromProfile(11, p0);
  assert.equal(r0.mapId, mapIdForSeed(11));
  const r1 = createRunFromProfile(11, { ...p0, runsStarted: 1 });
  assert.deepStrictEqual(runMap(r1), runMap(r0));

  // won run with purchases carries gems/items/skins
  let s = createRunFromProfile(21, { ...p0, gems: 50, ownedItemIds: [PERMANENT_ITEMS[0].id] });
  assert.equal(s.gems, 50);
  assert.ok(s.ownedItemIds.includes(PERMANENT_ITEMS[0].id));
  s.gold = 999;
  let bought = [];
  for (let g = 0; g < 200 && s.status === 'playing'; g++) {
    const n = runNext(s);
    if (n.kind === 'match') s = matchResult(s, { won: true, siegeWins: 1 });
    else if (n.kind === 'choose') s = chooseNode(s, n.options[0].id);
    else {
      if (n.kind === 'shop') for (const e of stopOffers(s).entries) {
        try { if (e.kind === 'item') { s = buyItem(s, e.id); bought.push(e.id); } else if (e.kind === 'pawn') { s = buyPawnSkin(s, e.id); bought.push(e.id); } } catch { /* */ }
      }
      s = leaveStop(s);
    }
  }
  assert.equal(s.status, 'won');
  const prof1 = profileAfterRun(p0, s);
  assert.equal(prof1.gems, s.gems + favorGems(s.favors), 'leftover Favors became gems');
  for (const id of bought) assert.ok(prof1.ownedItemIds.includes(id) || prof1.ownedPawnSkinIds.includes(id), `carried ${id}`);
  assert.equal(prof1.runsStarted, 1); assert.equal(prof1.runsWon, 1);
  console.log(`bought in won run: ${bought.join(',') || '(none)'}; carried items ${prof1.ownedItemIds}, skins ${prof1.ownedPawnSkinIds}, equipped ${prof1.pawnSkinId}`);
  // original untouched
  assert.equal(p0.runsStarted, 0);
  // next run carries gems and items
  const next = createRunFromProfile(22, prof1);
  assert.equal(next.gems, prof1.gems);
  assert.deepEqual(next.ownedItemIds, prof1.ownedItemIds);
  assert.equal(next.pawnSkinId, prof1.pawnSkinId);
  assert.equal(next.mapId, mapIdForSeed(22));
  // double call: report behavior
  const twice = profileAfterRun(prof1, s);
  console.log(`profileAfterRun twice on same finished run: runsStarted ${twice.runsStarted}, runsWon ${twice.runsWon} (once: ${prof1.runsStarted}/${prof1.runsWon})`);
  // lost run
  let l = createRun(3); l = matchResult(l, { won: false });
  const pl = profileAfterRun({ ...p0, gems: 5 }, l);
  assert.equal(pl.runsStarted, 1); assert.equal(pl.runsWon, 0);
  console.log(`lost run with run.gems 0 and profile.gems 5 -> profile.gems ${pl.gems}`);
  // abandoned (still playing)
  const a = createRun(4);
  const pa = profileAfterRun(p0, a);
  assert.equal(pa.runsStarted, 1); assert.equal(pa.runsWon, 0);
  // gems not lost when a run was created from a profile and abandoned immediately
  const rr = createRunFromProfile(5, { ...p0, gems: 33, runsStarted: 2 });
  assert.equal(profileAfterRun({ ...p0, gems: 33, runsStarted: 2 }, rr).gems, 33);
  // save/restore mid-run does not lose profile gems: profile.gems vs run.gems after reload
  const prof = { ...p0, gems: 33, runsStarted: 2 };
  const run = createRunFromProfile(6, prof);
  const dec = decodeSave(encodeSave(saveFromRun(prof, run, null)));
  assert.equal(dec.data.run.gems, 33);
  // skin
  const withSkin = { ...p0, ownedPawnSkinIds: PAWN_SKINS.filter((x) => x.id !== 'basic').slice(0, 1).map((x) => x.id) };
  withSkin.pawnSkinId = withSkin.ownedPawnSkinIds[0];
  const rs = createRunFromProfile(8, { ...withSkin, runsStarted: 1 });
  assert.equal(rs.pawnSkinId, withSkin.pawnSkinId);
  const back = profileAfterRun(withSkin, rs);
  assert.deepEqual(back.ownedPawnSkinIds, withSkin.ownedPawnSkinIds);
});
