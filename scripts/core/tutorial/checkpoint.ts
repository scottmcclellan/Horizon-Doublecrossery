import { applyIntent, createGame } from '../rules';
import type { GameState } from '../types';
import {
  CHAPTER_START_STEP, HUMAN_ID, TUTORIAL_CONFIG, TUTORIAL_DICE, TUTORIAL_PLAYERS, TUTORIAL_SEED, TUTORIAL_STEPS,
} from './script-data';

/** A fresh scripted game (seed 204, starter board, full dice queue). */
export function createTutorialGame(): GameState {
  return createGame({
    seed: TUTORIAL_SEED,
    starterBoard: true,
    config: TUTORIAL_CONFIG,
    players: TUTORIAL_PLAYERS,
    diceQueue: TUTORIAL_DICE,
  });
}

export const seatOfId = (s: GameState, id: string): number => (s.players.find((p) => p.id === id) as { seat: number }).seat;
export const humanSeatOf = (s: GameState): number => seatOfId(s, HUMAN_ID);

/** The state at the start of a chapter, rebuilt by replaying every scripted step before it. Throws if one is rejected. */
export function buildCheckpoint(chapter: 1 | 2 | 3 | 4): GameState {
  let state = createTutorialGame();
  for (const step of TUTORIAL_STEPS.slice(0, CHAPTER_START_STEP[chapter] - 1)) {
    const r = applyIntent(state, seatOfId(state, step.actor), step.intent);
    if (!r.ok) throw new Error(`tutorial step ${step.n} rejected: ${r.reason}`);
    state = r.state;
  }
  return state;
}
