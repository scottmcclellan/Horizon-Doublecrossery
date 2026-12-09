/**
 * DcFeedback: Doublecrossery's shared feedback helper. Game code calls dcFeedback('<event name>') and the matching
 * phone haptic and sound effect play together, honouring the Options settings (Music and Sound volume sliders, Haptics toggle).
 *
 * Event names (DcFeedbackName): introTileLanded, buttonTap, siegeWon, siegeLost, setBought, doublecross, dieRoll, pawnStep.
 * An unknown name does nothing and never throws.
 *
 * Settings live here (module state, client side); DcAudio.ts plays the music loop and saves the settings in a player variable.
 * This file imports no other Dc script, so DcMenu, DcHud and DcGameComponent can all import it.
 */
import {AudioEmitterType, AudioService, HapticLocation, HapticsService, SoundAsset} from 'meta/worlds';
import type {HapticClip, Vec3} from 'meta/worlds';

export type DcFeedbackName = 'introTileLanded' | 'buttonTap' | 'siegeWon' | 'siegeLost' | 'setBought' | 'doublecross' | 'dieRoll' | 'pawnStep';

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
/** Spatial range of the intro thud at its tile (m). */
const THUD_MIN_MAX_M = {x: 4, y: 40};

// ---- Haptic clips: six distinct feels (time in ms, amplitude and frequency 0..1). ----
const HAPTICS: Record<DcFeedbackName, HapticClip> = {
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
};

/** Options for one feedback call. */
export interface DcFeedbackOptions {
  /** World position of a sound that comes from something on the table (the intro thud plays spatially there). */
  position?: Vec3;
  /** false plays the haptic only (the sound already played or is thinned out). */
  sound?: boolean;
  /** false plays the sound only (the haptic fires separately, e.g. at the tile's actual contact). */
  haptic?: boolean;
}

/**
 * Plays the named event's haptic and sound together. Unknown names do nothing. Never throws.
 */
export function dcFeedback(name: string, options?: DcFeedbackOptions): void {
  if (!Object.prototype.hasOwnProperty.call(HAPTICS, name)) return;
  const key = name as DcFeedbackName;
  if (options?.haptic !== false && isFxOn('haptics')) {
    try {
      HapticsService.get().playOneShot(HapticLocation.BothHands, HAPTICS[key]);
    } catch (error: unknown) {
      logOnce(error);
    }
  }
  if (options?.sound !== false && isFxOn('sfx') && !soundFailed) {
    try {
      const pos = options?.position;
      AudioService.get().playOneShotAsset(
        pos != null
          ? {soundAsset: soundFor(key), emitterType: AudioEmitterType.Spatial, position: pos, minMaxDistance: THUD_MIN_MAX_M as never, playVolume: VOLUMES[key] * fxLevelFraction('sfx')}
          : {soundAsset: soundFor(key), emitterType: AudioEmitterType.NonSpatial, playVolume: VOLUMES[key] * fxLevelFraction('sfx')},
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
}

/**
 * Maps one match event to its feedback for the human player: siege won or lost on either side of the siege,
 * the human buying a set, and a doublecrossery on the human's set. Other events play nothing.
 */
export function dcMatchEventFeedback(e: DcFeedbackMatchEvent, humanSeat: number): void {
  try {
    if (e.type === 'siege') {
      if (e.seat === humanSeat) dcFeedback(e.win === true ? 'siegeWon' : 'siegeLost');
      else if (e.defender === humanSeat) dcFeedback(e.win === true ? 'siegeLost' : 'siegeWon');
    } else if (e.type === 'bought') {
      if (e.seat === humanSeat) dcFeedback('setBought');
    } else if (e.type === 'doublecross') {
      if (e.seat === humanSeat) dcFeedback('doublecross');
    }
  } catch (error: unknown) {
    logOnce(error);
  }
}
