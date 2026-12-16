/** Shrine Guardians, Idle_still loop. Plain data, no Horizon imports. Layout: see CreatureLoop in creatureLoopTypes.ts.
 * Baked from design-docs/tiles/models/shrine-guardians-parts/shrineguardians_keyframes.json. Both rotation tracks are empty
 * (rest pose); only the orb moves, by position. */
import type {CreatureLoop} from './creatureLoopTypes';

export const SHRINEGUARDIANS_IDLE: CreatureLoop = {
  pivots: ['base', 'orb'],
  posPivots: ['orb'],
  seconds: 4,
  times: [0, 0.1333, 0.2667, 0.4, 0.5333, 0.6667, 0.8, 0.9333, 1.0667, 1.2, 1.3333, 1.4667, 1.6, 1.7333, 1.8667, 2, 2.1333, 2.2667, 2.4, 2.5333, 2.6667, 2.8, 2.9333, 3.0667, 3.2, 3.3333, 3.4667, 3.6, 3.7333, 3.8667, 4],
  rot: [
    [],
    [],
  ],
  pos: [
    [0, 0, 0, 0, 0.0015, 0, 0, 0.0028, 0, 0, 0.0041, 0, 0, 0.0052, 0, 0, 0.0061, 0, 0, 0.0067, 0, 0, 0.007, 0, 0, 0.007, 0, 0, 0.0067, 0, 0, 0.0061, 0, 0, 0.0052, 0, 0, 0.0041, 0, 0, 0.0028, 0, 0, 0.0015, 0, 0, 0, 0, 0, -0.0015, 0, 0, -0.0028, 0, 0, -0.0041, 0, 0, -0.0052, 0, 0, -0.0061, 0, 0, -0.0067, 0, 0, -0.007, 0, 0, -0.007, 0, 0, -0.0067, 0, 0, -0.0061, 0, 0, -0.0052, 0, 0, -0.0041, 0, 0, -0.0028, 0, 0, -0.0015, 0, 0, 0, 0],
  ],
};
