/**
 * Tutorial session: the scripted lesson as a match-shaped object the Horizon HUD can drive like a normal Match.
 * Port of the web src/tutorial/session.ts, which wrapped a real HostSession with a `decide` seam for the rivals. Here the
 * session owns a plain `Match` (core/matchController.ts) and calls rules.applyIntent itself, so no change to the normal
 * match path was needed (the only edit outside this folder: matchController.commit is now exported). No timers anywhere.
 *
 * HOW THE SCREEN DRIVES IT (same loop shape as a normal match):
 *   const t = new TutorialSession({ storage });            // or startTutorialSession(opts); chapter defaults to the stored one
 *   t.begin();                                              // once
 *   every frame / STEP_SECONDS:
 *     const v = t.view();                                   // beat id, text, hint, highlights, card, flags (render the coach)
 *     buildMatchView(t.match.game, t.match.humanSeat)       // the table, exactly as for a Match
 *     switch (t.awaiting()) {
 *       case 'human':  options = t.humanOptions(); on tap -> r = t.applyHuman(intent); if (!r.ok) show r.hint; else show r.events
 *       case 'rivals': events = t.stepAi();                 // plays the next scripted rival intent; [] when it is not their beat
 *       case 'screen': Next -> t.next(); card -> t.chooseCard(id); (or t.presented() when holdForPresentation)
 *       case 'exited': stop   (the finish card is a 'screen' wait: view().finished is true)
 *     }
 *   Also: t.skipStep(), t.skipTutorial() (after confirmSkipCard()), t.restartChapter(), t.restartAll(), t.exit('exit'|'play').
 *   Events: t.onEvent(e => ...) gets chapterComplete / tutorialComplete / exit. t.view().finished is the end state.
 *
 * DEVIATIONS FROM THE WEB (everything else is a copy; line numbers are in the task report):
 *  - script-data.ts and checkpoint.ts are byte-identical copies (imports already resolve inside scripts/core).
 *  - coach-text.ts: words()/edition()/fmt()/aOrAn()/cap() inlined (no ui layer in core); Theme = EditionId; the text of
 *    tut.c3.2 and hint.next reworded; card texts moved in from coach-ui.ts as data (chapterCard, paceCard, ...).
 *  - controller.ts: no HostSession hold/release, no whenPresented/watchdog/deferred-broadcast machinery (replaced by the
 *    optional holdForPresentation + presented()); no browserTutorialStorage; Date.now replaced by an injected `now`;
 *    console.error on divergence dropped (needsRestart is still set); submit() returns a result with the hint instead of
 *    a boolean; highlight ids renamed to the abstract scheme; view gained beatId, advancedBy, card, notice, exitReason,
 *    presentLevel; chooseCard() added; the chapter-select (welcome back) and skip-confirm cards are data (coach-text.ts).
 *  - session.ts: Match-based instead of HostSession; human is player id 'you' (seat found by id), rivals 'ra'/'rb'.
 */
import type { EditionId } from '../data';
import { commit } from '../matchController';
import type { Acting, Match, MatchEvent, MatchResult } from '../matchController';
import { applyIntent, legalIntents } from '../rules';
import type { GameState, Intent, LegalIntent } from '../types';
import { buildCheckpoint, humanSeatOf, seatOfId } from './checkpoint';
import { welcomeBackCard, type TutorialCard } from './coach-text';
import {
  loadProgress,
  PROGRESS_KEY,
  TutorialController,
  type Chapter,
  type TutorialEvent,
  type TutorialPort,
  type TutorialStorage,
  type TutorialViewState,
} from './controller';
import { HUMAN_ID, TUTORIAL_STEPS } from './script-data';

export interface TutorialSessionOptions {
  storage: TutorialStorage | null;
  theme?: EditionId;
  /** Chapter to start at; default is the stored resume chapter (1 when none). */
  chapter?: Chapter;
  setPace?: (p: 'normal' | 'fast') => void;
  /** Awards the tutorial achievement on finishing; true only the first time. */
  award?: () => boolean;
  onLessonStart?: () => void;
  /** Timestamp source for stored progress/stats (core has no clock). */
  now?: () => number;
  /** Keep a beat hidden until the screen calls presented() (see ControllerDeps.holdForPresentation). */
  holdForPresentation?: boolean;
}

/** Result of applyHuman: ApplyHumanResult plus the coach hint for a refused intent (null when none applies). */
export type TutorialApplyResult = { ok: true; events: MatchEvent[] } | { ok: false; reason: string; hint: string | null };

/** What the screen has to do next. */
export type Awaiting = 'human' | 'rivals' | 'screen' | 'exited';

/** What the screen renders each tick: the controller view plus the derived end flag. */
export interface TutorialView extends TutorialViewState {
  /** The lesson is complete (finish card reached). */
  finished: boolean;
}

export class TutorialSession {
  readonly controller: TutorialController;
  /** The Match-shaped state: game, humanSeat, step, pending. Pass match.game / match.humanSeat to buildMatchView. */
  readonly match: Match;
  private readonly theme: EditionId;

  constructor(opts: TutorialSessionOptions) {
    this.theme = opts.theme ?? 'dungeon';
    const chapter = opts.chapter ?? loadProgress(opts.storage);
    const initial = buildCheckpoint(chapter);
    this.match = { game: initial, humanSeat: humanSeatOf(initial), botRng: initial.players.map(() => 0), step: 0, pending: [] };
    const port: TutorialPort = {
      playHuman: (intent) => this.apply(this.match.humanSeat, intent),
      restartAt: (state) => this.replace(state),
      currentState: () => this.match.game,
    };
    this.controller = new TutorialController({
      theme: this.theme,
      storage: opts.storage,
      port,
      chapter,
      setPace: opts.setPace,
      award: opts.award,
      now: opts.now,
      holdForPresentation: opts.holdForPresentation,
      onLessonStart: opts.onLessonStart,
    });
  }

  /** Call once after construction. */
  begin(): void {
    this.controller.begin();
  }

  // ---------------------------------------------------------------------------- match-shaped surface
  get game(): GameState {
    return this.match.game;
  }
  get humanSeat(): number {
    return this.match.humanSeat;
  }

  /** The seat the engine is waiting on (a Match's whoActs). Null at game end. Use awaiting() to know whether the lesson lets it act. */
  whoActs(): Acting | null {
    const g = this.match.game;
    if (g.step === 'over') return null;
    return { seat: g.turn, human: g.turn === this.match.humanSeat };
  }

  /** Legal intents for the human when the engine is waiting on them, else []. Gating (hints) happens in applyHuman. */
  humanOptions(): LegalIntent[] {
    const a = this.whoActs();
    return a && a.human ? legalIntents(this.match.game, a.seat) : [];
  }

  /** Apply a human intent. Only the scripted intent of a player beat is accepted; anything else returns the coach hint and leaves the game unchanged. */
  applyHuman(intent: Intent): TutorialApplyResult {
    const r = this.controller.submit(intent);
    if (r.ok) return r;
    return { ok: false, reason: r.reason === 'engine' ? r.detail ?? 'illegal intent' : r.reason, hint: r.hint };
  }

  /**
   * One scripted rival intent (the web's `decide` seam). No-op ([]) unless the lesson is on a rivals beat, the
   * presentation hold is off and it is a rival's turn. Named like matchController.stepAi so the HUD loop is shared.
   */
  stepAi(): MatchEvent[] {
    const c = this.controller;
    if (c.isExited || c.isPresenting || c.currentBeat.kind !== 'auto') return [];
    const g = this.match.game;
    if (g.step === 'over') return [];
    const step = TUTORIAL_STEPS[c.stepCursor];
    if (!step) return [];
    const seat = seatOfId(g, step.actor);
    if (g.turn !== seat) throw new Error(`tutorial: no scripted intent for seat ${g.turn} at step cursor ${c.stepCursor}`);
    const r = this.apply(seat, step.intent);
    if (!r.ok) throw new Error(`tutorial step ${step.n} rejected: ${r.reason}`);
    return r.events;
  }

  /** Null while running, else the outcome (the scripted game ends with Rival A knocked out by a toll, the person last standing). */
  result(): MatchResult | null {
    const g = this.match.game;
    if (g.step !== 'over' || g.endReason === null) return null;
    return { winner: g.winner, reason: g.endReason, humanWon: g.winner !== null && g.winner === this.match.humanSeat };
  }

  /** Returns and clears the pending events (also holds those produced by skipStep()). */
  drainEvents(): MatchEvent[] {
    const out = this.match.pending;
    this.match.pending = [];
    return out;
  }

  // ---------------------------------------------------------------------------- tutorial surface
  /** Who the screen should be waiting on right now. */
  awaiting(): Awaiting {
    const c = this.controller;
    if (c.isExited) return 'exited';
    if (c.isPresenting) return 'screen';
    const kind = c.currentBeat.kind;
    if (kind === 'player') return 'human';
    if (kind === 'auto') return 'rivals';
    return 'screen'; // coach line, chapter / pace / finish card
  }

  view(): TutorialView {
    const v = this.controller.getState();
    return { ...v, finished: v.completed };
  }

  /** Next on a coach beat. */
  next(): void {
    this.controller.next();
  }

  /** holdForPresentation only: the screen finished showing the last event. */
  presented(): void {
    this.controller.presented();
  }

  /** Button on the current chapter / pace / finish card (CardChoice.id). */
  chooseCard(id: string): void {
    this.controller.chooseCard(id);
  }

  /** Skip this step: a coach beat moves on, a player beat plays its scripted intent. Returns the events that produced. */
  skipStep(): MatchEvent[] {
    const before = this.match.pending.length;
    this.controller.skipStep();
    return this.match.pending.slice(before);
  }

  /** Leave the lesson without completing it (never awards). Show confirmSkipCard() first. */
  skipTutorial(): void {
    this.controller.skipTutorial();
  }

  exit(reason: 'exit' | 'play' = 'exit'): void {
    this.controller.exit(reason);
  }

  restartChapter(): void {
    this.controller.restartChapter();
  }

  restartAll(): void {
    this.controller.restartAll();
  }

  subscribe(fn: (v: TutorialViewState) => void): () => void {
    return this.controller.subscribe(fn);
  }

  onEvent(fn: (e: TutorialEvent) => void): () => void {
    return this.controller.onEvent(fn);
  }

  // ---------------------------------------------------------------------------- internals
  /** Apply, commit to the match, then tell the controller (the web's transport.broadcast -> controller.onBroadcast). */
  private apply(seat: number, intent: Intent): { ok: true; events: MatchEvent[] } | { ok: false; reason: string } {
    const r = applyIntent(this.match.game, seat, intent);
    if (!r.ok) return { ok: false, reason: r.reason };
    const events = commit(this.match, r.state, r.events);
    this.controller.onBroadcast({ state: r.state, events: r.events });
    return { ok: true, events };
  }

  private replace(state: GameState): void {
    this.match.game = state;
    this.match.step = 0;
    this.match.pending = [];
  }
}

/** Start the lesson (constructs and begins). */
export function startTutorialSession(opts: TutorialSessionOptions): TutorialSession {
  const s = new TutorialSession(opts);
  s.begin();
  return s;
}

/**
 * The "welcome back" card when stored progress exists (chapter 2-4), else null. Its choices: 'resume' -> new session with the
 * default chapter; 'start-over' -> call clearProgress(storage) then start; 'exit' -> leave.
 */
export function resumeCard(storage: TutorialStorage | null): TutorialCard | null {
  const c = loadProgress(storage);
  return c === 1 ? null : welcomeBackCard(c);
}

/** Forget stored progress (the 'start-over' choice). */
export function clearProgress(storage: TutorialStorage | null): void {
  try {
    storage?.remove(PROGRESS_KEY);
  } catch {
    /* storage denied: the lesson still starts at chapter 1 */
  }
}

export { HUMAN_ID };
