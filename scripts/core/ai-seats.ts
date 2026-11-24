/**
 * AI seats: how the platform's room-level AI seats (`init_result.room.aiSeats`) become engine players.
 * Pure (no DOM, no SDK).
 *
 * What the shell lets a game declare about AI seats: nothing. Every seat carries the shell's fixed options
 * (tier, strategy, clairvoyant); a game cannot add or rename options. So the host's persona choice rides on
 * the shell's "Strategy" select: a strategy in `GAME_DATA.aiSeats.strategyPersonas` picks that persona, and
 * "random" (the shell's default) uses the bot-seat table's default persona for the seat's position. The tier
 * and clairvoyant options have no meaning in this game and are ignored. Names come from the edition's bot-seat
 * table (they change with the room's theme), by the AI seat's position among the AI seats.
 */
import { GAME_DATA, type EditionId } from './data';

export interface AiSeatInfo {
  /** Platform AI seat id (`ai_...`): the engine player id. */
  id: string;
  /** Shell strategy value ('random' when absent or unknown). */
  strategy: string;
}

/** Keeps only well-formed seats (an object with a non-empty string id), in order, without duplicates. */
export function parseAiSeats(raw: unknown): AiSeatInfo[] {
  if (!Array.isArray(raw)) return [];
  const out: AiSeatInfo[] = [];
  const seen = new Set<string>();
  for (const s of raw) {
    if (!s || typeof s !== 'object') continue;
    const r = s as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({ id: r.id, strategy: typeof r.strategy === 'string' ? r.strategy : 'random' });
  }
  return out;
}

/** The persona for the `index`-th AI seat with this shell strategy. */
export function personaFor(strategy: string, index: number): string {
  const mapped = GAME_DATA.aiSeats.strategyPersonas[strategy];
  if (mapped && GAME_DATA.personas[mapped]) return mapped;
  const table = GAME_DATA.botSeats;
  return table[index % table.length].persona;
}

/** The edition's bot name for the `index`-th AI seat. */
export function aiNameFor(index: number, theme: EditionId): string {
  const table = GAME_DATA.botSeats;
  return table[index % table.length].names[theme];
}

export interface AiPlayerSpec {
  id: string;
  name: string;
  isAi: true;
  persona: string;
}

export function buildAiPlayers(seats: AiSeatInfo[], theme: EditionId): AiPlayerSpec[] {
  return seats.map((s, i) => ({
    id: s.id,
    name: aiNameFor(i, theme),
    isAi: true as const,
    persona: personaFor(s.strategy, i),
  }));
}
