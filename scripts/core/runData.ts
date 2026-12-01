// Roguelike run content as data (plan task p3-t1). Pure TypeScript: no SDK imports, no engine imports (type only).
// EVERY NUMBER HERE IS A PROPOSAL for the owner to approve; none is decided.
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
