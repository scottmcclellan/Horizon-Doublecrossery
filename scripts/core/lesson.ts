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
import { commit, createMatch } from './matchController';
import type { Match, MatchEvent } from './matchController';
import { applyIntent } from './rules';
import { runConfig } from './runData';
import type { GameEvent, GameState, Intent, Seat } from './types';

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
