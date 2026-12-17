import { GAME_DATA } from './data';
import { setsOwned, suddenDeathTargetOf } from './rules';
import type { GameState, Prompt, PromptKind, Seat, SetId, Space } from './types';

/*
 * Pure view of a GameState for the phone match screen (plan p2-t3). Layout numbers come from
 * design-docs/match-screen-spec.md section 4 (20-space board only, 1080 x 2340 reference px).
 * Texture keys are strings; resolve them with dcTexture() in the Horizon layer.
 */

/** Reference stage. */
export const STAGE_W = 1080;
export const STAGE_H = 2340;
/** Board region B (spec 4.2). */
export const BOARD_X = 24;
export const BOARD_Y = 564;
export const BOARD_W = 1032;
export const BOARD_H = 1370;
/** 20-space card geometry (spec 4.2 table). */
export const CARD_W = 446;
export const CARD_H = 106;
export const CARD_PITCH = 120;
export const CARD_LEFT_X = 53;
export const CARD_RIGHT_X = 581;
/** Card y for the top row (r = 0). */
export const CARD_TOP_Y = 661;
export const BOARD_SPACES = 20;
const HALF = BOARD_SPACES / 2;

export interface SlotRect {
  index: number;
  x: number;
  y: number;
  w: number;
  h: number;
  column: 'left' | 'right';
}

/** Left column: space 0 at the bottom up to 9 at the top; right column: 10 at the top down to 19 at the bottom. */
export function boardLayout20(): SlotRect[] {
  const out: SlotRect[] = [];
  for (let i = 0; i < BOARD_SPACES; i++) {
    const left = i < HALF;
    const row = left ? HALF - 1 - i : i - HALF;
    out.push({
      index: i,
      x: left ? CARD_LEFT_X : CARD_RIGHT_X,
      y: CARD_TOP_Y + row * CARD_PITCH,
      w: CARD_W,
      h: CARD_H,
      column: left ? 'left' : 'right',
    });
  }
  return out;
}

export interface PawnView {
  seat: Seat;
  color: string;
}

export interface BribeMark {
  seat: Seat;
  amount: number;
  color: string;
  /** Web text: "▲ <amount> <name>". */
  text: string;
}

export interface SpaceView {
  index: number;
  rect: SlotRect;
  /** Sprite key in DcAssets, e.g. "cards_brown_0_640". */
  cardKey: string;
  name: string;
  /** True for the boss chamber (boss board only). */
  isBossChamber: boolean;
  /** Set colour of a property space, else null. */
  setColor: string | null;
  /** "Cost 6g" (property spaces), else null. */
  priceText: string | null;
  /** "Toll 2g" (base set toll, as the web card shows it), else null. */
  tollText: string | null;
  /** Side-card amount: "+2g", "-1g", "Steal 2g", "+1g" tribute, "-1g" move fee; null otherwise. */
  sideText: string | null;
  ownerSeat: Seat | null;
  ownerColor: string | null;
  ownerName: string | null;
  /** Standing top bribe on an unowned set. */
  bribe: BribeMark | null;
  /** 0 or 1: the tile holds a reinforcement (ogre). */
  ogres: number;
  hasCastle: boolean;
  /** Seats standing here (knocked-out players excluded, as in the web). */
  pawns: PawnView[];
  isCurrentPlayerHere: boolean;
  /** Pending Swing choice offers this space as the "across" target. */
  isAcrossTarget: boolean;
}

export interface SeatView {
  seat: Seat;
  name: string;
  color: string;
  gold: number;
  /** Gold with the edition suffix, e.g. "12g". */
  goldText: string;
  setsOwned: number;
  /** Tiles holding an ogre on sets this seat owns (the state does not track unplaced spares). */
  ogresPlaced: number;
  castlesPlaced: number;
  /** Holds a standing top bribe (bribe phase marker). */
  isBribing: boolean;
  isTurn: boolean;
  isLocal: boolean;
  isOut: boolean;
  isAi: boolean;
}

export interface MatchHeader {
  roundText: string;
  turnText: string;
  phaseText: string;
  /** One-line summary of what the current prompt asks (the web "status line"), or ''. */
  promptText: string;
}

export interface MatchView {
  header: MatchHeader;
  spaces: SpaceView[];
  seats: SeatView[];
  /** Seats not yet on the board (pos < 0), in seat order. */
  waitingSeats: Seat[];
  /** Kind of the open prompt when it is the local seat's, else null. */
  prompt: PromptKind | null;
  /** The open prompt itself (same condition as `prompt`). Read-only reference into the state. */
  promptData: Prompt | null;
  /** Local seat is the one who must act now (roll, act or answer a prompt). */
  localToAct: boolean;
  step: GameState['step'];
  suddenDeathTarget: number | null;
}

interface EditionLite {
  moneyPrefix: string;
  moneySuffix: string;
  tollWord: string;
  unit: string;
  lucky: { name: string; bigName: string };
  tough: { name: string; bigName: string };
  thief: { name: string };
  tribute: { name: string };
  swing: { name: string };
  move: { ahead: string; back: string };
  sets: Record<string, { name: string; tiles: string[] }>;
}

function edition(): EditionLite {
  return (GAME_DATA.editions.dungeon ?? Object.values(GAME_DATA.editions)[0]) as unknown as EditionLite;
}

function money(ed: EditionLite, n: number): string {
  return `${ed.moneyPrefix}${n}${ed.moneySuffix}`;
}

function cap(s: string): string {
  return s.length ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

/** Mirrors web ui/card-art.ts cardArtKey (lines 10-17), then maps "<a>-<b>" to the sprite key "cards_<a>_<b>_640". */
export function cardArtKeyOf(sp: Space): string {
  let key: string;
  if (sp.t === 'prop') key = `${sp.g ?? 'prop'}-${sp.k}`;
  else if (sp.t === 'move') key = `side-move-${sp.dir === -1 ? 'back' : 'ahead'}`;
  else if ((sp.t === 'lucky' || sp.t === 'tough') && (sp.amt ?? 0) >= 2) key = `side-${sp.t}-2`;
  else key = `side-${sp.t}`;
  return key;
}

/** Sprite key for a space: web "side-lucky-2" -> "cards_side_lucky_2_640"; "lblue-1" -> "cards_lblue_1_640". */
export function cardSpriteKey(sp: Space): string {
  return `cards_${cardArtKeyOf(sp).replace(/-/g, '_')}_640`;
}

/** Card sprite key tried first for the boss chamber ("cards_boss_<letters of its name>_640"); no such art is registered yet, so the HUD falls back to BOSS_CARD_FALLBACK_KEY. */
export function bossCardKey(name: string): string {
  return `cards_boss_${name.toLowerCase().replace(/[^a-z]/g, '')}_640`;
}
/** Existing single-chamber card image the HUD shows for the boss chamber until its own card art exists. */
export const BOSS_CARD_FALLBACK_KEY = 'cards_s2_0_640';

/** Name of the boss chamber of `s` when `sp` is its tile, else null. */
function bossNameOf(s: GameState, sp: Space): string | null {
  return s.bossChamber !== undefined && sp.t === 'prop' && sp.g === s.bossChamber.set ? s.bossChamber.name : null;
}

/** Sprite key of a space of `s`: the boss chamber gets its own card key (see bossCardKey), everything else cardSpriteKey. */
export function cardSpriteKeyIn(s: GameState, sp: Space): string {
  const boss = bossNameOf(s, sp);
  return boss !== null ? bossCardKey(boss) : cardSpriteKey(sp);
}

function spaceName(ed: EditionLite, sp: Space): string {
  switch (sp.t) {
    case 'prop':
      return (sp.g && (ed.sets[sp.g]?.tiles[sp.k] ?? ed.sets[sp.g]?.name)) || sp.g || 'Property';
    case 'lucky':
      return (sp.amt ?? 0) >= 2 ? ed.lucky.bigName : ed.lucky.name;
    case 'tough':
      return (sp.amt ?? 0) >= 2 ? ed.tough.bigName : ed.tough.name;
    case 'thief':
      return ed.thief.name;
    case 'tribute':
      return ed.tribute.name;
    case 'swing':
      return ed.swing.name;
    case 'move':
      return sp.dir === -1 ? ed.move.back : ed.move.ahead;
  }
}

/** Player-facing chamber name for a board index of this game state, or "chamber N" when the index is not on the board. */
export function chamberNameAt(s: GameState, index: number): string {
  const sp = s.spaces[index];
  return sp === undefined ? `chamber ${index}` : (bossNameOf(s, sp) ?? spaceName(edition(), sp));
}

/** Web ui/theme.ts setPriceToll. */
function setPriceToll(s: GameState, g: SetId): { price: number; toll: number } {
  const c = s.config;
  const size = GAME_DATA.sets[g]?.size ?? 3;
  return size === 1
    ? { price: c.price1, toll: c.rent1 }
    : size === 2
      ? { price: c.price2, toll: c.rent2 }
      : { price: c.price3, toll: c.rent3 };
}

function sideText(ed: EditionLite, s: GameState, sp: Space): string | null {
  switch (sp.t) {
    case 'lucky':
      if (s.config.treasureTable && s.config.treasureTable.length > 0) return `+${Math.min(...s.config.treasureTable)} to +${Math.max(...s.config.treasureTable)}`;
      return sp.amt ? `+${sp.amt}` : null;
    case 'tough':
      return sp.amt ? `−${sp.amt}` : null;
    case 'thief':
      return `Steal ${money(ed, GAME_DATA.thief.steal)}`;
    case 'tribute':
      return `+${s.config.tribute}`;
    case 'move':
      return `−${s.config.moveCost}`;
    default:
      return null;
  }
}

function promptText(ed: EditionLite, s: GameState, p: Prompt): string {
  const setName = (g: SetId): string => (s.bossChamber !== undefined && g === s.bossChamber.set ? s.bossChamber.name : (ed.sets[g]?.name ?? g));
  switch (p.kind) {
    case 'bribe':
      return `Bribe for ${setName(p.set)} (${money(ed, p.min)} to ${money(ed, p.max)})`;
    case 'buy':
      return `Buy ${setName(p.set)} for ${money(ed, p.price)}?`;
    case 'reinforce':
      return `Add ${ed.unit} to ${setName(p.set)} for ${money(ed, p.price)}?`;
    case 'move_choice':
      return `Move to ${bossNameOf(s, s.spaces[p.dest]!) ?? spaceName(ed, s.spaces[p.dest]!)} or stay for ${money(ed, p.cost)}?`;
    case 'swing':
      return 'Swing which way?';
    case 'thief':
      return `Steal up to ${money(ed, p.steal)} from whom?`;
  }
}

/**
 * Pure: reads `state`, never mutates it. Boards of up to 20 spaces are supported: one SpaceView per `state.spaces` entry
 * (index = game space; `rect` is the 20-space layout cell and only meaningful on the full board). Spaces beyond 20 are not supported.
 */
export function buildMatchView(state: GameState, localSeat: Seat): MatchView {
  const ed = edition();
  const rects = boardLayout20();
  const players = state.players;
  const colorOf = (seat: Seat): string => players[seat]?.color ?? '#888';
  const nameOf = (seat: Seat): string => players[seat]?.name ?? '?';

  const spaces: SpaceView[] = [];
  for (let i = 0; i < state.spaces.length && i < BOARD_SPACES; i++) {
    const sp = state.spaces[i]!;
    const g = sp.t === 'prop' ? sp.g : undefined;
    let priceText: string | null = null;
    let tollText: string | null = null;
    let ownerSeat: Seat | null = null;
    let bribe: BribeMark | null = null;
    let hasOgre = 0;
    let hasCastle = false;
    if (g) {
      const pt = setPriceToll(state, g);
      priceText = `Cost ${money(ed, pt.price)}`;
      tollText = `${cap(ed.tollWord)} ${money(ed, pt.toll)}`;
      const o = state.owners[g];
      if (o !== null && o !== undefined && players[o]) ownerSeat = o;
      else {
        const b = state.bribes[g];
        if (b && players[b.who]) {
          bribe = {
            seat: b.who,
            amount: b.amount,
            color: colorOf(b.who),
            text: `▲ ${money(ed, b.amount)} ${nameOf(b.who)}`,
          };
        }
      }
      hasOgre = state.reinforced.includes(i) ? 1 : 0;
      hasCastle = state.castles ? state.castles.includes(i) : false;
    }
    const pawns: PawnView[] = [];
    for (const p of players) if (p.pos === i && !p.out) pawns.push({ seat: p.seat, color: p.color });
    const across = state.step === 'prompt' && state.prompt?.kind === 'swing' && state.prompt.across === i;
    spaces.push({
      index: i,
      rect: rects[i]!,
      cardKey: cardSpriteKeyIn(state, sp),
      name: bossNameOf(state, sp) ?? spaceName(ed, sp),
      isBossChamber: bossNameOf(state, sp) !== null,
      setColor: g ? (GAME_DATA.sets[g]?.color ?? null) : null,
      priceText,
      tollText,
      sideText: g ? null : sideText(ed, state, sp),
      ownerSeat,
      ownerColor: ownerSeat !== null ? colorOf(ownerSeat) : null,
      ownerName: ownerSeat !== null ? nameOf(ownerSeat) : null,
      bribe,
      ogres: hasOgre,
      hasCastle,
      pawns,
      isCurrentPlayerHere: pawns.some((p) => p.seat === state.turn),
      isAcrossTarget: across,
    });
  }

  const briber = new Set<Seat>();
  for (const g of Object.keys(state.bribes)) {
    if (state.owners[g] === null || state.owners[g] === undefined) briber.add(state.bribes[g]!.who);
  }
  const ogresBySeat: Record<number, number> = {};
  const castlesBySeat: Record<number, number> = {};
  for (const t of state.reinforced) {
    const o = state.owners[state.spaces[t]?.g as SetId];
    if (o !== null && o !== undefined) ogresBySeat[o] = (ogresBySeat[o] ?? 0) + 1;
  }
  for (const t of state.castles ?? []) {
    const o = state.owners[state.spaces[t]?.g as SetId];
    if (o !== null && o !== undefined) castlesBySeat[o] = (castlesBySeat[o] ?? 0) + 1;
  }

  const seats: SeatView[] = players.map((p) => ({
    seat: p.seat,
    name: p.name,
    color: p.color,
    gold: p.coins,
    goldText: money(ed, p.coins),
    setsOwned: setsOwned(state, p.seat),
    ogresPlaced: ogresBySeat[p.seat] ?? 0,
    castlesPlaced: castlesBySeat[p.seat] ?? 0,
    isBribing: briber.has(p.seat),
    isTurn: p.seat === state.turn && state.step !== 'over',
    isLocal: p.seat === localSeat,
    isOut: p.out,
    isAi: p.isAi,
  }));

  const cur = players[state.turn];
  const over = state.step === 'over' || state.phase === 'over';
  const turnText = over ? '' : cur ? (state.turn === localSeat ? 'Your turn' : `${cur.name}’s turn`) : '';
  const phaseText = over ? 'Game over' : state.phase === 'bribe' ? 'Bribe phase' : '';
  const mine = state.prompt && state.prompt.seat === localSeat ? state.prompt : null;
  const shown = state.prompt && state.step === 'prompt' ? state.prompt : null;

  return {
    header: {
      roundText: `Round ${state.round} of ${state.config.maxRounds}`,
      turnText,
      phaseText,
      promptText: shown ? promptText(ed, state, shown) : '',
    },
    spaces,
    seats,
    waitingSeats: players.filter((p) => p.pos < 0 && !p.out).map((p) => p.seat),
    prompt: mine ? mine.kind : null,
    promptData: mine,
    localToAct: !over && state.turn === localSeat,
    step: state.step,
    suddenDeathTarget: suddenDeathTargetOf(state),
  };
}
