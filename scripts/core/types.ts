import type { Defaults } from './data';

export type Config = Defaults & {
  /** Optional rule: gold paid when a roll moves a player's pawn onto or past a castle they own, once per castle per lap. Absent or 0 = off. */
  castlePassIncome?: number;
};
/** Set id, e.g. "brown", "s1". */
export type SetId = string;
/** Seat index (turn-order position after the shuffle). */
export type Seat = number;

/** Side-card filter of a game's config: all, none, or only these kinds. */
export type SideCardFilter = 'all' | 'none' | ReadonlyArray<Exclude<SpaceType, 'prop'>>;

export type SpaceType = 'prop' | 'lucky' | 'tough' | 'thief' | 'tribute' | 'swing' | 'move';

export interface Space {
  t: SpaceType;
  /** Set id (prop spaces only). */
  g?: SetId;
  k: number;
  /** Coins for lucky/tough spaces. */
  amt?: number;
  /** Move spaces: 1 ahead, -1 back. */
  dir?: 1 | -1;
}

export type KnockoutCause = 'toll' | 'tough' | 'thief' | 'tribute' | 'move_fee';

export interface KnockoutRecord {
  cause: KnockoutCause;
  /** Amount that was owed. */
  amount: number;
  tile: number;
  round: number;
  creditor: Seat | null;
  /** 1-based order of knockouts in this game. */
  order: number;
  /** Knocked out before the bribe phase ended. */
  inBribe: boolean;
  /** Turns this seat had taken after the bribe phase when knocked out. */
  postTurns: number;
}

export interface Player {
  /** Platform participant id. */
  id: string;
  seat: Seat;
  name: string;
  color: string;
  isAi: boolean;
  persona?: string;
  coins: number;
  /** -1 before the first move. */
  pos: number;
  laps: number;
  out: boolean;
  ko?: KnockoutRecord;
}

export interface Bribe {
  who: Seat;
  amount: number;
}

export interface CaptureRecord {
  from: Seat;
  by: Seat;
  round: number;
}

export type Prompt =
  | {
      kind: 'bribe';
      seat: Seat;
      set: SetId;
      tile: number;
      price: number;
      /** Current top bribe on the set, if any. */
      top: Bribe | null;
      /** Hoarding surcharge included in `min`. */
      surcharge: number;
      min: number;
      max: number;
    }
  | { kind: 'buy'; seat: Seat; set: SetId; tile: number; price: number; size: number }
  | {
      kind: 'reinforce';
      seat: Seat;
      set: SetId;
      tile: number;
      price: number;
      /** Castles on only: castle price (present when the seat can afford it). */
      castlePrice?: number;
      /** Castles on only: false when the seat can afford the castle but not the guard. */
      guardOk?: boolean;
    }
  | {
      kind: 'move_choice';
      seat: Seat;
      tile: number;
      dir: 1 | -1;
      /** Fee to stay. */
      cost: number;
      dest: number;
    }
  | {
      kind: 'swing';
      seat: Seat;
      tile: number;
      ahead: number;
      back: number;
      /** Swing across on only: the opposite space (L-1-tile), present when it differs from `ahead` and `back`. */
      across?: number;
      /** Chained swing only: Chain Swing spaces already swung from in this chain; ahead / back / across targets in this list are not offered. */
      barred?: number[];
    }
  | {
      kind: 'thief';
      seat: Seat;
      tile: number;
      /** Coins the thief steals at most (data: thief.steal). */
      steal: number;
      /** Valid targets, most owned sets first (tie-break most coins, then lowest seat). */
      targets: Array<{ seat: Seat; sets: number; coins: number }>;
      /** The default target: the first of `targets`. */
      preferred: Seat;
    };

export type PromptKind = Prompt['kind'];

export type Step = 'await_action' | 'await_roll' | 'prompt' | 'over';
export type Phase = 'bribe' | 'main' | 'over';
export type EndReason = 'knockout' | 'rounds' | 'suddenDeath';

export interface SiegeLogEntry {
  round: number;
  att: Seat;
  def: Seat;
  to: SetId;
  win: boolean;
  captured: boolean;
  revenge: boolean;
  pWin: number;
}

export interface BribeLogEntry {
  who: Seat;
  set: SetId;
  prev: Seat | null;
  amount: number;
}

export interface SettledSet {
  set: SetId;
  who: Seat;
  amount: number;
}

/** Stat logs the recap and achievements read (ported from the prototype's `G.stats` and loose fields). */
export interface Stats {
  /** Toll coins collected per set. */
  toll: Record<SetId, number>;
  /** Sets bought (outright or via the bribe phase) per set. */
  buys: Record<SetId, number>;
  reinforcements: number;
  tributes: number;
  /** Doublecrosses absorbed by a reinforcement. */
  saves: number;
  /** Sets lost to a doublecross. */
  setsLost: number;
  sieges: number;
  builds: Record<Seat, number>;
  luckyHits: Record<Seat, number>;
  toughHits: Record<Seat, number>;
  /** Per seat: doublecrosses absorbed by a reinforcement. */
  dxSave: Record<Seat, number>;
  /** Per seat: sets lost to a doublecross. */
  dxLost: Record<Seat, number>;
  /** Sets that were ever lost to a doublecross. */
  dxSetLost: Record<SetId, boolean>;
  tollHits: Record<Seat, number>;
  tollGot: Record<Seat, number>;
  tollPaid: Record<Seat, number>;
  bribeLog: BribeLogEntry[];
  siegeLog: SiegeLogEntry[];
  /** Sets captured by siege: who lost it and who took it (cleared by revenge). */
  lost: Record<SetId, { from: Seat; by: Seat }>;
  knockouts: number;
  /** Bribe-phase winners, in reveal order. */
  openWon: SettledSet[];
  settleTurn: { round: number; turn: number } | null;
  /** Turns taken after the bribe phase, per seat. */
  postTurns: Record<Seat, number>;
  /** Lowest coin count seen at the end of any turn, per seat. */
  minCash: Record<Seat, number>;
  /** Sets that an enemy set has ever touched. */
  touched: Record<SetId, boolean>;
}

export interface GameState {
  config: Config;
  phase: Phase;
  /** Finer turn state: where the current player is in the turn. */
  step: Step;
  round: number;
  /** Seat index of the current player. */
  turn: Seat;
  /** The current player already attacked this turn. */
  attacked: boolean;
  spaces: Space[];
  players: Player[];
  owners: Record<SetId, Seat | null>;
  bribes: Record<SetId, Bribe>;
  /** Tile indices holding a reinforcement, ascending. */
  reinforced: number[];
  /** Tile indices holding a castle, ascending. Present only when `config.castles` is on. */
  castles?: number[];
  /** Castle-pass income on only, created on the first payout: per seat, castle tiles that already paid since that seat last crossed the start. */
  castlePaid?: number[][];
  captured: Record<SetId, CaptureRecord>;
  prompt: Prompt | null;
  winner: Seat | null;
  endReason: EndReason | null;
  /** Present (true) only when every deal try failed and the board is the unshuffled prefix of the deck. */
  dealFallback?: true;
  /** Seats that have already used their one-time bailout (present only once a bailout happened). */
  bailouts?: Seat[];
  /** Free ogres / castles / thief cards a seat has used up (SeatMods); entries appear on first use only. */
  seatUsed?: Record<Seat, { ogres?: number; castles?: number; thief?: number }>;
  /**
   * Boss board only (absent everywhere else, and in saves made before it existed): the boss chamber, a single set dealt in place of an
   * ordinary single. `seat` is the boss seat, the only seat that can ever own it; `name` is its player-facing name.
   */
  bossChamber?: { set: SetId; seat: Seat; name: string };
  /** Seeded generator state (one stream for deal, turn order and every die). */
  rng: number;
  /** Tutorial only: scripted die values consumed before the rng; honoured only when `config.scripted` is true. */
  diceQueue?: number[];
  stats: Stats;
}

export interface SiegeOption {
  from: SetId;
  to: SetId;
  owner: Seat;
  /** Attacker bonus: reinforcements on the attacking set. */
  att: number;
  /** Defender bonus: reinforcements on the defending set. */
  def: number;
  /** Castles on only: defense points the defending set's castles add (omitted when 0). */
  castleDef?: number;
  pWin: number;
}

export type Intent =
  | { type: 'roll' }
  | { type: 'siege'; from: SetId; to: SetId }
  | { type: 'bribe'; amount: number }
  | { type: 'buy' }
  | { type: 'reinforce'; castle?: boolean }
  | { type: 'move_choice'; move: boolean }
  /** dir 1 = ahead, -1 = back, 0 = straight across the board (only when the prompt offers `across`). */
  | { type: 'swing'; dir: 1 | -1 | 0 }
  | { type: 'thief'; target: Seat }
  | { type: 'pass' };

/** What `legalIntents` returns: like Intent, but a bribe carries its allowed range, a siege its odds. */
export type LegalIntent =
  | { type: 'roll' }
  | ({ type: 'siege' } & SiegeOption)
  | { type: 'bribe'; min: number; max: number }
  | { type: 'buy' }
  | { type: 'reinforce'; castle?: boolean }
  | { type: 'move_choice'; move: boolean }
  | { type: 'swing'; dir: 1 | -1 | 0 }
  | { type: 'thief'; target: Seat; preferred: boolean }
  | { type: 'pass' };

export type MoveKind = 'roll' | 'swing' | 'move_choice';

export type GameEvent =
  | { type: 'rolled'; seat: Seat; dice: number[]; total: number }
  | {
      type: 'moved';
      seat: Seat;
      via: MoveKind;
      from: number;
      to: number;
      /** Every tile stepped onto, in order. */
      path: number[];
      /** Completed a lap (passed the last space) during this move. */
      lapped: boolean;
      laps: number;
      /** A swing that hopped straight across the board (no lap gained or lost). Omitted otherwise. */
      across?: true;
    }
  /** Castle-pass income on only: `seat` was paid `amount` gold for passing or landing on their castle at `space` (follows the roll's `moved`). */
  | { type: 'castle_income'; seat: Seat; space: number; amount: number }
  | { type: 'phase_ended'; at: 'landing' | 'turn_end'; settled: SettledSet[] }
  | { type: 'bribed'; seat: Seat; set: SetId; amount: number; surcharge: number }
  | {
      type: 'bribe_raised';
      seat: Seat;
      set: SetId;
      amount: number;
      previous: Seat;
      /** Coins returned to the previous briber (0 when refunds are off). */
      refunded: number;
    }
  | { type: 'bought'; seat: Seat; set: SetId; price: number }
  | {
      type: 'toll_paid';
      seat: Seat;
      owner: Seat;
      set: SetId;
      tile: number;
      /** Toll owed. */
      amount: number;
      /** Actually received by the owner (less than owed on a knockout). */
      paid: number;
    }
  | { type: 'grace'; seat: Seat; set: SetId; owner: Seat }
  | { type: 'lucky'; seat: Seat; tile: number; amount: number; roll?: number; table?: number[] }
  | { type: 'tough'; seat: Seat; tile: number; amount: number; paid: number }
  /** Thief space: `target` is null when nobody had coins to steal (then amount and paid are 0). */
  | { type: 'thief'; seat: Seat; tile: number; target: Seat | null; amount: number; paid: number }
  | {
      type: 'tribute';
      seat: Seat;
      tile: number;
      each: number;
      total: number;
      payers: Array<{ seat: Seat; paid: number }>;
    }
  | { type: 'fee_paid'; seat: Seat; tile: number; amount: number; paid: number }
  | { type: 'reinforced'; seat: Seat; set: SetId; tile: number; price: number; castle?: boolean }
  | {
      type: 'doublecross';
      seat: Seat;
      set: SetId;
      tile: number;
      outcome: 'reinforcement_lost' | 'set_lost';
      /** Tile that lost the reinforcement (reinforcement_lost only). */
      removedTile: number | null;
      reinforcementsLeft: number;
    }
  | {
      type: 'siege';
      seat: Seat;
      defender: Seat;
      from: SetId;
      to: SetId;
      attRoll: number;
      defRoll: number;
      attBonus: number;
      defBonus: number;
      /** Castles on only: the part of defBonus that came from the defending set's castles (omitted when 0). */
      castleDef?: number;
      attTotal: number;
      defTotal: number;
      win: boolean;
      captured: boolean;
      revenge: boolean;
      /** Coins the attacker gained from revenge. */
      revengeBonus: number;
      /** Siege fee the attacker paid up front (absent in older logs). */
      fee?: number;
      /** The defense held, so the fee went to the defender (otherwise to the bank). */
      feeToDefender?: boolean;
      /** Tile that lost a reinforcement, if any. */
      removedTile: number | null;
      /** Castles on only: tiles whose castle crumbled when the set was captured (omitted when none). */
      castlesLost?: number[];
      /** Attacker's odds of winning before the roll. */
      pWin: number;
    }
  | {
      type: 'knocked_out';
      seat: Seat;
      cause: KnockoutCause;
      creditor: Seat | null;
      tile: number;
      /** Amount owed when the player went out. */
      amount: number;
      bribesForfeited: SettledSet[];
      setsReturned: SetId[];
    }
  /** Bailout rule: the seat would have been knocked out, but got its coins back once instead. */
  | { type: 'bailout'; seat: Seat; cause: KnockoutCause; creditor: Seat | null; tile: number; owed: number; coins: number }
  | { type: 'turn_ended'; seat: Seat; next: Seat | null; round: number }
  /**
   * HOST-ONLY: the seat's decision timer ran out and the host applied `intent` for them (host.ts appends this to
   * that broadcast's events). The rules engine never emits it; it stays pure and timer-free.
   */
  | { type: 'timed_out'; seat: Seat; intent: Intent }
  | {
      type: 'game_over';
      winner: Seat | null;
      reason: EndReason;
      round: number;
      netWorth: Record<Seat, number>;
    };

export type EventType = GameEvent['type'];

export type ApplyResult =
  | { ok: true; state: GameState; events: GameEvent[] }
  | { ok: false; reason: string; state: GameState };

export interface Snapshot {
  formatVersion: 1;
  state: GameState;
}
