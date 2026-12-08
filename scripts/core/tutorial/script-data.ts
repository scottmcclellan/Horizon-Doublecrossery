/**
 * Doublecrossery tutorial script as data (design-docs/tutorial-replay-spec.md sections 1-5).
 * Seats: the tutorial finds the human by id after createGame's shuffle; for seed 204 the order is you 0, ra 1, rb 2,
 * which the replay test asserts, so the per-step expectations below use those seat numbers.
 */
import type { Config, GameEvent, Intent, SetId, Space } from '../types';

export const TUTORIAL_SEED = 204;
export const TUTORIAL_CONFIG: Partial<Config> = { castles: true, swingAcross: true };
export const TUTORIAL_PLAYERS = [
  { id: 'you', name: 'You' },
  { id: 'ra', name: 'Rival A', isAi: true },
  { id: 'rb', name: 'Rival B', isAi: true },
];
export const HUMAN_ID = 'you';

/** The 58 dice in consumption order (two per roll, [attacker, defender] for the one siege). The last pair, 1 and 2, is Rival A's finishing roll. */
export const TUTORIAL_DICE: readonly number[] = [
  3, 5, 2, 4, 1, 3, 2, 3, 1, 3, 2, 4, 4, 5, 5, 6, 5, 6, 2, 3, 6, 6, 1, 3, 1, 3, 1, 1, 2, 3, 1, 2, 3, 5, 2, 4, 3, 5, 2, 2, 1, 3, 3,
  5, 4, 2, 4, 6, 1, 1, 5, 5, 1, 1, 2, 3, 1, 2,
];

/** Expected board for seed 204 with starterBoard (spec section 1): space type and set id per tile. */
export const TUTORIAL_BOARD: ReadonlyArray<{ t: Space['t']; g?: string }> = [
  { t: 'prop', g: 'brown' }, { t: 'prop', g: 'brown' },
  { t: 'prop', g: 'teal' }, { t: 'prop', g: 'teal' },
  { t: 'tough' },
  { t: 'prop', g: 'gray' }, { t: 'prop', g: 'gray' },
  { t: 'prop', g: 'lime' }, { t: 'prop', g: 'lime' }, { t: 'prop', g: 'lime' },
  { t: 'thief' }, { t: 'swing' },
  { t: 'prop', g: 'sand' }, { t: 'prop', g: 'sand' }, { t: 'prop', g: 'sand' },
  { t: 'lucky' },
  { t: 'prop', g: 'lblue' }, { t: 'prop', g: 'lblue' }, { t: 'prop', g: 'lblue' },
  { t: 'prop', g: 's2' },
];

export type PlayerId = 'you' | 'ra' | 'rb';
type Triple = [number, number, number];
/** Event fields to match (toMatchObject); seats are numeric (you 0, ra 1, rb 2). */
export type ExpectedEvent = { type: GameEvent['type'] } & Record<string, unknown>;

export interface TutorialStep {
  /** 1-based step number (spec section 3). */
  n: number;
  /** Coach script step id (tutorial-script.md / spec section 3), or 'auto'. */
  id: string;
  chapter: 1 | 2 | 3 | 4;
  actor: PlayerId;
  intent: Intent;
  /** Dice this step consumes from the queue. */
  dice: number;
  events: ExpectedEvent[];
  /** Coins after the step (you/ra/rb); null = player is out (not checked). */
  gold: [number | null, number | null, number | null];
  /** Positions after the step (you/ra/rb). */
  pos: Triple;
}

const roll: Intent = { type: 'roll' };
const bribe = (amount: number): Intent => ({ type: 'bribe', amount });
const moved = (seat: number, to: number, extra: Record<string, unknown> = {}): ExpectedEvent => ({ type: 'moved', seat, to, ...extra });
const bribed = (seat: number, set: SetId, amount: number, surcharge?: number): ExpectedEvent => ({
  type: 'bribed', seat, set, amount, ...(surcharge === undefined ? {} : { surcharge }),
});
const toll = (seat: number, owner: number, amount: number): ExpectedEvent => ({ type: 'toll_paid', seat, owner, amount });
const ended: ExpectedEvent = { type: 'turn_ended' };

export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  { n: 1, id: 'c1.3', chapter: 1, actor: 'you', intent: roll, dice: 2, events: [{ type: 'rolled', dice: [3, 5] }, moved(0, 7)], gold: [14, 14, 14], pos: [7, -1, -1] },
  { n: 2, id: 'c1.3', chapter: 1, actor: 'you', intent: bribe(2), dice: 0, events: [bribed(0, 'lime', 2, 0), ended], gold: [12, 14, 14], pos: [7, -1, -1] },
  { n: 3, id: 'auto', chapter: 1, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 5)], gold: [12, 14, 14], pos: [7, 5, -1] },
  { n: 4, id: 'auto', chapter: 1, actor: 'ra', intent: bribe(3), dice: 0, events: [bribed(1, 'gray', 3)], gold: [12, 11, 14], pos: [7, 5, -1] },
  { n: 5, id: 'auto', chapter: 1, actor: 'rb', intent: roll, dice: 2, events: [moved(2, 3)], gold: [12, 11, 14], pos: [7, 5, 3] },
  { n: 6, id: 'auto', chapter: 1, actor: 'rb', intent: bribe(5), dice: 0, events: [bribed(2, 'teal', 5)], gold: [12, 11, 9], pos: [7, 5, 3] },
  { n: 7, id: 'c1.4', chapter: 1, actor: 'you', intent: roll, dice: 2, events: [moved(0, 12)], gold: [12, 11, 9], pos: [12, 5, 3] },
  { n: 8, id: 'c1.4', chapter: 1, actor: 'you', intent: bribe(3), dice: 0, events: [bribed(0, 'sand', 3, 1)], gold: [9, 11, 9], pos: [12, 5, 3] },
  { n: 9, id: 'auto', chapter: 1, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 9)], gold: [9, 11, 9], pos: [12, 9, 3] },
  { n: 10, id: 'c1.5', chapter: 1, actor: 'ra', intent: bribe(4), dice: 0, events: [bribed(1, 'lime', 4, 1), { type: 'bribe_raised', seat: 1, refunded: 2 }], gold: [11, 7, 9], pos: [12, 9, 3] },
  { n: 11, id: 'auto', chapter: 1, actor: 'rb', intent: roll, dice: 2, events: [moved(2, 9)], gold: [11, 7, 9], pos: [12, 9, 9] },
  { n: 12, id: 'auto', chapter: 1, actor: 'rb', intent: bribe(8), dice: 0, events: [bribed(2, 'lime', 8), { type: 'bribe_raised', seat: 2, refunded: 4 }], gold: [11, 11, 1], pos: [12, 9, 9] },
  { n: 13, id: 'c1.5', chapter: 1, actor: 'you', intent: roll, dice: 2, events: [moved(0, 1)], gold: [11, 11, 1], pos: [1, 9, 9] },
  { n: 14, id: 'c1.5', chapter: 1, actor: 'you', intent: { type: 'pass' }, dice: 0, events: [ended], gold: [11, 11, 1], pos: [1, 9, 9] },
  { n: 15, id: 'auto', chapter: 1, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 0)], gold: [11, 11, 1], pos: [1, 0, 9] },
  { n: 16, id: 'auto', chapter: 1, actor: 'ra', intent: { type: 'pass' }, dice: 0, events: [ended], gold: [11, 11, 1], pos: [1, 0, 9] },
  { n: 17, id: 'c1.6', chapter: 1, actor: 'rb', intent: roll, dice: 2, events: [moved(2, 0), { type: 'phase_ended' }, ended], gold: [11, 11, 1], pos: [1, 0, 0] },
  { n: 18, id: 'c1.8', chapter: 1, actor: 'you', intent: roll, dice: 2, events: [moved(0, 6), toll(0, 1, 3), ended], gold: [8, 14, 1], pos: [6, 0, 0] },
  { n: 19, id: 'c1.9', chapter: 1, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 12), toll(1, 0, 2)], gold: [10, 12, 1], pos: [6, 12, 0] },

  { n: 20, id: 'c2.1', chapter: 2, actor: 'rb', intent: roll, dice: 2, events: [moved(2, 4), { type: 'tough', seat: 2, amount: 1 }, { type: 'knocked_out', seat: 2, cause: 'tough' }], gold: [10, 12, null], pos: [6, 12, 4] },
  { n: 21, id: 'c2.2', chapter: 2, actor: 'you', intent: roll, dice: 2, events: [moved(0, 10)], gold: [10, 12, null], pos: [10, 12, 4] },
  { n: 22, id: 'c2.2', chapter: 2, actor: 'you', intent: { type: 'thief', target: 1 }, dice: 0, events: [{ type: 'thief', seat: 0, target: 1, amount: 2, paid: 2 }], gold: [12, 10, null], pos: [10, 12, 4] },
  { n: 23, id: 'auto', chapter: 2, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 14), toll(1, 0, 2)], gold: [14, 8, null], pos: [10, 14, 4] },
  { n: 24, id: 'c2.3', chapter: 2, actor: 'you', intent: roll, dice: 2, events: [moved(0, 15), { type: 'lucky', seat: 0, amount: 2 }], gold: [16, 8, null], pos: [15, 14, 4] },
  { n: 25, id: 'auto', chapter: 2, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 17)], gold: [16, 8, null], pos: [15, 17, 4] },
  { n: 26, id: 'auto', chapter: 2, actor: 'ra', intent: { type: 'buy' }, dice: 0, events: [{ type: 'bought', seat: 1, set: 'lblue' }], gold: [16, 6, null], pos: [15, 17, 4] },
  { n: 27, id: 'c2.4', chapter: 2, actor: 'you', intent: roll, dice: 2, events: [moved(0, 3)], gold: [16, 6, null], pos: [3, 17, 4] },
  { n: 28, id: 'c2.4', chapter: 2, actor: 'you', intent: { type: 'buy' }, dice: 0, events: [{ type: 'bought', seat: 0, set: 'teal', price: 3 }], gold: [13, 6, null], pos: [3, 17, 4] },
  { n: 29, id: 'auto', chapter: 2, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 3), toll(1, 0, 3)], gold: [16, 3, null], pos: [3, 3, 4] },
  { n: 30, id: 'c2.5', chapter: 2, actor: 'you', intent: roll, dice: 2, events: [moved(0, 11)], gold: [16, 3, null], pos: [11, 3, 4] },
  { n: 31, id: 'c2.5', chapter: 2, actor: 'you', intent: { type: 'swing', dir: 0 }, dice: 0, events: [moved(0, 8, { across: true })], gold: [16, 3, null], pos: [8, 3, 4] },
  { n: 32, id: 'c2.5', chapter: 2, actor: 'you', intent: { type: 'buy' }, dice: 0, events: [{ type: 'bought', seat: 0, set: 'lime', price: 2 }], gold: [14, 3, null], pos: [8, 3, 4] },

  { n: 33, id: 'auto', chapter: 3, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 7), toll(1, 0, 2)], gold: [16, 1, null], pos: [8, 7, 4] },
  { n: 34, id: 'c3.1', chapter: 3, actor: 'you', intent: roll, dice: 2, events: [moved(0, 12)], gold: [16, 1, null], pos: [12, 7, 4] },
  { n: 35, id: 'c3.1-3.2', chapter: 3, actor: 'you', intent: { type: 'reinforce' }, dice: 0, events: [{ type: 'reinforced', seat: 0, set: 'sand', tile: 12 }], gold: [12, 1, null], pos: [12, 7, 4] },
  { n: 36, id: 'auto', chapter: 3, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 15), { type: 'lucky', seat: 1, amount: 2 }], gold: [12, 3, null], pos: [12, 15, 4] },
  { n: 37, id: 'c3.3-3.5', chapter: 3, actor: 'you', intent: { type: 'siege', from: 'sand', to: 'gray' }, dice: 2, events: [{ type: 'siege', seat: 0, defender: 1, attRoll: 4, defRoll: 2, attTotal: 6, defTotal: 2, win: true, captured: true, fee: 1 }], gold: [11, 3, null], pos: [12, 15, 4] },
  { n: 38, id: 'c3.6', chapter: 3, actor: 'you', intent: roll, dice: 2, events: [moved(0, 2)], gold: [11, 3, null], pos: [2, 15, 4] },
  { n: 39, id: 'c3.6-3.7', chapter: 3, actor: 'you', intent: { type: 'reinforce', castle: true }, dice: 0, events: [{ type: 'reinforced', seat: 0, set: 'teal', tile: 2, castle: true }], gold: [8, 3, null], pos: [2, 15, 4] },
  { n: 40, id: 'c3.8', chapter: 3, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 17), { type: 'doublecross', seat: 1, outcome: 'set_lost' }], gold: [8, 3, null], pos: [2, 17, 4] },
  { n: 41, id: 'c3.9', chapter: 3, actor: 'you', intent: roll, dice: 2, events: [moved(0, 12), { type: 'doublecross', seat: 0, outcome: 'reinforcement_lost', removedTile: 12 }], gold: [8, 3, null], pos: [12, 17, 4] },

  { n: 42, id: 'c4.1', chapter: 4, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 19), ended], gold: [8, 3, null], pos: [12, 19, 4] },
  { n: 43, id: 'c4.2', chapter: 4, actor: 'you', intent: roll, dice: 2, events: [moved(0, 17)], gold: [8, 3, null], pos: [17, 19, 4] },
  { n: 44, id: 'c4.2', chapter: 4, actor: 'you', intent: { type: 'buy' }, dice: 0, events: [{ type: 'bought', seat: 0, set: 'lblue' }, ended], gold: [6, 3, null], pos: [17, 19, 4] },
  // Finale: Rival A (3 coins left) rolls 1+2 from 19, wraps past Start onto chamber 2 (the person's castle, toll 4), cannot pay and is out.
  // Rival B was already knocked out at step 20, so Rival A going broke leaves only the person: last player standing.
  { n: 45, id: 'c4.5', chapter: 4, actor: 'ra', intent: roll, dice: 2, events: [moved(1, 2), toll(1, 0, 4), { type: 'knocked_out', seat: 1, cause: 'toll', creditor: 0 }, ended, { type: 'game_over', winner: 0, reason: 'knockout' }], gold: [9, null, null], pos: [17, 2, 4] },
];

/** Step number of each chapter's first step (chapter 1 starts at step 1). */
export const CHAPTER_START_STEP: Record<1 | 2 | 3 | 4, number> = { 1: 1, 2: 20, 3: 33, 4: 42 };
