import { RAW_GAME_DATA as raw } from './gameData';

export const GAME_NAME = 'Doublecrossery';

export type EditionId = 'dungeon' | 'pirates' | 'gangs';

/**
 * Per-seat bonuses (roguelike power-ups and items). Every field is optional and defaults to 0; a seat absent from
 * `Defaults.seatMods` plays by the table-wide rules. Price fields are deltas (a price never goes below 0).
 */
export interface SeatMods {
  /** Starting coins for this seat in place of `Defaults.start` (the run's per-board starts); startCoins still adds on top. */
  startBase?: number;
  /** Extra coins this seat starts with. */
  startCoins?: number;
  /** Delta on this seat's ogre (guard) price. */
  housePriceDelta?: number;
  /** Delta on the siege fee this seat pays. */
  siegeFeeDelta?: number;
  /** Delta on the fee this seat pays to stay on a move space. */
  moveCostDelta?: number;
  /** Delta on this seat's castle price. */
  castlePriceDelta?: number;
  /** The first N ogres this seat buys cost nothing. */
  freeOgres?: number;
  /** The first N castles this seat buys cost nothing. */
  freeCastles?: number;
  /** Added to every toll this seat collects (the payer pays it). */
  tollBonus?: number;
  /** Added to the tribute each rival pays this seat. */
  tributeBonus?: number;
  /** Added to this seat's revenge bonus. */
  revengeBonus?: number;
  /** Added to the coins this seat steals with a thief. */
  thiefStealBonus?: number;
  /** The seat's first N landings on a rival-owned set also trigger a thief (after the toll is paid). */
  thiefCards?: number;
  /** Fixed ogre price for this seat (wins over the table price and housePriceDelta); absent = table price. */
  housePriceFixed?: number;
  /** Fixed castle price for this seat (wins over the table price and castlePriceDelta); absent = table price. */
  castlePriceFixed?: number;
  /** Added to every toll this seat collects, once per chamber of a set this seat owns right then. */
  tollPerOwnedChamber?: number;
  /** Boss bailout: when this AI seat would be knocked out, once per match it is restored to this many coins. Needs a value above 0. */
  bailoutGold?: number;
  /** AI only: this seat is in the boss pack, which never attacks, steals from or outbids its own members (every non-human seat of a boss board). */
  pack?: boolean;
  /** AI only: this rival bids with spare gold (see RICH_BID in ai.ts). Not a number bonus, so seatMod() does not read it. */
  richBids?: boolean;
  /** Boss board only: this seat is the boss seat and owns the boss chamber of this name from the first turn (see GameState.bossChamber). Text, so seatMod() does not read it. */
  bossChamber?: string;
}

export interface Defaults {
  /** Starting coins per player. */
  start: number;
  /** Reinforcement cost. */
  housePrice: number;
  houseBonus: number;
  houses: boolean;
  /** Pair: cost of the set, toll per tile. */
  price2: number;
  rent2: number;
  /** Triple: cost of the set, toll per tile. */
  price3: number;
  rent3: number;
  /** Single star space: cost, toll. */
  price1: number;
  rent1: number;
  dice: number;
  /** Round limit. */
  maxRounds: number;
  boardLen: number;
  doubles: boolean;
  bots: number;
  watch: boolean;
  layaway: boolean;
  refund: boolean;
  favor: boolean;
  siege: boolean;
  /** Optional rule (room setting): each card holds a guard unit or a castle. Absent = off. */
  castles?: boolean;
  /** Optional rule (room setting): a Swing space may also hop straight across the board (index L-1-i). Absent = off. */
  swingAcross?: boolean;
  /** Optional rule (room setting): end your turn owning N sets (N by board length, see GAME_DATA.suddenDeath) and you win. Absent = off. */
  suddenDeath?: boolean;
  /** Which side-card spaces may be dealt: 'all' (absent = all), 'none', or a list of kinds (lucky, tough, thief, tribute, swing, move). */
  sideCards?: 'all' | 'none' | Array<SideCard['t']>;
  /** Optional rule: the first time a human (non-AI) seat would be knocked out, restore their coins instead. Absent = off. */
  bailout?: boolean;
  /** Coins a bailout restores. Absent = the starting coins (`start`). */
  bailoutCoins?: number;
  /** Limit the bailout to this seat. Absent = every non-AI seat gets one. */
  bailoutSeat?: number;
  /** Run boards: a lucky chamber rolls one die and pays treasureTable[roll - 1] gold instead of the card's fixed amount. Absent = fixed amount. */
  treasureTable?: number[];
  /** Tutorial only: lets `GameState.diceQueue` feed the dice. Never set from room or network config (createGame ignores it in opts.config). */
  scripted?: boolean;
  /** Fee to stay on a move space. */
  moveCost: number;
  /** Each other player pays the lander this much. */
  tribute: number;
  /** Bonus when taking back a captured set. */
  revengeBonus: number;
  /** Gold an attacker pays up front per siege: to the defender if the defense holds, else to the bank. */
  siegeFee: number;
  /**
   * Per-seat bonuses, absent by default. In createGame's `opts.config` the keys are the players' input indexes
   * (like personas); the game state's copy is keyed by engine seat (createGame shuffles the players).
   */
  seatMods?: { [seat: number]: SeatMods };
}

export interface SetDef {
  color: string;
  size: number;
}

export interface SideCard {
  t: 'lucky' | 'tough' | 'thief' | 'tribute' | 'swing' | 'move';
  amt?: number;
  dir?: 1 | -1;
  k: number;
}

/** Rival skill level: weaker rivals sometimes make reckless, over-aggressive choices. */
export type RivalSkill = 'weak' | 'average' | 'sharp';

export interface Persona {
  label: string;
  buyReserveShareOfStart: number;
  maxBribeOverPrice: number;
  minSiegeWinChance: number;
  /** 0..1: how strongly this persona piles onto the gold leader (siege preference and a lower win-chance bar). */
  leaderBias: number;
  cashKeptAfterReinforcing: number;
}

export interface BotSeat {
  seat: number;
  persona: string;
  names: Record<EditionId, string>;
}

/** Host-driven AI seat numbers: platform strategy -> persona, and think-time pacing (all milliseconds unless noted). */
export interface AiSeatsData {
  /** The shell offers a Strategy select on each AI seat; it picks the persona. Any other value ('random') uses the bot-seat table default. */
  strategyPersonas: Record<string, string>;
  pacing: {
    /** Think time before a roll / attack decision (working game, normal speed: 650). */
    actionThinkMs: number;
    /** Think time before a prompt answer (half of the above, as in the working game). */
    promptThinkMs: number;
    /** Hard ceiling on one AI think beat after pace multiplier and jitter, ms. */
    thinkMaxMs: number;
    /** Backstop when the table never reports 'presented' (unmounted): the AI proceeds after this, ms. */
    presentedWatchdogMs: number;
    /** Think time is scaled by U(1-jitter, 1+jitter). */
    jitter: number;
    /** Share of the previous broadcast's estimated presentation time to wait out first. */
    presentationShare: number;
    /** Never wait out more than this much presentation. */
    presentationCapMs: number;
    /** With no live human left (all knocked out), think time and presentation wait shrink to these shares. */
    spectatorThinkShare: number;
    spectatorPresentationShare: number;
    /** Retry delay after a bot intent was rejected and the safe fallback was applied or failed. */
    retryMs: number;
    /** Give up driving (stop the timer) after this many consecutive failed fallback attempts. */
    maxConsecutiveFailures: number;
  };
}

/** The default action the host applies when a human's decision timer runs out (see turn-timer.ts). */
export interface TurnTimerDefaults {
  await_action: 'roll';
  await_roll: 'roll';
  bribe: 'pass';
  buy: 'pass';
  reinforce: 'pass';
  /** 'move' = move_choice{move:true}: moving costs nothing, paying the stay fee can knock the player out. */
  move_choice: 'move';
  /** 'forward' = swing{dir:1}. */
  swing: 'forward';
  /** 'mostSets' = thief{target: the player with the most owned sets, tie-break most coins}. */
  thief: 'mostSets';
}

/** Per-decision turn timer (owner decision 2026-11-15). Milliseconds unless the name says seconds. */
export interface TurnTimerData {
  defaultSeconds: number;
  minSeconds: number;
  maxSeconds: number;
  /** Share of the broadcast's estimated presentation time waited out before the countdown starts. */
  presentationShare: number;
  /** The presentation allowance never exceeds this. */
  presentationCapMs: number;
  /** The UI warns from this much remaining (10 s) and goes urgent from the second one (3 s). */
  warnAtMs: number;
  urgentAtMs: number;
  /** Retry delay and attempt cap when an expiry default AND the fallback were both rejected. */
  retryMs: number;
  maxConsecutiveFailures: number;
  /**
   * A guest whose host has not advanced the state this long (ms, in order) past the shown deadline asks it to
   * check its clock (a `timeout_nudge`). The platform's own host-unresponsive grace (core HOST_PROGRESS_GRACE_MS,
   * 8 s) must outlast the last of these so a nudged host still wins the race.
   */
  nudgeAfterMs: number[];
  /** The host acts on at most one valid nudge per this many ms. */
  nudgeMinIntervalMs: number;
  defaults: TurnTimerDefaults;
}

/** How long a finished match's report may wait (main.ts). */
export interface ResultHoldData {
  /**
   * Host only: the hard ceiling, counted from the moment the match ends, after which the report goes out even if the
   * recap never came on screen (hidden tab). It must exceed the worst-case time the host's own presentation can still
   * be playing after the match ends, plus the win banners: the presenter's backlog cap (ui/presenter.ts
   * TIMING.backlog.maxMs, 15000; beyond it the presenter snaps) + RESULT_HOLD_MS.hostBanners (8000) + 5000 margin.
   * A recap that does appear gets its full RESULT_HOLD_MS.host from that moment, whatever this says.
   */
  hostRecapFallbackMs: number;
}

/** "Who's favored" rollouts (working game recordOdds: 60 rollouts, 3000-turn cap, 10 ms slices). */
export interface OddsData {
  rollouts: number;
  maxTurnsPerRollout: number;
  /** Longest a host tick may spend on rollouts before yielding. */
  sliceMs: number;
  /** The final (game over) point sits half a round after the last point when they share a round number. */
  finalRoundHalfStep: number;
}

export interface Achievement {
  id: string;
  icon: string;
  name: string;
  description: string;
}

/** Structural numbers the rules engine reads (deal retries, die size, bribe steps). */
export interface EngineRules {
  /** Whole-deal retries before falling back to a fixed prefix. */
  dealTries: number;
  /** Deals attempted when searching for a starter board. */
  starterTries: number;
  /** Starter board: touching-set places needed, as a share of board length. */
  starterAdjacencyShare: number;
  starterMinSideSpaces: number;
  /** Starter board: max side spaces as a share of board length. */
  starterMaxSideShare: number;
  /** Starter board: no side space among the first N spaces. */
  starterSideFreeLead: number;
  /** Starter board: minimum distinct sets as a share of board length. */
  starterSetShare: number;
  dieSides: number;
  /** A raise must top the current bribe by at least this. */
  bribeRaiseMin: number;
  /** Extra minimum bribe per other set the briber already leads on. */
  bribeSurchargePerSet: number;
  /** A bribe must leave the briber at least this many coins. */
  bribeMinCoinsLeft: number;
  /** A bribe may exceed the minimum by at most this much (working game: need, need+1, need+2). */
  bribeMaxOverMin: number;
  /** Attack/defense bonus per counted reinforcement on the set. */
  reinforcementAttackBonus: number;
  /** How many units on one set count toward the roll bonus; extras are spare lives only. */
  reinforcementMaxCounted: number;
  /** An attacker must still hold at least this many coins after paying the siege fee. */
  siegeMinCoinsLeft: number;
}

/** The optional castle piece: price, extra toll on its own card, and defense points (it never attacks). */
export interface CastleData {
  price: number;
  tollBonus: number;
  defense: number;
  /** Castles on one set that count toward its defense (extras add toll only). */
  defenseMaxCounted: number;
}

export interface GameData {
  defaults: Defaults;
  castle: CastleData;
  boardLenByPlayers: Record<string, number>;
  /** Sudden death: sets needed to win, keyed by board length (20 -> 5, 24 -> 6, 28 -> 6). */
  suddenDeath: { setsByBoardLen: Record<string, number> };
  sideCardCap: number;
  /** Gold-count colour tiers: multiples of the highest toll a player could be charged. */
  ui: {
    goldDangerTollMultiple: number;
    goldWarnTollMultiple: number;
    /** Normal pace: fallback life (ms) of the "who built a castle / ogre" pop-up when nobody taps it. */
    buildPopupMs: number;
    /** Pop-up copy; {who} {a} {piece} {bonus} {toll} {space} {set} are filled from the edition and the event. */
    buildPopup: { title: string; landedTitle: string; castleDoes: string; unitDoes: string; hint: string };
  };
  /** The Thief space: coins stolen from the chosen player (up to what they hold). */
  thief: { steal: number };
  engine: EngineRules;
  sets: Record<string, SetDef>;
  sideDeck: SideCard[];
  personas: Record<string, Persona>;
  botSeats: BotSeat[];
  aiSeats: AiSeatsData;
  turnTimer: TurnTimerData;
  resultHold: ResultHoldData;
  odds: OddsData;
  playerColors: string[];
  editions: Record<EditionId, Record<string, unknown>>;
  achievements: Achievement[];
}

export const GAME_DATA = raw as unknown as GameData;

/** Siege fee of a (possibly older, restored) config: a missing value means no fee. */
/** Normal pace: how long the build pop-up waits for a tap before closing itself (ms). */
export const buildPopupMs = (): number => GAME_DATA.ui.buildPopupMs;

export const feeOf = (c: { siegeFee?: number }): number => c.siegeFee ?? 0;
/** Coins an attacker must keep after paying the fee: a missing value means 2. */
export const minLeft = (): number => GAME_DATA.engine.siegeMinCoinsLeft ?? 2;

export const DEFAULTS: Readonly<Defaults> = GAME_DATA.defaults;

/** Sets that win a sudden-death game on a board of this length (nearest listed length at or below it). */
export function suddenDeathTarget(boardLen: number): number {
  const t = GAME_DATA.suddenDeath.setsByBoardLen;
  const exact = t[String(boardLen)];
  if (exact !== undefined) return exact;
  const lens = Object.keys(t).map(Number).sort((a, b) => a - b);
  const at = lens.filter((l) => l <= boardLen).pop() ?? lens[0];
  return t[String(at)];
}

/** Board length for a player count (2-4: 20, 5: 24, 6: 28). */
export function boardLenFor(players: number): number {
  const len = GAME_DATA.boardLenByPlayers[String(players)];
  if (len === undefined) throw new Error(`no board size for ${players} players`);
  return len;
}
