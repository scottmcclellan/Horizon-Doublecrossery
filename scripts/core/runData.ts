// Roguelike run content as data (plan task p3-t1). Pure TypeScript: no SDK imports, no engine imports (type only).
// EVERY NUMBER HERE IS A PROPOSAL for the owner to approve; none is decided.
import { CASTLE_PASS_INCOME, applyHuman, commit, createMatch, loadMatch, saveMatch, stepAi, whoActs } from './matchController';
import type { Match, MatchEvent, WinChanceHistory, WinChanceSample } from './matchController';
import { adjacentSets } from './deal';
import { applyIntent, legalIntents, netWorth, siegeOptions } from './rules';
import type { GameEvent, GameState, Intent, Seat, SetId, Space } from './types';
import { DEFAULTS, GAME_DATA } from './data';
import type { Defaults, RivalSkill, SeatMods } from './data';

/** Config fields a ladder board or boss restriction may set (all exist in Defaults). */
export type RunConfig = Partial<Defaults> & { castlePassIncome?: number; /** Display names of the rivals in node order (boards 2+); createMatch strips this before the engine sees the config. */ rivalNames?: string[] };
export interface LadderBoard {
  /** 1-based board number within a run. */
  board: number;
  /** Total seats at the table, the person included. */
  players: number;
  /** Persona name per rival (GAME_DATA.personas keys), in seat order after the person. */
  rivals: string[];
  /** Config overrides applied on top of the defaults. Always explicit for castles/suddenDeath/swingAcross, because createMatch turns them on by default. */
  config: RunConfig;
  /** The one new idea this board introduces, as a short player-facing phrase. */
  newIdea: string;
  /** Board one only: the board teaches by interaction (pre-seeded deal, coach beats). */
  lesson: boolean;
  /** Why these numbers (owner-readable). */
  reasoning: string;
}

const BASE_RULES = { castles: true, siege: true, suddenDeath: false, swingAcross: true } as const;
/** Round cap of board one (the scripted lesson match: it ends in round 11 when the rival goes bankrupt, so the cap never ends it). */
export const LESSON_MAX_ROUNDS = 12;
/** Round cap of the normal (randomized) board one, played once the lesson has been seen. */
export const BOARD_ONE_MAX_ROUNDS = 8;

export const LADDER: readonly LadderBoard[] = [
  {
    board: 1, players: 2, rivals: ['cautious'], lesson: true,
    newIdea: 'Buy sets, guard them, take a set',
    config: { ...BASE_RULES, boardLen: 20, sideCards: ['tough', 'swing'], layaway: true, refund: true, favor: true, houses: true, maxRounds: BOARD_ONE_MAX_ROUNDS, bailout: true },
    reasoning: 'Full 20-chamber board, two seats (the person and one weak cautious rival), sieges and castles on, round cap BOARD_ONE_MAX_ROUNDS. The scripted lesson (createLessonMatch) overrides this with swingAcross on and LESSON_MAX_ROUNDS so it can teach the swing hop. Core rules plus the tough trap (a chamber that costs the lander 1 gold, no owner). Board one is a scripted lesson (fixed board and dice, see LESSON_BOARD and LESSON_DICE): bribe, get outbid and raise, a second bribe, a reserve kept, the thief chamber (last chamber of the board) robbed during the first lap, a toll, an ogre, a siege that takes the rival\'s set, a swing across, a castle, a double cross, a second swing onto the castle, and the rival going bankrupt. The cautious persona keeps the most cash and sieges only at 60 percent odds, so it is the gentlest rival.',
  },
  {
    board: 2, players: 3, rivals: ['cautious', 'balanced'], lesson: false,
    newIdea: 'A second rival to outbid',
    config: { ...BASE_RULES, boardLen: 20, sideCards: 'none', maxRounds: 10, bailout: false },
    reasoning: 'No side cards. Balanced never leans on the gold leader, so the extra rival adds competition for sets without gang-ups; cap 10 since three seats take longer to resolve. Every board is a full 20 chambers (owner decision 2026-12-05).',
  },
  {
    board: 3, players: 3, rivals: ['balanced', 'careful'], lesson: false,
    newIdea: 'First side cards: lucky and tough',
    config: { ...BASE_RULES, boardLen: 20, sideCards: ['lucky', 'tough'], maxRounds: 12, bailout: false },
    reasoning: 'Only the kind side cards. Careful adds a mild leader bias (0.7) but still avoids low-odds sieges; cap 12.',
  },
  {
    board: 4, players: 3, rivals: ['balanced', 'bold'], lesson: false,
    newIdea: 'The thief and tribute cards',
    config: { ...BASE_RULES, boardLen: 20, sideCards: ['lucky', 'tough', 'thief', 'tribute'], maxRounds: 14, bailout: false },
    reasoning: 'Bold spends nearly everything and bribes up to 3 over price, so bribe fights get sharper; cap 14.',
  },
  {
    board: 5, players: 3, rivals: ['balanced', 'bold'], lesson: false,
    newIdea: 'Sieges: take a set by force',
    config: { ...BASE_RULES, boardLen: 20, sideCards: 'all', maxRounds: 18, bailout: false },
    reasoning: 'Full 20-chamber board, sieges on, every side card (swing and move included). Same rivals as board 4 so the only new threat is the siege; cap 18.',
  },
  {
    board: 6, players: 4, rivals: ['careful', 'bold', 'balanced'], lesson: false,
    newIdea: 'Castles: strong walls and bigger tolls',
    config: { ...BASE_RULES, boardLen: 20, sideCards: 'all', maxRounds: 20, bailout: false },
    reasoning: 'First three-rival table. Castles on. Careful has leaderBias 0.7 so the person is a target once ahead; cap 20.',
  },
  {
    board: 7, players: 4, rivals: ['bold', 'careful', 'warlord'], lesson: false,
    newIdea: 'Swing Across: hop straight over the board',
    config: { ...BASE_RULES, boardLen: 20, sideCards: 'all', maxRounds: 24, bailout: false },
    reasoning: 'Tougher personas: bold, careful, and a warlord (leaderBias 1, sieges at 30 percent odds) as a preview of the boss. Swing chambers may hop straight across the board; cap 24.',
  },
  {
    board: 8, players: 3, rivals: ['warlord', 'bold'], lesson: false,
    newIdea: 'The boss and a restriction',
    config: { ...BASE_RULES, boardLen: 20, sideCards: 'all', maxRounds: 30, bailout: false },
    reasoning: 'Boss: a warlord plus bold backing. Three seats rather than four keeps it a duel plus a wild card; full 30-round default cap. Boss restrictions are applied on top (see BOSS_RESTRICTIONS).',
  },
];

export interface LadderSetup {
  /** Seat count including the person (pass to createMatch as `players`). */
  players: number;
  /** Per-seat personas for createMatch; index 0 is the person (undefined). */
  personas: Array<string | undefined>;
  config: RunConfig;
  /** Rival skill per seat like personas (index 0, the person, is undefined); absent = every rival sharp. */
  skills?: Array<RivalSkill | undefined>;
}

/** Ready for createMatch / createGame. `boardIndex` is 1-based (1..8). Optional boss restriction ids apply on top (board 8). */
export function ladderConfig(boardIndex: number, restrictionIds: readonly string[] = []): LadderSetup {
  const b = LADDER[boardIndex - 1];
  if (!b) throw new Error(`no ladder board ${boardIndex}`);
  let config: RunConfig = { ...b.config };
  if (config.castles === true) config.castlePassIncome = CASTLE_PASS_INCOME;
  for (const id of restrictionIds) {
    const r = BOSS_RESTRICTIONS.find((x) => x.id === id);
    if (!r) throw new Error(`unknown boss restriction ${id}`);
    config = applyChanges(config, r.changes, DEFAULTS);
  }
  return { players: b.players, personas: [undefined, ...b.rivals], config };
}

// ---------- Changes (shared by power-ups, items and boss restrictions) ----------

export interface ConfigChange {
  /** A Defaults field name (or 'castle.price' / 'thief.steal', which live in game data, not config). */
  field: string;
  op: 'add' | 'set';
  value: number | boolean;
}

/** Applies changes to a config. 'add' is relative to the config value, else `defaults`; bailoutCoins falls back to RUN_ECONOMY.bailoutBase. */
export function applyChanges(config: RunConfig, changes: readonly ConfigChange[], defaults: Partial<Defaults> = {}): RunConfig {
  const out: Record<string, unknown> = { ...config };
  const dflt = defaults as Record<string, unknown>;
  for (const c of changes) {
    if (c.op === 'set') {
      out[c.field] = c.value;
      continue;
    }
    const fallback = c.field === 'bailoutCoins' ? RUN_ECONOMY.bailoutBase : undefined;
    const base = (out[c.field] ?? dflt[c.field] ?? fallback ?? 0) as number;
    out[c.field] = base + (c.value as number);
  }
  return out as RunConfig;
}

// ---------- Power-ups and permanent items ----------

export interface RunItem {
  id: string;
  /** 2-3 words. */
  name: string;
  /** One line, player-facing. */
  effect: string;
  /** Table-wide config changes (empty for items that only touch the person's seat). */
  changes: ConfigChange[];
  /** Per-seat bonuses for the person's seat only (SeatMods); rivals are unaffected. */
  seat?: SeatMods;
  /** Favors for run power-ups, gems for permanent items. */
  price: number;
  /** 'table' = a config switch rivals feel too. 'person' = only the person's seat feels it. */
  scope: 'table' | 'person';
  /** True when the rules cannot express the effect yet (none at present). */
  needsRules?: boolean;
  /** What rule support is missing (only with needsRules). */
  missing?: string;
}

/** Favor price tiers of the market (the simulator's no-shop Favor income: mid is about the Favors gained between two markets, dear 1.5x mid, cheap half of mid). */
export const FAVOR_TIERS = { cheap: 3, mid: 6, dear: 10 } as const;

/** Run power-ups: bought in the shop with Favors (never gold) or picked free at a power-up stop; each lasts for the NEXT board only (second-wind until its bailout is used). */
export const POWER_UPS: readonly RunItem[] = [
  { id: 'free-ogre', name: 'Free Ogre', effect: 'On your next board, your first ogre costs nothing.', changes: [], seat: { freeOgres: 1 }, price: FAVOR_TIERS.mid, scope: 'person' },
  { id: 'free-castle', name: 'Free Castle', effect: 'On your next board, your first castle costs nothing.', changes: [], seat: { freeCastles: 1 }, price: FAVOR_TIERS.mid, scope: 'person' },
  { id: 'thief-card', name: 'Thief Card', effect: 'On your next board, your first landing on a rival-owned chamber also lets you steal from someone.', changes: [], seat: { thiefCards: 1 }, price: FAVOR_TIERS.mid, scope: 'person' },
  { id: 'cheap-ogres', name: 'Cheap Ogres', effect: 'On your next board, your ogres cost 1 less.', changes: [], seat: { housePriceDelta: -1 }, price: FAVOR_TIERS.cheap, scope: 'person' },
  { id: 'cheap-sieges', name: 'Cheap Sieges', effect: 'On your next board, your siege fee drops by 1.', changes: [], seat: { siegeFeeDelta: -1 }, price: FAVOR_TIERS.cheap, scope: 'person' },
  { id: 'easy-stays', name: 'Easy Stays', effect: 'Next board: staying on a Cave-in costs 1 gold, not 2.', changes: [], seat: { moveCostDelta: -1 }, price: FAVOR_TIERS.cheap, scope: 'person' },
  { id: 'second-wind', name: 'Second Wind', effect: 'A one-time bailout with 2 gold. It stays until you use it.', changes: [{ field: 'bailout', op: 'set', value: true }], price: FAVOR_TIERS.dear, scope: 'person' },
  { id: 'toll-collector', name: 'Toll Collector', effect: 'On your next board, every toll you collect is 1 higher.', changes: [], seat: { tollBonus: 1 }, price: FAVOR_TIERS.dear, scope: 'person' },
  { id: 'tribute-rights', name: 'Tribute Rights', effect: 'On your next board, tribute cards pay you 1 more per rival.', changes: [], seat: { tributeBonus: 1 }, price: FAVOR_TIERS.mid, scope: 'person' },
];

/** The Coin Purse: a market item bought with Favors that adds gold to the run purse at once (not owned, never expires; one per market visit). */
export const COIN_PURSE: { readonly id: string; readonly name: string; readonly effect: string; readonly price: number; readonly gold: number } = {
  id: 'coin-purse',
  name: 'Coin Purse',
  effect: 'Adds 3 gold to your purse right away.',
  price: FAVOR_TIERS.mid,
  gold: 3,
};

/** A permanent upgrade: one gem price per level (length = max level); each level applies `changes` and `seat` once. */
export interface PermanentItem extends Omit<RunItem, 'price'> {
  /** Gems for level 1, 2, ... (the number of entries is the max level). */
  prices: readonly number[];
}

/** Permanent items: bought with gems, last forever; multi-level ones can be bought again for the next level (consumed-on-use stays open in HANDOFF). */
export const PERMANENT_ITEMS: readonly PermanentItem[] = [
  { id: 'deep-pockets', name: 'Deep Pockets', effect: 'Every board starts with 1 extra gold.', changes: [], seat: { startCoins: 1 }, prices: [40, 80, 160, 320], scope: 'person' },
  { id: 'ogre-discount', name: 'Ogre Discount', effect: 'Your ogres cost 1 less.', changes: [], seat: { housePriceDelta: -1 }, prices: [80], scope: 'person' },
  { id: 'lasting-bailout', name: 'Lasting Bailout', effect: 'Your bailout restores 1 more gold.', changes: [{ field: 'bailoutCoins', op: 'add', value: 1 }], prices: [25, 50, 100, 200, 400], scope: 'person' },
  { id: 'cheaper-sieges', name: 'Cheaper Sieges', effect: 'Your siege fee drops by 1.', changes: [], seat: { siegeFeeDelta: -1 }, prices: [60], scope: 'person' },
  { id: 'sure-footing', name: 'Sure Footing', effect: 'Staying put on a Cave-in costs 1 gold, not 2.', changes: [], seat: { moveCostDelta: -1 }, prices: [60], scope: 'person' },
  { id: 'sharper-revenge', name: 'Sharper Revenge', effect: 'Taking back a captured set pays 1 more.', changes: [], seat: { revengeBonus: 1 }, prices: [80], scope: 'person' },
  { id: 'castle-deal', name: 'Castle Deal', effect: 'Your castles cost 1 less.', changes: [], seat: { castlePriceDelta: -1 }, prices: [100], scope: 'person' },
  { id: 'thief-bounty', name: 'Thief Bounty', effect: 'Your thief steals 1 more coin.', changes: [], seat: { thiefStealBonus: 1 }, prices: [100], scope: 'person' },
];

/** Highest level of a permanent item (0 for an unknown id). */
export function itemMaxLevel(id: string): number {
  return PERMANENT_ITEMS.find((x) => x.id === id)?.prices.length ?? 0;
}

/** Gems to buy `level` (1-based) of a permanent item; Infinity for an unknown id or a level out of range, so no purchase can pass. */
export function itemPrice(id: string, level: number): number {
  const prices = PERMANENT_ITEMS.find((x) => x.id === id)?.prices;
  return prices !== undefined && Number.isInteger(level) && level >= 1 && level <= prices.length ? (prices[level - 1] ?? Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
}

/** Level owned of a permanent item: how many times its id appears in `ownedItemIds` (a Profile or a RunState), capped at the max level. */
export function itemLevel(owner: { readonly ownedItemIds: readonly string[] }, id: string): number {
  let n = 0;
  for (const x of owner.ownedItemIds) if (x === id) n++;
  return Math.min(n, itemMaxLevel(id));
}

/** Known item ids only, each at most its max level times (extras and unknown ids dropped); old saves list an id once = level 1. */
function clampItemIds(ids: readonly string[]): string[] {
  const out: string[] = [];
  const count: Record<string, number> = {};
  for (const id of ids) {
    const c = count[id] ?? 0;
    if (c < itemMaxLevel(id)) { out.push(id); count[id] = c + 1; }
  }
  return out;
}

/** Union of two item lists keeping the higher level of every id (so a merge never double counts). */
export function mergeItemIds(a: readonly string[], b: readonly string[]): string[] {
  const out = [...a];
  const ids = new Set<string>(b);
  for (const id of ids) {
    const have = a.filter((x) => x === id).length;
    const want = b.filter((x) => x === id).length;
    for (let i = have; i < want; i++) out.push(id);
  }
  return clampItemIds(out);
}

/** Permanent items that no longer exist, with the gems they cost; a save that owns one drops it and is refunded once on load. */
export const RETIRED_ITEM_PRICES: Readonly<Record<string, number>> = { 'sudden-victory': 14, 'wide-roads': 80 };

/** Adds up per-seat bonuses of several items (stacked copies add). */
export function sumSeatMods(items: readonly Pick<RunItem, 'seat'>[]): SeatMods {
  const out: Record<string, number> = {};
  for (const it of items) {
    const seat = (it.seat ?? {}) as Record<string, number | undefined>;
    for (const k of Object.keys(seat)) out[k] = (out[k] ?? 0) + (seat[k] ?? 0);
  }
  return out as SeatMods;
}

/**
 * Ladder board plus the owned power-ups and permanent items, ready for createMatch / createGame. Table-wide
 * changes merge into `config`; per-seat bonuses go to `config.seatMods[humanSeat]` (createGame reads those keys as
 * the person's input index, 0 in createMatch's default, and re-keys them to the shuffled engine seat). Ids may repeat
 * (stacked copies add); an unknown id throws.
 */
export function runConfig(
  boardIndex: number,
  ownedPowerUpIds: readonly string[],
  ownedItemIds: readonly string[],
  humanSeat = 0,
  restrictionIds: readonly string[] = [],
): LadderSetup {
  const setup = ladderConfig(boardIndex, restrictionIds);
  const owned: Array<Pick<RunItem, 'changes' | 'seat'>> = [];
  for (const id of ownedPowerUpIds) {
    const it = POWER_UPS.find((x) => x.id === id);
    if (!it) throw new Error(`unknown run item ${id}`);
    owned.push(it);
  }
  const levels: Record<string, number> = {};
  for (const id of ownedItemIds) {
    const it = PERMANENT_ITEMS.find((x) => x.id === id);
    if (!it) throw new Error(`unknown run item ${id}`);
    levels[id] = (levels[id] ?? 0) + 1;
    if (levels[id] <= it.prices.length) owned.push(it); // each level applies once; copies past the max level are ignored
  }
  let config = setup.config;
  for (const it of owned) config = applyChanges(config, it.changes, DEFAULTS);
  // a bailout that nothing priced (board one's free one, Second Wind) restores RUN_ECONOMY.bailoutBase; Lasting Bailout levels were added on top above
  if (config.bailout === true && config.bailoutCoins === undefined) config = { ...config, bailoutCoins: RUN_ECONOMY.bailoutBase };
  const seat = sumSeatMods(owned);
  if (Object.keys(seat).length) config = { ...config, seatMods: { [humanSeat]: seat } };
  return { players: setup.players, personas: setup.personas, config };
}

// ---------- Pawn skins (cosmetic only, permanent once bought, no effect on rules) ----------

export interface PawnSkin {
  id: string;
  name: string;
  /** One line, player-facing. */
  description: string;
  /** Gems (proposal). 0 = free. */
  price: number;
  /** Key for a future 3D model; no asset exists yet. */
  model: string;
  /** Achievement id (ACHIEVEMENT_ORDER) that must be earned before this skin can be bought; absent = no lock. */
  unlockedBy?: string;
}

export const PAWN_SKINS: readonly PawnSkin[] = [
  { id: 'basic', name: 'Basic Pawn', description: 'The plain pawn, tinted in your seat color.', price: 0, model: 'pawn_basic' },
  { id: 'rogue', name: 'Rogue', description: 'A hooded sneak who always has a card up the sleeve.', price: 20, model: 'pawn_rogue' },
  { id: 'knight', name: 'Knight', description: 'A steel-clad champion who wins the straight fight.', price: 25, model: 'pawn_knight' },
  { id: 'monk', name: 'Monk', description: 'A calm wanderer who keeps the peace.', price: 40, model: 'pawn_monk', unlockedBy: 'pacifist' },
  { id: 'merchant', name: 'Merchant', description: 'A tight-fisted trader who never overpays.', price: 40, model: 'pawn_merchant', unlockedBy: 'pennypincher' },
  { id: 'brute', name: 'Brute', description: 'A hulking bruiser who needs no hired help.', price: 50, model: 'pawn_brute', unlockedBy: 'nohiredmuscle' },
  { id: 'scout', name: 'Scout', description: 'A light-footed runner who knows the dangerous shortcuts.', price: 50, model: 'pawn_scout', unlockedBy: 'gauntletrunner' },
  { id: 'warlord', name: 'Warlord', description: 'A battle-scarred commander who wins every siege.', price: 60, model: 'pawn_warlord', unlockedBy: 'warlordrun' },
  { id: 'hunter', name: 'Hunter', description: 'A tracker who has brought down all three bosses.', price: 80, model: 'pawn_hunter', unlockedBy: 'threecrowns' },
];

/** Pawn skins retired 2026-12-17 (avatars become custom hero characters; no refund, nobody owned one). A save naming one drops it silently and falls back to 'basic'. */
export const RETIRED_PAWN_SKIN_IDS: readonly string[] = ['wyrm', 'goblin', 'ogre', 'tower'];

// ---------- Gem rewards (proposals) ----------

export const GEM_REWARDS = {
  matchWin: 3,
  siegeWin: 1,
  boss: 10,
  /** One generic amount for any achievement. */
  achievement: 2,
} as const;

// ---------- Boss restrictions (shown on the map in advance) ----------

export interface BossRestriction {
  id: string;
  name: string;
  /** Player-facing line. */
  text: string;
  changes: ConfigChange[];
}

export const BOSS_RESTRICTIONS: readonly BossRestriction[] = [
  { id: 'sealed-bribes', name: 'Sealed Bribes', text: 'No bribing phase: sets are bought on landing only.', changes: [{ field: 'layaway', op: 'set', value: false }] },
  { id: 'heavy-tolls', name: 'Heavy Tolls', text: 'Every toll is 1 higher.', changes: [{ field: 'rent1', op: 'add', value: 1 }, { field: 'rent2', op: 'add', value: 1 }, { field: 'rent3', op: 'add', value: 1 }] },
  { id: 'lean-purses', name: 'Lean Purses', text: 'Everyone starts with 3 less gold.', changes: [{ field: 'start', op: 'add', value: -3 }] },
  { id: 'no-mercy', name: 'No Mercy', text: 'Outbid bribes are not refunded.', changes: [{ field: 'refund', op: 'set', value: false }] },
];

// ============================================================================
// Board one lesson (formerly core/lesson.ts)
// ============================================================================
/**
 * Board one as a playable lesson (plan p3-t11). Pure TypeScript: no SDK imports, no timers.
 *
 * Dungeon Run starts on board one (runData LADDER[0]: a full 20-chamber board, two seats: the person and one very weak
 * cautious rival; sieges, castles and swing across on, core rules plus the tough trap). Judges play about ten minutes, so board
 * one teaches every mechanic in a few minutes. The first run on a device plays this scripted match: a hand-built board
 * (LESSON_BOARD: real sets and chambers placed by hand, the thief last) and a fixed dice queue that covers every die of the
 * scripted part (both seats, movement and siege rolls, in the order drawDie consumes them). The only tilt toward the person is the
 * board, the dice and the rival's script: no extra gold, no per-seat bonuses, no rule changes. At every beat the lesson allows
 * exactly one control (the person never has a free choice before the script ends), so the whole scripted part is one fixed line
 * of play. The beats, in order: roll, place a bribe, get outbid and raise, claim a second cheap set, pass on a third whose bribe
 * would leave the person nearly broke (keep a reserve), steal at the thief chamber (the board's last, reached on the first lap),
 * bribe a fourth set with the gold the theft left (a buffer of LESSON_BUFFER_COINS stays), bribes settle (the game's own popup, no card), a toll (the rival pays),
 * add an ogre, siege a rival set and capture it, swing across onto the person's own chamber (the rival owns the set just past the
 * swing), build a castle there, a double cross (it costs the ogre), swing across again to land on the castle and collect its gold, then the rival's next roll lands on the person's pink set with 1 gold left: it cannot pay the toll and goes bankrupt, the match ends by knockout.
 * The person never holds fewer than 5 coins in the scripted part, so the line also shows that gold in hand keeps you in the game. Every beat first shows a big card
 * (LESSON_CARDS; view().card non-null, the HUD shows it modally and calls ackCard on dismissal): action beats when their
 * control becomes available, event beats (toll, crossed, broke) after the game's own popup closed. While a card waits,
 * allows() refuses everything. The person never has an unscripted decision: the last card (broke) ends the lesson and the match is already over.
 *
 * The scripted rival decides nothing by chance while the lesson runs: it rolls, bribes only on the sets of LESSON_RIVAL_PLAN (the
 * first time it meets each: the minimum plus the plan's overbid) and passes on every other prompt (never buys, never adds an ogre,
 * never sieges). Its landings depend only on the dice, so the line is the same every time.
 *
 * Gold for the Goblin Market that follows: the same goldAfterWin rule as every other board (net worth at the end).
 */
/** The seed of createMatch (it fixes the seat shuffle; the board itself is LESSON_BOARD, see the header). */
export const LESSON_SEED = 71;
/**
 * The scripted part's dice in the order drawDie consumes them (movement: two per roll; a siege: attacker die, then defender die).
 * Round by round, person then rival, with the landing chamber: 1 person (1,3) on 3 sand: bid; rival (2,3) on 4 sand: outbids;
 * 2 person (1,1) on 5 sand: raise; rival (4,5) on 13 purple: bribe; 3 person (1,2) on 8 olive: second bribe; rival (1,3) on 17 red: bribe;
 * 4 person (2,1) on 11 teal: pass; rival (1,3) on 1 pink: laps; 5 person (3,5) on 19: thief; rival (1,2) on 4 sand;
 * 6 person (2,1) on 2 pink: third bribe, bribes settle; rival (2,1) on 7 olive: pays a toll; 7 person (1,3) on 6 lucky; rival (1,1) on 9 olive: pays a toll;
 * 8 person (1,2) on 9 olive: ogre; rival (5,6) on 0 pink: pays a toll; 9 person siege (5,2) wins, then (2,4) on 15 swing: hops to 4 sand, castle;
 * rival (5,6) on 11 teal; 10 person (2,2) on 8 olive: double cross; rival (2,3) on 16 red (its own set);
 * 11 person (3,4) on 15 swing: hops to the castle and collects; rival (1,3) on 0 pink: owes 2, holds 1, goes bankrupt (the match ends, the person wins).
 * Past the end of the queue the dice rng takes over.
 */
export const LESSON_DICE: readonly number[] = [
  1, 3, 2, 3, 1, 1, 4, 5, 1, 2, 1, 3, 2, 1, 1, 3, 3, 5, 1, 2, 2, 1, 2, 1, 1, 3, 1, 1, 1, 2, 5, 6, 5, 2, 2, 4, 5, 6, 2, 2, 2, 3, 3, 4, 1, 3,
];
/** The person is told to bribe a set (not pass) when the bribe still leaves at least this many coins. */
export const LESSON_BUFFER_COINS = 5;
/**
 * The scripted rival's bribes: the sets it bribes on, the first time it lands on each (set id to gold above the minimum bribe).
 * It outbids the person on sand, then claims purple (the set the person sieges later) and red (the set just past the swing).
 */
export const LESSON_RIVAL_PLAN: Readonly<Record<SetId, number>> = { sand: 0, purple: 0, red: 0 };
/** Fail-soft: the double cross beat ends by itself after the person rolled this many times without a double cross. */
export const LESSON_CROSS_PATIENCE = 3;

export const LESSON_DONE_LINE = 'Your dungeon. Go win it.';
export const DOUBLE_CROSS_LINE = 'Doubles on your own set is a Doublecrossery';

export type LessonBeatId = 'roll' | 'bid' | 'bid2' | 'bid3' | 'keep' | 'raise' | 'toll' | 'ogre' | 'siege' | 'swing' | 'castle' | 'swing2' | 'thief' | 'crossed' | 'broke' | 'wait' | 'done';
/** Beats that teach something (each has a short line and a card). */
export type LessonTeachId = Exclude<LessonBeatId, 'wait' | 'done'>;
/** Which control the beat points at: the Roll / bid / pass / ogre / siege / swing / castle / thief action button, or the event popup's tap area. */
export type LessonHighlight = 'action' | 'popup' | 'none';

export const LESSON_TEXT: Readonly<Record<LessonTeachId, string>> = {
  roll: 'Tap Roll',
  bid: 'Bribe to claim this set. The top bribe wins it',
  bid2: 'Cheap and you can afford it: claim this one too',
  bid3: 'You can afford it and keep a buffer: bribe',
  keep: 'Pass: this bribe would leave you nearly broke',
  raise: 'Outbid! Raise your bribe to win it back',
  toll: 'They pay you a toll for landing on your set',
  ogre: 'Add an ogre to guard it. You need one to attack',
  siege: 'Siege with your ogre: win the dice battle to take it',
  swing: 'Swing across: skip the rival set and its tolls',
  castle: 'Build a castle. It pays 1 gold once per lap you pass it',
  swing2: 'Swing across: land on your castle and collect its gold',
  thief: 'Steal gold from the rival',
  crossed: 'Doublecrossery! Doubles on your own set cost you a guard',
  broke: 'Bram is broke: the last one standing wins the board',
};
/** The toll beat when the person paid the toll instead of collecting it. */
export const LESSON_TOLL_PAID_TEXT = 'You pay a toll for landing on their set';

/** The big popup the HUD shows modally before each teaching beat: what the thing does and why the person does it now. */
export interface LessonCard { title: string; body: string; /** Optional DC_TEXTURES key of the picture shown above the title (the HUD resolves it with dcTexture). */ art?: string }

/** Longest card title and body (characters); the HUD popup is sized for these. */
export const LESSON_CARD_TITLE_MAX = 24;
export const LESSON_CARD_BODY_MAX = 120;

export const LESSON_CARDS: Readonly<Record<LessonTeachId, LessonCard>> = {
  roll: { title: 'Roll the dice', body: 'Roll two dice and your pawn walks that many chambers. Where it lands decides what you can do.', art: 'lesson_roll' },
  bid: { title: 'Bribe for a set', body: 'Nobody owns this set yet, so you bribe for it. The top bribe wins it when the lap ends. Bid the minimum.', art: 'lesson_bribe' },
  bid2: { title: 'Claim this one too', body: 'Cheap, so claim it too. But never spend your last gold: run out and you lose.', art: 'lesson_claim' },
  bid3: { title: 'Gold to spare', body: 'You have gold to spare after the thief, and this bribe still leaves a buffer. Claim the set.', art: 'lesson_spare' },
  keep: { title: 'Keep a reserve', body: 'This bribe would leave you nearly broke. Pass: never let one bad roll knock you out of the game.', art: 'lesson_keep2' },
  raise: { title: 'You were outbid', body: 'The rival bribed more. Outbid bribes are refunded, so raise to the minimum and take the lead back.', art: 'lesson_outbid' },
  toll: { title: 'Tolls', body: 'Landing on a set someone else owns costs a toll, paid to its owner. Sets are how you earn gold.', art: 'lesson_toll' },
  ogre: { title: 'Add an ogre', body: 'An ogre guards your set, and you need one to attack. Add one now to prepare a siege.', art: 'lesson_ogre' },
  siege: { title: 'Siege a rival set', body: 'Pay 1 gold and win a dice battle (your ogre adds 2, ties go to the defender) to take an unguarded set.', art: 'lesson_siege' },
  swing: { title: 'Swing across', body: 'The rival owns the set just past this chamber. Hop straight across the board to skip it and its tolls.', art: 'lesson_swing' },
  castle: { title: 'Build a castle', body: 'A castle costs 3 gold, raises the toll on its chamber by 1 and pays you 1 gold once per lap you walk past it.', art: 'lesson_castle' },
  swing2: { title: 'Castle shortcut', body: 'Swing across to land on your castle and collect its gold. A quick way to get paid.', art: 'lesson_castle_swing' },
  thief: { title: 'Use the thief', body: 'A thief chamber lets you steal up to 2 gold from a rival. You landed on it, so take their gold.', art: 'lesson_thief' },
  crossed: { title: 'Doublecrossery!', body: 'Doubles on your own set is a Doublecrossery: you lose one ogre or castle there, or the whole set if it has neither.', art: 'lesson_crossed2' },
  broke: { title: 'Bram is broke', body: 'He cannot pay your toll, so the monsters eat him. Last one standing wins the board.', art: 'lesson_broke' },
};

/** The very first card of the guided lesson board, shown before the roll card (the HUD owns it, the scripted beats do not). */
export const LESSON_WELCOME_CARD: LessonCard = {
  title: 'Welcome to Doublecrossery',
  body: 'Every board is dealt at random from 52 chambers. The game opens with a bribe phase, which lasts until every player has walked once around the dungeon.',
  art: 'lesson_welcome',
};

export interface LessonView {
  id: LessonBeatId;
  /** The one short line ('' = show nothing). */
  text: string;
  highlight: LessonHighlight;
  /** Non-null exactly while this beat's card waits to be read (the HUD shows it modally; call ackCard when it is dismissed). */
  card: LessonCard | null;
}

type Stage = 'roll' | 'bid' | 'bribes' | 'toll' | 'ogre' | 'siege' | 'swing' | 'castle' | 'cross' | 'crossed' | 'swing2' | 'rival' | 'broke' | 'done';

/** The beat on offer: which teaching beat, and whether it points at an action control or at an event popup. */
interface Offer { id: LessonTeachId; hl: 'action' | 'popup' }

export class Lesson {
  private stage: Stage = 'roll';
  private tollSeen = false;
  private tollCollected = true;
  private crossRolls = 0;
  /** Beats whose card was already read. */
  private readonly cardsRead = new Set<LessonTeachId>();
  /** An event beat's popup was dismissed, so its card is waiting. */
  private eventCardUp = false;
  /** The lesson just ended through the last card and advanceOnPopup has not reported it yet. */
  private endUnreported = false;
  /** The latest game the lesson saw (ackCard needs it to know which card is up). */
  private lastGame: GameState | undefined;

  readonly humanSeat: Seat;

  constructor(humanSeat: Seat) {
    this.humanSeat = humanSeat;
  }

  get isDone(): boolean {
    return this.stage === 'done' || (this.stage === 'cross' && this.crossRolls >= LESSON_CROSS_PATIENCE);
  }

  /** The short line of a beat (the toll line differs when the person paid). */
  private lineOf(id: LessonTeachId): string {
    return id === 'toll' && !this.tollCollected ? LESSON_TOLL_PAID_TEXT : LESSON_TEXT[id];
  }

  /** Sets the person holds the top bribe on right now. */
  private heldBribes(game: GameState | undefined): number {
    return game === undefined ? 0 : Object.keys(game.bribes).filter((g) => game.bribes[g].who === this.humanSeat).length;
  }

  /** True when a bribe of `min` still leaves the person at least LESSON_BUFFER_COINS. */
  private leavesBuffer(game: GameState | undefined, min: number): boolean {
    const coins = game?.players?.[this.humanSeat]?.coins;
    return coins !== undefined && coins - min >= LESSON_BUFFER_COINS;
  }

  /** The beat on offer now (null = nothing to point at). Action beats follow the control's availability; event beats the popup or a waiting card. */
  private offer(popupUp: boolean, game?: GameState): Offer | null {
    const pr = game !== undefined && game.step === 'prompt' && game.turn === this.humanSeat ? game.prompt : null; // only the person's own prompt counts
    const act = (id: LessonTeachId): Offer => ({ id, hl: 'action' });
    const pop = (id: LessonTeachId): Offer | null => (popupUp || this.eventCardUp ? { id, hl: 'popup' } : null);
    switch (this.stage) {
      case 'roll':
        return act('roll');
      case 'bid':
        return pr !== null && pr.kind === 'bribe' ? act('bid') : act('roll');
      case 'bribes':
        if (pr !== null && pr.kind === 'thief') return act('thief'); // the thief chamber is the board's last: the person reaches it on the first lap
        if (pr === null || pr.kind !== 'bribe') return null;
        if (pr.top !== null && pr.top.who !== this.humanSeat) return act('raise');
        if (this.heldBribes(game) <= 1) return act('bid2'); // the second set is cheap: claim it
        return act(this.leavesBuffer(game, pr.min) ? 'bid3' : 'keep'); // later sets: bribe while a buffer stays, else pass and keep a reserve
      case 'toll':
        return this.tollSeen ? pop('toll') : null;
      case 'ogre':
        return pr !== null && pr.kind === 'reinforce' ? act('ogre') : null;
      case 'siege':
        return game === undefined || (pr === null && game.turn === this.humanSeat && siegeOptions(game, this.humanSeat).length > 0) ? act('siege') : null;
      case 'swing':
        return pr !== null && pr.kind === 'swing' ? act('swing') : null;
      case 'swing2':
        return pr !== null && pr.kind === 'swing' ? act('swing2') : null;
      case 'castle':
        return pr !== null && pr.kind === 'reinforce' && pr.castlePrice !== undefined ? act('castle') : null;
      case 'crossed':
        return pop('crossed');
      case 'broke':
        return pop('broke');
      default:
        return null;
    }
  }

  /** The beat whose card is waiting to be read now, or null. */
  private pendingBeat(game?: GameState): LessonTeachId | null {
    if (game !== undefined) this.lastGame = game;
    const o = this.offer(false, game);
    if (o === null || this.cardsRead.has(o.id)) return null;
    return o.hl === 'action' || this.eventCardUp ? o.id : null;
  }

  /** The beat to show now. `popupUp` is true while an event popup is on screen; `game` (optional) tells a prompt from a plain roll. */
  view(popupUp: boolean, game?: GameState): LessonView {
    const wait: LessonView = { id: 'wait', text: '', highlight: 'none', card: null };
    const pending = this.pendingBeat(game);
    if (pending !== null) return { id: pending, text: this.lineOf(pending), highlight: 'none', card: LESSON_CARDS[pending] };
    const o = this.offer(popupUp, game);
    return o === null ? wait : { id: o.id, text: this.lineOf(o.id), highlight: o.hl, card: null };
  }

  /** The person dismissed the card shown by view(): it is read for good. An event beat's card moves the lesson on (the last one ends it, see advanceOnPopup). */
  ackCard(): void {
    const pending = this.pendingBeat(this.lastGame);
    if (pending === null) return;
    this.cardsRead.add(pending);
    if (!this.eventCardUp) return;
    this.eventCardUp = false;
    if (this.stage === 'toll') this.stage = 'ogre';
    else if (this.stage === 'crossed') this.stage = 'swing2';
    else if (this.stage === 'broke') {
      this.stage = 'done';
      this.endUnreported = true;
    }
  }

  /** True when the lesson lets the person send this intent now. While a card is waiting nothing is allowed. After the double cross beat everything is allowed. */
  allows(intent: Intent, game: GameState): boolean {
    if (this.pendingBeat(game) !== null) return false;
    const pr = game.step === 'prompt' ? game.prompt : null;
    // fail-soft in every beat: a roll when no prompt is open, and a pass on a purchase prompt the script did not ask for
    if (intent.type === 'roll') return pr === null && !(this.stage === 'siege' && siegeOptions(game, this.humanSeat).length > 0);
    if (intent.type === 'pass' && pr !== null && (pr.kind === 'buy' || (pr.kind === 'reinforce' && this.stage !== 'ogre' && this.stage !== 'castle'))) return true;
    if (intent.type === 'thief') return pr !== null && pr.kind === 'thief'; // a thief chamber off the script still steals (the one rival is the one target)
    if (pr !== null && pr.kind === 'swing' && this.stage !== 'swing' && this.stage !== 'swing2') return intent.type === 'swing' && intent.dir === 1; // a swing chamber before the swing beat: the one plain step ahead
    if (pr !== null && pr.kind === 'reinforce' && pr.guardOk === false && this.stage === 'ogre') return intent.type === 'pass'; // cannot afford the ogre: pass, nothing else
    switch (this.stage) {
      case 'roll':
        return false;
      case 'bid':
        return intent.type === 'bribe' && pr !== null && pr.kind === 'bribe' && intent.amount === pr.min;
      case 'bribes':
        if (pr === null || pr.kind !== 'bribe') return false;
        if (pr.top !== null && pr.top.who !== this.humanSeat) return intent.type === 'bribe' && intent.amount === pr.min; // the outbid: raise to the minimum
        if (this.heldBribes(game) <= 1) return intent.type === 'bribe' && intent.amount === pr.min; // the second set: claim it at the minimum
        if (this.leavesBuffer(game, pr.min)) return intent.type === 'bribe' && intent.amount === pr.min; // a buffer stays: claim it too
        return intent.type === 'pass'; // else keep a gold reserve (the keep card says why)
      case 'ogre':
        return intent.type === 'reinforce' && intent.castle !== true;
      case 'siege':
        return intent.type === 'siege' && siegeOptions(game, this.humanSeat).some((o) => o.from === intent.from && o.to === intent.to);
      case 'swing':
      case 'swing2':
        return intent.type === 'swing' && intent.dir === 0;
      case 'castle':
        return intent.type === 'reinforce' && intent.castle === true;
      case 'toll':
      case 'cross':
      case 'crossed':
      case 'rival':
      case 'broke':
        return false;
      default:
        return true;
    }
  }

  /** The scripted rival intent for the rival's decision now, or null when the lesson is over or it is not the rival's turn. */
  rivalIntent(game: GameState): Intent | null {
    if (this.isDone || game.step === 'over' || game.turn === this.humanSeat) return null;
    if (game.step === 'await_action' || game.step === 'await_roll') return { type: 'roll' };
    const pr = game.prompt;
    if (game.step !== 'prompt' || pr === null) return null;
    if (pr.kind === 'bribe') {
      const over = LESSON_RIVAL_PLAN[pr.set];
      const bribedBefore = game.stats.bribeLog.some((b) => b.who === game.turn && b.set === pr.set);
      return over === undefined || bribedBefore ? { type: 'pass' } : { type: 'bribe', amount: Math.min(pr.max, pr.min + over) };
    }
    if (pr.kind === 'swing') return { type: 'swing', dir: 1 };
    if (pr.kind === 'thief') return { type: 'thief', target: pr.preferred }; // the rival on the thief chamber robs the default target (its own AI pick)
    return pr.kind === 'buy' || pr.kind === 'reinforce' ? { type: 'pass' } : null;
  }

  /** Feed every applied step's events (the person's and the rival's) in order; moves the lesson forward. */
  observe(events: readonly GameEvent[]): void {
    const h = this.humanSeat;
    for (const e of events) {
      switch (this.stage) {
        case 'roll':
          if (e.type === 'rolled' && e.seat === h) this.stage = 'bid';
          break;
        case 'bid':
          if (e.type === 'bribed' && e.seat === h) this.stage = 'bribes';
          break;
        case 'bribes':
          // the lap-ending landing settles every bribe; the game's own "Bribes settled" popup is the only thing shown for it
          if (e.type === 'phase_ended') this.stage = 'toll';
          break;
        case 'toll':
          if (e.type === 'toll_paid' && (e.owner === h || e.seat === h)) {
            this.tollSeen = true;
            this.tollCollected = e.owner === h;
          }
          break;
        case 'ogre':
          if (e.type === 'reinforced' && e.seat === h && e.castle !== true) this.stage = 'siege';
          break;
        case 'siege':
          if (e.type === 'siege' && e.seat === h) this.stage = 'swing';
          break;
        case 'swing':
          if (e.type === 'moved' && e.seat === h && e.via === 'swing') this.stage = 'castle';
          break;
        case 'castle':
          if (e.type === 'reinforced' && e.seat === h && e.castle === true) this.stage = 'cross';
          break;
        case 'cross':
          if (e.type === 'doublecross' && e.seat === h) this.stage = 'crossed';
          else if (e.type === 'rolled' && e.seat === h) this.crossRolls += 1;
          break;
        case 'swing2':
          if (e.type === 'moved' && e.seat === h && e.via === 'swing') this.stage = 'rival';
          break;
        case 'rival':
          if (e.type === 'knocked_out' && e.seat !== h) this.stage = 'broke';
          break;
        default:
          break;
      }
    }
  }

  /**
   * Call after every popup change (and after ackCard). Once no popup is up, an event beat (toll, crossed, broke) puts its
   * card up (view().card becomes non-null). Returns true exactly once: after the rival's bankruptcy card was acknowledged and
   * the lesson just ended.
   */
  advanceOnPopup(popupUp: boolean): boolean {
    if (popupUp) return false;
    if (this.endUnreported) {
      this.endUnreported = false;
      return true;
    }
    if ((this.stage === 'toll' && this.tollSeen) || this.stage === 'crossed' || this.stage === 'broke') this.eventCardUp = !this.cardsRead.has(this.stage);
    return false;
  }
}

/** All tiles of set `g` as the dealer lays them (tile numbers ascending, the size comes from the game data). */
function lessonSet(g: SetId): Space[] {
  return Array.from({ length: GAME_DATA.sets[g].size }, (_, k) => ({ t: 'prop' as const, g, k }));
}

/**
 * The lesson's 20 chambers (indexes 0-9 up the left column, 10-19 down the right; chamber i faces chamber 19 - i). Real sets and
 * side cards of the dungeon edition at their real prices and tolls, sets contiguous as the dealer places them:
 * 0-2 pink (the third bribe), 3-5 sand (the person bribes, is outbid, raises; the swing lands on 4 and the castle stands there),
 * 6 lucky (2 gold), 7-9 olive (the second bribe, the ogre), 10-11 teal (the person passes), 12-14 purple (the rival's, sieged from olive),
 * 15 swing (hops across to 4), 16-18 red (the rival's, just past the swing), 19 thief. See LESSON_DICE for the line of play.
 */
export const LESSON_BOARD: readonly Space[] = [
  ...lessonSet('pink'), ...lessonSet('sand'),
  { t: 'lucky', k: 2, amt: 2 },
  ...lessonSet('olive'), ...lessonSet('teal'), ...lessonSet('purple'),
  { t: 'swing', k: 1 },
  ...lessonSet('red'),
  { t: 'thief', k: 0 },
];

/**
 * The lesson's match: board one from the run ladder with the hand-built board (LESSON_BOARD) and the fixed dice (seed and dice are
 * parameters only so tools can try candidates). Human is whichever seat the deal's shuffle gave the person (see LESSON_SEED). Like before,
 * the match carries no rival skills: the caller attaches them (matchSkills of the run, the one rival is weak on the start node).
 */
export function createLessonMatch(seed: number = LESSON_SEED, dice: readonly number[] = LESSON_DICE): Match {
  const setup = runConfig(1, [], []);
  const config = { ...setup.config, maxRounds: LESSON_MAX_ROUNDS };
  const match = createMatch({ seed, players: setup.players, personas: setup.personas, config, diceQueue: dice });
  match.game.spaces = LESSON_BOARD.map((c) => ({ ...c }));
  return match;
}

/**
 * Plays the scripted rival's next intent on the match, or returns null (the caller then lets the normal AI act) when the
 * lesson is over or has no scripted intent here.
 */
export function stepLessonRival(match: Match, lesson: Lesson): MatchEvent[] | null {
  const intent = lesson.rivalIntent(match.game);
  if (intent === null) return null;
  const seat = match.game.turn;
  const r = applyIntent(match.game, seat, intent);
  if (!r.ok) throw new Error(`lesson rival intent rejected: seat=${seat} intent=${JSON.stringify(intent)} reason=${r.reason}`);
  return commit(match, r.state, r.events);
}


// ============================================================================
// Run state on the branching map (replaces the linear 8-board run map)
// ============================================================================
/**
 * Pure run state machine. A run is played on ONE branch map (generateBranchMap, below): it starts on the start node; after
 * a won board the player picks one of branchNextNodes of the node just cleared; winning the boss node wins the run, losing
 * any board ends it. The run stores only what is needed to rebuild: seed, mapId, the visited node ids in order and the
 * pending choice (phase 'choose'); the map is regenerated from (mapId, seed). Every stop is an automatic market between
 * boards (STOP_AFTER_BOARDS). Every number is a named constant (proposals).
 */

/** Boards on a normal route (start, four more rows, boss); the shortcut route through the gauntlet plays one fewer. */
export const RUN_BOARD_COUNT = 6;
/** Boss restrictions applied to the boss board. */
export const BOSS_RESTRICTION_COUNT = 1;
/** Gold at the start of a run. */
export const RUN_START_GOLD = 0;
/** Proposal: gold carries between boards within a run (false would zero it after every match); it always resets each run. */
export const GOLD_CARRIES_BETWEEN_BOARDS = true;
/**
 * PROVISIONAL stop cadence: a market after clearing board 2, board 4 and board 5 (counting boards played). Board 5 is only
 * cleared without winning the run on the normal six-board route, so that stop is the one right before the boss; on the
 * gauntlet shortcut (boss is board 5) the board 4 stop already precedes the boss. Never after the boss.
 */
export const STOP_AFTER_BOARDS: readonly number[] = [2, 4, 5];
/**
 * PROVISIONAL rule set per board number played (1-based): index into LADDER whose rules (side cards, sieges, castles, ...)
 * a non-boss, non-gauntlet node plays under. Rivals, skill and board length come from the node itself. Board 1 is ladder board 1 exactly.
 */
export const RULES_BOARD_BY_BOARD: readonly number[] = [1, 2, 3, 5, 6];
/** PROVISIONAL: ladder board whose rules the gauntlet and the boss node play under. */
export const GAUNTLET_RULES_BOARD = 6;
export const BOSS_RULES_BOARD = 8;
/** PROVISIONAL: round cap floor for any node after the first, by board size (the ladder caps were tuned to its own board lengths). */
export const NODE_MIN_ROUNDS: Readonly<Record<BranchBoardSize, number>> = { full: 18 };

export type RunNodeKind = 'shop';

/** An automatic stop between boards. boardIndex is the board just completed. */
export interface RunMapNode {
  id: string;
  kind: RunNodeKind;
  boardIndex: number;
}

/** Small deterministic PRNG (mulberry32); returns floats in [0, 1). */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The map id a run seed plays on (until a map-pick screen exists). */
export function mapIdForSeed(seed: number): BranchMapId {
  return BRANCH_MAP_IDS[(seed >>> 0) % BRANCH_MAP_IDS.length];
}

let mapMemo: { key: string; map: BranchMap } | null = null;
/** The branch map of a run (regenerated from mapId and seed; memoized for the last one asked). */
export function runMap(s: { mapId: BranchMapId; seed: number }): BranchMap {
  const key = `${s.mapId}:${s.seed >>> 0}`;
  if (mapMemo === null || mapMemo.key !== key) mapMemo = { key, map: generateBranchMap(s.mapId, s.seed) };
  return mapMemo.map;
}

/** The node the run is on (the one being played, or the last one cleared). */
export function runNode(s: RunState): BranchNode {
  const id = s.visited[s.visited.length - 1];
  const node = runMap(s).nodes.find((n) => n.id === id);
  if (!node) throw new Error(`no node ${String(id)} on map ${s.mapId}`);
  return node;
}

/** The stop that follows a board (null when none is scheduled); always a market. A save made under the old rules at a free-pick stop loads as a market. */
export function stopAfterBoard(_seed: number, boardIndex: number): RunMapNode | null {
  return STOP_AFTER_BOARDS.includes(boardIndex) ? { id: `s${boardIndex}`, kind: 'shop', boardIndex } : null;
}

/** Boss restriction ids of a run, from the seed (visible from the start). */
export function bossRestrictionIdsFor(seed: number): string[] {
  return shuffled(BOSS_RESTRICTIONS.map((r) => r.id), seed, 'boss').slice(0, BOSS_RESTRICTION_COUNT);
}

/**
 * Gold the Lean Purses boss restriction takes from the purse the run carries into its next board: 0 unless every board that can
 * follow the node just cleared is the boss board and the run's boss restriction is Lean Purses. The purse counts as max(1, gold),
 * the same floor matchSetup applies, and the Deep Pockets bonus is not part of it.
 */
export function leanPursesCut(s: RunState): number {
  if (!bossRestrictionIdsFor(s.seed).includes('lean-purses')) return 0;
  const map = runMap(s);
  const next = branchNextNodes(map, runNode(s).id);
  if (next.length === 0 || !next.every((id) => map.nodes.find((n) => n.id === id)?.boss === true)) return 0;
  const rule = BOSS_RESTRICTIONS.find((r) => r.id === 'lean-purses');
  let delta = 0;
  for (const c of rule?.changes ?? []) if (c.field === 'start' && c.op === 'add') delta += c.value as number;
  const coins = Math.max(1, s.gold);
  return coins - Math.max(1, coins + delta);
}

export type RunPhase = 'match' | 'choose' | 'stop' | 'done';

export interface RunPosition {
  phase: RunPhase;
  /** Node id: the branch node (phase match), the stop (phase stop), else ''. */
  nodeId: string;
  /** Power-up picks used at the current stop. */
  picks: number;
}

export type RunStatus = 'playing' | 'won' | 'lost';

export interface RunHistoryEntry {
  type: 'match' | 'stop' | 'buy' | 'take' | 'leave';
  boardIndex: number;
  /** Match: won; otherwise undefined. */
  won?: boolean;
  /** Node id (stop), item id (buy/take). */
  ref?: string;
}

export interface RunState {
  seed: number;
  mapId: BranchMapId;
  /** Branch node ids entered, in order; the last is the node being played or just cleared. boardIndex === visited.length. */
  visited: string[];
  position: RunPosition;
  /** Boards entered so far (1-based number of the board being played, or of the one just cleared). */
  boardIndex: number;
  gold: number;
  /** Favors: run-only currency for power-ups (never gold); leftovers become gems when the run is settled. */
  favors: number;
  /** Favors won on boards in this run (spending does not reduce it). */
  favorsEarned: number;
  gems: number;
  /** Gems awarded by boards won in this run (shop spending does not reduce it). */
  gemsEarned: number;
  ownedPowerUpIds: string[];
  ownedItemIds: string[];
  pawnSkinId: string;
  /** Pawn skins owned (always includes the free 'basic'); a shop never offers one of these again. */
  ownedPawnSkinIds: string[];
  /** Which run of the profile this is (profile.runsStarted when it began); with the seed it identifies the run. */
  runNo: number;
  bailoutUsed: boolean;
  status: RunStatus;
  history: RunHistoryEntry[];
  /** Per-run achievement counters (see foldMatchIntoRun). */
  siegesTried: number;
  /** Boards in this run on which the person won at least one siege. */
  siegeWinBoards: number;
  /** Doublecrossery hits on the person's sets (saved or lost), all boards. */
  dxHits: number;
  castles: number;
  ogres: number;
  /** Gold the person paid in tolls, all boards. */
  tollsPaid: number;
  /** Still true while every finished board was won with every rival knocked out by the person's own tolls. */
  feedAll: boolean;
  /** Still true while every finished board was won without losing a set or suffering a lost doublecrossery. */
  flawless: boolean;
  /** This run played the scripted lesson board. */
  lessonRun: boolean;
  /** Seconds of active play (the HUD feeds it per frame while a board is on screen). */
  playSecs: number;
  /** Gems the person earned from achievements during this run (including awards after the run settled); the run-end line adds them. */
  achGems: number;
}

export interface CreateRunOptions {
  ownedItemIds?: readonly string[];
  pawnSkinId?: string;
  /** Default ['basic']; the equipped skin is added when missing. */
  ownedPawnSkinIds?: readonly string[];
  /** Default 0. */
  runNo?: number;
  /** Default mapIdForSeed(seed). */
  mapId?: BranchMapId;
}

export function createRun(seed: number, opts: CreateRunOptions = {}): RunState {
  const mapId = opts.mapId ?? mapIdForSeed(seed);
  const map = generateBranchMap(mapId, seed);
  const pawnSkinId = opts.pawnSkinId ?? 'basic';
  const skins = ['basic'];
  for (const id of [...(opts.ownedPawnSkinIds ?? []), pawnSkinId]) if (!skins.includes(id)) skins.push(id);
  return {
    seed: seed >>> 0,
    mapId,
    visited: [map.startId],
    position: { phase: 'match', nodeId: map.startId, picks: 0 },
    boardIndex: 1,
    gold: RUN_START_GOLD,
    favors: 0,
    favorsEarned: 0,
    gems: 0,
    gemsEarned: 0,
    ownedPowerUpIds: [],
    ownedItemIds: [...(opts.ownedItemIds ?? [])],
    pawnSkinId,
    ownedPawnSkinIds: skins,
    runNo: opts.runNo ?? 0,
    bailoutUsed: false,
    status: 'playing',
    history: [],
    ...RUN_COUNTER_DEFAULTS,
  };
}

export type RunNext =
  | { kind: 'match'; boardIndex: number; nodeId: string }
  | { kind: 'choose'; options: BranchNode[] }
  | { kind: 'shop'; nodeId: string }
  | { kind: 'end'; won: boolean };

function assertPlaying(s: RunState, what: string): void {
  if (s.status !== 'playing') throw new Error(`${what}: the run is over (${s.status})`);
}

function stopOf(s: RunState): RunMapNode {
  const node = stopAfterBoard(s.seed, s.boardIndex);
  if (!node || node.id !== s.position.nodeId) throw new Error(`no stop ${s.position.nodeId}`);
  return node;
}

const RUN_COUNTER_DEFAULTS = { siegesTried: 0, siegeWinBoards: 0, dxHits: 0, castles: 0, ogres: 0, tollsPaid: 0, feedAll: true, flawless: true, lessonRun: false, playSecs: 0, achGems: 0 } as const;
const PLAY_SECS_MAX = 1e7;

function cloneState(s: RunState): RunState {
  return { ...s, visited: [...s.visited], position: { ...s.position }, ownedPowerUpIds: [...s.ownedPowerUpIds], ownedItemIds: [...s.ownedItemIds], ownedPawnSkinIds: [...s.ownedPawnSkinIds], history: [...s.history] };
}

export function runNext(s: RunState): RunNext {
  if (s.status !== 'playing') return { kind: 'end', won: s.status === 'won' };
  const p = s.position;
  if (p.phase === 'match') return { kind: 'match', boardIndex: s.boardIndex, nodeId: p.nodeId };
  if (p.phase === 'choose') {
    const map = runMap(s);
    return { kind: 'choose', options: branchNextNodes(map, runNode(s).id).map((id) => ({ ...map.nodes.find((n) => n.id === id)! })) };
  }
  if (p.phase === 'stop') {
    const n = stopOf(s);
    return { kind: n.kind, nodeId: n.id };
  }
  return { kind: 'end', won: false };
}

/** Picks the next node after a won board (phase 'choose'); the pick must be one of the cleared node's links. */
export function chooseNode(s: RunState, nodeId: string): RunState {
  assertPlaying(s, 'chooseNode');
  if (s.position.phase !== 'choose') throw new Error(`chooseNode: not at a choice (phase ${s.position.phase})`);
  if (!branchNextNodes(runMap(s), runNode(s).id).includes(nodeId)) throw new Error(`chooseNode: ${nodeId} is not an option here`);
  const n = cloneState(s);
  n.visited.push(nodeId);
  n.boardIndex = n.visited.length;
  n.position = { phase: 'match', nodeId, picks: 0 };
  return n;
}

/** Favors a won board pays: the flat RUN_ECONOMY.favorPerWin plus RUN_ECONOMY.favorPerOwnKnockout per rival the person knocked out (rival skill does not matter). */
export function favorsForWin(_s: RunState, ownKos: number): number {
  return RUN_ECONOMY.favorPerWin + RUN_ECONOMY.favorPerOwnKnockout * Math.max(0, Math.floor(Number.isFinite(ownKos) ? ownKos : 0));
}

/** Gems that leftover Favors turn into when a run is settled. */
export function favorGems(favors: number): number {
  return Math.floor(Math.max(0, favors) / RUN_ECONOMY.favorsPerGem);
}

/**
 * goldAfter (a win only) sets the run gold outright (goldAfterWin); otherwise goldEarned is added as before. A win also pays
 * Favors (favorsForWin, ownKnockouts = rivals the person knocked out). Every power-up expires once the board it was for ends
 * (win or loss); second-wind stays until `bailoutUsed` says its bailout was used on this board.
 */
export function matchResult(s: RunState, r: { won: boolean; siegeWins?: number; goldEarned?: number; goldAfter?: number; ownKnockouts?: number; bailoutUsed?: boolean }): RunState {
  assertPlaying(s, 'matchResult');
  if (s.position.phase !== 'match') throw new Error(`matchResult: no match is being played (phase ${s.position.phase})`);
  const n = cloneState(s);
  n.history.push({ type: 'match', boardIndex: s.boardIndex, won: r.won });
  if (r.bailoutUsed === true) n.bailoutUsed = true;
  n.ownedPowerUpIds = n.ownedPowerUpIds.filter((id) => id === 'second-wind' && r.bailoutUsed !== true);
  if (!r.won) {
    n.status = 'lost';
    n.position = { ...n.position, phase: 'done', nodeId: '' };
    return n;
  }
  const boss = runNode(s).boss;
  const siegeWins = Number.isFinite(r.siegeWins) ? Math.floor(Math.max(0, r.siegeWins as number)) : 0;
  const goldEarned = Number.isFinite(r.goldEarned) ? Math.max(0, r.goldEarned as number) : 0;
  const award = GEM_REWARDS.matchWin + siegeWins * GEM_REWARDS.siegeWin + (boss ? GEM_REWARDS.boss : 0);
  n.gems += award;
  n.gemsEarned += award;
  const favorAward = favorsForWin(s, r.ownKnockouts ?? 0);
  n.favors += favorAward;
  n.favorsEarned += favorAward;
  n.gold = r.goldAfter !== undefined && Number.isFinite(r.goldAfter) ? Math.max(0, Math.floor(r.goldAfter)) : (GOLD_CARRIES_BETWEEN_BOARDS ? n.gold : 0) + goldEarned;
  if (boss) {
    n.status = 'won';
    n.position = { ...n.position, phase: 'done', nodeId: '' };
    return n;
  }
  const stop = stopAfterBoard(s.seed, s.boardIndex);
  if (stop) {
    n.position = { phase: 'stop', nodeId: stop.id, picks: 0 };
    n.history.push({ type: 'stop', boardIndex: n.boardIndex, ref: stop.id });
  } else {
    n.position = { phase: 'choose', nodeId: '', picks: 0 };
  }
  return n;
}

/** Rival knockouts the person on `humanSeat` caused (they were the creditor) in a finished or running game. */
export function ownKnockouts(game: GameState, humanSeat: Seat): number {
  let n = 0;
  for (const p of game.players) if (p.ko !== undefined && p.ko.creditor === humanSeat && p.seat !== humanSeat) n++;
  return n;
}

/**
 * Gold the person on `seat` gained from rules events (pure, exact: every amount comes from the event itself). Counted: tolls received (paid),
 * tribute collected (sum of payers' paid), thief steals (paid), treasure (lucky amount when positive), castle income, siege revenge bonus,
 * and the siege fee when the defense held and the fee went to the person. Not counted: bribe refunds (own coins coming back), the
 * bailout restore, and anything the person spends. Never reduced by spending.
 */
export function goldGainFromEvents(events: readonly GameEvent[], seat: Seat): number {
  let n = 0;
  for (const e of events) {
    if (e.type === 'toll_paid') { if (e.owner === seat) n += e.paid; }
    else if (e.type === 'tribute') { if (e.seat === seat) for (const q of e.payers) n += q.paid; }
    else if (e.type === 'thief') { if (e.seat === seat && e.target !== null) n += e.paid; }
    else if (e.type === 'lucky') { if (e.seat === seat && e.amount > 0) n += e.amount; }
    else if (e.type === 'castle_income') { if (e.seat === seat) n += e.amount; }
    else if (e.type === 'siege') {
      if (e.seat === seat) n += Math.max(0, e.revengeBonus);
      if (e.defender === seat && e.feeToDefender === true && e.fee !== undefined) n += Math.max(0, e.fee);
    }
  }
  return n;
}

/** Reinforcements the person on `seat` placed in these events: castles and ogres (a free ogre from a power-up counts as placed). */
export function buildsFromEvents(events: readonly GameEvent[], seat: Seat): { castles: number; ogres: number } {
  let castles = 0;
  let ogres = 0;
  for (const e of events) if (e.type === 'reinforced' && e.seat === seat) { if (e.castle === true) castles++; else ogres++; }
  return { castles, ogres };
}

/**
 * Folds a finished board into the run's achievement counters (pure). `game` is the final state, `humanSeat` the person, `won` the
 * board result, `built` the castles and ogres the person placed on it (buildsFromEvents over the board's events; the state alone
 * cannot tell them apart), `lessonBoard` whether it was the scripted lesson. Call once per board, before or after matchResult.
 */
export function foldMatchIntoRun(run: RunState, game: GameState, humanSeat: Seat, won: boolean, built: { castles: number; ogres: number }, lessonBoard: boolean): RunState {
  const st = game.stats;
  const mine = st.siegeLog.filter((e) => e.att === humanSeat);
  const dxSave = st.dxSave[humanSeat] ?? 0;
  const dxLost = st.dxLost[humanSeat] ?? 0;
  const lostSet = st.siegeLog.some((e) => e.def === humanSeat && e.captured);
  const rivals = game.players.filter((p) => p.seat !== humanSeat);
  const fed = won && rivals.length > 0 && rivals.every((p) => p.ko !== undefined && p.ko.cause === 'toll' && p.ko.creditor === humanSeat);
  return {
    ...cloneState(run),
    siegesTried: run.siegesTried + mine.length,
    siegeWinBoards: run.siegeWinBoards + (mine.some((e) => e.win) ? 1 : 0),
    dxHits: run.dxHits + dxSave + dxLost,
    castles: run.castles + built.castles,
    ogres: run.ogres + built.ogres,
    tollsPaid: run.tollsPaid + (st.tollPaid[humanSeat] ?? 0),
    feedAll: run.feedAll && fed,
    flawless: run.flawless && won && !lostSet && dxLost === 0,
    lessonRun: run.lessonRun || lessonBoard,
  };
}

/** Adds seconds of active play (whole or fractional, clamped) to the run. */
export function addRunPlaySecs(run: RunState, secs: number): RunState {
  if (!Number.isFinite(secs) || secs <= 0) return run;
  return { ...run, playSecs: Math.min(PLAY_SECS_MAX, run.playSecs + secs) };
}

/**
 * Run gold after a board: 0 for a loss; for a win exactly the person's net worth at the end of the board (the purse came onto the board
 * as starting coins, so this REPLACES run gold; owned sets are refunded at face value). No bounty and no knockout bonus (those pay Favors).
 * The same rule on every board, the scripted lesson board included. The result is an integer >= 0.
 */
export function goldAfterWin(s: RunState, worthAtEnd: number, won: boolean): number {
  if (!won) return 0;
  if (!Number.isFinite(worthAtEnd)) return s.gold;
  return Math.floor(Math.max(0, worthAtEnd) * GOLD_PER_COIN);
}

export function buyPowerUp(s: RunState, id: string): RunState {
  assertPlaying(s, 'buyPowerUp');
  if (s.position.phase !== 'stop' || stopOf(s).kind !== 'shop') throw new Error('buyPowerUp: not at a shop');
  const item = POWER_UPS.find((x) => x.id === id);
  if (!item) throw new Error(`buyPowerUp: unknown power-up ${id}`);
  if (s.ownedPowerUpIds.includes(id)) throw new Error(`buyPowerUp: ${id} is already owned`);
  if (!stopOffers(s).entries.some((e) => e.kind === 'powerup' && e.id === id)) throw new Error(`buyPowerUp: ${id} is not in this shop's offer`);
  if (s.favors < item.price) throw new Error(`buyPowerUp: ${id} costs ${item.price} Favors, you have ${s.favors}`);
  const n = cloneState(s);
  n.favors -= item.price;
  n.ownedPowerUpIds.push(id);
  n.history.push({ type: 'buy', boardIndex: s.boardIndex, ref: id });
  return n;
}

/** Buys the Coin Purse with Favors: its gold goes into the run purse now (the person starts the next board with it). */
export function buyCoinPurse(s: RunState): RunState {
  assertPlaying(s, 'buyCoinPurse');
  if (s.position.phase !== 'stop' || stopOf(s).kind !== 'shop') throw new Error('buyCoinPurse: not at a shop');
  const e = stopOffers(s).entries.find((x) => x.kind === 'purse');
  if (!e) throw new Error('buyCoinPurse: no Coin Purse in this shop');
  if (e.owned) throw new Error('buyCoinPurse: already bought at this market');
  if (s.favors < COIN_PURSE.price) throw new Error(`buyCoinPurse: costs ${COIN_PURSE.price} Favors, you have ${s.favors}`);
  const n = cloneState(s);
  n.favors -= COIN_PURSE.price;
  n.gold = Math.min(GOLD_MAX, Math.max(0, Math.floor(s.gold)) + COIN_PURSE.gold);
  n.history.push({ type: 'buy', boardIndex: s.boardIndex, ref: COIN_PURSE.id });
  return n;
}

export function leaveStop(s: RunState): RunState {
  assertPlaying(s, 'leaveStop');
  if (s.position.phase !== 'stop') throw new Error(`leaveStop: not at a stop (phase ${s.position.phase})`);
  const n = cloneState(s);
  n.history.push({ type: 'leave', boardIndex: s.boardIndex, ref: s.position.nodeId });
  n.position = { phase: 'choose', nodeId: '', picks: 0 };
  return n;
}

/** Gold a typical player carries onto the gauntlet (board 3 of the shortcut route): mean of 5000-run balance simulations (tests/sim/runBalance.mjs, three seeds, 'P start' of the gauntlet row = 12.3, 11.9, 12.4). Tune here. */
export const GAUNTLET_TYPICAL_CARRY = 12;
/** The gauntlet's richest rival starts with this many times the typical carried gold (a fixed figure, never read from the player's own gold): taking the shortcut is a real risk. Tune here. */
export const GAUNTLET_RICH_MULTIPLE = 2;

/**
 * Every number of the run's gold economy (from the headless balance simulation). Boards are counted 1-based by position in
 * the run; the last entry of a per-board list repeats.
 */
export const RUN_ECONOMY: {
  /** Each rival's starting coins by board. */
  readonly rivalStartByBoard: readonly number[];
  /** Starting coins of the ONE rich rival (the highest-skill one) by board; 0 = none. */
  readonly richRivalByBoard: readonly number[];
  readonly gauntletRich: number;
  readonly bossRich: number;
  /** Starting coins of the boss seat (rival 0) on the boss board; replaces bossRich and the rich-rival bump there. */
  readonly bossStartGold: number;
  /** Inclusive range of the seeded starting coins of each of the boss board's other rivals. */
  readonly bossRivalStartGold: { readonly min: number; readonly max: number };
  /** Flat Favors a won board pays, whatever the rivals' skill. */
  readonly favorPerWin: number;
  /** Favors per rival the person knocked out on a won board. */
  readonly favorPerOwnKnockout: number;
  /** Leftover Favors per gem when a run is settled (rounded down). */
  readonly favorsPerGem: number;
  /** Rival seats of every run board (not the scripted lesson, which is built by createLessonMatch) bid with spare gold (SeatMods.richBids, see RICH_BID in ai.ts). */
  readonly richBids: boolean;
  /** Gold a bailout restores before Lasting Bailout levels (board one's free bailout and Second Wind; the Second Wind text says 2 as a literal). */
  readonly bailoutBase: number;
  /** Gold the boss is restored to by its one-time rescue when it would be knocked out (once per board). */
  readonly bossBailout: number;
  /** Treasure roll of the lucky chamber on run boards: gold by die face (index = face - 1). Absent from the lesson board. */
  readonly treasureTable: readonly number[];
} = {
  rivalStartByBoard: [9, 10, 12, 15, 20, 24],
  richRivalByBoard: [0, 0, 0, 24, 36],
  gauntletRich: GAUNTLET_TYPICAL_CARRY * GAUNTLET_RICH_MULTIPLE,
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
};

/** Rival names for boards 2 and later; board 1 and the lesson keep the dungeon names of GAME_DATA.botSeats. Names that equal a board-1 name are skipped. */
export const RIVAL_NAME_POOL: readonly string[] = [
  'Grizelda', 'Mordo', 'Skarn', 'Vexa', 'Thrum', 'Nib', 'Ossa', 'Gorm', 'Hesk', 'Luma',
  'Brakka', 'Zill', 'Dredge', 'Moxie', 'Fenn', 'Orla', 'Krag', 'Sable', 'Tusk', 'Wren',
  'Pip', 'Murk', 'Ember', 'Quill', 'Hobb', 'Raze', 'Yara', 'Dint', 'Sorrel', 'Blight',
];
/** The one fixed name of each territory's boss (boss_horned_throne = forest, boss_serpent_tomb = desert, boss_ice_citadel = mountain). None of these is in RIVAL_NAME_POOL. */
export const BOSS_NAMES: Readonly<Record<BranchMapId, string>> = { forest: 'Gorehorn', desert: 'Ssarak', mountain: 'Frostbight' };
/** The boss name of a map. */
export function bossNameFor(mapId: BranchMapId): string {
  return BOSS_NAMES[mapId];
}
/**
 * The power of each territory's boss (the named boss seat on the boss board only). The numbers live here: castle / ogre prices are fixed
 * amounts for the boss; a toll power adds `amount` gold, either 'flat' (every toll he collects, i.e. every chamber he owns charges that much
 * extra) or 'scaling' (every toll he collects rises by `amount` per chamber he owns at that moment). Change `mode` to switch.
 */
export type BossPower =
  | { readonly kind: 'castlePrice'; readonly price: number }
  | { readonly kind: 'ogrePrice'; readonly price: number }
  | { readonly kind: 'toll'; readonly amount: number; readonly mode: 'flat' | 'scaling' };
export const BOSS_POWERS: Readonly<Record<BranchMapId, BossPower>> = {
  forest: { kind: 'ogrePrice', price: 3 },
  desert: { kind: 'toll', amount: 1, mode: 'flat' },
  mountain: { kind: 'castlePrice', price: 2 },
};
/** Art key of each boss (for the boss intro popup). */
export const BOSS_ART_KEYS: Readonly<Record<BranchMapId, string>> = { forest: 'boss_gorehorn', desert: 'boss_ssarak', mountain: 'boss_frostbight' };
/** The art key of the boss of a map. */
export function bossArtKeyFor(mapId: BranchMapId): string {
  return BOSS_ART_KEYS[mapId];
}
/** Name of each territory's boss chamber (the single the boss owns for good on the boss board; its player-facing name). */
export const BOSS_CHAMBER_NAMES: Readonly<Record<BranchMapId, string>> = { forest: 'Gorehorn’s Throne', desert: 'Ssarak’s Tomb', mountain: 'Frostbight’s Citadel' };
/** The name of the boss chamber of a map. */
export function bossChamberNameFor(mapId: BranchMapId): string {
  return BOSS_CHAMBER_NAMES[mapId];
}
/** The 3D tile key (a TEMPLATES key in DcGameComponent) of the boss's chamber on the boss board of a map. */
export function bossTileKey(mapId: BranchMapId): string {
  return mapId === 'forest' ? 'gorehornthrone' : mapId === 'desert' ? 'ssaraktomb' : 'frostbightcitadel';
}
/** The 3D tile key of a boss chamber by its name (as in GameState.bossChamber.name), or '' when the name is not a boss chamber. */
export function bossTileKeyForName(name: string): string {
  const maps: BranchMapId[] = ['forest', 'desert', 'mountain'];
  const hit = maps.find((m) => BOSS_CHAMBER_NAMES[m] === name);
  return hit !== undefined ? bossTileKey(hit) : '';
}
/** Pack rule switch: when true every non-human seat of the boss board plays as one pack against the person (SeatMods.pack); off by owner decision. */
export const BOSS_PACK: boolean = false;
/** Player-facing line for the pack rule: on the boss board every rival seat plays as one pack against the person (SeatMods.pack). */
export const BOSS_PACK_TEXT = 'The boss and his rivals work together against you.';
/** The seat modifiers that give the boss of `mapId` its power and its one-time bailout. */
export function bossSeatMods(mapId: BranchMapId): SeatMods {
  const power = BOSS_POWERS[mapId];
  const out: SeatMods = { bailoutGold: RUN_ECONOMY.bossBailout };
  if (power.kind === 'castlePrice') out.castlePriceFixed = power.price;
  else if (power.kind === 'ogrePrice') out.housePriceFixed = power.price;
  else if (power.mode === 'flat') out.tollBonus = power.amount;
  else out.tollPerOwnedChamber = power.amount;
  return out;
}
/** One-line player text of the boss power of `mapId`, generated from BOSS_POWERS. */
export function bossPowerText(mapId: BranchMapId): string {
  const power = BOSS_POWERS[mapId];
  if (power.kind === 'castlePrice') return `Buys castles for ${power.price} gold.`;
  if (power.kind === 'ogrePrice') return `Buys ogres for ${power.price} gold.`;
  return power.mode === 'flat' ? `Every chamber he owns charges ${power.amount} extra gold.` : `His tolls rise by ${power.amount} for every chamber he owns.`;
}
/** Name slots reserved per later board (the most rivals any board seats). */
const RIVAL_NAME_SLOTS = 3;

/**
 * Display names of the rivals of the board the run is on, in node order. Board 1 returns [] (createMatch then uses the
 * dungeon names). Later boards read their own slice of the pool shuffled by the run seed, so a board's names depend only on
 * (seed, boardIndex): a resumed board gets the same names, and no name repeats within a run until the pool is exhausted
 * (then the slice wraps and reuses names instead of failing).
 */
export function rivalNamesFor(seed: number, boardIndex: number, rivalCount: number, bossName?: string): string[] {
  if (boardIndex <= 1) return [];
  const board1 = new Set(GAME_DATA.botSeats.map((b) => b.names.dungeon));
  const bossNames = new Set<string>(Object.values(BOSS_NAMES));
  const pool = shuffled(RIVAL_NAME_POOL.filter((n) => !board1.has(n) && !bossNames.has(n)), seed, 'rivalNames');
  if (pool.length === 0) return [];
  const out: string[] = [];
  // on the boss board the first rival (the warlord) carries the territory's boss name; the other slots stay where they were
  for (let i = 0; i < rivalCount; i++) out.push(i === 0 && bossName !== undefined ? bossName : pool[((boardIndex - 2) * RIVAL_NAME_SLOTS + i) % pool.length]);
  return out;
}

function lastOrAt(list: readonly number[], i: number): number {
  return list[Math.min(Math.max(i, 0), list.length - 1)] ?? 0;
}

/** Seeded start coins of boss-board rival `rivalIdx` (node order): an integer in RUN_ECONOMY.bossRivalStartGold, a pure function of (seed, boardIndex, rivalIdx) so a resumed board repeats it. */
function bossRivalStartGold(seed: number, boardIndex: number, rivalIdx: number): number {
  const { min, max } = RUN_ECONOMY.bossRivalStartGold;
  const rng = mulberry32((seed ^ hashString(`bossRivalGold:${boardIndex}:${rivalIdx}`)) >>> 0);
  return min + Math.floor(rng() * (max - min + 1));
}

/** Starting coins of each seat, by input index (0 = the person at `humanSeat`'s index, then the node's rivals), before power-up bonuses. */
export function boardStarts(s: RunState, node: BranchNode, humanSeat = 0): number[] {
  const board = s.boardIndex - 1;
  const rivalStart = lastOrAt(RUN_ECONOMY.rivalStartByBoard, board);
  const rich = node.gauntlet ? RUN_ECONOMY.gauntletRich : lastOrAt(RUN_ECONOMY.richRivalByBoard, board);
  let richIdx = -1;
  if (rich > 0 && !node.boss) {
    let best = -1;
    node.rivals.forEach((r, i) => { if (BRANCH_SKILL_POINTS[r.skill] > best) { best = BRANCH_SKILL_POINTS[r.skill]; richIdx = i; } });
  }
  const out: number[] = [];
  let r = 0;
  for (let i = 0; i < 1 + node.rivals.length; i++) {
    if (i === humanSeat) out.push(s.boardIndex === 1 ? DEFAULTS.start : Math.max(0, Math.floor(Number.isFinite(s.gold) ? s.gold : 0)));
    else {
      if (node.boss) out.push(r === 0 ? RUN_ECONOMY.bossStartGold : bossRivalStartGold(s.seed, s.boardIndex, r));
      else out.push(r === richIdx ? rich : rivalStart);
      r++;
    }
  }
  return out;
}

/**
 * The setup for the match now awaiting play, from its node: one seat for the person plus one per rival (persona and skill
 * from the node), board length from the node's size, owned power-ups and items, the boss restriction on the boss node. The
 * rules come from RULES_BOARD_BY_BOARD; the start node is ladder board 1 exactly.
 */
export function matchSetup(s: RunState, humanSeat = 0): LadderSetup {
  assertPlaying(s, 'matchSetup');
  if (s.position.phase !== 'match') throw new Error(`matchSetup: no match is next (phase ${s.position.phase})`);
  const node = runNode(s);
  const restrictions = node.boss ? bossRestrictionIdsFor(s.seed) : [];
  const ruleBoard = RULES_BOARD_BY_BOARD[Math.min(s.boardIndex, RULES_BOARD_BY_BOARD.length) - 1];
  const base = runConfig(node.boss ? BOSS_RULES_BOARD : node.gauntlet ? GAUNTLET_RULES_BOARD : ruleBoard, s.ownedPowerUpIds, s.ownedItemIds, humanSeat, restrictions);
  const config: RunConfig = { ...base.config, boardLen: branchBoardLen(node) };
  if (s.boardIndex > 1) config.maxRounds = Math.max(config.maxRounds ?? 0, NODE_MIN_ROUNDS[node.boardSize]);
  const rivalNames = rivalNamesFor(s.seed, s.boardIndex, node.rivals.length, node.boss ? bossNameFor(s.mapId) : undefined);
  if (rivalNames.length > 0) config.rivalNames = rivalNames;
  // per-seat starting coins (input index: the person at humanSeat, rivals in node order); the person's power-up bonuses stay on top
  const starts = boardStarts(s, node, humanSeat);
  const mods: { [seat: number]: SeatMods } = { ...(config.seatMods ?? {}) };
  const startDelta = (config.start ?? DEFAULTS.start) - DEFAULTS.start; // a boss restriction (Lean Purses) lowers config.start; startBase bypasses it, so apply it here
  starts.forEach((coins, i) => {
    mods[i] = { ...(mods[i] ?? {}), startBase: Math.max(1, coins + startDelta) };
    if (RUN_ECONOMY.richBids && i !== humanSeat) mods[i].richBids = true;
  });
  // the boss board's named boss (the first rival, the warlord) gets its territory's power and its one-time bailout
  if (node.boss) {
    const bossIdx = humanSeat === 0 ? 1 : 0;
    mods[bossIdx] = { ...(mods[bossIdx] ?? {}), ...bossSeatMods(s.mapId), bossChamber: bossChamberNameFor(s.mapId) };
    // with the pack rule on, every non-human seat of the boss board is in the pack (see SeatMods.pack and ai.ts)
    if (BOSS_PACK) for (let i = 0; i < starts.length; i++) if (i !== humanSeat) mods[i] = { ...(mods[i] ?? {}), pack: true };
  }
  config.seatMods = mods;
  config.treasureTable = [...RUN_ECONOMY.treasureTable];
  return {
    players: 1 + node.rivals.length,
    personas: [undefined, ...node.rivals.map((r) => r.persona)],
    skills: [undefined, ...node.rivals.map((r) => r.skill)],
    config,
  };
}

/** Rival skill per player id of the match matchSetup builds (createMatch ids rivals ai1, ai2, ... by pre-shuffle index). */
export function matchSkills(s: RunState): Record<string, RivalSkill> {
  const out: Record<string, RivalSkill> = {};
  runNode(s).rivals.forEach((r, i) => { out[`ai${i + 1}`] = r.skill; });
  return out;
}

// ---------- Stop offers (plan p3-t3) ----------
//
// Offers are derived, not stored: shuffled from (run seed, stop node id), so the same state always shows the same
// offers and a JSON round trip changes nothing. Items owned BEFORE the stop was entered are excluded; items bought
// or taken at this stop (found in history after the 'stop' entry) stay in the offer, flagged owned, so the screen
// does not reshuffle after a purchase.

/** Cards in a market: power-ups for Favors plus the Coin Purse. */
export const SHOP_OFFER_COUNT = 4;
/** Proposal: gold paid out per coin the player holds when a match they won ends. */
export const GOLD_PER_COIN = 1;

/** Proposal: gold earned from a match = coins held at the end if the player won, else 0. */
export function goldFromMatch(humanCoinsAtEnd: number, won: boolean): number {
  if (!won || !Number.isFinite(humanCoinsAtEnd)) return 0;
  return Math.floor(Math.max(0, humanCoinsAtEnd) * GOLD_PER_COIN);
}

export type OfferKind = 'powerup' | 'item' | 'pawn' | 'purse';
export type OfferCurrency = 'favors' | 'gems';

export interface OfferEntry {
  id: string;
  kind: OfferKind;
  name: string;
  description: string;
  price: number;
  currency: OfferCurrency;
  affordable: boolean;
  owned: boolean;
}

export interface StopOffer {
  kind: 'shop';
  nodeId: string;
  entries: OfferEntry[];
}

export interface StopHeader {
  gold: number;
  favors: number;
  gems: number;
  /** The board played after this stop (1-based). */
  boardIndexNext: number;
  boardCount: number;
}

function hashString(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

function shuffled<T>(list: readonly T[], seed: number, salt: string): T[] {
  const rng = mulberry32((seed ^ hashString(salt)) >>> 0);
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
  }
  return a;
}

/** Refs of buy/take history entries made at the current stop (after its 'stop' entry). */
function refsAtThisStop(s: RunState): string[] {
  let start = -1;
  for (let i = s.history.length - 1; i >= 0; i--) {
    const h = s.history[i];
    if (h.type === 'stop' && h.ref === s.position.nodeId) { start = i; break; }
  }
  const out: string[] = [];
  for (let i = start + 1; i < s.history.length; i++) {
    const h = s.history[i];
    if ((h.type === 'buy' || h.type === 'take') && h.ref !== undefined) out.push(h.ref);
  }
  return out;
}

function powerUpEntry(s: RunState, it: RunItem, priced: boolean): OfferEntry {
  const owned = s.ownedPowerUpIds.includes(it.id);
  const price = priced ? it.price : 0;
  return { id: it.id, kind: 'powerup', name: it.name, description: it.effect, price, currency: 'favors', affordable: !owned && s.favors >= price, owned };
}

/** What the current stop shows. Throws when the run is not at a stop. */
export function stopOffers(s: RunState): StopOffer {
  assertPlaying(s, 'stopOffers');
  if (s.position.phase !== 'stop') throw new Error(`stopOffers: not at a stop (phase ${s.position.phase})`);
  const node = stopOf(s);
  const here = refsAtThisStop(s);
  const salt = node.id;
  const freshPowerUps = shuffled(POWER_UPS, s.seed, salt + ':p').filter((x) => !s.ownedPowerUpIds.includes(x.id) || here.includes(x.id));
  // Market: SHOP_OFFER_COUNT - 1 power-ups for Favors plus the Coin Purse in the last slot. Gem items and pawn skins are sold only in the title-screen gem store.
  const purseOwned = here.includes(COIN_PURSE.id);
  const purseEntry: OfferEntry = { id: COIN_PURSE.id, kind: 'purse', name: COIN_PURSE.name, description: COIN_PURSE.effect, price: COIN_PURSE.price, currency: 'favors', affordable: !purseOwned && s.favors >= COIN_PURSE.price, owned: purseOwned };
  const powerEntries = freshPowerUps.slice(0, SHOP_OFFER_COUNT - 1).map((it) => powerUpEntry(s, it, true));
  // once bought the Coin Purse stays in its slot flagged owned (no second purchase, no reshuffle)
  return { kind: 'shop', nodeId: node.id, entries: [...powerEntries, purseEntry] };
}

/** Header numbers for a stop screen ("Board N of 8", N = the board played next). */
export function stopHeader(s: RunState): StopHeader {
  return { gold: s.gold, favors: s.favors, gems: s.gems, boardIndexNext: Math.min(RUN_BOARD_COUNT, s.boardIndex + 1), boardCount: RUN_BOARD_COUNT };
}

function atShopEntry(s: RunState, what: string, kind: OfferKind, id: string): OfferEntry {
  assertPlaying(s, what);
  if (s.position.phase !== 'stop' || stopOf(s).kind !== 'shop') throw new Error(`${what}: not at a shop`);
  const e = stopOffers(s).entries.find((x) => x.kind === kind && x.id === id);
  if (!e) throw new Error(`${what}: ${id} is not in this shop's offer`);
  if (e.owned) throw new Error(`${what}: ${id} is already owned`);
  if (s.gems < e.price) throw new Error(`${what}: ${id} costs ${e.price} gems, you have ${s.gems}`);
  return e;
}

/** Buys a permanent item with gems. */
export function buyItem(s: RunState, id: string): RunState {
  const e = atShopEntry(s, 'buyItem', 'item', id);
  const n = cloneState(s);
  n.gems -= e.price;
  n.ownedItemIds.push(id);
  n.history.push({ type: 'buy', boardIndex: s.boardIndex, ref: id });
  return n;
}

/** Buys a pawn skin with gems and equips it. */
export function buyPawnSkin(s: RunState, id: string): RunState {
  const e = atShopEntry(s, 'buyPawnSkin', 'pawn', id);
  const n = cloneState(s);
  n.gems -= e.price;
  n.pawnSkinId = id;
  if (!n.ownedPawnSkinIds.includes(id)) n.ownedPawnSkinIds.push(id);
  n.history.push({ type: 'buy', boardIndex: s.boardIndex, ref: id });
  return n;
}

// ============================================================================
// Save format (plan p3-t4)
// ============================================================================
/**
 * Pure, versioned, compact save text for the one storage slot (at most SAVE_MAX_CHARS characters).
 *
 * Layout of the text (JSON, short keys, arrays): {"v":2,"p":[profile],"r":[run],"m":[match],"d":1}
 *  - the branch map and the stop offers are DERIVED from (mapId, seed), never stored; the run stores mapId, the visited node ids and the pending choice (phase c);
 *  - history is one short token per entry ("m3w" match 3 won, "b4:id" buy, "s2:s2a" stop, "t4:id" take, "l2:s2a" leave);
 *  - a mid-match snapshot holds the engine state as it is (the engine state is plain JSON and the rng states are inside
 *    it: game.rng for dice/deal, botRng per seat); the controller's `pending` event queue is NOT stored, so the screen
 *    layer must drain events (drainEvents) before it snapshots. A restored match continues with the identical events.
 *  - "d":1 marks that the match part was dropped because the full text would exceed SAVE_MAX_CHARS: the run resumes at
 *    the start of its current board (match: null).
 *
 * The text is the JSON followed by 8 lowercase hex characters: the FNV-1a 32-bit hash of the JSON text. decodeSave checks
 * it first, so any altered or truncated save fails with reason 'checksum' (counted inside SAVE_MAX_CHARS).
 *
 * decodeSave never throws. Rules, per case:
 *  - empty / whitespace text: ok, defaultSave() (a new player).
 *  - not JSON, truncated, longer than SAVE_MAX_CHARS, wrong container types, unknown version v, a wrong-length array:
 *    ok:false.
 *  - a negative, fractional-where-integer, non-finite or out-of-range number anywhere (gems, gold, counters, seed,
 *    boardIndex outside 1..RUN_BOARD_COUNT, picks, bot rng states): ok:false.
 *  - profile ids that no longer exist in the data tables (items, pawn skins): DROPPED (sanitized); an unknown or unowned
 *    equipped pawnSkinId becomes 'basic'. Duplicates are removed.
 *  - run ids that no longer exist (power-up, item, pawn skin, stop node, history ref) or a position that does not fit the
 *    map: the RUN (and its match) is dropped, the profile is kept (run: null), and `notes` says why.
 *  - a match snapshot that does not fit the run (run not in phase 'match', wrong seat count) or that the engine cannot
 *    resume (shape wrong, legalIntents throws): the match alone is dropped (resume at the start of the board).
 */

export const SAVE_VERSION = 2;
/** The storage slot holds at most this many characters. */
export const SAVE_MAX_CHARS = 9000;

export interface Profile {
  gems: number;
  /** Permanent items bought (PERMANENT_ITEMS ids). */
  ownedItemIds: string[];
  /** Pawn skins bought (PAWN_SKINS ids; the free 'basic' skin is always usable and need not be listed). */
  ownedPawnSkinIds: string[];
  pawnSkinId: string;
  lessonDone: boolean;
  runsStarted: number;
  runsWon: number;
  /** Id (`seed:runNo`) of the last run profileAfterRun settled; a second settle of the same run changes nothing. '' = none. */
  settledRun: string;
  /** Lifetime: gold ever gained from rules events on boards (goldGainFromEvents) plus Coin Purse gold; never reduced by spending. */
  goldEarned: number;
  /** Lifetime: seconds of active play. */
  playSecs: number;
  /** Lifetime: rivals the person knocked out. (Run wins are runsWon.) */
  knockouts: number;
  /** Bosses beaten: bit 0 forest, bit 1 desert, bit 2 mountain (a won run on that map). */
  bossesBeaten: number;
  /** Runs won in a row; a lost or abandoned run resets it. */
  winStreak: number;
  /** Earned achievements as hex over ACHIEVEMENT_ORDER (nibble k = ids 4k..4k+3, lowest id in the lowest bit, trailing zeros trimmed). '' = none. */
  earnedAchievements: string;
}

/**
 * The 70 achievement ids in the order of design-docs/ACHIEVEMENTS.md (sections A, B, C). APPEND-ONLY: the earned bitmask in the
 * save is indexed by position, so never reorder, remove or insert in the middle.
 */
export const ACHIEVEMENT_ORDER: readonly string[] = [
  'comeback',
  'odds',
  'deadman',
  'jaws',
  'bribed',
  'overextended',
  'dominator',
  'untouchable',
  'blitz',
  'lastgasp',
  'tycoon',
  'warlord',
  'ironwall',
  'revenge',
  'baron',
  'saved',
  'tugofwar',
  'contested',
  'feud',
  'grudge',
  'foreverwar',
  'nemesis',
  'conqueror',
  'fortress',
  'hattrick',
  'highway',
  'army',
  'luckyrun',
  'rags',
  'bridesmaid',
  'poacher',
  'bidwar',
  'nocompetition',
  'island',
  'stars',
  'collection',
  'block',
  'wire',
  'trophy',
  'cursed',
  'jinxed',
  'landlord',
  'customer',
  'ropes',
  'firstdescent',
  'bossslayer',
  'gorehorn',
  'ssarak',
  'frostbight',
  'threecrowns',
  'monsterchow',
  'doubleswing',
  'castlebuilder',
  'nosafetynet',
  'flawlessrun',
  'pacifist',
  'warlordrun',
  'cleanhands',
  'opendoor',
  'nohiredmuscle',
  'barehands',
  'pennypincher',
  'tollfree',
  'feedingtime',
  'speedrun',
  'gauntletrunner',
  'back5',
  'back10',
  'hot2',
  'hot3',
];

const EARNED_MAX_CHARS = Math.ceil(ACHIEVEMENT_ORDER.length / 4) + 4;

/** True when the achievement id has been earned (false for an unknown id). */
export function hasAchievement(earned: string, id: string): boolean {
  const i = ACHIEVEMENT_ORDER.indexOf(id);
  if (i < 0) return false;
  const nib = parseInt(earned.charAt(i >> 2) || '0', 16);
  return ((Number.isNaN(nib) ? 0 : nib) >> (i & 3) & 1) === 1;
}

/** The earned text with the id's bit set (unchanged for an unknown id or one already set). */
export function withAchievement(earned: string, id: string): string {
  const i = ACHIEVEMENT_ORDER.indexOf(id);
  if (i < 0 || hasAchievement(earned, id)) return earned;
  const chars = earned.split('');
  while (chars.length <= (i >> 2)) chars.push('0');
  const nib = parseInt(chars[i >> 2] as string, 16) | (1 << (i & 3));
  chars[i >> 2] = nib.toString(16);
  return chars.join('');
}

// ---------- Achievement data, evaluators and awards (design-docs/ACHIEVEMENTS.md) ----------

export interface AchievementDef {
  id: string;
  name: string;
  /** Player text (American English, "doublecrossery"). */
  text: string;
  /** Gems paid the first time it is earned. */
  gems: number;
}

/** The 26 achievements that are not in the web game's table (GAME_DATA.achievements holds the other 44), in ACHIEVEMENT_ORDER order. */
export const NEW_ACHIEVEMENTS: readonly AchievementDef[] = [
  { id: 'firstdescent', name: 'First Descent', text: 'Win your first board.', gems: 2 },
  { id: 'bossslayer', name: 'Boss Slayer', text: 'Knock out a boss yourself.', gems: 8 },
  { id: 'gorehorn', name: 'Slayer of Gorehorn', text: 'Win a run on the forest map and defeat Gorehorn.', gems: 15 },
  { id: 'ssarak', name: 'Slayer of Ssarak', text: 'Win a run on the desert map and defeat Ssarak.', gems: 15 },
  { id: 'frostbight', name: 'Slayer of Frostbight', text: 'Win a run on the mountain map and defeat Frostbight.', gems: 15 },
  { id: 'threecrowns', name: 'Three Crowns', text: 'Defeat all three bosses.', gems: 30 },
  { id: 'monsterchow', name: 'Monster Chow', text: 'Get eaten: be knocked out by a toll.', gems: 2 },
  { id: 'doubleswing', name: 'Double Swing', text: 'Swing twice in one turn, forced by a Chain Swing.', gems: 4 },
  { id: 'castlebuilder', name: 'Castle Builder', text: 'Finish owning 3 castles.', gems: 8 },
  { id: 'nosafetynet', name: 'No Safety Net', text: 'Win a run without using the bailout.', gems: 15 },
  { id: 'flawlessrun', name: 'Flawless Run', text: 'Win a run without ever losing a set.', gems: 25 },
  { id: 'pacifist', name: 'Pacifist', text: 'Finish a run without ever attempting a siege.', gems: 20 },
  { id: 'warlordrun', name: 'Total Warlord', text: 'Win a siege on every board of a run.', gems: 25 },
  { id: 'cleanhands', name: 'Clean Hands', text: 'Finish a run without a single doublecrossery.', gems: 20 },
  { id: 'opendoor', name: 'Open Door', text: 'Finish a run without building a castle.', gems: 15 },
  { id: 'nohiredmuscle', name: 'No Hired Muscle', text: 'Finish a run without hiring an ogre.', gems: 15 },
  { id: 'barehands', name: 'Bare Hands', text: 'Win a run with no Gem Store upgrades and no power-ups.', gems: 25 },
  { id: 'pennypincher', name: 'Penny Pincher', text: 'Win a run without buying anything at a shop stop.', gems: 15 },
  { id: 'tollfree', name: 'Toll Free', text: 'Finish a run without ever paying a toll.', gems: 20 },
  { id: 'feedingtime', name: 'Feeding Time', text: 'Knock out every rival in a run with your own tolls.', gems: 30 },
  { id: 'speedrun', name: 'Speed Run', text: 'Win a run in 30 minutes or less.', gems: 25 },
  { id: 'gauntletrunner', name: 'Gauntlet Runner', text: 'Win a run through the Gauntlet.', gems: 20 },
  { id: 'back5', name: 'Back for More', text: 'Play 5 runs.', gems: 4 },
  { id: 'back10', name: 'Back for More II', text: 'Play 10 runs.', gems: 8 },
  { id: 'hot2', name: 'Hot Streak', text: 'Win 2 runs in a row.', gems: 10 },
  { id: 'hot3', name: 'Hot Streak II', text: 'Win 3 runs in a row.', gems: 20 },
];

/** Gems paid the first time each of the 44 web achievements is earned (design-docs/ACHIEVEMENTS.md section A). */
const WEB_ACHIEVEMENT_GEMS: Readonly<Record<string, number>> = {
  comeback: 8, odds: 12, deadman: 12, jaws: 4, bribed: 4, overextended: 4, dominator: 8, untouchable: 8, blitz: 4, lastgasp: 4,
  tycoon: 4, warlord: 4, ironwall: 4, revenge: 2, baron: 4, saved: 2, tugofwar: 4, contested: 4, feud: 4, grudge: 8,
  foreverwar: 8, nemesis: 8, conqueror: 8, fortress: 4, hattrick: 8, highway: 4, army: 4, luckyrun: 4, rags: 4, bridesmaid: 4,
  poacher: 4, bidwar: 4, nocompetition: 4, island: 8, stars: 4, collection: 4, block: 8, wire: 4, trophy: 2, cursed: 4,
  jinxed: 4, landlord: 4, customer: 4, ropes: 2,
};

/** Gems for every one of the 70 achievements. */
export const ACHIEVEMENT_GEMS: Readonly<Record<string, number>> = (() => {
  const o: Record<string, number> = { ...WEB_ACHIEVEMENT_GEMS };
  for (const a of NEW_ACHIEVEMENTS) o[a.id] = a.gems;
  return o;
})();

/** Name, player text and gems of an achievement id; null for an unknown id. */
export function achievementDef(id: string): AchievementDef | null {
  const n = NEW_ACHIEVEMENTS.find((a) => a.id === id);
  if (n !== undefined) return n;
  const w = GAME_DATA.achievements.find((a) => a.id === id);
  if (w === undefined) return null;
  return { id, name: w.name, text: w.description, gems: ACHIEVEMENT_GEMS[id] ?? GEM_REWARDS.achievement };
}

/** Per-round win chances as saved with a mid-board snapshot: one row per sample, [round, percent for seat 0, 1, ...] (whole percents). */
export type WinChanceCompact = number[][];

/** The compact rows for a sample list (chances 0..1 rounded to whole percents). */
export function compactWinChance(h: readonly WinChanceSample[]): WinChanceCompact {
  return h.map((s) => [s.round, ...s.chances.map((c) => Math.max(0, Math.min(100, Math.round(c * 100))))]);
}

/** The samples for compact rows (chances back in 0..1). */
export function expandWinChance(w: readonly (readonly number[])[]): WinChanceHistory {
  return w.map((r) => ({ round: r[0] as number, chances: r.slice(1).map((n) => n / 100) }));
}

/** One column of the end-panel "Who was favored" chart: the round it shows (label '' when the axis skips it) and the stacked bar heights. */
export interface WinChartColumn {
  round: number;
  label: string;
  /** Cumulative heights, 0..plotH, one per seat slot (4): seat k's value is the top of seat k's segment, so the last present seat reaches plotH. */
  tops: number[];
}

export interface WinChartData {
  columns: WinChartColumn[];
  /** Pixel width of each column (the strip is centered). */
  colW: number;
  /** The last sample's chance per seat slot (4), 0..1. */
  last: number[];
}

/** The chart data for a history: at most `maxCols` columns (an even resample that always keeps the first and last sample), a stacked 100% bar per column, first / middle / last round labels. Pure; an empty history gives no columns. */
export function buildWinChart(history: readonly WinChanceSample[], seats: number, maxCols: number = 12, plotH: number = 200, plotW: number = 700, maxColW: number = 100): WinChartData {
  const n = history.length;
  const last = [0, 0, 0, 0];
  if (n === 0) return { columns: [], colW: maxColW, last };
  const m = Math.min(n, Math.max(1, maxCols));
  const picked: WinChanceSample[] = [];
  for (let k = 0; k < m; k++) picked.push(history[m === 1 ? n - 1 : Math.round((k * (n - 1)) / (m - 1))]!);
  const labelAt = new Set<number>([0, Math.floor((m - 1) / 2), m - 1]);
  const columns: WinChartColumn[] = picked.map((s, k) => {
    const shares = [0, 1, 2, 3].map((i) => (i < seats ? Math.max(0, s.chances[i] ?? 0) : 0));
    const total = shares[0]! + shares[1]! + shares[2]! + shares[3]!;
    const tops: number[] = [];
    let run = 0;
    for (let i = 0; i < 4; i++) {
      run += total > 0 ? shares[i]! / total : 0;
      tops.push(i < seats && total > 0 ? Math.min(plotH, Math.round(run * plotH)) : 0);
    }
    return { round: s.round, label: labelAt.has(k) ? String(s.round) : '', tops };
  });
  const lastSample = history[n - 1]!;
  for (let i = 0; i < 4; i++) last[i] = i < seats ? Math.max(0, Math.min(1, lastSample.chances[i] ?? 0)) : 0;
  return { columns, colW: Math.min(maxColW, Math.floor(plotW / m)), last };
}

/** Facts about a match that the final state does not hold. */
export interface MatchAchievementFacts {
  humanSeat: Seat;
  /** Per-round win chances for the WHOLE match (see winChanceUsable), or null when no complete history exists: the five tracker achievements are then skipped. */
  history: WinChanceHistory | null;
  /** The person made two swings in one turn (Chain Swing) at some point. */
  doubleSwing: boolean;
  /** The board belongs to a dungeon run (First Descent counts only those). */
  runBoard: boolean;
  /** The scripted lesson board: only First Descent can be earned on it. */
  lessonBoard: boolean;
}

/** True when the history is complete enough to judge the tracker achievements: rounds 1, 2, 3... with no gap, reaching at least the round before the last. */
export function winChanceUsable(h: WinChanceHistory | null, game: GameState): boolean {
  if (h === null || h.length < 2) return false;
  for (let i = 0; i < h.length; i++) if (h[i]!.round !== i + 1) return false;
  return h[h.length - 1]!.round >= game.round - 1;
}

/**
 * Ids of the achievements the person on `facts.humanSeat` earned in this match, in ACHIEVEMENT_ORDER order (web conditions ported from
 * the web achievements.ts, plus Boss Slayer, Monster Chow, Double Swing, Castle Builder, First Descent). Needs a finished game, or a person
 * who is already knocked out. Tracker achievements (comeback, odds, deadman, jaws, dominator) need a usable history and are skipped without one.
 * Never returns Learned the Ropes (the tutorial awards it) or any run feat.
 */
export function evaluateMatchAchievements(G: GameState, facts: MatchAchievementFacts): string[] {
  const seat = facts.humanSeat;
  const me = G.players[seat];
  if (me === undefined || me.isAi) return [];
  if (G.step !== 'over' && !me.out) return [];
  const S = G.stats;
  const won = G.winner === seat;
  const got = new Set<string>();
  if (won && facts.runBoard) got.add('firstdescent');
  if (facts.lessonBoard) return ACHIEVEMENT_ORDER.filter((id) => got.has(id));
  const O = winChanceUsable(facts.history, G) ? (facts.history as WinChanceHistory) : [];
  const pOf = (o: WinChanceSample): number => o.chances[seat] ?? 0;
  const log = S.siegeLog;

  /* win-chance trackers */
  if (won && O.length > 1 && Math.min(...O.map(pOf)) < 0.2) got.add('comeback');
  if (won && O.length > 1 && Math.min(...O.map(pOf)) <= 0.05 && (S.minCash[seat] ?? Infinity) <= 2) got.add('odds');
  if (won) {
    let run = 0;
    let best = 0;
    for (const o of O) {
      run = pOf(o) <= 0.02 ? run + 1 : 0;
      best = Math.max(best, run);
    }
    if (best >= 2) got.add('deadman');
  }
  if (!won && G.winner !== null && O.length > 0 && Math.max(...O.map(pOf)) >= 0.95) got.add('jaws');
  if (won) {
    const late = O.filter((o) => o.round >= 5);
    if (late.length >= 3 && late.every((o) => pOf(o) >= Math.max(...o.chances))) got.add('dominator');
  }

  /* knockouts */
  const ko = me.ko;
  if (ko && !ko.inBribe && ko.postTurns === 0 && S.openWon.some((x) => x.who === seat)) got.add('overextended');
  if (ko && ko.inBribe) got.add('bribed');
  if (ko && ko.cause === 'toll') got.add('monsterchow');
  if (G.players.filter((q) => q.ko && q.ko.creditor === seat).length >= 3) got.add('hattrick');
  if (G.bossChamber !== undefined) {
    const boss = G.players[G.bossChamber.seat];
    if (boss !== undefined && boss.ko !== undefined && boss.ko.creditor === seat) got.add('bossslayer');
  }

  /* wins */
  if (won && !log.some((e) => e.def === seat && e.captured) && !S.dxLost[seat]) got.add('untouchable');
  if (won && G.endReason === 'knockout' && G.round <= 12) got.add('blitz');
  if (won && G.endReason === 'knockout' && me.coins <= 3) got.add('lastgasp');
  if (won && Object.values(G.owners).filter((o) => o === seat).length >= 5) got.add('tycoon');
  const settled = S.settleTurn !== null;
  if (won && settled && !S.openWon.some((x) => x.who === seat)) got.add('rags');

  /* sieges */
  const attacksWon = log.filter((e) => e.att === seat && e.win).length;
  const heldOff = log.filter((e) => e.def === seat && !e.win).length;
  const revenges = log.filter((e) => e.att === seat && e.revenge).length;
  if (attacksWon >= 3) got.add('warlord');
  if (heldOff >= 3) got.add('ironwall');
  if (revenges >= 1) got.add('revenge');
  if (revenges >= 2) got.add('feud');
  if (revenges >= 3) got.add('grudge');
  if (attacksWon >= 5) got.add('conqueror');
  if (heldOff >= 4) got.add('fortress');
  const bySet: Record<string, Seat[]> = {};
  for (const e of log) if (e.captured) (bySet[e.to] ??= []).push(e.att);
  const chains = Object.entries(bySet);
  if (chains.some(([, a]) => a.filter((x) => x === seat).length >= 2)) got.add('tugofwar');
  if (chains.some(([g, a]) => a.length >= 3 && a[a.length - 1] === seat && G.owners[g] === seat)) got.add('contested');
  if (chains.some(([g, a]) => a.length >= 5 && a[a.length - 1] === seat && G.owners[g] === seat)) got.add('foreverwar');
  if (chains.some(([, a]) => a.filter((x) => x === seat).length >= 5)) got.add('nemesis');

  /* bribe phase */
  const wonSets = S.openWon.filter((x) => x.who === seat).map((x) => x.set);
  if (wonSets.length >= 3) got.add('baron');
  {
    const bl = S.bribeLog;
    const mine = new Set(bl.filter((b) => b.who === seat).map((b) => b.set));
    if (settled && mine.size >= 3 && wonSets.length === 0) got.add('bridesmaid');
    const lastBid = (g: string) => bl.filter((b) => b.set === g).pop();
    if (wonSets.length >= 2 && wonSets.every((g) => { const b = lastBid(g); return !!b && b.who === seat && b.prev !== null && b.prev !== seat; })) got.add('poacher');
    if (wonSets.some((g) => bl.filter((b) => b.set === g).length >= 3)) got.add('bidwar');
    if (wonSets.filter((g) => bl.filter((b) => b.set === g).every((b) => b.who === seat)).length >= 3) got.add('nocompetition');
    if (wonSets.some((g) => G.owners[g] === seat && !S.touched[g] && !log.some((e) => e.to === g && e.captured) && !S.dxSetLost[g])) got.add('island');
  }

  /* counters */
  if (S.dxSave[seat]) got.add('saved');
  if ((S.tollHits[seat] ?? 0) >= 15) got.add('highway');
  if ((S.builds[seat] ?? 0) >= 5) got.add('army');
  if ((S.luckyHits[seat] ?? 0) >= 3) got.add('luckyrun');
  if ((S.toughHits[seat] ?? 0) >= 3) got.add('jinxed');
  if ((S.dxLost[seat] ?? 0) + (S.dxSave[seat] ?? 0) >= 2) got.add('cursed');
  const top = (m: Record<Seat, number>): boolean => {
    const mineN = m[seat] ?? 0;
    return mineN >= 15 && G.players.every((q) => q.seat === seat || (m[q.seat] ?? 0) < mineN);
  };
  if (top(S.tollGot)) got.add('landlord');
  if (top(S.tollPaid)) got.add('customer');
  if (facts.doubleSwing) got.add('doubleswing');

  /* final holdings */
  {
    const owned = Object.keys(G.owners).filter((g) => G.owners[g] === seat);
    if (['s1', 's2'].every((g) => G.owners[g] === seat)) got.add('stars');
    const sizeOf = (g: string): number => GAME_DATA.sets[g]?.size ?? 0;
    if ([1, 2, 3].every((n) => owned.some((g) => sizeOf(g) === n))) got.add('collection');
    const seen = new Set<string>();
    for (const g of owned) {
      if (seen.has(g)) continue;
      let n = 0;
      const stack = [g];
      seen.add(g);
      while (stack.length > 0) {
        const x = stack.pop() as string;
        n++;
        for (const h of adjacentSets(G.spaces, x)) {
          if (G.owners[h] === seat && !seen.has(h)) {
            seen.add(h);
            stack.push(h);
          }
        }
      }
      if (n >= 4) {
        got.add('block');
        break;
      }
    }
    const castleSets = (G.castles ?? []).filter((t) => {
      const g = G.spaces[t]?.g;
      return g !== undefined && G.owners[g] === seat;
    });
    if (castleSets.length >= 3) got.add('castlebuilder');
  }

  /* round limit */
  if (G.endReason === 'rounds') {
    const alive = G.players.filter((q) => !q.out);
    if (won) got.add('wire');
    if (!me.out && alive.length >= 2 && alive.every((q) => q.seat === seat || netWorth(G, q.seat) > netWorth(G, seat))) got.add('trophy');
  }

  return ACHIEVEMENT_ORDER.filter((id) => got.has(id));
}

/**
 * Ids of the run feats earned when a run ends, in ACHIEVEMENT_ORDER order. `run` is the finished run (won or lost), `profile` the profile AFTER
 * profileAfterRun for it (so runsStarted, winStreak and bossesBeaten already include this run). The first run (lessonRun) cannot earn
 * Pacifist, Clean Hands, Open Door or No Hired Muscle. Returns [] for a run still playing.
 */
export function evaluateRunAchievements(run: RunState, profile: Profile): string[] {
  if (run.status === 'playing') return [];
  const won = run.status === 'won';
  const got = new Set<string>();
  if (won) {
    if (run.mapId === 'forest') got.add('gorehorn');
    if (run.mapId === 'desert') got.add('ssarak');
    if (run.mapId === 'mountain') got.add('frostbight');
    if (!run.bailoutUsed) got.add('nosafetynet');
    if (run.flawless) got.add('flawlessrun');
    if (!run.lessonRun) {
      if (run.siegesTried === 0) got.add('pacifist');
      if (run.dxHits === 0) got.add('cleanhands');
      if (run.castles === 0) got.add('opendoor');
      if (run.ogres === 0) got.add('nohiredmuscle');
    }
    if (run.boardIndex > 0 && run.siegeWinBoards >= run.boardIndex) got.add('warlordrun');
    const bought = run.history.filter((h) => h.type === 'buy');
    if (run.ownedItemIds.length === 0 && !bought.some((h) => h.ref !== undefined && h.ref !== COIN_PURSE.id)) got.add('barehands');
    if (bought.length === 0) got.add('pennypincher');
    if (run.tollsPaid === 0) got.add('tollfree');
    if (run.feedAll) got.add('feedingtime');
    if (run.playSecs <= SPEED_RUN_SECS) got.add('speedrun');
    if (run.visited.includes('gauntlet')) got.add('gauntletrunner');
  }
  if (profile.bossesBeaten === 7) got.add('threecrowns');
  if (profile.runsStarted >= 5) got.add('back5');
  if (profile.runsStarted >= 10) got.add('back10');
  if (profile.winStreak >= 2) got.add('hot2');
  if (profile.winStreak >= 3) got.add('hot3');
  return ACHIEVEMENT_ORDER.filter((id) => got.has(id));
}

/** Speed Run: a run won with at most this many seconds of active play. */
export const SPEED_RUN_SECS = 1800;

export interface AchievementAward {
  id: string;
  name: string;
  gems: number;
}

/**
 * Sets the bit for every id not yet earned and adds that achievement's gems to the profile, only the first time. Unknown ids and ids already
 * earned (or repeated in `ids`) change nothing. Pure; `gems` is the total added.
 */
export function awardAchievements(profile: Profile, ids: readonly string[]): { profile: Profile; newlyEarned: AchievementAward[]; gems: number } {
  let earned = profile.earnedAchievements;
  const newlyEarned: AchievementAward[] = [];
  let gems = 0;
  for (const id of ids) {
    const def = achievementDef(id);
    if (def === null || hasAchievement(earned, id)) continue;
    earned = withAchievement(earned, id);
    newlyEarned.push({ id, name: def.name, gems: def.gems });
    gems += def.gems;
  }
  if (newlyEarned.length === 0) return { profile, newlyEarned, gems: 0 };
  return { profile: { ...profile, earnedAchievements: earned, gems: Math.min(1e9, profile.gems + gems) }, newlyEarned, gems };
}

/** A match in progress: the engine state plus the controller state needed to continue it exactly. */
export interface MatchSnapshot {
  /** Engine seat of the person. */
  h: Seat;
  /** Bot rng states per engine seat. */
  b: number[];
  /** Controller step counter. */
  s: number;
  /** The whole engine state (config, board, players, rng, stats). */
  g: GameState;
  /** Per-board accumulators the HUD keeps in memory: [gold gained, castles built, ogres bought] by the person this board. Absent (old saves) = zeros. */
  a?: [number, number, number];
  /** Win-chance history of the board so far (WinChanceCompact rows [round, percent per seat...]). Absent (old saves, or tracking lost) = no complete history, so the tracker achievements are skipped; [] = tracking on, nothing sampled yet. */
  w?: number[][];
}

/** Union of two earned-achievement hex masks (nibble-wise OR); tolerates different lengths and empty text. Trailing zeros are trimmed. */
export function mergeAchievements(a: string, b: string): string {
  const n = Math.max(a.length, b.length);
  let out = '';
  for (let i = 0; i < n; i++) {
    const x = i < a.length ? parseInt(a[i]!, 16) : 0;
    const y = i < b.length ? parseInt(b[i]!, 16) : 0;
    out += ((Number.isNaN(x) ? 0 : x) | (Number.isNaN(y) ? 0 : y)).toString(16);
  }
  return out.replace(/0+$/, '');
}

export interface SaveData {
  v: 2;
  profile: Profile;
  /** The run in progress (between boards or mid-match), or null. */
  run: RunState | null;
  /** Snapshot of the match being played, or null (then resume at the start of the run's current board). */
  match: MatchSnapshot | null;
}

export type DecodeResult =
  | { ok: true; data: SaveData; notes: string[] }
  | { ok: false; reason: string };

export function defaultProfile(): Profile {
  return { gems: 0, ownedItemIds: [], ownedPawnSkinIds: [], pawnSkinId: 'basic', lessonDone: false, runsStarted: 0, runsWon: 0, settledRun: '', goldEarned: 0, playSecs: 0, knockouts: 0, bossesBeaten: 0, winStreak: 0, earnedAchievements: '' };
}

export function defaultSave(): SaveData {
  return { v: 2, profile: defaultProfile(), run: null, match: null };
}

/** Plain-JSON snapshot of a match (pending events are not part of it, so it throws while any are queued). */
export function snapshotMatch(match: Match): MatchSnapshot {
  if (match.pending.length > 0) throw new Error('snapshotMatch: drain events first');
  const m = saveMatch(match);
  return { h: m.humanSeat, b: m.botRng.slice(), s: m.step, g: JSON.parse(JSON.stringify(m.snapshot.state)) as GameState };
}

/** Rebuilds a Match that continues exactly like the snapshotted one (scripted lesson dice included). */
export function restoreMatch(snap: MatchSnapshot, skills?: Record<string, RivalSkill>): Match {
  return loadMatch({
    formatVersion: 1,
    snapshot: { formatVersion: 1, state: JSON.parse(JSON.stringify(snap.g)) as GameState },
    humanSeat: snap.h,
    botRng: snap.b.slice(),
    step: snap.s,
    pending: [],
    ...(skills !== undefined ? { skills: { ...skills } } : {}),
  });
}

const PHASE_CODE: Record<RunPhase, string> = { match: 'm', choose: 'c', stop: 's', done: 'd' };
const STATUS_CODE: Record<RunStatus, string> = { playing: 'p', won: 'w', lost: 'l' };
const HIST_CODE: Record<RunHistoryEntry['type'], string> = { match: 'm', stop: 's', buy: 'b', take: 't', leave: 'l' };

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function encodeHistory(h: RunHistoryEntry): string {
  const head = HIST_CODE[h.type] + String(h.boardIndex);
  if (h.type === 'match') return head + (h.won === undefined ? '' : h.won ? 'w' : 'l');
  return h.ref === undefined ? head : `${head}:${h.ref}`;
}

function encodeRun(r: RunState): unknown[] {
  if (r.boardIndex !== r.visited.length) throw new Error('encodeSave: the run path does not fit its board index');
  return [
    r.seed, r.mapId, r.visited, PHASE_CODE[r.position.phase], r.position.phase === 'stop' ? r.position.nodeId : '', r.position.picks,
    r.gold, r.gems, r.ownedPowerUpIds, r.ownedItemIds, r.pawnSkinId, r.bailoutUsed ? 1 : 0, STATUS_CODE[r.status], r.history.map(encodeHistory), r.ownedPawnSkinIds, r.runNo, r.gemsEarned, r.favors, r.favorsEarned,
    [r.siegesTried, r.siegeWinBoards, r.dxHits, r.castles, r.ogres, r.tollsPaid, r.feedAll ? 1 : 0, r.flawless ? 1 : 0, r.lessonRun ? 1 : 0, Math.floor(r.playSecs), r.achGems],
  ];
}

function encodeText(data: SaveData, withMatch: boolean, dropped: boolean): string {
  const p = data.profile;
  const o: Record<string, unknown> = {
    v: SAVE_VERSION,
    p: [p.gems, p.ownedItemIds, p.ownedPawnSkinIds, p.pawnSkinId, p.lessonDone ? 1 : 0, p.runsStarted, p.runsWon, p.settledRun, [p.goldEarned, p.playSecs, p.knockouts, p.bossesBeaten, p.winStreak, p.earnedAchievements]],
  };
  if (data.run) o.r = encodeRun(data.run);
  // 5th part: the board accumulators [gold, castles, ogres]. When the snapshot is dropped for size they restart at 0 for that board.
  // 6th part: the win-chance history rows (needs the 5th, which then defaults to zeros)
  if (withMatch && data.match) {
    const m = data.match;
    o.m = m.w ? [m.h, m.b, m.s, m.g, m.a ?? [0, 0, 0], m.w] : m.a ? [m.h, m.b, m.s, m.g, m.a] : [m.h, m.b, m.s, m.g];
  }
  if (dropped) o.d = 1;
  return JSON.stringify(o);
}

const CHECKSUM_CHARS = 8;

/** FNV-1a 32-bit hash of the text's UTF-16 code units, as 8 lowercase hex characters. */
function checksumOf(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(CHECKSUM_CHARS, '0');
}

function withChecksum(json: string): string {
  return json + checksumOf(json);
}

/**
 * Compact text of the save, at most SAVE_MAX_CHARS. When the match snapshot would not fit it is left out and the text
 * carries a "resume at the start of the board" flag; throws a clear Error when even that does not fit.
 */
export function encodeSave(data: SaveData): string {
  if (data.v !== SAVE_VERSION) throw new Error(`encodeSave: unsupported version ${String(data.v)}`);
  if (data.match && !data.run) throw new Error('encodeSave: a match snapshot needs the run it belongs to');
  let text = withChecksum(encodeText(data, true, false));
  if (text.length > SAVE_MAX_CHARS && data.match) text = withChecksum(encodeText(data, false, true));
  if (text.length > SAVE_MAX_CHARS) throw new Error(`encodeSave: the save is ${text.length} characters, over the ${SAVE_MAX_CHARS} limit`);
  return text;
}

// ---------- decode ----------

function bad(reason: string): never {
  throw new Error(reason);
}

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

function arrOf(x: unknown, len: number, what: string): unknown[] {
  if (!Array.isArray(x) || x.length !== len) bad(`${what}: expected an array of ${len}`);
  return x;
}

function numIn(x: unknown, min: number, max: number, what: string, integer = true): number {
  if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > max || (integer && !Number.isInteger(x))) bad(`${what}: ${String(x)} is not ${integer ? 'an integer' : 'a number'} in ${min}..${max}`);
  return x;
}

function flag(x: unknown, what: string): boolean {
  if (x !== 0 && x !== 1) bad(`${what}: expected 0 or 1`);
  return x === 1;
}

function strOf(x: unknown, what: string): string {
  if (typeof x !== 'string' || x.length > 64) bad(`${what}: expected a short string`);
  return x;
}

function strList(x: unknown, what: string): string[] {
  if (!Array.isArray(x) || x.length > 64) bad(`${what}: expected a short list`);
  return x.map((e, i) => strOf(e, `${what}[${i}]`));
}

/** Most win-chance rows a saved snapshot may hold. */
const WIN_HISTORY_MAX_ROWS = 60;
const GOLD_MAX = 1e9;
const GEMS_MAX = 1e9;
const FAVORS_MAX = 1e9;
const COUNT_MAX = 1e9;

function keepKnown(ids: string[], known: ReadonlySet<string>): string[] {
  const out: string[] = [];
  for (const id of ids) if (known.has(id) && !out.includes(id)) out.push(id);
  return out;
}

function earnedOf(x: unknown): string {
  if (typeof x !== 'string' || x.length > EARNED_MAX_CHARS || !/^[0-9a-f]*$/.test(x)) bad('profile.earnedAchievements: expected short hex text');
  return x;
}

function decodeProfile(x: unknown): Profile {
  if (Array.isArray(x) && x.length === 8) x = [...x, 0]; // older saves lack the lifetime stats
  const a = arrOf(x, 9, 'profile');
  const life = a[8] === 0 ? [0, 0, 0, 0, 0, ''] : arrOf(a[8], 6, 'profile.life');
  const rawItems = strList(a[1], 'profile.items');
  const items = clampItemIds(rawItems);
  const skins = keepKnown(strList(a[2], 'profile.skins'), new Set(PAWN_SKINS.map((i) => i.id)));
  const skin = strOf(a[3], 'profile.pawnSkinId');
  return {
    gems: numIn(a[0], 0, GEMS_MAX, 'profile.gems'),
    ownedItemIds: items,
    ownedPawnSkinIds: skins,
    pawnSkinId: skin === 'basic' || skins.includes(skin) ? skin : 'basic',
    lessonDone: flag(a[4], 'profile.lessonDone'),
    runsStarted: numIn(a[5], 0, COUNT_MAX, 'profile.runsStarted'),
    runsWon: numIn(a[6], 0, COUNT_MAX, 'profile.runsWon'),
    settledRun: strOf(a[7], 'profile.settledRun'),
    goldEarned: numIn(life[0], 0, COUNT_MAX, 'profile.goldEarned'),
    playSecs: numIn(life[1], 0, COUNT_MAX, 'profile.playSecs'),
    knockouts: numIn(life[2], 0, COUNT_MAX, 'profile.knockouts'),
    bossesBeaten: numIn(life[3], 0, 7, 'profile.bossesBeaten'),
    winStreak: numIn(life[4], 0, COUNT_MAX, 'profile.winStreak'),
    earnedAchievements: earnedOf(life[5]),
  };
}

/** Retired item ids found in a raw item list (profile or run), each once. */
function retiredIn(list: unknown, out: Set<string>): void {
  if (!Array.isArray(list)) return;
  for (const id of list) if (typeof id === 'string' && RETIRED_ITEM_PRICES[id] !== undefined) out.add(id);
}

const HIST_TYPE: Record<string, RunHistoryEntry['type']> = { m: 'match', s: 'stop', b: 'buy', t: 'take', l: 'leave' };
const PHASE_BY_CODE: Record<string, RunPhase> = { m: 'match', c: 'choose', s: 'stop', d: 'done' };
const STATUS_BY_CODE: Record<string, RunStatus> = { p: 'playing', w: 'won', l: 'lost' };

/** Thrown inside decodeRun for a run that cannot be kept but should not sink the profile. */
class DropRun extends Error {}

function drop(reason: string): never {
  throw new DropRun(reason);
}

function decodeRun(x: unknown): RunState {
  if (Array.isArray(x) && x.length >= 16 && x.length <= 19) x = [...x, ...new Array<number>(20 - x.length).fill(0)]; // older saves lack gemsEarned, favors, favorsEarned, the counters
  const a = arrOf(x, 20, 'run');
  const c0 = a[19] === 0 ? [0, 0, 0, 0, 0, 0, 1, 1, 0, 0] : Array.isArray(a[19]) && a[19].length === 10 ? [...a[19], 0] : a[19]; // 10 counters in older saves: achGems is 0
  const c = a[19] === 0 ? [...c0 as unknown[], 0] : arrOf(c0, 11, 'run.counters'); // no counters saved: zeros, the two 'still true' flags true
  const seed = numIn(a[0], 0, 4294967295, 'run.seed');
  const mapId = strOf(a[1], 'run.mapId');
  const visited = strList(a[2], 'run.visited');
  const phase = PHASE_BY_CODE[strOf(a[3], 'run.phase')];
  const nodeStr = strOf(a[4], 'run.nodeId');
  const picks = numIn(a[5], 0, 1, 'run.picks'); // old saves counted one free pick at a power-up stop
  const gold = numIn(a[6], 0, GOLD_MAX, 'run.gold', false);
  const gems = numIn(a[7], 0, GEMS_MAX, 'run.gems');
  const rawPowerUps = strList(a[8], 'run.powerUps');
  const items = clampItemIds(strList(a[9], 'run.items'));
  const knownSkins = new Set<string>(PAWN_SKINS.map((i) => i.id));
  const rawPawn = strOf(a[10], 'run.pawnSkinId');
  const bailoutUsed = flag(a[11], 'run.bailoutUsed');
  const status = STATUS_BY_CODE[strOf(a[12], 'run.status')];
  if (!phase) bad('run.phase: unknown code');
  if (!status) bad('run.status: unknown code');
  if (!Array.isArray(a[13]) || a[13].length > 200) bad('run.history: expected a list');
  const tokens = a[13].map((t, i) => strOf(t, `run.history[${i}]`));
  const skins = keepKnown(strList(a[14], 'run.pawnSkins'), knownSkins);
  const pawn = knownSkins.has(rawPawn) ? rawPawn : 'basic';
  const runNo = numIn(a[15], 0, COUNT_MAX, 'run.runNo');
  const gemsEarned = numIn(a[16], 0, GEMS_MAX, 'run.gemsEarned');
  const favors = numIn(a[17], 0, FAVORS_MAX, 'run.favors');
  const favorsEarned = numIn(a[18], 0, FAVORS_MAX, 'run.favorsEarned');
  const counters = {
    siegesTried: numIn(c[0], 0, COUNT_MAX, 'run.siegesTried'),
    siegeWinBoards: numIn(c[1], 0, COUNT_MAX, 'run.siegeWinBoards'),
    dxHits: numIn(c[2], 0, COUNT_MAX, 'run.dxHits'),
    castles: numIn(c[3], 0, COUNT_MAX, 'run.castles'),
    ogres: numIn(c[4], 0, COUNT_MAX, 'run.ogres'),
    tollsPaid: numIn(c[5], 0, COUNT_MAX, 'run.tollsPaid'),
    feedAll: flag(c[6], 'run.feedAll'),
    flawless: flag(c[7], 'run.flawless'),
    lessonRun: flag(c[8], 'run.lessonRun'),
    playSecs: numIn(c[9], 0, PLAY_SECS_MAX, 'run.playSecs'),
    achGems: numIn(c[10], 0, GEMS_MAX, 'run.achGems'),
  };

  if (!(BRANCH_MAP_IDS as readonly string[]).includes(mapId)) drop(`unknown map ${mapId}`);
  const map = generateBranchMap(mapId as BranchMapId, seed);
  const boardIndex = visited.length;
  if (boardIndex < 1 || boardIndex > RUN_BOARD_COUNT) bad(`run.visited: ${boardIndex} boards is not in 1..${RUN_BOARD_COUNT}`);
  let at: BranchNode | undefined = map.nodes.find((n) => n.id === visited[0]);
  if (!at || at.id !== map.startId) drop('the path does not start at the start node');
  for (let i = 1; i < visited.length; i++) {
    if (!at.links.includes(visited[i])) drop(`the path does not fit the map at ${visited[i]}`);
    at = map.nodes.find((n) => n.id === visited[i])!;
  }
  const last: BranchNode = at;
  const known = new Set<string>([COIN_PURSE.id, ...POWER_UPS.map((i) => i.id), ...PERMANENT_ITEMS.map((i) => i.id), ...PAWN_SKINS.map((i) => i.id)]);
  const nodeIds = new Set<string>(STOP_AFTER_BOARDS.map((b) => `s${b}`));

  // a power-up that no longer exists (fat-purse was retired) is dropped quietly; an id that was never a power-up still drops the run
  const powerUps = rawPowerUps.filter((id) => id !== 'fat-purse');
  for (const id of powerUps) if (!POWER_UPS.some((i) => i.id === id)) drop(`unknown power-up ${id}`);
  if (!PAWN_SKINS.some((i) => i.id === pawn)) drop(`unknown pawn skin ${pawn}`);
  for (const id of skins) if (!PAWN_SKINS.some((i) => i.id === id)) drop(`unknown pawn skin ${id}`);
  if (!skins.includes(pawn) || new Set(skins).size !== skins.length) drop('pawn skins owned do not fit');

  const history: RunHistoryEntry[] = tokens.map((t) => {
    const m = /^([mstbl])([1-9][0-9]?)(?:([wl])|:(.+))?$/.exec(t);
    if (!m) bad(`run.history: bad token ${t}`);
    const type = HIST_TYPE[m[1]];
    const idx = Number(m[2]);
    if (idx < 1 || idx > RUN_BOARD_COUNT) bad(`run.history: board ${idx} out of range`);
    const e: RunHistoryEntry = { type, boardIndex: idx };
    if (type === 'match') {
      if (m[4] !== undefined) bad(`run.history: bad token ${t}`);
      if (m[3] !== undefined) e.won = m[3] === 'w';
    } else {
      if (m[3] !== undefined || m[4] === undefined) bad(`run.history: bad token ${t}`);
      e.ref = m[4];
      if ((type === 'stop' || type === 'leave') && !nodeIds.has(e.ref)) drop(`unknown stop ${e.ref}`);
      if ((type === 'buy' || type === 'take') && !known.has(e.ref) && RETIRED_ITEM_PRICES[e.ref] === undefined && !RETIRED_PAWN_SKIN_IDS.includes(e.ref) && e.ref !== 'minotaur' && e.ref !== 'fat-purse') drop(`unknown item ${e.ref}`);
    }
    return e;
  });

  let nodeId = '';
  if (phase === 'match') {
    if (status !== 'playing') drop('a finished run cannot be in a match');
    nodeId = last.id;
  } else if (phase === 'choose') {
    if (status !== 'playing' || last.links.length === 0) drop('no choice here');
  } else if (phase === 'stop') {
    if (status !== 'playing' || last.boss || stopAfterBoard(seed, boardIndex)?.id !== nodeStr) drop(`no stop ${nodeStr} on board ${boardIndex}`);
    nodeId = nodeStr;
  } else if (status === 'playing') drop('a run in progress cannot be done');
  else if (status === 'won' && !last.boss) drop('a won run must end on the boss');

  return {
    seed, mapId: mapId as BranchMapId, visited, position: { phase, nodeId, picks }, boardIndex, gold, favors, favorsEarned, gems, gemsEarned,
    ownedPowerUpIds: powerUps, ownedItemIds: items, pawnSkinId: pawn, ownedPawnSkinIds: skins, runNo, bailoutUsed, status, history, ...counters,
  };
}

/** Steps a restored COPY a few times (first legal choice for the person, the AI otherwise); throws if the engine chokes. */
function smokePlay(m: Match): void {
  for (let i = 0; i < 8; i++) {
    const a = whoActs(m);
    if (!a) return;
    if (a.human) {
      const opts = legalIntents(m.game, a.seat);
      if (opts.length === 0) bad('match: no legal intent for the person');
      if (!applyHuman(m, opts[0] as unknown as Intent).ok) return;
    } else {
      stepAi(m);
    }
  }
}

function finiteNum(x: unknown): boolean {
  return typeof x === 'number' && Number.isFinite(x);
}

/** An object whose every value passes `ok` (the engine's keyed stat records). */
function recordOf(x: unknown, ok: (v: unknown) => boolean, what: string): void {
  if (!isObj(x)) bad(`${what}: expected an object`);
  for (const k of Object.keys(x)) if (!ok(x[k])) bad(`${what}.${k}: bad value`);
}

function listOf(x: unknown, ok: (v: unknown) => boolean, what: string): void {
  if (!Array.isArray(x)) bad(`${what}: expected a list`);
  for (let i = 0; i < x.length; i++) if (!ok(x[i])) bad(`${what}[${i}]: bad entry`);
}

/** Checks the shape of a saved engine stats block (every field the engine indexes, pushes to or adds to). */
function checkStats(x: unknown, seats: number): void {
  if (!isObj(x)) bad('match.g.stats: not an object');
  const seatOk = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < seats;
  const seatOrNull = (v: unknown): boolean => v === null || seatOk(v);
  const isBool = (v: unknown): boolean => typeof v === 'boolean';
  for (const k of ['reinforcements', 'tributes', 'saves', 'setsLost', 'sieges', 'knockouts']) {
    if (!finiteNum(x[k])) bad(`match.g.stats.${k}: not a number`);
  }
  for (const k of ['toll', 'buys', 'builds', 'luckyHits', 'toughHits', 'dxSave', 'dxLost', 'tollHits', 'tollGot', 'tollPaid', 'postTurns', 'minCash']) {
    recordOf(x[k], finiteNum, `match.g.stats.${k}`);
  }
  recordOf(x.dxSetLost, isBool, 'match.g.stats.dxSetLost');
  recordOf(x.touched, isBool, 'match.g.stats.touched');
  recordOf(x.lost, (v) => isObj(v) && seatOk(v.from) && seatOk(v.by), 'match.g.stats.lost');
  listOf(x.bribeLog, (v) => isObj(v) && seatOk(v.who) && typeof v.set === 'string' && seatOrNull(v.prev) && finiteNum(v.amount), 'match.g.stats.bribeLog');
  listOf(x.siegeLog, (v) => isObj(v) && finiteNum(v.round) && seatOk(v.att) && seatOk(v.def) && typeof v.to === 'string' && isBool(v.win) && isBool(v.captured) && isBool(v.revenge) && finiteNum(v.pWin), 'match.g.stats.siegeLog');
  listOf(x.openWon, (v) => isObj(v) && typeof v.set === 'string' && seatOk(v.who) && finiteNum(v.amount), 'match.g.stats.openWon');
  if (x.settleTurn !== null && !(isObj(x.settleTurn) && finiteNum(x.settleTurn.round) && finiteNum(x.settleTurn.turn))) bad('match.g.stats.settleTurn: bad value');
}

/** Checks the other top-level engine fields the rules dereference without a guard. */
function checkGameShape(g: Record<string, unknown>, seats: number): void {
  if (!isObj(g.owners)) bad('match.g.owners: not an object');
  if (!isObj(g.bribes)) bad('match.g.bribes: not an object');
  if (!isObj(g.captured)) bad('match.g.captured: not an object');
  const tileOk = (v: unknown): boolean => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < (g.spaces as unknown[]).length;
  listOf(g.reinforced, tileOk, 'match.g.reinforced');
  if (g.castles !== undefined) listOf(g.castles, tileOk, 'match.g.castles');
  if (!finiteNum(g.round)) bad('match.g.round: not a number');
  if (typeof g.turn !== 'number' || !Number.isInteger(g.turn) || g.turn < 0 || g.turn >= seats) bad('match.g.turn: not a seat');
  if (typeof g.attacked !== 'boolean') bad('match.g.attacked: not a flag');
  if (typeof g.phase !== 'string' || typeof g.step !== 'string') bad('match.g.phase: not a string');
  if (g.prompt !== null && !isObj(g.prompt)) bad('match.g.prompt: bad value');
  checkStats(g.stats, seats);
}

/** Throws (caught by the caller) for a snapshot that does not fit the run or cannot be resumed. */
function decodeMatch(x: unknown, run: RunState): MatchSnapshot {
  const a = Array.isArray(x) && (x.length === 5 || x.length === 6) ? (x as unknown[]) : arrOf(x, 4, 'match'); // a 5th part holds the board accumulators, a 6th the win-chance history
  const acc = a.length >= 5 ? arrOf(a[4], 3, 'match.a') : [0, 0, 0];
  const g = a[3];
  if (!isObj(g) || !Array.isArray(g.players) || !Array.isArray(g.spaces) || !isObj(g.config) || typeof g.rng !== 'number') bad('match.g: not an engine state');
  const seats = g.players.length;
  if (run.status !== 'playing' || run.position.phase !== 'match') bad('match: the run is not waiting on a match');
  if (seats !== matchSetup(run).players) bad('match: seat count does not fit the board');
  checkGameShape(g, seats);
  const skills = matchSkills(run);
  const h = numIn(a[0], 0, seats - 1, 'match.h');
  if (!Array.isArray(a[1]) || a[1].length !== seats) bad('match.b: one rng state per seat');
  const b = a[1].map((n, i) => numIn(n, 0, 4294967295, `match.b[${i}]`));
  const snap: MatchSnapshot = { h, b, s: numIn(a[2], 0, COUNT_MAX, 'match.s'), g: g as unknown as GameState };
  if (a.length >= 5) snap.a = [numIn(acc[0], 0, GOLD_MAX, 'match.a.gold', false), numIn(acc[1], 0, COUNT_MAX, 'match.a.castles'), numIn(acc[2], 0, COUNT_MAX, 'match.a.ogres')];
  if (a.length === 6) {
    if (!Array.isArray(a[5]) || a[5].length > WIN_HISTORY_MAX_ROWS) bad('match.w: expected a short list');
    snap.w = a[5].map((r, i) => {
      const row = arrOf(r, seats + 1, `match.w[${i}]`);
      return row.map((n, k) => numIn(n, 0, k === 0 ? 999 : 100, `match.w[${i}][${k}]`));
    });
  }
  const m = restoreMatch(snap, skills);
  const acting = whoActs(m);
  if (acting) legalIntents(m.game, acting.seat);
  smokePlay(restoreMatch(snap, skills));
  return snap;
}

/** Parses save text; never throws. See the rules above this section. */
export function decodeSave(text: string): DecodeResult {
  try {
    if (typeof text !== 'string') return { ok: false, reason: 'save text is not a string' };
    if (text.trim() === '') return { ok: true, data: defaultSave(), notes: [] };
    if (text.length > SAVE_MAX_CHARS) return { ok: false, reason: `save text is ${text.length} characters, over ${SAVE_MAX_CHARS}` };
    const json = text.slice(0, -CHECKSUM_CHARS);
    if (text.length <= CHECKSUM_CHARS || checksumOf(json) !== text.slice(-CHECKSUM_CHARS)) return { ok: false, reason: 'checksum' };
    text = json;
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      return { ok: false, reason: 'save text is not valid JSON (truncated?)' };
    }
    if (!isObj(raw)) return { ok: false, reason: 'save text is not an object' };
    if (raw.v !== SAVE_VERSION) return { ok: false, reason: `unsupported save version ${String(raw.v)}` };
    const notes: string[] = [];
    const profile = decodeProfile(raw.p);
    let run: RunState | null = null;
    let match: MatchSnapshot | null = null;
    if (raw.r !== undefined) {
      try {
        run = decodeRun(raw.r);
      } catch (e) {
        if (!(e instanceof DropRun)) throw e;
        notes.push(`run dropped: ${e.message}`);
      }
    }
    if (run && raw.m !== undefined) {
      try {
        match = decodeMatch(raw.m, run);
      } catch (e) {
        notes.push(`match dropped: ${e instanceof Error ? e.message : 'unreadable'}`);
      }
    }
    const retired = new Set<string>();
    if (Array.isArray(raw.p)) retiredIn(raw.p[1], retired);
    if (run && Array.isArray(raw.r)) retiredIn(raw.r[9], retired);
    let refund = 0;
    for (const id of retired) refund += RETIRED_ITEM_PRICES[id] ?? 0;
    if (refund > 0) {
      profile.gems = Math.min(GEMS_MAX, profile.gems + refund);
      if (run) run.gems = Math.min(GEMS_MAX, run.gems + refund);
    }
    if (raw.d === 1 && run) notes.push('match was too large to save; resume at the start of the board');
    return { ok: true, data: { v: 2, profile, run, match }, notes };
  } catch (e) {
    return { ok: false, reason: e instanceof Error ? e.message : 'unreadable save' };
  }
}

// ---------- helpers for the screen layer ----------

function copyProfile(p: Profile): Profile {
  return { ...p, ownedItemIds: [...p.ownedItemIds], ownedPawnSkinIds: [...p.ownedPawnSkinIds] };
}

/** Save data for the run now in play (run null = between runs). The run holds the live gems; the profile is updated by profileAfterRun. */
export function saveFromRun(profile: Profile, run: RunState | null, match: MatchSnapshot | null): SaveData {
  return { v: 2, profile: copyProfile(profile), run: run ? cloneState(run) : null, match: run ? match : null };
}

/**
 * The profile after a run ends (won, lost or abandoned): gems and permanent purchases are carried out of the run, the
 * equipped skin is kept, runsStarted counts every run that reaches here (one more), runsWon counts a won run.
 * Idempotent: the profile remembers the id (`seed:runNo`) of the last run it settled, and settling that run again returns
 * the profile unchanged (the marker is part of the save, so it survives encode/decode).
 */
export function profileAfterRun(profile: Profile, run: RunState): Profile {
  const p = copyProfile(profile);
  const id = `${run.seed}:${run.runNo}`;
  if (p.settledRun === id) return p;
  p.settledRun = id;
  p.gems = run.gems + favorGems(run.favors); // leftover Favors become gems
  p.ownedItemIds = mergeItemIds(p.ownedItemIds, run.ownedItemIds);
  const skins = [...run.ownedPawnSkinIds];
  for (const id of skins) if (id !== 'basic' && !p.ownedPawnSkinIds.includes(id)) p.ownedPawnSkinIds.push(id);
  p.pawnSkinId = run.pawnSkinId;
  p.runsStarted += 1;
  if (run.status === 'won') {
    p.runsWon += 1;
    p.winStreak += 1;
    const bit = BRANCH_MAP_IDS.indexOf(run.mapId);
    if (bit >= 0) p.bossesBeaten |= 1 << bit;
  } else {
    p.winStreak = 0; // a lost or abandoned run
  }
  return p;
}

/** The profile with a finished board's lifetime numbers added: gold gained (goldGainFromEvents plus Coin Purse gold) and rivals knocked out. Pure. */
export function profileAddMatchStats(profile: Profile, add: { goldEarned?: number; knockouts?: number }): Profile {
  const p = copyProfile(profile);
  const g = add.goldEarned ?? 0;
  const k = add.knockouts ?? 0;
  if (Number.isFinite(g) && g > 0) p.goldEarned = Math.min(COUNT_MAX, p.goldEarned + Math.floor(g));
  if (Number.isFinite(k) && k > 0) p.knockouts = Math.min(COUNT_MAX, p.knockouts + Math.floor(k));
  return p;
}

/** The profile with seconds of active play added (clamped). Pure. */
export function profileAddPlaySecs(profile: Profile, secs: number): Profile {
  if (!Number.isFinite(secs) || secs <= 0) return profile;
  return { ...profile, playSecs: Math.min(COUNT_MAX, profile.playSecs + Math.floor(secs)) };
}

/**
 * Gem Store: buys the next level of a permanent item straight from the profile (between runs). Returns the new profile, or null when the
 * item is unknown, already at its max level, or the gems fall short (the caller keeps its profile). Pure; the input is not changed.
 */
export function profileBuyItem(profile: Profile, id: string): Profile | null {
  const level = itemLevel(profile, id);
  if (level >= itemMaxLevel(id)) return null; // unknown id (max 0) or already at the top level
  const price = itemPrice(id, level + 1);
  if (profile.gems < price) return null;
  const p = copyProfile(profile);
  p.gems -= price;
  p.ownedItemIds.push(id);
  return p;
}

/** True when the avatar is behind an achievement the profile has not earned yet (false for an unknown id or one with no lock). Pure. */
export function skinLocked(profile: Profile, skinId: string): boolean {
  const k = PAWN_SKINS.find((x) => x.id === skinId)?.unlockedBy;
  return k !== undefined && !hasAchievement(profile.earnedAchievements, k);
}

/**
 * Gem Store: buys an avatar and equips it, or equips one already owned. Returns the new profile, or null when the avatar is unknown, locked
 * (skinLocked: even with enough gems, even if it is listed as owned), already equipped, or too dear. Pure; the input is not changed.
 */
export function profileBuyPawnSkin(profile: Profile, id: string): Profile | null {
  const sk = PAWN_SKINS.find((x) => x.id === id);
  if (sk === undefined || skinLocked(profile, id)) return null;
  const p = copyProfile(profile);
  if (id === 'basic' || p.ownedPawnSkinIds.includes(id)) {
    if (p.pawnSkinId === id) return null;
    p.pawnSkinId = id;
    return p;
  }
  if (p.gems < sk.price) return null;
  p.gems -= sk.price;
  p.ownedPawnSkinIds.push(id);
  p.pawnSkinId = id;
  return p;
}

/** A new run for this profile: owned items and the equipped skin flow in; the run starts with the profile's gems. */
export function createRunFromProfile(seed: number, profile: Profile): RunState {
  const run = createRun(seed, { ownedItemIds: profile.ownedItemIds, pawnSkinId: profile.pawnSkinId, ownedPawnSkinIds: profile.ownedPawnSkinIds, runNo: profile.runsStarted });
  run.gems = profile.gems;
  return run;
}

// ============================================================================
// Branching run map (the Dungeon Run is played on it; run state is above)
// ============================================================================
/**
 * Six rows bottom to top holding 1, 2, 2, 3, 2, 1 dungeons, plus one gauntlet dungeon reached by a shortcut. Each of the
 * three maps has a FIXED layout (data below); the node CONTENTS (icon, rivals, board size, reward tier) are generated from
 * the run seed. Pure and deterministic: same (mapId, seed) gives a deep-equal map. Every number is a PROPOSAL (owner-decided
 * shape 2026-12-04; tuning values are provisional).
 */

/** Every dungeon is a full 20-space board (owner decision 2026-12-05); the field stays so readers keep compiling. */
export type BranchBoardSize = 'full';
export type BranchRewardTier = 1 | 2 | 3;
export type BranchMapId = 'forest' | 'desert' | 'mountain';

export interface BranchRival {
  /** GAME_DATA.personas key. */
  persona: string;
  skill: RivalSkill;
}

export interface BranchNode {
  id: string;
  /** 1..BRANCH_ROW_SIZES.length; the gauntlet sits at BRANCH_GAUNTLET_ROW (drawn beside that row). */
  row: number;
  /** Ids of the nodes one may enter next (upward). */
  links: string[];
  icon: string;
  rivals: BranchRival[];
  boardSize: BranchBoardSize;
  rewardTier: BranchRewardTier;
  gauntlet: boolean;
  boss: boolean;
}

export interface BranchMap {
  mapId: BranchMapId;
  seed: number;
  startId: string;
  bossId: string;
  gauntletId: string;
  bossIcon: string;
  nodes: BranchNode[];
}

/** Dungeons per row, bottom to top (row 1 is the start, the last row the boss). */
export const BRANCH_ROW_SIZES: readonly number[] = [1, 2, 2, 3, 2, 1];
/** Row the gauntlet is drawn beside (it is reached from row 2 and rejoins at row 5). */
export const BRANCH_GAUNTLET_ROW = 3;
/** Skill points per rival, for difficulty. */
export const BRANCH_SKILL_POINTS: Readonly<Record<RivalSkill, number>> = { weak: 1, average: 2, sharp: 3 };
/** Difficulty at or above which a node pays tier 2 / tier 3 (tier 1 below). Harder never pays less. Difficulty = rival skill points only. */
export const BRANCH_TIER_THRESHOLDS = { tier2: 4, tier3: 6 } as const;
/** Board length per board size: every dungeon is 20 spaces. */
export const BRANCH_BOARD_LEN: Readonly<Record<BranchBoardSize, number>> = { full: 20 };
/** PROVISIONAL: bonus gold = BASE + PER_POINT * difficulty, on top of goldFromMatch. */
export const BRANCH_BONUS_BASE = 2;
/** PROVISIONAL: bonus gold per difficulty point. */
export const BRANCH_BONUS_PER_POINT = 1;
/** Personas that stand for each skill (existing GAME_DATA.personas keys). */
export const BRANCH_SKILL_PERSONAS: Readonly<Record<RivalSkill, readonly string[]>> = {
  weak: ['cautious'],
  average: ['balanced', 'careful'],
  sharp: ['bold', 'warlord'],
};
/** Node icon keys; at least as many as non-boss nodes (11) so no key repeats within a map. */
export const BRANCH_ICON_POOL: readonly string[] = ['cave', 'gate', 'tower', 'crypt', 'mine', 'temple', 'labyrinth', 'dolmen', 'vault', 'ziggurat', 'ruin', 'bastion'];
/** Fixed icon keys: the start node is always the cave, the gauntlet node always the gauntlet (not in the random pool). */
export const BRANCH_START_ICON = 'cave';
export const BRANCH_GAUNTLET_ICON = 'gauntlet';
/** Boss icon per map. */
export const BRANCH_BOSS_ICONS: Readonly<Record<BranchMapId, string>> = { forest: 'boss_horned_throne', desert: 'boss_serpent_tomb', mountain: 'boss_ice_citadel' };

interface BranchProfile { skills: readonly RivalSkill[]; boardSize: BranchBoardSize }
const P = (skills: RivalSkill[]): BranchProfile => ({ skills, boardSize: 'full' });
/** Trait profiles a row may draw from. Difficulty = skill points, distinct within a row so sibling dungeons always pay differently; none exceeds the boss (8). */
export const BRANCH_ROW_PROFILES: Readonly<Record<number, readonly BranchProfile[]>> = {
  2: [P(['weak']), P(['weak', 'weak']), P(['weak', 'average'])],
  3: [P(['weak', 'average']), P(['average', 'average']), P(['weak', 'average', 'average'])],
  4: [P(['average', 'average']), P(['average', 'sharp']), P(['average', 'average', 'average'])],
  5: [P(['average', 'sharp']), P(['sharp', 'sharp'])],
};
/** Fixed nodes. */
export const BRANCH_START_PROFILE: BranchProfile = P(['weak']);
export const BRANCH_BOSS_PROFILE: BranchProfile = P(['sharp', 'sharp', 'average']);
export const BRANCH_GAUNTLET_PROFILE: BranchProfile = P(['sharp', 'sharp', 'sharp']);
/** Personas of the boss's first two rivals (a warlord plus bold backing); the third (average) rival's persona is seeded from the skill pool. Boss: 3 rivals, 4 players. */
export const BRANCH_BOSS_PERSONAS: readonly string[] = ['warlord', 'bold'];

interface BranchLayoutNode { id: string; row: number; links: readonly string[] }
interface BranchLayout { bossIcon: string; nodes: readonly BranchLayoutNode[] }

/** Fixed layouts. Shortcut: a row-2 node links to 'gauntlet', which links to a row-5 node (start, row 2, gauntlet, row 5, boss = 5 boards). */
export const BRANCH_LAYOUTS: Readonly<Record<BranchMapId, BranchLayout>> = {
  forest: {
    bossIcon: BRANCH_BOSS_ICONS.forest,
    nodes: [
      { id: 'n1', row: 1, links: ['n2a', 'n2b'] },
      { id: 'n2a', row: 2, links: ['n3a', 'n3b', 'gauntlet'] },
      { id: 'n2b', row: 2, links: ['n3b'] },
      { id: 'n3a', row: 3, links: ['n4a', 'n4b'] },
      { id: 'n3b', row: 3, links: ['n4b', 'n4c'] },
      { id: 'n4a', row: 4, links: ['n5a'] },
      { id: 'n4b', row: 4, links: ['n5a', 'n5b'] },
      { id: 'n4c', row: 4, links: ['n5b'] },
      { id: 'n5a', row: 5, links: ['n6'] },
      { id: 'n5b', row: 5, links: ['n6'] },
      { id: 'n6', row: 6, links: [] },
      { id: 'gauntlet', row: BRANCH_GAUNTLET_ROW, links: ['n5b'] },
    ],
  },
  desert: {
    bossIcon: BRANCH_BOSS_ICONS.desert,
    nodes: [
      { id: 'n1', row: 1, links: ['n2a', 'n2b'] },
      { id: 'n2a', row: 2, links: ['n3a'] },
      { id: 'n2b', row: 2, links: ['n3a', 'n3b', 'gauntlet'] },
      { id: 'n3a', row: 3, links: ['n4a', 'n4b'] },
      { id: 'n3b', row: 3, links: ['n4b', 'n4c'] },
      { id: 'n4a', row: 4, links: ['n5a'] },
      { id: 'n4b', row: 4, links: ['n5a', 'n5b'] },
      { id: 'n4c', row: 4, links: ['n5b'] },
      { id: 'n5a', row: 5, links: ['n6'] },
      { id: 'n5b', row: 5, links: ['n6'] },
      { id: 'n6', row: 6, links: [] },
      { id: 'gauntlet', row: BRANCH_GAUNTLET_ROW, links: ['n5a'] },
    ],
  },
  mountain: {
    bossIcon: BRANCH_BOSS_ICONS.mountain,
    nodes: [
      { id: 'n1', row: 1, links: ['n2a', 'n2b'] },
      { id: 'n2a', row: 2, links: ['n3a', 'n3b'] },
      { id: 'n2b', row: 2, links: ['n3b', 'gauntlet'] },
      { id: 'n3a', row: 3, links: ['n4a', 'n4b'] },
      { id: 'n3b', row: 3, links: ['n4c'] },
      { id: 'n4a', row: 4, links: ['n5a'] },
      { id: 'n4b', row: 4, links: ['n5a', 'n5b'] },
      { id: 'n4c', row: 4, links: ['n5b'] },
      { id: 'n5a', row: 5, links: ['n6'] },
      { id: 'n5b', row: 5, links: ['n6'] },
      { id: 'n6', row: 6, links: [] },
      { id: 'gauntlet', row: BRANCH_GAUNTLET_ROW, links: ['n5b'] },
    ],
  },
};

/** The map ids, in pool order. */
export const BRANCH_MAP_IDS: readonly BranchMapId[] = ['forest', 'desert', 'mountain'];

/** Difficulty: the summed skill points of the rivals (board size no longer counts; every board is full). */
export function branchDifficulty(rivals: readonly BranchRival[]): number {
  let d = 0;
  for (const r of rivals) d += BRANCH_SKILL_POINTS[r.skill];
  return d;
}

/** Reward tier from difficulty, by BRANCH_TIER_THRESHOLDS (monotone: harder never pays less). */
export function branchRewardTier(difficulty: number): BranchRewardTier {
  if (difficulty >= BRANCH_TIER_THRESHOLDS.tier3) return 3;
  if (difficulty >= BRANCH_TIER_THRESHOLDS.tier2) return 2;
  return 1;
}

/** PROVISIONAL bonus gold for winning a node, ON TOP of goldFromMatch: strictly increasing in difficulty. */
export function branchRewardBonus(node: { rivals: readonly BranchRival[] }): number {
  return BRANCH_BONUS_BASE + BRANCH_BONUS_PER_POINT * branchDifficulty(node.rivals);
}

/** Board length (spaces) a node is played on. */
export function branchBoardLen(node: { boardSize: BranchBoardSize }): number {
  return BRANCH_BOARD_LEN[node.boardSize];
}

function branchRivals(profile: BranchProfile, seed: number, salt: string, fixedPersonas?: readonly string[]): BranchRival[] {
  const used: Record<string, number> = {};
  return profile.skills.map((skill, i) => {
    if (fixedPersonas && fixedPersonas[i] !== undefined) return { persona: fixedPersonas[i], skill };
    const pool = shuffled(BRANCH_SKILL_PERSONAS[skill], seed, `${salt}:${skill}`);
    const n = used[skill] ?? 0;
    used[skill] = n + 1;
    return { persona: pool[n % pool.length], skill };
  });
}

/** Full map for a map id and run seed: fixed layout, seeded contents. Same inputs give a deep-equal map. */
export function generateBranchMap(mapId: BranchMapId, seed: number): BranchMap {
  const layout = BRANCH_LAYOUTS[mapId];
  if (!layout) throw new Error(`unknown map ${mapId}`);
  const s = seed >>> 0;
  const lastRow = BRANCH_ROW_SIZES.length;
  const icons = shuffled(BRANCH_ICON_POOL.filter((k) => k !== BRANCH_START_ICON), s, `${mapId}:icons`);
  const profiles: Record<string, BranchProfile> = {};
  for (let row = 2; row < lastRow; row++) {
    const ids = layout.nodes.filter((n) => n.row === row && n.id !== 'gauntlet').map((n) => n.id);
    const picked = shuffled(BRANCH_ROW_PROFILES[row], s, `${mapId}:row${row}`);
    ids.forEach((id, i) => { profiles[id] = picked[i % picked.length]; });
  }
  let iconAt = 0;
  const nodes: BranchNode[] = layout.nodes.map((ln) => {
    const gauntlet = ln.id === 'gauntlet';
    const boss = ln.row === lastRow;
    const profile = gauntlet ? BRANCH_GAUNTLET_PROFILE : boss ? BRANCH_BOSS_PROFILE : ln.row === 1 ? BRANCH_START_PROFILE : profiles[ln.id];
    const rivals = branchRivals(profile, s, `${mapId}:${ln.id}`, boss ? BRANCH_BOSS_PERSONAS : undefined);
    return {
      id: ln.id,
      row: ln.row,
      links: [...ln.links],
      icon: boss ? layout.bossIcon : gauntlet ? BRANCH_GAUNTLET_ICON : ln.row === 1 ? BRANCH_START_ICON : icons[iconAt++ % icons.length],
      rivals,
      boardSize: profile.boardSize,
      rewardTier: branchRewardTier(branchDifficulty(rivals)),
      gauntlet,
      boss,
    };
  });
  const start = nodes.find((n) => n.row === 1);
  const bossNode = nodes.find((n) => n.boss);
  if (!start || !bossNode) throw new Error(`map ${mapId} has no start or boss`);
  return { mapId, seed: s, startId: start.id, bossId: bossNode.id, gauntletId: 'gauntlet', bossIcon: layout.bossIcon, nodes };
}

/** Node ids the player may enter next. `fromNodeId` null = the run has not started: only the start. Throws on an unknown id. */
export function branchNextNodes(map: BranchMap, fromNodeId: string | null): string[] {
  if (fromNodeId === null) return [map.startId];
  const node = map.nodes.find((n) => n.id === fromNodeId);
  if (!node) throw new Error(`no node ${fromNodeId} on map ${map.mapId}`);
  return [...node.links];
}
