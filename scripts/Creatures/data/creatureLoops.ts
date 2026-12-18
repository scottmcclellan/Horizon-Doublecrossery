/**
 * Shared types and the lookup for CreatureLoopAnimator. No Horizon imports, so node tests can load this.
 * To add a creature: one import line and one CREATURE_LOOPS entry (see 'spider').
 * Table layout: see CreatureLoop in creatureLoopTypes.ts.
 */
import {SPIDER_IDLE} from './spiderIdle';
import {DARKELF_IDLE} from './darkelfIdle';
import {BASILISK_IDLE} from './basiliskIdle';
import {GOBLIN_IDLE} from './goblinIdle';
import {WYRM_IDLE} from './wyrmIdle';
import {LICH_IDLE} from './lichIdle';
import {SLIME_IDLE} from './slimeIdle';
import {SHRINEGUARDIANS_IDLE} from './shrineGuardiansIdle';
import {THIEF_IDLE} from './thiefIdle';
import {VAMPIRE_IDLE} from './vampireIdle';
import {WIZARD_IDLE} from './wizardIdle';
import {SSARAK_IDLE} from './ssarakIdle';
import {TOAD_IDLE} from './toadIdle';
import {WRAITH_IDLE} from './wraithIdle';
import type {CreatureLoop} from './creatureLoopTypes';

export const CREATURE_LOOPS: Record<string, CreatureLoop> = {
  spider: SPIDER_IDLE,
  darkelf: DARKELF_IDLE,
  basilisk: BASILISK_IDLE,
  goblin: GOBLIN_IDLE,
  wyrm: WYRM_IDLE,
  lich: LICH_IDLE,
  slime: SLIME_IDLE,
  shrineguardians: SHRINEGUARDIANS_IDLE,
  thief: THIEF_IDLE,
  vampire: VAMPIRE_IDLE,
  wizard: WIZARD_IDLE,
  ssarak: SSARAK_IDLE,
  toad: TOAD_IDLE,
  wraith: WRAITH_IDLE,
};
