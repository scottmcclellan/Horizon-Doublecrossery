/**
 * Shared types and the lookup for CreatureLoopAnimator. No Horizon imports, so node tests can load this.
 * To add a creature: one import line and one CREATURE_LOOPS entry (see 'spider').
 * Table layout: see CreatureLoop in creatureLoopTypes.ts.
 */
import {SPIDER_IDLE} from './spiderIdle';
import type {CreatureLoop} from './creatureLoopTypes';

export const CREATURE_LOOPS: Record<string, CreatureLoop> = {
  spider: SPIDER_IDLE,
};
