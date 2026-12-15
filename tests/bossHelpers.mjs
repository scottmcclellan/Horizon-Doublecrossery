// Shared helpers for the boss-board tests (bossPowers, bossPack, bossIntro): real runs walked to the boss node, real matches built
// from matchSetup, scripted landings on constructed states, and a seeded full-match player. Not a test file itself.
import assert from 'node:assert/strict';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, drainEvents, matchResult as playResult } from '../scripts/core/matchController.ts';
import { applyIntent, createRng } from '../scripts/core/rules.ts';
import { chooseIntent } from '../scripts/core/ai.ts';
import {
  createRun, runNext, chooseNode, leaveStop, matchSetup, matchResult, runNode, mapIdForSeed, bossNameFor, mulberry32, BRANCH_MAP_IDS,
} from '../scripts/core/runData.ts';

export const MAPS = [...BRANCH_MAP_IDS];

/** Advances through choices (option `pick`) and stops until a match is next. */
export function toMatch(s, pick = 0) {
  for (let i = 0; i < 12 && s.status === 'playing'; i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') return s;
    if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.min(pick, nx.options.length - 1)].id);
    else s = leaveStop(s);
  }
  return s;
}

/** The run state at its boss board (every earlier board won along route `pick`), or at board `boardIndex` when `stopAt` says so. */
export function runAtBoss(seed, pick = 0) {
  let s = toMatch(createRun(seed), pick);
  for (let i = 0; i < 12 && s.status === 'playing'; i++) {
    if (runNode(s).boss) return s;
    s = toMatch(matchResult(s, { won: true, goldEarned: 0 }), pick);
  }
  throw new Error(`seed ${seed}: no boss board reached`);
}

/** All run states of one route, board by board, to the end (the last one is the boss). */
export function runBoards(seed, pick = 0) {
  const out = [];
  let s = toMatch(createRun(seed), pick);
  while (s.status === 'playing') {
    out.push(s);
    s = toMatch(matchResult(s, { won: true, goldEarned: 0 }), pick);
  }
  return out;
}

/** First seed (from 1) whose map is `mapId`. */
export function seedOfMap(mapId, from = 1) {
  for (let s = from; s < from + 30; s++) if (mapIdForSeed(s) === mapId) return s;
  throw new Error('no seed for ' + mapId);
}

export function buildMatch(s, humanSeat = 0, matchSeed = s.seed * 10 + s.boardIndex) {
  const set = matchSetup(s, humanSeat);
  return createMatch({ seed: matchSeed, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config, humanIndex: humanSeat });
}

/** A real boss board match for `mapId`: { s, m, boss (engine seat), rivals (the other two AI seats), human }. */
export function bossMatch(mapId, { seed = seedOfMap(mapId), humanSeat = 0, pick = 0 } = {}) {
  const s = runAtBoss(seed, pick);
  const m = buildMatch(s, humanSeat);
  const name = bossNameFor(mapId);
  const boss = m.game.players.find((p) => p.name === name).seat;
  const rivals = m.game.players.filter((p) => p.isAi && p.seat !== boss).map((p) => p.seat);
  return { s, m, boss, rivals, human: m.humanSeat, name };
}

export const clone = (g) => structuredClone(g);

/** Puts `seat` on its turn, `dice` away from `tile`, awaiting its roll in the main phase (a constructed state on a real board). */
export function prep(g, seat, tile, dice = [1, 2]) {
  const L = g.spaces.length;
  g.turn = seat; g.step = 'await_action'; g.prompt = null; g.attacked = false; g.phase = 'main';
  g.config.scripted = true; g.diceQueue = [...dice];
  g.players[seat].pos = (((tile - dice[0] - dice[1]) % L) + L) % L;
  g.players[seat].laps = Math.max(g.players[seat].laps, 1);
  return g;
}
export function roll(g, seat) {
  const r = applyIntent(g, seat, { type: 'roll' });
  assert.ok(r.ok, r.reason);
  return r;
}
export const tilesOf = (g, set) => g.spaces.map((c, i) => (c.g === set ? i : -1)).filter((i) => i >= 0);
/** Sets that have tiles on this board, with a chamber-count of at least `min`. */
export function boardSets(g, min = 1) {
  const sets = [...new Set(g.spaces.filter((c) => c.g !== undefined).map((c) => c.g))];
  return sets.filter((k) => tilesOf(g, k).length >= min);
}

function humanIntent(m, rng) {
  const o = humanOptions(m);
  const p = o[Math.floor(rng() * o.length)];
  if (p.type === 'bribe') return { type: 'bribe', amount: p.min };
  if (p.type === 'siege') return { type: 'siege', from: p.from, to: p.to };
  if (p.type === 'thief') return { type: 'thief', target: p.target };
  return p;
}

/**
 * Plays a match to its end (or `maxSteps`): the person acts with a seeded random policy, every other seat via stepAi. `onStep(before, events,
 * seat, human)` runs after each applied intent with a deep copy of the state from before it. Returns the number of steps.
 */
export function playOut(m, rngSeed, onStep, maxSteps = 6000, humanAi = false) {
  const rng = mulberry32(rngSeed);
  const bot = createRng(rngSeed); // humanAi: the person's seat plays with the AI policy (balanced, sharp), so it owns sets, is besieged, bribed against and robbed
  let n = 0;
  while (n < maxSteps && playResult(m) === null) {
    const a = whoActs(m);
    const before = onStep ? clone(m.game) : null;
    let evs;
    if (a.human) {
      const r = applyHuman(m, humanAi ? chooseIntent(m.game, a.seat, 'balanced', bot, 'sharp') : humanIntent(m, rng));
      assert.ok(r.ok, r.reason);
      evs = r.events;
    } else evs = stepAi(m);
    if (onStep) onStep(before, evs, a.seat, a.human);
    n++;
  }
  drainEvents(m);
  return n;
}
