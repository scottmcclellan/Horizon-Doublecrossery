import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, whoActs, applyHuman, stepAi, humanOptions, matchResult, drainEvents } from '../scripts/core/matchController.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { planHops, viewWithPawnAt, MoveAnimator, moveTiming } from '../scripts/core/moveSteps.ts';
import {
  createRun, runNext, chooseNode, matchResult as runMatchResult, matchSetup, buyPowerUp, leaveStop, stopOffers,
  POWER_UPS, RUN_BOARD_COUNT, createLessonMatch, runConfig,
} from '../scripts/core/runData.ts';

// Re-derived from DcHud.ts boardRows / spaceToSlot / slotToSpace (lines 182-199); DcHud.ts imports the Horizon SDK and cannot load in node.
const SLOT_ROWS = 10;
const boardRows = (L) => Math.max(1, Math.min(SLOT_ROWS, Math.floor(L / 2)));
const spaceToSlot = (L, sp) => { const r = boardRows(L); return sp < r ? SLOT_ROWS - r + sp : SLOT_ROWS + (sp - r); };
const slotToSpace = (L, sl) => { const r = boardRows(L); if (sl < SLOT_ROWS) return sl >= SLOT_ROWS - r ? sl - (SLOT_ROWS - r) : -1; return sl - SLOT_ROWS < r ? r + (sl - SLOT_ROWS) : -1; };

test('slot mapping is a bijection onto distinct slots 0..19 for 12, 16, 20', () => {
  for (const L of [12, 16, 20]) {
    const seen = new Set();
    for (let sp = 0; sp < L; sp++) {
      const sl = spaceToSlot(L, sp);
      assert.ok(sl >= 0 && sl <= 19, `L${L} sp${sp} slot ${sl}`);
      assert.ok(!seen.has(sl));
      seen.add(sl);
      assert.equal(slotToSpace(L, sl), sp);
    }
    assert.equal(seen.size, L);
    let used = 0;
    for (let sl = 0; sl < 20; sl++) if (slotToSpace(L, sl) >= 0) used++;
    assert.equal(used, L);
  }
});

/** A run config without the per-seat startBase (every seat) and richBids (every rival) the run economy adds: what the config was before it. */
function noBase(cfg) {
  assert.deepEqual(cfg.treasureTable, [1, 1, 1, 2, 2, 3], 'every run board carries the treasure table');
  const { treasureTable, ...out } = cfg;
  if (cfg.seatMods === undefined) return out;
  const mods = {};
  for (const [k, m] of Object.entries(cfg.seatMods)) { const { startBase, richBids, ...rest } = m; if (Object.keys(rest).length > 0) mods[k] = rest; }
  if (Object.keys(mods).length > 0) out.seatMods = mods; else delete out.seatMods;
  return out;
}

/** The config with only the per-seat starting base kept (no power-up start mods): the plain board the mods are measured against. */
function onlyBase(cfg) {
  const mods = {};
  for (const [k, m] of Object.entries(cfg.seatMods ?? {})) mods[k] = { startBase: m.startBase };
  return { ...cfg, seatMods: mods };
}

function hudViewChecks(m, L, seats) {
  const view = buildMatchView(m.game, m.humanSeat);
  assert.equal(view.spaces.length, L);
  for (let sl = 0; sl < 20; sl++) { const sp = slotToSpace(L, sl); if (sp >= 0) assert.ok(view.spaces[sp], `slot ${sl} -> space ${sp}`); }
  const seatSet = new Set(view.seats.map((s) => s.seat));
  assert.equal(view.seats.length, seats);
  view.spaces.forEach((sp, i) => {
    assert.equal(sp.index, i);
    assert.ok(spaceToSlot(L, i) >= 0);
    for (const p of sp.pawns) assert.ok(seatSet.has(p.seat), 'pawn seat in range');
  });
  for (const s of view.waitingSeats) assert.ok(seatSet.has(s));
  return view;
}

function playBoard(m, L, seats, rnd) {
  let guard = 0;
  while (matchResult(m) === null) {
    assert.ok(++guard < 20000, 'match did not end');
    const before = buildMatchView(m.game, m.humanSeat);
    const a = whoActs(m);
    assert.ok(a, 'actor');
    let events;
    if (a.human) {
      const opts = humanOptions(m);
      assert.ok(opts.length > 0, 'human has options');
      const l = opts[Math.floor(rnd() * opts.length)];
      const intent = l.type === 'bribe' ? { type: 'bribe', amount: l.min + Math.floor(rnd() * (l.max - l.min + 1)) } : l;
      const r = applyHuman(m, intent);
      assert.ok(r.ok, JSON.stringify(r));
      events = r.events;
    } else events = stepAi(m);
    const moves = [];
    for (const e of events) if (e.event.type === 'moved') moves.push({ seat: e.event.seat, from: e.event.from, to: e.event.to, path: e.event.path });
    const hops = planHops(moves, m.game.spaces.length);
    for (const h of hops) { assert.ok(h.space >= 0 && h.space < L); assert.ok(h.seat >= 0 && h.seat < seats); }
    if (hops.length) {
      const t = moveTiming(true);
      const an = new MoveAnimator(hops, t.step, t.lead, t.tail);
      let g2 = 0;
      while (!an.done && g2++ < 5000) { an.advance(0.1); const c = an.current; if (c) { const v = viewWithPawnAt(before, c.seat, c.space); assert.equal(v.spaces.length, L); } }
      viewWithPawnAt(before, hops[0].seat, null);
    }
    drainEvents(m);
    hudViewChecks(m, L, seats);
  }
  return matchResult(m);
}

function rngOf(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// Mirrors DcHud.runAdvance's stop loop.
function advance(s0, log, last = false) {
  let s = s0;
  for (let guard = 0; guard < 8; guard++) {
    const n = runNext(s);
    if (n.kind === 'match') break;
    if (n.kind === 'choose') s = chooseNode(s, n.options[last ? n.options.length - 1 : 0].id);
    else if (n.kind === 'shop') { log.push('shop'); const offer = stopOffers(s).entries.find((x) => x.kind === 'powerup' && x.affordable); if (offer) s = buyPowerUp(s, offer.id); s = leaveStop(s); }
    else throw new Error('end before next board');
  }
  return s;
}

test('whole run replay: 24 seeds x (first-listed route, last-listed route incl. the shortcut), random human play, forced wins to reach the boss', () => {
  let bossReached = 0, lossRuns = 0, boardsPlayed = 0;
  for (const pickLast of [false, true]) for (let seed = 1; seed <= 24; seed++) {
    const rnd = rngOf(seed * 7919 + (pickLast ? 1 : 2));
    let s = createRun(seed);
    for (let board = 1; board <= RUN_BOARD_COUNT; board++) {
      assert.equal(s.boardIndex, board);
      assert.equal(s.status, 'playing');
      let m, L, seats;
      if (board === 1) {
        m = createLessonMatch();
        const setup = matchSetup(s, 0);
        assert.deepEqual(noBase(setup.config), runConfig(1, [], []).config, 'start node keeps the board-one config');
        L = setup.config.boardLen; seats = setup.players;
      } else {
        const setup = matchSetup(s, 0);
        assert.ok([12, 20].includes(setup.config.boardLen), 'boardLen set');
        assert.ok(setup.players >= 2 && setup.players <= 4);
        L = setup.config.boardLen; seats = setup.players;
        m = createMatch({ seed: 5000 + seed * 10 + board, players: setup.players, personas: [...setup.personas], config: setup.config });
        if (s.ownedPowerUpIds.length) {
          const plain = createMatch({ seed: 5000 + seed * 10 + board, players: setup.players, personas: [...setup.personas], config: onlyBase(setup.config) });
          assert.equal(m.humanSeat, plain.humanSeat);
          // no power-up changes starting coins any more (fat-purse is gone): every seat starts as on the plain board
          for (const p of m.game.players) assert.equal(p.coins, plain.game.players[p.seat].coins, 'power-ups leave start coins alone');
        }
      }
      assert.equal(m.game.spaces.length, L);
      assert.equal(m.game.players.length, seats);
      hudViewChecks(m, L, seats);
      const r = playBoard(m, L, seats, rnd);
      boardsPlayed++;
      const won = (seed % 4 === 0) ? r.humanWon : true;
      s = runMatchResult(s, { won, siegeWins: 0 });
      if (!won) { lossRuns++; assert.equal(s.status, 'lost'); assert.equal(runNext(s).kind, 'end'); break; }
      if (s.status === 'won') { assert.ok(board === RUN_BOARD_COUNT || board === RUN_BOARD_COUNT - 1); bossReached++; assert.equal(runNext(s).kind, 'end'); break; }
      assert.equal(s.status, 'playing');
      s = advance(s, [], pickLast);
    }
  }
  console.log(`boards played ${boardsPlayed}, bosses reached ${bossReached}, loss runs ${lossRuns}`);
  assert.ok(bossReached >= 30);
});

test('auto-picks across the map reach the boss board with accepted ids', () => {
  let s = createRun(1);
  const log = [];
  for (let b = 1; b < RUN_BOARD_COUNT; b++) { s = runMatchResult(s, { won: true }); s = advance(s, log); }
  assert.equal(s.boardIndex, RUN_BOARD_COUNT);
  const setup = matchSetup(s, 0);
  assert.ok(setup.config.boardLen === 20 && setup.players === 4);
  const m = createMatch({ seed: 9, players: setup.players, personas: [...setup.personas], config: setup.config });
  hudViewChecks(m, 20, 4);
  console.log('stops passed', log.join(','), 'owned', s.ownedPowerUpIds.join(','));
});

test('seatMods: power-up mods sit on the human seat only and change no start coins, boards 2..6', () => {
  for (let b = 2; b <= RUN_BOARD_COUNT; b++) {
    let s = createRun(3);
    for (let k = 1; k < b; k++) { s = runMatchResult(s, { won: true }); s = advance(s, []); }
    s = { ...s, ownedPowerUpIds: ['free-ogre', 'cheap-ogres'] };
    const setup = matchSetup(s, 0);
    const mk = (cfg) => createMatch({ seed: 77 + b, players: setup.players, personas: [...setup.personas], config: cfg });
    const m = mk(setup.config), plain = mk(onlyBase(setup.config));
    assert.equal(m.game.players[m.humanSeat].coins, plain.game.players[plain.humanSeat].coins);
    for (const p of m.game.players) {
      const mod = m.game.config.seatMods?.[p.seat] ?? {};
      assert.equal(mod.freeOgres, p.seat === m.humanSeat ? 1 : undefined, `free-ogre only on the human seat (seat ${p.seat})`);
      assert.equal(mod.housePriceDelta, p.seat === m.humanSeat ? -1 : undefined, `cheap-ogres only on the human seat (seat ${p.seat})`);
    }
  }
});

test('loss ends the run and a fresh run restarts at board one', () => {
  let s = createRun(1);
  s = runMatchResult(s, { won: false });
  assert.deepEqual(runNext(s), { kind: 'end', won: false });
  assert.throws(() => matchSetup(s, 0));
  s = createRun(1);
  assert.equal(s.boardIndex, 1);
});
