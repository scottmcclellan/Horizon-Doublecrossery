import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, loadMatch, saveMatch, matchResult as playResult } from '../scripts/core/matchController.ts';
import { chooseIntent } from '../scripts/core/ai.ts';
import { applyIntent, createRng } from '../scripts/core/rules.ts';
import {
  createRun, runNext, chooseNode, matchResult, leaveStop, matchSetup, matchSkills, runConfig, runMap, runNode, mapIdForSeed, goldForWin, goldFromMatch,
  stopAfterBoard, stopHeader, stopOffers, buyPowerUp, branchNextNodes, branchRewardBonus, branchBoardLen, createLessonMatch, LESSON_MIN_PAYOUT,
  encodeSave, decodeSave, saveFromRun, defaultProfile, snapshotMatch, restoreMatch, BRANCH_MAP_IDS, RUN_BOARD_COUNT, STOP_AFTER_BOARDS, SAVE_VERSION,
} from '../scripts/core/runData.ts';

const J = JSON.stringify;
const rt = (x) => JSON.parse(JSON.stringify(x));
const unseal = (t) => JSON.parse(t.slice(0, -8));
const seal = (o) => { const j = J(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, '0'); };

function lcg(seed) { let a = seed >>> 0; return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; }; }

/** All start-to-boss paths of a map, as node id arrays. */
function allRoutes(map) {
  const out = [];
  const walk = (id, path) => { const p = [...path, id]; const nx = branchNextNodes(map, id); if (nx.length === 0) out.push(p); else nx.forEach((n) => walk(n, p)); };
  walk(map.startId, []);
  return out;
}

/** Plays one match to its end; the person picks random legal options. Returns the match. */
function playOut(m, rnd, onAi) {
  let n = 0;
  while (whoActs(m)) {
    assert.ok(n++ < 20000, 'match terminates');
    if (whoActs(m).human) {
      const o = humanOptions(m); assert.ok(o.length > 0);
      const x = o[Math.floor(rnd() * o.length)];
      const r = applyHuman(m, x.type === 'bribe' ? { type: 'bribe', amount: x.min } : x);
      assert.ok(r.ok, r.reason);
    } else { onAi?.(m); stepAi(m); }
  }
  assert.ok(playResult(m));
  return m;
}

function newRunMatch(run, seed) {
  const set = matchSetup(run, 0);
  return { set, m: createMatch({ seed, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config }) };
}

const frozenCopy = (s) => J(s);

/** Drives one route (list of node ids) with every board won; real matches when `real`. Returns a trace. */
function driveRoute(seed, mapId, route, { real = false, loseAt = 0 } = {}) {
  let s = createRun(seed, { mapId });
  const rnd = lcg(seed * 131 + route.length);
  const trace = { boards: 0, stops: [], goldExpected: 0, finalStatus: null, stopAt: [] };
  for (let i = 0; i < route.length; i++) {
    // at a choice: validate it, then take the route's next node
    if (i > 0) {
      const nx = runNext(s);
      assert.equal(nx.kind, 'choose');
      const links = branchNextNodes(runMap(s), runNode(s).id);
      assert.deepEqual(nx.options.map((o) => o.id), links, 'choices equal branchNextNodes');
      assert.ok(links.includes(route[i]));
      s = chooseNode(s, route[i]);
    }
    assert.equal(runNext(s).kind, 'match');
    assert.equal(s.boardIndex, i + 1);
    assert.deepEqual(s.visited, route.slice(0, i + 1));
    const node = runNode(s);
    assert.equal(node.id, route[i]);
    const set = matchSetup(s, 0);
    assert.equal(set.players, 1 + node.rivals.length);
    let coins = 11 + (i * 3);
    if (real) {
      const { m } = newRunMatch(s, seed * 100 + i);
      playOut(m, rnd);
      coins = m.game.players[m.humanSeat].coins;
    }
    const board = s.boardIndex;
    const before = s;
    const won = loseAt !== board;
    const g = goldForWin(s, coins, won);
    s = matchResult(s, { won, goldEarned: g });
    trace.boards++;
    if (!won) {
      assert.equal(g, 0, 'no gold on a loss');
      assert.equal(s.gold, before.gold);
      assert.equal(s.status, 'lost');
      assert.equal(s.position.phase, 'done');
      assert.deepEqual(runNext(s), { kind: 'end', won: false });
      for (const id of ['n2a', route[Math.min(i + 1, route.length - 1)], 'zzz']) assert.throws(() => chooseNode(s, id), /over/);
      trace.finalStatus = 'lost';
      return { s, trace };
    }
    // a won board one pays at least LESSON_MIN_PAYOUT (the cheapest Goblin Market item plus a margin)
    const payout = goldFromMatch(coins, true) + branchRewardBonus(node);
    assert.equal(g, board === 1 ? Math.max(payout, LESSON_MIN_PAYOUT) : payout);
    trace.goldExpected += g;
    assert.equal(s.gold, trace.goldExpected, 'gold accumulates across boards');
    if (node.boss) {
      assert.equal(i, route.length - 1);
      assert.equal(s.status, 'won');
      assert.deepEqual(runNext(s), { kind: 'end', won: true });
      assert.throws(() => chooseNode(s, route[0]), /over/);
      assert.throws(() => leaveStop(s));
      trace.finalStatus = 'won';
      return { s, trace };
    }
    // stops: automatic, always a market
    const stop = stopAfterBoard(s.seed, board);
    const after = runNext(s);
    if (stop) {
      assert.equal(s.position.phase, 'stop');
      assert.equal(after.kind, 'shop', 'every stop is a market');
      assert.equal(after.kind, stop.kind);
      assert.equal(after.options, undefined, 'a stop has no player choice');
      trace.stopAt.push({ afterBoard: board, node: node.id, kind: after.kind, nextNode: route[i + 1] });
      const snap = frozenCopy(s);
      assert.throws(() => chooseNode(s, route[i + 1]), /not at a choice/);
      assert.equal(frozenCopy(s), snap, 'rejected pick left the state alone');
      stopHeader(s); stopOffers(s);
      s = leaveStop(s);
    }
    assert.equal(s.position.phase, 'choose');
    // rejections at the choice, none corrupt state
    const snap = frozenCopy(s);
    const links = branchNextNodes(runMap(s), runNode(s).id);
    const notOffered = runMap(s).nodes.filter((n) => !links.includes(n.id)).map((n) => n.id);
    for (const id of [...notOffered, 'zzz', '', runNode(s).id]) assert.throws(() => chooseNode(s, id), /not an option/);
    assert.equal(frozenCopy(s), snap);
    assert.throws(() => matchResult(s, { won: true }), /no match/);
    assert.throws(() => matchSetup(s));
  }
  throw new Error('route ended without a boss');
}

// ------------------------------------------------------------------ 2. routes
test('2. every route of every map: 6 boards normal, 5 via the gauntlet; wins end the run at the boss; losses end it', () => {
  let routes = 0, normal = 0, shortcut = 0, matchesPlayed = 0, losses = 0;
  const perMap = {};
  for (const mapId of BRANCH_MAP_IDS) {
    for (let seed = 1; seed <= 6; seed++) {
      const map = runMap(createRun(seed, { mapId }));
      const rs = allRoutes(map);
      perMap[mapId] = rs.length;
      for (const route of rs) {
        const real = seed === 1;
        const { s, trace } = driveRoute(seed, mapId, route, { real });
        routes++;
        if (real) matchesPlayed += route.length;
        const viaGauntlet = route.includes('gauntlet');
        assert.equal(trace.boards, viaGauntlet ? RUN_BOARD_COUNT - 1 : RUN_BOARD_COUNT, `${mapId} ${route.join('>')}`);
        assert.equal(s.visited.length, trace.boards);
        assert.equal(s.status, 'won');
        assert.equal(s.history.filter((h) => h.type === 'match').length, trace.boards);
        if (viaGauntlet) shortcut++; else normal++;
        // a loss at every board of the route ends the run, with no further choice
        if (seed <= 2) for (let b = 1; b <= route.length; b++) {
          const lost = driveRoute(seed, mapId, route, { loseAt: b });
          assert.equal(lost.s.status, 'lost'); assert.equal(lost.trace.boards, b);
          losses++;
        }
      }
    }
  }
  assert.ok(normal > 0 && shortcut > 0);
  console.log(`routes driven: ${routes} (normal ${normal}, shortcut ${shortcut}); per-map route counts ${J(perMap)}; real matches ${matchesPlayed}; loss runs ${losses}`);
});

test('2b. chooseNode rejections: wrong phase (match, stop, done), unknown id, node not offered; state never corrupted', () => {
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 5; seed++) {
    let s = createRun(seed, { mapId });
    const at0 = frozenCopy(s);
    assert.throws(() => chooseNode(s, runMap(s).nodes[1].id), /not at a choice/); // match phase
    assert.equal(frozenCopy(s), at0);
    s = matchResult(s, { won: true, goldEarned: 3 });
    let guard = 0;
    while (s.status === 'playing' && guard++ < 20) {
      const k = runNext(s).kind;
      const snap = frozenCopy(s);
      if (k === 'choose') {
        const ids = runNext(s).options.map((o) => o.id);
        assert.throws(() => chooseNode(s, 'nope'), /not an option/);
        const bad = runMap(s).nodes.find((n) => !ids.includes(n.id));
        assert.throws(() => chooseNode(s, bad.id), /not an option/);
        assert.equal(frozenCopy(s), snap);
        s = chooseNode(s, ids[ids.length - 1]);
      } else if (k === 'match') {
        assert.throws(() => chooseNode(s, 'n6'), /not at a choice/);
        assert.equal(frozenCopy(s), snap);
        s = matchResult(s, { won: true });
      } else { // stop
        assert.throws(() => chooseNode(s, 'n6'), /not at a choice/);
        assert.equal(frozenCopy(s), snap);
        s = leaveStop(s);
      }
    }
    assert.equal(s.status, 'won');
    assert.throws(() => chooseNode(s, 'n6'), /over/);
  }
});

// ------------------------------------------------------------------ 5. stops
test('5. stops: markets after boards 2, 4 and 5 on a normal route (the last right before the boss); after boards 2 and 4 on the shortcut route', () => {
  const normalStops = new Set(), shortStops = new Set();
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 20; seed++) {
    const map = runMap(createRun(seed, { mapId }));
    for (const route of allRoutes(map)) {
      const { trace } = driveRoute(seed, mapId, route);
      const after = trace.stopAt.map((x) => x.afterBoard);
      assert.deepEqual(after, STOP_AFTER_BOARDS.filter((b) => b < route.length), `${mapId} ${route.join('>')}`);
      for (const st of trace.stopAt) assert.equal(st.kind, 'shop');
      assert.equal(trace.stopAt[0].kind, stopAfterBoard(seed, 2).kind);
      const last = trace.stopAt[trace.stopAt.length - 1];
      assert.notEqual(last.nextNode, undefined, 'no stop after the boss');
      if (route.includes('gauntlet')) {
        shortStops.add(`after b2 on ${route[1]} -> next ${trace.stopAt[0].nextNode}; after b4 on ${last.node} -> next ${last.nextNode}`.replace(/n\d[ab]?/g, (x) => x));
        assert.equal(route.length, 5);
        assert.equal(route[2], 'gauntlet');
        assert.equal(trace.stopAt[0].nextNode, 'gauntlet', 'stop 2 comes right before the gauntlet');
        assert.equal(last.nextNode, runMap(createRun(seed, { mapId })).bossId, 'stop 4 comes right before the boss');
      } else {
        normalStops.add(`b2 on ${route[1]}, b4 on ${last.node}`);
        assert.equal(route.length, 6);
        assert.equal(trace.stopAt[0].nextNode, route[2]);
        assert.equal(trace.stopAt[1].nextNode, route[4]);
        assert.equal(trace.stopAt.length, 3);
        assert.equal(last.nextNode, runMap(createRun(seed, { mapId })).bossId, 'the market after board 5 comes right before the boss');
      }
    }
  }
  console.log(`stops: normal route has markets after boards 2, 4 and 5 (${normalStops.size} distinct node combos); shortcut route (start, row2, gauntlet, row5, boss): stop after board 2 (before the gauntlet) and after board 4 (the row-5 node, immediately before the boss); none skipped, none after the boss`);
});

// ------------------------------------------------------------------ 3. match setup per node
function runAtNode(mapId, seed, path) {
  return { ...createRun(seed, { mapId }), visited: path, boardIndex: path.length, position: { phase: 'match', nodeId: path[path.length - 1], picks: 0 } };
}
function pathTo(map, id) {
  const find = (cur, acc) => { if (cur === id) return acc.concat(cur); for (const l of branchNextNodes(map, cur)) { const r = find(l, acc.concat(cur)); if (r) return r; } return null; };
  return find(map.startId, []);
}

test('3a. per node: players, personas, skills and board length in the setup and in the created match equal the node traits', () => {
  let nodes = 0;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 6; seed++) {
    const map = runMap(createRun(seed, { mapId }));
    for (const node of map.nodes) {
      const s = runAtNode(mapId, seed, pathTo(map, node.id));
      const set = matchSetup(s, 0);
      assert.equal(set.players, 1 + node.rivals.length);
      assert.deepEqual(set.personas, [undefined, ...node.rivals.map((r) => r.persona)]);
      assert.deepEqual(set.skills, [undefined, ...node.rivals.map((r) => r.skill)]);
      assert.equal(set.config.boardLen, branchBoardLen(node));
      assert.equal(set.config.boardLen, 20);
      const m = createMatch({ seed: 5, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config });
      assert.equal(m.game.spaces.length, set.config.boardLen);
      assert.equal(m.game.players.length, 1 + node.rivals.length);
      node.rivals.forEach((r, i) => {
        const p = m.game.players.find((x) => x.id === `ai${i + 1}`);
        assert.ok(p, 'ai seat exists');
        assert.equal(p.persona, r.persona);
        assert.equal(m.skills[`ai${i + 1}`], r.skill);
      });
      assert.deepEqual(m.skills, matchSkills(s));
      assert.deepEqual(Object.keys(m.skills).sort(), node.rivals.map((_, i) => `ai${i + 1}`).sort());
      nodes++;
    }
  }
  console.log(`3a: ${nodes} nodes checked`);
});

test('3b. the skill that reaches chooseIntent for each AI seat is that rival skill (independent replay; sharp equals the no-skill call)', () => {
  const stats = { weak: { steps: 0, rngDiff: 0, intentDiff: 0 }, average: { steps: 0, rngDiff: 0, intentDiff: 0 }, sharp: { steps: 0, rngDiff: 0, intentDiff: 0 } };
  let matches = 0;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 2; seed++) {
    const map = runMap(createRun(seed, { mapId }));
    for (const node of map.nodes) {
      const s = runAtNode(mapId, seed, pathTo(map, node.id));
      const { m } = newRunMatch(s, seed * 7 + node.row);
      const rnd = lcg(seed + node.row);
      playOut(m, rnd, (mm) => {
        const g = mm.game;
        const seat = g.turn;
        const pl = g.players[seat];
        const idx = Number(pl.id.slice(2));
        const expected = node.rivals[idx - 1].skill;
        const persona = pl.persona ?? 'balanced';
        const rngFor = () => { const r = createRng(0); r.setState(mm.botRng[seat]); return r; };
        const clone = () => JSON.parse(J(g));
        // independent expected: chooseIntent with the node skill, applied to a clone
        const rExp = rngFor();
        const intent = chooseIntent(clone(), seat, persona, rExp, expected);
        const res = applyIntent(clone(), seat, intent);
        assert.ok(res.ok);
        // the sharp / no-skill call
        const rSharp = rngFor();
        const intentSharp = chooseIntent(clone(), seat, persona, rSharp);
        const st = stats[expected];
        st.steps++;
        if (rExp.getState() !== rSharp.getState() && J(rExp.getState()) !== J(rSharp.getState())) st.rngDiff++;
        if (J(intent) !== J(intentSharp)) st.intentDiff++;
        if (expected === 'sharp') { assert.equal(J(intent), J(intentSharp)); assert.equal(J(rExp.getState()), J(rSharp.getState())); }
        // what stepAi really does (run on a copy so the real step still happens after this hook)
        const copy = loadMatch(JSON.parse(J(saveMatch(mm))));
        stepAi(copy);
        assert.equal(J(copy.game), J(res.state), `stepAi used the ${expected} skill (seat ${seat})`);
        assert.equal(J(copy.botRng[seat]), J(rExp.getState()), 'bot rng consumption equals the expected-skill call');
      });
      matches++;
    }
  }
  assert.ok(stats.weak.steps > 0 && stats.average.steps > 0 && stats.sharp.steps > 0, J(stats));
  assert.ok(stats.weak.rngDiff > 0 && stats.average.rngDiff > 0, 'non-sharp seats take the blunder-roll path: ' + J(stats));
  assert.ok(stats.weak.intentDiff + stats.average.intentDiff > 0, 'at least one decision differs from sharp: ' + J(stats));
  assert.equal(stats.sharp.intentDiff, 0);
  console.log(`3b: ${matches} full matches; per skill ${J(stats)}`);
});

/** A run config without the per-seat startBase the run economy adds (what the config was before it). */
function noBase(cfg) {
  const out = { ...cfg };
  if (cfg.seatMods === undefined) return out;
  const mods = {};
  for (const [k, m] of Object.entries(cfg.seatMods)) { const { startBase, ...rest } = m; if (Object.keys(rest).length > 0) mods[k] = rest; }
  if (Object.keys(mods).length > 0) out.seatMods = mods; else delete out.seatMods;
  return out;
}

test('3c. start node match equals the board-one setup: 2 seats, one cautious rival (skill weak), 20 spaces, siege and castles on', () => {
  const b1 = runConfig(1, [], []);
  assert.equal(b1.players, 2);
  assert.deepEqual(b1.personas, [undefined, 'cautious']);
  assert.equal(b1.config.boardLen, 20);
  assert.equal(b1.config.siege, true);
  assert.equal(b1.config.castles, true);
  assert.equal(b1.config.swingAcross, false, 'the normal board one has no swing hop (only the lesson match turns it on)');
  assert.equal(b1.config.maxRounds, 8);
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 10; seed++) {
    const s = createRun(seed, { mapId });
    const set = matchSetup(s, 0);
    assert.equal(set.players, b1.players);
    assert.deepEqual(set.personas, b1.personas);
    assert.deepEqual(noBase(set.config), b1.config, 'config identical to ladder board one (apart from the run economy starting coins)');
    assert.deepEqual(set.skills, [undefined, 'weak']);
    // same dealt board and same seeded play as a no-skill match until a blunder roll can matter
    const a = createMatch({ seed: 3, players: set.players, personas: [...set.personas], config: set.config });
    const b = createMatch({ seed: 3, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config });
    assert.equal(J(a.game), J(b.game), 'the deal is identical');
    assert.equal(a.skills, undefined);
    assert.deepEqual(b.skills, { ai1: 'weak' });
  }
  const lm = createLessonMatch();
  assert.equal(lm.skills, undefined, 'the lesson match itself carries no skills (the HUD attaches them)');
  assert.equal(lm.game.players.filter((p) => p.isAi).map((p) => p.id).sort().join(), 'ai1');
});

// ------------------------------------------------------------------ 4. gold
test('4. gold: win = goldFromMatch + branchRewardBonus(node), accumulated; nothing on a loss', () => {
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 3; seed++) {
    const map = runMap(createRun(seed, { mapId }));
    for (const node of map.nodes) {
      const s = runAtNode(mapId, seed, pathTo(map, node.id));
      for (const coins of [0, 1, 7, 23.9, 40]) {
        const base = goldFromMatch(coins, true) + branchRewardBonus(node);
        // a won board one never pays less than LESSON_MIN_PAYOUT (the cheapest Goblin Market price plus a margin); every other board pays the plain sum
        assert.equal(goldForWin(s, coins, true), s.boardIndex === 1 ? Math.max(base, LESSON_MIN_PAYOUT) : base);
        assert.equal(goldForWin(s, coins, false), 0);
      }
      const rich = { ...s, gold: 10 };
      const paid = goldForWin(rich, 5, true);
      assert.equal(paid, Math.max(goldFromMatch(5, true) + branchRewardBonus(node), rich.boardIndex === 1 ? LESSON_MIN_PAYOUT : 0));
      assert.equal(matchResult(rich, { won: true, goldEarned: paid }).gold, 10 + paid);
      assert.equal(matchResult(rich, { won: false, goldEarned: goldForWin(rich, 5, false) }).gold, 10);
    }
  }
});

// ------------------------------------------------------------------ 6. save
function playSome(m, rnd, steps) {
  let n = 0;
  while (whoActs(m) && n < steps) {
    n++;
    if (whoActs(m).human) { const o = humanOptions(m); const x = o[Math.floor(rnd() * o.length)]; assert.ok(applyHuman(m, x.type === 'bribe' ? { type: 'bribe', amount: x.min } : x).ok); } else stepAi(m);
    m.pending = [];
  }
}

test('6. save: round trip mid-choose, mid-stop and mid-match (skills restored via matchSkills); v1 and tampered checksum rejected', () => {
  let cases = 0, matchKept = 0, matchDropped = 0;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 4; seed++) {
    const profile = defaultProfile();
    // mid-choose
    let s = createRun(seed, { mapId });
    s = matchResult(s, { won: true, goldEarned: 9 });
    assert.equal(s.position.phase, 'choose');
    let d = decodeSave(encodeSave(saveFromRun(profile, s, null)));
    assert.ok(d.ok, d.reason); assert.deepEqual(d.data.run, s); cases++;
    // mid-stop (after board 2), a power-up bought if affordable
    s = chooseNode(s, runNext(s).options[0].id);
    s = matchResult(s, { won: true, goldEarned: 4 });
    assert.equal(s.position.phase, 'stop');
    assert.equal(runNext(s).kind, 'shop');
    { const o = stopOffers(s).entries.find((e) => e.kind === 'powerup' && e.affordable); if (o) s = buyPowerUp(s, o.id); }
    d = decodeSave(encodeSave(saveFromRun(profile, s, null)));
    assert.ok(d.ok, d.reason); assert.deepEqual(d.data.run, s); cases++;
    s = leaveStop(s);
    // mid-match on boards 3.. of this route, on every node reached by always taking the last option
    for (let board = 3; s.status === 'playing' && board <= 6; board++) {
      s = chooseNode(s, runNext(s).options.at(-1).id);
      const { m } = newRunMatch(s, seed * 17 + board);
      const rnd = lcg(seed * board);
      playSome(m, rnd, 25 + board * 3);
      if (!whoActs(m)) { s = matchResult(s, { won: true }); continue; }
      const text = encodeSave(saveFromRun(profile, s, snapshotMatch(m)));
      d = decodeSave(text);
      assert.ok(d.ok, d.reason);
      assert.deepEqual(d.data.run, s);
      if (d.data.match) {
        matchKept++;
        const m2 = restoreMatch(d.data.match, matchSkills(d.data.run));
        assert.deepEqual(m2.skills ?? {}, matchSkills(s));
        assert.deepEqual(m2.skills ?? {}, m.skills ?? {}, 'skills identical');
        assert.equal(J(m2.game), J(m.game), 'state identical');
        assert.equal(J(m2.botRng), J(m.botRng));
        // continuing both gives the same finish
        const r1 = lcg(99), r2 = lcg(99);
        playOut(m, r1); playOut(m2, r2);
        assert.equal(J(m2.game), J(m.game), 'continuations identical');
      } else matchDropped++;
      cases++;
      s = matchResult(s, { won: true, goldEarned: 2 });
      if (runNext(s).kind !== 'choose') { while (s.status === 'playing' && runNext(s).kind !== 'choose') s = leaveStop(s); }
    }
  }
  assert.ok(matchKept > 0);
  console.log(`6: ${cases} save cases; mid-match snapshots kept ${matchKept}, dropped for size ${matchDropped}`);

  // version 1 rejected without throwing; tampered checksum rejected
  const good = encodeSave(saveFromRun(defaultProfile(), createRun(5), null));
  assert.equal(SAVE_VERSION, 2);
  const o = unseal(good);
  let r;
  assert.doesNotThrow(() => { r = decodeSave(seal({ ...o, v: 1 })); });
  assert.equal(r.ok, false);
  for (const bad of [good.slice(0, -1) + (good.endsWith('0') ? '1' : '0'), good.replace('"v":2', '"v":3'), good.slice(0, 20) + 'x' + good.slice(21)]) {
    assert.doesNotThrow(() => { r = decodeSave(bad); });
    assert.equal(r.ok, false);
  }
  assert.equal(decodeSave(good).ok, true);
});

// ------------------------------------------------------------------ 7. determinism
test('7. determinism: same seed, same run; mapIdForSeed covers all three maps over seeds 1..30', () => {
  const dist = {};
  for (let seed = 1; seed <= 30; seed++) {
    const id = mapIdForSeed(seed);
    dist[id] = (dist[id] ?? 0) + 1;
    assert.equal(J(createRun(seed)), J(createRun(seed)));
    assert.deepEqual(runMap(createRun(seed)), runMap(createRun(seed)));
    const route = allRoutes(runMap(createRun(seed))).at(-1);
    const a = driveRoute(seed, id, route, { real: seed <= 3 });
    const b = driveRoute(seed, id, route, { real: seed <= 3 });
    assert.equal(J(a.s), J(b.s));
  }
  assert.equal(Object.keys(dist).length, 3);
  assert.equal(mapIdForSeed(1), 'desert');
  console.log(`7: distribution over seeds 1..30 ${J(dist)}; seed 1 -> ${mapIdForSeed(1)}`);
});
