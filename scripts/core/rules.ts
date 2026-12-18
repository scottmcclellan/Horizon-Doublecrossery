/**
 * Doublecrossery rules engine: pure, deterministic, seeded. Ported from the single-file prototype
 * (games/doublecrossery/index.html, engine section plus the decision half of `loop()`).
 *
 * Turn state machine (spec section 3):
 *   await_action -> (siege) -> await_roll -> roll -> move -> [settle bribe phase] -> land
 *   -> at most one prompt (bribe | buy | reinforce | move_choice | swing | thief; move and swing chain into
 *   exactly one further landing and prompt) -> end_turn.
 *
 * Pure: no DOM, no ambient randomness or clock; every random draw comes from the generator whose 32-bit state
 * lives in `GameState.rng`.
 */
import { GAME_DATA, DEFAULTS, boardLenFor, feeOf, minLeft, suddenDeathTarget } from './data';
import type { SeatMods } from './data';
import { adjacentSets, dealBoardChecked, dealStarterChecked } from './deal';
import { cloneDeep } from './clone';
import { createRng, type Rng } from './rng';
import type {
  ApplyResult,
  Bribe,
  Config,
  EndReason,
  GameEvent,
  GameState,
  Intent,
  KnockoutCause,
  LegalIntent,
  MoveKind,
  Player,
  Prompt,
  Seat,
  SetId,
  SettledSet,
  Space,
  SiegeOption,
  Snapshot,
  Stats,
} from './types';

export type { Config, SetId, Seat, SpaceType, Space, KnockoutCause, KnockoutRecord, Player, Bribe, CaptureRecord, Prompt, PromptKind, Step, Phase, EndReason, SiegeLogEntry, BribeLogEntry, SettledSet, Stats, GameState, SiegeOption, Intent, LegalIntent, MoveKind, GameEvent, EventType, ApplyResult, Snapshot } from './types';
export { createRng } from './rng';
export type { Rng } from './rng';

const { engine } = GAME_DATA;

/* ---------- small helpers ---------- */

interface Ctx {
  s: GameState;
  ev: GameEvent[];
  rng: Rng;
}

function inc<K extends string | number>(rec: Record<K, number>, key: K, by = 1): void {
  rec[key] = (rec[key] ?? 0) + by;
}

function setSize(g: SetId): number {
  return GAME_DATA.sets[g].size;
}

/** Price of a set (pair, triple or single star). */
function setPrice(c: Config, g: SetId): number {
  const size = setSize(g);
  return size === 1 ? c.price1 : size === 2 ? c.price2 : c.price3;
}

function setToll(c: Config, g: SetId): number {
  const size = setSize(g);
  return size === 1 ? c.rent1 : size === 2 ? c.rent2 : c.rent3;
}

/** One per-seat bonus (SeatMods) of `seat`; 0 when the seat has none. The single read point for every seat modifier. */
export function seatMod(s: GameState, seat: Seat, key: Exclude<keyof SeatMods, 'richBids' | 'pack' | 'housePriceFixed' | 'castlePriceFixed' | 'bossChamber'>): number {
  return s.config.seatMods?.[seat]?.[key] ?? 0;
}

/** True when set `g` is the boss chamber of this game (boss board only): owned by the boss seat for good, never sold, sieged or doublecrossed. */
export function isBossChamber(s: GameState, g: SetId | undefined): boolean {
  return s.bossChamber !== undefined && g !== undefined && g === s.bossChamber.set;
}

/**
 * Boss board: puts the boss chamber on the dealt board. It is the first dealt single (size-1 set); when the deal has none, it takes the place
 * of the last side card on the board (the least valuable slot: it breaks no set); with neither (or a fallback prefix deal) it takes the last tile.
 */
function placeBossChamber(spaces: Space[]): SetId {
  const single = spaces.find((sp) => sp.t === 'prop' && sp.g !== undefined && GAME_DATA.sets[sp.g].size === 1);
  if (single?.g !== undefined) return single.g;
  const singleSet = Object.keys(GAME_DATA.sets).find((g) => GAME_DATA.sets[g].size === 1) as SetId;
  let at = spaces.length - 1;
  for (let i = spaces.length - 1; i >= 0; i--) {
    if (spaces[i].t !== 'prop') { at = i; break; }
  }
  spaces[at] = { t: 'prop', g: singleSet, k: 0 };
  return singleSet;
}

/** Ogre or castle price for `seat`: table price plus the seat's delta (never below 0), or 0 while a free one is left. */
function buildPrice(s: GameState, seat: Seat, kind: 'ogres' | 'castles'): { price: number; free: boolean } {
  const ogre = kind === 'ogres';
  const fixed = s.config.seatMods?.[seat]?.[ogre ? 'housePriceFixed' : 'castlePriceFixed'];
  const price = fixed !== undefined ? Math.max(0, fixed) : Math.max(0, (ogre ? s.config.housePrice : GAME_DATA.castle.price) + seatMod(s, seat, ogre ? 'housePriceDelta' : 'castlePriceDelta'));
  const free = price > 0 && (s.seatUsed?.[seat]?.[kind] ?? 0) < seatMod(s, seat, ogre ? 'freeOgres' : 'freeCastles');
  return { price: free ? 0 : price, free };
}

/** Counts one free ogre / castle / thief card as used by `seat`. */
function markUsed(s: GameState, seat: Seat, kind: 'ogres' | 'castles' | 'thief'): void {
  const all = s.seatUsed ?? (s.seatUsed = {});
  const mine = all[seat] ?? (all[seat] = {});
  mine[kind] = (mine[kind] ?? 0) + 1;
}

/** Siege fee `seat` pays: the table fee plus the seat's delta, never below 0. */
function siegeFeeOf(s: GameState, seat: Seat): number {
  return Math.max(0, feeOf(s.config) + seatMod(s, seat, 'siegeFeeDelta'));
}

/** The thief prompt for `seat` (targets already worked out). */
function thiefPrompt(s: GameState, seat: Seat, tile: number, targets: ReturnType<typeof thiefTargets>): Prompt {
  return { kind: 'thief', seat, tile, steal: GAME_DATA.thief.steal + seatMod(s, seat, 'thiefStealBonus'), targets, preferred: targets[0].seat };
}

export function tileToll(s: GameState, i: number): number {
  const g = s.spaces[i].g as SetId;
  return (
    setToll(s.config, g) +
    (s.reinforced.includes(i) ? s.config.houseBonus : 0) +
    (s.castles?.includes(i) ? GAME_DATA.castle.tollBonus : 0)
  );
}

/** Tile indices of set `g` that hold a castle (empty when the rule is off). */
function setCastles(s: GameState, g: SetId): number[] {
  return (s.castles ?? []).filter((j) => s.spaces[j].g === g);
}

/** Tiles of set `g` holding a guard or a castle, ascending (what a doublecross can take). */
function setPieces(s: GameState, g: SetId): number[] {
  return [...setReinforced(s, g), ...setCastles(s, g)].sort((a, b) => a - b);
}

/** Tile indices of set `g` that hold a reinforcement, ascending. */
function setReinforced(s: GameState, g: SetId): number[] {
  return s.reinforced.filter((j) => s.spaces[j].g === g);
}

function clearReinforcements(s: GameState, g: SetId): void {
  s.reinforced = s.reinforced.filter((j) => s.spaces[j].g !== g);
  if (s.castles) s.castles = s.castles.filter((j) => s.spaces[j].g !== g);
}

/** Removes the guard or castle on `tile` (a doublecross takes either). */
function removePiece(s: GameState, tile: number): void {
  s.reinforced = s.reinforced.filter((j) => j !== tile);
  if (s.castles) s.castles = s.castles.filter((j) => j !== tile);
}

function removeReinforcement(s: GameState, tile: number): void {
  s.reinforced = s.reinforced.filter((j) => j !== tile);
}

function addReinforcement(s: GameState, tile: number): void {
  s.reinforced = [...s.reinforced, tile].sort((a, b) => a - b);
}

function firstTile(s: GameState, g: SetId): number {
  return s.spaces.findIndex((c) => c.g === g);
}

function everyLapped(s: GameState): boolean {
  return s.players.every((q) => q.out || q.laps > 0);
}

function isDoubles(dice: readonly number[] | null): boolean {
  return !!dice && dice.length === 2 && dice.every((d) => d === dice[0]);
}

function blank<K extends number | string, V>(): Record<K, V> {
  return {} as Record<K, V>;
}

function emptyStats(): Stats {
  return {
    toll: {},
    buys: {},
    reinforcements: 0,
    tributes: 0,
    saves: 0,
    setsLost: 0,
    sieges: 0,
    builds: blank(),
    luckyHits: blank(),
    toughHits: blank(),
    dxSave: blank(),
    dxLost: blank(),
    dxSetLost: {},
    tollHits: blank(),
    tollGot: blank(),
    tollPaid: blank(),
    bribeLog: [],
    siegeLog: [],
    lost: {},
    knockouts: 0,
    openWon: [],
    settleTurn: null,
    postTurns: blank(),
    minCash: blank(),
    touched: {},
  };
}

/* ---------- public queries ---------- */

/** Coins + outstanding bribes + price of each owned set + reinforcement price per piece. */
export function netWorth(state: GameState, seat: Seat): number {
  const p = state.players[seat];
  let w = p.coins;
  for (const g of Object.keys(state.bribes)) if (state.bribes[g].who === seat) w += state.bribes[g].amount;
  for (const g of Object.keys(state.owners)) {
    if (state.owners[g] === seat) {
      w += setPrice(state.config, g) + setReinforced(state, g).length * state.config.housePrice;
      w += setCastles(state, g).length * GAME_DATA.castle.price;
    }
  }
  return w;
}

/** The gold a person carries to the next run board: coins + outstanding bribes + printed price of each owned set. Ogres and castles are worth nothing here (netWorth, which picks the winner at the round cap, still counts them). */
export function carryWorth(state: GameState, seat: Seat): number {
  let w = state.players[seat].coins;
  for (const g of Object.keys(state.bribes)) if (state.bribes[g].who === seat) w += state.bribes[g].amount;
  for (const g of Object.keys(state.owners)) if (state.owners[g] === seat) w += setPrice(state.config, g);
  return w;
}

/** Roll bonus of `n` units on one set: only `engine.reinforcementMaxCounted` of them count (extras are spare lives). */
export function unitBonus(n: number): number {
  if (n <= 0) return 0;
  return Math.min(n, engine.reinforcementMaxCounted) * engine.reinforcementAttackBonus;
}

/** Defense bonus of `n` castles on one set: only `castle.defenseMaxCounted` of them count (extras add toll only). */
export function castleBonus(n: number): number {
  if (n <= 0) return 0;
  return Math.min(n, GAME_DATA.castle.defenseMaxCounted) * GAME_DATA.castle.defense;
}

/** Chance the attacker wins with a net reinforcement bonus of `k` (ties go to the defender). */
export function pWin(k: number): number {
  const sides = engine.dieSides;
  let w = 0;
  for (let a = 1; a <= sides; a++) for (let b = 1; b <= sides; b++) if (a + k > b) w++;
  return w / (sides * sides);
}

/** Attacks `seat` could launch right now (one best attacking set per target set). */
export function siegeOptions(state: GameState, seat: Seat): SiegeOption[] {
  const p = state.players[seat];
  if (!p || !state.config.siege || state.phase !== 'main' || p.out) return [];
  if (p.coins - siegeFeeOf(state, seat) < minLeft()) return [];
  const best: Record<SetId, SiegeOption> = {};
  for (const g of Object.keys(state.owners)) {
    if (state.owners[g] !== seat) continue;
    const a = setReinforced(state, g).length;
    if (!a) continue;
    for (const h of adjacentSets(state.spaces, g)) {
      const o = state.owners[h];
      if (o == null || o === seat || isBossChamber(state, h)) continue; // the boss chamber cannot be sieged
      const cur = best[h];
      if (!cur || a > cur.att) {
        const def = setReinforced(state, h).length;
        const castleDef = state.config.castles ? castleBonus(setCastles(state, h).length) : 0;
        best[h] = {
          from: g,
          to: h,
          owner: o,
          att: a,
          def,
          ...(castleDef ? { castleDef } : {}),
          pWin: pWin(unitBonus(a) - unitBonus(def) - castleDef),
        };
      }
    }
  }
  return Object.values(best);
}

/** Minimum bribe for `seat` on set `g` and the surcharge included in it. */
function bribeNeed(s: GameState, seat: Seat, g: SetId): { min: number; surcharge: number; top: Bribe | null } {
  const cur = s.bribes[g] ?? null;
  const price = setPrice(s.config, g);
  const surcharge =
    cur && cur.who === seat
      ? 0
      : Object.keys(s.bribes).filter((h) => h !== g && s.bribes[h].who === seat).length *
        engine.bribeSurchargePerSet;
  return { min: (cur ? cur.amount + engine.bribeRaiseMin : price) + surcharge, surcharge, top: cur };
}

export function legalIntents(state: GameState, seat: Seat): LegalIntent[] {
  if (state.step === 'over' || seat !== state.turn) return [];
  if (state.step === 'await_roll') return [{ type: 'roll' }];
  if (state.step === 'await_action') {
    const out: LegalIntent[] = [{ type: 'roll' }];
    if (!state.attacked) for (const o of siegeOptions(state, seat)) out.push({ type: 'siege', ...o });
    return out;
  }
  const pr = state.prompt;
  if (!pr) return [];
  switch (pr.kind) {
    case 'bribe':
      return [{ type: 'bribe', min: pr.min, max: pr.max }, { type: 'pass' }];
    case 'buy':
      return [{ type: 'buy' }, { type: 'pass' }];
    case 'reinforce':
      return [
        ...(pr.guardOk === false ? [] : [{ type: 'reinforce' } as const]),
        ...(pr.castlePrice !== undefined ? [{ type: 'reinforce', castle: true } as const] : []),
        { type: 'pass' },
      ];
    case 'move_choice':
      return [
        { type: 'move_choice', move: true },
        { type: 'move_choice', move: false },
      ];
    case 'swing':
      return [
        ...(swingTargetOf(pr, 1) !== null ? [{ type: 'swing', dir: 1 } as const] : []),
        ...(swingTargetOf(pr, -1) !== null ? [{ type: 'swing', dir: -1 } as const] : []),
        ...(swingTargetOf(pr, 0) !== null ? [{ type: 'swing', dir: 0 } as const] : []),
      ];
    case 'thief':
      return pr.targets.map((t) => ({ type: 'thief', target: t.seat, preferred: t.seat === pr.preferred }));
  }
}

/**
 * Thief targets for `seat`: other players still in the game holding coins, ordered most owned sets first,
 * then most coins, then lowest seat (so the first entry is the default / bot pick).
 */
export function thiefTargets(s: GameState, seat: Seat): Array<{ seat: Seat; sets: number; coins: number }> {
  return s.players
    .filter((q) => q.seat !== seat && !q.out && q.coins > 0)
    .map((q) => ({ seat: q.seat, sets: Object.values(s.owners).filter((o) => o === q.seat).length, coins: q.coins }))
    .sort((a, b) => b.sets - a.sets || b.coins - a.coins || a.seat - b.seat);
}

/* ---------- creation ---------- */

export interface CreateGameOptions {
  seed: number;
  players: Array<{ id: string; name: string; isAi?: boolean; persona?: string }>;
  config?: Partial<Config>;
  /** Deal a starter board (well connected, few side spaces, none near the start). */
  starterBoard?: boolean;
  /** Tutorial only: scripted die values (each 1..dieSides) consumed before the rng. Turns on `config.scripted`. */
  diceQueue?: readonly number[];
}

export function createGame(opts: CreateGameOptions): GameState {
  const config: Config = { ...DEFAULTS, ...opts.config };
  // `scripted` can only be switched on by passing a diceQueue here, never through (possibly network-sourced) config.
  delete config.scripted;
  const queue = opts.diceQueue && opts.diceQueue.length > 0 ? [...opts.diceQueue] : null;
  if (queue) {
    if (!queue.every((v) => Number.isInteger(v) && v >= 1 && v <= engine.dieSides)) {
      throw new Error('diceQueue values must be integers from 1 to the die sides');
    }
    config.scripted = true;
  }
  const n = opts.players.length;
  const lenFromPlayers = boardLenFor(n); // throws for unsupported player counts
  // The working game's extra-roll-on-doubles branch is dead code, so the engine does not implement it.
  if (config.doubles) throw new Error('config.doubles=true is not supported: the extra-roll branch is dead in the working game');
  if (!Number.isInteger(config.dice) || config.dice < 1) throw new Error('config.dice must be a positive integer');
  if (new Set(opts.players.map((p) => p.id)).size !== n) throw new Error('player ids must be unique');
  for (const p of opts.players) {
    if (p.persona !== undefined && !GAME_DATA.personas[p.persona]) throw new Error(`unknown persona "${p.persona}"`);
  }
  const rng = createRng(opts.seed);
  const len = config.boardLen || lenFromPlayers;
  const sideCards = config.sideCards ?? 'all';
  const bossSeatIdx = config.seatMods ? Object.keys(config.seatMods).map(Number).find((i) => config.seatMods?.[i]?.bossChamber !== undefined) : undefined;
  let dealt = opts.starterBoard ? dealStarterChecked(rng, len, sideCards) : dealBoardChecked(rng, len, sideCards);
  // Boss board: a deal with no single and no side card has no slot the boss chamber can take without breaking a set, so deal again (bounded).
  const canHostBossChamber = (sp: Space[]): boolean => sp.some((x) => x.t !== 'prop' || (x.g !== undefined && GAME_DATA.sets[x.g].size === 1));
  if (bossSeatIdx !== undefined && !opts.starterBoard) {
    for (let tries = 0; tries < engine.dealTries && !canHostBossChamber(dealt.spaces); tries++) dealt = dealBoardChecked(rng, len, sideCards);
  }
  const spaces = dealt.spaces;
  const bossSet = bossSeatIdx !== undefined ? placeBossChamber(spaces) : undefined;

  let aiIdx = 0;
  const base = opts.players.map((p, i) => {
    const isAi = !!p.isAi;
    const seats = GAME_DATA.botSeats;
    const persona = p.persona ?? (isAi ? seats[aiIdx % seats.length].persona : undefined);
    if (isAi) aiIdx++;
    return { ...p, isAi, persona, color: GAME_DATA.playerColors[i % GAME_DATA.playerColors.length] };
  });
  const inMods = config.seatMods;
  const seatMods: { [seat: number]: SeatMods } = {};
  const players: Player[] = rng.shuffled(base.map((p, idx) => ({ ...p, idx }))).map((p, seat) => {
    const mods = inMods?.[p.idx];
    if (mods) seatMods[seat] = { ...mods };
    const pl: Player = {
      id: p.id,
      seat,
      name: p.name,
      color: p.color,
      isAi: p.isAi,
      coins: (mods?.startBase ?? config.start) + (mods?.startCoins ?? 0),
      pos: -1,
      laps: 0,
      out: false,
    };
    if (p.persona !== undefined) pl.persona = p.persona;
    return pl;
  });
  // Seat mods arrive keyed by input index; the state keeps them keyed by the shuffled engine seat.
  if (inMods) {
    if (Object.keys(seatMods).length) config.seatMods = seatMods;
    else delete config.seatMods;
  }

  const state: GameState = {
    config,
    phase: config.layaway ? 'bribe' : 'main',
    step: 'await_action',
    round: 1,
    turn: 0,
    attacked: false,
    spaces,
    ...(dealt.fallback ? { dealFallback: true as const } : {}),
    players,
    owners: {},
    bribes: {},
    reinforced: [],
    ...(config.castles ? { castles: [] } : {}),
    captured: {},
    prompt: null,
    winner: null,
    endReason: null,
    rng: rng.getState(),
    ...(queue ? { diceQueue: queue } : {}),
    stats: emptyStats(),
  };
  // The boss seat (engine seat of the flagged input seat) owns the boss chamber from the first turn.
  if (bossSet !== undefined) {
    const bossSeat = players.findIndex((pl) => seatMods[pl.seat]?.bossChamber !== undefined);
    if (bossSeat >= 0) {
      state.bossChamber = { set: bossSet, seat: bossSeat, name: seatMods[bossSeat].bossChamber as string };
      state.owners[bossSet] = bossSeat;
    }
  }
  return state;
}

/* ---------- movement ---------- */

/**
 * Castle income: with `castlePassIncome` on, standing on a castle chamber of a set `seat` owns pays that castle's income once per lap
 * (the `castlePaid` marks are cleared when `seat` crosses the start space). Returns the payout, or null when none is due.
 */
function castleIncomeAt(s: GameState, seat: Seat, tile: number): { tile: number; amount: number } | null {
  const n = s.config.castlePassIncome;
  if (!n || n <= 0 || !s.castles || !s.castles.includes(tile) || s.owners[s.spaces[tile].g as SetId] !== seat) return null;
  const paid = s.castlePaid ?? (s.castlePaid = []);
  for (let i = paid.length; i <= seat; i++) paid.push([]);
  if (paid[seat].includes(tile)) return null;
  paid[seat].push(tile);
  s.players[seat].coins += n;
  return { tile, amount: n };
}

/**
 * Forward movement. Crossing the start space (prev === L-1) clears `seat`'s castle-pass marks. With `pay` set (roll
 * movement only) and `castlePassIncome` on, entering a space holding a castle of a set `seat` owns pays that castle's
 * income once per lap; each payout is returned so the caller can emit it after the `moved` event.
 */
function advance(s: GameState, seat: Seat, steps: number, pay = false): { path: number[]; lapped: boolean; income: { tile: number; amount: number }[] } {
  const p = s.players[seat];
  const L = s.spaces.length;
  const path: number[] = [];
  const income: { tile: number; amount: number }[] = [];
  let lapped = false;
  for (let k = 0; k < steps; k++) {
    const prev = p.pos;
    p.pos = (p.pos + 1) % L;
    path.push(p.pos);
    if (prev === L - 1) {
      p.laps += 1;
      lapped = true;
      if (s.castlePaid && s.castlePaid[seat]) s.castlePaid[seat] = [];
    }
    const c = pay ? castleIncomeAt(s, seat, p.pos) : null;
    if (c) income.push(c);
  }
  return { path, lapped, income };
}

/** One step ahead (may complete a lap) or back (passing back over the start line undoes a lap). */
function stepOnce(ctx: Ctx, seat: Seat, dir: 1 | -1, via: MoveKind): void {
  const { s, ev } = ctx;
  const p = s.players[seat];
  const L = s.spaces.length;
  const from = p.pos;
  let path: number[];
  let lapped = false;
  if (dir > 0) {
    const r = advance(s, seat, 1);
    path = r.path;
    lapped = r.lapped;
  } else {
    p.pos = (p.pos - 1 + L) % L;
    if (from === 0) p.laps -= 1;
    path = [p.pos];
  }
  ev.push({ type: 'moved', seat, via, from, to: p.pos, path, lapped, laps: p.laps });
  const income = castleIncomeAt(s, seat, p.pos);
  if (income) ev.push({ type: 'castle_income', seat, space: income.tile, amount: income.amount });
}

/* ---------- money, knockouts ---------- */

function charge(ctx: Ctx, seat: Seat, amount: number, creditor: Seat | null): { paid: number; bust: boolean } {
  const p = ctx.s.players[seat];
  const paid = Math.min(amount, Math.max(p.coins, 0));
  p.coins -= amount;
  if (creditor !== null) ctx.s.players[creditor].coins += paid;
  if (p.coins <= 0) {
    p.coins = 0;
    return { paid, bust: true };
  }
  return { paid, bust: false };
}

/** Knock a player out: their bribes go to the bank and every set they led returns to the bank. */
function knockOut(ctx: Ctx, seat: Seat, creditor: Seat | null, cause: KnockoutCause, amount: number): void {
  const { s, ev } = ctx;
  const p = s.players[seat];
  // One-time bailout (optional rule): a human seat is restored instead of knocked out; the shortfall is forgiven.
  // A boss seat (SeatMods.bailoutGold) is rescued the same way, once, with that fixed sum.
  const humanBail = s.config.bailout === true && !p.isAi && (s.config.bailoutSeat === undefined || s.config.bailoutSeat === seat);
  const bossMax = p.isAi ? seatMod(s, seat, 'bailoutGold') : 0;
  if (humanBail || bossMax > 0) {
    const used = s.bailouts ?? (s.bailouts = []);
    if (!used.includes(seat)) {
      used.push(seat);
      p.coins = humanBail ? (s.config.bailoutCoins ?? s.config.start) : bossMax;
      ev.push({ type: 'bailout', seat, cause, creditor, tile: p.pos, owed: amount, coins: p.coins });
      return;
    }
  }
  p.out = true;
  s.stats.knockouts += 1;
  p.ko = {
    cause,
    amount,
    tile: p.pos,
    round: s.round,
    creditor,
    order: s.stats.knockouts,
    inBribe: s.phase === 'bribe',
    postTurns: s.stats.postTurns[seat] ?? 0,
  };
  const bribesForfeited: SettledSet[] = [];
  for (const g of Object.keys(s.bribes)) {
    if (s.bribes[g].who === seat) {
      bribesForfeited.push({ set: g, who: seat, amount: s.bribes[g].amount });
      delete s.bribes[g];
    }
  }
  const setsReturned: SetId[] = [];
  for (const g of Object.keys(s.owners)) {
    if (s.owners[g] === seat) {
      s.owners[g] = null;
      clearReinforcements(s, g);
      setsReturned.push(g);
    }
  }
  ev.push({ type: 'knocked_out', seat, cause, creditor, tile: p.pos, amount, bribesForfeited, setsReturned });
}

/* ---------- bribe phase ---------- */

function settle(ctx: Ctx, at: 'landing' | 'turn_end', during?: { round: number; turn: number }): void {
  const { s, ev } = ctx;
  const settled: SettledSet[] = [];
  for (const g of Object.keys(s.bribes)) {
    const b = s.bribes[g];
    s.owners[g] = b.who;
    inc(s.stats.buys, g);
    settled.push({ set: g, who: b.who, amount: b.amount });
  }
  settled.sort((a, b) => firstTile(s, a.set) - firstTile(s, b.set));
  s.phase = 'main';
  s.stats.openWon = settled.map((x) => ({ ...x }));
  s.stats.settleTurn = during ?? { round: s.round, turn: s.turn };
  s.bribes = {};
  ev.push({ type: 'phase_ended', at, settled });
}

function placeBribe(ctx: Ctx, seat: Seat, g: SetId, amount: number, surcharge: number): void {
  const { s, ev } = ctx;
  const cur = s.bribes[g];
  s.stats.bribeLog.push({ who: seat, set: g, prev: cur ? cur.who : null, amount });
  let refunded = 0;
  if (cur && s.config.refund) {
    s.players[cur.who].coins += cur.amount;
    refunded = cur.amount;
  }
  s.players[seat].coins -= amount;
  s.bribes[g] = { who: seat, amount };
  ev.push({ type: 'bribed', seat, set: g, amount, surcharge });
  if (cur) ev.push({ type: 'bribe_raised', seat, set: g, amount, previous: cur.who, refunded });
}

/* ---------- landing ---------- */

/** The bribe prompt `seat` gets for landing on set `g` at `tile`, or null when they cannot or need not bribe. */
function bribePrompt(s: GameState, seat: Seat, tile: number, g: SetId): Prompt | null {
  if (isBossChamber(s, g)) return null; // never for sale
  const p = s.players[seat];
  const need = bribeNeed(s, seat, g);
  if (need.top && need.top.who === seat) return null;
  const max = Math.min(need.min + engine.bribeMaxOverMin, p.coins - engine.bribeMinCoinsLeft);
  if (need.min > max) return null;
  return {
    kind: 'bribe',
    seat,
    set: g,
    tile,
    price: setPrice(s.config, g),
    top: need.top,
    surcharge: need.surcharge,
    min: need.min,
    max,
  };
}

/**
 * Resolve the space the player stands on. Returns the single prompt it opens for that player, or
 * null when it resolved automatically. `dice` is the roll for doublecross checks (null on chained
 * landings, where doubles never count).
 */
function land(ctx: Ctx, seat: Seat, dice: readonly number[] | null): Prompt | null {
  const { s, ev } = ctx;
  const p = s.players[seat];
  const tile = p.pos;
  let justWon = false;
  const sp = s.spaces[tile];
  if (s.phase === 'bribe' && everyLapped(s)) {
    // The move that ends the bribe phase still gets its bribe prompt on a bribable set; the phase then ends in
    // endTurn once that landing resolves. Anywhere else (or when no bribe is possible) it ends right here.
    const special = sp.t === 'lucky' || sp.t === 'move' || sp.t === 'swing' || sp.t === 'thief' || sp.t === 'tribute' || sp.t === 'tough';
    const bribe = special ? null : bribePrompt(s, seat, tile, sp.g as SetId);
    if (bribe) return bribe;
    settle(ctx, 'landing');
    justWon = true;
  }

  if (sp.t === 'lucky') {
    inc(s.stats.luckyHits, seat);
    const table = s.config.treasureTable;
    if (table && table.length === engine.dieSides) {
      const roll = drawDie(s, ctx.rng);
      const amount = table[roll - 1];
      p.coins += amount;
      ev.push({ type: 'lucky', seat, tile, amount, roll, table: [...table] });
      return null;
    }
    const amount = sp.amt as number;
    p.coins += amount;
    ev.push({ type: 'lucky', seat, tile, amount });
    return null;
  }
  if (sp.t === 'move') {
    const dir = sp.dir as 1 | -1;
    const L = s.spaces.length;
    return { kind: 'move_choice', seat, tile, dir, cost: Math.max(0, s.config.moveCost + seatMod(s, seat, 'moveCostDelta')), dest: (tile + dir + L) % L };
  }
  if (sp.t === 'swing') {
    const L = s.spaces.length;
    const ahead = (tile + 1) % L;
    const back = (tile - 1 + L) % L;
    const across = swingAcrossTarget(s, tile);
    return { kind: 'swing', seat, tile, ahead, back, ...(across !== null ? { across } : {}) };
  }
  // (a chained swing prompt, with `barred`, comes from landChained)
  if (sp.t === 'thief') {
    const targets = thiefTargets(s, seat);
    if (!targets.length) {
      ev.push({ type: 'thief', seat, tile, target: null, amount: 0, paid: 0 });
      return null;
    }
    return thiefPrompt(s, seat, tile, targets);
  }
  if (sp.t === 'tribute') {
    const each = s.config.tribute + seatMod(s, seat, 'tributeBonus');
    let total = 0;
    const payers: Array<{ seat: Seat; paid: number }> = [];
    const busted: Seat[] = [];
    for (const q of s.players) {
      if (q.seat === seat || q.out) continue;
      const r = charge(ctx, q.seat, each, seat);
      total += r.paid;
      payers.push({ seat: q.seat, paid: r.paid });
      if (r.bust) busted.push(q.seat);
    }
    s.stats.tributes += 1;
    ev.push({ type: 'tribute', seat, tile, each, total, payers });
    for (const b of busted) knockOut(ctx, b, seat, 'tribute', each);
    return null;
  }
  if (sp.t === 'tough') {
    inc(s.stats.toughHits, seat);
    const amount = sp.amt as number;
    const r = charge(ctx, seat, amount, null);
    ev.push({ type: 'tough', seat, tile, amount, paid: r.paid });
    if (r.bust) knockOut(ctx, seat, null, 'tough', amount);
    return null;
  }

  const g = sp.g as SetId;
  const o = s.owners[g] ?? null;

  if (s.phase === 'bribe' && !isBossChamber(s, g)) return bribePrompt(s, seat, tile, g);
  if (o === null) {
    if (isBossChamber(s, g)) return null; // its boss seat is out: the chamber stays unowned and inert, never for sale
    const price = setPrice(s.config, g);
    if (p.coins <= price) return null;
    return { kind: 'buy', seat, set: g, tile, price, size: setSize(g) };
  }
  if (o === seat) {
    if (s.config.favor && !justWon && isDoubles(dice) && !isBossChamber(s, g)) {
      const hs = setPieces(s, g);
      if (hs.length) {
        const j = hs.includes(tile) ? tile : hs[0];
        removePiece(s, j);
        s.stats.saves += 1;
        inc(s.stats.dxSave, seat);
        ev.push({
          type: 'doublecross',
          seat,
          set: g,
          tile,
          outcome: 'reinforcement_lost',
          removedTile: j,
          reinforcementsLeft: hs.length - 1,
        });
        return null;
      }
      s.owners[g] = null;
      s.stats.setsLost += 1;
      s.stats.dxSetLost[g] = true;
      inc(s.stats.dxLost, seat);
      ev.push({
        type: 'doublecross',
        seat,
        set: g,
        tile,
        outcome: 'set_lost',
        removedTile: null,
        reinforcementsLeft: 0,
      });
      return null;
    }
    const price = buildPrice(s, seat, 'ogres').price;
    if (s.config.castles && s.castles) {
      const cp = buildPrice(s, seat, 'castles').price;
      const occupied = s.reinforced.includes(tile) || s.castles.includes(tile);
      const guardOk = s.config.houses && p.coins > price;
      const castleOk = p.coins > cp;
      if (!occupied && (guardOk || castleOk)) {
        return {
          kind: 'reinforce',
          seat,
          set: g,
          tile,
          price,
          ...(castleOk ? { castlePrice: cp } : {}),
          ...(guardOk ? {} : { guardOk: false }),
        };
      }
      return null;
    }
    if (s.config.houses && !s.reinforced.includes(tile) && p.coins > price) {
      return { kind: 'reinforce', seat, set: g, tile, price };
    }
    return null;
  }
  if (justWon) {
    ev.push({ type: 'grace', seat, set: g, owner: o });
    return null;
  }
  const perChamber = seatMod(s, o, 'tollPerOwnedChamber');
  const owned = perChamber !== 0 ? s.spaces.filter((sp) => sp.g !== undefined && s.owners[sp.g] === o).length : 0;
  const amount = tileToll(s, tile) + seatMod(s, o, 'tollBonus') + perChamber * owned;
  const r = charge(ctx, seat, amount, o);
  inc(s.stats.toll, g, r.paid);
  inc(s.stats.tollHits, o);
  inc(s.stats.tollGot, o, r.paid);
  inc(s.stats.tollPaid, seat, r.paid);
  ev.push({ type: 'toll_paid', seat, owner: o, set: g, tile, amount, paid: r.paid });
  if (r.bust) {
    knockOut(ctx, seat, o, 'toll', amount);
    return null;
  }
  // Thief card (SeatMods.thiefCards): one of the seat's first N rival landings also opens a thief prompt.
  const targets = (s.seatUsed?.[seat]?.thief ?? 0) < seatMod(s, seat, 'thiefCards') ? thiefTargets(s, seat) : [];
  if (!targets.length) return null;
  markUsed(s, seat, 'thief');
  return thiefPrompt(s, seat, tile, targets);
}

/**
 * Swing across (optional rule): the space straight across the U-shaped board from `tile` (index L-1-tile), or null
 * when the rule is off or that space is the same as the ahead / back step (the two middle spaces).
 */
export function swingAcrossTarget(s: GameState, tile: number): number | null {
  if (!s.config.swingAcross) return null;
  const L = s.spaces.length;
  const target = L - 1 - tile;
  return target === (tile + 1) % L || target === (tile - 1 + L) % L || target === tile ? null : target;
}

/** The hop itself: no lap gained or lost, the pawn simply appears on the opposite space. */
function hopAcross(ctx: Ctx, seat: Seat, to: number): void {
  const { s, ev } = ctx;
  const p = s.players[seat];
  const from = p.pos;
  p.pos = to;
  ev.push({ type: 'moved', seat, via: 'swing', from, to, path: [to], lapped: false, laps: p.laps, across: true });
  const income = castleIncomeAt(s, seat, to);
  if (income) ev.push({ type: 'castle_income', seat, space: income.tile, amount: income.amount });
}

/** Whether a swing prompt offers `dir` (1 ahead, -1 back, 0 across): the target must exist and not be a barred space. */
export function swingTargetOf(pr: Extract<Prompt, { kind: 'swing' }>, dir: 1 | -1 | 0): number | null {
  const to = dir === 1 ? pr.ahead : dir === -1 ? pr.back : pr.across;
  return to === undefined || (pr.barred !== undefined && pr.barred.includes(to)) ? null : to;
}

/**
 * Landing after a swing / move_choice step: move spaces do nothing further. Landing on a swing space after a swing
 * forces another swing that may not go back to any space already swung from in this chain (`barred`, so the chain
 * is finite on any board); if no target is left the pawn stays. A move_choice (Cave-In) step onto a swing space forces
 * the swing too (empty `barred`, like a dice arrival).
 */
function landChained(ctx: Ctx, seat: Seat, swungFrom?: number[]): Prompt | null {
  const { s } = ctx;
  const pos = s.players[seat].pos;
  const t = s.spaces[pos].t;
  if (t === 'move') return null;
  if (t === 'swing') {
    if (swungFrom === undefined) return null;
    const L = s.spaces.length;
    const across = swingAcrossTarget(s, pos);
    const pr: Extract<Prompt, { kind: 'swing' }> = { kind: 'swing', seat, tile: pos, ahead: (pos + 1) % L, back: (pos - 1 + L) % L, ...(across !== null ? { across } : {}), barred: swungFrom };
    return ([1, -1, 0] as const).some((d) => swingTargetOf(pr, d) !== null) ? pr : null;
  }
  return land(ctx, seat, null);
}

/* ---------- attacks ---------- */

/** One die: the scripted queue first (tutorial games only), else the rng. Mutates the (cloned) state's queue. */
function drawDie(s: GameState, rng: Rng): number {
  if (s.config.scripted === true && s.diceQueue && s.diceQueue.length > 0) return s.diceQueue.shift() as number;
  return rng.rollDie(engine.dieSides);
}

function doSiege(ctx: Ctx, seat: Seat, o: SiegeOption): void {
  const { s, ev, rng } = ctx;
  if (isBossChamber(s, o.to)) throw new Error('doSiege: the boss chamber cannot be sieged'); // siegeOptions never offers it
  const sides = engine.dieSides;
  const attRoll = drawDie(s, rng);
  const defRoll = drawDie(s, rng);
  const attBonus = unitBonus(o.att);
  const defBonus = unitBonus(o.def) + (o.castleDef ?? 0);
  const win = attRoll + attBonus > defRoll + defBonus;
  // The fee is paid up front (siegeOptions guarantees the attacker can afford it); a hold hands it to the defender.
  const fee = siegeFeeOf(s, seat);
  s.players[seat].coins -= fee;
  const feeToDefender = !win;
  if (feeToDefender) s.players[o.owner].coins += fee;
  let captured = false;
  let revenge = false;
  let revengeBonus = 0;
  let removedTile: number | null = null;
  let castlesLost: number[] = [];
  if (win) {
    if (o.def) {
      removedTile = setReinforced(s, o.to)[0];
      removeReinforcement(s, removedTile);
    } else {
      const L = s.stats.lost[o.to];
      if (L && L.from === seat && L.by === o.owner) {
        revenge = true;
        revengeBonus = s.config.revengeBonus + seatMod(s, seat, 'revengeBonus');
        s.players[seat].coins += revengeBonus;
        delete s.stats.lost[o.to];
        delete s.captured[o.to];
      } else {
        s.stats.lost[o.to] = { from: o.owner, by: seat };
        s.captured[o.to] = { from: o.owner, by: seat, round: s.round };
      }
      // A captured set's castles crumble: the new owner never inherits one.
      castlesLost = setCastles(s, o.to);
      if (castlesLost.length && s.castles) s.castles = s.castles.filter((j) => !castlesLost.includes(j));
      s.owners[o.to] = seat;
      captured = true;
    }
  } else {
    removedTile = setReinforced(s, o.from)[0];
    removeReinforcement(s, removedTile);
  }
  s.stats.siegeLog.push({
    round: s.round,
    att: seat,
    def: o.owner,
    to: o.to,
    win,
    captured,
    revenge,
    pWin: o.pWin,
  });
  s.stats.sieges += 1;
  ev.push({
    type: 'siege',
    seat,
    defender: o.owner,
    from: o.from,
    to: o.to,
    attRoll,
    defRoll,
    attBonus,
    defBonus,
    ...(o.castleDef ? { castleDef: o.castleDef } : {}),
    attTotal: attRoll + attBonus,
    defTotal: defRoll + defBonus,
    win,
    captured,
    revenge,
    revengeBonus,
    fee,
    feeToDefender,
    removedTile,
    ...(castlesLost.length ? { castlesLost } : {}),
    pWin: o.pWin,
  });
}

/* ---------- end of turn ---------- */

function markTouched(s: GameState): void {
  if (s.phase === 'bribe') return;
  const st = s.stats;
  if (!(st.settleTurn && st.settleTurn.round === s.round && st.settleTurn.turn === s.turn)) {
    inc(st.postTurns, s.turn);
  }
  for (const q of s.players) {
    if (!q.out) st.minCash[q.seat] = Math.min(st.minCash[q.seat] ?? q.coins, q.coins);
  }
  for (const g of Object.keys(s.owners)) {
    const o = s.owners[g];
    if (o == null || st.touched[g]) continue;
    if (adjacentSets(s.spaces, g).some((h) => s.owners[h] != null && s.owners[h] !== o)) st.touched[g] = true;
  }
}

function gameOver(ctx: Ctx, winner: Seat | null, reason: EndReason): void {
  const { s, ev } = ctx;
  s.phase = 'over';
  s.step = 'over';
  s.prompt = null;
  s.winner = winner;
  s.endReason = reason;
  const nw: Record<Seat, number> = {};
  for (const q of s.players) nw[q.seat] = netWorth(s, q.seat);
  ev.push({ type: 'game_over', winner, reason, round: s.round, netWorth: nw });
}

/** Sets a seat owns (ownership groups as the engine counts them). */
export function setsOwned(s: GameState, seat: Seat): number {
  let n = 0;
  for (const g of Object.keys(s.owners)) if (s.owners[g] === seat) n++;
  return n;
}

/** Sudden death: sets that win this game, or null when the rule is off (absent in a saved state = off). */
export function suddenDeathTargetOf(s: GameState): number | null {
  return s.config.suddenDeath === true ? suddenDeathTarget(s.spaces.length) : null;
}

function endTurn(ctx: Ctx): void {
  const { s, ev } = ctx;
  markTouched(s);
  const alive = s.players.filter((p) => !p.out);
  const ended = s.turn;
  const endedRound = s.round;
  // Sudden death: only at the end of the owner's own turn and once the bribe phase has settled.
  const sd = suddenDeathTargetOf(s);
  if (sd !== null && s.phase === 'main' && !s.players[ended].out && setsOwned(s, ended) >= sd) {
    ev.push({ type: 'turn_ended', seat: ended, next: null, round: s.round });
    gameOver(ctx, ended, 'suddenDeath');
    return;
  }
  if (alive.length <= 1) {
    ev.push({ type: 'turn_ended', seat: ended, next: null, round: s.round });
    gameOver(ctx, alive.length ? alive[0].seat : null, 'knockout');
    return;
  }
  const n = s.players.length;
  let i = s.turn;
  do {
    i = (i + 1) % n;
    if (i === 0) s.round += 1;
  } while (s.players[i].out);
  s.turn = i;
  s.step = 'await_action';
  s.attacked = false;
  s.prompt = null;
  ev.push({ type: 'turn_ended', seat: ended, next: i, round: s.round });
  if (s.phase === 'bribe' && everyLapped(s)) settle(ctx, 'turn_end', { round: endedRound, turn: ended });
  if (s.config.maxRounds > 0 && s.round > s.config.maxRounds) {
    s.round = s.config.maxRounds;
    const ranked = alive.slice().sort((a, b) => netWorth(s, b.seat) - netWorth(s, a.seat));
    gameOver(ctx, ranked[0].seat, 'rounds');
  }
}

/** Either open the prompt a landing produced or end the turn. */
function conclude(ctx: Ctx, seat: Seat, prompt: Prompt | null): void {
  const { s } = ctx;
  if (prompt && !s.players[seat].out) {
    s.prompt = prompt;
    s.step = 'prompt';
  } else {
    s.prompt = null;
    endTurn(ctx);
  }
}

/* ---------- intents ---------- */

function isSeat(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

export function applyIntent(state: GameState, seat: Seat, intent: Intent): ApplyResult {
  const reject = (reason: string): ApplyResult => ({ ok: false, reason, state });
  if (state.step === 'over') return reject('game is over');
  if (!isSeat(seat) || seat !== state.turn) return reject('not your turn');
  if (!intent || typeof intent !== 'object') return reject('malformed intent');
  const pr = state.prompt;

  switch (intent.type) {
    case 'roll':
      if (state.step !== 'await_action' && state.step !== 'await_roll') return reject('cannot roll now');
      break;
    case 'siege': {
      if (state.step !== 'await_action') return reject('cannot attack now');
      if (state.phase !== 'main') return reject('no attacks during the bribe phase');
      if (state.attacked) return reject('already attacked this turn');
      const ok = siegeOptions(state, seat).some((o) => o.from === intent.from && o.to === intent.to);
      if (!ok) return reject('not a legal attack');
      break;
    }
    case 'bribe':
      if (state.step !== 'prompt' || !pr || pr.kind !== 'bribe') return reject('no bribe prompt');
      if (!Number.isInteger(intent.amount)) return reject('bribe must be a whole number');
      if (intent.amount < pr.min) return reject(`bribe must be at least ${pr.min}`);
      if (intent.amount > pr.max) return reject(`bribe must be at most ${pr.max} (minimum + ${engine.bribeMaxOverMin} at most, and leave you ${engine.bribeMinCoinsLeft} coin(s))`);
      break;
    case 'buy':
      if (state.step !== 'prompt' || !pr || pr.kind !== 'buy') return reject('no buy prompt');
      break;
    case 'reinforce':
      if (state.step !== 'prompt' || !pr || pr.kind !== 'reinforce') return reject('no reinforce prompt');
      if (intent.castle) {
        if (pr.castlePrice === undefined) return reject('no castle available');
      } else if (pr.guardOk === false) return reject(`cannot afford the ${pr.price} guard`);
      break;
    case 'move_choice':
      if (state.step !== 'prompt' || !pr || pr.kind !== 'move_choice') return reject('no move prompt');
      if (typeof intent.move !== 'boolean') return reject('move must be a boolean');
      break;
    case 'swing':
      if (state.step !== 'prompt' || !pr || pr.kind !== 'swing') return reject('no swing prompt');
      if (intent.dir === 0) {
        if (pr.across === undefined) return reject('swinging across is not available');
      } else if (intent.dir !== 1 && intent.dir !== -1) return reject('dir must be 1, -1 or 0 (across)');
      if (swingTargetOf(pr, intent.dir) === null) return reject('cannot swing back to the chain swing you came from');
      break;
    case 'thief':
      if (state.step !== 'prompt' || !pr || pr.kind !== 'thief') return reject('no thief prompt');
      if (!isSeat(intent.target) || !pr.targets.some((t) => t.seat === intent.target)) return reject('not a valid thief target');
      break;
    case 'pass':
      if (state.step !== 'prompt' || !pr || (pr.kind !== 'bribe' && pr.kind !== 'buy' && pr.kind !== 'reinforce')) {
        return reject('nothing to pass on');
      }
      break;
    default:
      return reject('unknown intent');
  }

  const s: GameState = cloneDeep(state);
  const rng = createRng(0);
  rng.setState(s.rng);
  const ctx: Ctx = { s, ev: [], rng };
  const p = s.players[seat];

  switch (intent.type) {
    case 'siege': {
      const o = siegeOptions(s, seat).find((x) => x.from === intent.from && x.to === intent.to) as SiegeOption;
      doSiege(ctx, seat, o);
      s.attacked = true;
      s.step = 'await_roll';
      break;
    }
    case 'roll': {
      const dice: number[] = [];
      for (let i = 0; i < s.config.dice; i++) dice.push(drawDie(s, rng));
      const total = dice.reduce((a, b) => a + b, 0);
      ctx.ev.push({ type: 'rolled', seat, dice, total });
      const from = p.pos;
      const mv = advance(s, seat, total, true);
      ctx.ev.push({ type: 'moved', seat, via: 'roll', from, to: p.pos, path: mv.path, lapped: mv.lapped, laps: p.laps });
      for (const c of mv.income) ctx.ev.push({ type: 'castle_income', seat, space: c.tile, amount: c.amount });
      conclude(ctx, seat, land(ctx, seat, dice));
      break;
    }
    case 'bribe': {
      const prompt = pr as Extract<Prompt, { kind: 'bribe' }>;
      placeBribe(ctx, seat, prompt.set, intent.amount, prompt.surcharge);
      conclude(ctx, seat, null);
      break;
    }
    case 'buy': {
      const prompt = pr as Extract<Prompt, { kind: 'buy' }>;
      p.coins -= prompt.price;
      s.owners[prompt.set] = seat;
      inc(s.stats.buys, prompt.set);
      ctx.ev.push({ type: 'bought', seat, set: prompt.set, price: prompt.price });
      conclude(ctx, seat, null);
      break;
    }
    case 'reinforce': {
      const prompt = pr as Extract<Prompt, { kind: 'reinforce' }>;
      if (intent.castle && prompt.castlePrice !== undefined) {
        if (buildPrice(s, seat, 'castles').free) markUsed(s, seat, 'castles');
        p.coins -= prompt.castlePrice;
        s.castles = [...(s.castles ?? []), prompt.tile].sort((a, b) => a - b);
        s.stats.reinforcements += 1;
        inc(s.stats.builds, seat);
        ctx.ev.push({
          type: 'reinforced',
          seat,
          set: prompt.set,
          tile: prompt.tile,
          price: prompt.castlePrice,
          castle: true,
        });
        conclude(ctx, seat, null);
        break;
      }
      if (buildPrice(s, seat, 'ogres').free) markUsed(s, seat, 'ogres');
      p.coins -= prompt.price;
      addReinforcement(s, prompt.tile);
      s.stats.reinforcements += 1;
      inc(s.stats.builds, seat);
      ctx.ev.push({ type: 'reinforced', seat, set: prompt.set, tile: prompt.tile, price: prompt.price });
      conclude(ctx, seat, null);
      break;
    }
    case 'move_choice': {
      const prompt = pr as Extract<Prompt, { kind: 'move_choice' }>;
      s.prompt = null;
      if (intent.move) {
        stepOnce(ctx, seat, prompt.dir, 'move_choice');
        conclude(ctx, seat, landChained(ctx, seat, []));
      } else {
        const r = charge(ctx, seat, prompt.cost, null);
        ctx.ev.push({ type: 'fee_paid', seat, tile: prompt.tile, amount: prompt.cost, paid: r.paid });
        if (r.bust) knockOut(ctx, seat, null, 'move_fee', prompt.cost);
        conclude(ctx, seat, null);
      }
      break;
    }
    case 'swing': {
      s.prompt = null;
      const swungFrom = [...((pr as Extract<Prompt, { kind: 'swing' }>).barred ?? []), p.pos];
      if (intent.dir === 0) hopAcross(ctx, seat, (pr as Extract<Prompt, { kind: 'swing' }>).across as number);
      else stepOnce(ctx, seat, intent.dir, 'swing');
      conclude(ctx, seat, landChained(ctx, seat, swungFrom));
      break;
    }
    case 'thief': {
      const prompt = pr as Extract<Prompt, { kind: 'thief' }>;
      const victim = s.players[intent.target];
      const paid = Math.min(prompt.steal, victim.coins);
      victim.coins -= paid;
      p.coins += paid;
      ctx.ev.push({ type: 'thief', seat, tile: prompt.tile, target: intent.target, amount: prompt.steal, paid });
      // Robbed down to nothing is a knockout, like any other payment that empties a purse (see charge()).
      if (victim.coins <= 0) knockOut(ctx, intent.target, seat, 'thief', paid);
      conclude(ctx, seat, null);
      break;
    }
    case 'pass': {
      // Declining the outbid on the final bribe landing: the phase settles in endTurn. When another seat then owns the
      // set the lander stands on, they are spared the toll, so show the same grace event a prompt-less final landing gets.
      const finalBribe = pr !== null && pr.kind === 'bribe' && s.phase === 'bribe' && everyLapped(s);
      conclude(ctx, seat, null);
      if (finalBribe && pr !== null && pr.kind === 'bribe' && s.phase === 'main' && !p.out) {
        const owner = s.owners[pr.set] ?? null;
        if (owner !== null && owner !== seat) ctx.ev.push({ type: 'grace', seat, set: pr.set, owner });
      }
      break;
    }
  }

  s.rng = rng.getState();
  return { ok: true, state: s, events: ctx.ev };
}

/* ---------- snapshot ---------- */

export const SNAPSHOT_FORMAT_VERSION = 1;

/** JSON-serialisable copy of the whole game, including the RNG state. */
export function snapshot(state: GameState): Snapshot {
  return { formatVersion: SNAPSHOT_FORMAT_VERSION, state: cloneDeep(state) };
}

export function restore(snap: Snapshot, opts: { allowScripted?: boolean } = {}): GameState {
  if (!snap || snap.formatVersion !== SNAPSHOT_FORMAT_VERSION || !snap.state) {
    throw new Error('unsupported doublecrossery snapshot');
  }
  const s = cloneDeep(snap.state);
  if (opts.allowScripted !== true) {
    // A real game never carries the tutorial seam: drop it from any restored state.
    delete s.diceQueue;
    if (s.config) delete s.config.scripted;
  }
  return s;
}
