import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, drainEvents, matchResult as playResult } from '../scripts/core/matchController.ts';
import { createGame, netWorth } from '../scripts/core/rules.ts';
import { DEFAULTS } from '../scripts/core/data.ts';
import {
  createRun, runNext, chooseNode, leaveStop, matchSetup, matchResult, runNode, goldAfterWin, ownKnockouts, boardStarts,
  branchRewardBonus, runConfig, createLessonMatch, bossRestrictionIdsFor, encodeSave, decodeSave, saveFromRun, defaultProfile,
  snapshotMatch, restoreMatch, matchSkills, mulberry32, buyPowerUp, stopOffers,
  favorsForWin, RUN_ECONOMY, BRANCH_SKILL_POINTS, RUN_BOARD_COUNT, GOLD_PER_COIN,
} from '../scripts/core/runData.ts';

const E = RUN_ECONOMY;
const at = (list, i) => list[Math.min(i, list.length - 1)];

// Advances through choices (option `pick`) and stops until a match is next.
function toMatch(s, pick = 0) {
  for (let i = 0; i < 12 && s.status === 'playing'; i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') return s;
    if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.min(pick, nx.options.length - 1)].id);
    else s = leaveStop(s);
  }
  return s;
}

// Run states at each board position: { s, node } for boards 1..n on the route chosen by `pick`.
function boardsOf(seed, pick) {
  const out = [];
  let s = toMatch(createRun(seed), pick);
  while (s.status === 'playing') {
    out.push({ s, node: runNode(s) });
    s = matchResult(s, { won: true, goldEarned: 0 });
    s = toMatch(s, pick);
  }
  return out;
}

/** Lean Purses (a boss restriction) lowers every seat's start by 3 (floor 1). */
function leanDelta(s, node) { return node.boss && bossRestrictionIdsFor(s.seed)[0] === 'lean-purses' ? -3 : 0; }

function makeMatch(setup, seed) {
  return createMatch({ seed, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: setup.config });
}

function humanIntent(m, rng) {
  const o = humanOptions(m);
  const p = o[Math.floor(rng() * o.length)];
  if (p.type === 'bribe') return { type: 'bribe', amount: p.min };
  if (p.type === 'siege') return { type: 'siege', from: p.from, to: p.to };
  if (p.type === 'thief') return { type: 'thief', target: p.target };
  return p;
}

function playSteps(m, rng, maxSteps) {
  for (let i = 0; i < maxSteps && playResult(m) === null; i++) {
    const a = whoActs(m);
    if (a.human) { const r = applyHuman(m, humanIntent(m, rng)); assert.ok(r.ok, r.reason); } else stepAi(m);
  }
}

/** Engine-seat coins of the person and the rivals by rival index (id ai1, ai2, ...). */
function startsOf(m) {
  const human = m.game.players[m.humanSeat].coins;
  const rivals = [];
  for (const p of m.game.players) if (p.seat !== m.humanSeat) rivals[Number(p.id.slice(2)) - 1] = p.coins;
  return { human, rivals };
}

test('table values are pinned (an accidental edit of RUN_ECONOMY is noticed)', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(E)), {
    rivalStartByBoard: [9, 10, 12, 15, 20, 24],
    richRivalByBoard: [0, 0, 0, 24, 36],
    gauntletRich: 24,
    bossRich: 50,
    bossStartGold: 60,
    bossRivalStartGold: { min: 16, max: 20 },
    favorPerWin: 3,
    favorPerOwnKnockout: 1,
    favorsPerGem: 2,
    richBids: true,
    bailoutBase: 2,
    bossBailout: 6,
    treasureTable: [1, 1, 1, 2, 2, 3],
  });
  assert.equal(GOLD_PER_COIN, 1);
});

test('rules parity: without startBase a seat starts with config.start (+ startCoins), exactly as before', () => {
  const players = [{ id: 'a', name: 'A', isAi: false }, { id: 'b', name: 'B', isAi: true }, { id: 'c', name: 'C', isAi: true }];
  const plain = createGame({ seed: 5, players, config: {} });
  const byId = (g) => g.players.map((p) => [p.id, p.coins]).sort().map((x) => x[1]);
  assert.deepEqual(plain.players.map((p) => p.coins), [DEFAULTS.start, DEFAULTS.start, DEFAULTS.start]);
  const withCoins = createGame({ seed: 5, players, config: { seatMods: { 0: { startCoins: 4 } } } });
  assert.deepEqual(byId(withCoins), [DEFAULTS.start + 4, DEFAULTS.start, DEFAULTS.start]);
  const custom = createGame({ seed: 5, players, config: { start: 20, seatMods: { 1: { startCoins: -2 } } } });
  assert.deepEqual(byId(custom), [20, 18, 20]);
  // startBase replaces config.start for its seat only; startCoins still adds on top; the deal itself is unchanged
  const based = createGame({ seed: 5, players, config: { start: 20, seatMods: { 0: { startBase: 9, startCoins: 4 }, 2: { startBase: 0 } } } });
  assert.deepEqual(byId(based), [13, 20, 0]);
  assert.equal(JSON.stringify(createGame({ seed: 5, players, config: {} }).spaces), JSON.stringify(plain.spaces));
});

test('per-seat starts for every board position of every route follow the table', () => {
  let boards = 0;
  for (let seed = 1; seed <= 24; seed++) for (const pick of [0, 9]) {
    const list = boardsOf(seed, pick);
    list.forEach(({ s, node }, i) => {
      assert.equal(s.boardIndex, i + 1, 'boards are counted 1-based by position in the run');
      const starts = boardStarts(s, node, 0);
      assert.equal(starts.length, 1 + node.rivals.length);
      assert.equal(starts[0], s.boardIndex === 1 ? DEFAULTS.start : s.gold, 'board one starts at 14; every later board at exactly the carried gold, no floor');
      assert.equal(E.playerStartFloor, undefined);
      const normal = at(E.rivalStartByBoard, i);
      const richAmount = node.gauntlet ? E.gauntletRich : at(E.richRivalByBoard, i);
      const rivals = starts.slice(1);
      if (node.boss) {
        // boss board: rival 0 (the boss seat) exactly 60, every other rival a seeded integer 16..20; neither the by-board value nor bossRich applies
        assert.equal(rivals[0], 60, `${node.id}: the boss seat starts with ${E.bossStartGold}`);
        assert.equal(rivals[0], E.bossStartGold);
        for (const c of rivals.slice(1)) assert.ok(Number.isInteger(c) && c >= 16 && c <= 20, `${node.id}: rival start ${c} is in 16..20`);
        assert.equal(rivals.length, node.rivals.length);
      } else if (richAmount > 0) {
        assert.equal(rivals.filter((c) => c === richAmount).length >= 1, true);
        assert.equal(rivals.filter((c) => c !== normal).length, richAmount === normal ? 0 : 1, 'exactly one rival differs from the normal start');
        const top = Math.max(...node.rivals.map((r) => BRANCH_SKILL_POINTS[r.skill]));
        const richIdx = rivals.findIndex((c, k) => c === richAmount && (richAmount !== normal || k >= 0));
        assert.equal(BRANCH_SKILL_POINTS[node.rivals[richIdx].skill], top, 'the rich rival has the highest skill');
        assert.equal(richIdx, node.rivals.findIndex((r) => BRANCH_SKILL_POINTS[r.skill] === top), 'first seat on ties');
      } else {
        assert.ok(rivals.every((c) => c === normal), `board ${i + 1} (${node.id}): every rival starts with ${normal}`);
      }
      const set = matchSetup(s, 0);
      assert.deepEqual(Object.keys(set.config.seatMods).map(Number).sort(), starts.map((_, k) => k));
      starts.forEach((c, k) => assert.equal(set.config.seatMods[k].startBase, Math.max(1, c + leanDelta(s, node))));
      if (node.boss) {
        // the boss seat sits at engine seat 1 (the person at 0): 60 (less Lean Purses' 3), the others within 16..20 (less 3)
        assert.equal(set.config.seatMods[1].startBase, 60 + leanDelta(s, node));
        for (const k of [2, 3]) if (set.config.seatMods[k] !== undefined) {
          const b = set.config.seatMods[k].startBase - leanDelta(s, node);
          assert.ok(b >= 16 && b <= 20, `startBase ${b}`);
        }
      }
      boards++;
    });
  }
  assert.ok(boards > 100, `checked ${boards} boards`);
});

test('exactly one rich rival (the highest-skill seat) on rich normal boards and the gauntlet; the boss board has no rich-rival bump', () => {
  const seen = { normalRich: 0, gauntlet: 0, boss: 0 };
  for (let seed = 1; seed <= 40; seed++) for (const pick of [0, 9]) {
    for (const { s, node } of boardsOf(seed, pick)) {
      const i = s.boardIndex - 1;
      if (node.boss) {
        // no highest-skill bump any more: the boss seat is 60 and the rest are 16..20, whatever the skills are
        const bs = boardStarts(s, node, 0).slice(1);
        assert.equal(bs[0], E.bossStartGold);
        assert.ok(bs.slice(1).every((c) => c >= 16 && c <= 20));
        assert.ok(!bs.includes(E.bossRich), 'bossRich (50) is dead data: no seat starts with it');
        seen.boss++;
        continue;
      }
      const rich = node.gauntlet ? E.gauntletRich : at(E.richRivalByBoard, i);
      if (rich === 0) continue;
      const starts = boardStarts(s, node, 0).slice(1);
      const normal = at(E.rivalStartByBoard, i);
      assert.equal(starts.filter((c) => c === rich).length, 1, `${node.id}: one rich rival`);
      assert.equal(starts.filter((c) => c === normal).length, starts.length - 1);
      const pts = node.rivals.map((r) => BRANCH_SKILL_POINTS[r.skill]);
      assert.equal(pts[starts.indexOf(rich)], Math.max(...pts));
      assert.equal(starts.indexOf(rich), pts.indexOf(Math.max(...pts)));
      if (node.gauntlet) { assert.equal(rich, 24); seen.gauntlet++; } else seen.normalRich++;
    }
  }
  assert.ok(seen.boss > 0 && seen.gauntlet > 0 && seen.normalRich > 0, JSON.stringify(seen));
});

test('gauntlet overrides the by-board rich table; the boss board ignores both tables and bossRich; the boss is the 5th board on the gauntlet route', () => {
  let shortcut = 0, normal = 0;
  for (let seed = 1; seed <= 40; seed++) for (const pick of [0, 9]) {
    const list = boardsOf(seed, pick);
    const last = list[list.length - 1];
    assert.ok(last.node.boss);
    const rivals = boardStarts(last.s, last.node, 0).slice(1);
    assert.equal(rivals[0], E.bossStartGold, 'the boss pays the boss amount on either route');
    assert.ok(rivals.slice(1).every((c) => c >= 16 && c <= 20), 'the other rivals draw 16..20, never the by-board 20/24 or bossRich');
    assert.ok(!rivals.includes(E.bossRich));
    if (last.s.boardIndex === RUN_BOARD_COUNT - 1) {
      shortcut++;
      assert.ok(list.some((b) => b.node.gauntlet));
    } else {
      normal++;
      assert.equal(last.s.boardIndex, RUN_BOARD_COUNT);
    }
    for (const b of list) if (b.node.gauntlet) assert.ok(boardStarts(b.s, b.node, 0).includes(E.gauntletRich));
  }
  assert.ok(shortcut > 0 && normal > 0);
});

test('bossRich is dead data: changing it changes no start; bossStartGold and bossRivalStartGold do', () => {
  const s = (() => { for (let seed = 1; seed < 40; seed++) { const l = boardsOf(seed, 0); if (l.length) return l[l.length - 1]; } })();
  const before = boardStarts(s.s, s.node, 0);
  const was = E.bossRich;
  try {
    E.bossRich = 1234;
    assert.deepEqual(boardStarts(s.s, s.node, 0), before, 'bossRich no longer affects any start');
  } finally { E.bossRich = was; }
  const wasStart = E.bossStartGold;
  try {
    E.bossStartGold = 77;
    assert.equal(boardStarts(s.s, s.node, 0)[1], 77);
  } finally { E.bossStartGold = wasStart; }
  const wasRange = E.bossRivalStartGold;
  try {
    E.bossRivalStartGold = { min: 30, max: 30 };
    assert.deepEqual(boardStarts(s.s, s.node, 0).slice(2), s.node.rivals.slice(1).map(() => 30));
  } finally { E.bossRivalStartGold = wasRange; }
  assert.deepEqual(boardStarts(s.s, s.node, 0), before);
});

test('boss board gold draws: stable on resume, differ across seeds, all of 16..20 occur, both routes apply the same rule', () => {
  const draws = new Map(); // seed -> boss-board starts of rivals 1 and 2
  const seen = new Set(); let differs = 0, pairs = 0;
  let viaGauntlet = 0, viaBoard6 = 0;
  for (let seed = 1; seed <= 200; seed++) for (const pick of [0, 9]) {
    const list = boardsOf(seed, pick);
    const { s, node } = list[list.length - 1];
    assert.ok(node.boss);
    const a = boardStarts(s, node, 0).slice(1);
    // resume: a fresh call, a call on a JSON round trip of the run state (a saved and reloaded run), and the match setup all agree
    assert.deepEqual(boardStarts(s, node, 0).slice(1), a);
    assert.deepEqual(boardStarts(JSON.parse(JSON.stringify(s)), node, 0).slice(1), a, `seed ${seed}: a resumed board draws the same amounts`);
    const set = matchSetup(JSON.parse(JSON.stringify(s)), 0);
    assert.deepEqual([1, 2, 3].map((k) => set.config.seatMods[k].startBase), a.map((c) => Math.max(1, c + leanDelta(s, node))));
    assert.equal(a.length, 3);
    assert.equal(a[0], 60);
    for (const c of a.slice(1)) { assert.ok(Number.isInteger(c) && c >= 16 && c <= 20); seen.add(c); }
    pairs++; if (a[1] !== a[2]) differs++;
    // the amounts depend on the run's seed and board index, not on the route taken: board 5 (gauntlet) and board 6 use the same function of (seed, board, rival)
    if (s.boardIndex === RUN_BOARD_COUNT - 1) viaGauntlet++; else viaBoard6++;
    if (!draws.has(seed)) draws.set(seed, new Map());
    draws.get(seed).set(s.boardIndex, a);
  }
  assert.deepEqual([...seen].sort(), [16, 17, 18, 19, 20], 'every value 16..20 occurs');
  assert.ok(differs > pairs * 0.5, `the two non-boss rivals differ in ${differs} of ${pairs} boards`);
  assert.ok(viaGauntlet > 0 && viaBoard6 > 0, `both routes reached the boss (${viaGauntlet} via the gauntlet, ${viaBoard6} via board 6)`);
  // same seed, other board index: the same rule gives (generally) other amounts, and each board index is itself stable
  const base = boardsOf(1, 0); const bl = base[base.length - 1];
  const at5 = boardStarts({ ...bl.s, boardIndex: 5 }, bl.node, 0), at6 = boardStarts({ ...bl.s, boardIndex: 6 }, bl.node, 0);
  assert.equal(at5[1], 60); assert.equal(at6[1], 60);
  assert.deepEqual(boardStarts({ ...bl.s, boardIndex: 5 }, bl.node, 0), at5);
  assert.deepEqual(boardStarts({ ...bl.s, boardIndex: 6 }, bl.node, 0), at6);
  for (const x of [...at5.slice(2), ...at6.slice(2)]) assert.ok(x >= 16 && x <= 20);
  let moved = 0;
  for (let seed = 1; seed <= 60; seed++) { const l = boardsOf(seed, 0); const b = l[l.length - 1]; if (boardStarts({ ...b.s, boardIndex: 5 }, b.node, 0).join() !== boardStarts({ ...b.s, boardIndex: 6 }, b.node, 0).join()) moved++; }
  assert.ok(moved > 0, 'the draw is keyed on the board index');
  // both routes: run board 5 on the gauntlet route (boardIndex 5) and the board-6 route use the identical amounts for the same (seed, boardIndex)
  let compared = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const g = boardsOf(seed, 0), f = boardsOf(seed, 9);
    const lg = g[g.length - 1], lf = f[f.length - 1];
    if (lg.s.boardIndex === lf.s.boardIndex) { assert.deepEqual(boardStarts(lg.s, lg.node, 0), boardStarts(lf.s, lf.node, 0)); compared++; }
  }
  assert.ok(compared > 0, 'both routes were compared on a shared board index');
});

test('a 60-gold boss never breaks net worth or the start of a match: netWorth is the coins, no last-rounds trigger at step 0', () => {
  let boards = 0, ended = 0, rounded = 0;
  for (let seed = 1; seed <= 30; seed++) for (const pick of [0, 9]) for (const humanSeat of [0]) {
    const list = boardsOf(seed, pick);
    const { s, node } = list[list.length - 1];
    const m = makeMatch(matchSetup(s, humanSeat), 40 + seed);
    const g0 = m.game;
    const starts = boardStarts(s, node, humanSeat);
    const bossP = g0.players.find((p) => g0.config.seatMods[p.seat]?.bailoutGold !== undefined);
    assert.ok(bossP, 'the boss seat carries the bailout');
    const lean = leanDelta(s, node);
    assert.equal(bossP.coins, 60 + lean, 'the boss seat holds 60 (less Lean Purses)');
    for (const p of g0.players) {
      assert.ok(Number.isInteger(p.coins) && p.coins >= 1);
      // the boss seat owns the boss chamber (a single, printed price price1) from turn one; nobody else owns anything yet
      const owned = p.seat === g0.bossChamber.seat ? g0.config.price1 : 0;
      assert.equal(netWorth(g0, p.seat), p.coins + owned, `seat ${p.seat}: net worth is the coins plus the boss chamber for the boss seat only`);
      assert.ok(Number.isFinite(netWorth(g0, p.seat)));
    }
    assert.equal(g0.phase === 'over', false, 'the 60-gold boss does not end the match at once');
    assert.equal(g0.round, 1);
    assert.equal(playResult(m), null, 'the match is not over before it starts');
    assert.equal(starts.length, g0.players.length);
    playSteps(m, mulberry32(seed * 3 + pick), 6000);
    const g = m.game;
    for (const p of g.players) assert.ok(Number.isFinite(netWorth(g, p.seat)) && p.coins >= 0);
    if (g.endReason === 'rounds') {
      // the worth rule: at the round limit the richest alive seat by net worth wins, whatever the starting coins were
      const alive = g.players.filter((p) => !p.out);
      const best = Math.max(...alive.map((p) => netWorth(g, p.seat)));
      assert.equal(netWorth(g, g.winner), best, `seed ${seed}: the winner has the top net worth`);
    }
    if (g.phase === 'over') { rounded += g.endReason === 'rounds' ? 1 : 0; ended++; }
    boards++;
  }
  assert.ok(boards >= 60);
  assert.ok(ended > 0, `${ended} of ${boards} matches ended`);
  console.log(`runEconomy: ${boards} boss matches, ${ended} ended, ${rounded} by the round limit`);
});

test('the engine deals the starts: board one 14, later boards exactly the carried gold, plus start mods; rivals as computed, mods never touch rivals', () => {
  // a power-up (free-ogre) changes the person's start coins by nothing; only the carried gold and Deep Pockets do
  for (const gold of [3, 5, 14, 15, 40]) for (const owned of [[], ['free-ogre']]) {
    let s = toMatch(createRun(7), 0);
    s = matchResult(s, { won: true, goldEarned: 0 });
    s = toMatch(s, 0);
    s = { ...s, gold, ownedPowerUpIds: owned };
    const node = runNode(s);
    const set = matchSetup(s, 0);
    const m = makeMatch(set, 31);
    const got = startsOf(m);
    assert.ok(s.boardIndex > 1);
    assert.equal(got.human, gold, `gold ${gold}: no floor, no top-up`);
    assert.deepEqual(got.rivals, boardStarts(s, node, 0).slice(1));
  }
  // permanent item Deep Pockets adds on top of the purse; a power-up adds nothing to the start
  let s = toMatch(createRun(7, { ownedItemIds: ['deep-pockets'] }), 0);
  assert.equal(s.boardIndex, 1);
  assert.equal(startsOf(makeMatch(matchSetup({ ...s, gold: 99 }, 0), 3)).human, 14 + 1, 'board one starts at 14 (+ Deep Pockets level 1) whatever the run gold says');
  s = toMatch(matchResult(s, { won: true, goldAfter: 20 }), 0);
  s = { ...s, ownedPowerUpIds: ['free-ogre'] };
  assert.equal(startsOf(makeMatch(matchSetup(s, 0), 3)).human, 20 + 1);
});

test('carry has no floor: worth 9 at the end starts the next board at 9; never negative, NaN or fractional', () => {
  let s = toMatch(createRun(3), 0);
  assert.equal(boardStarts({ ...s, gold: 0 }, runNode(s), 0)[0], 14, 'board one is always 14, whatever the run gold');
  assert.equal(boardStarts({ ...s, gold: 99 }, runNode(s), 0)[0], 14);
  const after = matchResult(s, { won: true, goldAfter: goldAfterWin(s, 9, true) });
  assert.equal(after.gold, 9);
  const next = toMatch(after, 0);
  assert.ok(next.boardIndex > 1);
  assert.equal(boardStarts(next, runNode(next), 0)[0], 9, 'exactly the carried gold, not 14');
  assert.equal(startsOf(makeMatch(matchSetup(next, 0), 5)).human, 9 + leanDelta(next, runNode(next)));
  for (const gold of [0, 1, 13, 13.9]) assert.equal(boardStarts({ ...next, gold }, runNode(next), 0)[0], Math.floor(gold));
  assert.equal(boardStarts({ ...next, gold: 20.7 }, runNode(next), 0)[0], 20);
  assert.equal(boardStarts({ ...next, gold: Number.NaN }, runNode(next), 0)[0], 0);
  assert.equal(boardStarts({ ...next, gold: -4 }, runNode(next), 0)[0], 0);
  for (const gold of [0, 3, 50]) for (const c of boardStarts({ ...next, gold }, runNode(next), 0)) assert.ok(Number.isInteger(c) && c >= 0);
});

test('0 carried gold: boardStarts says 0 but matchSetup clamps startBase to 1, so the person starts the board with 1 coin', () => {
  let s = toMatch(matchResult(toMatch(createRun(3), 0), { won: true, goldAfter: goldAfterWin(toMatch(createRun(3), 0), 0, true) }), 0);
  assert.equal(s.gold, 0);
  assert.ok(s.boardIndex > 1);
  assert.equal(boardStarts(s, runNode(s), 0)[0], 0);
  const set = matchSetup(s, 0);
  assert.equal(set.config.seatMods[0].startBase, Math.max(1, 0 + leanDelta(s, runNode(s))));
  if (leanDelta(s, runNode(s)) === 0) assert.equal(startsOf(makeMatch(set, 5)).human, 1);
});

test('carry rule: the lesson board and every later board end with gold = floor(net worth); a loss ends the run', () => {
  let s = toMatch(createRun(11), 0);
  for (const worth of [0, 9, 21.8, 40]) {
    const won = matchResult(s, { won: true, goldAfter: goldAfterWin(s, worth, true) });
    assert.equal(won.gold, Math.floor(worth), `board ${s.boardIndex} worth ${worth}`);
  }
  assert.equal(goldAfterWin(s, 9, true), 9, 'board one: no LESSON_MIN_PAYOUT floor');
  assert.equal(goldAfterWin(s, 0, true), 0);
});

test('goldAfterWin replaces run gold with exactly the net worth (no bounty, no knockout gold); a loss pays 0', () => {
  let s = toMatch(createRun(5), 0);
  s = matchResult(s, { won: true, goldEarned: 0 });
  s = toMatch(s, 0);
  assert.ok(s.boardIndex > 1);
  s = { ...s, gold: 30 };
  assert.ok(branchRewardBonus(runNode(s)) >= 2, 'the node still has a bounty, which gold no longer includes');
  assert.equal(goldAfterWin(s, 20, true), 20);
  assert.equal(goldAfterWin(s, 0, true), 0);
  assert.equal(goldAfterWin(s, 20.9, true), 20);
  assert.equal(goldAfterWin(s, 20, false), 0);
  assert.equal(goldAfterWin(s, Number.NaN, true), s.gold, 'a non-finite worth leaves run gold unchanged');
  assert.equal(E.knockoutBonus, undefined, 'knockout gold was removed');
  const won = matchResult(s, { won: true, goldAfter: goldAfterWin(s, 20, true), ownKnockouts: 1 });
  assert.equal(won.gold, 20, 'replaces the old 30, does not add to it; a knockout adds Favors, not gold');
  // goldAfter wins over goldEarned: the two paths are never summed
  const both = matchResult(s, { won: true, goldEarned: 99, goldAfter: 17 });
  assert.equal(both.gold, 17);
  // the old path still adds when goldAfter is absent
  assert.equal(matchResult(s, { won: true, goldEarned: 9 }).gold, 39);
  // bad goldAfter values never produce negative, fractional or NaN gold
  assert.equal(matchResult(s, { won: true, goldAfter: -5 }).gold, 0);
  assert.equal(matchResult(s, { won: true, goldAfter: 7.9 }).gold, 7);
  assert.equal(matchResult(s, { won: true, goldAfter: Number.NaN, goldEarned: 1 }).gold, 31);
});

test('a lost board leaves gold alone and ends the run (goldAfter is ignored)', () => {
  let s = toMatch(createRun(5), 0);
  s = matchResult(s, { won: true, goldEarned: 0 });
  s = toMatch({ ...s, gold: 33 }, 0);
  const lost = matchResult(s, { won: false, goldAfter: 500, goldEarned: 500 });
  assert.equal(lost.status, 'lost');
  assert.equal(lost.gold, 33);
  assert.deepEqual(runNext(lost), { kind: 'end', won: false });
  assert.equal(goldAfterWin(s, 500, false), 0);
  assert.throws(() => matchSetup(lost, 0));
});

test('spending Favors at a shop leaves gold and the next board start alone', () => {
  let found = 0;
  for (let seed = 1; seed <= 80 && found < 3; seed++) {
    let s = toMatch(createRun(seed), 0);
    for (let i = 0; i < 6 && s.status === 'playing'; i++) {
      s = matchResult(s, { won: true, goldEarned: 0 });
      if (s.status !== 'playing') break;
      if (s.position.phase === 'stop' && stopOffers(s).kind === 'shop') {
        const rich = { ...s, gold: 40, favors: 40 };
        const buy = stopOffers(rich).entries.find((e) => e.kind === 'powerup' && e.currency === 'favors' && !e.owned && e.price <= 40);
        if (buy) {
          const bought = buyPowerUp(rich, buy.id);
          assert.equal(bought.favors, 40 - buy.price);
          assert.equal(bought.gold, 40, 'gold is never spent at a stop');
          const next = toMatch(leaveStop(bought), 0);
          assert.equal(next.gold, 40, 'leaving the stop does not change gold');
          const kept = toMatch(leaveStop(rich), 0);
          assert.equal(boardStarts(next, runNode(next), 0)[0], 40);
          assert.equal(boardStarts(kept, runNode(kept), 0)[0], 40);
          found++;
        }
      }
      s = toMatch(s, 0);
    }
  }
  assert.ok(found > 0, 'a shop with an affordable power-up was found');
});

test('ownKnockouts counts the rivals whose knockout creditor is the person', () => {
  const g = { players: [
    { seat: 0, ko: undefined },
    { seat: 1, ko: { creditor: 0 } },
    { seat: 2, ko: { creditor: 1 } },
    { seat: 3, ko: { creditor: null } },
    { seat: 4, ko: { creditor: 0 } },
  ] };
  assert.equal(ownKnockouts(g, 0), 2);
  assert.equal(ownKnockouts(g, 1), 1);
  assert.equal(ownKnockouts({ players: [{ seat: 0, ko: { creditor: 0 } }] }, 0), 0, 'the person never counts themself');
});

test('a full run through the real functions: run gold after each won board is exactly netWorth (lesson floor on board one)', () => {
  let boards = 0, withKo = 0;
  for (let seed = 1; seed <= 12; seed++) for (const pick of [0, 9]) {
    let s = toMatch(createRun(seed), pick);
    while (s.status === 'playing') {
      const before = s.gold;
      const set = matchSetup(s, 0);
      const m = makeMatch(set, 900 + seed * 10 + s.boardIndex);
      assert.equal(startsOf(m).human, Math.max(1, (s.boardIndex === 1 ? 14 : before) + leanDelta(s, runNode(s))));
      playSteps(m, mulberry32(seed * 131 + s.boardIndex), 6000);
      const worth = netWorth(m.game, m.humanSeat);
      const ko = ownKnockouts(m.game, m.humanSeat);
      if (ko > 0) withKo++;
      const after = goldAfterWin(s, worth, true);
      const expected = Math.floor(worth);
      assert.equal(after, expected, 'no floor on any board');
      assert.ok(Number.isInteger(after) && after >= 0);
      const favorsBefore = s.favors;
      const paid = favorsForWin(s, ko);
      s = matchResult(s, { won: true, goldAfter: after, ownKnockouts: ko });
      assert.equal(s.gold, after, 'replaced, not added to the purse that came onto the board');
      assert.equal(s.favors, favorsBefore + paid, 'Favors pay the table skill points plus 1 per own knockout');
      boards++;
      s = toMatch(s, pick);
    }
    assert.equal(s.status, 'won');
  }
  assert.ok(boards >= 100, `boards ${boards}`);
  assert.ok(withKo > 0, 'at least one board had a person knockout, so the knockout Favor path ran');
});

test('the scripted lesson board is untouched: ladder board one config, every seat 14, and the same carry rule', () => {
  const lm = createLessonMatch();
  assert.deepEqual(lm.game.players.map((p) => p.coins), [DEFAULTS.start, DEFAULTS.start]);
  assert.equal(DEFAULTS.start, 14);
  assert.equal(lm.game.config.seatMods, undefined);
  assert.equal(runConfig(1, [], []).config.seatMods, undefined);
  const s = createRun(2);
  assert.equal(goldAfterWin(s, 20, true), 20 * GOLD_PER_COIN);
  assert.equal(goldAfterWin(s, 0, true), 0, 'no board-one floor');
  assert.equal(goldAfterWin(s, 20, false), 0);
});

test('non-run matches (scrimmage, tutorial configs) have no per-seat starts', () => {
  const players = [{ id: 'a', name: 'A', isAi: false }, { id: 'b', name: 'B', isAi: true }];
  const g = createGame({ seed: 1, players, config: runConfig(1, [], []).config });
  assert.deepEqual(g.players.map((p) => p.coins), [14, 14]);
  const m = createMatch({ seed: 1, players: 3 });
  assert.deepEqual(m.game.players.map((p) => p.coins), [14, 14, 14]);
});

test('an old mid-board save resumes with its own coins; the next boards use the new economy', () => {
  let s = toMatch(createRun(9), 0);
  s = matchResult(s, { won: true, goldEarned: 6 });
  s = toMatch(s, 0);
  assert.equal(s.gold, 6);
  // an old build dealt every seat 14 (no startBase) and saved the board mid-play
  const set = matchSetup(s, 0);
  const oldCfg = { ...set.config, seatMods: undefined };
  const m = createMatch({ seed: 44, players: set.players, personas: [...set.personas], skills: set.skills, config: oldCfg });
  playSteps(m, mulberry32(5), 25);
  drainEvents(m);
  const snap = snapshotMatch(m);
  const text = encodeSave(saveFromRun(defaultProfile(), s, snap));
  const back = decodeSave(text);
  assert.equal(back.ok, true);
  assert.equal(back.data.run.gold, 6);
  const restored = restoreMatch(back.data.match, matchSkills(back.data.run));
  assert.deepEqual(restored.game.players.map((p) => p.coins), m.game.players.map((p) => p.coins), 'the saved board keeps the coins it had');
  // rebuilding the setup after the load gives the same per-seat starts as before the save: nothing changes run gold mid-board
  assert.deepEqual(matchSetup(back.data.run, 0), matchSetup(s, 0));
  // finishing the restored board pays through the new path
  playSteps(restored, mulberry32(6), 6000);
  const after = goldAfterWin(back.data.run, netWorth(restored.game, restored.humanSeat), ownKnockouts(restored.game, restored.humanSeat), true);
  assert.ok(Number.isInteger(after) && after >= branchRewardBonus(runNode(back.data.run)));
  const next = matchResult(back.data.run, { won: true, goldAfter: after });
  assert.equal(next.gold, after);
});

// Lean Purses ("Everyone starts with 3 less gold") works by lowering config.start, which a seat's startBase now bypasses.
test('boss restriction Lean Purses still lowers every seat start by 3', () => {
  let found = false;
  for (let seed = 0; seed < 400 && !found; seed++) {
    if (bossRestrictionIdsFor(seed)[0] !== 'lean-purses') continue;
    let s = createRun(seed);
    for (let i = 0; i < 12 && s.status === 'playing'; i++) { s = toMatch(s, 0); if (runNode(s).boss) break; s = matchResult(s, { won: true, goldAfter: 20 }); }
    if (!runNode(s).boss) continue;
    found = true;
    s = { ...s, gold: 20 };
    const expected = boardStarts(s, runNode(s), 0).map((c) => c - 3);
    const g = startsOf(makeMatch(matchSetup(s, 0), 4));
    assert.deepEqual([g.human, ...g.rivals], expected);
  }
  assert.ok(found);
});
