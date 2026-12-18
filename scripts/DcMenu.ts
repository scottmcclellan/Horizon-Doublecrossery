/**
 * DcMenu: Doublecrossery's full-screen menu panel script, attached to the DcMenu entity (ScreenSpace CustomUi panel
 * showing UI/DcMenu.xaml). Shown at start; Scrimmage hides it and tells DcHud to start a match.
 *
 * Cross-component pattern (copied from Decathlon): LocalEvent + EventService.sendLocally(evt, payload) to send
 * (GameOverScreen.ts:482), @subscribe(evt, {execution: ExecuteOn.Everywhere}) with the payload as the parameter
 * to receive (LongJumpHud.ts:90). Panel show/hide: CustomUiComponent.isVisible (GameOverScreen.ts:457/466).
 * Both events live here because DcHud imports this file (and this file must not import DcHud).
 */
import type {Maybe, TextureAsset} from 'meta/worlds';
import {dcTexture} from './DcAssets';
import {dcFeedback, fxLabel, fxLevel, onFxChanged, setFxLevel, toggleFx} from './DcFeedback';
import {
  Component,
  CustomUiComponent,
  EventService,
  ExecuteOn,
  LocalEvent,
  NetworkingService,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  OnWorldUpdateEventPayload,
  UiEvent,
  UiViewModel,
  component,
  property,
  serializable,
  subscribe,
  uiViewModel,
} from 'meta/worlds';

@serializable()
export class DcStartScrimmagePayload {
  /** AI opponents, 1 to 3. */
  @property() readonly opponents: number = 1;
}

@serializable()
export class DcMenuEmptyPayload {}

/** DcMenu -> DcHud: start a scrimmage against this many AI opponents. */
export const DcStartScrimmageEvent = new LocalEvent('Dc-StartScrimmage', DcStartScrimmagePayload);
/** DcMenu -> DcHud: open the Gem Store over the title screen (no match is running). DcHud answers Back with DcShowMenuEvent. */
export const DcOpenStoreEvent = new LocalEvent('Dc-OpenStore', DcMenuEmptyPayload);
/** DcMenu -> DcHud: open the Achievements screen over the title screen (no match is running). */
export const DcOpenAchievementsEvent = new LocalEvent('Dc-OpenAchievements', DcMenuEmptyPayload);
/** DcMenu -> DcHud: open the Records screen (lifetime totals; leaderboards later) over the title screen. */
export const DcOpenRecordsEvent = new LocalEvent('Dc-OpenRecords', DcMenuEmptyPayload);
/** DcMenu -> DcHud: start the guided tutorial. */
export const DcStartTutorialEvent = new LocalEvent('Dc-StartTutorial', DcMenuEmptyPayload);
/** DcMenu -> DcHud: start a Dungeon Run; tutorial = board one is forced to the scripted lesson. */
@serializable()
export class DcStartDungeonRunPayload {
  @property() readonly tutorial: boolean = false;
}
export const DcStartDungeonRunEvent = new LocalEvent('Dc-StartDungeonRun', DcStartDungeonRunPayload);
/** DcHud -> DcGameComponent: the board length (spaces) of the match now showing, so the 3D tiles fill only the slots in use. */
@serializable()
export class DcBoardLenPayload {
  @property() readonly boardLen: number = 20;
}
export const DcBoardLenEvent = new LocalEvent('Dc-BoardLen', DcBoardLenPayload);
/** DcHud -> DcGameComponent: the 3D tile template each space wants, one key per space joined by ',' (empty key = no real tile). String payload field precedent: NuxTutorialSeenPayload.variableName. */
@serializable()
export class DcTileKeysPayload {
  @property() readonly keys: string = '';
}
export const DcTileKeysEvent = new LocalEvent('Dc-TileKeys', DcTileKeysPayload);
/** DcHud -> DcGameComponent: the owner of each space, one seat color index per space joined by ',' (-1 = unowned; bids do not count). Drives the 3D liquid slabs. */
@serializable()
export class DcTileOwnersPayload {
  @property() readonly owners: string = '';
}
export const DcTileOwnersEvent = new LocalEvent('Dc-TileOwners', DcTileOwnersPayload);
/** DcHud -> DcGameComponent: the 3D piece each space wants, one token per space joined by ',': '-' none, 'o<c>' ogre, 'c<c>' castle (c = owner seat color index, -1 when unknown). */
@serializable()
export class DcTilePiecesPayload {
  @property() readonly pieces: string = '';
}
export const DcTilePiecesEvent = new LocalEvent('Dc-TilePieces', DcTilePiecesPayload);
/** DcGameComponent -> DcHud: which spaces have a 3D ogre or castle actually standing, one '1' or '0' per space (the HUD hides that slot's 2D sprite only while it is '1'). Empty = none. */
@serializable()
export class DcPiecesStandingPayload {
  @property() readonly standing: string = '';
}
export const DcPiecesStandingEvent = new LocalEvent('Dc-PiecesStanding', DcPiecesStandingPayload);

const TILE_TEMPLATE_KEYS: readonly string[] = [
  'tollgate', 'glowcapden', 'mazegate', 'bullshall', 'hornedthrone',
  'hoardchamber', 'scorchedhall', 'bonethrone', 'soulvault', 'chasmbridge', 'messhall',
  'warroom', 'fightingpit', 'candlenave', 'ritualcircle', 'cryptstairs',
  'assassinsgate', 'bloodfountain', 'bonestacks', 'catacombstairs', 'coffinhall', 'dripcave',
  'eggchamber', 'forgottenshrine', 'fungalarch', 'goblinpit', 'greengrotto', 'junkheap',
  'lamproom', 'minecart', 'mudtunnels', 'oozepit', 'oreshaft', 'ossuary',
  'poisongarden', 'serpentpit', 'shadowcourt', 'silkshaft', 'sporefield', 'stonegarden',
  'webbedhall', 'wizardstower',
  'treasure', 'treasuretrove', 'trap', 'deathtrap', 'thief', 'tribute', 'chainswing', 'cavein',
];

/** Template key for a chamber name: lower-case letters only, or '' when no real tile exists. TILE_TEMPLATE_KEYS is the source of the valid keys and must match TEMPLATES in DcGameComponent.ts. */
export function tileTemplateKey(name: string): string {
  const k = name.toLowerCase().replace(/[^a-z]/g, '');
  return TILE_TEMPLATE_KEYS.indexOf(k) >= 0 ? k : '';
}

/** One creature of the dungeon: the single source of its home chambers (DcGameComponent CREATURES rows read homeKeys from here), its display name for text, and whether it is a beast or monster that eats people (never a human-like creature, undead, statue or boss of unclear kind). Table order is the home-assignment order. */
export type CreatureProfile = {id: string; name: string; eats: boolean; homeKeys: string[]};
export const CREATURE_PROFILES: readonly CreatureProfile[] = [
  {id: 'minotaur', name: 'the Minotaur', eats: true, homeKeys: ['bullshall', 'hornedthrone', 'mazegate']},
  {id: 'ogre', name: 'the Ogre', eats: true, homeKeys: []}, // no home chamber: a 3D ogre stands on a tile only when a player buys an ogre for it
  {id: 'orc', name: 'the Orc', eats: true, homeKeys: ['fightingpit', 'warroom', 'messhall']},
  {id: 'skeleton', name: 'the Skeleton', eats: false, homeKeys: ['ossuary', 'bonestacks', 'catacombstairs']},
  {id: 'spider', name: 'the Giant Spider', eats: true, homeKeys: ['webbedhall', 'eggchamber', 'silkshaft']},
  {id: 'darkelf', name: 'the Dark Elf', eats: false, homeKeys: ['poisongarden', 'shadowcourt', 'assassinsgate']},
  {id: 'basilisk', name: 'the Basilisk', eats: true, homeKeys: ['stonegarden', 'serpentpit']},
  {id: 'kobold', name: 'the Kobold', eats: true, homeKeys: ['oreshaft', 'minecart', 'lamproom']},
  {id: 'goblin', name: 'the Goblin', eats: true, homeKeys: ['mudtunnels', 'goblinpit', 'junkheap']},
  {id: 'wyrm', name: 'the Wyrm', eats: true, homeKeys: ['scorchedhall', 'hoardchamber']},
  {id: 'slime', name: 'the Slime', eats: true, homeKeys: ['oozepit', 'greengrotto', 'dripcave']},
  {id: 'thief', name: 'the Thief', eats: false, homeKeys: ['thief']},
  {id: 'vampire', name: 'the Vampire', eats: false, homeKeys: ['coffinhall', 'bloodfountain']},
  {id: 'wizard', name: 'the Wizard', eats: false, homeKeys: ['wizardstower']},
  {id: 'cultist', name: 'the Cultist', eats: false, homeKeys: ['candlenave', 'ritualcircle', 'cryptstairs']},
  {id: 'shrineguardians', name: 'the Shrine Guardians', eats: false, homeKeys: ['forgottenshrine']},
  {id: 'toad', name: 'the Poison Toad', eats: true, homeKeys: ['sporefield', 'fungalarch', 'glowcapden']},
  {id: 'lich', name: 'the Lich', eats: false, homeKeys: ['bonethrone']},
  {id: 'gorehorn', name: 'Gorehorn', eats: true, homeKeys: ['gorehornthrone']},
  {id: 'ssarak', name: 'Ssarak', eats: true, homeKeys: ['ssaraktomb']}, // monster boss: an eater
  {id: 'frostbight', name: 'Frostbight', eats: true, homeKeys: ['frostbightcitadel']}, // monster boss: an eater
  {id: 'wraith', name: 'the Wraith', eats: true, homeKeys: ['chasmbridge', 'tollgate']}, // creator: the wraith lives in the Chasm Bridge and Toll Gate chambers; owner decision 2026-12-17: the Wraith eats
];

/** Home chamber keys of a creature (the same array every call; do not modify). */
export function creatureHomeKeys(id: string): string[] {
  return CREATURE_PROFILES.find((c) => c.id === id)?.homeKeys ?? [];
}

/** The resident of a chamber key: the first creature whose homeKeys contain it, or null. */
export function creatureHomingOn(key: string): CreatureProfile | null {
  if (key === '') return null;
  return CREATURE_PROFILES.find((c) => c.homeKeys.indexOf(key) >= 0) ?? null;
}
/** DcHud -> DcGameComponent: a new board is starting; the tiles fall in (full = the camera flies over the board too; false = quick drop, camera stays). Sent just before the tile keys. */
@serializable()
export class DcIntroStartPayload {
  @property() readonly full: boolean = true;
}
export const DcIntroStartEvent = new LocalEvent('Dc-IntroStart', DcIntroStartPayload);
/** DcGameComponent -> BoardCamera: camera position and look-at target during the intro; active=false hands the camera back to its normal pose. */
@serializable()
export class DcBoardCamPosePayload {
  @property() readonly px: number = 0;
  @property() readonly py: number = 0;
  @property() readonly pz: number = 0;
  @property() readonly tx: number = 0;
  @property() readonly ty: number = 0;
  @property() readonly tz: number = 0;
  @property() readonly active: boolean = false;
}
export const DcBoardCamPoseEvent = new LocalEvent('Dc-BoardCamPose', DcBoardCamPosePayload);
/** DcGameComponent -> DcHud: the saved string (empty = nothing saved or the load failed). Sent on load and again on DcSaveRequestEvent. */
@serializable()
export class DcSaveLoadedPayload {
  @property() readonly json: string = '';
}
export const DcSaveLoadedEvent = new LocalEvent('Dc-SaveLoaded', DcSaveLoadedPayload);
/** DcHud -> DcGameComponent: store this string (empty clears the save). Writes are coalesced to one per DC_SAVE_MIN_WRITE_S. */
@serializable()
export class DcSaveWritePayload {
  @property() readonly json: string = '';
}
export const DcSaveWriteEvent = new LocalEvent('Dc-SaveWrite', DcSaveWritePayload);
/** DcHud -> DcGameComponent: send DcSaveLoadedEvent again (the HUD may start after the first send). */
@serializable()
export class DcSaveRequestPayload {}
export const DcSaveRequestEvent = new LocalEvent('Dc-SaveRequest', DcSaveRequestPayload);
/** DcHud -> DcGameComponent: abort the running intro (menu shown or HUD watchdog fired): tiles snap to their slots, the camera is released, no DcIntroDoneEvent. */
export const DcIntroAbortEvent = new LocalEvent('Dc-IntroAbort', DcMenuEmptyPayload);
/** DcGameComponent -> DcHud: the intro finished (all tiles landed, camera back at the gameplay pose). */
export const DcIntroDoneEvent = new LocalEvent('Dc-IntroDone', DcMenuEmptyPayload);
/** DcGameComponent -> DcHud: full intro only, INTRO_HUD_FADE_S before the camera settle ends: start fading the HUD in (input still opens on DcIntroDoneEvent). */
export const DcIntroFadeEvent = new LocalEvent('Dc-IntroFade', DcMenuEmptyPayload);
/** DcHud -> DcMenu: a board intro started long enough to read a caption; line2 is its second line. The menu panel shows it until DcIntroFadeEvent, DcIntroDoneEvent or DcIntroAbortEvent. */
@serializable()
export class DcIntroCaptionPayload {
  @property() readonly line2: string = '';
}
export const DcIntroCaptionEvent = new LocalEvent('Dc-IntroCaption', DcIntroCaptionPayload);
export const INTRO_CAPTION_MIN_S = 1.5; // the caption is skipped when the intro is shorter than this

// Intro timeline tuning (seconds, metres). Pure timeline math below so tests can import it without the SDK.
export const DROP_HEIGHT_M = 4; // a tile starts this far above its slot
export const DROP_TIME_S = 0.32; // fall time (ease-in quadratic)
export const STAGGER_S = 0.26; // full intro: one tile every this long
export const QUICK_STAGGER_S = 0.07; // quick intro stagger
export const SLIDE_S = 0.7; // full intro: camera slide from the left column to the right
export const SETTLE_S = 1.1; // full intro: camera eases to the gameplay pose
export const INTRO_HUD_FADE_S = 0.4; // the HUD fades in over this long; DcIntroDoneEvent is sent this long before the camera settle ends (full intro)
/** The intro caption stays this long (seconds), then fades out over CAPTION_FADE_S and is hidden. */
export const CAPTION_HOLD_S = 3;
export const CAPTION_FADE_S = 0.4;
export const INTRO_HUD_FADE_DELAY_S = 0.5; // full intro: the HUD stays hidden this long after DcIntroFadeEvent before its fade starts (fade starts 0.1 s after the camera lands)
export const INTRO_MAX_S = 10; // tiles are snapped to their slots after this long
export const BOUNCE_HEIGHT_M = 0.18; // one bounce after first contact
export const BOUNCE_TIME_S = 0.22; // bounce rise and settle
export const LEAD_IN_S = 0.6; // full intro: camera eases from the gameplay pose to the first fly-over pose before the first drop
export const CREATURE_DELAY_S = 0.15; // creature-drop hook fires this long after a tile's first contact

/** Slots in drop order = board order: left column bottom to top (0..9), then right column top to bottom (10..19). */
export const INTRO_ORDER: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19];

/** Seconds from intro start at which the tile at drop order index `order` (0..19) starts falling. The full intro waits SLIDE_S for the camera slide before the right column. */
export function introDropStartS(order: number, full: boolean): number {
  if (!full) return order * QUICK_STAGGER_S;
  const base = LEAD_IN_S + (order < 10 ? order * STAGGER_S : 9 * STAGGER_S + SLIDE_S + (order - 10) * STAGGER_S);
  return base;
}

/** Tile height above its slot `local` seconds after its drop began: quadratic fall, one bounce after first contact, then exactly 0. */
export function tileDropHeight(local: number): number {
  if (local <= 0) return DROP_HEIGHT_M;
  if (local < DROP_TIME_S) {
    const u = local / DROP_TIME_S;
    return DROP_HEIGHT_M * (1 - u * u);
  }
  const b = (local - DROP_TIME_S) / BOUNCE_TIME_S;
  if (b < 1) return BOUNCE_HEIGHT_M * 4 * b * (1 - b);
  return 0;
}

/** Seconds from intro start until the last tile has landed and finished its bounce. */
export function introTilesEndS(full: boolean): number {
  return introDropStartS(19, full) + DROP_TIME_S + BOUNCE_TIME_S;
}

/** Total intro duration: tiles, plus the camera settle for the full intro. */
export function introTotalS(full: boolean): number {
  return introTilesEndS(full) + (full ? SETTLE_S : 0);
}

/** DcGameComponent -> DcMenu: the menu backdrop (all 20 tiles and the minotaur) is placed, so the load screen can lift. */
export const DcMenuBgReadyEvent = new LocalEvent('Dc-MenuBgReady', DcMenuEmptyPayload);

// Load screen tuning (seconds): extra hold after the backdrop is placed (lets textures stream in), fade length, and a cap so a failed spawn never traps the player.
const LOAD_HOLD_S = 0.8;
const LOAD_FADE_S = 0.6;
const LOAD_MAX_S = 15;
/** Loading bar: fill width in design px, the share it creeps to before the backdrop is ready, creep time constant and smoothing rate. */
const LOAD_BAR_PX = 632;
const LOAD_BAR_PRE_MAX = 0.88;
const LOAD_BAR_TAU_S = 2.2;
const LOAD_BAR_RATE = 6;
/** Seconds each loading phrase shows, and its cross-fade time. */
const LOAD_PHRASE_S = 1.5;
const LOAD_PHRASE_FADE_S = 0.2;
const LOAD_PHRASES = [
  'Releasing monsters...',
  'Stacking the dungeon tiles...',
  'Sharpening the minotaur\'s axe...',
  'Bribing the guards...',
  'Counting stolen gold...',
  'Rattling the bones...',
  'Hiding the treasure...',
  'Plotting betrayals...',
  'Polishing the horns...',
  'Oiling the iron gates...',
  'Loading the dice...',
];

/** DcHud -> DcMenu: show the menu (the HUD hides itself). */
export const DcShowMenuEvent = new LocalEvent('Dc-ShowMenu', DcMenuEmptyPayload);
/** DcMenu -> DcGameComponent: debug bestiary. open=false closes it; step moves to the next (+1) or previous (-1) creature (0 = keep). */
@serializable()
export class DcBestiaryPayload {
  @property() readonly open: boolean = false;
  @property() readonly step: number = 0;
}
export const DcBestiaryEvent = new LocalEvent('Dc-Bestiary', DcBestiaryPayload);
/** DcGameComponent -> DcMenu: the creature the bestiary now shows (name, its home chambers, 1-based index of count). */
@serializable()
export class DcBestiaryInfoPayload {
  @property() readonly name: string = '';
  @property() readonly tiles: string = '';
  @property() readonly index: number = 0;
  @property() readonly count: number = 0;
}
export const DcBestiaryInfoEvent = new LocalEvent('Dc-BestiaryInfo', DcBestiaryInfoPayload);
/** Title taps that open the bestiary, and the window (s) they must fall within. */
const BESTIARY_TAPS = 5;
const BESTIARY_TAP_WINDOW_S = 3;

/** Event pace: 'normal' popups wait for a tap, 'fast' popups dismiss themselves (DcHud). */
export type DcPace = 'normal' | 'fast';

// Session-only module state shared with DcHud; p3-t4 (permanent save) makes both of these persistent.
let paceSetting: DcPace = 'normal';
let tutorialHandled = false;
let lessonDone = false;
let savedRunPending = false;
const paceListeners: Array<() => void> = [];

export function getPace(): DcPace {
  return paceSetting;
}

/** Sets the pace, logs `[DcHud] pace=<value>` and tells every listener (menu and HUD labels) at once. */
export function setPace(p: DcPace): void {
  if (p === paceSetting) return;
  paceSetting = p;
  console.log(`[DcHud] pace=${p}`);
  for (const fn of paceListeners) fn();
}

/** Registers a callback run after every pace change. */
export function onPaceChanged(fn: () => void): void {
  paceListeners.push(fn);
}

/** True once the tutorial was finished, skipped or declined this session (no first-launch offer after that). */
export function isTutorialHandled(): boolean {
  return tutorialHandled;
}

export function markTutorialHandled(): void {
  tutorialHandled = true;
}

/** First-launch tutorial offer (the 'New here?' card before the first Scrimmage). Off since p3-t11: the run starts straight on board one,
 *  which teaches by playing; the guided tutorial stays under the Tutorial / How to play entry. true restores the offer. */
export const TUTORIAL_OFFER_ENABLED = false;

const lessonListeners: Array<() => void> = [];

/** True once board one's lesson was played on this device (DcHud saves it in profile.lessonDone and restores it on load). */
export function isLessonDone(): boolean {
  return lessonDone;
}

export function markLessonDone(): void {
  setLessonDone(true);
}

/** Sets the lesson flag and tells the menu so the Tutorial button follows it. */
export function setLessonDone(v: boolean): void {
  if (lessonDone === v) return;
  lessonDone = v;
  for (const fn of lessonListeners) fn();
}

/** Registers a callback run after the lesson flag changes. */
export function onLessonDoneChanged(fn: () => void): void {
  lessonListeners.push(fn);
}

/** Scrimmage unlocks with the Tutorial button's lesson flag (the first game: lesson played, released or its board ended), not by a pending saved run. */
export function scrimmageUnlocked(): boolean {
  return lessonDone;
}

export const SCRIMMAGE_LOCKED_OPACITY = 0.45;
export const SCRIMMAGE_LOCKED_TEXT = 'Scrimmage unlocks after your first game.';
const LOCK_NOTICE_HOLD_S = 2.2;
const LOCK_NOTICE_FADE_S = 0.4;

/** Tells the menu whether a saved dungeon run is waiting for Play to resume it; the Tutorial button hides meanwhile. */
export function setSavedRunPending(v: boolean): void {
  if (savedRunPending === v) return;
  savedRunPending = v;
  for (const fn of lessonListeners) fn();
}

export function paceLabel(): string {
  return paceSetting === 'fast' ? 'Pace: Fast' : 'Pace: Normal';
}

const onScrimmage = new UiEvent('DcMenu-onScrimmage');
const onDungeonRun = new UiEvent('DcMenu-onDungeonRun');
const onOptions = new UiEvent('DcMenu-onOptions');
const onTutorial = new UiEvent('DcMenu-onTutorial');
const onGemStore = new UiEvent('DcMenu-onGemStore');
const onAchievements = new UiEvent('DcMenu-onAchievements');
const onRecords = new UiEvent('DcMenu-onRecords');
const onBack = new UiEvent('DcMenu-onBack');
const onStart = new UiEvent('DcMenu-onStart');
const onOptionsBack = new UiEvent('DcMenu-onOptionsBack');
const onHowToPlay = new UiEvent('DcMenu-onHowToPlay');
const onPlayers2 = new UiEvent('DcMenu-onPlayers2');
const onPlayers3 = new UiEvent('DcMenu-onPlayers3');
const onPlayers4 = new UiEvent('DcMenu-onPlayers4');
const onModeNormal = new UiEvent('DcMenu-onModeNormal');
const onModeFast = new UiEvent('DcMenu-onModeFast');
/** Slider level payload: the Slider's Value (0..10) as text (a bound double is not passed as a number). */
@serializable()
class DcLevelPayload {
  readonly parameter: string = '';
}
const onMusicLevel = new UiEvent('DcMenu-onMusicLevel', DcLevelPayload);
const onSfxLevel = new UiEvent('DcMenu-onSfxLevel', DcLevelPayload);
const onToggleHaptics = new UiEvent('DcMenu-onToggleHaptics');
const onTitleTap = new UiEvent('DcMenu-onTitleTap');
const onBestiaryPrev = new UiEvent('DcMenu-onBestiaryPrev');
const onBestiaryNext = new UiEvent('DcMenu-onBestiaryNext');
const onBestiaryBack = new UiEvent('DcMenu-onBestiaryBack');

@uiViewModel()
export class DcMenuViewModel extends UiViewModel {
  public showMain: boolean = true;
  /** Debug bestiary (five title taps): creature name, its home chambers and 'n / count'. */
  public showBestiary: boolean = false;
  public bestiaryName: string = '';
  public bestiaryTiles: string = '';
  public bestiaryCount: string = '';
  /** Load screen over the menu at first launch; loadingOpacity fades it out. */
  public showLoading: boolean = true;
  public loadingOpacity: number = 1;
  /** Load screen phrase (rotates every LOAD_PHRASE_S), its fade, and the bar fill width in px (0..LOAD_BAR_PX). */
  public loadingPhrase: string = 'Lighting the torches...';
  public loadingPhraseOpacity: number = 1;
  public loadBarWidth: number = 0;
  public showScrimmage: boolean = false;
  public showOptions: boolean = false;
  /** Tutorial button on the main screen: visible once the lesson has been played. */
  public showTutorial: boolean = false;
  /** Scrimmage button on the main screen: dimmed until the lesson was played (a new player starts on Play). */
  public scrimmageBtnOpacity: number = SCRIMMAGE_LOCKED_OPACITY;
  /** Short notice shown when the locked Scrimmage button is tapped. */
  public showLockNotice: boolean = false;
  public lockNoticeOpacity: number = 1;
  public showHow: boolean = false;
  /** Intro caption over the falling tiles (DcIntroCaptionEvent); the backdrop tint is off while it shows so the tiles stay bright. */
  public showCaption: boolean = false;
  public captionLine2: string = '';
  public showTint: boolean = true;
  public captionOpacity: number = 1;
  public players2Sel: boolean = true;
  public players3Sel: boolean = false;
  public players4Sel: boolean = false;
  public modeNormalSel: boolean = true;
  public modeFastSel: boolean = false;
  /** Options settings (DcFeedback): Music and Sound slider levels 0..10 with labels like 'Music: 70%', Haptics toggle. */
  public showToggles: boolean = true;
  public musicLevel: number = 3;
  public sfxLevel: number = 10;
  public musicLabel: string = 'Music: 30%';
  public sfxLabel: string = 'Sound: 100%';
  public hapticsLabel: string = 'Haptics: On';
  public titleLogo: Maybe<TextureAsset> = null;
  public playBtnImg: Maybe<TextureAsset> = null;
  public scrimmageBtnImg: Maybe<TextureAsset> = null;
  public optionsBtnImg: Maybe<TextureAsset> = null;
  public gemStoreBtnImg: Maybe<TextureAsset> = null;
  public tutorialBtnImg: Maybe<TextureAsset> = null;
  public playBtnPressedImg: Maybe<TextureAsset> = null;
  public scrimmageBtnPressedImg: Maybe<TextureAsset> = null;
  public optionsBtnPressedImg: Maybe<TextureAsset> = null;
  public gemStoreBtnPressedImg: Maybe<TextureAsset> = null;
  public tutorialBtnPressedImg: Maybe<TextureAsset> = null;
  public startBtnImg: Maybe<TextureAsset> = null;
  public startBtnPressedImg: Maybe<TextureAsset> = null;
  public backBtnImg: Maybe<TextureAsset> = null;
  public backBtnPressedImg: Maybe<TextureAsset> = null;
  public howBtnImg: Maybe<TextureAsset> = null;
  public howBtnPressedImg: Maybe<TextureAsset> = null;
  public achIconImg: Maybe<TextureAsset> = null;
  public achIconPressedImg: Maybe<TextureAsset> = null;
  public lbIconImg: Maybe<TextureAsset> = null;
  public lbIconPressedImg: Maybe<TextureAsset> = null;
  public headScrimmageImg: Maybe<TextureAsset> = null;
  public headPlayersImg: Maybe<TextureAsset> = null;
  public headModeImg: Maybe<TextureAsset> = null;
  public headOptionsImg: Maybe<TextureAsset> = null;
  public tile2OffImg: Maybe<TextureAsset> = null;
  public tile2OnImg: Maybe<TextureAsset> = null;
  public tile3OffImg: Maybe<TextureAsset> = null;
  public tile3OnImg: Maybe<TextureAsset> = null;
  public tile4OffImg: Maybe<TextureAsset> = null;
  public tile4OnImg: Maybe<TextureAsset> = null;
  public tileNormalOffImg: Maybe<TextureAsset> = null;
  public tileNormalOnImg: Maybe<TextureAsset> = null;
  public tileFastOffImg: Maybe<TextureAsset> = null;
  public tileFastOnImg: Maybe<TextureAsset> = null;
  public plateWideImg: Maybe<TextureAsset> = null;
  public plateWidePressedImg: Maybe<TextureAsset> = null;
  /** The game's framed panel image (the lesson cards' frame), used by the intro caption. */
  public panelFrameImg: Maybe<TextureAsset> = null;
  /** Achievements / records icons on the main screen. */
  public showAchievements: boolean = true;
  public showLeaderboard: boolean = true;
  /** Tap commands: XAML Buttons bind Command="{Binding events.onX}" (same pattern as DcHud). */
  override readonly events = {
    onScrimmage,
    onDungeonRun,
    onOptions,
    onTutorial,
    onGemStore,
    onAchievements,
    onRecords,
    onBack,
    onStart,
    onOptionsBack,
    onHowToPlay,
    onPlayers2,
    onPlayers3,
    onPlayers4,
    onModeNormal,
    onModeFast,
    onMusicLevel,
    onSfxLevel,
    onToggleHaptics,
    onTitleTap,
    onBestiaryPrev,
    onBestiaryNext,
    onBestiaryBack,
  };
}

@component()
export class DcMenu extends Component {
  private viewModel: DcMenuViewModel = new DcMenuViewModel();
  private customUi: CustomUiComponent | null = null;
  /** Total seats including the human (2 to 4); AI rivals = players - 1. */
  private players: number = 2;
  private mode: DcPace = 'normal';
  /** Load screen clock: time since start, time the backdrop reported ready (-1 = not yet), done once faded. */
  private loadT = 0;
  private loadReadyAt = -1;
  private loadDone = false;
  /** Loading bar fill 0..1, time into the current phrase, and its index (-1 = the opening torches line). */
  private loadBar = 0;
  private phraseT = LOAD_PHRASE_FADE_S;
  private phraseIdx = -1;
  /** Seconds the locked-Scrimmage notice has been up. */
  private lockNoticeAge = 0;
  /** True while the intro caption is up. */
  private captionOn = false;
  private captionAge = 0;
  /** Session clock and the times of recent title taps (bestiary opens on BESTIARY_TAPS within BESTIARY_TAP_WINDOW_S). */
  private clockT = 0;
  private titleTaps: number[] = [];

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      this.customUi = this.entity.getComponent(CustomUiComponent);
      if (!this.customUi) throw new Error('DcMenu entity has no CustomUiComponent');
      this.viewModel = new DcMenuViewModel();
      this.viewModel.titleLogo = dcTexture('uia_title_logo');
      this.viewModel.playBtnImg = dcTexture('uia_btn_play_b');
      this.viewModel.scrimmageBtnImg = dcTexture('uia_btn_scrimmage');
      this.viewModel.optionsBtnImg = dcTexture('uia_btn_options');
      this.viewModel.gemStoreBtnImg = dcTexture('uia_btn_gemstore');
      this.viewModel.tutorialBtnImg = dcTexture('uia_btn_tutorial');
      this.viewModel.playBtnPressedImg = dcTexture('uia_btn_play_pressed_b');
      this.viewModel.scrimmageBtnPressedImg = dcTexture('uia_btn_scrimmage_pressed');
      this.viewModel.optionsBtnPressedImg = dcTexture('uia_btn_options_pressed');
      this.viewModel.gemStoreBtnPressedImg = dcTexture('uia_btn_gemstore_pressed');
      this.viewModel.tutorialBtnPressedImg = dcTexture('uia_btn_tutorial_pressed');
      this.viewModel.startBtnImg = dcTexture('uia_btn_start');
      this.viewModel.startBtnPressedImg = dcTexture('uia_btn_start_pressed');
      this.viewModel.backBtnImg = dcTexture('uia_btn_back');
      this.viewModel.backBtnPressedImg = dcTexture('uia_btn_back_pressed');
      this.viewModel.howBtnImg = dcTexture('uia_btn_howtoplay');
      this.viewModel.howBtnPressedImg = dcTexture('uia_btn_howtoplay_pressed');
      this.viewModel.achIconImg = dcTexture('uia_icon_achievements');
      this.viewModel.achIconPressedImg = dcTexture('uia_icon_achievements_pressed');
      this.viewModel.lbIconImg = dcTexture('uia_icon_leaderboard');
      this.viewModel.lbIconPressedImg = dcTexture('uia_icon_leaderboard_pressed');
      this.viewModel.headScrimmageImg = dcTexture('uia_head_scrimmage');
      this.viewModel.headPlayersImg = dcTexture('uia_head_players');
      this.viewModel.headModeImg = dcTexture('uia_head_mode');
      this.viewModel.headOptionsImg = dcTexture('uia_head_options');
      this.viewModel.tile2OffImg = dcTexture('uia_tile_2_off');
      this.viewModel.tile2OnImg = dcTexture('uia_tile_2_on');
      this.viewModel.tile3OffImg = dcTexture('uia_tile_3_off');
      this.viewModel.tile3OnImg = dcTexture('uia_tile_3_on');
      this.viewModel.tile4OffImg = dcTexture('uia_tile_4_off');
      this.viewModel.tile4OnImg = dcTexture('uia_tile_4_on');
      this.viewModel.tileNormalOffImg = dcTexture('uia_tile_normal_off');
      this.viewModel.tileNormalOnImg = dcTexture('uia_tile_normal_on');
      this.viewModel.tileFastOffImg = dcTexture('uia_tile_fast_off');
      this.viewModel.tileFastOnImg = dcTexture('uia_tile_fast_on');
      this.viewModel.plateWideImg = dcTexture('uia_plate_wide');
      this.viewModel.plateWidePressedImg = dcTexture('uia_plate_wide_pressed');
      this.viewModel.panelFrameImg = dcTexture('uia_panel_frame');
      this.customUi.dataContext = this.viewModel;
      this.refreshFxLabels();
      onFxChanged(() => this.refreshFxLabels());
      this.viewModel.showTutorial = isLessonDone() && !savedRunPending;
      this.viewModel.scrimmageBtnOpacity = scrimmageUnlocked() ? 1 : SCRIMMAGE_LOCKED_OPACITY;
      onLessonDoneChanged(() => {
        this.viewModel.showTutorial = isLessonDone() && !savedRunPending;
        this.viewModel.scrimmageBtnOpacity = scrimmageUnlocked() ? 1 : SCRIMMAGE_LOCKED_OPACITY;
      });
      this.showMenu();
      console.log('[DcLoad] load screen shown');
    } catch (e) {
      this.logError(e);
    }
  }

  @subscribe(DcMenuBgReadyEvent, {execution: ExecuteOn.Everywhere})
  onMenuBgReady(): void {
    if (NetworkingService.get().isServerContext() || this.loadReadyAt >= 0 || this.loadDone) return;
    this.loadReadyAt = this.loadT;
    console.log(`[DcLoad] backdrop ready t=${this.loadT.toFixed(2)}`);
  }

  /** Holds the load screen until the backdrop is ready (or LOAD_MAX_S passes), then fades it out. */
  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onLoadUpdate(ev: OnWorldUpdateEventPayload): void {
    this.tickCaption(ev.deltaTime);
    this.tickLockNotice(ev.deltaTime);
    this.clockT += Math.min(ev.deltaTime, 0.1);
    if (this.loadDone || this.customUi === null) return;
    this.loadT += Math.min(ev.deltaTime, 0.1);
    if (this.loadReadyAt < 0 && this.loadT >= LOAD_MAX_S) {
      this.loadReadyAt = this.loadT;
      console.log('[DcLoad] backdrop not ready, revealing anyway');
    }
    this.updateLoadBarAndPhrase(Math.min(ev.deltaTime, 0.1));
    if (this.loadReadyAt < 0) return;
    const f = (this.loadT - this.loadReadyAt - LOAD_HOLD_S) / LOAD_FADE_S;
    if (f <= 0) return;
    if (f >= 1) {
      this.viewModel.loadingOpacity = 0;
      this.viewModel.showLoading = false;
      this.loadDone = true;
      console.log(`[DcLoad] menu revealed t=${this.loadT.toFixed(2)}`);
      return;
    }
    this.viewModel.loadingOpacity = 1 - f * f * (3 - 2 * f);
  }

  /** Bar creeps toward LOAD_BAR_PRE_MAX while loading, then fills to the end once the backdrop is ready; phrases rotate at random with a short fade. */
  private updateLoadBarAndPhrase(dt: number): void {
    const target =
      this.loadReadyAt >= 0
        ? Math.min(1, LOAD_BAR_PRE_MAX + (1 - LOAD_BAR_PRE_MAX) * ((this.loadT - this.loadReadyAt) / (LOAD_HOLD_S * 0.6)))
        : LOAD_BAR_PRE_MAX * (1 - Math.exp(-this.loadT / LOAD_BAR_TAU_S));
    const rate = this.loadReadyAt >= 0 ? LOAD_BAR_RATE * 2 : LOAD_BAR_RATE;
    this.loadBar += (Math.max(target, this.loadBar) - this.loadBar) * (1 - Math.exp(-rate * dt));
    if (this.loadReadyAt >= 0 && this.loadT - this.loadReadyAt >= LOAD_HOLD_S) this.loadBar = 1;
    this.viewModel.loadBarWidth = Math.round(LOAD_BAR_PX * this.loadBar);

    this.phraseT += dt;
    if (this.phraseT >= LOAD_PHRASE_S) {
      this.phraseT -= LOAD_PHRASE_S;
      let next = Math.floor(Math.random() * LOAD_PHRASES.length);
      if (next === this.phraseIdx) next = (next + 1) % LOAD_PHRASES.length;
      this.phraseIdx = next;
      this.viewModel.loadingPhrase = LOAD_PHRASES[next];
      console.log(`[DcLoad] phrase "${LOAD_PHRASES[next]}" bar=${Math.round(this.loadBar * 100)}%`);
    }
    const edge = Math.min(this.phraseT, LOAD_PHRASE_S - this.phraseT);
    this.viewModel.loadingPhraseOpacity = Math.max(0, Math.min(1, edge / LOAD_PHRASE_FADE_S + 0.15));
  }

  private logError(e: unknown): void {
    console.log(`[DcMenu] ERROR ${e instanceof Error ? e.message : String(e)}`);
  }

  private guard(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      this.logError(e);
    }
  }

  private showScreen(main: boolean, scrimmage: boolean, options: boolean): void {
    this.viewModel.showMain = main;
    this.viewModel.showScrimmage = scrimmage;
    this.viewModel.showOptions = options;
    this.viewModel.showHow = false;
    this.viewModel.showBestiary = false;
  }

  private showMenu(): void {
    if (this.customUi === null) return;
    this.captionOn = false;
    this.viewModel.showCaption = false;
    this.viewModel.showTint = true;
    this.showScreen(true, false, false);
    this.customUi.isVisible = true;
    console.log('[DcMenu] shown');
  }

  private setPlayers(n: number): void {
    this.players = n;
    this.viewModel.players2Sel = n === 2;
    this.viewModel.players3Sel = n === 3;
    this.viewModel.players4Sel = n === 4;
  }

  private setMode(m: DcPace): void {
    this.mode = m;
    this.viewModel.modeNormalSel = m === 'normal';
    this.viewModel.modeFastSel = m === 'fast';
  }

  /** Intro start: the menu panel turns into a caption-only layer over the falling tiles. */
  @subscribe(DcIntroCaptionEvent, {execution: ExecuteOn.Everywhere})
  onIntroCaption(p: DcIntroCaptionPayload): void {
    this.guard(() => {
      if (this.customUi === null) return;
      this.showScreen(false, false, false);
      this.viewModel.captionLine2 = p.line2;
      this.viewModel.showCaption = true;
      this.viewModel.showTint = false;
      this.captionOn = true;
      this.captionAge = 0;
      this.viewModel.captionOpacity = 1;
      this.customUi.isVisible = true;
    });
  }

  /** Caption timer: held CAPTION_HOLD_S, then the bound opacity falls over CAPTION_FADE_S and the layer hides (the intro events hide it sooner and reset this). */
  private tickCaption(dt: number): void {
    if (!this.captionOn) return;
    this.captionAge += Math.min(dt, 0.1);
    const f = (this.captionAge - CAPTION_HOLD_S) / CAPTION_FADE_S;
    if (f <= 0) return;
    if (f >= 1) {
      this.hideCaption();
      return;
    }
    this.viewModel.captionOpacity = 1 - f;
  }

  /** Locked-Scrimmage notice: held LOCK_NOTICE_HOLD_S, then fades over LOCK_NOTICE_FADE_S and hides. */
  private tickLockNotice(dt: number): void {
    if (!this.viewModel.showLockNotice) return;
    this.lockNoticeAge += Math.min(dt, 0.1);
    const f = (this.lockNoticeAge - LOCK_NOTICE_HOLD_S) / LOCK_NOTICE_FADE_S;
    if (f <= 0) return;
    if (f >= 1) {
      this.viewModel.showLockNotice = false;
      this.viewModel.lockNoticeOpacity = 1;
      return;
    }
    this.viewModel.lockNoticeOpacity = 1 - f;
  }

  /** Hides the caption layer; does nothing unless the caption is up, so a visible menu is never touched. */
  private hideCaption(): void {
    if (!this.captionOn || this.customUi === null) return;
    this.captionOn = false;
    this.captionAge = 0;
    this.viewModel.captionOpacity = 1;
    this.viewModel.showCaption = false;
    this.viewModel.showTint = true;
    this.customUi.isVisible = false;
  }

  @subscribe(DcIntroFadeEvent, {execution: ExecuteOn.Everywhere})
  onIntroFadeCaption(): void {
    this.guard(() => this.hideCaption());
  }

  @subscribe(DcIntroDoneEvent, {execution: ExecuteOn.Everywhere})
  onIntroDoneCaption(): void {
    this.guard(() => this.hideCaption());
  }

  @subscribe(DcIntroAbortEvent, {execution: ExecuteOn.Everywhere})
  onIntroAbortCaption(): void {
    this.guard(() => this.hideCaption());
  }

  @subscribe(DcShowMenuEvent, {execution: ExecuteOn.Everywhere})
  onShowMenu(): void {
    this.guard(() => this.showMenu());
  }

  /** Scrimmage button: opens the setup screen (does not start a match). */
  @subscribe(onScrimmage, {execution: ExecuteOn.Everywhere})
  handleScrimmage(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.customUi === null) return;
      if (!scrimmageUnlocked()) {
        this.lockNoticeAge = 0;
        this.viewModel.lockNoticeOpacity = 1;
        this.viewModel.showLockNotice = true;
        return;
      }
      this.setMode(getPace());
      this.showScreen(false, true, false);
      console.log('[DcMenu] scrimmage screen open');
    });
  }

  /** Start on the scrimmage screen: Players = total seats (rivals = players - 1), Mode drives the existing pace setting. */
  @subscribe(onStart, {execution: ExecuteOn.Everywhere})
  handleStart(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.customUi === null || !this.viewModel.showScrimmage) return;
      console.log(`[DcMenu] scrimmage start players=${this.players} mode=${this.mode}`);
      setPace(this.mode);
      this.customUi.isVisible = false;
      this.showScreen(true, false, false);
      EventService.sendLocally(DcStartScrimmageEvent, {opponents: this.players - 1});
    });
  }

  @subscribe(onBack, {execution: ExecuteOn.Everywhere})
  handleBack(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.showScreen(true, false, false));
  }

  @subscribe(onOptions, {execution: ExecuteOn.Everywhere})
  handleOptions(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.showScreen(false, false, true));
  }

  @subscribe(onOptionsBack, {execution: ExecuteOn.Everywhere})
  handleOptionsBack(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.showScreen(true, false, false));
  }

  /** Play: the roguelike Dungeon Run, no tutorial offer, straight onto board one (DcHud plays the lesson the first time). */
  @subscribe(onDungeonRun, {execution: ExecuteOn.Everywhere})
  handleDungeonRun(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.customUi === null) return;
      setPace('normal'); // the run is always played at normal pace, even after a Fast scrimmage
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcStartDungeonRunEvent, {tutorial: false});
    });
  }

  /** Tutorial (shown after the lesson was played): a fresh run whose board one is the scripted lesson. */
  @subscribe(onTutorial, {execution: ExecuteOn.Everywhere})
  handleTutorial(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.customUi === null) return;
      setPace('normal');
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcStartDungeonRunEvent, {tutorial: true});
    });
  }

  /** Gem Store (title screen only): the menu hides exactly as when a match starts and DcHud shows the store panel. */
  @subscribe(onGemStore, {execution: ExecuteOn.Everywhere})
  handleGemStore(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.customUi === null) return;
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcOpenStoreEvent, {});
    });
  }

  /** Achievements icon (title screen only): the menu hides as for the store and DcHud shows the achievements screen. */
  @subscribe(onAchievements, {execution: ExecuteOn.Everywhere})
  handleAchievements(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.customUi === null) return;
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcOpenAchievementsEvent, {});
    });
  }

  /** Records icon (title screen only): DcHud shows the lifetime totals screen. */
  @subscribe(onRecords, {execution: ExecuteOn.Everywhere})
  handleRecords(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.customUi === null) return;
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcOpenRecordsEvent, {});
    });
  }

  private refreshFxLabels(): void {
    this.viewModel.musicLevel = fxLevel('music');
    this.viewModel.sfxLevel = fxLevel('sfx');
    this.viewModel.musicLabel = fxLabel('music');
    this.viewModel.sfxLabel = fxLabel('sfx');
    this.viewModel.hapticsLabel = fxLabel('haptics');
  }

  @subscribe(onMusicLevel, {execution: ExecuteOn.Everywhere})
  handleMusicLevel(payload: DcLevelPayload): void {
    this.guard(() => setFxLevel('music', parseFloat(payload.parameter)));
  }

  @subscribe(onSfxLevel, {execution: ExecuteOn.Everywhere})
  handleSfxLevel(payload: DcLevelPayload): void {
    const before = fxLevel('sfx');
    this.guard(() => setFxLevel('sfx', parseFloat(payload.parameter)));
    if (fxLevel('sfx') !== before) dcFeedback('buttonTap', {}); // a click at the new level, so the player hears it
  }

  @subscribe(onToggleHaptics, {execution: ExecuteOn.Everywhere})
  handleToggleHaptics(): void {
    this.guard(() => toggleFx('haptics'));
    dcFeedback('buttonTap'); // after the toggle, so turning haptics on answers with the click and turning them off is silent to the touch
  }

  @subscribe(onHowToPlay, {execution: ExecuteOn.Everywhere})
  handleHowToPlay(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      this.viewModel.showHow = !this.viewModel.showHow;
      this.viewModel.showToggles = !this.viewModel.showHow;
    });
  }

  @subscribe(onPlayers2, {execution: ExecuteOn.Everywhere})
  handlePlayers2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.setPlayers(2));
  }

  @subscribe(onPlayers3, {execution: ExecuteOn.Everywhere})
  handlePlayers3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.setPlayers(3));
  }

  @subscribe(onPlayers4, {execution: ExecuteOn.Everywhere})
  handlePlayers4(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.setPlayers(4));
  }

  @subscribe(onModeNormal, {execution: ExecuteOn.Everywhere})
  handleModeNormal(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.setMode('normal'));
  }

  @subscribe(onModeFast, {execution: ExecuteOn.Everywhere})
  handleModeFast(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.setMode('fast'));
  }

  /** Title logo taps: five within BESTIARY_TAP_WINDOW_S open the debug bestiary (no tap sound, so the title stays a plain logo). */
  @subscribe(onTitleTap, {execution: ExecuteOn.Everywhere})
  handleTitleTap(): void {
    this.guard(() => {
      if (this.customUi === null || !this.viewModel.showMain || this.viewModel.showLoading) return;
      this.titleTaps.push(this.clockT);
      this.titleTaps = this.titleTaps.filter(t => this.clockT - t <= BESTIARY_TAP_WINDOW_S);
      console.log(`[DcBestiary] title tap ${this.titleTaps.length}/${BESTIARY_TAPS}`);
      if (this.titleTaps.length < BESTIARY_TAPS) return;
      this.titleTaps = [];
      dcFeedback('buttonTap');
      this.showScreen(false, false, false);
      this.viewModel.showTint = false;
      this.viewModel.showBestiary = true;
      console.log('[DcBestiary] open');
      EventService.sendLocally(DcBestiaryEvent, {open: true, step: 0});
    });
  }

  @subscribe(DcBestiaryInfoEvent, {execution: ExecuteOn.Everywhere})
  onBestiaryInfo(p: DcBestiaryInfoPayload): void {
    this.guard(() => {
      this.viewModel.bestiaryName = p.name;
      this.viewModel.bestiaryTiles = p.tiles;
      this.viewModel.bestiaryCount = `${p.index} / ${p.count}`;
    });
  }

  @subscribe(onBestiaryPrev, {execution: ExecuteOn.Everywhere})
  handleBestiaryPrev(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.viewModel.showBestiary) EventService.sendLocally(DcBestiaryEvent, {open: true, step: -1});
    });
  }

  @subscribe(onBestiaryNext, {execution: ExecuteOn.Everywhere})
  handleBestiaryNext(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (this.viewModel.showBestiary) EventService.sendLocally(DcBestiaryEvent, {open: true, step: 1});
    });
  }

  @subscribe(onBestiaryBack, {execution: ExecuteOn.Everywhere})
  handleBestiaryBack(): void {
    dcFeedback('buttonTap');
    this.guard(() => {
      if (!this.viewModel.showBestiary) return;
      EventService.sendLocally(DcBestiaryEvent, {open: false, step: 0});
      this.viewModel.showTint = true;
      this.showScreen(true, false, false);
      console.log('[DcBestiary] closed');
    });
  }
}
