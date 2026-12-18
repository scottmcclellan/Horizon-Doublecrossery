/**
 * DcFeedback: Doublecrossery's shared feedback helper. Game code calls dcFeedback('<event name>') and the matching
 * phone haptic and sound effect play together, honouring the Options settings (Music and Sound volume sliders, Haptics toggle).
 *
 * Event names (DcFeedbackName): the eight with haptics (introTileLanded ... pawnStep) and the sound-only ones (diceSettle ... sideChamber).
 * An unknown name does nothing and never throws.
 *
 * Settings live here (module state, client side); DcAudio.ts plays the music loop and saves the settings in a player variable.
 * This file imports no other Dc script, so DcMenu, DcHud and DcGameComponent can all import it.
 */
import {AudioEmitterType, AudioService, HapticLocation, HapticsService, SoundAsset} from 'meta/worlds';
import type {HapticClip, Vec3} from 'meta/worlds';

export type DcFeedbackName =
  | 'introTileLanded' | 'buttonTap' | 'siegeWon' | 'siegeLost' | 'setBought' | 'doublecross' | 'dieRoll' | 'pawnStep'
  | 'diceSettle' | 'bribe' | 'outbid' | 'bribesSettle' | 'tollPaid' | 'tollEarned' | 'castleIncome' | 'ogreAdded' | 'castleBuilt'
  | 'siegeStart' | 'thief' | 'robbed' | 'chainSwing' | 'lucky' | 'knockedOut' | 'boardWon' | 'runLost' | 'popupOpen' | 'payout'
  | 'marketBuy' | 'powerUp' | 'roundStart' | 'mapOpen' | 'bailout' | 'sideChamber';

// ---- Tuning: sound volumes (linear, 1 = as recorded). The music sits at DC_MUSIC_VOLUME (DcAudio.ts), well under these. ----
const VOL_THUD = 1.0;
const VOL_TAP = 0.7;
const VOL_SIEGE_WON = 1.1;
const VOL_SIEGE_LOST = 0.9;
const VOL_SET_BOUGHT = 1.0;
const VOL_DOUBLECROSS = 1.0;
/** Dice rattle and clatter (marketplace clip, quiet at -24 LUFS, so lifted). */
const VOL_DIE_ROLL = 1.4;
/** Pawn hop tap: kept subtle, it plays on every tile a pawn crosses. */
const VOL_PAWN_STEP = 0.35;
/** Short ticks. */
const VOL_DICE_SETTLE = 0.7;
const VOL_ROUND_START = 0.7;
const VOL_SIDE_CHAMBER = 0.7;
/** Rendered 1-2 dB quiet by the owner, so lifted by about 15 percent. */
const VOL_POPUP_OPEN = 0.8;
const VOL_BRIBE = 1.15;
const VOL_MARKET_BUY = 1.15;
const VOL_CASTLE_INCOME = 1.15;
const VOL_MAP_OPEN = 1.15;
/** Coins and actions. */
const VOL_ACTION = 1.0;
/** Big moments. */
const VOL_BIG = 1.1;
/** A rival's action plays at this share of the person's volume. */
export const DC_RIVAL_VOLUME_SCALE = 0.45;
/** Spatial range of the intro thud at its tile (m). */
const THUD_MIN_MAX_M = {x: 4, y: 40};

// ---- Haptic clips: six distinct feels (time in ms, amplitude and frequency 0..1). ----
const HAPTICS: Partial<Record<DcFeedbackName, HapticClip>> = {
  // Heavy low thud: one hard low transient with a short body that dies fast.
  introTileLanded: {
    amplitudeEnvelope: [{timeMs: 0, value: 0.9}, {timeMs: 60, value: 0.5}, {timeMs: 140, value: 0}],
    frequencyEnvelope: [{timeMs: 0, value: 0.15}, {timeMs: 140, value: 0.05}],
    transients: [{timeMs: 0, amplitude: 1.0, frequency: 0.2}],
  },
  // Gentle click: one light, crisp tick.
  buttonTap: {
    amplitudeEnvelope: [{timeMs: 0, value: 0.2}, {timeMs: 25, value: 0}],
    frequencyEnvelope: [{timeMs: 0, value: 0.8}, {timeMs: 25, value: 0.8}],
    transients: [{timeMs: 0, amplitude: 0.35, frequency: 0.8}],
  },
  // Siege won: strong rising swell that peaks in a bright hit.
  siegeWon: {
    amplitudeEnvelope: [{timeMs: 0, value: 0.2}, {timeMs: 350, value: 1.0}, {timeMs: 450, value: 0.6}, {timeMs: 600, value: 0}],
    frequencyEnvelope: [{timeMs: 0, value: 0.25}, {timeMs: 350, value: 0.9}, {timeMs: 600, value: 0.7}],
    transients: [{timeMs: 350, amplitude: 1.0, frequency: 0.9}],
  },
  // Siege lost: two heavy falling pulses, the second weaker.
  siegeLost: {
    amplitudeEnvelope: [
      {timeMs: 0, value: 0.9},
      {timeMs: 150, value: 0},
      {timeMs: 230, value: 0.6},
      {timeMs: 480, value: 0},
    ],
    frequencyEnvelope: [{timeMs: 0, value: 0.35}, {timeMs: 480, value: 0.05}],
    transients: [
      {timeMs: 0, amplitude: 1.0, frequency: 0.25},
      {timeMs: 230, amplitude: 0.65, frequency: 0.1},
    ],
  },
  // Set bought: two crisp satisfying beats, like coins set down.
  setBought: {
    amplitudeEnvelope: [{timeMs: 0, value: 0.4}, {timeMs: 60, value: 0}, {timeMs: 120, value: 0.5}, {timeMs: 200, value: 0}],
    frequencyEnvelope: [{timeMs: 0, value: 0.6}, {timeMs: 200, value: 0.7}],
    transients: [
      {timeMs: 0, amplitude: 0.7, frequency: 0.6},
      {timeMs: 120, amplitude: 0.9, frequency: 0.7},
    ],
  },
  // Doublecrossery: a sly, sharp triple flick that builds, then a quick sting.
  doublecross: {
    amplitudeEnvelope: [{timeMs: 0, value: 0.3}, {timeMs: 120, value: 0.8}, {timeMs: 180, value: 0.2}, {timeMs: 300, value: 0}],
    frequencyEnvelope: [{timeMs: 0, value: 1.0}, {timeMs: 300, value: 0.85}],
    transients: [
      {timeMs: 0, amplitude: 0.5, frequency: 1.0},
      {timeMs: 50, amplitude: 0.7, frequency: 1.0},
      {timeMs: 100, amplitude: 1.0, frequency: 1.0},
    ],
  },
  // Die roll: a light irregular rattle of small ticks, ending on two firmer knocks as the die lands.
  dieRoll: {
    amplitudeEnvelope: [{timeMs: 0, value: 0.15}, {timeMs: 500, value: 0.2}, {timeMs: 700, value: 0}],
    frequencyEnvelope: [{timeMs: 0, value: 0.9}, {timeMs: 700, value: 0.6}],
    transients: [
      {timeMs: 0, amplitude: 0.3, frequency: 0.9},
      {timeMs: 90, amplitude: 0.25, frequency: 0.95},
      {timeMs: 170, amplitude: 0.35, frequency: 0.85},
      {timeMs: 280, amplitude: 0.3, frequency: 0.9},
      {timeMs: 400, amplitude: 0.4, frequency: 0.8},
      {timeMs: 560, amplitude: 0.7, frequency: 0.6},
      {timeMs: 680, amplitude: 0.5, frequency: 0.5},
    ],
  },
  // Pawn step: the faintest tick, felt more than noticed.
  pawnStep: {
    amplitudeEnvelope: [{timeMs: 0, value: 0.08}, {timeMs: 20, value: 0}],
    frequencyEnvelope: [{timeMs: 0, value: 0.7}, {timeMs: 20, value: 0.7}],
    transients: [{timeMs: 0, amplitude: 0.15, frequency: 0.7}],
  },
};

// ---- Settings (Options): Music and Sound volume levels 0..DC_VOL_STEPS (sliders), Haptics on/off. ----
export type DcFxKind = 'music' | 'sfx' | 'haptics';
/** Slider steps: level 0 is off, DC_VOL_STEPS is full. */
export const DC_VOL_STEPS = 10;
/** Default levels for a player who never saved: music at 3 of 10 (30%), sound at full. */
export const DC_MUSIC_DEFAULT_LEVEL = 3;
export const DC_SFX_DEFAULT_LEVEL = 10;
let musicLevel = DC_MUSIC_DEFAULT_LEVEL;
let sfxLevel = DC_SFX_DEFAULT_LEVEL;
let hapticsOn = true;
/** Listeners get fromUser = true for a tap in Options, false when the saved settings arrive. */
const fxListeners: Array<(fromUser: boolean) => void> = [];

function clampLevel(n: number): number {
  return Math.max(0, Math.min(DC_VOL_STEPS, Math.round(n)));
}

export function isFxOn(kind: DcFxKind): boolean {
  if (kind === 'music') return musicLevel > 0;
  if (kind === 'sfx') return sfxLevel > 0;
  return hapticsOn;
}

/** 0..1 slider fraction of a volume setting. */
export function fxLevelFraction(kind: 'music' | 'sfx'): number {
  return (kind === 'music' ? musicLevel : sfxLevel) / DC_VOL_STEPS;
}

export function fxLevel(kind: 'music' | 'sfx'): number {
  return kind === 'music' ? musicLevel : sfxLevel;
}

/**
 * Settings as one saved number: 1000 + music*100 + sfx*10 + haptics (1 on, 0 off).
 * Values below 1000 are the old on/off bitmask (bit 1 music, 2 sound, 4 haptics) and are converted on load.
 */
export function fxEncoded(): number {
  return 1000 + musicLevel * 100 + sfxLevel * 10 + (hapticsOn ? 1 : 0);
}

export function decodeFx(v: number): {music: number; sfx: number; haptics: boolean} {
  const n = Math.floor(v);
  if (n >= 1000) {
    const r = n - 1000;
    return {music: clampLevel(Math.floor(r / 100)), sfx: clampLevel(Math.floor((r % 100) / 10)), haptics: r % 10 !== 0};
  }
  const m = n & 7; // old bitmask
  return {
    music: (m & 1) !== 0 ? DC_MUSIC_DEFAULT_LEVEL : 0,
    sfx: (m & 2) !== 0 ? DC_SFX_DEFAULT_LEVEL : 0,
    haptics: (m & 4) !== 0,
  };
}

/** A slider tap: sets one volume level at once and tells every listener (menu, music, the save). */
export function setFxLevel(kind: 'music' | 'sfx', level: number): void {
  const l = clampLevel(Number.isFinite(level) ? level : 0);
  if (l === (kind === 'music' ? musicLevel : sfxLevel)) return; // the slider echoing a value set from script
  if (kind === 'music') musicLevel = l;
  else sfxLevel = l;
  console.log(`[DcFx] ${kind} level=${l}`);
  for (const fn of fxListeners) fn(true);
}

/** The Haptics toggle tap. */
export function toggleFx(kind: DcFxKind): void {
  if (kind !== 'haptics') {
    setFxLevel(kind, isFxOn(kind) ? 0 : DC_VOL_STEPS);
    return;
  }
  hapticsOn = !hapticsOn;
  console.log(`[DcFx] ${kind}=${isFxOn(kind) ? 'on' : 'off'}`);
  for (const fn of fxListeners) fn(true);
}

/** The saved settings arrived (DcAudio): applies them without writing them back. */
export function applySavedFx(encoded: number): void {
  const d = decodeFx(encoded);
  if (d.music === musicLevel && d.sfx === sfxLevel && d.haptics === hapticsOn) return;
  musicLevel = d.music;
  sfxLevel = d.sfx;
  hapticsOn = d.haptics;
  console.log(`[DcFx] loaded music=${musicLevel} sfx=${sfxLevel} haptics=${hapticsOn}`);
  for (const fn of fxListeners) fn(false);
}

export function onFxChanged(fn: (fromUser: boolean) => void): void {
  fxListeners.push(fn);
}

export function fxLabel(kind: DcFxKind): string {
  if (kind === 'haptics') return `Haptics: ${hapticsOn ? 'On' : 'Off'}`;
  const l = fxLevel(kind);
  const name = kind === 'music' ? 'Music' : 'Sound';
  return `${name}: ${l === 0 ? 'Off' : `${l * 10}%`}`;
}

// ---- Sounds: each SoundAsset path is written straight into its line (the build only accepts literal paths). ----
const sounds: Partial<Record<DcFeedbackName, SoundAsset>> = {};
let soundFailed = false;

function soundFor(name: DcFeedbackName): SoundAsset {
  const cached = sounds[name];
  if (cached !== undefined) return cached;
  let s: SoundAsset;
  switch (name) {
    case 'introTileLanded':
      s = new SoundAsset('trashbyrdsteam/stone-thud_ogg_75e89752@stone-thud.ogg');
      break;
    case 'buttonTap':
      s = new SoundAsset('@Audio/Sfx/Click/meta/FBsfx_UI_Click_Warm/FBsfx_UI_Click_Warm.wav');
      break;
    case 'siegeWon':
      s = new SoundAsset('@Audio/Sfx/SiegeWon.wav');
      break;
    case 'siegeLost':
      s = new SoundAsset('@Audio/Sfx/SiegeLost.wav');
      break;
    case 'setBought':
      s = new SoundAsset('@Audio/Sfx/SetBought.wav');
      break;
    case 'dieRoll':
      s = new SoundAsset('@Audio/Sfx/DiceRoll/meta/FBsfx_Dice_ShakeCup/FBsfx_Dice_ShakeCup.wav');
      break;
    case 'pawnStep':
      s = new SoundAsset('@Audio/Sfx/PawnStep/meta/sfxlib_rck_PebbleHit_01/sfxlib_rck_PebbleHit_01.wav');
      break;
    case 'diceSettle':
      s = new SoundAsset('@Audio/Sfx/DiceSettle.wav');
      break;
    case 'bribe':
      s = new SoundAsset('@Audio/Sfx/Bribe.wav');
      break;
    case 'outbid':
      s = new SoundAsset('@Audio/Sfx/Outbid.wav');
      break;
    case 'bribesSettle':
      s = new SoundAsset('@Audio/Sfx/BribesSettle.wav');
      break;
    case 'tollPaid':
      s = new SoundAsset('@Audio/Sfx/TollPaid.wav');
      break;
    case 'tollEarned':
      s = new SoundAsset('@Audio/Sfx/TollEarned.wav');
      break;
    case 'castleIncome':
      s = new SoundAsset('@Audio/Sfx/CastleIncome.wav');
      break;
    case 'ogreAdded':
      s = new SoundAsset('@Audio/Sfx/OgreAdded.wav');
      break;
    case 'castleBuilt':
      s = new SoundAsset('@Audio/Sfx/CastleBuilt.wav');
      break;
    case 'siegeStart':
      s = new SoundAsset('@Audio/Sfx/SiegeStart.wav');
      break;
    case 'thief':
      s = new SoundAsset('@Audio/Sfx/Thief.wav');
      break;
    case 'robbed':
      s = new SoundAsset('@Audio/Sfx/Robbed.wav');
      break;
    case 'chainSwing':
      s = new SoundAsset('@Audio/Sfx/ChainSwing.wav');
      break;
    case 'lucky':
      s = new SoundAsset('@Audio/Sfx/Lucky.wav');
      break;
    case 'knockedOut':
      s = new SoundAsset('@Audio/Sfx/KnockedOut.wav');
      break;
    case 'boardWon':
      s = new SoundAsset('@Audio/Sfx/BoardWon.wav');
      break;
    case 'runLost':
      s = new SoundAsset('@Audio/Sfx/RunLost.wav');
      break;
    case 'popupOpen':
      s = new SoundAsset('@Audio/Sfx/PopupOpen.wav');
      break;
    case 'payout':
      s = new SoundAsset('@Audio/Sfx/Payout.wav');
      break;
    case 'marketBuy':
      s = new SoundAsset('@Audio/Sfx/MarketBuy.wav');
      break;
    case 'powerUp':
      s = new SoundAsset('@Audio/Sfx/PowerUp.wav');
      break;
    case 'roundStart':
      s = new SoundAsset('@Audio/Sfx/RoundStart.wav');
      break;
    case 'mapOpen':
      s = new SoundAsset('@Audio/Sfx/MapOpen.wav');
      break;
    case 'bailout':
      s = new SoundAsset('@Audio/Sfx/Bailout.wav');
      break;
    case 'sideChamber':
      s = new SoundAsset('@Audio/Sfx/SideChamber.wav');
      break;
    default:
      s = new SoundAsset('@Audio/Sfx/Doublecross.wav');
      break;
  }
  sounds[name] = s;
  return s;
}

const VOLUMES: Record<DcFeedbackName, number> = {
  introTileLanded: VOL_THUD,
  buttonTap: VOL_TAP,
  siegeWon: VOL_SIEGE_WON,
  siegeLost: VOL_SIEGE_LOST,
  setBought: VOL_SET_BOUGHT,
  doublecross: VOL_DOUBLECROSS,
  dieRoll: VOL_DIE_ROLL,
  pawnStep: VOL_PAWN_STEP,
  diceSettle: VOL_DICE_SETTLE,
  bribe: VOL_BRIBE,
  outbid: VOL_ACTION,
  bribesSettle: VOL_ACTION,
  tollPaid: VOL_ACTION,
  tollEarned: VOL_ACTION,
  castleIncome: VOL_CASTLE_INCOME,
  ogreAdded: VOL_ACTION,
  castleBuilt: VOL_ACTION,
  siegeStart: VOL_ACTION,
  thief: VOL_ACTION,
  robbed: VOL_ACTION,
  chainSwing: VOL_ACTION,
  lucky: VOL_ACTION,
  knockedOut: VOL_BIG,
  boardWon: VOL_BIG,
  runLost: VOL_BIG,
  popupOpen: VOL_POPUP_OPEN,
  payout: VOL_ACTION,
  marketBuy: VOL_MARKET_BUY,
  powerUp: VOL_ACTION,
  roundStart: VOL_ROUND_START,
  mapOpen: VOL_MAP_OPEN,
  bailout: VOL_ACTION,
  sideChamber: VOL_SIDE_CHAMBER,
};

/** Options for one feedback call. */
export interface DcFeedbackOptions {
  /** World position of a sound that comes from something on the table (the intro thud plays spatially there). */
  position?: Vec3;
  /** false plays the haptic only (the sound already played or is thinned out). */
  sound?: boolean;
  /** false plays the sound only (the haptic fires separately, e.g. at the tile's actual contact). */
  haptic?: boolean;
  /** Multiplies the sound volume (a rival's action plays at DC_RIVAL_VOLUME_SCALE). Default 1. */
  volumeScale?: number;
}

/**
 * Plays the named event's haptic and sound together. Unknown names do nothing. Never throws.
 */
export function dcFeedback(name: string, options?: DcFeedbackOptions): void {
  if (!Object.prototype.hasOwnProperty.call(VOLUMES, name)) return;
  const key = name as DcFeedbackName;
  const clip = HAPTICS[key];
  if (clip !== undefined && options?.haptic !== false && isFxOn('haptics')) {
    try {
      HapticsService.get().playOneShot(HapticLocation.BothHands, clip);
    } catch (error: unknown) {
      logOnce(error);
    }
  }
  if (options?.sound !== false && isFxOn('sfx') && !soundFailed) {
    try {
      const pos = options?.position;
      const vol = VOLUMES[key] * (options?.volumeScale ?? 1) * fxLevelFraction('sfx');
      AudioService.get().playOneShotAsset(
        pos != null
          ? {soundAsset: soundFor(key), emitterType: AudioEmitterType.Spatial, position: pos, minMaxDistance: THUD_MIN_MAX_M as never, playVolume: vol}
          : {soundAsset: soundFor(key), emitterType: AudioEmitterType.NonSpatial, playVolume: vol},
      );
    } catch (error: unknown) {
      soundFailed = true; // a failed sound never blocks the game
      logOnce(error);
    }
  }
}

let logged = false;
function logOnce(error: unknown): void {
  if (logged) return;
  logged = true;
  console.log(`[DcFx] feedback failed ${error instanceof Error ? error.message : String(error)}`);
}

/** The few match-event fields the feedback reads (matches core MatchEvent without importing it). */
export interface DcFeedbackMatchEvent {
  type: string;
  seat?: number | null;
  defender?: number | null;
  win?: boolean;
  owner?: number | null;
  previous?: number | null;
  target?: number | null;
  set?: string;
  castle?: boolean;
  across?: boolean;
  settled?: readonly unknown[];
  payers?: ReadonlyArray<{seat: number}>;
}

/** True when this seat was knocked out or bailed out in the step (that sound outranks its toll, fee or theft sound). */
function wentOut(step: readonly DcFeedbackMatchEvent[], seat: number | null | undefined): boolean {
  return step.some((x) => (x.type === 'knocked_out' || x.type === 'bailout') && x.seat === seat);
}

/** A die roll or die landing: the sound always plays at full volume; the haptic fires only for the person's own roll, never an AI player's. */
export function dcRollFeedback(name: 'dieRoll' | 'introTileLanded', mine: boolean): void {
  dcFeedback(name, {haptic: mine});
}

/** Plays a sound for the person at full volume, or for a rival at DC_RIVAL_VOLUME_SCALE and without a haptic. */
function playFor(name: DcFeedbackName, mine: boolean): void {
  if (mine) dcFeedback(name);
  else dcFeedback(name, {volumeScale: DC_RIVAL_VOLUME_SCALE, haptic: false});
}

/**
 * Maps one match event to its feedback. `step` is every event of the same step (default: just this one); it keeps
 * one moment to one sound: a toll, fee or theft that knocks a player out plays KnockedOut only, a game_over in the
 * step leaves the end sound to the end panel, and an own bribe that outbids the person plays Outbid instead of Bribe.
 * The person gets siege, set, bribe, toll, castle, thief, lucky, bailout and side-chamber sounds; a rival's bribe, set,
 * ogre, castle, thief and toll play at DC_RIVAL_VOLUME_SCALE. Other events play nothing.
 */
export function dcMatchEventFeedback(e: DcFeedbackMatchEvent, humanSeat: number, step?: readonly DcFeedbackMatchEvent[]): void {
  try {
    const all = step ?? [e];
    const mine = e.seat === humanSeat;
    if (e.type === 'siege') {
      if (e.seat === humanSeat) dcFeedback(e.win === true ? 'siegeWon' : 'siegeLost');
      else if (e.defender === humanSeat) dcFeedback(e.win === true ? 'siegeLost' : 'siegeWon');
    } else if (e.type === 'bought') {
      playFor('setBought', mine);
    } else if (e.type === 'doublecross') {
      if (mine) dcFeedback('doublecross');
    } else if (e.type === 'bribed') {
      const raised = all.find((x) => x.type === 'bribe_raised' && x.seat === e.seat && x.set === e.set);
      if (!mine && raised !== undefined && raised.previous === humanSeat) dcFeedback('outbid');
      else playFor('bribe', mine);
    } else if (e.type === 'phase_ended') {
      if (e.settled !== undefined && e.settled.length > 0) dcFeedback('bribesSettle');
    } else if (e.type === 'toll_paid') {
      if (wentOut(all, e.seat)) return;
      if (mine) dcFeedback('tollPaid');
      else if (e.owner === humanSeat) dcFeedback('tollEarned');
      else playFor('tollEarned', false);
    } else if (e.type === 'fee_paid') {
      if (mine && !wentOut(all, e.seat)) dcFeedback('tollPaid');
    } else if (e.type === 'castle_income') {
      if (mine) dcFeedback('castleIncome');
    } else if (e.type === 'reinforced') {
      playFor(e.castle === true ? 'castleBuilt' : 'ogreAdded', mine);
    } else if (e.type === 'thief') {
      if (e.target === null || e.target === undefined || wentOut(all, e.target)) return;
      if (e.target === humanSeat) dcFeedback('robbed');
      else playFor('thief', mine);
    } else if (e.type === 'lucky') {
      if (mine) dcFeedback('lucky');
    } else if (e.type === 'tribute') {
      const involved = mine || (e.payers !== undefined && e.payers.some((p) => p.seat === humanSeat));
      if (involved && !all.some((x) => x.type === 'knocked_out' || x.type === 'bailout')) dcFeedback('sideChamber');
    } else if (e.type === 'tough') {
      if (mine && !wentOut(all, e.seat)) dcFeedback('sideChamber');
    } else if (e.type === 'moved') {
      if (e.across === true) dcFeedback('chainSwing');
    } else if (e.type === 'bailout') {
      if (mine) dcFeedback('bailout');
    } else if (e.type === 'knocked_out') {
      if (!all.some((x) => x.type === 'game_over')) dcFeedback('knockedOut');
    }
  } catch (error: unknown) {
    logOnce(error);
  }
}
