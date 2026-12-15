/**
 * Single-player match controller: one human seat against AI seats. Pure (no timers, no SDK); the screen layer
 * drives it by asking whoActs(), then applyHuman() or stepAi().
 *
 * STYLE: every function MUTATES the `Match` object in place (including replacing `match.game` with the engine's
 * next state) and returns the events it produced. The Match is plain JSON-able data (see saveMatch/loadMatch).
 *
 * Turn model: the engine has exactly one acting seat, `game.turn`, at every step (rolls, sieges, and every prompt
 * incl. bribes, buys, reinforce, swing, thief). No other seat ever responds to a prompt; a bribe prompt is the
 * turn player's own bid. AI seats follow playBotGame: chooseIntent(state, seat, persona, rngs[seat]) with
 * createBotRng(seed, seat) streams, so an AI-only controller game equals playBotGame.
 *
 * Seats: createGame shuffles players, so the human's engine seat (`match.humanSeat`) is generally not the
 * `humanIndex` option (the pre-shuffle index); it is resolved by player id.
 */
import { chooseIntent, createBotRng } from './ai';
import { aiNameFor } from './ai-seats';
import { createRng } from './rng';
import { applyIntent, createGame, legalIntents, restore, snapshot } from './rules';
import type { CreateGameOptions } from './rules';
import type { EndReason, EventType, GameEvent, GameState, Intent, LegalIntent, Seat, Snapshot } from './types';
import type { EditionId, RivalSkill } from './data';

export interface MatchOptions {
  seed: number;
  /** Total seats, 2-4. */
  players: number;
  /** Pre-shuffle index of the human (default 0). */
  humanIndex?: number;
  /** Persona per pre-shuffle index; undefined entries use the ai-seats defaults (the human's entry is optional). */
  personas?: Array<string | undefined>;
  /** Rival skill per pre-shuffle index (like personas); undefined = sharp. Passed to chooseIntent for that seat. */
  skills?: Array<RivalSkill | undefined>;
  humanName?: string;
  /** Edition for AI names (default 'dungeon'). */
  theme?: EditionId;
  starterBoard?: boolean;
  /** Scripted dice consumed before the rng (turns on config.scripted); for pre-seeded openings. */
  diceQueue?: readonly number[];
  /** Pass-through to createGame's `config` (e.g. roguelike power-up overrides). */
  config?: CreateGameOptions['config'] & { rivalNames?: readonly string[] };
  /** Seed for the bot rng streams (default: seed). */
  botSeed?: number;
}

/** One surfaced event. `step` is the match's step counter when it happened; `involvesHuman` says the human is a party. */
export type MatchEvent = {
  [K in EventType]: { kind: K; step: number; involvesHuman: boolean; event: Extract<GameEvent, { type: K }> };
}[EventType];

export interface Match {
  game: GameState;
  /** Engine seat of the human. */
  humanSeat: Seat;
  /** Bot rng states (createRng state numbers) indexed by engine seat. */
  botRng: number[];
  /** Intents applied so far (human + AI). */
  step: number;
  /** Events produced and not yet drained by the screen (drainEvents). */
  pending: MatchEvent[];
  /** Rival skill by player id (createMatch ids AI seats ai<pre-shuffle index>); absent or missing id = sharp. */
  skills?: Record<string, RivalSkill>;
}

export interface MatchResult {
  winner: Seat | null;
  reason: EndReason;
  humanWon: boolean;
}

export interface Acting {
  seat: Seat;
  human: boolean;
}

/**
 * Optional rules a normal match turns on: castles (which pay their owner each pass), Swing Across. Sudden death is
 * removed from this version (games end by knockout or the round cap). Caller-supplied `opts.config` fields override these.
 */
export const CASTLE_PASS_INCOME: number = 1;
export const LIVE_MATCH_CONFIG: NonNullable<CreateGameOptions['config']> = {
  castles: true,
  swingAcross: true,
  suddenDeath: false,
  castlePassIncome: CASTLE_PASS_INCOME,
};

export function createMatch(opts: MatchOptions): Match {
  const n = opts.players;
  if (!Number.isInteger(n) || n < 2 || n > 4) throw new Error('createMatch: players must be 2-4');
  const hi = opts.humanIndex ?? 0;
  if (!Number.isInteger(hi) || hi < 0 || hi >= n) throw new Error('createMatch: humanIndex out of range');
  const theme: EditionId = opts.theme ?? 'dungeon';
  const { rivalNames, ...engineConfig } = opts.config ?? {};
  let aiIdx = 0;
  const players: CreateGameOptions['players'] = [];
  for (let i = 0; i < n; i++) {
    const persona = opts.personas ? opts.personas[i] : undefined;
    if (i === hi) {
      players.push({ id: 'human', name: opts.humanName ?? 'You', isAi: false, ...(persona !== undefined ? { persona } : {}) });
    } else {
      players.push({ id: `ai${i}`, name: rivalNames?.[aiIdx] ?? aiNameFor(aiIdx, theme), isAi: true, ...(persona !== undefined ? { persona } : {}) });
      aiIdx++;
    }
  }
  const game = createGame({
    seed: opts.seed,
    players,
    config: { ...LIVE_MATCH_CONFIG, ...engineConfig },
    starterBoard: opts.starterBoard,
    diceQueue: opts.diceQueue,
  });
  const botSeed = opts.botSeed ?? opts.seed;
  const humanSeat = game.players.find((p) => p.id === 'human')!.seat;
  const skills: Record<string, RivalSkill> = {};
  if (opts.skills) for (let i = 0; i < n; i++) { const k = opts.skills[i]; if (i !== hi && k !== undefined) skills[`ai${i}`] = k; }
  return {
    ...(Object.keys(skills).length > 0 ? { skills } : {}),
    game,
    humanSeat,
    botRng: game.players.map((p) => createBotRng(botSeed, p.seat).getState()),
    step: 0,
    pending: [],
  };
}

/** The seat that must act next, or null at game end. */
export function whoActs(match: Match): Acting | null {
  if (match.game.step === 'over') return null;
  const seat = match.game.turn;
  return { seat, human: seat === match.humanSeat };
}

/** Legal intents for the human when it is their decision, else []. */
export function humanOptions(match: Match): LegalIntent[] {
  const a = whoActs(match);
  return a && a.human ? legalIntents(match.game, a.seat) : [];
}

export type ApplyHumanResult = { ok: true; events: MatchEvent[] } | { ok: false; reason: string };

/** Applies a human intent if it is legal (JSON-equal to a legal option, or a bribe inside the legal range). */
export function applyHuman(match: Match, intent: Intent): ApplyHumanResult {
  const a = whoActs(match);
  if (!a || !a.human) return { ok: false, reason: 'not the human turn' };
  if (!isLegal(legalIntents(match.game, a.seat), intent)) return { ok: false, reason: 'illegal intent' };
  const r = applyIntent(match.game, a.seat, intent);
  if (!r.ok) return { ok: false, reason: r.reason };
  return { ok: true, events: commit(match, r.state, r.events) };
}

/** One AI seat chooses and applies one intent. Returns [] (no-op) if the human must act or the game is over. */
export function stepAi(match: Match): MatchEvent[] {
  const a = whoActs(match);
  if (!a || a.human) return [];
  const g = match.game;
  const persona = g.players[a.seat].persona ?? 'balanced';
  const rng = createRng(0);
  rng.setState(match.botRng[a.seat]);
  const intent = chooseIntent(g, a.seat, persona, rng, match.skills?.[g.players[a.seat].id]);
  match.botRng[a.seat] = rng.getState();
  const r = applyIntent(g, a.seat, intent);
  if (!r.ok) throw new Error(`AI intent rejected: seat=${a.seat} intent=${JSON.stringify(intent)} reason=${r.reason}`);
  return commit(match, r.state, r.events);
}

/** Null while running, else the outcome. */
export function matchResult(match: Match): MatchResult | null {
  const g = match.game;
  if (g.step !== 'over' || g.endReason === null) return null;
  return { winner: g.winner, reason: g.endReason, humanWon: g.winner !== null && g.winner === match.humanSeat };
}

/** Returns and clears the pending events (for screens that did not consume the return values). */
export function drainEvents(match: Match): MatchEvent[] {
  const out = match.pending;
  match.pending = [];
  return out;
}

/** Plain-JSON copy of the match (rules snapshot for the game). */
export interface SavedMatch {
  formatVersion: 1;
  snapshot: Snapshot;
  humanSeat: Seat;
  botRng: number[];
  step: number;
  pending: MatchEvent[];
  skills?: Record<string, RivalSkill>;
}

export function saveMatch(match: Match): SavedMatch {
  return {
    formatVersion: 1,
    snapshot: snapshot(match.game),
    humanSeat: match.humanSeat,
    botRng: match.botRng.slice(),
    step: match.step,
    pending: JSON.parse(JSON.stringify(match.pending)) as MatchEvent[],
    ...(match.skills ? { skills: { ...match.skills } } : {}),
  };
}

export function loadMatch(data: SavedMatch): Match {
  if (!data || data.formatVersion !== 1) throw new Error('unsupported match save');
  // allowScripted keeps a pre-seeded dice queue so a resumed scripted opening behaves identically.
  const game = restore(data.snapshot, { allowScripted: true });
  return {
    game,
    humanSeat: data.humanSeat,
    botRng: data.botRng.slice(),
    step: data.step,
    pending: JSON.parse(JSON.stringify(data.pending)) as MatchEvent[],
    ...(data.skills ? { skills: { ...data.skills } } : {}),
  };
}

/* ---------- internals ---------- */

function isLegal(legal: LegalIntent[], intent: Intent): boolean {
  if (!intent || typeof intent !== 'object') return false;
  if (intent.type === 'bribe') {
    const l = legal.find((x) => x.type === 'bribe');
    return !!l && l.type === 'bribe' && Number.isInteger(intent.amount) && intent.amount >= l.min && intent.amount <= l.max;
  }
  const key = JSON.stringify(intent);
  for (const l of legal) {
    if (l.type === 'siege') {
      if (intent.type === 'siege' && intent.from === l.from && intent.to === l.to) return true;
    } else if (l.type === 'thief') {
      if (intent.type === 'thief' && intent.target === l.target) return true;
    } else if (JSON.stringify(l) === key) {
      return true;
    }
  }
  return false;
}

/** Records an applied intent on the match (also used by core/tutorial/session.ts for scripted intents). */
export function commit(match: Match, next: GameState, events: GameEvent[]): MatchEvent[] {
  match.game = next;
  match.step += 1;
  const out: MatchEvent[] = events.map(
    (e) => ({ kind: e.type, step: match.step, involvesHuman: involves(e, match.humanSeat), event: e }) as MatchEvent,
  );
  for (const m of out) match.pending.push(m);
  return out;
}

/** True when the human seat appears in any seat-bearing field of the event. */
function involves(e: GameEvent, h: Seat): boolean {
  switch (e.type) {
    case 'toll_paid':
      return e.seat === h || e.owner === h;
    case 'grace':
      return e.seat === h || e.owner === h;
    case 'bribe_raised':
      return e.seat === h || e.previous === h;
    case 'thief':
      return e.seat === h || e.target === h;
    case 'tribute':
      return e.seat === h || e.payers.some((p) => p.seat === h);
    case 'siege':
      return e.seat === h || e.defender === h;
    case 'knocked_out':
      return e.seat === h || e.creditor === h;
    case 'bailout':
      return true; // the person's own, or the boss's (the only AI seat that gets one)
    case 'turn_ended':
      return e.seat === h || e.next === h;
    case 'phase_ended':
      return e.settled.some((s) => s.who === h);
    case 'game_over':
      return true;
    case 'timed_out':
      return e.seat === h;
    default:
      return e.seat === h;
  }
}
