/**
 * Shared types and the lookup for CreatureLoopAnimator. No Horizon imports, so node tests can load this.
 * To add a creature: one import line and one CREATURE_LOOPS entry (see 'spider').
 * Table layout: see CreatureLoop in creatureLoopTypes.ts.
 */
import {SPIDER_IDLE} from './spiderIdle';
import {DARKELF_IDLE} from './darkelfIdle';
import {BASILISK_IDLE} from './basiliskIdle';
import {GOBLIN_IDLE} from './goblinIdle';
import type {CreatureLoop} from './creatureLoopTypes';

export const CREATURE_LOOPS: Record<string, CreatureLoop> = {
  spider: SPIDER_IDLE,
  darkelf: DARKELF_IDLE,
  basilisk: BASILISK_IDLE,
  goblin: GOBLIN_IDLE,
};
