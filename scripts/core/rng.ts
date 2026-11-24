/**
 * Small seeded PRNG (mulberry32). The whole engine draws from one generator whose
 * 32-bit state lives in `GameState.rng`, so a snapshot/restore continues the same
 * sequence of deals, turn order and dice.
 */

export interface Rng {
  /** Float in [0, 1). */
  next(): number;
  /** Integer in [1, sides] inclusive. */
  rollDie(sides: number): number;
  /** Returns a shuffled copy (Fisher-Yates, same loop as the prototype). */
  shuffled<T>(items: readonly T[]): T[];
  getState(): number;
  setState(state: number): void;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function (): number {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0;
  let gen = mulberry32(state);
  const rng: Rng = {
    next(): number {
      const value = gen();
      state = (state + 0x6d2b79f5) >>> 0;
      return value;
    },
    rollDie(sides: number): number {
      return Math.floor(rng.next() * sides) + 1;
    },
    shuffled<T>(items: readonly T[]): T[] {
      const a = items.slice();
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(rng.next() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    },
    getState(): number {
      return state;
    },
    setState(next: number): void {
      state = next >>> 0;
      gen = mulberry32(state);
    },
  };
  return rng;
}
