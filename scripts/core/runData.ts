// Roguelike run content as data (plan task p3-t1). Pure TypeScript: no SDK imports, no engine imports (type only).
// EVERY NUMBER HERE IS A PROPOSAL for the owner to approve; none is decided.
import { commit, createMatch } from './matchController';
import type { Match, MatchEvent } from './matchController';
import { applyIntent } from './rules';
import type { GameEvent, GameState, Intent, Seat } from './types';
import { DEFAULTS } from './data';
import type { Defaults, SeatMods } from './data';

/** Config fields a ladder board or boss restriction may set (all exist in Defaults). */
export type RunConfig = Partial<Defaults>;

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

const OFF = { castles: false, suddenDeath: false, swingAcross: false } as const;

export const LADDER: readonly LadderBoard[] = [
  {
    board: 1, players: 2, rivals: ['cautious'], lesson: true,
    newIdea: 'Buy sets and collect tolls',
    config: { ...OFF, boardLen: 12, siege: false, sideCards: ['tough'], layaway: true, refund: true, favor: true, houses: true, maxRounds: 8, bailout: true },
    reasoning: 'Core rules only, plus the tough trap (a space that costs the lander 1 or 2 gold, no owner) so the scripted rival has something to stumble on; no castles, no extra gold. The cautious persona keeps the most cash and sieges only at 60 percent odds, so it is the gentlest rival; 8 rounds on 12 spaces keeps the first match to a couple of minutes.',
  },
  {
    board: 2, players: 3, rivals: ['cautious', 'balanced'], lesson: false,
    newIdea: 'A second rival to outbid',
    config: { ...OFF, boardLen: 12, siege: false, sideCards: 'none', maxRounds: 10, bailout: false },
    reasoning: 'Still no sieges or side cards. Balanced never leans on the gold leader, so the extra rival adds competition for sets without gang-ups; cap 10 since three seats take longer to resolve.',
  },
  {
    board: 3, players: 3, rivals: ['balanced', 'careful'], lesson: false,
    newIdea: 'First side cards: lucky and tough',
    config: { ...OFF, boardLen: 16, siege: false, sideCards: ['lucky', 'tough'], maxRounds: 12, bailout: false },
    reasoning: 'Only the kind side cards. Careful adds a mild leader bias (0.7) but still avoids low-odds sieges; cap 12 for the longer 16-space loop.',
  },
  {
    board: 4, players: 3, rivals: ['balanced', 'bold'], lesson: false,
    newIdea: 'The thief and tribute cards',
    config: { ...OFF, boardLen: 16, siege: false, sideCards: ['lucky', 'tough', 'thief', 'tribute'], maxRounds: 14, bailout: false },
    reasoning: 'Bold spends nearly everything and bribes up to 3 over price, so bribe fights get sharper; cap 14.',
  },
  {
    board: 5, players: 3, rivals: ['balanced', 'bold'], lesson: false,
    newIdea: 'Sieges: take a set by force',
    config: { ...OFF, boardLen: 20, siege: true, sideCards: 'all', maxRounds: 18, bailout: false },
    reasoning: 'Full 20-space board, sieges on, every side card (swing and move included). Same rivals as board 4 so the only new threat is the siege; cap 18.',
  },
  {
    board: 6, players: 4, rivals: ['careful', 'bold', 'balanced'], lesson: false,
    newIdea: 'Castles: strong walls and bigger tolls',
    config: { ...OFF, boardLen: 20, siege: true, sideCards: 'all', castles: true, maxRounds: 20, bailout: false },
    reasoning: 'First three-rival table. Castles on. Careful has leaderBias 0.7 so the person is a target once ahead; cap 20.',
  },
  {
    board: 7, players: 4, rivals: ['bold', 'careful', 'warlord'], lesson: false,
    newIdea: 'Sudden death: first to five sets wins',
    config: { ...OFF, boardLen: 20, siege: true, sideCards: 'all', castles: true, suddenDeath: true, swingAcross: true, maxRounds: 24, bailout: false },
    reasoning: 'Tougher personas: bold, careful, and a warlord (leaderBias 1, sieges at 30 percent odds) as a preview of the boss. Sudden death ends the match early so the cap of 24 is rarely reached.',
  },
  {
    board: 8, players: 3, rivals: ['warlord', 'bold'], lesson: false,
    newIdea: 'The boss and a restriction',
    config: { ...OFF, boardLen: 20, siege: true, sideCards: 'all', castles: true, suddenDeath: true, swingAcross: true, maxRounds: 30, bailout: false },
    reasoning: 'Boss: a warlord plus bold backing. Three seats rather than four keeps it a duel plus a wild card; full 30-round default cap. Boss restrictions are applied on top (see BOSS_RESTRICTIONS).',
  },
];

export interface LadderSetup {
  /** Seat count including the person (pass to createMatch as `players`). */
  players: number;
  /** Per-seat personas for createMatch; index 0 is the person (undefined). */
  personas: Array<string | undefined>;
  config: RunConfig;
}

/** Ready for createMatch / createGame. `boardIndex` is 1-based (1..8). Optional boss restriction ids apply on top (board 8). */
export function ladderConfig(boardIndex: number, restrictionIds: readonly string[] = []): LadderSetup {
  const b = LADDER[boardIndex - 1];
  if (!b) throw new Error(`no ladder board ${boardIndex}`);
  let config: RunConfig = { ...b.config };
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

/** Applies changes to a config. 'add' is relative to the config value, else `defaults`; bailoutCoins falls back to the starting coins. */
export function applyChanges(config: RunConfig, changes: readonly ConfigChange[], defaults: Partial<Defaults> = {}): RunConfig {
  const out: Record<string, unknown> = { ...config };
  const dflt = defaults as Record<string, unknown>;
  for (const c of changes) {
    if (c.op === 'set') {
      out[c.field] = c.value;
      continue;
    }
    const fallback = c.field === 'bailoutCoins' ? (out.start ?? dflt.start) : undefined;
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
  /** Gold for shop power-ups, gems for permanent items (proposal). */
  price: number;
  /** 'table' = a config switch rivals feel too. 'person' = only the person's seat feels it. */
  scope: 'table' | 'person';
  /** True when the rules cannot express the effect yet (none at present). */
  needsRules?: boolean;
  /** What rule support is missing (only with needsRules). */
  missing?: string;
}

/** Session power-ups: bought in the shop with gold or picked free at a power-up stop; lost when the run ends. */
export const POWER_UPS: readonly RunItem[] = [
  { id: 'fat-purse', name: 'Fat Purse', effect: 'Start each match with 4 extra gold.', changes: [], seat: { startCoins: 4 }, price: 6, scope: 'person' },
  { id: 'free-ogre', name: 'Free Ogre', effect: 'Your first ogre each match costs nothing.', changes: [], seat: { freeOgres: 1 }, price: 8, scope: 'person' },
  { id: 'free-castle', name: 'Free Castle', effect: 'Your first castle each match costs nothing.', changes: [], seat: { freeCastles: 1 }, price: 10, scope: 'person' },
  { id: 'thief-card', name: 'Thief Card', effect: 'Your first landing on a rival-owned space also lets you steal from someone.', changes: [], seat: { thiefCards: 1 }, price: 7, scope: 'person' },
  { id: 'cheap-ogres', name: 'Cheap Ogres', effect: 'Your ogres cost 1 less.', changes: [], seat: { housePriceDelta: -1 }, price: 5, scope: 'person' },
  { id: 'cheap-sieges', name: 'Cheap Sieges', effect: 'Your siege fee drops by 1.', changes: [], seat: { siegeFeeDelta: -1 }, price: 4, scope: 'person' },
  { id: 'easy-stays', name: 'Easy Stays', effect: 'Staying on a move space costs you 1 less.', changes: [], seat: { moveCostDelta: -1 }, price: 4, scope: 'person' },
  { id: 'second-wind', name: 'Second Wind', effect: 'A one-time bailout with 10 gold, on any board.', changes: [{ field: 'bailout', op: 'set', value: true }, { field: 'bailoutCoins', op: 'set', value: 10 }], price: 6, scope: 'person' },
  { id: 'toll-collector', name: 'Toll Collector', effect: 'Every toll you collect is 1 higher.', changes: [], seat: { tollBonus: 1 }, price: 10, scope: 'person' },
  { id: 'tribute-rights', name: 'Tribute Rights', effect: 'Tribute cards pay you 1 more per rival.', changes: [], seat: { tributeBonus: 1 }, price: 6, scope: 'person' },
];

/** Permanent items: bought with gems, last forever (owner-stated for this task; consumed-on-use stays open in HANDOFF). */
export const PERMANENT_ITEMS: readonly RunItem[] = [
  { id: 'deep-pockets', name: 'Deep Pockets', effect: 'Every match starts with 2 extra gold.', changes: [], seat: { startCoins: 2 }, price: 12, scope: 'person' },
  { id: 'ogre-discount', name: 'Ogre Discount', effect: 'Your ogres cost 1 less.', changes: [], seat: { housePriceDelta: -1 }, price: 10, scope: 'person' },
  { id: 'lasting-bailout', name: 'Lasting Bailout', effect: 'Your bailout restores 4 more gold.', changes: [{ field: 'bailoutCoins', op: 'add', value: 4 }], price: 8, scope: 'person' },
  { id: 'cheaper-sieges', name: 'Cheaper Sieges', effect: 'Your siege fee drops by 1.', changes: [], seat: { siegeFeeDelta: -1 }, price: 8, scope: 'person' },
  { id: 'sure-footing', name: 'Sure Footing', effect: 'Staying on a move space costs you 1 less.', changes: [], seat: { moveCostDelta: -1 }, price: 8, scope: 'person' },
  { id: 'wide-roads', name: 'Wide Roads', effect: 'Swing spaces can hop straight across the board.', changes: [{ field: 'swingAcross', op: 'set', value: true }], price: 10, scope: 'table' },
  { id: 'sudden-victory', name: 'Sudden Victory', effect: 'Own enough sets and you win on the spot, on any board.', changes: [{ field: 'suddenDeath', op: 'set', value: true }], price: 14, scope: 'table' },
  { id: 'sharper-revenge', name: 'Sharper Revenge', effect: 'Taking back a captured set pays 1 more.', changes: [], seat: { revengeBonus: 1 }, price: 10, scope: 'person' },
  { id: 'castle-deal', name: 'Castle Deal', effect: 'Your castles cost 1 less.', changes: [], seat: { castlePriceDelta: -1 }, price: 12, scope: 'person' },
  { id: 'thief-bounty', name: 'Thief Bounty', effect: 'Your thief steals 1 more coin.', changes: [], seat: { thiefStealBonus: 1 }, price: 12, scope: 'person' },
];

/** Adds up per-seat bonuses of several items (stacked copies add). */
export function sumSeatMods(items: readonly RunItem[]): SeatMods {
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
  const owned: RunItem[] = [];
  for (const [ids, list] of [[ownedPowerUpIds, POWER_UPS], [ownedItemIds, PERMANENT_ITEMS]] as const) {
    for (const id of ids) {
      const it = list.find((x) => x.id === id);
      if (!it) throw new Error(`unknown run item ${id}`);
      owned.push(it);
    }
  }
  let config = setup.config;
  for (const it of owned) config = applyChanges(config, it.changes, DEFAULTS);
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
}

export const PAWN_SKINS: readonly PawnSkin[] = [
  { id: 'basic', name: 'Basic Pawn', description: 'The plain pawn, tinted in your seat color.', price: 0, model: 'pawn_basic' },
  { id: 'minotaur', name: 'Minotaur Miniature', description: 'A snorting pewter minotaur, horns lowered.', price: 8, model: 'pawn_minotaur' },
  { id: 'wyrm', name: 'Wyrm Miniature', description: 'A coiled metal wyrm with a tiny silver fang.', price: 10, model: 'pawn_wyrm' },
  { id: 'goblin', name: 'Goblin Miniature', description: 'A grinning pewter goblin clutching a stolen coin.', price: 6, model: 'pawn_goblin' },
  { id: 'ogre', name: 'Ogre Miniature', description: 'A hulking metal ogre with a spiked club.', price: 8, model: 'pawn_ogre' },
  { id: 'tower', name: 'Castle Tower Miniature', description: 'A battlemented pewter tower, no bigger than a thumb.', price: 12, model: 'pawn_tower' },
];

// ---------- Gem rewards (proposals) ----------

export const GEM_REWARDS = {
  matchWin: 3,
  siegeWin: 1,
  boss: 10,
  /** One generic amount for any achievement. */
  achievement: 2,
} as const;

// ---------- Stops ----------

export type StopType = 'match' | 'shop' | 'powerup' | 'boss';

/** Map node: what branching generation (a later task) will produce. For shop/powerup, boardIndex is the board just completed. */
export interface StopNode {
  id: string;
  type: StopType;
  boardIndex: number;
  next: string[];
}

/** The fixed sequence of the first run: 8 matches (the last is the boss) with 4 non-match stops. */
export const FIRST_RUN_STOPS: readonly StopNode[] = [
  { id: 'n1', type: 'match', boardIndex: 1, next: ['n2'] },
  { id: 'n2', type: 'match', boardIndex: 2, next: ['n3'] },
  { id: 'n3', type: 'powerup', boardIndex: 2, next: ['n4'] },
  { id: 'n4', type: 'match', boardIndex: 3, next: ['n5'] },
  { id: 'n5', type: 'match', boardIndex: 4, next: ['n6'] },
  { id: 'n6', type: 'shop', boardIndex: 4, next: ['n7'] },
  { id: 'n7', type: 'match', boardIndex: 5, next: ['n8'] },
  { id: 'n8', type: 'powerup', boardIndex: 5, next: ['n9'] },
  { id: 'n9', type: 'match', boardIndex: 6, next: ['n10'] },
  { id: 'n10', type: 'shop', boardIndex: 6, next: ['n11'] },
  { id: 'n11', type: 'match', boardIndex: 7, next: ['n12'] },
  { id: 'n12', type: 'boss', boardIndex: 8, next: [] },
];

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
  { id: 'no-mercy', name: 'No Mercy', text: 'Outbid bribes are not refunded, and doubles on your own set get no favor.', changes: [{ field: 'refund', op: 'set', value: false }, { field: 'favor', op: 'set', value: false }] },
];

// ============================================================================
// Board one lesson (formerly core/lesson.ts)
// ============================================================================
/**
 * Board one as a playable lesson (plan p3-t11). Pure TypeScript: no SDK imports, no timers.
 *
 * Dungeon Run starts on board one (runData LADDER[0]: 12 spaces, one cautious rival, core rules plus the tough trap). The
 * first run on a device plays this scripted match: a fixed seed (the deal) and a fixed dice queue that covers EVERY roll of
 * the match (both players, all 8 rounds). The only tilt toward the player is the dice (owner decision 2026-12-01): no extra
 * gold, no per-seat bonuses, no rule changes. The six teaching beats come first, then the rival keeps landing on the
 * player's set and on the trap until it runs out of gold, while the player's pawn only lands on safe spaces.
 *
 * THE DEAL (seed 107, sideCards ['tough']):
 *   0-1 maroon, 2-4 yellow, 5-6 dblue, 7 s2, 8 s1, 9-10 gray, 11 tough (lander loses 1 gold, no owner)
 * THE OPENING (human = seat 1, so the rival moves first; dice are consumed two per roll):
 *   R roll 1+3=4  -> tile 3 (yellow)  bribe prompt; scripted rival bids min+2 (5 gold on a 3 gold set)
 *   H roll 3+4=7  -> tile 6 (dblue)   bribe prompt; the player bids the minimum (3)            [beats roll, bid]
 *   R roll 4+5=9  -> tile 0 (maroon), completes the rival's lap; bribe prompt, rival passes
 *   H roll 5+6=11 -> tile 5 (dblue), completes the player's lap: the bribe phase ends on this landing, dblue becomes the
 *                    player's (phase_ended popup) and the landing on an own set offers an ogre   [beats settled, ogre]
 *   R roll 2+3=5  -> tile 5 (dblue)   the rival lands on the set and pays 3 gold toll             [beat toll]
 * AFTER THE LESSON (still scripted; landings depend only on the dice, so every player policy sees the same ones):
 *   the rival lands on the trap (tile 11) once and on the player's dblue set twice more, going broke in round 6. The
 *   player lands on maroon, dblue (own), s1: never on the trap, never on a rival toll, never on a double on a set.
 *   Rounds 7-8 are filler that is never reached unless the match somehow runs long; past the queue the dice rng takes over.
 * Why the rival moves first: the lap that ends the bribe phase must be the player's, so the settle happens on a landing
 * of an own set (no wasted turn, no prompt to pass on).
 *
 * NOT FORCEABLE: an ogre does not raise the toll with the shipped rules (config.houseBonus is 0; an ogre only guards
 * the set against a double cross and adds +1 in a siege), so there is no "toll rises" beat. The sequence is therefore
 * ogre first, then toll; the toll is the same 3 gold with or without the ogre.
 */
/** The fixed deal (a seed of createMatch; see the header). */
export const LESSON_SEED = 107;
/**
 * Two dice per roll, consumed in play order (rival, player, rival, ...): 16 rolls = the whole 8-round match. The first five
 * are the lesson beats; rolls 6-11 take the rival out in round 6 under every player policy; rolls 12-16 are never-reached
 * filler. Then the dice rng takes over.
 */
export const LESSON_DICE: readonly number[] = [
  1, 3, 3, 4, 4, 5, 5, 6, 2, 3, // beats: R, H, R, H, R
  5, 2, 5, 1, 3, 2, 2, 5, 2, 1, 6, 5, // H, R (trap), H, R (toll), H, R (toll, rival out)
  3, 1, 4, 2, 3, 2, 4, 3, 1, 3, // filler: H, R, H, R, H
];
/** The scripted rival overbids the price by this much on its first bribe (a weak rival wastes gold). */
export const LESSON_RIVAL_OVERBID = 2;

export const LESSON_DONE_LINE = 'Your dungeon. Go win it.';
export const DOUBLE_CROSS_LINE = 'Doubles on your own set is a double cross';

export type LessonBeatId = 'roll' | 'bid' | 'roll2' | 'settled' | 'ogre' | 'toll' | 'done';
/** Which control the beat points at: the Roll / bid / ogre action button, or the event popup's tap area. */
export type LessonHighlight = 'action' | 'popup' | 'none';

export const LESSON_TEXT: Readonly<Record<LessonBeatId, string>> = {
  roll: 'Tap to roll',
  bid: 'Bid on this chamber',
  roll2: 'Roll again',
  settled: "It's yours now",
  ogre: 'Add an ogre to guard it',
  toll: 'They pay you',
  done: '',
};

export interface LessonView {
  id: LessonBeatId;
  /** The one short line ('' = show nothing). */
  text: string;
  highlight: LessonHighlight;
}

type Stage = 'roll' | 'bid' | 'roll2' | 'ogre' | 'toll' | 'done';

export class Lesson {
  private stage: Stage = 'roll';
  private tollSeen = false;

  readonly humanSeat: Seat;

  constructor(humanSeat: Seat) {
    this.humanSeat = humanSeat;
  }

  get isDone(): boolean {
    return this.stage === 'done';
  }

  /** The beat to show now. `popupUp` is true while an event popup is on screen. */
  view(popupUp: boolean): LessonView {
    switch (this.stage) {
      case 'roll':
        return { id: 'roll', text: LESSON_TEXT.roll, highlight: 'action' };
      case 'bid':
        return { id: 'bid', text: LESSON_TEXT.bid, highlight: 'action' };
      case 'roll2':
        return { id: 'roll2', text: LESSON_TEXT.roll2, highlight: 'action' };
      case 'ogre':
        // the lap-ending landing shows the "bribes settled" popup first, then the ogre offer under it
        return popupUp ? { id: 'settled', text: LESSON_TEXT.settled, highlight: 'popup' } : { id: 'ogre', text: LESSON_TEXT.ogre, highlight: 'action' };
      case 'toll':
        return this.tollSeen && popupUp ? { id: 'toll', text: LESSON_TEXT.toll, highlight: 'popup' } : { id: 'toll', text: '', highlight: 'none' };
      default:
        return { id: 'done', text: '', highlight: 'none' };
    }
  }

  /** True when the lesson lets the person send this intent now. After the lesson everything is allowed. */
  allows(intent: Intent, game: GameState): boolean {
    switch (this.stage) {
      case 'roll':
      case 'roll2':
        return intent.type === 'roll';
      case 'bid': {
        const pr = game.prompt;
        return intent.type === 'bribe' && pr !== null && pr.kind === 'bribe' && intent.amount === pr.min;
      }
      case 'ogre':
        return intent.type === 'reinforce' && intent.castle !== true;
      case 'toll':
        return false;
      default:
        return true;
    }
  }

  /** The scripted rival intent for the rival's decision now, or null when the lesson is over or it is not the rival's turn. */
  rivalIntent(game: GameState): Intent | null {
    if (this.stage === 'done' || game.step === 'over' || game.turn === this.humanSeat) return null;
    if (game.step === 'await_action' || game.step === 'await_roll') return { type: 'roll' };
    const pr = game.prompt;
    if (game.step !== 'prompt' || pr === null) return null;
    if (pr.kind === 'bribe') {
      const bid = Object.keys(game.bribes).some((g) => game.bribes[g].who === game.turn);
      return bid ? { type: 'pass' } : { type: 'bribe', amount: Math.min(pr.max, pr.min + LESSON_RIVAL_OVERBID) };
    }
    return pr.kind === 'buy' || pr.kind === 'reinforce' ? { type: 'pass' } : null;
  }

  /** Feed every applied step's events (the person's and the rival's) in order; moves the lesson forward. */
  observe(events: readonly GameEvent[]): void {
    for (const e of events) {
      if (this.stage === 'roll' && e.type === 'rolled' && e.seat === this.humanSeat) this.stage = 'bid';
      else if (this.stage === 'bid' && e.type === 'bribed' && e.seat === this.humanSeat) this.stage = 'roll2';
      else if (this.stage === 'roll2' && e.type === 'rolled' && e.seat === this.humanSeat) this.stage = 'ogre';
      else if (this.stage === 'ogre' && e.type === 'reinforced' && e.seat === this.humanSeat) this.stage = 'toll';
      else if (this.stage === 'toll' && e.type === 'toll_paid' && e.owner === this.humanSeat) this.tollSeen = true;
    }
  }

  /** Call after every popup change. True exactly once: the toll popup was dismissed and the lesson just ended. */
  advanceOnPopup(popupUp: boolean): boolean {
    if (this.stage === 'toll' && this.tollSeen && !popupUp) {
      this.stage = 'done';
      return true;
    }
    return false;
  }
}

/** The lesson's match: board one from the run ladder with the fixed deal and dice. Human is seat 1 (the rival moves first). */
export function createLessonMatch(): Match {
  const setup = runConfig(1, [], []);
  return createMatch({ seed: LESSON_SEED, players: setup.players, personas: setup.personas, config: setup.config, diceQueue: LESSON_DICE });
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
