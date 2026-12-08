/**
 * Tutorial controller (pure TS, no DOM, no timers). Drives the 45 scripted engine steps (script-data.ts) plus the coach-only
 * beats around them (web design-docs/tutorial-script.md), sits in front of the match (every human intent is gated by
 * allowed()), and exposes one observable view object for the screen layer to render.
 *
 * Port of the web src/tutorial/controller.ts. What changed and why is listed in session.ts's header (the list of deviations).
 */
import type { EditionId } from '../data';
import type { MatchEvent } from '../matchController';
import type { GameEvent, GameState, Intent, Seat } from '../types';
import {
  chapterCard,
  coachText,
  finishCard,
  NOTICE_RESTART,
  paceCard,
  type CoachContext,
  type TutorialCard,
} from './coach-text';
import { buildCheckpoint, seatOfId } from './checkpoint';
import { CHAPTER_START_STEP, HUMAN_ID, TUTORIAL_STEPS, type TutorialStep } from './script-data';

export type Chapter = 1 | 2 | 3 | 4;
export const PROGRESS_KEY = 'dc-tutorial-progress';
export const COMPLETED_KEY = 'dc-tutorial-completed';
/** Local-only usage counters (design doc success metrics); never sent anywhere. */
export const STATS_KEY = 'dc-tutorial-stats';

export interface TutorialStats {
  v: 1;
  starts: Record<1 | 2 | 3 | 4, number>;
  completes: Record<1 | 2 | 3 | 4, number>;
  finished: number;
  skipped: number;
  at: number;
}

function emptyStats(): TutorialStats {
  return { v: 1, starts: { 1: 0, 2: 0, 3: 0, 4: 0 }, completes: { 1: 0, 2: 0, 3: 0, 4: 0 }, finished: 0, skipped: 0, at: 0 };
}

/** The stored counters (zeros when none or unreadable). */
export function loadStats(storage: TutorialStorage | null): TutorialStats {
  const out = emptyStats();
  try {
    const raw = storage?.get(STATS_KEY);
    if (!raw) return out;
    const o = JSON.parse(raw) as Partial<TutorialStats>;
    if (o.v !== 1) return out;
    const n = (x: unknown): number => (typeof x === 'number' && Number.isFinite(x) && x >= 0 ? Math.floor(x) : 0);
    for (const c of [1, 2, 3, 4] as const) {
      out.starts[c] = n(o.starts?.[c]);
      out.completes[c] = n(o.completes?.[c]);
    }
    out.finished = n(o.finished);
    out.skipped = n(o.skipped);
    out.at = n(o.at);
  } catch {
    /* unreadable: start from zero */
  }
  return out;
}

/** Small storage seam (a Map in tests; the screen layer adapts Horizon persistence). Absent or throwing storage means no resume, never an error. */
export interface TutorialStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

export function memoryStorage(): TutorialStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v), remove: (k) => void data.delete(k) };
}

/** The chapter to resume at (1 when nothing usable is stored). */
export function loadProgress(storage: TutorialStorage | null): Chapter {
  try {
    const raw = storage?.get(PROGRESS_KEY);
    if (!raw) return 1;
    const p = JSON.parse(raw) as { v?: number; chapter?: number };
    return p.v === 1 && (p.chapter === 2 || p.chapter === 3 || p.chapter === 4) ? p.chapter : 1;
  } catch {
    return 1;
  }
}

export function isCompleted(storage: TutorialStorage | null): boolean {
  try {
    return storage?.get(COMPLETED_KEY) === '1';
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------------------------------------- beats

/**
 * Beats carry symbolic highlights; resolveHighlights() turns them into the abstract target ids the screen maps to its own
 * widgets (see TutorialViewState.highlights). Web ids 'build-popup' and 'swatches' became 'popup' and 'seat:<human>'.
 */
export type Beat =
  | { kind: 'coach'; chapter: Chapter; key: string; highlights: string[]; present?: PresentLevel }
  | { kind: 'player'; chapter: Chapter; key: string; step: number; highlights: string[] }
  | { kind: 'auto'; chapter: Chapter; step: number }
  | { kind: 'chapterEnd'; chapter: Chapter }
  | { kind: 'pace'; chapter: Chapter; key: string; highlights: string[] }
  | { kind: 'finish'; chapter: Chapter; key: string; highlights: string[] };

/**
 * How much of the table's presentation must be over before a beat reached through a game event is shown (only used when the
 * session opts into holdForPresentation): 'idle' (the default) = dice, move, splash, toasts and pop-ups all done; 'queue' = the
 * event steps are done but a pop-up it opened may still be on screen (c3.2 talks about that pop-up).
 */
export type PresentLevel = 'queue' | 'idle';

const chapterOfStep = (n: number): Chapter => TUTORIAL_STEPS[n - 1].chapter;

function highlightsFor(step: TutorialStep): string[] {
  const i = step.intent;
  switch (i.type) {
    case 'roll': return ['action:roll'];
    case 'bribe': return ['action:bribe'];
    case 'buy': return ['action:buy'];
    case 'reinforce': return [i.castle ? 'action:castle' : 'action:reinforce'];
    case 'swing': return ['action:swing'];
    case 'thief': return ['action:thief', `seat:${i.target}`];
    case 'siege': return ['action:siege'];
    case 'pass': return ['action:pass'];
    default: return [];
  }
}

const coach = (chapter: Chapter, key: string, highlights: string[] = [], present?: PresentLevel): Beat => ({
  kind: 'coach', chapter, key: `tut.${key}`, highlights, ...(present ? { present } : {}),
});
const player = (key: string, ...steps: number[]): Beat[] =>
  steps.map((n) => ({ kind: 'player', chapter: chapterOfStep(n), key: `tut.${key}`, step: n - 1, highlights: highlightsFor(TUTORIAL_STEPS[n - 1]) }));
const auto = (...steps: number[]): Beat[] => steps.map((n) => ({ kind: 'auto', chapter: chapterOfStep(n), step: n - 1 }));

/** The whole lesson in order: every one of the 45 engine steps appears exactly once. */
export const BEATS: readonly Beat[] = [
  // A player step that needs a roll first has two beats: the roll ("what to do", key suffix a) and the action. A line that
  // explains an outcome is its own coach beat after the step, shown only once the result is on screen.
  // Chapter 1
  coach(1, 'c1.1', ['board']),
  coach(1, 'c1.2', ['gold']),
  ...player('c1.3a', 1),
  ...player('c1.3', 2),
  ...auto(3, 4, 5, 6),
  ...player('c1.4a', 7),
  ...player('c1.4', 8),
  ...auto(9, 10),
  coach(1, 'c1.5'),
  ...auto(11, 12),
  ...player('c1.5a', 13),
  ...player('c1.5p', 14),
  ...auto(15, 16, 17),
  coach(1, 'c1.6'),
  coach(1, 'c1.7', ['swatches']),
  ...player('c1.8a', 18),
  coach(1, 'c1.8'),
  ...auto(19),
  coach(1, 'c1.9'),
  { kind: 'chapterEnd', chapter: 1 },
  // Chapter 2
  ...auto(20),
  coach(2, 'c2.1'),
  ...player('c2.2a', 21),
  ...player('c2.2', 22),
  ...auto(23),
  ...player('c2.3a', 24),
  coach(2, 'c2.3'),
  ...auto(25, 26),
  ...player('c2.4a', 27),
  ...player('c2.4', 28),
  ...auto(29),
  ...player('c2.5a', 30),
  ...player('c2.5', 31),
  ...player('c2.5b', 32),
  { kind: 'chapterEnd', chapter: 2 },
  // Chapter 3
  ...auto(33),
  ...player('c3.1', 34, 35),
  coach(3, 'c3.2', ['popup'], 'queue'),
  ...auto(36),
  ...player('c3.3', 37),
  coach(3, 'c3.4'),
  coach(3, 'c3.5'),
  ...player('c3.6a', 38),
  ...player('c3.6', 39),
  coach(3, 'c3.7'),
  ...auto(40),
  coach(3, 'c3.8'),
  ...player('c3.9a', 41),
  coach(3, 'c3.9'),
  { kind: 'chapterEnd', chapter: 3 },
  // Chapter 4
  ...auto(42),
  coach(4, 'c4.1'),
  ...player('c4.2a', 43),
  ...player('c4.2', 44),
  ...auto(45),
  coach(4, 'c4.5'),
  { kind: 'pace', chapter: 4, key: 'tut.c4.3', highlights: ['pace-buttons'] },
  { kind: 'finish', chapter: 4, key: 'tut.c4.4', highlights: [] },
];

/** Index in BEATS of each chapter's first beat. */
export const CHAPTER_START_BEAT: Record<Chapter, number> = (() => {
  const out = {} as Record<Chapter, number>;
  for (const c of [1, 2, 3, 4] as const) {
    const first = CHAPTER_START_STEP[c] - 1;
    out[c] = c === 1 ? 0 : BEATS.findIndex((b) => b.kind === 'auto' && b.step === first);
  }
  return out;
})();

/** Stable id of a beat: the coach key without 'tut.' (e.g. 'c1.3a'), 'auto:<step n>', or 'chapterEnd:<chapter>'. */
export function beatId(beat: Beat): string {
  if (beat.kind === 'auto') return `auto:${beat.step + 1}`;
  if (beat.kind === 'chapterEnd') return `chapterEnd:${beat.chapter}`;
  return beat.key.slice(4);
}

// ------------------------------------------------------------------------------------------------- gating

/** True when `intent` is exactly the step's scripted human intent. */
export function allowed(step: TutorialStep, intent: Intent): boolean {
  const want = step.intent;
  if (want.type !== intent.type) return false;
  switch (want.type) {
    case 'bribe': return intent.type === 'bribe' && intent.amount === want.amount;
    case 'reinforce': return intent.type === 'reinforce' && !!intent.castle === !!want.castle;
    case 'swing': return intent.type === 'swing' && intent.dir === want.dir;
    case 'thief': return intent.type === 'thief' && intent.target === want.target;
    case 'siege': return intent.type === 'siege' && intent.from === want.from && intent.to === want.to;
    default: return true;
  }
}

function matchesEvent(e: GameEvent, exp: Record<string, unknown>): boolean {
  const rec = e as unknown as Record<string, unknown>;
  return Object.entries(exp).every(([k, v]) => JSON.stringify(rec[k]) === JSON.stringify(v));
}

/** Every expected event of the step is in the broadcast's events. */
export function stepEventsSeen(step: TutorialStep, events: readonly GameEvent[]): boolean {
  return step.events.every((exp) => events.some((e) => matchesEvent(e, exp)));
}

function hintKeyFor(i: Intent): string {
  switch (i.type) {
    case 'reinforce': return i.castle ? 'hint.castle' : 'hint.reinforce';
    case 'move_choice': return 'hint.next';
    default: return `hint.${i.type}`;
  }
}

// ------------------------------------------------------------------------------------------------- state

export type TutorialEvent =
  | { type: 'chapterComplete'; chapter: Chapter }
  | { type: 'tutorialComplete'; firstTime: boolean }
  | { type: 'exit'; reason: 'skip' | 'exit' | 'play' };

/** What advances the current beat: the player's Next, the one scripted intent, the scripted rivals, a card choice, or nothing (exited). */
export type AdvancedBy = 'next' | 'intent' | 'rivals' | 'choice' | 'none';

/** Everything the screen renders. Replaced (never mutated) on every change. */
export interface TutorialViewState {
  chapter: Chapter;
  beatIndex: number;
  /** Stable beat id, see beatId(). */
  beatId: string;
  /** 'coach' and 'pace' wait for Next / a choice, 'player' for the one expected intent, 'auto' for the rivals, 'chapterEnd' and 'finish' for a card choice. */
  kind: Beat['kind'];
  advancedBy: AdvancedBy;
  /** Script step number (1-45) the beat is waiting on or playing, else null. */
  stepN: number | null;
  coachKey: string | null;
  coachText: string;
  hintText: string | null;
  /** Bumped on every hint so the UI can re-trigger its pulse for a repeated wrong tap. */
  hintNonce: number;
  /**
   * Abstract ids of the parts to highlight: 'board', 'gold', 'sets-badge', 'popup', 'pace-buttons', 'seat:<n>' (a player card;
   * for the thief step the target rival, for c1.7 the human's own swatches), 'action:<kind>' with kind roll | bribe | buy |
   * pass | reinforce | castle | swing | thief | siege ('action:swing' means the Across choice; 'action:siege' the siege
   * target in `expected`). 'space:<index>' is reserved for a board tile (the script does not use it today).
   */
  highlights: string[];
  /** The single intent the player may send now (player beats), else null. */
  expected: Intent | null;
  canNext: boolean;
  canSkipStep: boolean;
  waiting: boolean;
  /** The scripted outcome and the live state disagree: show NOTICE_RESTART (restartChapter() recovers). */
  needsRestart: boolean;
  /** Card to render now (chapter, pace or finish card), else null. */
  card: TutorialCard | null;
  /** Chapter card showing (chapter just completed), else null. */
  chapterCard: Chapter | null;
  completed: boolean;
  /** Learned the Ropes was awarded by this finish (first time only). */
  awarded: boolean;
  exited: boolean;
  /** Why the lesson was left, once exited. */
  exitReason: 'skip' | 'exit' | 'play' | null;
  /** holdForPresentation only: an event just played and the screen has not yet called presented(): no text, no highlight. */
  presenting: boolean;
  /** While presenting: how much of the table's presentation must be over before calling presented(). */
  presentLevel: PresentLevel | null;
  /** Text for the status line of a non-text beat (NOTICE_RESTART when needsRestart is set is the screen's to show). */
  notice: string | null;
}

/** A state the session broadcasts after each applied intent. */
export interface TutorialBroadcast {
  state: GameState;
  events: GameEvent[];
}

/** What the controller needs from the session. */
export interface TutorialPort {
  /** Apply an intent as the human seat (no gating: the controller gated it). ok:false when the engine rejected it. */
  playHuman(intent: Intent): { ok: true; events: MatchEvent[] } | { ok: false; reason: string };
  /** Replace the running game with one built from `state` (restart chapter). */
  restartAt(state: GameState): void;
  currentState(): GameState;
}

export interface ControllerDeps {
  theme: EditionId;
  storage: TutorialStorage | null;
  port: TutorialPort;
  chapter?: Chapter;
  /** Applies the pace picked at c4.3. */
  setPace?: (p: 'normal' | 'fast') => void;
  /** Timestamp source for the progress and stats `at` fields (the web used Date.now; no clock exists in core). Default: 0. */
  now?: () => number;
  /** Awards "Learned the Ropes"; true only the first time. Called before COMPLETED_KEY is written. */
  award?: () => boolean;
  /**
   * Replaces the web's whenPresented/watchdog timers. When true, a beat reached through a game event stays hidden
   * (view.presenting) until the screen calls presented(). Default false: beats show at once and pacing is entirely the
   * screen's business (it simply does not call next()/stepRival() until it has finished showing the last event).
   */
  holdForPresentation?: boolean;
  /** Called whenever a lesson (re)starts (begin, restart chapter/all). */
  onLessonStart?: () => void;
}

export type SubmitResult =
  | { ok: true; events: MatchEvent[] }
  | { ok: false; reason: 'exited' | 'presenting' | 'not_allowed' | 'wrong_beat' | 'engine'; hint: string | null; detail?: string };

export class TutorialController {
  private readonly d: ControllerDeps;
  private readonly listeners = new Set<(s: TutorialViewState) => void>();
  private readonly eventListeners = new Set<(e: TutorialEvent) => void>();
  private beatIndex: number;
  private cursor: number;
  private hintText: string | null = null;
  private hintNonce = 0;
  private needsRestart = false;
  private chapterCard: Chapter | null = null;
  private completed = false;
  private awarded = false;
  private exited = false;
  private exitReason: 'skip' | 'exit' | 'play' | null = null;
  private presenting = false;
  private view: TutorialViewState;

  constructor(deps: ControllerDeps) {
    this.d = deps;
    const c = deps.chapter ?? 1;
    this.beatIndex = CHAPTER_START_BEAT[c];
    this.cursor = CHAPTER_START_STEP[c] - 1;
    this.view = this.build();
  }

  // -------------------------------------------------------------------------------- observation
  getState(): TutorialViewState {
    return this.view;
  }
  subscribe(fn: (s: TutorialViewState) => void): () => void {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  }
  onEvent(fn: (e: TutorialEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => void this.eventListeners.delete(fn);
  }
  /** Index into TUTORIAL_STEPS of the next unconsumed engine step (what the scripted rivals play). */
  get stepCursor(): number {
    return this.cursor;
  }
  get currentBeat(): Beat {
    return BEATS[this.beatIndex];
  }
  /** True while a beat reached through an event is hidden awaiting presented() (holdForPresentation only). */
  get isPresenting(): boolean {
    return this.presenting;
  }
  get isExited(): boolean {
    return this.exited;
  }

  /** Called once the session is running. */
  begin(): void {
    this.d.onLessonStart?.();
    this.bump((st) => void (st.starts[this.currentBeat.chapter] += 1));
    this.publish();
  }

  // -------------------------------------------------------------------------------- input
  /** The one entry for every human intent from the table: gated here, only an allowed one reaches the match. */
  submit(intent: Intent): SubmitResult {
    if (this.exited || (this.completed && this.currentBeat.kind === 'finish')) return { ok: false, reason: 'exited', hint: null };
    const beat = this.currentBeat;
    if (this.presenting) return { ok: false, reason: 'presenting', hint: this.showHint('hint.present') };
    if (beat.kind === 'player') {
      const step = TUTORIAL_STEPS[beat.step];
      if (allowed(step, intent)) {
        this.hintText = null;
        const r = this.d.port.playHuman(intent);
        if (r.ok) return r;
        return { ok: false, reason: 'engine', hint: null, detail: r.reason };
      }
      return { ok: false, reason: 'not_allowed', hint: this.showHint(hintKeyFor(step.intent)) };
    }
    const key = beat.kind === 'auto' ? 'hint.wait' : beat.kind === 'pace' ? 'hint.pace' : beat.kind === 'coach' ? 'hint.next' : 'hint.card';
    return { ok: false, reason: 'wrong_beat', hint: this.showHint(key) };
  }

  /** Next on a coach beat. A second tap after the beat moved on lands on the next beat's own rules (a hint or nothing). */
  next(): void {
    if (this.exited || this.presenting) return;
    if (this.currentBeat.kind === 'coach') this.advance();
  }

  /**
   * holdForPresentation only: the screen has finished showing the event that led to the current beat. Replaces the web's
   * whenPresented callback and its 30 s watchdog (there is no timer here: a screen that never calls this stays on the quiet
   * state, so call it or do not enable holdForPresentation).
   */
  presented(): void {
    if (this.exited || !this.presenting) return;
    this.presenting = false;
    this.arrive(this.currentBeat);
  }

  /** c4.3 choice. */
  choosePace(p: 'normal' | 'fast'): void {
    if (this.exited || this.presenting || this.currentBeat.kind !== 'pace') return;
    this.d.setPace?.(p);
    this.advance();
  }

  /** Continue from a chapter card into the next chapter. */
  continueFromChapter(): void {
    if (this.exited || this.presenting || this.currentBeat.kind !== 'chapterEnd') return;
    this.chapterCard = null;
    this.advance();
    this.bump((st) => void (st.starts[this.currentBeat.chapter] += 1));
  }

  /** Button on the chapter / pace / finish card, by CardChoice id. Unknown ids and cards that are not up are ignored. */
  chooseCard(id: string): void {
    const kind = this.currentBeat.kind;
    if (kind === 'chapterEnd') {
      if (id === 'continue') this.continueFromChapter();
      else if (id === 'stop') this.exit('exit');
      else if (id === 'play') this.exit('play');
    } else if (kind === 'pace') {
      if (id === 'normal' || id === 'fast') this.choosePace(id);
    } else if (kind === 'finish') {
      if (id === 'play') this.exit('play');
      else if (id === 'replay') this.restartAll();
      else if (id === 'exit') this.exit('exit');
    }
  }

  /** Skip this step where harmless: a coach beat just moves on, a player beat plays its scripted intent for the player. */
  skipStep(): void {
    if (this.exited || this.presenting) return;
    const beat = this.currentBeat;
    if (beat.kind === 'coach') this.advance();
    else if (beat.kind === 'player') this.d.port.playHuman(TUTORIAL_STEPS[beat.step].intent);
    else if (beat.kind === 'pace') this.advance();
  }

  /** Rebuild the current chapter from its checkpoint. */
  restartChapter(): void {
    if (this.exited) return;
    this.restartAtChapter(this.currentBeat.chapter);
  }

  /** Restart the whole lesson (also forgets stored progress). */
  restartAll(): void {
    if (this.exited) return;
    this.store((s) => s.remove(PROGRESS_KEY));
    this.completed = false;
    this.restartAtChapter(1);
  }

  /** Leave without completing: never awards, never marks completed. */
  skipTutorial(): void {
    this.leave('skip');
  }

  /** Leave from a card (stop here, or play a real match after finishing). */
  exit(reason: 'exit' | 'play' = 'exit'): void {
    this.leave(reason);
  }

  // -------------------------------------------------------------------------------- match feed
  /** Every state the session produces passes through here, right after an intent was applied (human or scripted rival). */
  onBroadcast(msg: TutorialBroadcast): void {
    const beat = this.currentBeat;
    if ((beat.kind === 'player' || beat.kind === 'auto') && msg.events.length > 0) {
      const step = TUTORIAL_STEPS[beat.step];
      if (beat.step === this.cursor && stepEventsSeen(step, msg.events)) {
        if (!this.matchesScript(step, msg.state)) {
          this.needsRestart = true;
          this.publish();
          return;
        }
        this.cursor += 1;
        this.advance(true);
        return;
      }
    }
    this.publish();
  }

  // -------------------------------------------------------------------------------- internals
  private matchesScript(step: TutorialStep, s: GameState): boolean {
    return (['you', 'ra', 'rb'] as const).every((id, i) => {
      const p = s.players[seatOfId(s, id)];
      if (p.pos !== step.pos[i]) return false;
      const g = step.gold[i];
      return g === null ? p.out === true : p.coins === g;
    });
  }

  /**
   * Move to the next beat. `fromEvent` is true when a game event caused it (a scripted step just played): with
   * holdForPresentation, any beat then waits until the screen calls presented().
   */
  private advance(fromEvent = false): void {
    this.presenting = false;
    this.beatIndex = Math.min(this.beatIndex + 1, BEATS.length - 1);
    this.hintText = null;
    const beat = this.currentBeat;
    if (fromEvent && this.d.holdForPresentation) {
      this.presenting = true;
      this.publish();
      return;
    }
    this.arrive(beat);
  }

  /** The beat is now shown: card bookkeeping, then publish. */
  private arrive(beat: Beat): void {
    if (this.exited) return;
    if (beat.kind === 'chapterEnd') {
      this.chapterCard = beat.chapter;
      const next = (beat.chapter + 1) as Chapter;
      this.store((s) => s.set(PROGRESS_KEY, JSON.stringify({ v: 1, chapter: next, at: this.clock() })));
    }
    this.publish();
    if (beat.kind === 'chapterEnd') {
      this.bump((st) => void (st.completes[beat.chapter] += 1));
      this.emit({ type: 'chapterComplete', chapter: beat.chapter });
    }
    if (beat.kind === 'finish') this.finishLesson();
  }

  private finishLesson(): void {
    let firstTime: boolean;
    if (this.d.award) {
      try {
        firstTime = this.d.award();
      } catch {
        firstTime = false;
      }
    } else firstTime = !isCompleted(this.d.storage);
    this.awarded = firstTime;
    this.completed = true;
    this.store((s) => {
      s.set(COMPLETED_KEY, '1');
      s.remove(PROGRESS_KEY);
    });
    this.bump((st) => {
      st.completes[4] += 1;
      st.finished += 1;
    });
    this.publish();
    this.emit({ type: 'chapterComplete', chapter: 4 });
    this.emit({ type: 'tutorialComplete', firstTime });
  }

  private restartAtChapter(c: Chapter): void {
    this.presenting = false;
    this.beatIndex = CHAPTER_START_BEAT[c];
    this.cursor = CHAPTER_START_STEP[c] - 1;
    this.hintText = null;
    this.needsRestart = false;
    this.chapterCard = null;
    this.completed = false;
    this.awarded = false;
    this.d.onLessonStart?.();
    this.bump((st) => void (st.starts[c] += 1));
    this.d.port.restartAt(buildCheckpoint(c));
    this.publish();
  }

  private leave(reason: 'skip' | 'exit' | 'play'): void {
    if (this.exited) return;
    this.exited = true;
    this.exitReason = reason;
    this.presenting = false;
    if (reason === 'skip') this.bump((st) => void (st.skipped += 1));
    this.publish();
    this.emit({ type: 'exit', reason });
  }

  private showHint(key: string): string {
    this.hintText = coachText(key, this.ctx());
    this.hintNonce += 1;
    this.publish();
    return this.hintText;
  }

  private clock(): number {
    return this.d.now ? this.d.now() : 0;
  }

  private bump(fn: (st: TutorialStats) => void): void {
    this.store((s) => {
      const st = loadStats(s);
      fn(st);
      st.at = this.clock();
      s.set(STATS_KEY, JSON.stringify(st));
    });
  }

  private store(fn: (s: TutorialStorage) => void): void {
    try {
      if (this.d.storage) fn(this.d.storage);
    } catch {
      /* storage denied or full: the lesson still works, it just cannot resume */
    }
  }

  private emit(e: TutorialEvent): void {
    for (const fn of [...this.eventListeners]) fn(e);
  }

  /** Scripted bribe amount at or after the cursor (the minimum shown before any prompt exists). */
  private scriptedBid(): number | undefined {
    for (let i = this.cursor; i < TUTORIAL_STEPS.length; i++) {
      const it = TUTORIAL_STEPS[i].intent;
      if (it.type === 'bribe') return it.amount;
    }
    return undefined;
  }

  private ctx(): CoachContext {
    const state = this.d.port.currentState();
    const prompt = state.prompt;
    const seat: Seat = seatOfId(state, HUMAN_ID);
    return { theme: this.d.theme, state, seat, minBid: prompt && prompt.kind === 'bribe' ? prompt.min : this.scriptedBid() };
  }

  private resolveHighlights(beat: Beat): string[] {
    if (!('highlights' in beat)) return [];
    const human = seatOfId(this.d.port.currentState(), HUMAN_ID);
    // 'swatches' (the human's own set squares) is a seat highlight here.
    return beat.highlights.map((h) => (h === 'swatches' ? `seat:${human}` : h));
  }

  private build(): TutorialViewState {
    const beat = this.currentBeat;
    const base = {
      chapter: beat.chapter,
      beatIndex: this.beatIndex,
      beatId: beatId(beat),
      hintText: this.hintText,
      hintNonce: this.hintNonce,
      needsRestart: this.needsRestart,
      completed: this.completed,
      awarded: this.awarded,
      exited: this.exited,
      exitReason: this.exitReason,
      notice: this.needsRestart ? NOTICE_RESTART : null,
    };
    if (this.presenting) {
      return {
        ...base,
        kind: 'auto',
        advancedBy: 'none',
        stepN: null,
        coachKey: null,
        coachText: '',
        highlights: [],
        expected: null,
        canNext: false,
        canSkipStep: false,
        waiting: true,
        card: null,
        chapterCard: null,
        presenting: beat.kind !== 'auto',
        presentLevel: beat.kind === 'player' || beat.kind === 'auto' ? 'queue' : beat.kind === 'coach' && beat.present ? beat.present : 'idle',
      };
    }
    const key = beat.kind === 'auto' || beat.kind === 'chapterEnd' ? null : beat.key;
    let text = '';
    try {
      text = key ? coachText(key, this.ctx()) : '';
    } catch {
      text = '';
    }
    const step = beat.kind === 'player' || beat.kind === 'auto' ? beat.step : null;
    let card: TutorialCard | null = null;
    if (!this.exited) {
      if (beat.kind === 'chapterEnd' && this.chapterCard) card = chapterCard(beat.chapter);
      else if (beat.kind === 'pace') card = paceCard(text);
      else if (beat.kind === 'finish') card = finishCard(text, this.awarded);
    }
    const advancedBy: AdvancedBy = this.exited
      ? 'none'
      : beat.kind === 'coach' ? 'next' : beat.kind === 'player' ? 'intent' : beat.kind === 'auto' ? 'rivals' : 'choice';
    return {
      ...base,
      kind: beat.kind,
      advancedBy,
      stepN: step === null ? null : step + 1,
      coachKey: key,
      coachText: text,
      highlights: this.resolveHighlights(beat),
      expected: beat.kind === 'player' ? TUTORIAL_STEPS[beat.step].intent : null,
      canNext: beat.kind === 'coach',
      canSkipStep: !this.exited && (beat.kind === 'coach' || beat.kind === 'player' || beat.kind === 'pace'),
      waiting: beat.kind === 'auto',
      card,
      chapterCard: this.chapterCard,
      presenting: false,
      presentLevel: null,
    };
  }

  private publish(): void {
    this.view = this.build();
    for (const fn of [...this.listeners]) fn(this.view);
  }
}
