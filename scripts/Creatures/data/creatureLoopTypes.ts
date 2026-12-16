/**
 * The CreatureLoop table type. Types only, no imports, so data files and creatureLoops.ts can share it without an import cycle.
 * Table layout (same as KoboldShapeAnimator): times = key times in seconds (last = loop length, pose equals the first).
 * rot[i] belongs to pivots[i]: empty = holds rest, 4 numbers = constant, else 4 numbers (x, y, z, w) per key.
 * pos[i] belongs to posPivots[i]: offset in metres added to the rest position, 3 numbers = constant, else 3 per key.
 */
export interface CreatureLoop {
  pivots: string[];
  posPivots: string[];
  seconds: number;
  times: number[];
  rot: number[][];
  pos: number[][];
}
