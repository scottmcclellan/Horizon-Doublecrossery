/**
 * Doublecrossery bot decisions, ported from the prototype's `bot*` functions
 * (games/doublecrossery/index.html: botBid, botWants, botSwing, botMoves, botSiegePick, botPolitics).
 *
 * Pure: reads only the public GameState, draws randomness only from the `rng` argument (a stream separate from
 * the match RNG in `GameState.rng`), never mutates its inputs.
 */
import { GAME_DATA, feeOf, type Persona, type RivalSkill } from './data';
import { adjacentSets } from './deal';
import { createRng, type Rng } from './rng';
import { applyIntent, createGame, netWorth, setsOwned, siegeOptions, swingTargetOf, suddenDeathTargetOf, type CreateGameOptions } from './rules';
import type { EndReason, GameState, Intent, Seat, SetId, SiegeOption } from './types';

/**
 * Prototype numbers that are not in game-data.json (kept here as named constants until the data file grows them):
 * Warlord front-line variants, capture weights, table politics, Cautious bribe cushion.
 */
const AI_TUNING = {
  warlordPersona: 'warlord',
  cautiousPersona: 'cautious',
  /** Warlord on a front-line set: buy reserve share and bribe ceiling above price. */
  frontLineReserveShare: 0,
  frontLineMaxBribeOverPrice: 3,
  /** Coins a bribe must leave: default, and Cautious. (Engine itself enforces >= engine.bribeMinCoinsLeft.) */
  bribeCoinsLeft: 1,
  cautiousBribeCoinsLeft: 2,
  /** Siege value weights: chip a guarded set / capture an unguarded one; Warlord prefers captures. */
  chipWeight: 1,
  captureWeight: 3,
  warlordChipWeight: 0.5,
  warlordCaptureWeight: 5,
  revengeWeight: 1.5,
  /** Table politics. */
  leaderTargetMinShift: 0.05,
  leaderTargetMultiplier: 1.6,
  spareTargetShareOfLeader: 0.6,
  spareAttackerShareOfLeader: 0.69,
  spareBreakWinChance: 0.8,
  /** Extra win chance a bot demands per gold of siege fee. */
  feeWinChancePerGold: 0.05,
  /** Ganging up on the leader (most properties, then coins): win-chance threshold drop and value boost, both scaled by the persona's leaderBias. */
  leaderThresholdDrop: 0.08,
  leaderValueBoost: 2,
  /** Sudden death on: blocking a player one set from the target (win-chance threshold drop, value multiplier). */
  suddenBlockDrop: 0.3,
  suddenBlockValueMul: 3,
  /** Sudden death on: a capture that brings the attacker within one set of the target (threshold drop, value multiplier). */
  suddenRaceDrop: 0.15,
  suddenRaceValueMul: 2,
  /** Sudden death on: buying a set that brings the bot within one set of the target ignores the cash reserve. */
  suddenBuyIgnoresReserve: true,
  /** Floor for a bot's siege win-chance threshold, however many drops apply. */
  minSiegeWinChanceFloor: 0.15,
  /** Castles on: buy a guard (not a castle) on a set with none when the persona's minSiegeWinChance is at most this (front line: the second value). */
  castleGuardWinChance: 0.4,
  castleFrontLineGuardWinChance: 0.5,
  /** Castles on: a tile whose landing chance is below this share of the board average gets a guard. */
  castleLowTrafficShare: 1,
  /** Swing choice: weight of the expected enemy toll over the next turn's roll, from the space a swing option lands on. */
  swingExposureWeight: 1,
  /** Swing choice: scores within this many coins count as tied (the bot's RNG then picks among them). */
  swingTieEpsilon: 1e-9,
  /**
   * PROVISIONAL tuning: chance per decision that a rival with a legal aggressive option (buy, bribe, siege) takes it
   * even though the normal logic would not (ignoring cash reserve, price ceiling, win-chance threshold).
   */
  blunderChance: { weak: 0.45, average: 0.12, sharp: 0 },
  /** PROVISIONAL: a reckless bribe bids this share of the way from the minimum up to the maximum the prompt allows. */
  recklessBribeShare: 1,
  /** PROVISIONAL: a reckless siege picks the option with the lowest win chance (true) instead of the highest. */
  recklessSiegeWorst: true,
} as const;

/**
 * Rich bidding (SeatMods.richBids, AI seats only): spare gold above `reserve` raises the bribe ceiling by
 * floor(spare * share[skill]) up to maxExtra, plus setBonus when the set completes or blocks a neighbour cluster.
 */
export const RICH_BID = {
  reserve: 10,
  maxExtra: 8,
  share: { weak: 0, average: 0.15, sharp: 0.25 },
  setBonus: 2,
} as const;

/** Who holds set `h`: its owner, else the current top bidder, else null. */
function holderOf(state: GameState, h: SetId): Seat | null {
  return state.owners[h] ?? state.bribes[h]?.who ?? null;
}

/**
 * True when one single player (the bidder itself: taking `g` completes its cluster; a rival: taking `g` blocks it)
 * currently holds every set touching `g`.
 */
function wantsSetMore(state: GameState, g: SetId): boolean {
  const near = adjacentSets(state.spaces, g);
  if (near.length === 0) return false;
  const first = holderOf(state, near[0]);
  if (first === null) return false;
  return near.every((h) => holderOf(state, h) === first);
}

function personaOf(state: GameState, seat: Seat, persona: string): Persona {
  return (
    GAME_DATA.personas[persona] ??
    GAME_DATA.personas[state.players[seat]?.persona ?? ''] ??
    GAME_DATA.personas.balanced
  );
}

function tileToll(state: GameState, i: number): number {
  const g = state.spaces[i].g as SetId;
  const size = GAME_DATA.sets[g].size;
  const c = state.config;
  const base = size === 1 ? c.rent1 : size === 2 ? c.rent2 : c.rent3;
  return base + (state.reinforced.includes(i) ? c.houseBonus : 0) + (state.castles?.includes(i) ? GAME_DATA.castle.tollBonus : 0);
}

/** A set that borders a set owned (or currently led in bribes) by another player. */
function onFront(state: GameState, seat: Seat, g: SetId): boolean {
  return adjacentSets(state.spaces, g).some((h) => {
    const o = state.owners[h] ?? state.bribes[h]?.who ?? null;
    return o !== null && o !== seat;
  });
}

function isWarlordFront(state: GameState, seat: Seat, persona: string, g: SetId): boolean {
  return persona === AI_TUNING.warlordPersona && onFront(state, seat, g);
}

/** Expected coin cost of standing on tile `i` (negative is good). */
function destCost(state: GameState, seat: Seat, i: number): number {
  const sp = state.spaces[i];
  if (sp.t === 'lucky') {
    const table = state.config.treasureTable;
    if (table && table.length > 0) return -(table.reduce((a, b) => a + b, 0) / table.length);
    return -(sp.amt as number);
  }
  if (sp.t === 'tough') return sp.amt as number;
  if (sp.t === 'thief') return -GAME_DATA.thief.steal / 2; // steals up to 2 from someone, if anyone has coins
  if (sp.t === 'move' || sp.t === 'swing') return 0;
  if (sp.t === 'tribute') return -state.players.filter((q) => q.seat !== seat && !q.out).length;
  if (state.phase === 'bribe') return -0.5;
  const o = state.owners[sp.g as SetId] ?? null;
  if (o === null) return -0.5;
  if (o === seat) return 0;
  return tileToll(state, i);
}

function isRevenge(state: GameState, seat: Seat, o: SiegeOption): boolean {
  const L = state.stats.lost[o.to];
  return !!(L && L.from === seat && L.by === o.owner);
}

/** Table politics: trailing bots lean on the leader and spare other underdogs unless a capture is easy. */
function politics(state: GameState, seat: Seat): (o: SiegeOption) => { min: number; m: number } {
  const alive = state.players.filter((q) => !q.out);
  const nw: Record<number, number> = {};
  for (const q of alive) nw[q.seat] = netWorth(state, q.seat);
  const top = Math.max(...alive.map((q) => nw[q.seat]));
  const leader = alive.find((q) => nw[q.seat] === top);
  return (o) => {
    if (!leader || seat === leader.seat) return { min: 0, m: 1 };
    if (o.owner === leader.seat)
      return { min: AI_TUNING.leaderTargetMinShift, m: AI_TUNING.leaderTargetMultiplier };
    if (
      nw[o.owner] < top * AI_TUNING.spareTargetShareOfLeader &&
      nw[seat] < top * AI_TUNING.spareAttackerShareOfLeader &&
      o.pWin < AI_TUNING.spareBreakWinChance
    ) {
      return { min: -1, m: 0 };
    }
    return { min: 0, m: 1 };
  };
}

/**
 * The table leader as seen by `seat`: among the others (alive, not `seat`), the player owning the most
 * properties (sets), ties broken by coins. Null when still tied, when no one else is alive, or when the best
 * player owns nothing.
 */
export function leaderSeat(state: GameState, seat: Seat): Seat | null {
  const owned: Record<number, number> = {};
  for (const o of Object.values(state.owners)) if (o !== null) owned[o] = (owned[o] ?? 0) + 1;
  let topProps = 0;
  let topCoins = -Infinity;
  let leader: Seat | null = null;
  for (const q of state.players) {
    if (q.out || q.seat === seat) continue;
    const props = owned[q.seat] ?? 0;
    if (props === 0) continue;
    if (props > topProps || (props === topProps && q.coins > topCoins)) {
      topProps = props;
      topCoins = q.coins;
      leader = q.seat;
    } else if (props === topProps && q.coins === topCoins) leader = null;
  }
  return leader;
}

/** True when `seat` and `other` are both in the boss pack (SeatMods.pack): pack members never pick each other as a victim. */
function samePack(state: GameState, seat: Seat, other: Seat): boolean {
  return seat !== other && state.config.seatMods?.[seat]?.pack === true && state.config.seatMods?.[other]?.pack === true;
}

function siegePick(state: GameState, seat: Seat, persona: string): SiegeOption | null {
  const per = personaOf(state, seat, persona);
  const warlord = persona === AI_TUNING.warlordPersona;
  const P = politics(state, seat);
  const fee = feeOf(state.config);
  const leader = leaderSeat(state, seat);
  const bias = per.leaderBias ?? 0;
  const sd = suddenDeathTargetOf(state);
  let best: { o: SiegeOption; val: number } | null = null;
  for (const o of siegeOptions(state, seat)) {
    if (samePack(state, seat, o.owner)) continue;
    const pm = P(o);
    const onLeader = leader !== null && o.owner === leader;
    let drop = onLeader ? AI_TUNING.leaderThresholdDrop * bias : 0;
    let awareMul = 1;
    if (sd !== null) {
      // Block a player one set from winning (a capture takes a set off them); race when a capture gets me within one.
      if (!o.def && setsOwned(state, o.owner) >= sd - 1) {
        drop += AI_TUNING.suddenBlockDrop;
        awareMul *= AI_TUNING.suddenBlockValueMul;
      }
      if (!o.def && setsOwned(state, seat) + 1 >= sd - 1) {
        drop += AI_TUNING.suddenRaceDrop;
        awareMul *= AI_TUNING.suddenRaceValueMul;
      }
    }
    if (pm.m === 0 || o.pWin <
        Math.max(
          AI_TUNING.minSiegeWinChanceFloor,
          per.minSiegeWinChance + fee * AI_TUNING.feeWinChancePerGold - pm.min - drop,
        )
    )
      continue;
    const weight = o.def
      ? warlord
        ? AI_TUNING.warlordChipWeight
        : AI_TUNING.chipWeight
      : warlord
        ? AI_TUNING.warlordCaptureWeight
        : AI_TUNING.captureWeight;
    const boost = onLeader ? 1 + AI_TUNING.leaderValueBoost * bias : 1;
    const val = awareMul * pm.m * boost * o.pWin * weight * (isRevenge(state, seat, o) ? AI_TUNING.revengeWeight : 1);
    if (!best || val > best.val) best = { o, val };
  }
  return best ? best.o : null;
}

/**
 * One intent the engine accepts for `seat` in `state`: attack-or-roll at await_action, roll at await_roll,
 * the prompt answer at prompt. `rng` is the bot's own stream.
 */
export function chooseIntent(state: GameState, seat: Seat, persona: string, rng: Rng, skill: RivalSkill = 'sharp'): Intent {
  if (state.step === 'await_roll') return { type: 'roll' };
  if (state.step === 'await_action') {
    if (!state.attacked) {
      if (skill !== 'sharp') {
        // Reckless: overrides the normal pick and starts a long-shot siege.
        let rash: SiegeOption | null = null;
        for (const c of siegeOptions(state, seat))
          if (!samePack(state, seat, c.owner) && (!rash || (AI_TUNING.recklessSiegeWorst ? c.pWin < rash.pWin : c.pWin > rash.pWin))) rash = c;
        if (rash && rng.next() < AI_TUNING.blunderChance[skill]) return { type: 'siege', from: rash.from, to: rash.to };
      }
      const o = siegePick(state, seat, persona);
      if (o) return { type: 'siege', from: o.from, to: o.to };
    }
    return { type: 'roll' };
  }
  const pr = state.prompt;
  if (state.step !== 'prompt' || !pr) throw new Error(`no decision to make at step ${state.step}`);
  const per = personaOf(state, seat, persona);
  const p = state.players[seat];

  // Boss pack: never outbid a top bribe held by a pack mate (a pass; outbidding the person uses the normal logic below).
  if (pr.kind === 'bribe') {
    const top = state.bribes[pr.set]?.who;
    if (top !== undefined && samePack(state, seat, top)) return { type: 'pass' };
  }

  if (skill !== 'sharp') {
    // Reckless: buy or bribe regardless of cash reserve or price ceiling, as long as the engine accepts it.
    if (pr.kind === 'buy' && p.coins > pr.price && rng.next() < AI_TUNING.blunderChance[skill]) return { type: 'buy' };
    if (pr.kind === 'bribe' && pr.min <= pr.max && rng.next() < AI_TUNING.blunderChance[skill])
      return { type: 'bribe', amount: Math.min(pr.max, Math.max(pr.min, Math.round(pr.min + (pr.max - pr.min) * AI_TUNING.recklessBribeShare))) };
  }

  switch (pr.kind) {
    case 'buy': {
      const reserve = isWarlordFront(state, seat, persona, pr.set)
        ? AI_TUNING.frontLineReserveShare
        : per.buyReserveShareOfStart;
      const sdT = suddenDeathTargetOf(state);
      const racing =
        AI_TUNING.suddenBuyIgnoresReserve && sdT !== null && setsOwned(state, seat) + 1 >= sdT - 1;
      return p.coins > pr.price && (racing || p.coins - pr.price >= state.config.start * reserve)
        ? { type: 'buy' }
        : { type: 'pass' };
    }
    case 'bribe': {
      const over = isWarlordFront(state, seat, persona, pr.set)
        ? AI_TUNING.frontLineMaxBribeOverPrice
        : per.maxBribeOverPrice;
      const need = pr.min;
      let left: number =
        persona === AI_TUNING.cautiousPersona
          ? AI_TUNING.cautiousBribeCoinsLeft
          : AI_TUNING.bribeCoinsLeft;
      let extra = 0;
      if (state.config.seatMods?.[seat]?.richBids === true) {
        extra = Math.min(RICH_BID.maxExtra, Math.floor(Math.max(0, p.coins - RICH_BID.reserve) * RICH_BID.share[skill]));
        if (extra > 0 && wantsSetMore(state, pr.set)) extra += RICH_BID.setBonus;
      }
      if (extra > 0) {
        const ceiling = pr.price + over + extra;
        if (need > ceiling) return { type: 'pass' };
        // Rich: no soft pass up to the half-way point of the extra, then a linear rise to 1 just above the ceiling.
        const soft = pr.price + over + Math.floor(extra / 2);
        const chance = need <= soft ? 0 : (need - soft) / (ceiling - soft + 1);
        if (need > pr.price && rng.next() < chance) return { type: 'pass' };
        if (need > pr.price + over) left = Math.max(left, RICH_BID.reserve);
      } else {
        if (need > pr.price + over) return { type: 'pass' };
        if (need > pr.price && rng.next() < (need - pr.price) / (over + 1)) return { type: 'pass' };
      }
      return p.coins - need >= left && need <= pr.max
        ? { type: 'bribe', amount: need }
        : { type: 'pass' };
    }
    case 'reinforce':
      if (pr.castlePrice !== undefined || pr.guardOk === false) return chooseReinforce(state, seat, per, pr);
      return p.coins - pr.price >= per.cashKeptAfterReinforcing
        ? { type: 'reinforce' }
        : { type: 'pass' };
    case 'move_choice':
      return { type: 'move_choice', move: destCost(state, seat, pr.dest) < pr.cost };
    case 'swing': {
      // Landing value plus a look-ahead of the enemy toll the next roll could run into from that space; lower is better.
      const options: Array<{ dir: 1 | -1 | 0; to: number }> = [];
      for (const dir of [1, -1, 0] as const) {
        const to = swingTargetOf(pr, dir);
        if (to !== null) options.push({ dir, to });
      }
      const scored = options.map((o) => ({ dir: o.dir, score: destCost(state, seat, o.to) + AI_TUNING.swingExposureWeight * tollExposure(state, seat, o.to) }));
      const best = Math.min(...scored.map((o) => o.score));
      const tied = scored.filter((o) => o.score - best <= AI_TUNING.swingTieEpsilon);
      return { type: 'swing', dir: tied.length === 1 ? tied[0].dir : tied[Math.min(tied.length - 1, Math.floor(rng.next() * tied.length))].dir };
    }
    case 'thief':
      // Rob the player with the most owned sets (tie-break most coins); the prompt lists targets in that order.
      // Boss pack: the first listed target that is not a pack mate (the person); with none, the preferred one stays (forced).
      return { type: 'thief', target: pr.targets.find((t) => !samePack(state, seat, t.seat))?.seat ?? pr.preferred };
  }
}

/** Probability of each dice total (index = total) for the match's dice count and die size. */
function diceDistribution(state: GameState): number[] {
  const sides = GAME_DATA.engine.dieSides;
  let dist: number[] = [1];
  for (let d = 0; d < state.config.dice; d++) {
    const next = new Array(dist.length + sides).fill(0);
    dist.forEach((w, k) => {
      for (let f = 1; f <= sides; f++) next[k + f] += w / sides;
    });
    dist = next;
  }
  return dist;
}

/**
 * Expected enemy toll `seat` would pay on its next roll if it stood on `from`: the toll of every enemy-owned space
 * ahead, weighted by the chance the dice land exactly there. Zero in the bribe phase (nothing is owned yet).
 */
function tollExposure(state: GameState, seat: Seat, from: number): number {
  if (state.phase !== 'main') return 0;
  const L = state.spaces.length;
  const dist = diceDistribution(state);
  let sum = 0;
  for (let k = 0; k < dist.length; k++) {
    if (!dist[k]) continue;
    const t = (from + k) % L;
    const sp = state.spaces[t];
    if (sp.t !== 'prop') continue;
    const o = state.owners[sp.g as SetId] ?? null;
    if (o !== null && o !== seat) sum += dist[k] * tileToll(state, t);
  }
  return sum;
}

/** Share of the average landing chance a tile must fall below to count as low traffic. */
function landingTraffic(state: GameState, seat: Seat, tile: number): number {
  const L = state.spaces.length;
  const dist = diceDistribution(state);
  const at = (t: number): number => {
    let sum = 0;
    for (const q of state.players) {
      if (q.seat === seat || q.out) continue;
      sum += dist[(((t - q.pos) % L) + L) % L] ?? 0;
    }
    return sum;
  };
  return at(tile);
}

function chooseReinforce(
  state: GameState,
  seat: Seat,
  per: Persona,
  pr: Extract<NonNullable<GameState['prompt']>, { kind: 'reinforce' }>,
): Intent {
  const p = state.players[seat];
  const keep = per.cashKeptAfterReinforcing;
  const guardAffordable = pr.guardOk !== false && p.coins - pr.price >= keep;
  const castlePrice = pr.castlePrice;
  const castleAffordable = castlePrice !== undefined && p.coins - castlePrice >= keep;
  const hasGuard = state.reinforced.some((j) => state.spaces[j].g === pr.set);
  const bar = onFront(state, seat, pr.set) ? AI_TUNING.castleFrontLineGuardWinChance : AI_TUNING.castleGuardWinChance;
  let avg = 0;
  for (let i = 0; i < state.spaces.length; i++) avg += landingTraffic(state, seat, i);
  avg /= state.spaces.length;
  const lowTraffic = landingTraffic(state, seat, pr.tile) < avg * AI_TUNING.castleLowTrafficShare;
  const wantGuard = (!hasGuard && per.minSiegeWinChance <= bar) || lowTraffic;
  if (wantGuard) return guardAffordable ? { type: 'reinforce' } : { type: 'pass' };
  return castleAffordable ? { type: 'reinforce', castle: true } : { type: 'pass' };
}

/** Per-seat bot RNG stream, derived from a match seed; independent of the match RNG in GameState. */
export function createBotRng(seed: number, seat: Seat): Rng {
  let h = (seed >>> 0) ^ 0x9e3779b9;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ ((seat + 1) * 0x27d4eb2f), 0xc2b2ae35);
  h ^= h >>> 15;
  return createRng(h >>> 0);
}

export interface PlayBotGameOptions {
  seed: number;
  /** Player count (2-6); ignored when `personas` is given. */
  players?: number;
  /** Persona per player in pre-shuffle order; default is the bot-seat roster order. */
  personas?: string[];
  config?: CreateGameOptions['config'];
  starterBoard?: boolean;
  /** Seed for the bot RNG streams (default: `seed`). */
  botSeed?: number;
  /** Safety cap on intents. */
  maxSteps?: number;
}

export interface BotGameResult {
  state: GameState;
  winner: Seat | null;
  endReason: EndReason | null;
  rounds: number;
  knockouts: number;
  steps: number;
  /** Every accepted intent, in order. */
  intents: Array<{ seat: Seat; intent: Intent }>;
}

/** Plays a full all-bot game. Throws (with seed, seat, intent and reason) if the engine rejects a bot intent. */
export function playBotGame(opts: PlayBotGameOptions): BotGameResult {
  const n = opts.personas ? opts.personas.length : (opts.players ?? 4);
  const seats = GAME_DATA.botSeats;
  const players = Array.from({ length: n }, (_, i) => ({
    id: `bot${i}`,
    name: `Bot ${i}`,
    isAi: true,
    persona: opts.personas ? opts.personas[i] : seats[i % seats.length].persona,
  }));
  let state = createGame({
    seed: opts.seed,
    players,
    config: opts.config,
    starterBoard: opts.starterBoard,
  });
  const botSeed = opts.botSeed ?? opts.seed;
  const rngs = state.players.map((p) => createBotRng(botSeed, p.seat));
  const intents: BotGameResult['intents'] = [];
  const cap = opts.maxSteps ?? 100000;
  let steps = 0;
  while (state.step !== 'over') {
    if (steps >= cap) throw new Error(`playBotGame: seed ${opts.seed} exceeded ${cap} steps`);
    const seat = state.turn;
    const persona = state.players[seat].persona ?? 'balanced';
    const intent = chooseIntent(state, seat, persona, rngs[seat]);
    const r = applyIntent(state, seat, intent);
    if (!r.ok) {
      throw new Error(
        `bot intent rejected: seed=${opts.seed} seat=${seat} persona=${persona} step=${state.step} intent=${JSON.stringify(intent)} reason=${r.reason}`,
      );
    }
    intents.push({ seat, intent });
    state = r.state;
    steps++;
  }
  return {
    state,
    winner: state.winner,
    endReason: state.endReason,
    rounds: state.round,
    knockouts: state.stats.knockouts,
    steps,
    intents,
  };
}
