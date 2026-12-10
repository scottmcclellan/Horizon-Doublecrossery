import type {MatchView} from './matchView';

/*
 * Pure presentation helpers for the step-by-step pawn move (plan p3-t15). No SDK, no game state is touched:
 * the rules have already resolved the move; the HUD replays it over time from the previous view.
 * Ported from the web presenter (src/ui/script.ts moved(), src/ui/presenter.ts FAST_TIMING): one hop per space of
 * `event.path` (stepMs 150 ms Fast, x1.7 Normal), a hold after the dice land before the first hop (diceLandHoldMs
 * 250 / 425 ms) and a beat after the landing before anything that follows is shown (beatMs 325 / 553 ms).
 */

/** Web FAST_TIMING.stepMs (seconds here). */
export const MOVE_STEP_SECONDS = 0.15;
/** Web FAST_TIMING.diceLandHoldMs. */
export const MOVE_LEAD_SECONDS = 0.25;
/** Web FAST_TIMING.beatMs. */
export const MOVE_TAIL_SECONDS = 0.325;
/** Web NORMAL_SCALE: how much slower the Normal pace is than Fast. */
export const MOVE_NORMAL_SCALE = 1.7;

/** Spaces stepped onto, in order, walking `steps` spaces forward from `from` on a board of `boardLen` spaces.
 *  `from` may be -1 (not on the board yet): the first step then lands on space 0. Wraps past the last space. */
export function stepSpaces(from: number, steps: number, boardLen: number): number[] {
  const out: number[] = [];
  if (!(boardLen > 0) || !(steps > 0)) return out;
  const n = Math.floor(steps);
  for (let k = 1; k <= n; k++) out.push((((from + k) % boardLen) + boardLen) % boardLen);
  return out;
}

/** The part of a 'moved' game event the presentation needs. */
export interface MoveRecord {
  seat: number;
  from: number;
  to: number;
  path: readonly number[];
}

/** One displayed hop: `seat`'s pawn stands on `space`. */
export interface Hop {
  seat: number;
  space: number;
}

/** Ordered hops for one move: the event's own path when it has one, else a forward walk from `from` to `to`
 *  (at least the landing space itself). Spaces outside 0..boardLen-1 are dropped. */
export function hopsFor(m: MoveRecord, boardLen: number): Hop[] {
  let spaces: number[];
  if (m.path.length > 0) spaces = [...m.path];
  else {
    const fwd = (((m.to - m.from) % boardLen) + boardLen) % boardLen;
    spaces = fwd > 0 ? stepSpaces(m.from, fwd, boardLen) : [m.to];
  }
  return spaces.filter((s) => s >= 0 && s < boardLen).map((space) => ({seat: m.seat, space}));
}

/** All hops of one batch of events, in event order. */
export function planHops(moves: readonly MoveRecord[], boardLen: number): Hop[] {
  const out: Hop[] = [];
  for (const m of moves) for (const h of hopsFor(m, boardLen)) out.push(h);
  return out;
}

/** Timing scaled for the pace: Fast = the web's normal speed, Normal = x MOVE_NORMAL_SCALE. */
export function moveTiming(normalPace: boolean): {step: number; lead: number; tail: number} {
  const k = normalPace ? MOVE_NORMAL_SCALE : 1;
  return {step: MOVE_STEP_SECONDS * k, lead: MOVE_LEAD_SECONDS * k, tail: MOVE_TAIL_SECONDS * k};
}

/**
 * Time-driven state machine: lead hold, then hop 1 .. hop n (one per `step` seconds), then a tail hold, then done.
 * `shown` is how many hops are on screen (0 during the lead). One advance() call moves at most one `step` of time, so
 * a long frame can never skip a hop.
 */
export class MoveAnimator {
  readonly hops: readonly Hop[];
  readonly step: number;
  readonly lead: number;
  readonly tail: number;
  private t: number = 0;
  private forced: boolean = false;

  constructor(hops: readonly Hop[], step: number, lead: number, tail: number) {
    this.hops = hops;
    this.step = step > 0 ? step : MOVE_STEP_SECONDS;
    this.lead = lead > 0 ? lead : 0;
    this.tail = tail > 0 ? tail : 0;
  }

  /** Hops on screen right now (0..hops.length). */
  get shown(): number {
    if (this.forced) return this.hops.length;
    if (this.t < this.lead) return 0;
    return Math.min(this.hops.length, Math.floor((this.t - this.lead) / this.step) + 1);
  }

  get done(): boolean {
    return this.forced || this.t >= this.lead + this.hops.length * this.step + this.tail;
  }

  /** The hop the pawn is on now, or null before the first hop. */
  get current(): Hop | null {
    const n = this.shown;
    return n > 0 ? (this.hops[n - 1] ?? null) : null;
  }

  /**
   * How many hop sounds are due by now when each plays `leadS` seconds before its hop is drawn: hop k is due at
   * lead + (k - 1) * step - leadS (the clock starts at 0, so never before the move starts). Capped at the hop count; a finished
   * (forced) move reports none new, so a skipped move stays silent.
   */
  soundsDue(leadS: number): number {
    if (this.forced) return 0;
    const x = this.t + leadS - this.lead;
    if (x < 0) return 0;
    return Math.min(this.hops.length, Math.floor(x / this.step) + 1);
  }

  /** Moves time on by dt seconds (at most one step); true when the number of hops shown changed. */
  advance(dt: number): boolean {
    if (this.done || !(dt > 0)) return false;
    const before = this.shown;
    this.t += Math.min(dt, this.step);
    return this.shown !== before;
  }

  /** Jumps to the end (a newer view arrived, or the match was left). */
  finish(): void {
    this.forced = true;
  }
}

/**
 * Copy of `view` with `seat`'s pawn standing on `space` (null = not on the board: in the waiting strip). Everything else,
 * gold, owners, header, prompts, is left as `view` has it, so a move can be replayed over the view from before it.
 */
export function viewWithPawnAt(view: MatchView, seat: number, space: number | null): MatchView {
  const color = view.seats.find((s) => s.seat === seat)?.color ?? '#888';
  const turnSeat = view.seats.find((s) => s.isTurn)?.seat;
  const spaces = view.spaces.map((sp) => {
    const rest = sp.pawns.filter((p) => p.seat !== seat);
    const pawns = sp.index === space ? [...rest, {seat, color}] : rest;
    return pawns.length === sp.pawns.length && pawns.every((p, i) => p === sp.pawns[i])
      ? sp
      : {...sp, pawns, isCurrentPlayerHere: turnSeat !== undefined && pawns.some((p) => p.seat === turnSeat)};
  });
  const rest = view.waitingSeats.filter((s) => s !== seat);
  const waitingSeats = space === null && view.waitingSeats.includes(seat) ? [...view.waitingSeats] : rest;
  return {...view, spaces, waitingSeats};
}
