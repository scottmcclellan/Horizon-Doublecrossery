/**
 * DcHud: client-side match HUD script, attached to the DcHud entity (ScreenSpace CustomUi panel
 * showing UI/DcHud.xaml). Plan p2-t3..p2-t6: creates a 4-seat match; AI seats step every STEP_SECONDS, the human seat
 * is played by tapping XAML Buttons (Command="{Binding events.onX}" -> UiEvent -> @subscribe handler). All rules live
 * in ./core; this file only calls matchController (humanOptions / applyHuman / stepAi) and matchView.
 * The view model is FLAT (no collections): s0..s19 = board spaces, p0..p3 = seat panels, a0..a3 = action buttons,
 * c0..c7 = chooser rows. XAML and the field/push/setter blocks below are generated from one script, keep them in sync.
 */
import {
  Component,
  CameraService,
  CustomUiComponent,
  EventService,
  ExecuteOn,
  LocalEvent,
  NetworkingService,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  UiEvent,
  UiViewModel,
  component,
  property,
  serializable,
  subscribe,
  uiViewModel,
} from 'meta/worlds';
import type {Maybe, OnWorldUpdateEventPayload, TextureAsset} from 'meta/worlds';
import {DrawingCommandData} from 'meta/worlds';
import {DcBoardLandSwingEvent, DcBoardZoomEvent, hudPxToTable, landSwing, tableToHudPx} from './Board/BoardCamera';
import {dcFeedback, dcMatchEventFeedback, dcRollFeedback, fxLabel, fxLevel, onFxChanged, setFxLevel, toggleFx} from './DcFeedback';
import type {DcFeedbackMatchEvent} from './DcFeedback';
import {dcTexture} from './DcAssets';
import {buildDice3D} from './DcDice3D';
import {DcBoardCamPoseEvent, DcBoardLenEvent, DcIntroAbortEvent, DcIntroCaptionEvent, DcIntroDoneEvent, DcIntroFadeEvent, DcIntroStartEvent, INTRO_CAPTION_MIN_S, INTRO_HUD_FADE_S, INTRO_HUD_FADE_DELAY_S, introTotalS, DcTileKeysEvent, DcTileOwnersEvent, DcTilePiecesEvent, DcPiecesStandingEvent, DcPiecesStandingPayload, tileTemplateKey, creatureHomingOn, DcOpenStoreEvent, DcOpenAchievementsEvent, DcOpenRecordsEvent, DcSaveLoadedEvent, DcSaveRequestEvent, DcSaveWriteEvent, DcShowMenuEvent, DcStartDungeonRunEvent, DcStartDungeonRunPayload, DcStartScrimmageEvent, DcStartTutorialEvent, getPace, isLessonDone, markLessonDone, setLessonDone, setSavedRunPending, markTutorialHandled, onPaceChanged, paceLabel, setPace} from './DcMenu';
import type {DcSaveLoadedPayload, DcStartScrimmagePayload} from './DcMenu';
import {GAME_DATA, feeOf, minLeft} from './core/data';
import {carryWorth, netWorth, seatMod, unitBonus} from './core/rules';
import {RUN_ECONOMY, BOSS_PACK, bossArtKeyFor, bossNameFor, bossPowerText, LESSON_DONE_LINE, LESSON_SEED,LESSON_WELCOME_CARD, Lesson, createLessonMatch, createRunFromProfile, decodeSave, defaultProfile, encodeSave, itemLevel, itemMaxLevel, itemPrice, matchSkills, mergeAchievements, mergeItemIds, profileAfterRun, profileBuyItem, profileBuyPawnSkin, skinLocked, restoreMatch, saveFromRun, snapshotMatch, stepLessonRival} from './core/runData';
import {applyHuman, createMatch, drainEvents, humanOptions, matchResult, startWinChance, stepAi, whoActs} from './core/matchController';
import type {Match, MatchEvent, WinChanceHistory, WinChanceJob} from './core/matchController';
import {BOSS_CARD_FALLBACK_KEY, buildMatchView, cardSpriteKeyIn, chamberNameAt} from './core/matchView';
import type {MatchView, SpaceView} from './core/matchView';
import {MoveAnimator, moveTiming, planHops, viewWithPawnAt} from './core/moveSteps';
import type {Hop, MoveRecord} from './core/moveSteps';
import {ACHIEVEMENT_GEMS, ACHIEVEMENT_ORDER, BOSS_RESTRICTIONS, COIN_PURSE, achievementDef, hasAchievement, awardAchievements, evaluateMatchAchievements, buildWinChart, evaluateRunAchievements, expandWinChance, addRunPlaySecs, bossTileKeyForName, buildsFromEvents, foldMatchIntoRun, goldGainFromEvents, profileAddMatchStats, profileAddPlaySecs, PAWN_SKINS, PERMANENT_ITEMS, RUN_BOARD_COUNT, bossRestrictionIdsFor, branchBoardLen, branchDifficulty, buyCoinPurse, buyPowerUp, chooseNode, favorGems, goldAfterWin, leanPursesCut, leaveStop, matchResult as runMatchResult, matchSetup, ownKnockouts, runConfig, runMap, runNext, runNode, stopHeader, stopOffers} from './core/runData';
import type {BranchNode, LessonCard, MatchSnapshot, OfferEntry, Profile, RunConfig, RunState, StopOffer} from './core/runData';
import type {RivalSkill} from './core/data';
import type {GameState, Intent, LegalIntent, Seat} from './core/types';
import {confirmSkipCard} from './core/tutorial/coach-text';
import type {TutorialCard} from './core/tutorial/coach-text';
import {memoryStorage} from './core/tutorial/controller';
import {clearProgress, resumeCard, startTutorialSession} from './core/tutorial/session';
import type {TutorialSession} from './core/tutorial/session';

/** The one place that sets the lesson card gates: both layout flags always follow showLessonCard, so a clear can never leave a card stuck. */
function runGemsText(run: RunState): string {
  return `Gems earned ${run.gemsEarned + favorGems(run.favors) + run.achGems}`; // the total ends the text: board gems, Favors and every achievement gem awarded during the run
}
/** The second reward item: the gems that unspent Favors turned into (part of the number above), '' when none were converted. */
function runFavorGemsText(run: RunState): string {
  const n = favorGems(run.favors);
  const a = run.achGems;
  const parts = [n > 0 ? `${n} from unspent Favors` : '', a > 0 ? `${a} from achievements` : ''].filter((t) => t !== '');
  return parts.join(', ');
}

function setLessonCard(vm: DcHudViewModel, cardUp: boolean, card: LessonCard | null): void {
  const cardArt = card !== null && card.art !== undefined ? dcTexture(card.art) : null;
  vm.lessonCardArt = cardArt;
  vm.showLessonCard = cardUp;
  vm.lessonCardArtShow = cardUp && cardArt !== null;
  vm.lessonCardPlainShow = cardUp && cardArt === null;
}


/** A match that is not a plain scrimmage: its own rules config and AI personas (one entry per pre-shuffle seat, the person is seat 0). */
interface MatchVariant {
  label: string;
  players: number;
  config: RunConfig;
  personas: ReadonlyArray<string | undefined>;
  /** Rival skill per pre-shuffle seat like personas (the person's entry is undefined); empty = all sharp. */
  skills: ReadonlyArray<RivalSkill | undefined>;
  /** Board one: the first run on a device plays the scripted lesson (see LESSON_ENABLED). */
  lessonBoard: boolean;
}
/** Dungeon Run, board one (the run's start node): the config and rival come from runData.ts, the one source of truth. */
function boardOneVariant(run: RunState | null, forceLesson: boolean = false): MatchVariant {
  const setup = run !== null ? matchSetup(run, 0) : runConfig(1, [], []);
  return {label: 'dungeon run', players: setup.players, config: setup.config, personas: setup.personas, skills: setup.skills ?? [], lessonBoard: forceLesson || LESSON_EVERY_TIME || !isLessonDone()};
}
/** Board one as a playable lesson (plan p3-t11, core/lesson.ts): Dungeon Run starts with a fixed deal and fixed early dice, one coach line per
 *  beat and only the one control the beat names, then plays on normally. false = Dungeon Run is a plain board one match with no prompts. */
export const LESSON_ENABLED = true;
/** Safety: if DcGameComponent's board intro has not reported done after this long, the HUD shows itself and the match proceeds. */
const INTRO_HUD_TIMEOUT_S = 13;
/** Win-chance sampling: rollouts stepped per frame, and how many estimates may wait at once (a round skipped past that leaves a gap, so the history is judged incomplete). */
const WIN_CHANCE_ROLLOUTS_PER_FRAME = 1;
/** Rollouts per frame while nothing animates (the board is idle), and per frame when the board is over and the queue drains before the end panel. */
const WIN_CHANCE_ROLLOUTS_IDLE = 3;
const WIN_CHANCE_DRAIN_PER_FRAME = 6;
/** Hard stop for the end-of-board drain: worst case 30 rounds x 60 rollouts / 6 = 300 frames; past it the trackers are skipped and the history is marked incomplete. */
const WIN_CHANCE_DRAIN_MAX_FRAMES = 300;
/** Older queued estimates finished at once when a mid-board save is written (more would stall the frame); anything left shows as a gap on resume and skips the trackers. */
const WIN_CHANCE_SAVE_FLUSH_MAX = 2;
const BUILD_STAMP = '2026-12-18-art-61';
/** Interim: stops are passed automatically (first offered power-up, shop skipped) whenever STOP_SCREENS_ENABLED is false or a stop screen failed. */
const RUN_STOPS_AUTO = true;
/** Off switch for the shop and power-up stop screens (plan p3-t6). false = stops are auto-passed as before. */
const STOP_SCREENS_ENABLED = true;
/** Stop screen card colors (hex strings bound to Border backgrounds; the store row accent strip and dim overlays). */
const STOP_CARD_BORDER = '#FF6B5A2A';
const STOP_CARD_BORDER_PICKED = '#FFFFD23F';
const STOP_DIM_ON = '#B0101018';
const STOP_DIM_OFF = '#00000000';
/** Opacity of an unearned achievement row's icon and texts (earned rows stay at 1). */
const ACH_UNEARNED_FADE = 0.4;
const STOP_PRIMARY_ON = '#FF8A6A12';
const STOP_PRIMARY_OFF = '#FF2A2A30';
const STORE_BORDER_OWNED: string = '#FF3C7A4A';
/** Gem Store rows: the ten fixed row slots of the panel (Upgrades fills eight, Avatars nine; each tab is one page). */
const STORE_ROWS = 10;
/** Achievements screen rows per page (the twelve fixed row slots of the panel; 70 achievements = 6 pages). */
const ACH_ROWS = 12;
/** Dim laid over a not yet earned achievement row (light: the text stays readable). */
const ACH_DIM_ON = '#58101018';
/** Off switch for selling pawn avatars (PAWN_SKINS) in the Gem Store. false = the Avatars tab lists every avatar but each hero shows Coming soon in place of Buy and nothing can be bought or equipped; saved skins stay untouched. true = the avatar rows are bought and equipped as before. */
const MINIATURES_FOR_SALE: boolean = false;
/** The last-rounds alert starts when this many rounds remain (the current round counts): red round text, a worth line on every seat plate, and one popup per match. */
const LAST_ROUNDS_WARN = 3;
/** Off switch for the run map screen (plan p3-t5). false = the match-over Next board goes straight to the stop screen or the next board as before. */
const MAP_SCREEN_ENABLED = true;
/**
 * Painted run map (design px, DcHudRoot 1080 x 2340). Every node of a map's fixed layout (BRANCH_LAYOUTS in core/runData.ts) has one slot, in
 * MAP_SLOT_IDS order; MAP_POS gives each slot's icon CENTER per map. design-docs/carry/tools/runmap-trails.py parses this table (keep one
 * `id: [x, y],` entry per line) and draws the trail overlay sprites and the screen previews from the same numbers.
 * A normal node box is 290 x 280 (icon 240 square at the top, plaque 236 x 56 overlapping its base, coins right of the plaque, centre x = 145, icon centre y = 120); the boss box is 440 x 410
 * (icon 380, centre x = 220, centre y = 190). The marker box is 100 x 125 (top-left = centre of the cleared node + MAP_PAWN_D*).
 */
const MAP_SLOT_IDS: readonly string[] = ['n1', 'n2a', 'n2b', 'n3a', 'n3b', 'n4a', 'n4b', 'n4c', 'n5a', 'n5b', 'n6', 'gauntlet'];
const MAP_BOSS_SLOT = 10;
const MAP_PARK_Y = -600;
/** Rival pip colors by skill: bronze, silver, gold. */
const MAP_NODE_DX = 145;
const MAP_NODE_DY = 120;
const MAP_BOSS_DX = 220;
const MAP_BOSS_DY = 190;
const MAP_PAWN_DX = -185;
const MAP_PAWN_DY = -25;
const MAP_POS: Readonly<Record<string, Readonly<Record<string, readonly [number, number]>>>> = {
  forest: {
    n1: [540, 1880],
    n2a: [780, 1620],
    n2b: [300, 1620],
    n3a: [285, 1360],
    n3b: [555, 1360],
    n4a: [140, 1100],
    n4b: [415, 1100],
    n4c: [690, 1100],
    n5a: [300, 840],
    n5b: [780, 840],
    n6: [540, 480],
    gauntlet: [915, 1300],
  },
  desert: {
    n1: [540, 1880],
    n2a: [780, 1620],
    n2b: [300, 1620],
    n3a: [525, 1360],
    n3b: [795, 1360],
    n4a: [400, 1100],
    n4b: [670, 1100],
    n4c: [940, 1100],
    n5a: [300, 840],
    n5b: [780, 840],
    n6: [540, 480],
    gauntlet: [150, 1300],
  },
  mountain: {
    n1: [540, 1880],
    n2a: [290, 1620],
    n2b: [790, 1620],
    n3a: [300, 1360],
    n3b: [570, 1360],
    n4a: [140, 1100],
    n4b: [415, 1100],
    n4c: [690, 1100],
    n5a: [330, 840],
    n5b: [790, 840],
    n6: [540, 480],
    gauntlet: [915, 1300],
  },
};
/** Fresh seed for a new Dungeon Run (picks the branch map and its contents): Date.now() folded into 1..2^31-2. Drawn once per run start; the lesson match keeps its own fixed seed. */
function newRunSeed(): number {
  return (Math.floor(Date.now()) % 2147483646) + 1;
}
/** Boards on the route being taken: 6 normally, 5 once the gauntlet shortcut was entered. */
function runBoardTotal(run: RunState): number {
  return run.visited.includes('gauntlet') ? RUN_BOARD_COUNT - 1 : RUN_BOARD_COUNT;
}
/** true = the lesson plays on every Dungeon Run start (testing). false = Play serves it only until it was played once (profile.lessonDone); the Tutorial button replays it. */
export const LESSON_EVERY_TIME = false;
/** true = a board in progress is saved after every applied step and a resumed run continues at the same turn; false = only the run is saved and resume restarts the board. (Measured: a 20-space 3-4 seat late-game save is about 3.8k-5.5k characters wrapped, limit 10,000.) */
const SAVE_SNAPSHOT_ENABLED: boolean = true;
/** A save whose stored form {v:1,d:text} is longer than this is written without the board snapshot (the storage limit is 10,000 characters, quotes inside the text count double). */
const SAVE_WRAPPED_MAX_CHARS: number = 9500;
/** Seconds a closing or double-cross line stays up (Normal pace; Fast pace uses the shorter one). */
const LESSON_LINE_SECONDS = 4.5;
const LESSON_LINE_SECONDS_FAST = 2.5;
/** Seed for the menu's background board (not played). */
const LATER_SEED_BASE = 20000;
/** creator: every board created gets a fully random layout, even the first scrimmages after the app starts; only the tutorial keeps its fixed board. */
function freshBoardSeed(): number {
  return ((Math.floor(Date.now()) ^ Math.floor(Math.random() * 2147483646)) % 2147483646 + 2147483646) % 2147483646 + 1;
}
/** Turn zoom: the board zooms to the local pawn while the person must act. false keeps s = 1, t = 0 and sends no camera events.
 *  This only pins the numbers: the zoom transform in UI/DcHud.xaml stays in the tree (bound to zoomS/zoomX/zoomY, identity at 1, 0, 0).
 *  Removing the XAML construct itself (the bound ScaleTransform and TranslateTransform on the board layer) is the only way to take it out of the tree. */
export const ZOOM_ENABLED = true;
/** Probe P1 (bold text): the XAML carries FontWeight="Bold" on card names, seat gold and button labels. This flag is
 *  informational only (XAML attributes cannot be gated from script); to turn the probe off, strip FontWeight="Bold" from UI/DcHud.xaml. FontWeight hung the game in Horizon twice (2026-11-25); do not use it. */
export const PROBE_BOLD_TEXT = false;
/** Retired probe P2 (set-color stripe): the stripe elements and bindings were removed; the constant stays only because a test references it. */
export const PROBE_STRIPE_S0 = true;
/** 3D tiles display mode: real 3D tiles stand in the 20 slots, so the flat board art (card images, wall frame, arch, board backing,
 *  full-card dark strip) is hidden and only each card's labels, markers and a small name backing are drawn. false = the original flat board. */
export const SHOW_3D_TILES = true;
/** Step-by-step pawn move (plan p3-t15, web presenter parity): after a roll the pawn hops one space at a time (150 ms Fast, x1.7 Normal),
 *  the zoom follows the local pawn, rivals move with the whole board in view, and landing results show only after it arrives.
 *  false = the old behaviour (the pawn jumps, everything shows at once). Presentation only: the rules are never delayed. */
export const MOVE_STEPS_ENABLED = true;
/** Shortest zoom ease while following a pawn (seconds); the follow ease is one hop long otherwise. */
const MOVE_ZOOM_MIN = 0.12;
/** Seconds the pawn-step one-shot sound is fired before its hop is drawn: the sound is heard about one step late in Studio. Tunable; 0 restores the old timing (sound on the frame the hop is drawn). */
const PAWN_STEP_SOUND_LEAD_S = 0.15;
/** Shows face v (1-6, 0 for none) on die k of the HUD's two dice. */
function setDiePips(vm: DcHudViewModel, k: number, v: number): void {
  const pips = [v > 1, v > 3, v === 6, v % 2 === 1, v === 6, v > 3, v > 1];
  if (k === 0) {
    vm.d0a = pips[0]!;
    vm.d0b = pips[1]!;
    vm.d0c = pips[2]!;
    vm.d0d = pips[3]!;
    vm.d0e = pips[4]!;
    vm.d0f = pips[5]!;
    vm.d0g = pips[6]!;
  } else {
    vm.d1a = pips[0]!;
    vm.d1b = pips[1]!;
    vm.d1c = pips[2]!;
    vm.d1d = pips[3]!;
    vm.d1e = pips[4]!;
    vm.d1f = pips[5]!;
    vm.d1g = pips[6]!;
  }
}

/** Seconds between AI actions. */
const STEP_SECONDS = 0.6;
/** Die roll: seconds the dice tumble (rattle sound playing) before the result is shown and applied. */
const ROLL_ANIM_S = 0.85;
/** Share of the tumble after which the dice settle on the real faces. */
const ROLL_SETTLE_AT = 0.82;
/** Quarter-turn flips each die makes over its edges during the tumble (die 1, die 2). */
const ROLL_FLIPS = [6, 5];
/** Roll button outline pulse: period in seconds, opacity range, update rate (Hz) and the smallest change worth writing to the view model. */
const ROLL_PULSE_PERIOD_S = 1.2;
const ROLL_PULSE_MIN = 0;
const ROLL_PULSE_MAX = 1;
const ROLL_PULSE_HZ = 15;
const ROLL_PULSE_EPS = 0.02;
/** Fast pace: seconds a scrimmage event popup stays before it dismisses itself. */
const FAST_POPUP_SECONDS = 1.2;
/** Seconds after the end panel's win sound before the payout sound plays. */
const PAYOUT_DELAY_S = 0.9;
/** Siege battle panel (seconds at normal pace; fast pace runs the same timeline at double speed): both dice idle for BATTLE_INTRO_S,
 *  the attacker die tumbles alone for BATTLE_TUMBLE_S and lands, BATTLE_PAUSE_S later the defender die tumbles alone for the same length,
 *  the Victory tag shows BATTLE_TAG_DELAY_S after the second landing and the panel closes BATTLE_HOLD_S after the tag (5.65 s in all). */
const BATTLE_INTRO_S = 0.6;
const BATTLE_TUMBLE_S = 1.35;
const BATTLE_PAUSE_S = 0.5;
const BATTLE_TAG_DELAY_S = 0.65;
const BATTLE_HOLD_S = 1.2;
const BATTLE_FAST_SPEED = 2;
/** Treasure roll panel (same panel as the siege): the fill behind the result row that matches the roll and the dim fill over the others. */
const TREASURE_ROW_HI = '#66FFD23F';
const TREASURE_ROW_DIM = '#B80B1020';
/** Safety stop: a match never needs this many intents. */
const MAX_STEPS = 5000;
/** Chooser rows per page (the XAML pool size). */
const CHOOSER_ROWS = 8;
/** Siege picker: target buttons under the mini-map (more targets stay tappable on the map). */
const PICK_ROWS = 4;
/** Siege picker panel height = PICK_FIXED_H + map rows * PICK_STRIP_PITCH + target buttons * PICK_ROW_PITCH (see UI/DcHud.xaml). */
const PICK_FIXED_H = 280;
const PICK_STRIP_PITCH = 68;
const PICK_ROW_PITCH = 142;
const PICK_DIM_NONE = '#00000000';
const PICK_DIM_OFF = '#B8000000';
const PICK_DIM_TARGET = '#40000000';
const PICK_EDGE_TARGET = '#FFFFD23F';
/** Percent pills: the text is a fixed light color, only the pill's Background is bound (darker shades so the light text reads). */
const PICK_PILL_NEUTRAL = '#FF3A4660';
const PICK_PILL_GOOD = '#FF1F7A33';
const PICK_PILL_MID = '#FF9A6200';
const PICK_PILL_BAD = '#FFA3231C';

const onZone0 = new UiEvent('DcHud-onZone0');
const onZone1 = new UiEvent('DcHud-onZone1');
const onZone2 = new UiEvent('DcHud-onZone2');
const onZone3 = new UiEvent('DcHud-onZone3');
const onZone4 = new UiEvent('DcHud-onZone4');
const onZone5 = new UiEvent('DcHud-onZone5');
const onZone6 = new UiEvent('DcHud-onZone6');
const onZone7 = new UiEvent('DcHud-onZone7');
const onZone8 = new UiEvent('DcHud-onZone8');
const onZone9 = new UiEvent('DcHud-onZone9');
const onAct0 = new UiEvent('DcHud-onAct0');
const onAct1 = new UiEvent('DcHud-onAct1');
const onAct2 = new UiEvent('DcHud-onAct2');
const onAct3 = new UiEvent('DcHud-onAct3');
const onAct4 = new UiEvent('DcHud-onAct4');
const onAct5 = new UiEvent('DcHud-onAct5');
const onAct6 = new UiEvent('DcHud-onAct6');
const onBribeMinus = new UiEvent('DcHud-onBribeMinus');
const onBribePlus = new UiEvent('DcHud-onBribePlus');
const onBribeAmount = new UiEvent('DcHud-onBribeAmount');
const onChoose0 = new UiEvent('DcHud-onChoose0');
const onChoose1 = new UiEvent('DcHud-onChoose1');
const onChoose2 = new UiEvent('DcHud-onChoose2');
const onChoose3 = new UiEvent('DcHud-onChoose3');
const onChoose4 = new UiEvent('DcHud-onChoose4');
const onChoose5 = new UiEvent('DcHud-onChoose5');
const onChoose6 = new UiEvent('DcHud-onChoose6');
const onChoose7 = new UiEvent('DcHud-onChoose7');
const onChooserMore = new UiEvent('DcHud-onChooserMore');
const onChooserBack = new UiEvent('DcHud-onChooserBack');
const onPickTile0 = new UiEvent('DcHud-onPickTile0');
const onPickTile1 = new UiEvent('DcHud-onPickTile1');
const onPickTile2 = new UiEvent('DcHud-onPickTile2');
const onPickTile3 = new UiEvent('DcHud-onPickTile3');
const onPickTile4 = new UiEvent('DcHud-onPickTile4');
const onPickTile5 = new UiEvent('DcHud-onPickTile5');
const onPickTile6 = new UiEvent('DcHud-onPickTile6');
const onPickTile7 = new UiEvent('DcHud-onPickTile7');
const onPickTile8 = new UiEvent('DcHud-onPickTile8');
const onPickTile9 = new UiEvent('DcHud-onPickTile9');
const onPickTile10 = new UiEvent('DcHud-onPickTile10');
const onPickTile11 = new UiEvent('DcHud-onPickTile11');
const onPickTile12 = new UiEvent('DcHud-onPickTile12');
const onPickTile13 = new UiEvent('DcHud-onPickTile13');
const onPickTile14 = new UiEvent('DcHud-onPickTile14');
const onPickTile15 = new UiEvent('DcHud-onPickTile15');
const onPickTile16 = new UiEvent('DcHud-onPickTile16');
const onPickTile17 = new UiEvent('DcHud-onPickTile17');
const onPickTile18 = new UiEvent('DcHud-onPickTile18');
const onPickTile19 = new UiEvent('DcHud-onPickTile19');
const onPickRow0 = new UiEvent('DcHud-onPickRow0');
const onPickRow1 = new UiEvent('DcHud-onPickRow1');
const onPickRow2 = new UiEvent('DcHud-onPickRow2');
const onPickRow3 = new UiEvent('DcHud-onPickRow3');
const onPickCancel = new UiEvent('DcHud-onPickCancel');
const onPopupContinue = new UiEvent('DcHud-onPopupContinue');
const onLessonCardOk = new UiEvent('DcHud-onLessonCardOk');
const onPlayAgain = new UiEvent('DcHud-onPlayAgain');
const onEndMenu = new UiEvent('DcHud-onEndMenu');
const onAchMore = new UiEvent('DcHud-onAchMore');
const onAchBack = new UiEvent('DcHud-onAchBack');
const onRecBack = new UiEvent('DcHud-onRecBack');
const onStoreTabUp = new UiEvent('DcHud-onStoreTabUp');
const onStoreTabAv = new UiEvent('DcHud-onStoreTabAv');
const onStoreBack = new UiEvent('DcHud-onStoreBack');
const onStoreBuy0 = new UiEvent('DcHud-onStoreBuy0');
const onStoreBuy1 = new UiEvent('DcHud-onStoreBuy1');
const onStoreBuy2 = new UiEvent('DcHud-onStoreBuy2');
const onStoreBuy3 = new UiEvent('DcHud-onStoreBuy3');
const onStoreBuy4 = new UiEvent('DcHud-onStoreBuy4');
const onStoreBuy5 = new UiEvent('DcHud-onStoreBuy5');
const onStoreBuy6 = new UiEvent('DcHud-onStoreBuy6');
const onStoreBuy7 = new UiEvent('DcHud-onStoreBuy7');
const onStoreBuy8 = new UiEvent('DcHud-onStoreBuy8');
const onStoreBuy9 = new UiEvent('DcHud-onStoreBuy9');
const onMenuOpen = new UiEvent('DcHud-onMenuOpen');
const onLeaveConfirm = new UiEvent('DcHud-onLeaveConfirm');
const onLeaveStay = new UiEvent('DcHud-onLeaveStay');
/**
 * Player pawns (3D and 2D). DcHud -> DcGameComponent: one token per seat, 'c.s.b' joined by ',' (c = seat color index, s = the space the seat's pawn is drawn on, -1 when knocked out, b = 1 while the seat is bribing, i.e. has not completed a lap).
 * DcGameComponent -> DcHud: one '1' or '0' per seat color index, '1' only while that seat's 3D pawn is actually standing on its tile ('' = none). The 2D pawn of a seat fades with the zoom only while its 3D pawn stands, so a pawn whose template is missing never leaves the seat without a visible pawn.
 * Both events live here: DcMenu.ts holds the other piece events but DcGameComponent already imports DcHud, and DcHud must not import DcGameComponent.
 */
@serializable()
export class DcPawnsPayload {
  @property() readonly pawns: string = '';
}
export const DcPawnsEvent = new LocalEvent('Dc-Pawns', DcPawnsPayload);
@serializable()
export class DcPawnsStandingPayload {
  @property() readonly standing: string = '';
}
export const DcPawnsStandingEvent = new LocalEvent('Dc-PawnsStanding', DcPawnsStandingPayload);

/** Texture key of the 2D pawn sprite for a seat color index (design-docs/pawns/sprites2d/pawn2d_<i>.png and pawn2d_<i>_bribe.png, uploaded to Studio by hand). */
export function pawnSpriteKey(color: number, bribing: boolean): string {
  return `pawn2d_${color}${bribing ? '_bribe' : ''}`;
}

/** The sprite to draw: the colored one when Studio has registered it (dcTexture is null for a key not in DC_TEXTURES), else the old single pawn, so a missing upload changes nothing. */
function pawnTexture(color: number, bribing: boolean): Maybe<TextureAsset> {
  return dcTexture(pawnSpriteKey(color, bribing)) ?? dcTexture(pawnSpriteKey(color, false)) ?? dcTexture('pawn');
}

/** Slider level payload: the Slider's Value (0..10) as text (a bound double is not passed as a number). */
@serializable()
class DcHudLevelPayload {
  readonly parameter: string = '';
}
const onHudMusicLevel = new UiEvent('DcHud-onHudMusicLevel', DcHudLevelPayload);
const onHudSfxLevel = new UiEvent('DcHud-onHudSfxLevel', DcHudLevelPayload);
const onHudToggleHaptics = new UiEvent('DcHud-onHudToggleHaptics');
const onCoachNext = new UiEvent('DcHud-onCoachNext');
const onCoachSkip = new UiEvent('DcHud-onCoachSkip');
const onCard0 = new UiEvent('DcHud-onCard0');
const onCard1 = new UiEvent('DcHud-onCard1');
const onCard2 = new UiEvent('DcHud-onCard2');
const onPaceToggle = new UiEvent('DcHud-onPaceToggle');
const onStopCard0 = new UiEvent('DcHud-onStopCard0');
const onStopCard1 = new UiEvent('DcHud-onStopCard1');
const onStopCard2 = new UiEvent('DcHud-onStopCard2');
const onStopCard3 = new UiEvent('DcHud-onStopCard3');
const onStopPrimary = new UiEvent('DcHud-onStopPrimary');
const onStopSecondary = new UiEvent('DcHud-onStopSecondary');
const onMapPrimary = new UiEvent('DcHud-onMapPrimary');
const onMapN0 = new UiEvent('DcHud-onMapN0');
const onMapN1 = new UiEvent('DcHud-onMapN1');
const onMapN2 = new UiEvent('DcHud-onMapN2');
const onMapN3 = new UiEvent('DcHud-onMapN3');
const onMapN4 = new UiEvent('DcHud-onMapN4');
const onMapN5 = new UiEvent('DcHud-onMapN5');
const onMapN6 = new UiEvent('DcHud-onMapN6');
const onMapN7 = new UiEvent('DcHud-onMapN7');
const onMapN8 = new UiEvent('DcHud-onMapN8');
const onMapN9 = new UiEvent('DcHud-onMapN9');
const onMapN10 = new UiEvent('DcHud-onMapN10');
const onMapN11 = new UiEvent('DcHud-onMapN11');

/** Tutorial progress lasts for the session (in-memory only; nothing is persisted yet). */
const TUTORIAL_STORAGE = memoryStorage();
/** Vertical position of the coach panel (design px). TOP sits under the seat strip, Round row and event banner (over the arch and the first board rows);
 *  BOTTOM covers only the turn row and action zone. 330 px tall. */
const COACH_Y_BOTTOM = 1950;
const COACH_Y_TOP = 564;
/** Lesson line while the chooser panel is open: 78 high, ends at 598, just above the panel top (600). */
const COACH_Y_ABOVE_CHOOSER = 520;

/** Board geometry inside the 1032 x 1370 board rectangle (board-local px); must match UI/DcHud.xaml. */
const BOARD_W = 1032;
const BOARD_H = 1370;
const CARD_X_LEFT = 46;
const CARD_X_RIGHT = 540;
const CARD_W = 446;
const CARD_H = 102;
const ROW0_Y = 210;
const ROW_PITCH = 109;
/** Board rectangle in HUD design px (UI/DcHud.xaml, BoardCamera.ts). */
const BOARD_X = 24;
const BOARD_Y = 564;
/** Off-board pawn strip below the last row (board-local y, UI/DcHud.xaml: Margin 60,1303 and 64 px tall). */
const WAIT_STRIP_BOTTOM = 1303 + 64;
/** Overview pose (the resting, full-board view): p -> OVERVIEW_S * p + (OVERVIEW_TX, OVERVIEW_TY) in design px.
 *  Cards box (board-local) = x CARD_X_LEFT .. CARD_X_RIGHT + CARD_W, y ROW0_Y .. WAIT_STRIP_BOTTOM; in design px add (BOARD_X, BOARD_Y).
 *  OVERVIEW_S = largest uniform scale with box + OVERVIEW_PAD on every side inside the board rectangle = min(
 *  (BOARD_W - 2 PAD) / boxW, (BOARD_H - 2 PAD) / boxH). OVERVIEW_T centres the box centre on the rectangle centre: t = rectCentre - S * boxCentre. */
const OVERVIEW_PAD = 10;
/** Rows per column the XAML slots provide (slots 0..9 left column, bottom to top; slots 10..19 right column, top to bottom). */
const SLOT_ROWS = 10;
/** Gap from the last card row's bottom edge to the off-board pawn strip's bottom edge (board-local px; 1367 - 1293 on the 20 space board). */
const WAIT_BELOW_LAST_ROW = WAIT_STRIP_BOTTOM - (ROW0_Y + (SLOT_ROWS - 1) * ROW_PITCH + CARD_H);

/** Height above the table (m) at which overlays are matched to the 3D chambers when the close-up camera tilts; about the chamber end-wall height (was 0.45), tunable, 0 restores the table-plane match. */
const OVERLAY_LIFT_M = 0.65;

/** Per-slot correction that makes a flat overlay follow the tilted close-up camera: scale (sx, sy) about the slot's top-left corner, then shift (dx, dy), in layer px. */
export interface SlotWarp {sx: number; sy: number; dx: number; dy: number}

/** Layer-coordinate top-left (design px, DcHudRoot) of slot n's 446 x 102 card rectangle: slots 0..9 fill the left column bottom to top, 10..19 the right column top to bottom. */
export function slotLayerOrigin(n: number): {left: number; top: number} {
  const right = n >= SLOT_ROWS;
  const row = right ? n - SLOT_ROWS : SLOT_ROWS - 1 - n;
  return {left: BOARD_X + (right ? CARD_X_RIGHT : CARD_X_LEFT), top: BOARD_Y + ROW0_Y + row * ROW_PITCH};
}

/**
 * The board layer maps a layer point L to s * L + t (affine), which matches the real camera only without tilt. With tilt the pitch drops, but a table
 * row (constant z) still projects to a horizontal line with a uniform horizontal scale, so one scale-and-shift per slot is nearly exact. For the slot rectangle
 * (left, top, CARD_W, CARD_H): find the table points the untilted camera shows at its top-left, top-right and bottom-left, project them with the tilted camera,
 * and express the result in layer coordinates ((P - t) / s). tilt 0 is exactly the identity.
 */
export function slotWarpFor(aspect: number, s: number, tx: number, ty: number, tilt: number, left: number, top: number): SlotWarp {
  if (tilt === 0) return {sx: 1, sy: 1, dx: 0, dy: 0};
  const flat = {scale: s, tx, ty, tilt: 0};
  const tilted = {scale: s, tx, ty, tilt};
  const wanted = (lx: number, ly: number): {x: number; y: number} => {
    const q = hudPxToTable(aspect, s * lx + tx, s * ly + ty, flat);
    const hi = tableToHudPx(aspect, q.x, q.z, tilted, OVERLAY_LIFT_M);
    const flatHi = tableToHudPx(aspect, q.x, q.z, flat, OVERLAY_LIFT_M);
    const flatLo = tableToHudPx(aspect, q.x, q.z, flat, 0);
    const px = hi.x - (flatHi.x - flatLo.x);
    const py = hi.y - (flatHi.y - flatLo.y);
    return {x: (px - tx) / s, y: (py - ty) / s};
  };
  const tl = wanted(left, top);
  const tr = wanted(left + CARD_W, top);
  const bl = wanted(left, top + CARD_H);
  const br = wanted(left + CARD_W, top + CARD_H);
  // The steep intro-angle close-up draws each slot as a slight trapezoid (far edge narrower); fit the average of its top and bottom edges so the error splits evenly.
  const sx = (tr.x - tl.x + (br.x - bl.x)) / (2 * CARD_W);
  const sy = (bl.y - tl.y + (br.y - tr.y)) / (2 * CARD_H);
  return {sx, sy, dx: (tl.x + bl.x) / 2 - left, dy: (tl.y + tr.y) / 2 - top};
}

/** Aspect ratio exactly as BoardCamera.apply reads it, so the HUD overlay correction and the 3D camera agree. */
function boardAspect(): number {
  return Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
}

/** Rows per column on a board of boardLen spaces: boardLen / 2, kept to 1..SLOT_ROWS. */
function boardRows(boardLen: number): number {
  return Math.max(1, Math.min(SLOT_ROWS, Math.floor(boardLen / 2)));
}

/** Game space index -> XAML slot 0..19. The board uses the TOP boardLen / 2 rows so the U turn stays at the top:
 *  left column space k (0 .. R-1) is slot 10 - R + k (bottom of the used rows going up); right column space R + m is slot 10 + m. */
export function spaceToSlot(boardLen: number, space: number): number {
  const rows = boardRows(boardLen);
  return space < rows ? SLOT_ROWS - rows + space : SLOT_ROWS + (space - rows);
}

/** XAML slot 0..19 -> game space index on a board of boardLen spaces, or -1 when the slot is not in use. Inverse of spaceToSlot. */
export function slotToSpace(boardLen: number, slot: number): number {
  const rows = boardRows(boardLen);
  if (slot < SLOT_ROWS) return slot >= SLOT_ROWS - rows ? slot - (SLOT_ROWS - rows) : -1;
  return slot - SLOT_ROWS < rows ? rows + (slot - SLOT_ROWS) : -1;
}

/** Column and row of an XAML slot: left column slots run up (slot 0 on row 9, the bottom row), right column slots run down (slot 10 on row 0, the top row). */
export function slotCell(slot: number): {left: boolean; row: number} {
  const left = slot < SLOT_ROWS;
  return {left, row: left ? SLOT_ROWS - 1 - slot : slot - SLOT_ROWS};
}

/** Overview pose for a board of boardLen spaces: p -> s * p + (x, y) in design px. The box is the cards of the rows in use (rows 0..R-1) plus the pawn strip under the last used row;
 *  s is the largest uniform scale that fits the box plus OVERVIEW_PAD inside the board rectangle, (x, y) centres the box on it. boardLen 20 gives the original constants. */
function overviewPose(boardLen: number): {s: number; x: number; y: number} {
  const rows = boardRows(boardLen);
  const x0 = BOARD_X + CARD_X_LEFT;
  const x1 = BOARD_X + CARD_X_RIGHT + CARD_W;
  const y0 = BOARD_Y + ROW0_Y;
  const y1 = BOARD_Y + ROW0_Y + (rows - 1) * ROW_PITCH + CARD_H + WAIT_BELOW_LAST_ROW;
  const s = Math.min((BOARD_W - 2 * OVERVIEW_PAD) / (x1 - x0), (BOARD_H - 2 * OVERVIEW_PAD) / (y1 - y0));
  return {s, x: BOARD_X + BOARD_W / 2 - (s * (x0 + x1)) / 2, y: BOARD_Y + BOARD_H / 2 - (s * (y0 + y1)) / 2};
}
const FULL_BOARD_LEN = SLOT_ROWS * 2;
const FULL_POSE = overviewPose(FULL_BOARD_LEN);
const OVERVIEW_S = FULL_POSE.s;
const OVERVIEW_TX = FULL_POSE.x;
const OVERVIEW_TY = FULL_POSE.y;
const CARDS_X0 = BOARD_X + CARD_X_LEFT;
const CARDS_X1 = BOARD_X + CARD_X_RIGHT + CARD_W;
const CARDS_Y0 = BOARD_Y + ROW0_Y;
const CARDS_Y1 = BOARD_Y + WAIT_STRIP_BOTTOM;
/** Ticks (from a match or tutorial start) on which the pose is re-sent, in case BoardCamera has not subscribed yet. */
const CAMERA_RESEND_TICKS = 10;
/** Zoom scale: about 6 rows of the 10 fill the board height, the pawn's column fills the width. */
const ZOOM_SCALE = 1.9;
/** Two zone taps within this many seconds make a double tap (manual zoom in/out). */
const DOUBLE_TAP_S = 0.35;
/** Zoom duration in seconds (one smoothstep progress for s, x and y). */
const ZOOM_DURATION = 0.5;
/** Temporary: log how many frames each zoom transition really took. */
const ZOOM_DEBUG = false;
/** Tile name opacity at full close-up (the overview keeps 1). */
const CLOSEUP_NAME_OPACITY = 0.1;
/** At full close-up the coin pill slides this many layer px toward the outer side edge of its tile outline (pill rests 74 px in from the slot edge). */
const CLOSEUP_COIN_SHIFT_PX = 30;
/** At full close-up the bid pill slides this many layer px in from its outline edge, toward the tile centre, so it clears the coloured liquid. */
const CLOSEUP_BID_INSET_PX = 14;
/** At full close-up the tile name, gold and bid rise this many layer px, so they clear the coloured liquid. */
const CLOSEUP_LABEL_LIFT_PX = 10;
/** Landing swing below this strength counts as snapped back: the held zoom out may start and the overlays may return. */
const SNAP_DONE_AMP = 0.02;
/** 1/s: how quickly the flat overlays fade out (and the placard in) when the landing swing starts, and back when it ends. */
const PAN_FADE_K = 10;


@uiViewModel()
export class DcHudViewModel extends UiViewModel {
  public roundText: string = '';
  /** Last rounds: the Round text turns red (roundWarn) instead of white (roundCalm). */
  public roundWarn: boolean = false;
  public roundCalm: boolean = true;
  public turnText: string = '';
  public statusText: string = '';
  public tickerText: string = '';
  public ogreImage: Maybe<TextureAsset> = null;
  public actCoinImg: Maybe<TextureAsset> = null;
  public castleImage: Maybe<TextureAsset> = null;
  public pawnImage: Maybe<TextureAsset> = null;
  /** 2D pawn sprite per seat color 0..3 (plain, or the bribe-coin variant while that seat has not completed a lap) and its opacity (the zoom crossfade only while that seat's 3D pawn stands, else 1). */
  public pawnTex0: Maybe<TextureAsset> = null;
  public pawnTex1: Maybe<TextureAsset> = null;
  public pawnTex2: Maybe<TextureAsset> = null;
  public pawnTex3: Maybe<TextureAsset> = null;
  public pawnOp0: number = 1;
  public pawnOp1: number = 1;
  public pawnOp2: number = 1;
  public pawnOp3: number = 1;
  public archImage: Maybe<TextureAsset> = null;
  public wallVImage: Maybe<TextureAsset> = null;
  public wallVrImage: Maybe<TextureAsset> = null;
  public wallHImage: Maybe<TextureAsset> = null;
  public gateImage: Maybe<TextureAsset> = null;
  public plateWideImg: Maybe<TextureAsset> = null;
  public plateWidePressedImg: Maybe<TextureAsset> = null;
  public plateMidImg: Maybe<TextureAsset> = null;
  public plateMidPressedImg: Maybe<TextureAsset> = null;
  public plateGoldImg: Maybe<TextureAsset> = null;
  public plateGoldPressedImg: Maybe<TextureAsset> = null;
  public plateSquareImg: Maybe<TextureAsset> = null;
  public plateSquarePressedImg: Maybe<TextureAsset> = null;
  public panelFrameImg: Maybe<TextureAsset> = null;
  public chipFrameImg: Maybe<TextureAsset> = null;
  public chipFrameActiveImg: Maybe<TextureAsset> = null;
  public logFrameImg: Maybe<TextureAsset> = null;
  /** Opacity of the whole HUD: 1 except while the HUD is hidden at the end of a board intro (it appears in one frame). */
  public hudOpacity: number = 1;
  public cardOpacity: number = 1;
  /** Tile name text opacity: 1 at the overview, CLOSEUP_NAME_OPACITY at full close-up (eased with the zoom tilt). */
  public tileNameOpacity: number = 1;
  /** Opacity of the 2D castle and ogre sprites: 1 in the overhead view, fading to 0 as the camera zooms into the 3D close-up (eased with the zoom tilt). */
  public pieceOpacity: number = 1;
  /** Opacity of the flat board layer (lines, names, coins, pawns): fades out while the landing swing turns the camera, which the flat layer cannot follow. */
  public boardLayerOpacity: number = 1;
  /** Landing placard (creator: replaces the faded board overlays while the swing plays): opacity, shown flag and its four lines. */
  public placardOpacity: number = 0;
  public placardShow: boolean = false;
  public placardTitle: string = '';
  public placardOwner: string = '';
  public placardBid: string = '';
  public placardGold: string = '';
  /** Coin pill shift (layer px) toward the outer side edge of the tile outline: left column moves left, right column moves right; 0 at the overview. */
  public coinShiftL: number = 0;
  public coinShiftR: number = 0;
  /** Bid pill X shift: left-column slots move left (negative), right-column slots move right, eased with the zoom tilt. */
  public bidShiftL: number = 0;
  public bidShiftR: number = 0;
  /** Tile name, gold and bid Y shift (negative is up), eased with the zoom tilt. */
  public labelLiftY: number = 0;
  public zoomS: number = OVERVIEW_S;
  public zoomX: number = OVERVIEW_TX;
  public zoomY: number = OVERVIEW_TY;
  /** True whenever the pose is not the identity (always in a match: the overview pose spills past the rectangle): shows the opaque spill masks. */
  public zoomMask: boolean = true;
  /** Vertical shift (board-local px, 0 or negative) of the off-board pawn strip: it sits under the last used row. */
  public waitDy: number = 0;
  public seatW: number = 1032;
  public bannerShow: boolean = false;
  public bannerTitle: string = '';
  public bannerSub: string = '';
  public turnLabel: string = '';
  public tc0: boolean = false;
  public tc1: boolean = false;
  public tc2: boolean = false;
  public tc3: boolean = false;
  public wt0: boolean = false;
  public wt1: boolean = false;
  public wt2: boolean = false;
  public wt3: boolean = false;
  public dShow: boolean = false;
  public d1Show: boolean = false;
  /** Dice tumble: rotation (degrees) of each die and their bounce offset (px) while a roll plays. */
  public dRot0: number = 0;
  public dRot1: number = 0;
  public dLift: number = 0;
  /** Dice tumble: vertical foreshortening of each die as it flips over its edge (1 = face-on). */
  public dSq0: number = 1;
  public dSq1: number = 1;
  /** Dice tumble: darkening of each die while its face turns away from the light. */
  public dShade0: number = 0;
  public dShade1: number = 0;
  /** Dice tumble: the two dice drawn as rotating 3D cubes (shown instead of the flat dice while a roll plays). */
  public dRolling: boolean = false;
  public dice3d: DrawingCommandData = new DrawingCommandData();
  public d0a: boolean = false;
  public d0b: boolean = false;
  public d0c: boolean = false;
  public d0d: boolean = false;
  public d0e: boolean = false;
  public d0f: boolean = false;
  public d0g: boolean = false;
  public d1a: boolean = false;
  public d1b: boolean = false;
  public d1c: boolean = false;
  public d1d: boolean = false;
  public d1e: boolean = false;
  public d1f: boolean = false;
  public d1g: boolean = false;
  public p0Show: boolean = false;
  public p0Name: string = '';
  public p0Gold: string = '';
  public p0Sets: string = '';
  /** Last rounds only: 'Worth N' (the rules' net worth), else empty. */
  public p0Worth: string = '';
  public p0Turn: boolean = false;
  public p0Opacity: number = 1;
  public p0C0: boolean = false;
  public p0C1: boolean = false;
  public p0C2: boolean = false;
  public p0C3: boolean = false;
  public p1Show: boolean = false;
  public p1Name: string = '';
  public p1Gold: string = '';
  public p1Sets: string = '';
  /** Last rounds only: 'Worth N' (the rules' net worth), else empty. */
  public p1Worth: string = '';
  public p1Turn: boolean = false;
  public p1Opacity: number = 1;
  public p1C0: boolean = false;
  public p1C1: boolean = false;
  public p1C2: boolean = false;
  public p1C3: boolean = false;
  public p2Show: boolean = false;
  public p2Name: string = '';
  public p2Gold: string = '';
  public p2Sets: string = '';
  /** Last rounds only: 'Worth N' (the rules' net worth), else empty. */
  public p2Worth: string = '';
  public p2Turn: boolean = false;
  public p2Opacity: number = 1;
  public p2C0: boolean = false;
  public p2C1: boolean = false;
  public p2C2: boolean = false;
  public p2C3: boolean = false;
  public p3Show: boolean = false;
  public p3Name: string = '';
  public p3Gold: string = '';
  public p3Sets: string = '';
  /** Last rounds only: 'Worth N' (the rules' net worth), else empty. */
  public p3Worth: string = '';
  public p3Turn: boolean = false;
  public p3Opacity: number = 1;
  public p3C0: boolean = false;
  public p3C1: boolean = false;
  public p3C2: boolean = false;
  public p3C3: boolean = false;
  public s0Show: boolean = true;
  public s0Card: Maybe<TextureAsset> = null;
  public s0Name: string = '';
  public s0L1: string = '';
  public s0L2: string = '';
  public s0Stripe: string = '';
  public s0Good: boolean = false;
  public s0Bad: boolean = false;
  public s0TagShow: boolean = false;
  public s0Here: boolean = false;
  public s0Ogre: boolean = false;
  public s0Castle: boolean = false;
  public s0Fr: boolean = false;
  public s0Fc: string = '#00000000';
  public s0Ft: boolean = false;
  public s0Fb: boolean = false;
  public s0Fk: boolean = false;
  public s0Fl: string = '';
  public s0Fx: string = '#00000000';
  public s0Ot: string = '#00000000';
  public s0T0: boolean = false;
  public s0T1: boolean = false;
  public s0T2: boolean = false;
  public s0T3: boolean = false;
  public s0P0: boolean = false;
  public s0P1: boolean = false;
  public s0P2: boolean = false;
  public s0P3: boolean = false;
  public s0Wx: number = 1;
  public s0Wy: number = 1;
  public s0Wdx: number = 0;
  public s0Wdy: number = 0;
  public s0Tx: number = 1;
  public s0Ty: number = 1;
  public s1Show: boolean = true;
  public s1Card: Maybe<TextureAsset> = null;
  public s1Name: string = '';
  public s1L1: string = '';
  public s1L2: string = '';
  public s1Stripe: string = '';
  public s1Good: boolean = false;
  public s1Bad: boolean = false;
  public s1TagShow: boolean = false;
  public s1Here: boolean = false;
  public s1Ogre: boolean = false;
  public s1Castle: boolean = false;
  public s1Fr: boolean = false;
  public s1Fc: string = '#00000000';
  public s1Ft: boolean = false;
  public s1Fb: boolean = false;
  public s1Fk: boolean = false;
  public s1Fl: string = '';
  public s1Fx: string = '#00000000';
  public s1Ot: string = '#00000000';
  public s1T0: boolean = false;
  public s1T1: boolean = false;
  public s1T2: boolean = false;
  public s1T3: boolean = false;
  public s1P0: boolean = false;
  public s1P1: boolean = false;
  public s1P2: boolean = false;
  public s1P3: boolean = false;
  public s1Wx: number = 1;
  public s1Wy: number = 1;
  public s1Wdx: number = 0;
  public s1Wdy: number = 0;
  public s1Tx: number = 1;
  public s1Ty: number = 1;
  public s2Show: boolean = true;
  public s2Card: Maybe<TextureAsset> = null;
  public s2Name: string = '';
  public s2L1: string = '';
  public s2L2: string = '';
  public s2Stripe: string = '';
  public s2Good: boolean = false;
  public s2Bad: boolean = false;
  public s2TagShow: boolean = false;
  public s2Here: boolean = false;
  public s2Ogre: boolean = false;
  public s2Castle: boolean = false;
  public s2Fr: boolean = false;
  public s2Fc: string = '#00000000';
  public s2Ft: boolean = false;
  public s2Fb: boolean = false;
  public s2Fk: boolean = false;
  public s2Fl: string = '';
  public s2Fx: string = '#00000000';
  public s2Ot: string = '#00000000';
  public s2T0: boolean = false;
  public s2T1: boolean = false;
  public s2T2: boolean = false;
  public s2T3: boolean = false;
  public s2P0: boolean = false;
  public s2P1: boolean = false;
  public s2P2: boolean = false;
  public s2P3: boolean = false;
  public s2Wx: number = 1;
  public s2Wy: number = 1;
  public s2Wdx: number = 0;
  public s2Wdy: number = 0;
  public s2Tx: number = 1;
  public s2Ty: number = 1;
  public s3Show: boolean = true;
  public s3Card: Maybe<TextureAsset> = null;
  public s3Name: string = '';
  public s3L1: string = '';
  public s3L2: string = '';
  public s3Stripe: string = '';
  public s3Good: boolean = false;
  public s3Bad: boolean = false;
  public s3TagShow: boolean = false;
  public s3Here: boolean = false;
  public s3Ogre: boolean = false;
  public s3Castle: boolean = false;
  public s3Fr: boolean = false;
  public s3Fc: string = '#00000000';
  public s3Ft: boolean = false;
  public s3Fb: boolean = false;
  public s3Fk: boolean = false;
  public s3Fl: string = '';
  public s3Fx: string = '#00000000';
  public s3Ot: string = '#00000000';
  public s3T0: boolean = false;
  public s3T1: boolean = false;
  public s3T2: boolean = false;
  public s3T3: boolean = false;
  public s3P0: boolean = false;
  public s3P1: boolean = false;
  public s3P2: boolean = false;
  public s3P3: boolean = false;
  public s3Wx: number = 1;
  public s3Wy: number = 1;
  public s3Wdx: number = 0;
  public s3Wdy: number = 0;
  public s3Tx: number = 1;
  public s3Ty: number = 1;
  public s4Show: boolean = true;
  public s4Card: Maybe<TextureAsset> = null;
  public s4Name: string = '';
  public s4L1: string = '';
  public s4L2: string = '';
  public s4Stripe: string = '';
  public s4Good: boolean = false;
  public s4Bad: boolean = false;
  public s4TagShow: boolean = false;
  public s4Here: boolean = false;
  public s4Ogre: boolean = false;
  public s4Castle: boolean = false;
  public s4Fr: boolean = false;
  public s4Fc: string = '#00000000';
  public s4Ft: boolean = false;
  public s4Fb: boolean = false;
  public s4Fk: boolean = false;
  public s4Fl: string = '';
  public s4Fx: string = '#00000000';
  public s4Ot: string = '#00000000';
  public s4T0: boolean = false;
  public s4T1: boolean = false;
  public s4T2: boolean = false;
  public s4T3: boolean = false;
  public s4P0: boolean = false;
  public s4P1: boolean = false;
  public s4P2: boolean = false;
  public s4P3: boolean = false;
  public s4Wx: number = 1;
  public s4Wy: number = 1;
  public s4Wdx: number = 0;
  public s4Wdy: number = 0;
  public s4Tx: number = 1;
  public s4Ty: number = 1;
  public s5Show: boolean = true;
  public s5Card: Maybe<TextureAsset> = null;
  public s5Name: string = '';
  public s5L1: string = '';
  public s5L2: string = '';
  public s5Stripe: string = '';
  public s5Good: boolean = false;
  public s5Bad: boolean = false;
  public s5TagShow: boolean = false;
  public s5Here: boolean = false;
  public s5Ogre: boolean = false;
  public s5Castle: boolean = false;
  public s5Fr: boolean = false;
  public s5Fc: string = '#00000000';
  public s5Ft: boolean = false;
  public s5Fb: boolean = false;
  public s5Fk: boolean = false;
  public s5Fl: string = '';
  public s5Fx: string = '#00000000';
  public s5Ot: string = '#00000000';
  public s5T0: boolean = false;
  public s5T1: boolean = false;
  public s5T2: boolean = false;
  public s5T3: boolean = false;
  public s5P0: boolean = false;
  public s5P1: boolean = false;
  public s5P2: boolean = false;
  public s5P3: boolean = false;
  public s5Wx: number = 1;
  public s5Wy: number = 1;
  public s5Wdx: number = 0;
  public s5Wdy: number = 0;
  public s5Tx: number = 1;
  public s5Ty: number = 1;
  public s6Show: boolean = true;
  public s6Card: Maybe<TextureAsset> = null;
  public s6Name: string = '';
  public s6L1: string = '';
  public s6L2: string = '';
  public s6Stripe: string = '';
  public s6Good: boolean = false;
  public s6Bad: boolean = false;
  public s6TagShow: boolean = false;
  public s6Here: boolean = false;
  public s6Ogre: boolean = false;
  public s6Castle: boolean = false;
  public s6Fr: boolean = false;
  public s6Fc: string = '#00000000';
  public s6Ft: boolean = false;
  public s6Fb: boolean = false;
  public s6Fk: boolean = false;
  public s6Fl: string = '';
  public s6Fx: string = '#00000000';
  public s6Ot: string = '#00000000';
  public s6T0: boolean = false;
  public s6T1: boolean = false;
  public s6T2: boolean = false;
  public s6T3: boolean = false;
  public s6P0: boolean = false;
  public s6P1: boolean = false;
  public s6P2: boolean = false;
  public s6P3: boolean = false;
  public s6Wx: number = 1;
  public s6Wy: number = 1;
  public s6Wdx: number = 0;
  public s6Wdy: number = 0;
  public s6Tx: number = 1;
  public s6Ty: number = 1;
  public s7Show: boolean = true;
  public s7Card: Maybe<TextureAsset> = null;
  public s7Name: string = '';
  public s7L1: string = '';
  public s7L2: string = '';
  public s7Stripe: string = '';
  public s7Good: boolean = false;
  public s7Bad: boolean = false;
  public s7TagShow: boolean = false;
  public s7Here: boolean = false;
  public s7Ogre: boolean = false;
  public s7Castle: boolean = false;
  public s7Fr: boolean = false;
  public s7Fc: string = '#00000000';
  public s7Ft: boolean = false;
  public s7Fb: boolean = false;
  public s7Fk: boolean = false;
  public s7Fl: string = '';
  public s7Fx: string = '#00000000';
  public s7Ot: string = '#00000000';
  public s7T0: boolean = false;
  public s7T1: boolean = false;
  public s7T2: boolean = false;
  public s7T3: boolean = false;
  public s7P0: boolean = false;
  public s7P1: boolean = false;
  public s7P2: boolean = false;
  public s7P3: boolean = false;
  public s7Wx: number = 1;
  public s7Wy: number = 1;
  public s7Wdx: number = 0;
  public s7Wdy: number = 0;
  public s7Tx: number = 1;
  public s7Ty: number = 1;
  public s8Show: boolean = true;
  public s8Card: Maybe<TextureAsset> = null;
  public s8Name: string = '';
  public s8L1: string = '';
  public s8L2: string = '';
  public s8Stripe: string = '';
  public s8Good: boolean = false;
  public s8Bad: boolean = false;
  public s8TagShow: boolean = false;
  public s8Here: boolean = false;
  public s8Ogre: boolean = false;
  public s8Castle: boolean = false;
  public s8Fr: boolean = false;
  public s8Fc: string = '#00000000';
  public s8Ft: boolean = false;
  public s8Fb: boolean = false;
  public s8Fk: boolean = false;
  public s8Fl: string = '';
  public s8Fx: string = '#00000000';
  public s8Ot: string = '#00000000';
  public s8T0: boolean = false;
  public s8T1: boolean = false;
  public s8T2: boolean = false;
  public s8T3: boolean = false;
  public s8P0: boolean = false;
  public s8P1: boolean = false;
  public s8P2: boolean = false;
  public s8P3: boolean = false;
  public s8Wx: number = 1;
  public s8Wy: number = 1;
  public s8Wdx: number = 0;
  public s8Wdy: number = 0;
  public s8Tx: number = 1;
  public s8Ty: number = 1;
  public s9Show: boolean = true;
  public s9Card: Maybe<TextureAsset> = null;
  public s9Name: string = '';
  public s9L1: string = '';
  public s9L2: string = '';
  public s9Stripe: string = '';
  public s9Good: boolean = false;
  public s9Bad: boolean = false;
  public s9TagShow: boolean = false;
  public s9Here: boolean = false;
  public s9Ogre: boolean = false;
  public s9Castle: boolean = false;
  public s9Fr: boolean = false;
  public s9Fc: string = '#00000000';
  public s9Ft: boolean = false;
  public s9Fb: boolean = false;
  public s9Fk: boolean = false;
  public s9Fl: string = '';
  public s9Fx: string = '#00000000';
  public s9Ot: string = '#00000000';
  public s9T0: boolean = false;
  public s9T1: boolean = false;
  public s9T2: boolean = false;
  public s9T3: boolean = false;
  public s9P0: boolean = false;
  public s9P1: boolean = false;
  public s9P2: boolean = false;
  public s9P3: boolean = false;
  public s9Wx: number = 1;
  public s9Wy: number = 1;
  public s9Wdx: number = 0;
  public s9Wdy: number = 0;
  public s9Tx: number = 1;
  public s9Ty: number = 1;
  public s10Show: boolean = true;
  public s10Card: Maybe<TextureAsset> = null;
  public s10Name: string = '';
  public s10L1: string = '';
  public s10L2: string = '';
  public s10Stripe: string = '';
  public s10Good: boolean = false;
  public s10Bad: boolean = false;
  public s10TagShow: boolean = false;
  public s10Here: boolean = false;
  public s10Ogre: boolean = false;
  public s10Castle: boolean = false;
  public s10Fr: boolean = false;
  public s10Fc: string = '#00000000';
  public s10Ft: boolean = false;
  public s10Fb: boolean = false;
  public s10Fk: boolean = false;
  public s10Fl: string = '';
  public s10Fx: string = '#00000000';
  public s10Ot: string = '#00000000';
  public s10T0: boolean = false;
  public s10T1: boolean = false;
  public s10T2: boolean = false;
  public s10T3: boolean = false;
  public s10P0: boolean = false;
  public s10P1: boolean = false;
  public s10P2: boolean = false;
  public s10P3: boolean = false;
  public s10Wx: number = 1;
  public s10Wy: number = 1;
  public s10Wdx: number = 0;
  public s10Wdy: number = 0;
  public s10Tx: number = 1;
  public s10Ty: number = 1;
  public s11Show: boolean = true;
  public s11Card: Maybe<TextureAsset> = null;
  public s11Name: string = '';
  public s11L1: string = '';
  public s11L2: string = '';
  public s11Stripe: string = '';
  public s11Good: boolean = false;
  public s11Bad: boolean = false;
  public s11TagShow: boolean = false;
  public s11Here: boolean = false;
  public s11Ogre: boolean = false;
  public s11Castle: boolean = false;
  public s11Fr: boolean = false;
  public s11Fc: string = '#00000000';
  public s11Ft: boolean = false;
  public s11Fb: boolean = false;
  public s11Fk: boolean = false;
  public s11Fl: string = '';
  public s11Fx: string = '#00000000';
  public s11Ot: string = '#00000000';
  public s11T0: boolean = false;
  public s11T1: boolean = false;
  public s11T2: boolean = false;
  public s11T3: boolean = false;
  public s11P0: boolean = false;
  public s11P1: boolean = false;
  public s11P2: boolean = false;
  public s11P3: boolean = false;
  public s11Wx: number = 1;
  public s11Wy: number = 1;
  public s11Wdx: number = 0;
  public s11Wdy: number = 0;
  public s11Tx: number = 1;
  public s11Ty: number = 1;
  public s12Show: boolean = true;
  public s12Card: Maybe<TextureAsset> = null;
  public s12Name: string = '';
  public s12L1: string = '';
  public s12L2: string = '';
  public s12Stripe: string = '';
  public s12Good: boolean = false;
  public s12Bad: boolean = false;
  public s12TagShow: boolean = false;
  public s12Here: boolean = false;
  public s12Ogre: boolean = false;
  public s12Castle: boolean = false;
  public s12Fr: boolean = false;
  public s12Fc: string = '#00000000';
  public s12Ft: boolean = false;
  public s12Fb: boolean = false;
  public s12Fk: boolean = false;
  public s12Fl: string = '';
  public s12Fx: string = '#00000000';
  public s12Ot: string = '#00000000';
  public s12T0: boolean = false;
  public s12T1: boolean = false;
  public s12T2: boolean = false;
  public s12T3: boolean = false;
  public s12P0: boolean = false;
  public s12P1: boolean = false;
  public s12P2: boolean = false;
  public s12P3: boolean = false;
  public s12Wx: number = 1;
  public s12Wy: number = 1;
  public s12Wdx: number = 0;
  public s12Wdy: number = 0;
  public s12Tx: number = 1;
  public s12Ty: number = 1;
  public s13Show: boolean = true;
  public s13Card: Maybe<TextureAsset> = null;
  public s13Name: string = '';
  public s13L1: string = '';
  public s13L2: string = '';
  public s13Stripe: string = '';
  public s13Good: boolean = false;
  public s13Bad: boolean = false;
  public s13TagShow: boolean = false;
  public s13Here: boolean = false;
  public s13Ogre: boolean = false;
  public s13Castle: boolean = false;
  public s13Fr: boolean = false;
  public s13Fc: string = '#00000000';
  public s13Ft: boolean = false;
  public s13Fb: boolean = false;
  public s13Fk: boolean = false;
  public s13Fl: string = '';
  public s13Fx: string = '#00000000';
  public s13Ot: string = '#00000000';
  public s13T0: boolean = false;
  public s13T1: boolean = false;
  public s13T2: boolean = false;
  public s13T3: boolean = false;
  public s13P0: boolean = false;
  public s13P1: boolean = false;
  public s13P2: boolean = false;
  public s13P3: boolean = false;
  public s13Wx: number = 1;
  public s13Wy: number = 1;
  public s13Wdx: number = 0;
  public s13Wdy: number = 0;
  public s13Tx: number = 1;
  public s13Ty: number = 1;
  public s14Show: boolean = true;
  public s14Card: Maybe<TextureAsset> = null;
  public s14Name: string = '';
  public s14L1: string = '';
  public s14L2: string = '';
  public s14Stripe: string = '';
  public s14Good: boolean = false;
  public s14Bad: boolean = false;
  public s14TagShow: boolean = false;
  public s14Here: boolean = false;
  public s14Ogre: boolean = false;
  public s14Castle: boolean = false;
  public s14Fr: boolean = false;
  public s14Fc: string = '#00000000';
  public s14Ft: boolean = false;
  public s14Fb: boolean = false;
  public s14Fk: boolean = false;
  public s14Fl: string = '';
  public s14Fx: string = '#00000000';
  public s14Ot: string = '#00000000';
  public s14T0: boolean = false;
  public s14T1: boolean = false;
  public s14T2: boolean = false;
  public s14T3: boolean = false;
  public s14P0: boolean = false;
  public s14P1: boolean = false;
  public s14P2: boolean = false;
  public s14P3: boolean = false;
  public s14Wx: number = 1;
  public s14Wy: number = 1;
  public s14Wdx: number = 0;
  public s14Wdy: number = 0;
  public s14Tx: number = 1;
  public s14Ty: number = 1;
  public s15Show: boolean = true;
  public s15Card: Maybe<TextureAsset> = null;
  public s15Name: string = '';
  public s15L1: string = '';
  public s15L2: string = '';
  public s15Stripe: string = '';
  public s15Good: boolean = false;
  public s15Bad: boolean = false;
  public s15TagShow: boolean = false;
  public s15Here: boolean = false;
  public s15Ogre: boolean = false;
  public s15Castle: boolean = false;
  public s15Fr: boolean = false;
  public s15Fc: string = '#00000000';
  public s15Ft: boolean = false;
  public s15Fb: boolean = false;
  public s15Fk: boolean = false;
  public s15Fl: string = '';
  public s15Fx: string = '#00000000';
  public s15Ot: string = '#00000000';
  public s15T0: boolean = false;
  public s15T1: boolean = false;
  public s15T2: boolean = false;
  public s15T3: boolean = false;
  public s15P0: boolean = false;
  public s15P1: boolean = false;
  public s15P2: boolean = false;
  public s15P3: boolean = false;
  public s15Wx: number = 1;
  public s15Wy: number = 1;
  public s15Wdx: number = 0;
  public s15Wdy: number = 0;
  public s15Tx: number = 1;
  public s15Ty: number = 1;
  public s16Show: boolean = true;
  public s16Card: Maybe<TextureAsset> = null;
  public s16Name: string = '';
  public s16L1: string = '';
  public s16L2: string = '';
  public s16Stripe: string = '';
  public s16Good: boolean = false;
  public s16Bad: boolean = false;
  public s16TagShow: boolean = false;
  public s16Here: boolean = false;
  public s16Ogre: boolean = false;
  public s16Castle: boolean = false;
  public s16Fr: boolean = false;
  public s16Fc: string = '#00000000';
  public s16Ft: boolean = false;
  public s16Fb: boolean = false;
  public s16Fk: boolean = false;
  public s16Fl: string = '';
  public s16Fx: string = '#00000000';
  public s16Ot: string = '#00000000';
  public s16T0: boolean = false;
  public s16T1: boolean = false;
  public s16T2: boolean = false;
  public s16T3: boolean = false;
  public s16P0: boolean = false;
  public s16P1: boolean = false;
  public s16P2: boolean = false;
  public s16P3: boolean = false;
  public s16Wx: number = 1;
  public s16Wy: number = 1;
  public s16Wdx: number = 0;
  public s16Wdy: number = 0;
  public s16Tx: number = 1;
  public s16Ty: number = 1;
  public s17Show: boolean = true;
  public s17Card: Maybe<TextureAsset> = null;
  public s17Name: string = '';
  public s17L1: string = '';
  public s17L2: string = '';
  public s17Stripe: string = '';
  public s17Good: boolean = false;
  public s17Bad: boolean = false;
  public s17TagShow: boolean = false;
  public s17Here: boolean = false;
  public s17Ogre: boolean = false;
  public s17Castle: boolean = false;
  public s17Fr: boolean = false;
  public s17Fc: string = '#00000000';
  public s17Ft: boolean = false;
  public s17Fb: boolean = false;
  public s17Fk: boolean = false;
  public s17Fl: string = '';
  public s17Fx: string = '#00000000';
  public s17Ot: string = '#00000000';
  public s17T0: boolean = false;
  public s17T1: boolean = false;
  public s17T2: boolean = false;
  public s17T3: boolean = false;
  public s17P0: boolean = false;
  public s17P1: boolean = false;
  public s17P2: boolean = false;
  public s17P3: boolean = false;
  public s17Wx: number = 1;
  public s17Wy: number = 1;
  public s17Wdx: number = 0;
  public s17Wdy: number = 0;
  public s17Tx: number = 1;
  public s17Ty: number = 1;
  public s18Show: boolean = true;
  public s18Card: Maybe<TextureAsset> = null;
  public s18Name: string = '';
  public s18L1: string = '';
  public s18L2: string = '';
  public s18Stripe: string = '';
  public s18Good: boolean = false;
  public s18Bad: boolean = false;
  public s18TagShow: boolean = false;
  public s18Here: boolean = false;
  public s18Ogre: boolean = false;
  public s18Castle: boolean = false;
  public s18Fr: boolean = false;
  public s18Fc: string = '#00000000';
  public s18Ft: boolean = false;
  public s18Fb: boolean = false;
  public s18Fk: boolean = false;
  public s18Fl: string = '';
  public s18Fx: string = '#00000000';
  public s18Ot: string = '#00000000';
  public s18T0: boolean = false;
  public s18T1: boolean = false;
  public s18T2: boolean = false;
  public s18T3: boolean = false;
  public s18P0: boolean = false;
  public s18P1: boolean = false;
  public s18P2: boolean = false;
  public s18P3: boolean = false;
  public s18Wx: number = 1;
  public s18Wy: number = 1;
  public s18Wdx: number = 0;
  public s18Wdy: number = 0;
  public s18Tx: number = 1;
  public s18Ty: number = 1;
  public s19Show: boolean = true;
  public s19Card: Maybe<TextureAsset> = null;
  public s19Name: string = '';
  public s19L1: string = '';
  public s19L2: string = '';
  public s19Stripe: string = '';
  public s19Good: boolean = false;
  public s19Bad: boolean = false;
  public s19TagShow: boolean = false;
  public s19Here: boolean = false;
  public s19Ogre: boolean = false;
  public s19Castle: boolean = false;
  public s19Fr: boolean = false;
  public s19Fc: string = '#00000000';
  public s19Ft: boolean = false;
  public s19Fb: boolean = false;
  public s19Fk: boolean = false;
  public s19Fl: string = '';
  public s19Fx: string = '#00000000';
  public s19Ot: string = '#00000000';
  public s19T0: boolean = false;
  public s19T1: boolean = false;
  public s19T2: boolean = false;
  public s19T3: boolean = false;
  public s19P0: boolean = false;
  public s19P1: boolean = false;
  public s19P2: boolean = false;
  public s19P3: boolean = false;
  public s19Wx: number = 1;
  public s19Wy: number = 1;
  public s19Wdx: number = 0;
  public s19Wdy: number = 0;
  public s19Tx: number = 1;
  public s19Ty: number = 1;
  public showStepper: boolean = false;
  public bribeText: string = '';
  public bribeRange: string = '';
  public showChooser: boolean = false;
  public chooserTitle: string = '';
  public chooserMoreShow: boolean = false;
  public chooserMoreText: string = '';
  public showPopup: boolean = false;
  public popupTitle: string = '';
  public popupBody: string = '';
  public popupTap: string = '';
  public popupArt: Maybe<TextureAsset> = null;
  public popupHeroArt: Maybe<TextureAsset> = null;
  public showPopupHero: boolean = false;
  /** True while the person's run-ending knockout popup is up: the Main menu and New run buttons show. */
  public showPopupExit: boolean = false;
  /** The knocked-out popup in its two layouts (exactly one is on while showPopupExit): with the end_lose banner, and the plain one used while that picture is pending. */
  public showPopupExitArt: boolean = false;
  public showPopupExitPlain: boolean = false;
  public popupExitBanner: Maybe<TextureAsset> = null;
  /** Siege battle panel: visibility, title, side names, bonus lines, totals, Victory tags and one 3D die per side. */
  public showBattle: boolean = false;
  public battleTitle: string = '';
  public battleAttName: string = '';
  public battleDefName: string = '';
  public battleAttBonus: string = '';
  public battleDefBonus: string = '';
  public battleDefCastle: string = '';
  public battleAttTotal: string = '';
  public battleDefTotal: string = '';
  public battleAttTag: string = '';
  public battleDefTag: string = '';
  /** Labels and tap line that the treasure roll reuses (siege: Attacker/Defender/vs/Tap to skip), plus the treasure result line and its four result rows (text, highlight fill behind it, dim fill over it). */
  public battleAttLabel: string = '';
  public battleDefLabel: string = '';
  public battleVs: string = '';
  public battleTap: string = '';
  public battleResult: string = '';
  public battleRow0Text: string = '';
  public battleRow0Hi: string = '#00000000';
  public battleRow0Dim: string = '#00000000';
  public battleRow1Text: string = '';
  public battleRow1Hi: string = '#00000000';
  public battleRow1Dim: string = '#00000000';
  public battleRow2Text: string = '';
  public battleRow2Hi: string = '#00000000';
  public battleRow2Dim: string = '#00000000';
  public battleRow3Text: string = '';
  public battleRow3Hi: string = '#00000000';
  public battleRow3Dim: string = '#00000000';
  public battleAttDice: DrawingCommandData = new DrawingCommandData();
  public battleDefDice: DrawingCommandData = new DrawingCommandData();
  public showPopupPlain: boolean = true;
  public showEnd: boolean = false;
  /** Board end panel banner (end_win or end_lose) and its two layouts, shown inside showEnd. */
  public endBanner: Maybe<TextureAsset> = null;
  public endArtShow: boolean = false;
  public endPlainShow: boolean = false;
  public showLeave: boolean = false;
  /** In-game menu settings (DcFeedback): slider levels 0..10, labels like 'Music: 30%', Haptics toggle label. */
  public musicLevel: number = 3;
  public sfxLevel: number = 10;
  public musicLabel: string = 'Music: 30%';
  public sfxLabel: string = 'Sound: 100%';
  public hapticsLabel: string = 'Haptics: On';
  public endTitle: string = '';
  public endReason: string = '';
  public endL0: string = '';
  public endL1: string = '';
  public endL2: string = '';
  public endL3: string = '';
  /** "Who was favored" chart on the end panels (XAML block after the run-end panel): shown flag, spacer height that sets its y, the calculating / empty text, the note line, the column width, four seat colors, four legend rows, and 12 columns of 4 cumulative bar heights plus a round label. Filled by applyWinChart only when its data changes. */
  public chShow: boolean = false;
  public chTop: number = 0;
  public chCalc: string = '';
  public chCalcShow: boolean = false;
  public chNote: string = '';
  public chColW: number = 58;
  public chClr0: string = '#888888';
  public chClr1: string = '#888888';
  public chClr2: string = '#888888';
  public chClr3: string = '#888888';
  public chLegS0: boolean = false;
  public chLegN0: string = '';
  public chLegP0: string = '';
  public chLegS1: boolean = false;
  public chLegN1: string = '';
  public chLegP1: string = '';
  public chLegS2: boolean = false;
  public chLegN2: string = '';
  public chLegP2: string = '';
  public chLegS3: boolean = false;
  public chLegN3: string = '';
  public chLegP3: string = '';
  public chC0L: string = '';
  public chC0T0: number = 0;
  public chC0T1: number = 0;
  public chC0T2: number = 0;
  public chC0T3: number = 0;
  public chC1L: string = '';
  public chC1T0: number = 0;
  public chC1T1: number = 0;
  public chC1T2: number = 0;
  public chC1T3: number = 0;
  public chC2L: string = '';
  public chC2T0: number = 0;
  public chC2T1: number = 0;
  public chC2T2: number = 0;
  public chC2T3: number = 0;
  public chC3L: string = '';
  public chC3T0: number = 0;
  public chC3T1: number = 0;
  public chC3T2: number = 0;
  public chC3T3: number = 0;
  public chC4L: string = '';
  public chC4T0: number = 0;
  public chC4T1: number = 0;
  public chC4T2: number = 0;
  public chC4T3: number = 0;
  public chC5L: string = '';
  public chC5T0: number = 0;
  public chC5T1: number = 0;
  public chC5T2: number = 0;
  public chC5T3: number = 0;
  public chC6L: string = '';
  public chC6T0: number = 0;
  public chC6T1: number = 0;
  public chC6T2: number = 0;
  public chC6T3: number = 0;
  public chC7L: string = '';
  public chC7T0: number = 0;
  public chC7T1: number = 0;
  public chC7T2: number = 0;
  public chC7T3: number = 0;
  public chC8L: string = '';
  public chC8T0: number = 0;
  public chC8T1: number = 0;
  public chC8T2: number = 0;
  public chC8T3: number = 0;
  public chC9L: string = '';
  public chC9T0: number = 0;
  public chC9T1: number = 0;
  public chC9T2: number = 0;
  public chC9T3: number = 0;
  public chC10L: string = '';
  public chC10T0: number = 0;
  public chC10T1: number = 0;
  public chC10T2: number = 0;
  public chC10T3: number = 0;
  public chC11L: string = '';
  public chC11T0: number = 0;
  public chC11T1: number = 0;
  public chC11T2: number = 0;
  public chC11T3: number = 0;
  public a0Show: boolean = false;
  public a0Text: string = '';
  public a0W: number = 510;
  public a0H: number = 120;
  public a0Pack: boolean = false;
  public a0Lead: string = '';
  public a0Icon: Maybe<TextureAsset> = null;
  public a0IconShow: boolean = false;
  public a0Price: string = '';
  public a1Show: boolean = false;
  public a1Text: string = '';
  public a1W: number = 510;
  public a1H: number = 120;
  public a1Pack: boolean = false;
  public a1Lead: string = '';
  public a1Icon: Maybe<TextureAsset> = null;
  public a1IconShow: boolean = false;
  public a1Price: string = '';
  public a2Show: boolean = false;
  public a2Text: string = '';
  public a2W: number = 510;
  public a2H: number = 120;
  public a2Pack: boolean = false;
  public a2Lead: string = '';
  public a2Icon: Maybe<TextureAsset> = null;
  public a2IconShow: boolean = false;
  public a2Price: string = '';
  public a3Show: boolean = false;
  public a3Text: string = '';
  public a3W: number = 510;
  public a3H: number = 120;
  public a3Pack: boolean = false;
  public a3Lead: string = '';
  public a3Icon: Maybe<TextureAsset> = null;
  public a3IconShow: boolean = false;
  public a3Price: string = '';
  public a4Show: boolean = false;
  public a4Text: string = '';
  public a4W: number = 510;
  public a4H: number = 120;
  public a4Pack: boolean = false;
  public a4Lead: string = '';
  public a4Icon: Maybe<TextureAsset> = null;
  public a4IconShow: boolean = false;
  public a4Price: string = '';
  public a5Show: boolean = false;
  public a5Text: string = '';
  public a5W: number = 510;
  public a5H: number = 120;
  public a5Pack: boolean = false;
  public a5Lead: string = '';
  public a5Icon: Maybe<TextureAsset> = null;
  public a5IconShow: boolean = false;
  public a5Price: string = '';
  public a6Show: boolean = false;
  public a6Text: string = '';
  public a6W: number = 510;
  public a6H: number = 120;
  public a6Pack: boolean = false;
  public a6Lead: string = '';
  public a6Icon: Maybe<TextureAsset> = null;
  public a6IconShow: boolean = false;
  public a6Price: string = '';
  public c0Show: boolean = false;
  public c0Text: string = '';
  public c0Sub: string = '';
  public c1Show: boolean = false;
  public c1Text: string = '';
  public c1Sub: string = '';
  public c2Show: boolean = false;
  public c2Text: string = '';
  public c2Sub: string = '';
  public c3Show: boolean = false;
  public c3Text: string = '';
  public c3Sub: string = '';
  public c4Show: boolean = false;
  public c4Text: string = '';
  public c4Sub: string = '';
  public c5Show: boolean = false;
  public c5Text: string = '';
  public c5Sub: string = '';
  public c6Show: boolean = false;
  public c6Text: string = '';
  public c6Sub: string = '';
  public c7Show: boolean = false;
  public c7Text: string = '';
  public c7Sub: string = '';
  public coachShow: boolean = false;
  public coachY: number = 1590;
  public coachText: string = '';
  public lessonShow: boolean = false;
  public lessonText: string = '';
  public showLessonCard: boolean = false;
  public lessonCardTitle: string = '';
  public lessonCardBody: string = '';
  public lessonCardPlainShow: boolean = false;
  public lessonCardArtShow: boolean = false;
  public lessonCardArt: Maybe<TextureAsset> = null;
  public hintText: string = '';
  public hintShow: boolean = false;
  public nextShow: boolean = false;
  public skipShow: boolean = false;
  public cardShow: boolean = false;
  public cardTitle: string = '';
  public cardBody: string = '';
  public k0Show: boolean = false;
  public k0Text: string = '';
  public k0Pri: boolean = false;
  public k1Show: boolean = false;
  public k1Text: string = '';
  public k1Pri: boolean = false;
  public k2Show: boolean = false;
  public k2Text: string = '';
  public k2Pri: boolean = false;
  public paceText: string = 'Pace: Normal';
  public playAgainText: string = 'Play again';
  public runEndShow: boolean = false;
  public runEndTitle: string = '';
  public runEndLine: string = '';
  public runEndBoards: string = '';
  public runEndGems: string = '';
  /** 'N from unspent Favors' ('' when no Favors were converted). */
  public runEndFavorGems: string = '';
  /** Run end banner (run_cleared or run_lost) and its two layouts, shown inside runEndShow. */
  public runEndBanner: Maybe<TextureAsset> = null;
  public runEndArtShow: boolean = false;
  public runEndPlainShow: boolean = false;
  public achShow: boolean = false;
  public achGems: string = '';
  public achCount: string = '';
  public achMoreText: string = '';
  public recShow: boolean = false;
  public recGold: string = '';
  public recTime: string = '';
  public recWins: string = '';
  public recKos: string = '';
  public ach0Show: boolean = false;
  public ach0Name: string = '';
  public ach0Desc: string = '';
  public ach0Reward: string = '';
  public ach0Done: boolean = false;
  public ach0Border: string = STOP_CARD_BORDER;
  public ach0Dim: string = STOP_DIM_OFF;
  public ach0Fade: number = 1;
  public ach0Icon: Maybe<TextureAsset> = null;
  public ach0HasIcon: boolean = false;
  public ach0NoIcon: boolean = true;
  public ach1Show: boolean = false;
  public ach1Name: string = '';
  public ach1Desc: string = '';
  public ach1Reward: string = '';
  public ach1Done: boolean = false;
  public ach1Border: string = STOP_CARD_BORDER;
  public ach1Dim: string = STOP_DIM_OFF;
  public ach1Fade: number = 1;
  public ach1Icon: Maybe<TextureAsset> = null;
  public ach1HasIcon: boolean = false;
  public ach1NoIcon: boolean = true;
  public ach2Show: boolean = false;
  public ach2Name: string = '';
  public ach2Desc: string = '';
  public ach2Reward: string = '';
  public ach2Done: boolean = false;
  public ach2Border: string = STOP_CARD_BORDER;
  public ach2Dim: string = STOP_DIM_OFF;
  public ach2Fade: number = 1;
  public ach2Icon: Maybe<TextureAsset> = null;
  public ach2HasIcon: boolean = false;
  public ach2NoIcon: boolean = true;
  public ach3Show: boolean = false;
  public ach3Name: string = '';
  public ach3Desc: string = '';
  public ach3Reward: string = '';
  public ach3Done: boolean = false;
  public ach3Border: string = STOP_CARD_BORDER;
  public ach3Dim: string = STOP_DIM_OFF;
  public ach3Fade: number = 1;
  public ach3Icon: Maybe<TextureAsset> = null;
  public ach3HasIcon: boolean = false;
  public ach3NoIcon: boolean = true;
  public ach4Show: boolean = false;
  public ach4Name: string = '';
  public ach4Desc: string = '';
  public ach4Reward: string = '';
  public ach4Done: boolean = false;
  public ach4Border: string = STOP_CARD_BORDER;
  public ach4Dim: string = STOP_DIM_OFF;
  public ach4Fade: number = 1;
  public ach4Icon: Maybe<TextureAsset> = null;
  public ach4HasIcon: boolean = false;
  public ach4NoIcon: boolean = true;
  public ach5Show: boolean = false;
  public ach5Name: string = '';
  public ach5Desc: string = '';
  public ach5Reward: string = '';
  public ach5Done: boolean = false;
  public ach5Border: string = STOP_CARD_BORDER;
  public ach5Dim: string = STOP_DIM_OFF;
  public ach5Fade: number = 1;
  public ach5Icon: Maybe<TextureAsset> = null;
  public ach5HasIcon: boolean = false;
  public ach5NoIcon: boolean = true;
  public ach6Show: boolean = false;
  public ach6Name: string = '';
  public ach6Desc: string = '';
  public ach6Reward: string = '';
  public ach6Done: boolean = false;
  public ach6Border: string = STOP_CARD_BORDER;
  public ach6Dim: string = STOP_DIM_OFF;
  public ach6Fade: number = 1;
  public ach6Icon: Maybe<TextureAsset> = null;
  public ach6HasIcon: boolean = false;
  public ach6NoIcon: boolean = true;
  public ach7Show: boolean = false;
  public ach7Name: string = '';
  public ach7Desc: string = '';
  public ach7Reward: string = '';
  public ach7Done: boolean = false;
  public ach7Border: string = STOP_CARD_BORDER;
  public ach7Dim: string = STOP_DIM_OFF;
  public ach7Fade: number = 1;
  public ach7Icon: Maybe<TextureAsset> = null;
  public ach7HasIcon: boolean = false;
  public ach7NoIcon: boolean = true;
  public ach8Show: boolean = false;
  public ach8Name: string = '';
  public ach8Desc: string = '';
  public ach8Reward: string = '';
  public ach8Done: boolean = false;
  public ach8Border: string = STOP_CARD_BORDER;
  public ach8Dim: string = STOP_DIM_OFF;
  public ach8Fade: number = 1;
  public ach8Icon: Maybe<TextureAsset> = null;
  public ach8HasIcon: boolean = false;
  public ach8NoIcon: boolean = true;
  public ach9Show: boolean = false;
  public ach9Name: string = '';
  public ach9Desc: string = '';
  public ach9Reward: string = '';
  public ach9Done: boolean = false;
  public ach9Border: string = STOP_CARD_BORDER;
  public ach9Dim: string = STOP_DIM_OFF;
  public ach9Fade: number = 1;
  public ach9Icon: Maybe<TextureAsset> = null;
  public ach9HasIcon: boolean = false;
  public ach9NoIcon: boolean = true;
  public ach10Show: boolean = false;
  public ach10Name: string = '';
  public ach10Desc: string = '';
  public ach10Reward: string = '';
  public ach10Done: boolean = false;
  public ach10Border: string = STOP_CARD_BORDER;
  public ach10Dim: string = STOP_DIM_OFF;
  public ach10Fade: number = 1;
  public ach10Icon: Maybe<TextureAsset> = null;
  public ach10HasIcon: boolean = false;
  public ach10NoIcon: boolean = true;
  public ach11Show: boolean = false;
  public ach11Name: string = '';
  public ach11Desc: string = '';
  public ach11Reward: string = '';
  public ach11Done: boolean = false;
  public ach11Border: string = STOP_CARD_BORDER;
  public ach11Dim: string = STOP_DIM_OFF;
  public ach11Fade: number = 1;
  public ach11Icon: Maybe<TextureAsset> = null;
  public ach11HasIcon: boolean = false;
  public ach11NoIcon: boolean = true;
  public storeShow: boolean = false;
  public storeGems: string = '';
  public storeUpSel: boolean = true;
  public storeAvSel: boolean = false;
  public store0Name: string = '';
  public store0Desc: string = '';
  public store0Price: string = '';
  public store0PriceShow: boolean = false;
  public store0Border: string = STOP_CARD_BORDER;
  public store0Dim: string = STOP_DIM_OFF;
  public store0Buy: boolean = false;
  public store0Owned: boolean = false;
  public store0Label: string = '';
  public store0Show: boolean = false;
  public store0Soon: boolean = false;
  public store1Name: string = '';
  public store1Desc: string = '';
  public store1Price: string = '';
  public store1PriceShow: boolean = false;
  public store1Border: string = STOP_CARD_BORDER;
  public store1Dim: string = STOP_DIM_OFF;
  public store1Buy: boolean = false;
  public store1Owned: boolean = false;
  public store1Label: string = '';
  public store1Show: boolean = false;
  public store1Soon: boolean = false;
  public store2Name: string = '';
  public store2Desc: string = '';
  public store2Price: string = '';
  public store2PriceShow: boolean = false;
  public store2Border: string = STOP_CARD_BORDER;
  public store2Dim: string = STOP_DIM_OFF;
  public store2Buy: boolean = false;
  public store2Owned: boolean = false;
  public store2Label: string = '';
  public store2Show: boolean = false;
  public store2Soon: boolean = false;
  public store3Name: string = '';
  public store3Desc: string = '';
  public store3Price: string = '';
  public store3PriceShow: boolean = false;
  public store3Border: string = STOP_CARD_BORDER;
  public store3Dim: string = STOP_DIM_OFF;
  public store3Buy: boolean = false;
  public store3Owned: boolean = false;
  public store3Label: string = '';
  public store3Show: boolean = false;
  public store3Soon: boolean = false;
  public store4Name: string = '';
  public store4Desc: string = '';
  public store4Price: string = '';
  public store4PriceShow: boolean = false;
  public store4Border: string = STOP_CARD_BORDER;
  public store4Dim: string = STOP_DIM_OFF;
  public store4Buy: boolean = false;
  public store4Owned: boolean = false;
  public store4Label: string = '';
  public store4Show: boolean = false;
  public store4Soon: boolean = false;
  public store5Name: string = '';
  public store5Desc: string = '';
  public store5Price: string = '';
  public store5PriceShow: boolean = false;
  public store5Border: string = STOP_CARD_BORDER;
  public store5Dim: string = STOP_DIM_OFF;
  public store5Buy: boolean = false;
  public store5Owned: boolean = false;
  public store5Label: string = '';
  public store5Show: boolean = false;
  public store5Soon: boolean = false;
  public store6Name: string = '';
  public store6Desc: string = '';
  public store6Price: string = '';
  public store6PriceShow: boolean = false;
  public store6Border: string = STOP_CARD_BORDER;
  public store6Dim: string = STOP_DIM_OFF;
  public store6Buy: boolean = false;
  public store6Owned: boolean = false;
  public store6Label: string = '';
  public store6Show: boolean = false;
  public store6Soon: boolean = false;
  public store7Name: string = '';
  public store7Desc: string = '';
  public store7Price: string = '';
  public store7PriceShow: boolean = false;
  public store7Border: string = STOP_CARD_BORDER;
  public store7Dim: string = STOP_DIM_OFF;
  public store7Buy: boolean = false;
  public store7Owned: boolean = false;
  public store7Label: string = '';
  public store7Show: boolean = false;
  public store7Soon: boolean = false;
  public store8Name: string = '';
  public store8Desc: string = '';
  public store8Price: string = '';
  public store8PriceShow: boolean = false;
  public store8Border: string = STOP_CARD_BORDER;
  public store8Dim: string = STOP_DIM_OFF;
  public store8Buy: boolean = false;
  public store8Owned: boolean = false;
  public store8Label: string = '';
  public store8Show: boolean = false;
  public store8Soon: boolean = false;
  public store9Name: string = '';
  public store9Desc: string = '';
  public store9Price: string = '';
  public store9PriceShow: boolean = false;
  public store9Border: string = STOP_CARD_BORDER;
  public store9Dim: string = STOP_DIM_OFF;
  public store9Buy: boolean = false;
  public store9Owned: boolean = false;
  public store9Label: string = '';
  public store9Show: boolean = false;
  public store9Soon: boolean = false;
  public stopShow: boolean = false;
  public stopTitle: string = '';
  public stopSub: string = '';
  public stopGold: string = '';
  public stopGems: string = '';
  public stopBannerShow: boolean = false;
  public stopShiftY: number = 0;
  public stop0Show: boolean = false;
  public stop0Name: string = '';
  public stop0Desc: string = '';
  public stop0Price: string = '';
  public stop0PriceImg: Maybe<TextureAsset> = null;
  public stop0Plate: Maybe<TextureAsset> = null;
  public stop0Dim: string = STOP_DIM_OFF;
  public stop0Picked: boolean = false;
  public stop1Show: boolean = false;
  public stop1Name: string = '';
  public stop1Desc: string = '';
  public stop1Price: string = '';
  public stop1PriceImg: Maybe<TextureAsset> = null;
  public stop1Plate: Maybe<TextureAsset> = null;
  public stop1Dim: string = STOP_DIM_OFF;
  public stop1Picked: boolean = false;
  public stop2Show: boolean = false;
  public stop2Name: string = '';
  public stop2Desc: string = '';
  public stop2Price: string = '';
  public stop2PriceImg: Maybe<TextureAsset> = null;
  public stop2Plate: Maybe<TextureAsset> = null;
  public stop2Dim: string = STOP_DIM_OFF;
  public stop2Picked: boolean = false;
  public stop3Show: boolean = false;
  public stop3Name: string = '';
  public stop3Desc: string = '';
  public stop3Price: string = '';
  public stop3PriceImg: Maybe<TextureAsset> = null;
  public stop3Plate: Maybe<TextureAsset> = null;
  public stop3Dim: string = STOP_DIM_OFF;
  public stop3Picked: boolean = false;
  public stopPrimaryText: string = '';
  public plateGoldWideImg: Maybe<TextureAsset> = null;
  public storeRowImg: Maybe<TextureAsset> = null;
  public gemIconImg: Maybe<TextureAsset> = null;
  public gemStoreBannerImg: Maybe<TextureAsset> = null;
  public marketBannerImg: Maybe<TextureAsset> = null;
  public stopPrimaryDim: string = STOP_DIM_ON;
  public stopSecondaryText: string = '';
  public mapShow: boolean = false;
  public mapBg: Maybe<TextureAsset> = null;
  public mapTrails: Maybe<TextureAsset> = null;
  public mapBoard: string = '';
  public mapGold: string = '';
  public mapGems: string = '';
  public mapLegendShow: boolean = true;
  public mapSelShow: boolean = false;
  public mapSelName: string = '';
  public mapSelRule: string = '';
  public mapSelGold: string = '';
  public mapGrpWeak: boolean = false;
  public mapGrpWeakTxt: string = '';
  public mapGrpAverage: boolean = false;
  public mapGrpAverageTxt: string = '';
  public mapGrpSharp: boolean = false;
  public mapGrpSharpTxt: string = '';
  public mapPrimaryText: string = '';
  /** Enter dungeon button: the gold plate when a node is chosen, the dark wide plate otherwise; the matching label shows. */
  public mapPlateImg: Maybe<TextureAsset> = null;
  public mapPrimaryOn: boolean = false;
  public mapPrimaryOffShow: boolean = true;
  /** Optional Favors icon before the Favors text on the run map header and the market header (null until the art exists; Image with a null source draws nothing). */
  public mapUiFavorsIcon: Maybe<TextureAsset> = null;
  public mapFavors: string = '';
  public stopFavorsIcon: Maybe<TextureAsset> = null;
  public stopFavors: string = '';
  public mapPrimaryBg: string = STOP_PRIMARY_OFF;
  public mapPrimaryDim: string = STOP_DIM_ON;
  public mapUiPlaque: Maybe<TextureAsset> = null;
  public mapUiPawnWeak: Maybe<TextureAsset> = null;
  public mapUiPawnAverage: Maybe<TextureAsset> = null;
  public mapUiPawnSharp: Maybe<TextureAsset> = null;
  public mapUiCoin: Maybe<TextureAsset> = null;
  public mapUiBadgeLock: Maybe<TextureAsset> = null;
  public mapUiBadgeCheck: Maybe<TextureAsset> = null;
  public mapUiBadgeBlocked: Maybe<TextureAsset> = null;
  public mapUiMarker: Maybe<TextureAsset> = null;
  public mapUiHeader: Maybe<TextureAsset> = null;
  public mapUiGoldstack: Maybe<TextureAsset> = null;
  public mapUiButton: Maybe<TextureAsset> = null;
  public mapUiPanel: Maybe<TextureAsset> = null;
  public mapPawnX: number = 0;
  public mapPawnY: number = 0;
  public mapN0X: number = 0;
  public mapN0Y: number = MAP_PARK_Y;
  public mapN0Icon: Maybe<TextureAsset> = null;
  public mapN0Tap: boolean = false;
  public mapN0Sel: boolean = false;
  public mapN0Dim: boolean = false;
  public mapN0Done: boolean = false;
  public mapN0Lock: boolean = false;
  public mapN0R1: boolean = false;
  public mapN0R2: boolean = false;
  public mapN0R3: boolean = false;
  public mapN0C2: boolean = false;
  public mapN0C3: boolean = false;
  public mapN0Blocked: boolean = false;
  public mapN0P0: Maybe<TextureAsset> = null;
  public mapN0P1: Maybe<TextureAsset> = null;
  public mapN0P2: Maybe<TextureAsset> = null;
  public mapN1X: number = 0;
  public mapN1Y: number = MAP_PARK_Y;
  public mapN1Icon: Maybe<TextureAsset> = null;
  public mapN1Tap: boolean = false;
  public mapN1Sel: boolean = false;
  public mapN1Dim: boolean = false;
  public mapN1Done: boolean = false;
  public mapN1Lock: boolean = false;
  public mapN1R1: boolean = false;
  public mapN1R2: boolean = false;
  public mapN1R3: boolean = false;
  public mapN1C2: boolean = false;
  public mapN1C3: boolean = false;
  public mapN1Blocked: boolean = false;
  public mapN1P0: Maybe<TextureAsset> = null;
  public mapN1P1: Maybe<TextureAsset> = null;
  public mapN1P2: Maybe<TextureAsset> = null;
  public mapN2X: number = 0;
  public mapN2Y: number = MAP_PARK_Y;
  public mapN2Icon: Maybe<TextureAsset> = null;
  public mapN2Tap: boolean = false;
  public mapN2Sel: boolean = false;
  public mapN2Dim: boolean = false;
  public mapN2Done: boolean = false;
  public mapN2Lock: boolean = false;
  public mapN2R1: boolean = false;
  public mapN2R2: boolean = false;
  public mapN2R3: boolean = false;
  public mapN2C2: boolean = false;
  public mapN2C3: boolean = false;
  public mapN2Blocked: boolean = false;
  public mapN2P0: Maybe<TextureAsset> = null;
  public mapN2P1: Maybe<TextureAsset> = null;
  public mapN2P2: Maybe<TextureAsset> = null;
  public mapN3X: number = 0;
  public mapN3Y: number = MAP_PARK_Y;
  public mapN3Icon: Maybe<TextureAsset> = null;
  public mapN3Tap: boolean = false;
  public mapN3Sel: boolean = false;
  public mapN3Dim: boolean = false;
  public mapN3Done: boolean = false;
  public mapN3Lock: boolean = false;
  public mapN3R1: boolean = false;
  public mapN3R2: boolean = false;
  public mapN3R3: boolean = false;
  public mapN3C2: boolean = false;
  public mapN3C3: boolean = false;
  public mapN3Blocked: boolean = false;
  public mapN3P0: Maybe<TextureAsset> = null;
  public mapN3P1: Maybe<TextureAsset> = null;
  public mapN3P2: Maybe<TextureAsset> = null;
  public mapN4X: number = 0;
  public mapN4Y: number = MAP_PARK_Y;
  public mapN4Icon: Maybe<TextureAsset> = null;
  public mapN4Tap: boolean = false;
  public mapN4Sel: boolean = false;
  public mapN4Dim: boolean = false;
  public mapN4Done: boolean = false;
  public mapN4Lock: boolean = false;
  public mapN4R1: boolean = false;
  public mapN4R2: boolean = false;
  public mapN4R3: boolean = false;
  public mapN4C2: boolean = false;
  public mapN4C3: boolean = false;
  public mapN4Blocked: boolean = false;
  public mapN4P0: Maybe<TextureAsset> = null;
  public mapN4P1: Maybe<TextureAsset> = null;
  public mapN4P2: Maybe<TextureAsset> = null;
  public mapN5X: number = 0;
  public mapN5Y: number = MAP_PARK_Y;
  public mapN5Icon: Maybe<TextureAsset> = null;
  public mapN5Tap: boolean = false;
  public mapN5Sel: boolean = false;
  public mapN5Dim: boolean = false;
  public mapN5Done: boolean = false;
  public mapN5Lock: boolean = false;
  public mapN5R1: boolean = false;
  public mapN5R2: boolean = false;
  public mapN5R3: boolean = false;
  public mapN5C2: boolean = false;
  public mapN5C3: boolean = false;
  public mapN5Blocked: boolean = false;
  public mapN5P0: Maybe<TextureAsset> = null;
  public mapN5P1: Maybe<TextureAsset> = null;
  public mapN5P2: Maybe<TextureAsset> = null;
  public mapN6X: number = 0;
  public mapN6Y: number = MAP_PARK_Y;
  public mapN6Icon: Maybe<TextureAsset> = null;
  public mapN6Tap: boolean = false;
  public mapN6Sel: boolean = false;
  public mapN6Dim: boolean = false;
  public mapN6Done: boolean = false;
  public mapN6Lock: boolean = false;
  public mapN6R1: boolean = false;
  public mapN6R2: boolean = false;
  public mapN6R3: boolean = false;
  public mapN6C2: boolean = false;
  public mapN6C3: boolean = false;
  public mapN6Blocked: boolean = false;
  public mapN6P0: Maybe<TextureAsset> = null;
  public mapN6P1: Maybe<TextureAsset> = null;
  public mapN6P2: Maybe<TextureAsset> = null;
  public mapN7X: number = 0;
  public mapN7Y: number = MAP_PARK_Y;
  public mapN7Icon: Maybe<TextureAsset> = null;
  public mapN7Tap: boolean = false;
  public mapN7Sel: boolean = false;
  public mapN7Dim: boolean = false;
  public mapN7Done: boolean = false;
  public mapN7Lock: boolean = false;
  public mapN7R1: boolean = false;
  public mapN7R2: boolean = false;
  public mapN7R3: boolean = false;
  public mapN7C2: boolean = false;
  public mapN7C3: boolean = false;
  public mapN7Blocked: boolean = false;
  public mapN7P0: Maybe<TextureAsset> = null;
  public mapN7P1: Maybe<TextureAsset> = null;
  public mapN7P2: Maybe<TextureAsset> = null;
  public mapN8X: number = 0;
  public mapN8Y: number = MAP_PARK_Y;
  public mapN8Icon: Maybe<TextureAsset> = null;
  public mapN8Tap: boolean = false;
  public mapN8Sel: boolean = false;
  public mapN8Dim: boolean = false;
  public mapN8Done: boolean = false;
  public mapN8Lock: boolean = false;
  public mapN8R1: boolean = false;
  public mapN8R2: boolean = false;
  public mapN8R3: boolean = false;
  public mapN8C2: boolean = false;
  public mapN8C3: boolean = false;
  public mapN8Blocked: boolean = false;
  public mapN8P0: Maybe<TextureAsset> = null;
  public mapN8P1: Maybe<TextureAsset> = null;
  public mapN8P2: Maybe<TextureAsset> = null;
  public mapN9X: number = 0;
  public mapN9Y: number = MAP_PARK_Y;
  public mapN9Icon: Maybe<TextureAsset> = null;
  public mapN9Tap: boolean = false;
  public mapN9Sel: boolean = false;
  public mapN9Dim: boolean = false;
  public mapN9Done: boolean = false;
  public mapN9Lock: boolean = false;
  public mapN9R1: boolean = false;
  public mapN9R2: boolean = false;
  public mapN9R3: boolean = false;
  public mapN9C2: boolean = false;
  public mapN9C3: boolean = false;
  public mapN9Blocked: boolean = false;
  public mapN9P0: Maybe<TextureAsset> = null;
  public mapN9P1: Maybe<TextureAsset> = null;
  public mapN9P2: Maybe<TextureAsset> = null;
  public mapN10X: number = 0;
  public mapN10Y: number = MAP_PARK_Y;
  public mapN10Icon: Maybe<TextureAsset> = null;
  public mapN10Tap: boolean = false;
  public mapN10Sel: boolean = false;
  public mapN10Dim: boolean = false;
  public mapN10Done: boolean = false;
  public mapN10Lock: boolean = false;
  public mapN10R1: boolean = false;
  public mapN10R2: boolean = false;
  public mapN10R3: boolean = false;
  public mapN10C2: boolean = false;
  public mapN10C3: boolean = false;
  public mapN10Blocked: boolean = false;
  public mapN10P0: Maybe<TextureAsset> = null;
  public mapN10P1: Maybe<TextureAsset> = null;
  public mapN10P2: Maybe<TextureAsset> = null;
  public mapN11X: number = 0;
  public mapN11Y: number = MAP_PARK_Y;
  public mapN11Icon: Maybe<TextureAsset> = null;
  public mapN11Tap: boolean = false;
  public mapN11Sel: boolean = false;
  public mapN11Dim: boolean = false;
  public mapN11Done: boolean = false;
  public mapN11Lock: boolean = false;
  public mapN11R1: boolean = false;
  public mapN11R2: boolean = false;
  public mapN11R3: boolean = false;
  public mapN11C2: boolean = false;
  public mapN11C3: boolean = false;
  public mapN11Blocked: boolean = false;
  public mapN11P0: Maybe<TextureAsset> = null;
  public mapN11P1: Maybe<TextureAsset> = null;
  public mapN11P2: Maybe<TextureAsset> = null;
  public flatBoardShow: boolean = !SHOW_3D_TILES;
  public hlBoard: boolean = false;
  public hlPopup: boolean = false;
  public hlStepper: boolean = false;
  public hlPace: boolean = false;
  public p0Hl: boolean = false;
  public p0HlGold: boolean = false;
  public p0HlSets: boolean = false;
  public p1Hl: boolean = false;
  public p1HlGold: boolean = false;
  public p1HlSets: boolean = false;
  public p2Hl: boolean = false;
  public p2HlGold: boolean = false;
  public p2HlSets: boolean = false;
  public p3Hl: boolean = false;
  public p3HlGold: boolean = false;
  public p3HlSets: boolean = false;
  public a0Hl: boolean = false;
  public a0Dim: string = STOP_DIM_OFF;
  public a1Hl: boolean = false;
  public a1Dim: string = STOP_DIM_OFF;
  public a2Hl: boolean = false;
  public a2Dim: string = STOP_DIM_OFF;
  public a3Hl: boolean = false;
  public a3Dim: string = STOP_DIM_OFF;
  public a4Hl: boolean = false;
  public a4Dim: string = STOP_DIM_OFF;
  public a5Hl: boolean = false;
  public a5Dim: string = STOP_DIM_OFF;
  public a6Hl: boolean = false;
  public a6Dim: string = STOP_DIM_OFF;
  /** Opacity of the pulsing gold outline on the Roll button (slot 0); 0 = hidden. */
  public rollPulseOpacity: number = 0;
  public c0Hl: boolean = false;
  public c1Hl: boolean = false;
  public c2Hl: boolean = false;
  public c3Hl: boolean = false;
  public c4Hl: boolean = false;
  public c5Hl: boolean = false;
  public c6Hl: boolean = false;
  public c7Hl: boolean = false;
  /** Siege picker (mini-map of the board plus up to 4 target buttons). pk<slot>*: one strip per board slot; pr<row>*: one target button. */
  public showSiegePick: boolean = false;
  public pickTitle: string = '';
  public pickH: number = 1000;
  public pk0Dim: string = PICK_DIM_NONE;
  public pk0Edge: string = PICK_DIM_NONE;
  public pk0Name: string = '';
  public pk0Pct: string = '';
  public pk0PctClr: string = PICK_DIM_NONE;
  public pk0Hl: boolean = false;
  public pk1Dim: string = PICK_DIM_NONE;
  public pk1Edge: string = PICK_DIM_NONE;
  public pk1Name: string = '';
  public pk1Pct: string = '';
  public pk1PctClr: string = PICK_DIM_NONE;
  public pk1Hl: boolean = false;
  public pk2Dim: string = PICK_DIM_NONE;
  public pk2Edge: string = PICK_DIM_NONE;
  public pk2Name: string = '';
  public pk2Pct: string = '';
  public pk2PctClr: string = PICK_DIM_NONE;
  public pk2Hl: boolean = false;
  public pk3Dim: string = PICK_DIM_NONE;
  public pk3Edge: string = PICK_DIM_NONE;
  public pk3Name: string = '';
  public pk3Pct: string = '';
  public pk3PctClr: string = PICK_DIM_NONE;
  public pk3Hl: boolean = false;
  public pk4Dim: string = PICK_DIM_NONE;
  public pk4Edge: string = PICK_DIM_NONE;
  public pk4Name: string = '';
  public pk4Pct: string = '';
  public pk4PctClr: string = PICK_DIM_NONE;
  public pk4Hl: boolean = false;
  public pk5Dim: string = PICK_DIM_NONE;
  public pk5Edge: string = PICK_DIM_NONE;
  public pk5Name: string = '';
  public pk5Pct: string = '';
  public pk5PctClr: string = PICK_DIM_NONE;
  public pk5Hl: boolean = false;
  public pk6Dim: string = PICK_DIM_NONE;
  public pk6Edge: string = PICK_DIM_NONE;
  public pk6Name: string = '';
  public pk6Pct: string = '';
  public pk6PctClr: string = PICK_DIM_NONE;
  public pk6Hl: boolean = false;
  public pk7Dim: string = PICK_DIM_NONE;
  public pk7Edge: string = PICK_DIM_NONE;
  public pk7Name: string = '';
  public pk7Pct: string = '';
  public pk7PctClr: string = PICK_DIM_NONE;
  public pk7Hl: boolean = false;
  public pk8Dim: string = PICK_DIM_NONE;
  public pk8Edge: string = PICK_DIM_NONE;
  public pk8Name: string = '';
  public pk8Pct: string = '';
  public pk8PctClr: string = PICK_DIM_NONE;
  public pk8Hl: boolean = false;
  public pk9Dim: string = PICK_DIM_NONE;
  public pk9Edge: string = PICK_DIM_NONE;
  public pk9Name: string = '';
  public pk9Pct: string = '';
  public pk9PctClr: string = PICK_DIM_NONE;
  public pk9Hl: boolean = false;
  public pk10Dim: string = PICK_DIM_NONE;
  public pk10Edge: string = PICK_DIM_NONE;
  public pk10Name: string = '';
  public pk10Pct: string = '';
  public pk10PctClr: string = PICK_DIM_NONE;
  public pk10Hl: boolean = false;
  public pk11Dim: string = PICK_DIM_NONE;
  public pk11Edge: string = PICK_DIM_NONE;
  public pk11Name: string = '';
  public pk11Pct: string = '';
  public pk11PctClr: string = PICK_DIM_NONE;
  public pk11Hl: boolean = false;
  public pk12Dim: string = PICK_DIM_NONE;
  public pk12Edge: string = PICK_DIM_NONE;
  public pk12Name: string = '';
  public pk12Pct: string = '';
  public pk12PctClr: string = PICK_DIM_NONE;
  public pk12Hl: boolean = false;
  public pk13Dim: string = PICK_DIM_NONE;
  public pk13Edge: string = PICK_DIM_NONE;
  public pk13Name: string = '';
  public pk13Pct: string = '';
  public pk13PctClr: string = PICK_DIM_NONE;
  public pk13Hl: boolean = false;
  public pk14Dim: string = PICK_DIM_NONE;
  public pk14Edge: string = PICK_DIM_NONE;
  public pk14Name: string = '';
  public pk14Pct: string = '';
  public pk14PctClr: string = PICK_DIM_NONE;
  public pk14Hl: boolean = false;
  public pk15Dim: string = PICK_DIM_NONE;
  public pk15Edge: string = PICK_DIM_NONE;
  public pk15Name: string = '';
  public pk15Pct: string = '';
  public pk15PctClr: string = PICK_DIM_NONE;
  public pk15Hl: boolean = false;
  public pk16Dim: string = PICK_DIM_NONE;
  public pk16Edge: string = PICK_DIM_NONE;
  public pk16Name: string = '';
  public pk16Pct: string = '';
  public pk16PctClr: string = PICK_DIM_NONE;
  public pk16Hl: boolean = false;
  public pk17Dim: string = PICK_DIM_NONE;
  public pk17Edge: string = PICK_DIM_NONE;
  public pk17Name: string = '';
  public pk17Pct: string = '';
  public pk17PctClr: string = PICK_DIM_NONE;
  public pk17Hl: boolean = false;
  public pk18Dim: string = PICK_DIM_NONE;
  public pk18Edge: string = PICK_DIM_NONE;
  public pk18Name: string = '';
  public pk18Pct: string = '';
  public pk18PctClr: string = PICK_DIM_NONE;
  public pk18Hl: boolean = false;
  public pk19Dim: string = PICK_DIM_NONE;
  public pk19Edge: string = PICK_DIM_NONE;
  public pk19Name: string = '';
  public pk19Pct: string = '';
  public pk19PctClr: string = PICK_DIM_NONE;
  public pk19Hl: boolean = false;
  public pr0Show: boolean = false;
  public pr0Title: string = '';
  public pr0Sub: string = '';
  public pr0Pct: string = '';
  public pr0PctClr: string = PICK_DIM_NONE;
  public pr0Hl: boolean = false;
  public pr1Show: boolean = false;
  public pr1Title: string = '';
  public pr1Sub: string = '';
  public pr1Pct: string = '';
  public pr1PctClr: string = PICK_DIM_NONE;
  public pr1Hl: boolean = false;
  public pr2Show: boolean = false;
  public pr2Title: string = '';
  public pr2Sub: string = '';
  public pr2Pct: string = '';
  public pr2PctClr: string = PICK_DIM_NONE;
  public pr2Hl: boolean = false;
  public pr3Show: boolean = false;
  public pr3Title: string = '';
  public pr3Sub: string = '';
  public pr3Pct: string = '';
  public pr3PctClr: string = PICK_DIM_NONE;
  public pr3Hl: boolean = false;
  /** Tap commands: XAML Buttons bind Command="{Binding events.onX}" (JungleSwing GameOverScreen pattern). */
  override readonly events = {
    onZone0,
    onZone1,
    onZone2,
    onZone3,
    onZone4,
    onZone5,
    onZone6,
    onZone7,
    onZone8,
    onZone9,
    onAct0,
    onAct1,
    onAct2,
    onAct3,
    onAct4,
    onAct5,
    onAct6,
    onBribeMinus,
    onBribePlus,
    onBribeAmount,
    onChoose0,
    onChoose1,
    onChoose2,
    onChoose3,
    onChoose4,
    onChoose5,
    onChoose6,
    onChoose7,
    onChooserMore,
    onChooserBack,
    onPickTile0,
    onPickTile1,
    onPickTile2,
    onPickTile3,
    onPickTile4,
    onPickTile5,
    onPickTile6,
    onPickTile7,
    onPickTile8,
    onPickTile9,
    onPickTile10,
    onPickTile11,
    onPickTile12,
    onPickTile13,
    onPickTile14,
    onPickTile15,
    onPickTile16,
    onPickTile17,
    onPickTile18,
    onPickTile19,
    onPickRow0,
    onPickRow1,
    onPickRow2,
    onPickRow3,
    onPickCancel,
    onPopupContinue,
    onLessonCardOk,
    onPlayAgain,
    onEndMenu,
    onAchMore,
    onAchBack,
    onRecBack,
    onStoreTabUp,
    onStoreTabAv,
    onStoreBack,
    onStoreBuy0,
    onStoreBuy1,
    onStoreBuy2,
    onStoreBuy3,
    onStoreBuy4,
    onStoreBuy5,
    onStoreBuy6,
    onStoreBuy7,
    onStoreBuy8,
    onStoreBuy9,
    onMenuOpen,
    onLeaveConfirm,
    onLeaveStay,
    onHudMusicLevel,
    onHudSfxLevel,
    onHudToggleHaptics,
    onCoachNext,
    onCoachSkip,
    onCard0,
    onCard1,
    onCard2,
    onPaceToggle,
    onStopCard0,
    onStopCard1,
    onStopCard2,
    onStopCard3,
    onStopPrimary,
    onStopSecondary,
    onMapPrimary,
    onMapN0,
    onMapN1,
    onMapN2,
    onMapN3,
    onMapN4,
    onMapN5,
    onMapN6,
    onMapN7,
    onMapN8,
    onMapN9,
    onMapN10,
    onMapN11,
  };
}

function colorIndex(hex: string): number {
  return GAME_DATA.playerColors.indexOf(hex);
}

/** A market card can be picked: not owned and affordable. */
function stopEntrySelectable(e: OfferEntry): boolean {
  return !e.owned && e.affordable;
}

/** Achievement text for the player: the web game's {lucky} / {tough} / {rent} placeholders filled as the dungeon edition words them (same words as the earned popup); nothing in braces is left. */
function achText(s: string): string {
  return plain(s).replace(/\{lucky\}/g, 'lucky').replace(/\{tough\}/g, 'tough').replace(/\{rent\}/g, 'toll').replace(/\{[^}]*\}/g, '');
}

function plain(s: string): string {
  return s.replace(/−/g, '-').replace(/’/g, "'");
}

interface CardBits {
  badge: string;
  good: boolean;
  bad: boolean;
  tag: string;
  tagColor: number;
  stripe: string;
}

/** Stripe key: the set colour (hex, as in GAME_DATA.sets) or the side-card type; UI/DcHud.xaml DcStripe maps it to a fill. */
function stripeKey(sp: SpaceView): string {
  if (sp.setColor !== null) return sp.setColor;
  const m = /^cards_side_([a-z]+)/.exec(sp.cardKey);
  return m !== null ? (m[1] ?? '') : '';
}

/** One card in web terms: a toll coin badge (number, +N, -N, Steal N), a seat tag for the owner or the standing bribe leader, a stripe key. */
function cardBits(view: MatchView, sp: SpaceView): CardBits {
  let badge = '';
  let good = false;
  let bad = false;
  if (sp.tollText !== null) {
    const m = /(\d+)/.exec(sp.tollText);
    badge = m !== null ? (m[1] ?? '') : plain(sp.tollText);
  } else if (sp.sideText !== null) {
    badge = plain(sp.sideText);
    good = badge.startsWith('+');
    bad = badge.startsWith('-') || badge.startsWith('Steal');
  }
  let tag = '';
  let tagColor = -1;
  if (sp.ownerName === null && sp.bribe !== null) {
    tag = `Bid ${sp.bribe.amount}`;
    tagColor = colorIndex(sp.bribe.color);
  }
  void view;
  return {badge, good, bad, tag, tagColor, stripe: stripeKey(sp)};
}

/** Board outline seat: the owner wins, otherwise the standing bribe leader during bidding, else none. */
function outlineIndex(sp: SpaceView): number {
  if (sp.ownerColor !== null) return colorIndex(sp.ownerColor);
  if (sp.bribe !== null) return colorIndex(sp.bribe.color);
  return -1;
}

const FRAME_COLORS = ['#F49D37', '#3A86FF', '#9B5DE5', '#06A77D'];
/** Pending-bid frames use the leader's color at 60% alpha so they read lighter than an owned frame. */
const FRAME_BID_ALPHA = '99';
/** Owned chambers: a light floor tint over the card scrim (the vat liquid is a 3D slab in DcGameComponent). */
const OWNER_TINT_ALPHA = '33';
/** Owner tint strength at full close-up: none (alpha byte 00); the overview keeps its normal strength (OWNER_TINT_ALPHA). */
const OWNER_FILL_CLOSEUP_ALPHA = 0;
/** Close-up progress 0..1 (quantized to 0.05) used for the owner fill; written by easeCamera, read by frameBits. */
let ownerFillK = 0;

/** Alpha byte (two hex digits) of the owner fill for close-up progress k: overview alpha eased toward OWNER_FILL_CLOSEUP_ALPHA. */
function ownerFillAlphaHex(k: number): string {
  const overviewAlpha = parseInt(OWNER_TINT_ALPHA, 16) / 255;
  const a = overviewAlpha + (OWNER_FILL_CLOSEUP_ALPHA - overviewAlpha) * k;
  const b = Math.max(0, Math.min(255, Math.round(a * 255)));
  return (b < 16 ? '0' : '') + b.toString(16).toUpperCase();
}

/** Rewrites the alpha of every owned slot tint (s{N}Ot) to the current close-up progress; unowned slots stay transparent. */
function applyOwnerFill(vm: DcHudViewModel): void {
  const w = vm as unknown as Record<string, string>;
  const alpha = ownerFillAlphaHex(ownerFillK);
  for (let n = 0; n < 2 * SLOT_ROWS; n++) {
    const key = `s${n}Ot`;
    const cur = w[key];
    if (cur === undefined || cur.length !== 9 || cur === '#00000000') continue;
    const next = '#' + alpha + cur.slice(3);
    if (next !== cur) w[key] = next;
  }
}

/** Group key of a slot's space for the frame: 'o<seat color>' for an owned space, 'b<leader color>' for a pending bid, '' for none. Owned and bid never share a key. */
function frameGroupKey(view: MatchView, boardLen: number, slot: number): string {
  const sp = view.spaces[slotToSpace(boardLen, slot)];
  if (sp === undefined) return '';
  if (sp.ownerColor !== null) return 'o' + colorIndex(sp.ownerColor);
  if (sp.bribe !== null) return 'b' + colorIndex(sp.bribe.color);
  return '';
}

/** Slot of the space directly above (dRow -1) or below (dRow +1) on screen in the same column, or -1 off the board. */
function slotNeighbor(slot: number, dRow: number): number {
  const c = slotCell(slot);
  const row = c.row + dRow;
  if (row < 0 || row >= SLOT_ROWS) return -1;
  return c.left ? SLOT_ROWS - 1 - row : SLOT_ROWS + row;
}

interface FrameBits {
  show: boolean;
  color: string;
  top: boolean;
  bottom: boolean;
  tab: boolean;
  letter: string;
  /** Full-strength seat color for the tab fill (the frame color is lighter for a pending bid). */
  tabColor: string;
  /** 20% owner tint over the card scrim (alpha 33), transparent when not owned. */
  tint: string;
}

/** Owner frame of one slot: one frame per run of adjacent same-owner spaces (side bars on every framed space, a top cap on the
 *  highest, a bottom cap on the lowest, a letter tab on the highest). Adjacent pending bids with the same leader group the same way (never with owned), lighter, with a full-strength tab showing the leading bidder's initial. */
function frameBits(view: MatchView, boardLen: number, slot: number): FrameBits {
  const sp = view.spaces[slotToSpace(boardLen, slot)];
  const o = sp === undefined ? -1 : outlineIndex(sp);
  const base = FRAME_COLORS[o];
  if (sp === undefined || o < 0 || base === undefined) return {show: false, color: '#00000000', top: false, bottom: false, tab: false, letter: '', tabColor: '#00000000', tint: '#00000000'};
  const key = frameGroupKey(view, boardLen, slot);
  const up = slotNeighbor(slot, -1);
  const down = slotNeighbor(slot, 1);
  const joinUp = key !== '' && up >= 0 && frameGroupKey(view, boardLen, up) === key;
  const joinDown = key !== '' && down >= 0 && frameGroupKey(view, boardLen, down) === key;
  const owned = sp.ownerColor !== null;
  let letter = '';
  if (owned) {
    letter = sp.ownerName !== null ? sp.ownerName.trim().charAt(0).toUpperCase() : '';
  } else if (sp.bribe !== null) {
    const bribeSeat = sp.bribe.seat;
    const bidder = view.seats.find((x) => x.seat === bribeSeat);
    letter = bidder !== undefined ? bidder.name.trim().charAt(0).toUpperCase() : '';
  }
  return {
    show: true,
    color: owned ? base : '#' + FRAME_BID_ALPHA + base.slice(1),
    top: !joinUp,
    bottom: !joinDown,
    tab: !joinUp && letter !== '',
    letter,
    tabColor: base,
    tint: owned ? '#' + OWNER_TINT_ALPHA + base.slice(1) : '#00000000',
  };
}
function pawnMask(sp: SpaceView): boolean[] {
  const m = [false, false, false, false];
  for (const p of sp.pawns) {
    const c = colorIndex(p.color);
    if (c >= 0 && c < 4) m[c] = true;
  }
  return m;
}

const EDITION = (GAME_DATA.editions.dungeon ?? Object.values(GAME_DATA.editions)[0]) as unknown as {
  sets: Record<string, {name: string; tiles: string[]}>;
  moneyPrefix: string;
  moneySuffix: string;
  unit: string;
  unitPlural: string;
  castle: string;
  attackName: string;
};

/** Chambers in the dungeon edition's whole pool (every set's tiles plus the special side chambers); a board draws its length from these. */
function dungeonPoolSize(): number {
  return Object.values(EDITION.sets).reduce((n, set) => n + set.tiles.length, 0) + GAME_DATA.sideDeck.length;
}

function money(n: number): string {
  return `${EDITION.moneyPrefix}${n}${EDITION.moneySuffix}`;
}

function setNameOf(g: string, game?: GameState): string {
  return plain(game?.bossChamber !== undefined && game.bossChamber.set === g ? game.bossChamber.name : (EDITION.sets[g]?.name ?? g));
}

/** Card art of a board card: the key's own texture, or, for a boss chamber card whose own art is not registered yet, the generic single card (BOSS_CARD_FALLBACK_KEY). */
function cardTexture(key: string): Maybe<TextureAsset> {
  return dcTexture(key) ?? (key.startsWith('cards_boss_') ? dcTexture(BOSS_CARD_FALLBACK_KEY) : null);
}

/** Template key of a board space: the boss chamber's throne room on the boss board, else the chamber name's tile key ('' when none). */
function spaceTileKey(game: GameState, i: number): string {
  const name = chamberNameAt(game, i);
  return game.bossChamber !== undefined && name === game.bossChamber.name ? bossTileKeyForName(name) : tileTemplateKey(name);
}

/** The creature that lives on the chamber where a toll knocked a player out (a pure lookup by tile keys, independent of the 3D side): the creature homed on that exact chamber, else the first creature homed on another chamber of the same set, else null (no resident). */
function tollResident(match: Match, tile: number): {name: string; eats: boolean} | null {
  const game = match.game;
  const sp = game.spaces[tile];
  if (sp === undefined) return null;
  const own = creatureHomingOn(spaceTileKey(game, tile));
  if (own !== null || sp.t !== 'prop') return own;
  for (let i = 0; i < game.spaces.length; i++) {
    const o = game.spaces[i]!;
    if (i === tile || o.t !== 'prop' || o.g !== sp.g) continue;
    const c = creatureHomingOn(spaceTileKey(game, i));
    if (c !== null) return c;
  }
  return null;
}

/** The cause sentence of a knockout without its final period (the dungeon edition, which is the only one this HUD runs: EDITION above), or null for a cause with no special wording (the caller keeps the plain "knocked out" text). The cause comes from the knocked_out event, never from the position. */
function knockoutCauseText(match: Match, seat: number, cause: string, tile: number): string | null {
  const who = seat === match.humanSeat ? 'You' : (match.game.players[seat]?.name ?? '?');
  const human = seat === match.humanSeat;
  if (cause === 'toll') {
    const res = tollResident(match, tile);
    if (res !== null && !res.eats) return `${who} couldn't pay the toll and ${human ? 'are' : 'is'} knocked out`; // a human-like or otherwise non-eating resident never eats anyone
    return `${who} couldn't pay the toll and ${human ? 'were' : 'was'} eaten${res !== null ? ` by ${res.name}` : ''}`;
  }
  if (cause === 'tough') return `${who} never escaped the dungeon`;
  return null;
}

/** One event in words, or '' when it is not worth a ticker line. */
function describeEvent(match: Match, m: MatchEvent): string {
  const n = (seat: number | null): string => (seat === null ? 'nobody' : (match.game.players[seat]?.name ?? '?'));
  const setName = (g: string): string => setNameOf(g, match.game);
  const you = (seat: number | null): boolean => seat !== null && seat === match.humanSeat;
  const e = m.event;
  switch (e.type) {
    case 'rolled':
      return `${n(e.seat)} rolled ${e.total}`;
    case 'moved':
      return `${n(e.seat)} moved to ${plain(chamberNameAt(match.game, e.to))}`;
    case 'bribed':
      return `${n(e.seat)} bribed ${e.amount} for ${setName(e.set)}`;
    case 'bribe_raised':
      return `${n(e.seat)} outbid ${n(e.previous)} for ${setName(e.set)} (${e.amount})`;
    case 'bought':
      return `${n(e.seat)} bought ${setName(e.set)} for ${e.price}`;
    case 'toll_paid':
      if (e.paid <= 0) return `${n(e.seat)} could not pay ${n(e.owner)}'s toll`;
      return `${n(e.seat)} paid ${e.paid} toll to ${n(e.owner)}${e.paid >= e.amount && tollCastleGold(match, e) > 0 ? ` (${tollCastleGold(match, e)} for the castle)` : ''}`;
    case 'grace':
      return `${you(e.owner) ? 'You' : n(e.owner)} spared ${you(e.seat) ? 'you' : n(e.seat)} the toll on ${setName(e.set)}.`;
    case 'lucky': {
      // the treasure roll fields are optional on the core event: read them through a narrow cast so this compiles with or without them
      const roll = (e as {roll?: number}).roll;
      if (roll !== undefined) return `${you(e.seat) ? 'You' : n(e.seat)} rolled a ${roll} and found ${e.amount} gold.`;
      return `${n(e.seat)} found ${e.amount} gold`;
    }
    case 'tough':
      return `${n(e.seat)} lost ${e.paid} gold`;
    case 'thief':
      return e.target === null ? `${n(e.seat)} found nothing to steal` : `${n(e.seat)} stole ${e.paid} from ${n(e.target)}`;
    case 'tribute':
      return `${n(e.seat)} collected ${e.total} tribute`;
    case 'fee_paid':
      return `${n(e.seat)} paid a ${e.paid} fee`;
    case 'reinforced':
      return `${n(e.seat)} added ${e.castle ? 'a castle' : 'an ogre'} to ${setName(e.set)}`;
    case 'doublecross':
      return `${n(e.seat)} rolled doubles on their own set, ${setName(e.set)} (${e.outcome === 'set_lost' ? 'set lost' : 'ogre lost'})`;
    case 'siege':
      {
        const att = you(e.seat) ? 'You' : n(e.seat);
        const def = you(e.defender) ? 'you' : n(e.defender);
        const to = setName(e.to);
        if (!e.win) return `${att} attacked ${to} and failed.`;
        if (e.captured) return `${att} took ${to} from ${def}.`;
        return `${you(e.seat) ? 'Your' : `${att}'s`} attack cost ${def} an ogre on ${to}.`;
      }
    case 'phase_ended':
      return e.settled.length === 0 ? '' : `Bribes settled: ${e.settled.map((s) => `${n(s.who)} won ${setName(s.set)} for ${s.amount}`).join(', ')}`;
    case 'knocked_out':
      return knockoutCauseText(match, e.seat, e.cause, e.tile) ?? `${n(e.seat)} ${you(e.seat) ? 'are' : 'is'} knocked out`;
    case 'timed_out':
      return `${n(e.seat)} ran out of time`;
    case 'game_over':
      return 'Game over';
    case 'bailout':
      return you(e.seat) ? 'The dungeon pays your debt. Once.' : `${n(e.seat)} was bailed out with ${e.coins} gold.`;
    case 'castle_income':
      return you(e.seat) ? `+${e.amount} gold from your castle` : `${n(e.seat)} collects ${e.amount} from a castle`;
    default:
      return '';
  }
}

/** The chart's view-model values (everything the XAML chart block binds), built once per data change. */
interface WinChartView {
  show: boolean;
  top: number;
  calc: string;
  note: string;
  colW: number;
  colors: string[];
  legNames: string[];
  legPcts: string[];
  labels: string[];
  tops: number[][];
}

/** Writes a built chart into the view model (12 columns x 4 bars, 4 colors, 4 legend rows); empty slots get zero height and no text. */
function setWinChart(vm: DcHudViewModel, c: WinChartView): void {
  const rec = vm as unknown as Record<string, string | number | boolean>;
  vm.chShow = c.show;
  vm.chTop = c.top;
  vm.chCalc = c.calc;
  vm.chCalcShow = c.calc !== '';
  vm.chNote = c.note;
  vm.chColW = c.colW;
  for (let k = 0; k < 4; k++) {
    rec['chClr' + k] = c.colors[k] ?? '#888888';
    rec['chLegS' + k] = c.legNames[k] !== undefined;
    rec['chLegN' + k] = c.legNames[k] ?? '';
    rec['chLegP' + k] = c.legPcts[k] ?? '';
  }
  for (let col = 0; col < 12; col++) {
    rec['chC' + col + 'L'] = c.labels[col] ?? '';
    for (let k = 0; k < 4; k++) rec['chC' + col + 'T' + k] = c.tops[col]?.[k] ?? 0;
  }
}

/** standing[space] = true while that space has a 3D ogre or castle standing (DcGameComponent), so its 2D sprite is hidden. */
function pushView(vm: DcHudViewModel, view: MatchView, standing: readonly boolean[] = []): void {
  const boardLen = view.spaces.length;
  vm.waitDy = (boardRows(boardLen) - SLOT_ROWS) * ROW_PITCH;
  vm.roundText = view.header.roundText;
  vm.turnText = plain(view.header.phaseText !== '' ? `${view.header.turnText}  ${view.header.phaseText}` : view.header.turnText);
  vm.turnLabel = plain(view.header.turnText);
  const n = Math.max(1, view.seats.length);
  vm.seatW = Math.floor((1032 - 8 * (n - 1)) / n);
  const turnSeat = view.seats.find((x) => x.isTurn);
  const tcol = turnSeat !== undefined ? colorIndex(turnSeat.color) : -1;
  vm.tc0 = tcol === 0;
  vm.tc1 = tcol === 1;
  vm.tc2 = tcol === 2;
  vm.tc3 = tcol === 3;
  const wait = [false, false, false, false];
  for (const ws of view.waitingSeats) {
    const c = colorIndex(view.seats[ws]?.color ?? '');
    if (c >= 0 && c < 4) wait[c] = true;
  }
  vm.wt0 = wait[0] === true;
  vm.wt1 = wait[1] === true;
  vm.wt2 = wait[2] === true;
  vm.wt3 = wait[3] === true;
  const prompt = view.header.promptText;
  vm.statusText = plain(prompt !== '' ? prompt : view.header.phaseText !== '' ? view.header.phaseText : view.header.turnText);
    {
      const s = view.seats[0];
      vm.p0Show = s !== undefined;
      vm.p0Name = s ? s.name : '';
      vm.p0Gold = s ? (s.isOut ? 'Out' : s.goldText) : '';
      vm.p0Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p0Turn = s ? s.isTurn : false;
      vm.p0Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p0C0 = c === 0;
      vm.p0C1 = c === 1;
      vm.p0C2 = c === 2;
      vm.p0C3 = c === 3;
    }
    {
      const s = view.seats[1];
      vm.p1Show = s !== undefined;
      vm.p1Name = s ? s.name : '';
      vm.p1Gold = s ? (s.isOut ? 'Out' : s.goldText) : '';
      vm.p1Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p1Turn = s ? s.isTurn : false;
      vm.p1Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p1C0 = c === 0;
      vm.p1C1 = c === 1;
      vm.p1C2 = c === 2;
      vm.p1C3 = c === 3;
    }
    {
      const s = view.seats[2];
      vm.p2Show = s !== undefined;
      vm.p2Name = s ? s.name : '';
      vm.p2Gold = s ? (s.isOut ? 'Out' : s.goldText) : '';
      vm.p2Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p2Turn = s ? s.isTurn : false;
      vm.p2Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p2C0 = c === 0;
      vm.p2C1 = c === 1;
      vm.p2C2 = c === 2;
      vm.p2C3 = c === 3;
    }
    {
      const s = view.seats[3];
      vm.p3Show = s !== undefined;
      vm.p3Name = s ? s.name : '';
      vm.p3Gold = s ? (s.isOut ? 'Out' : s.goldText) : '';
      vm.p3Sets = s ? (s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`) : '';
      vm.p3Turn = s ? s.isTurn : false;
      vm.p3Opacity = s && s.isOut ? 0.4 : 1;
      const c = s ? colorIndex(s.color) : -1;
      vm.p3C0 = c === 0;
      vm.p3C1 = c === 1;
      vm.p3C2 = c === 2;
      vm.p3C3 = c === 3;
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 0)];
      vm.s0Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 0);
      vm.s0Fr = fb.show;
      vm.s0Fc = fb.color;
      vm.s0Ft = fb.top;
      vm.s0Fb = fb.bottom;
      vm.s0Fk = fb.tab;
      vm.s0Fl = fb.letter;
      vm.s0Fx = fb.tabColor;
      vm.s0Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s0Card = cardTexture(sp.cardKey);
        vm.s0Name = sp.name;
        vm.s0L1 = k.badge;
        vm.s0L2 = k.tag;
        vm.s0TagShow = k.tag !== '';
        vm.s0Stripe = k.stripe;
        vm.s0Good = k.good;
        vm.s0Bad = k.bad;
        vm.s0Here = sp.isCurrentPlayerHere;
        vm.s0Ogre = sp.ogres > 0;
        vm.s0Castle = sp.hasCastle;
        vm.s0T0 = k.tagColor === 0;
        vm.s0T1 = k.tagColor === 1;
        vm.s0T2 = k.tagColor === 2;
        vm.s0T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s0P0 = pw[0] === true;
        vm.s0P1 = pw[1] === true;
        vm.s0P2 = pw[2] === true;
        vm.s0P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 1)];
      vm.s1Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 1);
      vm.s1Fr = fb.show;
      vm.s1Fc = fb.color;
      vm.s1Ft = fb.top;
      vm.s1Fb = fb.bottom;
      vm.s1Fk = fb.tab;
      vm.s1Fl = fb.letter;
      vm.s1Fx = fb.tabColor;
      vm.s1Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s1Card = cardTexture(sp.cardKey);
        vm.s1Name = sp.name;
        vm.s1L1 = k.badge;
        vm.s1L2 = k.tag;
        vm.s1TagShow = k.tag !== '';
        vm.s1Stripe = k.stripe;
        vm.s1Good = k.good;
        vm.s1Bad = k.bad;
        vm.s1Here = sp.isCurrentPlayerHere;
        vm.s1Ogre = sp.ogres > 0;
        vm.s1Castle = sp.hasCastle;
        vm.s1T0 = k.tagColor === 0;
        vm.s1T1 = k.tagColor === 1;
        vm.s1T2 = k.tagColor === 2;
        vm.s1T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s1P0 = pw[0] === true;
        vm.s1P1 = pw[1] === true;
        vm.s1P2 = pw[2] === true;
        vm.s1P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 2)];
      vm.s2Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 2);
      vm.s2Fr = fb.show;
      vm.s2Fc = fb.color;
      vm.s2Ft = fb.top;
      vm.s2Fb = fb.bottom;
      vm.s2Fk = fb.tab;
      vm.s2Fl = fb.letter;
      vm.s2Fx = fb.tabColor;
      vm.s2Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s2Card = cardTexture(sp.cardKey);
        vm.s2Name = sp.name;
        vm.s2L1 = k.badge;
        vm.s2L2 = k.tag;
        vm.s2TagShow = k.tag !== '';
        vm.s2Stripe = k.stripe;
        vm.s2Good = k.good;
        vm.s2Bad = k.bad;
        vm.s2Here = sp.isCurrentPlayerHere;
        vm.s2Ogre = sp.ogres > 0;
        vm.s2Castle = sp.hasCastle;
        vm.s2T0 = k.tagColor === 0;
        vm.s2T1 = k.tagColor === 1;
        vm.s2T2 = k.tagColor === 2;
        vm.s2T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s2P0 = pw[0] === true;
        vm.s2P1 = pw[1] === true;
        vm.s2P2 = pw[2] === true;
        vm.s2P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 3)];
      vm.s3Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 3);
      vm.s3Fr = fb.show;
      vm.s3Fc = fb.color;
      vm.s3Ft = fb.top;
      vm.s3Fb = fb.bottom;
      vm.s3Fk = fb.tab;
      vm.s3Fl = fb.letter;
      vm.s3Fx = fb.tabColor;
      vm.s3Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s3Card = cardTexture(sp.cardKey);
        vm.s3Name = sp.name;
        vm.s3L1 = k.badge;
        vm.s3L2 = k.tag;
        vm.s3TagShow = k.tag !== '';
        vm.s3Stripe = k.stripe;
        vm.s3Good = k.good;
        vm.s3Bad = k.bad;
        vm.s3Here = sp.isCurrentPlayerHere;
        vm.s3Ogre = sp.ogres > 0;
        vm.s3Castle = sp.hasCastle;
        vm.s3T0 = k.tagColor === 0;
        vm.s3T1 = k.tagColor === 1;
        vm.s3T2 = k.tagColor === 2;
        vm.s3T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s3P0 = pw[0] === true;
        vm.s3P1 = pw[1] === true;
        vm.s3P2 = pw[2] === true;
        vm.s3P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 4)];
      vm.s4Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 4);
      vm.s4Fr = fb.show;
      vm.s4Fc = fb.color;
      vm.s4Ft = fb.top;
      vm.s4Fb = fb.bottom;
      vm.s4Fk = fb.tab;
      vm.s4Fl = fb.letter;
      vm.s4Fx = fb.tabColor;
      vm.s4Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s4Card = cardTexture(sp.cardKey);
        vm.s4Name = sp.name;
        vm.s4L1 = k.badge;
        vm.s4L2 = k.tag;
        vm.s4TagShow = k.tag !== '';
        vm.s4Stripe = k.stripe;
        vm.s4Good = k.good;
        vm.s4Bad = k.bad;
        vm.s4Here = sp.isCurrentPlayerHere;
        vm.s4Ogre = sp.ogres > 0;
        vm.s4Castle = sp.hasCastle;
        vm.s4T0 = k.tagColor === 0;
        vm.s4T1 = k.tagColor === 1;
        vm.s4T2 = k.tagColor === 2;
        vm.s4T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s4P0 = pw[0] === true;
        vm.s4P1 = pw[1] === true;
        vm.s4P2 = pw[2] === true;
        vm.s4P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 5)];
      vm.s5Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 5);
      vm.s5Fr = fb.show;
      vm.s5Fc = fb.color;
      vm.s5Ft = fb.top;
      vm.s5Fb = fb.bottom;
      vm.s5Fk = fb.tab;
      vm.s5Fl = fb.letter;
      vm.s5Fx = fb.tabColor;
      vm.s5Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s5Card = cardTexture(sp.cardKey);
        vm.s5Name = sp.name;
        vm.s5L1 = k.badge;
        vm.s5L2 = k.tag;
        vm.s5TagShow = k.tag !== '';
        vm.s5Stripe = k.stripe;
        vm.s5Good = k.good;
        vm.s5Bad = k.bad;
        vm.s5Here = sp.isCurrentPlayerHere;
        vm.s5Ogre = sp.ogres > 0;
        vm.s5Castle = sp.hasCastle;
        vm.s5T0 = k.tagColor === 0;
        vm.s5T1 = k.tagColor === 1;
        vm.s5T2 = k.tagColor === 2;
        vm.s5T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s5P0 = pw[0] === true;
        vm.s5P1 = pw[1] === true;
        vm.s5P2 = pw[2] === true;
        vm.s5P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 6)];
      vm.s6Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 6);
      vm.s6Fr = fb.show;
      vm.s6Fc = fb.color;
      vm.s6Ft = fb.top;
      vm.s6Fb = fb.bottom;
      vm.s6Fk = fb.tab;
      vm.s6Fl = fb.letter;
      vm.s6Fx = fb.tabColor;
      vm.s6Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s6Card = cardTexture(sp.cardKey);
        vm.s6Name = sp.name;
        vm.s6L1 = k.badge;
        vm.s6L2 = k.tag;
        vm.s6TagShow = k.tag !== '';
        vm.s6Stripe = k.stripe;
        vm.s6Good = k.good;
        vm.s6Bad = k.bad;
        vm.s6Here = sp.isCurrentPlayerHere;
        vm.s6Ogre = sp.ogres > 0;
        vm.s6Castle = sp.hasCastle;
        vm.s6T0 = k.tagColor === 0;
        vm.s6T1 = k.tagColor === 1;
        vm.s6T2 = k.tagColor === 2;
        vm.s6T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s6P0 = pw[0] === true;
        vm.s6P1 = pw[1] === true;
        vm.s6P2 = pw[2] === true;
        vm.s6P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 7)];
      vm.s7Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 7);
      vm.s7Fr = fb.show;
      vm.s7Fc = fb.color;
      vm.s7Ft = fb.top;
      vm.s7Fb = fb.bottom;
      vm.s7Fk = fb.tab;
      vm.s7Fl = fb.letter;
      vm.s7Fx = fb.tabColor;
      vm.s7Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s7Card = cardTexture(sp.cardKey);
        vm.s7Name = sp.name;
        vm.s7L1 = k.badge;
        vm.s7L2 = k.tag;
        vm.s7TagShow = k.tag !== '';
        vm.s7Stripe = k.stripe;
        vm.s7Good = k.good;
        vm.s7Bad = k.bad;
        vm.s7Here = sp.isCurrentPlayerHere;
        vm.s7Ogre = sp.ogres > 0;
        vm.s7Castle = sp.hasCastle;
        vm.s7T0 = k.tagColor === 0;
        vm.s7T1 = k.tagColor === 1;
        vm.s7T2 = k.tagColor === 2;
        vm.s7T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s7P0 = pw[0] === true;
        vm.s7P1 = pw[1] === true;
        vm.s7P2 = pw[2] === true;
        vm.s7P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 8)];
      vm.s8Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 8);
      vm.s8Fr = fb.show;
      vm.s8Fc = fb.color;
      vm.s8Ft = fb.top;
      vm.s8Fb = fb.bottom;
      vm.s8Fk = fb.tab;
      vm.s8Fl = fb.letter;
      vm.s8Fx = fb.tabColor;
      vm.s8Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s8Card = cardTexture(sp.cardKey);
        vm.s8Name = sp.name;
        vm.s8L1 = k.badge;
        vm.s8L2 = k.tag;
        vm.s8TagShow = k.tag !== '';
        vm.s8Stripe = k.stripe;
        vm.s8Good = k.good;
        vm.s8Bad = k.bad;
        vm.s8Here = sp.isCurrentPlayerHere;
        vm.s8Ogre = sp.ogres > 0;
        vm.s8Castle = sp.hasCastle;
        vm.s8T0 = k.tagColor === 0;
        vm.s8T1 = k.tagColor === 1;
        vm.s8T2 = k.tagColor === 2;
        vm.s8T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s8P0 = pw[0] === true;
        vm.s8P1 = pw[1] === true;
        vm.s8P2 = pw[2] === true;
        vm.s8P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 9)];
      vm.s9Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 9);
      vm.s9Fr = fb.show;
      vm.s9Fc = fb.color;
      vm.s9Ft = fb.top;
      vm.s9Fb = fb.bottom;
      vm.s9Fk = fb.tab;
      vm.s9Fl = fb.letter;
      vm.s9Fx = fb.tabColor;
      vm.s9Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s9Card = cardTexture(sp.cardKey);
        vm.s9Name = sp.name;
        vm.s9L1 = k.badge;
        vm.s9L2 = k.tag;
        vm.s9TagShow = k.tag !== '';
        vm.s9Stripe = k.stripe;
        vm.s9Good = k.good;
        vm.s9Bad = k.bad;
        vm.s9Here = sp.isCurrentPlayerHere;
        vm.s9Ogre = sp.ogres > 0;
        vm.s9Castle = sp.hasCastle;
        vm.s9T0 = k.tagColor === 0;
        vm.s9T1 = k.tagColor === 1;
        vm.s9T2 = k.tagColor === 2;
        vm.s9T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s9P0 = pw[0] === true;
        vm.s9P1 = pw[1] === true;
        vm.s9P2 = pw[2] === true;
        vm.s9P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 10)];
      vm.s10Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 10);
      vm.s10Fr = fb.show;
      vm.s10Fc = fb.color;
      vm.s10Ft = fb.top;
      vm.s10Fb = fb.bottom;
      vm.s10Fk = fb.tab;
      vm.s10Fl = fb.letter;
      vm.s10Fx = fb.tabColor;
      vm.s10Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s10Card = cardTexture(sp.cardKey);
        vm.s10Name = sp.name;
        vm.s10L1 = k.badge;
        vm.s10L2 = k.tag;
        vm.s10TagShow = k.tag !== '';
        vm.s10Stripe = k.stripe;
        vm.s10Good = k.good;
        vm.s10Bad = k.bad;
        vm.s10Here = sp.isCurrentPlayerHere;
        vm.s10Ogre = sp.ogres > 0;
        vm.s10Castle = sp.hasCastle;
        vm.s10T0 = k.tagColor === 0;
        vm.s10T1 = k.tagColor === 1;
        vm.s10T2 = k.tagColor === 2;
        vm.s10T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s10P0 = pw[0] === true;
        vm.s10P1 = pw[1] === true;
        vm.s10P2 = pw[2] === true;
        vm.s10P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 11)];
      vm.s11Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 11);
      vm.s11Fr = fb.show;
      vm.s11Fc = fb.color;
      vm.s11Ft = fb.top;
      vm.s11Fb = fb.bottom;
      vm.s11Fk = fb.tab;
      vm.s11Fl = fb.letter;
      vm.s11Fx = fb.tabColor;
      vm.s11Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s11Card = cardTexture(sp.cardKey);
        vm.s11Name = sp.name;
        vm.s11L1 = k.badge;
        vm.s11L2 = k.tag;
        vm.s11TagShow = k.tag !== '';
        vm.s11Stripe = k.stripe;
        vm.s11Good = k.good;
        vm.s11Bad = k.bad;
        vm.s11Here = sp.isCurrentPlayerHere;
        vm.s11Ogre = sp.ogres > 0;
        vm.s11Castle = sp.hasCastle;
        vm.s11T0 = k.tagColor === 0;
        vm.s11T1 = k.tagColor === 1;
        vm.s11T2 = k.tagColor === 2;
        vm.s11T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s11P0 = pw[0] === true;
        vm.s11P1 = pw[1] === true;
        vm.s11P2 = pw[2] === true;
        vm.s11P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 12)];
      vm.s12Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 12);
      vm.s12Fr = fb.show;
      vm.s12Fc = fb.color;
      vm.s12Ft = fb.top;
      vm.s12Fb = fb.bottom;
      vm.s12Fk = fb.tab;
      vm.s12Fl = fb.letter;
      vm.s12Fx = fb.tabColor;
      vm.s12Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s12Card = cardTexture(sp.cardKey);
        vm.s12Name = sp.name;
        vm.s12L1 = k.badge;
        vm.s12L2 = k.tag;
        vm.s12TagShow = k.tag !== '';
        vm.s12Stripe = k.stripe;
        vm.s12Good = k.good;
        vm.s12Bad = k.bad;
        vm.s12Here = sp.isCurrentPlayerHere;
        vm.s12Ogre = sp.ogres > 0;
        vm.s12Castle = sp.hasCastle;
        vm.s12T0 = k.tagColor === 0;
        vm.s12T1 = k.tagColor === 1;
        vm.s12T2 = k.tagColor === 2;
        vm.s12T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s12P0 = pw[0] === true;
        vm.s12P1 = pw[1] === true;
        vm.s12P2 = pw[2] === true;
        vm.s12P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 13)];
      vm.s13Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 13);
      vm.s13Fr = fb.show;
      vm.s13Fc = fb.color;
      vm.s13Ft = fb.top;
      vm.s13Fb = fb.bottom;
      vm.s13Fk = fb.tab;
      vm.s13Fl = fb.letter;
      vm.s13Fx = fb.tabColor;
      vm.s13Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s13Card = cardTexture(sp.cardKey);
        vm.s13Name = sp.name;
        vm.s13L1 = k.badge;
        vm.s13L2 = k.tag;
        vm.s13TagShow = k.tag !== '';
        vm.s13Stripe = k.stripe;
        vm.s13Good = k.good;
        vm.s13Bad = k.bad;
        vm.s13Here = sp.isCurrentPlayerHere;
        vm.s13Ogre = sp.ogres > 0;
        vm.s13Castle = sp.hasCastle;
        vm.s13T0 = k.tagColor === 0;
        vm.s13T1 = k.tagColor === 1;
        vm.s13T2 = k.tagColor === 2;
        vm.s13T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s13P0 = pw[0] === true;
        vm.s13P1 = pw[1] === true;
        vm.s13P2 = pw[2] === true;
        vm.s13P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 14)];
      vm.s14Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 14);
      vm.s14Fr = fb.show;
      vm.s14Fc = fb.color;
      vm.s14Ft = fb.top;
      vm.s14Fb = fb.bottom;
      vm.s14Fk = fb.tab;
      vm.s14Fl = fb.letter;
      vm.s14Fx = fb.tabColor;
      vm.s14Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s14Card = cardTexture(sp.cardKey);
        vm.s14Name = sp.name;
        vm.s14L1 = k.badge;
        vm.s14L2 = k.tag;
        vm.s14TagShow = k.tag !== '';
        vm.s14Stripe = k.stripe;
        vm.s14Good = k.good;
        vm.s14Bad = k.bad;
        vm.s14Here = sp.isCurrentPlayerHere;
        vm.s14Ogre = sp.ogres > 0;
        vm.s14Castle = sp.hasCastle;
        vm.s14T0 = k.tagColor === 0;
        vm.s14T1 = k.tagColor === 1;
        vm.s14T2 = k.tagColor === 2;
        vm.s14T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s14P0 = pw[0] === true;
        vm.s14P1 = pw[1] === true;
        vm.s14P2 = pw[2] === true;
        vm.s14P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 15)];
      vm.s15Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 15);
      vm.s15Fr = fb.show;
      vm.s15Fc = fb.color;
      vm.s15Ft = fb.top;
      vm.s15Fb = fb.bottom;
      vm.s15Fk = fb.tab;
      vm.s15Fl = fb.letter;
      vm.s15Fx = fb.tabColor;
      vm.s15Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s15Card = cardTexture(sp.cardKey);
        vm.s15Name = sp.name;
        vm.s15L1 = k.badge;
        vm.s15L2 = k.tag;
        vm.s15TagShow = k.tag !== '';
        vm.s15Stripe = k.stripe;
        vm.s15Good = k.good;
        vm.s15Bad = k.bad;
        vm.s15Here = sp.isCurrentPlayerHere;
        vm.s15Ogre = sp.ogres > 0;
        vm.s15Castle = sp.hasCastle;
        vm.s15T0 = k.tagColor === 0;
        vm.s15T1 = k.tagColor === 1;
        vm.s15T2 = k.tagColor === 2;
        vm.s15T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s15P0 = pw[0] === true;
        vm.s15P1 = pw[1] === true;
        vm.s15P2 = pw[2] === true;
        vm.s15P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 16)];
      vm.s16Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 16);
      vm.s16Fr = fb.show;
      vm.s16Fc = fb.color;
      vm.s16Ft = fb.top;
      vm.s16Fb = fb.bottom;
      vm.s16Fk = fb.tab;
      vm.s16Fl = fb.letter;
      vm.s16Fx = fb.tabColor;
      vm.s16Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s16Card = cardTexture(sp.cardKey);
        vm.s16Name = sp.name;
        vm.s16L1 = k.badge;
        vm.s16L2 = k.tag;
        vm.s16TagShow = k.tag !== '';
        vm.s16Stripe = k.stripe;
        vm.s16Good = k.good;
        vm.s16Bad = k.bad;
        vm.s16Here = sp.isCurrentPlayerHere;
        vm.s16Ogre = sp.ogres > 0;
        vm.s16Castle = sp.hasCastle;
        vm.s16T0 = k.tagColor === 0;
        vm.s16T1 = k.tagColor === 1;
        vm.s16T2 = k.tagColor === 2;
        vm.s16T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s16P0 = pw[0] === true;
        vm.s16P1 = pw[1] === true;
        vm.s16P2 = pw[2] === true;
        vm.s16P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 17)];
      vm.s17Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 17);
      vm.s17Fr = fb.show;
      vm.s17Fc = fb.color;
      vm.s17Ft = fb.top;
      vm.s17Fb = fb.bottom;
      vm.s17Fk = fb.tab;
      vm.s17Fl = fb.letter;
      vm.s17Fx = fb.tabColor;
      vm.s17Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s17Card = cardTexture(sp.cardKey);
        vm.s17Name = sp.name;
        vm.s17L1 = k.badge;
        vm.s17L2 = k.tag;
        vm.s17TagShow = k.tag !== '';
        vm.s17Stripe = k.stripe;
        vm.s17Good = k.good;
        vm.s17Bad = k.bad;
        vm.s17Here = sp.isCurrentPlayerHere;
        vm.s17Ogre = sp.ogres > 0;
        vm.s17Castle = sp.hasCastle;
        vm.s17T0 = k.tagColor === 0;
        vm.s17T1 = k.tagColor === 1;
        vm.s17T2 = k.tagColor === 2;
        vm.s17T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s17P0 = pw[0] === true;
        vm.s17P1 = pw[1] === true;
        vm.s17P2 = pw[2] === true;
        vm.s17P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 18)];
      vm.s18Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 18);
      vm.s18Fr = fb.show;
      vm.s18Fc = fb.color;
      vm.s18Ft = fb.top;
      vm.s18Fb = fb.bottom;
      vm.s18Fk = fb.tab;
      vm.s18Fl = fb.letter;
      vm.s18Fx = fb.tabColor;
      vm.s18Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s18Card = cardTexture(sp.cardKey);
        vm.s18Name = sp.name;
        vm.s18L1 = k.badge;
        vm.s18L2 = k.tag;
        vm.s18TagShow = k.tag !== '';
        vm.s18Stripe = k.stripe;
        vm.s18Good = k.good;
        vm.s18Bad = k.bad;
        vm.s18Here = sp.isCurrentPlayerHere;
        vm.s18Ogre = sp.ogres > 0;
        vm.s18Castle = sp.hasCastle;
        vm.s18T0 = k.tagColor === 0;
        vm.s18T1 = k.tagColor === 1;
        vm.s18T2 = k.tagColor === 2;
        vm.s18T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s18P0 = pw[0] === true;
        vm.s18P1 = pw[1] === true;
        vm.s18P2 = pw[2] === true;
        vm.s18P3 = pw[3] === true;
      }
    }
    {
      const sp = view.spaces[slotToSpace(boardLen, 19)];
      vm.s19Show = sp !== undefined;
      const fb = frameBits(view, boardLen, 19);
      vm.s19Fr = fb.show;
      vm.s19Fc = fb.color;
      vm.s19Ft = fb.top;
      vm.s19Fb = fb.bottom;
      vm.s19Fk = fb.tab;
      vm.s19Fl = fb.letter;
      vm.s19Fx = fb.tabColor;
      vm.s19Ot = fb.tint;
      if (sp !== undefined) {
        const k = cardBits(view, sp);
        vm.s19Card = cardTexture(sp.cardKey);
        vm.s19Name = sp.name;
        vm.s19L1 = k.badge;
        vm.s19L2 = k.tag;
        vm.s19TagShow = k.tag !== '';
        vm.s19Stripe = k.stripe;
        vm.s19Good = k.good;
        vm.s19Bad = k.bad;
        vm.s19Here = sp.isCurrentPlayerHere;
        vm.s19Ogre = sp.ogres > 0;
        vm.s19Castle = sp.hasCastle;
        vm.s19T0 = k.tagColor === 0;
        vm.s19T1 = k.tagColor === 1;
        vm.s19T2 = k.tagColor === 2;
        vm.s19T3 = k.tagColor === 3;
        const pw = pawnMask(sp);
        vm.s19P0 = pw[0] === true;
        vm.s19P1 = pw[1] === true;
        vm.s19P2 = pw[2] === true;
        vm.s19P3 = pw[3] === true;
      }
    }
  applyOwnerFill(vm);
}


/* ---------- human decision model (p2-t5) ---------- */

/** One tappable option. kind 'chooser' opens the chooser overlay; kind 'bribe' confirms the stepper amount. */
interface Entry {
  label: string;
  sub: string;
  kind: 'intent' | 'chooser' | 'bribe';
  intent: Intent | null;
  /** False = shown but dimmed and not tappable (board one's lesson; undefined = enabled). */
  enabled?: boolean;
  /** The siege intents behind a 'Siege...' row of the mixed list (for lesson gating and coach highlights). */
  group?: Intent[];
  /** Icon layout for the action button (label stays the plain text used by chooser rows and tutorials). */
  pack?: Pack;
}

interface Choices {
  /** What the action buttons show (at most 4). */
  entries: Entry[];
  /** What the chooser overlay lists. */
  rows: Entry[];
  rowsTitle: string;
  /** True when rows are only siege targets (the siege picker replaces the generic chooser); false for the mixed 'Choose an option' list. */
  siegeOnly: boolean;
  bribe: {min: number; max: number} | null;
}

/** What the battle panel shows before a siege result popup; the popup waits behind it. */
interface BattleInfo {
  setName: string;
  attName: string;
  defName: string;
  attRoll: number;
  defRoll: number;
  attOgres: number;
  defOgres: number;
  castle: number;
  attTotal: number;
  defTotal: number;
  /** True when the attacker wins (a tie goes to the defender). */
  attWins: boolean;
  /** Whether the person rolls the attacker's / defender's die: only their own rolls buzz the phone (creator: no haptics for AI rolls). */
  attMine: boolean;
  defMine: boolean;
  /** The event line held back until the reveal, and the siege event whose sound plays at the reveal. */
  ticker: string;
  event: DcFeedbackMatchEvent;
  /** Set for the treasure roll panel (the siege numbers above are then unused): the same panel shows one die and the result rows. */
  treasure?: TreasureInfo;
}

/** The treasure roll: the face rolled, the gold found and the result rows (consecutive faces with the same payout are one row). */
interface TreasureInfo {
  roll: number;
  gold: number;
  rows: Array<{text: string; hit: boolean}>;
}

/** The running battle: its popup, seconds elapsed and which sounds have played. */
interface BattleRun {
  pop: Popup;
  info: BattleInfo;
  t: number;
  attRollSound: boolean;
  defRollSound: boolean;
  attLanded: boolean;
  defLanded: boolean;
}

interface StoreEntry {
  id: string;
  skin: boolean;
  name: string;
  desc: string;
  price: number;
  /** An avatar shown as Coming soon in place of Buy (every hero avatar while MINIATURES_FOR_SALE is false): listed with name, price and requirement, never bought or equipped. */
  soon?: boolean;
}

interface StoreRow {
  name: string;
  desc: string;
  price: string;
  priceShow: boolean;
  border: string;
  dim: string;
  buy: boolean;
  owned: boolean;
  label: string;
  soon: boolean;
}

/** The Gem Store tabs: 0 = Upgrades (the permanent upgrades), 1 = Avatars (every PAWN_SKINS entry in order). */
const STORE_TAB_UPGRADES = 0;
const STORE_TAB_AVATARS = 1;

/** The entries of one Gem Store tab (one page each; the ten row slots hold either). While MINIATURES_FOR_SALE is false every avatar but the basic pawn is marked soon. */
function storeTabEntries(tab: number): StoreEntry[] {
  if (tab !== STORE_TAB_AVATARS) {
    return PERMANENT_ITEMS.map((it) => ({id: it.id, skin: false, name: plain(it.name), desc: plain(it.effect), price: itemPrice(it.id, 1)}));
  }
  return PAWN_SKINS.map((s) => ({id: s.id, skin: true, name: plain(s.name), desc: plain(s.description), price: s.price, soon: !MINIATURES_FOR_SALE && s.id !== 'basic'}));
}

interface Popup {
  title: string;
  body: string;
  battle: BattleInfo | null;
  cardKey: string | null;
  /** Victory painting key for a local human siege win, else null (picked when the popup is queued). */
  heroKey: string | null;
  /** True for the person's knockout that ended a dungeon run mid-board: the popup offers Main menu and New run instead of Continue. */
  exit?: boolean;
  /** True for the boss introduction: fast pace never dismisses it, only a tap does. */
  holds?: boolean;
}

/** Body of the boss introduction popup: the boss power, its bailout, the pack rule and the board's rule, all generated from runData (short enough for five lines of the popup body). */
const BOSS_PACK_SHORT = 'His rivals fight for him.';
function bossIntroBody(run: RunState): string {
  const rule = BOSS_RESTRICTIONS.find((r) => r.id === bossRestrictionIdsFor(run.seed)[0]);
  const parts = [bossPowerText(run.mapId), `Bailed out once for ${RUN_ECONOMY.bossBailout} gold.`];
  if (BOSS_PACK) parts.push(BOSS_PACK_SHORT);
  if (rule !== undefined) parts.push(`Rule: ${plain(rule.text)}`);
  return parts.join(' ');
}

const SIEGE_WIN_KEYS = ['siege_win_1', 'siege_win_2', 'siege_win_3', 'siege_win_4'] as const;
const SIEGE_FAIL_KEYS = ['siege_fail_1', 'siege_fail_2'] as const;
const BRIBE_SETTLED_KEYS = ['bribe_settled_1', 'bribe_settled_2', 'bribe_settled_3'] as const;

/** Display-only random pick of 0..count-1 that never repeats `last` (Math.random, not the game's seeded RNG). */
function pickArtIndex(count: number, last: number): number {
  const idx = Math.floor(Math.random() * count);
  return idx === last ? (idx + 1 + Math.floor(Math.random() * (count - 1))) % count : idx;
}

/** Icon layout of an action button: lead words, optional unit icon, then a coin icon and the price number (drawn instead of the text label). */
interface Pack {
  lead: string;
  unit: 'castle' | 'ogre' | null;
  price: string;
}

interface SlotView {
  show: boolean;
  dim: string;
  text: string;
  w: number;
  h: number;
  pack: Pack | null;
}

interface RowView {
  show: boolean;
  text: string;
  sub: string;
}

const EMPTY_CHOICES: Choices = {entries: [], rows: [], rowsTitle: '', siegeOnly: false, bribe: null};
const FULL_W = 1032;
const HALF_W = 510;

/** Labels and options come from humanOptions (the legal intents) plus matchView's promptData; no rule is decided here. */
function buildChoices(match: Match, view: MatchView, legal: LegalIntent[]): Choices {
  const pd = view.promptData;
  const space = (i: number | undefined): string => (i === undefined ? '?' : plain(view.spaces[i]?.name ?? `chamber ${i}`));
  const seatName = (s: Seat): string => match.game.players[s]?.name ?? '?';
  const rc = pd !== null && pd.kind === 'reinforce' ? pd : null;
  const mc = pd !== null && pd.kind === 'move_choice' ? pd : null;
  const sw = pd !== null && pd.kind === 'swing' ? pd : null;
  const th = pd !== null && pd.kind === 'thief' ? pd : null;
  let entries: Entry[] = [];
  const sieges: Entry[] = [];
  let bribe: {min: number; max: number} | null = null;
  const add = (label: string, intent: Intent, sub: string = '', pack?: Pack): void => {
    entries.push(pack !== undefined ? {label, sub, kind: 'intent', intent, pack} : {label, sub, kind: 'intent', intent});
  };
  for (const l of legal) {
    switch (l.type) {
      case 'roll':
        add('Roll', {type: 'roll'});
        break;
      case 'siege':
        sieges.push({
          label: `${setNameOf(l.from)} vs ${setNameOf(l.to)}`,
          sub: `${seatName(l.owner)}  win ${Math.round(l.pWin * 100)}%  bonus +${l.att} v +${l.def}`,
          kind: 'intent',
          intent: {type: 'siege', from: l.from, to: l.to},
        });
        break;
      case 'bribe':
        bribe = {min: l.min, max: l.max};
        entries.push({label: 'Bribe', sub: '', kind: 'bribe', intent: null});
        break;
      case 'buy':
        add(pd !== null && pd.kind === 'buy' ? `Buy for ${money(pd.price)}` : 'Buy', {type: 'buy'}, '', pd !== null && pd.kind === 'buy' ? {lead: 'Buy for', unit: null, price: String(pd.price)} : undefined);
        break;
      case 'pass':
        add('Pass', {type: 'pass'});
        break;
      case 'reinforce': {
        const price = rc === null ? undefined : l.castle ? rc.castlePrice : rc.price;
        const what = l.castle ? 'castle' : EDITION.unit;
        add(`Add ${what}${price !== undefined ? ` (${money(price)})` : ''}`, l.castle ? {type: 'reinforce', castle: true} : {type: 'reinforce'}, '', price !== undefined ? {lead: '+', unit: l.castle ? 'castle' : 'ogre', price: String(price)} : undefined);
        break;
      }
      case 'move_choice':
        add(l.move ? `Move to ${space(mc?.dest)}` : `Stay, pay ${mc !== null ? money(mc.cost) : ''}`, {type: 'move_choice', move: l.move});
        break;
      case 'swing':
        add(l.dir === 1 ? `Ahead: ${space(sw?.ahead)}` : l.dir === -1 ? `Back: ${space(sw?.back)}` : `Across: ${space(sw?.across)}`, {type: 'swing', dir: l.dir});
        break;
      case 'thief': {
        const t = th?.targets.find((x) => x.seat === l.target);
        add(`Steal from ${seatName(l.target)}`, {type: 'thief', target: l.target}, t !== undefined ? `${money(t.coins)}, ${t.sets === 1 ? '1 set' : `${t.sets} sets`}${l.preferred ? ', best target' : ''}` : '');
        break;
      }
    }
  }
  let rows: Entry[] = sieges;
  let rowsTitle = 'Siege which set?';
  let siegeOnly = sieges.length > 0;
  if (sieges.length > 0) entries.push({label: 'Siege...', sub: '', kind: 'chooser', intent: null});
  if (entries.length > 4) {
    rows = entries.filter((e) => e.kind === 'intent');
    // the siege picker is always how a target is chosen: the mixed list carries ONE row that opens it
    const group: Intent[] = [];
    for (const s of sieges) if (s.intent !== null) group.push(s.intent);
    const fee = siegeFeeFor(match);
    if (group.length > 0) rows.push({label: 'Siege...', sub: `${group.length} ${group.length === 1 ? 'target' : 'targets'}${fee > 0 ? `, costs ${money(fee)}` : ''}`, kind: 'chooser', intent: null, group});
    rowsTitle = 'Choose an option';
    siegeOnly = false;
    entries = [{label: 'Choose...', sub: '', kind: 'chooser', intent: null}];
  }
  // Web look: one chip per allowed bribe amount (plus Pass) when the range is narrow; a wider range keeps the stepper.
  let bribeOut = bribe;
  if (bribe !== null && bribe.max - bribe.min + 1 <= 4) {
    const at = entries.findIndex((x) => x.kind === 'bribe');
    if (at >= 0) {
      const chips: Entry[] = [];
      for (let a = bribe.min; a <= bribe.max; a++) chips.push({label: money(a), sub: '', kind: 'intent', intent: {type: 'bribe', amount: a}, pack: {lead: '', unit: null, price: String(a)}});
      entries.splice(at, 1, ...chips);
      bribeOut = null;
    }
  }
  return {entries, rows, rowsTitle, siegeOnly, bribe: bribeOut};
}

const EVENT_TITLES: Record<string, string> = {
  toll_paid: 'Toll',
  grace: 'Spared',
  lucky: 'Lucky!',
  tough: 'Ouch!',
  thief: 'Thief!',
  tribute: 'Tribute',
  fee_paid: 'Fee',
  doublecross: 'Doublecrossery!',
  siege: 'Siege',
  knocked_out: 'Knocked out',
  bribe_raised: 'Outbid',
  phase_ended: 'Bribes settled',
  timed_out: 'Out of time',
};

/** The human's own routine actions go to the ticker; everything else that involves the human blocks with a popup. */
const OWN_QUIET = new Set<string>(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'reinforced', 'castle_income']);

/** Gold of a toll that is only there because the landed chamber holds a castle (0 when none; a castle is per chamber and its bonus is GAME_DATA.castle.tollBonus). */
function tollCastleGold(match: Match, e: Extract<MatchEvent['event'], {type: 'toll_paid'}>): number {
  return match.game.castles?.includes(e.tile) === true ? GAME_DATA.castle.tollBonus : 0;
}

function popupFor(match: Match, m: MatchEvent, text: string, step: readonly MatchEvent[]): Popup | null {
  if (!m.involvesHuman || m.kind === 'game_over' || text === '') return null;
  const seat = (m.event as {seat?: number}).seat;
  // castle gold the person gets from a swing landing on their own castle shows (walking past stays quiet)
  if (m.event.type === 'castle_income' && seat === match.humanSeat && step.some((x) => x.event.type === 'moved' && x.event.via === 'swing' && x.event.seat === match.humanSeat)) {
    const at = match.game.spaces[m.event.space];
    return {title: 'Castle gold', body: `Your castle at ${plain(chamberNameAt(match.game, m.event.space))} paid you ${m.event.amount} gold`, battle: null, cardKey: at !== undefined ? cardSpriteKeyIn(match.game, at) : null, heroKey: null};
  }
  if (seat === match.humanSeat && OWN_QUIET.has(m.kind)) return null;
  const tile = (m.event as {tile?: number}).tile;
  const sp = tile !== undefined ? match.game.spaces[tile] : undefined;
  let body = text;
  if (m.event.type === 'phase_ended') {
    // The title already says "Bribes settled": the body lists only the winners comma separated (this HUD uses no line breaks in text).
    const name = (who: number | null): string => (who === null ? 'nobody' : (match.game.players[who]?.name ?? '?'));
    body = m.event.settled.map((w) => `${name(w.who)} won ${setNameOf(w.set, match.game)} for ${money(w.amount)}`).join(', ');
  } else if (m.event.type === 'siege') {
    const e = m.event;
    const att = e.seat === match.humanSeat ? 'You' : (match.game.players[e.seat]?.name ?? '?');
    const def = e.defender === match.humanSeat ? 'You' : (match.game.players[e.defender]?.name ?? '?');
    const from = setNameOf(e.from);
    const to = setNameOf(e.to);
    const head = `${att} attacked ${to} from ${from} and ${e.win ? 'won' : 'failed'}.`;
    if (!e.win) body = `${head} ${def === 'You' ? 'You keep it.' : `${def} keeps it.`}`;
    else if (e.captured) body = `${head} ${def === 'You' ? 'You lose' : `${def} loses`} ${to}${e.castlesLost !== undefined && e.castlesLost.length > 0 ? ' and its castle' : ''}.`;
    else body = `${head} ${def === 'You' ? 'You lose' : `${def} loses`} an ogre on ${to}.`;
  } else if (m.event.type === 'toll_paid') {
    const e = m.event;
    const castle = tollCastleGold(match, e);
    const payer = e.seat === match.humanSeat ? 'You' : (match.game.players[e.seat]?.name ?? '?');
    const owner = e.owner === match.humanSeat ? 'you' : (match.game.players[e.owner]?.name ?? '?');
    if (e.paid < e.amount) {
      const tail = e.paid > 0 ? (e.seat === match.humanSeat ? `paid your last ${e.paid}` : `paid the last ${e.paid}`) : 'had nothing left to pay';
      body = `${payer} owed ${owner} ${e.amount} gold and ${tail}.`;
    } else if (castle > 0) {
      const own = e.owner === match.humanSeat ? 'your' : 'the';
      body = `${payer} paid ${owner} ${e.paid} gold. That includes ${castle} gold for ${own} castle.`;
    }
  } else if (m.event.type === 'knocked_out') {
    const cause = knockoutCauseText(match, m.event.seat, m.event.cause, m.event.tile);
    if (cause !== null) body = `${cause}.`;
  } else if (m.event.type === 'bailout' && m.event.seat !== match.humanSeat) {
    body = `${match.game.players[m.event.seat]?.name ?? '?'} was down to nothing and was bailed out with ${m.event.coins} gold.`;
  } else if (m.event.type === 'grace') {
    const e = m.event;
    const set = setNameOf(e.set, match.game);
    if (e.seat === match.humanSeat) body = `${match.game.players[e.owner]?.name ?? '?'} now owns ${set}. You were spared the toll this once.`;
    else if (e.owner === match.humanSeat) body = `You now own ${set}. ${match.game.players[e.seat]?.name ?? '?'} was spared the toll this once.`;
  }
  const title = m.event.type === 'siege' ? (m.event.win ? 'Siege succeeded' : 'Siege failed') : (EVENT_TITLES[m.kind] ?? 'Event');
  return {title, body, battle: null, cardKey: sp !== undefined ? cardSpriteKeyIn(match.game, sp) : null, heroKey: null};
}

/** The battle panel's numbers for a siege event. defBonus already holds the castle part (castleDef), so ogres = defBonus - castleDef. */
function battleFor(match: Match, e: Extract<MatchEvent['event'], {type: 'siege'}>, text: string): BattleInfo {
  const castle = e.castleDef ?? 0;
  return {
    setName: setNameOf(e.to),
    attName: plain(match.game.players[e.seat]?.name ?? '?'),
    defName: plain(match.game.players[e.defender]?.name ?? '?'),
    attRoll: e.attRoll,
    defRoll: e.defRoll,
    attOgres: e.attBonus,
    defOgres: e.defBonus - castle,
    castle,
    attTotal: e.attTotal,
    defTotal: e.defTotal,
    attWins: e.win,
    attMine: e.seat === match.humanSeat,
    defMine: e.defender === match.humanSeat,
    ticker: text,
    event: e as DcFeedbackMatchEvent,
  };
}

/** The treasure panel for the person's own landing on a treasure chamber with a roll (null for a rival, or an event without the roll fields). */
function treasureFor(match: Match, e: Extract<MatchEvent['event'], {type: 'lucky'}>, text: string): BattleInfo | null {
  // roll and table are optional on the core event: read them through a narrow cast so this compiles with or without them
  const x = e as {roll?: number; table?: number[]};
  const roll = x.roll;
  const table = x.table;
  if (roll === undefined || table === undefined || e.seat !== match.humanSeat) return null;
  const rows: Array<{text: string; hit: boolean}> = [];
  let from = 0;
  for (let k = 1; k <= table.length; k++) {
    if (k < table.length && table[k] === table[from]) continue;
    const first = from + 1;
    const last = k;
    rows.push({text: `${first === last ? first : `${first}-${last}`}   ${table[from]} gold`, hit: roll >= first && roll <= last});
    from = k;
  }
  return {
    setName: '',
    attName: '',
    defName: '',
    attRoll: roll,
    defRoll: roll,
    attOgres: 0,
    defOgres: 0,
    castle: 0,
    attTotal: 0,
    defTotal: 0,
    attWins: true,
    attMine: true,
    defMine: true,
    ticker: text,
    event: e as DcFeedbackMatchEvent,
    treasure: {roll, gold: e.amount, rows},
  };
}

function ogresText(n: number): string {
  return n > 0 ? `Ogre +${n}` : '';
}

const END_REASONS: Record<string, string> = {
  knockout: 'knockout',
  rounds: 'the round limit',
};

function setActionSlots(vm: DcHudViewModel, s: SlotView[]): void {
  {
    const x = s[0]!;
    vm.a0Show = x.show;
    vm.a0Dim = x.dim;
    vm.a0Text = x.text;
    vm.a0W = x.w;
    vm.a0H = x.h;
    vm.a0Pack = x.pack !== null;
    vm.a0Lead = x.pack !== null ? x.pack.lead : '';
    vm.a0Icon = x.pack !== null && x.pack.unit === 'castle' ? vm.castleImage : vm.ogreImage;
    vm.a0IconShow = x.pack !== null && x.pack.unit !== null;
    vm.a0Price = x.pack !== null ? x.pack.price : '';
  }
  {
    const x = s[1]!;
    vm.a1Show = x.show;
    vm.a1Dim = x.dim;
    vm.a1Text = x.text;
    vm.a1W = x.w;
    vm.a1H = x.h;
    vm.a1Pack = x.pack !== null;
    vm.a1Lead = x.pack !== null ? x.pack.lead : '';
    vm.a1Icon = x.pack !== null && x.pack.unit === 'castle' ? vm.castleImage : vm.ogreImage;
    vm.a1IconShow = x.pack !== null && x.pack.unit !== null;
    vm.a1Price = x.pack !== null ? x.pack.price : '';
  }
  {
    const x = s[2]!;
    vm.a2Show = x.show;
    vm.a2Dim = x.dim;
    vm.a2Text = x.text;
    vm.a2W = x.w;
    vm.a2H = x.h;
    vm.a2Pack = x.pack !== null;
    vm.a2Lead = x.pack !== null ? x.pack.lead : '';
    vm.a2Icon = x.pack !== null && x.pack.unit === 'castle' ? vm.castleImage : vm.ogreImage;
    vm.a2IconShow = x.pack !== null && x.pack.unit !== null;
    vm.a2Price = x.pack !== null ? x.pack.price : '';
  }
  {
    const x = s[3]!;
    vm.a3Show = x.show;
    vm.a3Dim = x.dim;
    vm.a3Text = x.text;
    vm.a3W = x.w;
    vm.a3H = x.h;
    vm.a3Pack = x.pack !== null;
    vm.a3Lead = x.pack !== null ? x.pack.lead : '';
    vm.a3Icon = x.pack !== null && x.pack.unit === 'castle' ? vm.castleImage : vm.ogreImage;
    vm.a3IconShow = x.pack !== null && x.pack.unit !== null;
    vm.a3Price = x.pack !== null ? x.pack.price : '';
  }
  {
    const x = s[4]!;
    vm.a4Show = x.show;
    vm.a4Dim = x.dim;
    vm.a4Text = x.text;
    vm.a4W = x.w;
    vm.a4H = x.h;
    vm.a4Pack = x.pack !== null;
    vm.a4Lead = x.pack !== null ? x.pack.lead : '';
    vm.a4Icon = x.pack !== null && x.pack.unit === 'castle' ? vm.castleImage : vm.ogreImage;
    vm.a4IconShow = x.pack !== null && x.pack.unit !== null;
    vm.a4Price = x.pack !== null ? x.pack.price : '';
  }
  {
    const x = s[5]!;
    vm.a5Show = x.show;
    vm.a5Dim = x.dim;
    vm.a5Text = x.text;
    vm.a5W = x.w;
    vm.a5H = x.h;
    vm.a5Pack = x.pack !== null;
    vm.a5Lead = x.pack !== null ? x.pack.lead : '';
    vm.a5Icon = x.pack !== null && x.pack.unit === 'castle' ? vm.castleImage : vm.ogreImage;
    vm.a5IconShow = x.pack !== null && x.pack.unit !== null;
    vm.a5Price = x.pack !== null ? x.pack.price : '';
  }
  {
    const x = s[6]!;
    vm.a6Show = x.show;
    vm.a6Dim = x.dim;
    vm.a6Text = x.text;
    vm.a6W = x.w;
    vm.a6H = x.h;
    vm.a6Pack = x.pack !== null;
    vm.a6Lead = x.pack !== null ? x.pack.lead : '';
    vm.a6Icon = x.pack !== null && x.pack.unit === 'castle' ? vm.castleImage : vm.ogreImage;
    vm.a6IconShow = x.pack !== null && x.pack.unit !== null;
    vm.a6Price = x.pack !== null ? x.pack.price : '';
  }
}

/** One run-map node as the view model shows it (x, y = top-left of the node box, design px). */
interface MapNodeView {
  x: number;
  y: number;
  icon: Maybe<TextureAsset>;
  tap: boolean;
  sel: boolean;
  dim: boolean;
  done: boolean;
  lock: boolean;
  r1: boolean;
  r2: boolean;
  r3: boolean;
  c2: boolean;
  c3: boolean;
  blocked: boolean;
  pawns: [Maybe<TextureAsset>, Maybe<TextureAsset>, Maybe<TextureAsset>];
}

function setMapNodes(vm: DcHudViewModel, nodes: MapNodeView[]): void {
  {
    const n = nodes[0]!;
    vm.mapN0X = n.x;
    vm.mapN0Y = n.y;
    vm.mapN0Icon = n.icon;
    vm.mapN0Tap = n.tap;
    vm.mapN0Sel = n.sel;
    vm.mapN0Dim = n.dim;
    vm.mapN0Done = n.done;
    vm.mapN0Lock = n.lock;
    vm.mapN0R1 = n.r1;
    vm.mapN0R2 = n.r2;
    vm.mapN0R3 = n.r3;
    vm.mapN0C2 = n.c2;
    vm.mapN0C3 = n.c3;
    vm.mapN0Blocked = n.blocked;
    vm.mapN0P0 = n.pawns[0];
    vm.mapN0P1 = n.pawns[1];
    vm.mapN0P2 = n.pawns[2];
  }
  {
    const n = nodes[1]!;
    vm.mapN1X = n.x;
    vm.mapN1Y = n.y;
    vm.mapN1Icon = n.icon;
    vm.mapN1Tap = n.tap;
    vm.mapN1Sel = n.sel;
    vm.mapN1Dim = n.dim;
    vm.mapN1Done = n.done;
    vm.mapN1Lock = n.lock;
    vm.mapN1R1 = n.r1;
    vm.mapN1R2 = n.r2;
    vm.mapN1R3 = n.r3;
    vm.mapN1C2 = n.c2;
    vm.mapN1C3 = n.c3;
    vm.mapN1Blocked = n.blocked;
    vm.mapN1P0 = n.pawns[0];
    vm.mapN1P1 = n.pawns[1];
    vm.mapN1P2 = n.pawns[2];
  }
  {
    const n = nodes[2]!;
    vm.mapN2X = n.x;
    vm.mapN2Y = n.y;
    vm.mapN2Icon = n.icon;
    vm.mapN2Tap = n.tap;
    vm.mapN2Sel = n.sel;
    vm.mapN2Dim = n.dim;
    vm.mapN2Done = n.done;
    vm.mapN2Lock = n.lock;
    vm.mapN2R1 = n.r1;
    vm.mapN2R2 = n.r2;
    vm.mapN2R3 = n.r3;
    vm.mapN2C2 = n.c2;
    vm.mapN2C3 = n.c3;
    vm.mapN2Blocked = n.blocked;
    vm.mapN2P0 = n.pawns[0];
    vm.mapN2P1 = n.pawns[1];
    vm.mapN2P2 = n.pawns[2];
  }
  {
    const n = nodes[3]!;
    vm.mapN3X = n.x;
    vm.mapN3Y = n.y;
    vm.mapN3Icon = n.icon;
    vm.mapN3Tap = n.tap;
    vm.mapN3Sel = n.sel;
    vm.mapN3Dim = n.dim;
    vm.mapN3Done = n.done;
    vm.mapN3Lock = n.lock;
    vm.mapN3R1 = n.r1;
    vm.mapN3R2 = n.r2;
    vm.mapN3R3 = n.r3;
    vm.mapN3C2 = n.c2;
    vm.mapN3C3 = n.c3;
    vm.mapN3Blocked = n.blocked;
    vm.mapN3P0 = n.pawns[0];
    vm.mapN3P1 = n.pawns[1];
    vm.mapN3P2 = n.pawns[2];
  }
  {
    const n = nodes[4]!;
    vm.mapN4X = n.x;
    vm.mapN4Y = n.y;
    vm.mapN4Icon = n.icon;
    vm.mapN4Tap = n.tap;
    vm.mapN4Sel = n.sel;
    vm.mapN4Dim = n.dim;
    vm.mapN4Done = n.done;
    vm.mapN4Lock = n.lock;
    vm.mapN4R1 = n.r1;
    vm.mapN4R2 = n.r2;
    vm.mapN4R3 = n.r3;
    vm.mapN4C2 = n.c2;
    vm.mapN4C3 = n.c3;
    vm.mapN4Blocked = n.blocked;
    vm.mapN4P0 = n.pawns[0];
    vm.mapN4P1 = n.pawns[1];
    vm.mapN4P2 = n.pawns[2];
  }
  {
    const n = nodes[5]!;
    vm.mapN5X = n.x;
    vm.mapN5Y = n.y;
    vm.mapN5Icon = n.icon;
    vm.mapN5Tap = n.tap;
    vm.mapN5Sel = n.sel;
    vm.mapN5Dim = n.dim;
    vm.mapN5Done = n.done;
    vm.mapN5Lock = n.lock;
    vm.mapN5R1 = n.r1;
    vm.mapN5R2 = n.r2;
    vm.mapN5R3 = n.r3;
    vm.mapN5C2 = n.c2;
    vm.mapN5C3 = n.c3;
    vm.mapN5Blocked = n.blocked;
    vm.mapN5P0 = n.pawns[0];
    vm.mapN5P1 = n.pawns[1];
    vm.mapN5P2 = n.pawns[2];
  }
  {
    const n = nodes[6]!;
    vm.mapN6X = n.x;
    vm.mapN6Y = n.y;
    vm.mapN6Icon = n.icon;
    vm.mapN6Tap = n.tap;
    vm.mapN6Sel = n.sel;
    vm.mapN6Dim = n.dim;
    vm.mapN6Done = n.done;
    vm.mapN6Lock = n.lock;
    vm.mapN6R1 = n.r1;
    vm.mapN6R2 = n.r2;
    vm.mapN6R3 = n.r3;
    vm.mapN6C2 = n.c2;
    vm.mapN6C3 = n.c3;
    vm.mapN6Blocked = n.blocked;
    vm.mapN6P0 = n.pawns[0];
    vm.mapN6P1 = n.pawns[1];
    vm.mapN6P2 = n.pawns[2];
  }
  {
    const n = nodes[7]!;
    vm.mapN7X = n.x;
    vm.mapN7Y = n.y;
    vm.mapN7Icon = n.icon;
    vm.mapN7Tap = n.tap;
    vm.mapN7Sel = n.sel;
    vm.mapN7Dim = n.dim;
    vm.mapN7Done = n.done;
    vm.mapN7Lock = n.lock;
    vm.mapN7R1 = n.r1;
    vm.mapN7R2 = n.r2;
    vm.mapN7R3 = n.r3;
    vm.mapN7C2 = n.c2;
    vm.mapN7C3 = n.c3;
    vm.mapN7Blocked = n.blocked;
    vm.mapN7P0 = n.pawns[0];
    vm.mapN7P1 = n.pawns[1];
    vm.mapN7P2 = n.pawns[2];
  }
  {
    const n = nodes[8]!;
    vm.mapN8X = n.x;
    vm.mapN8Y = n.y;
    vm.mapN8Icon = n.icon;
    vm.mapN8Tap = n.tap;
    vm.mapN8Sel = n.sel;
    vm.mapN8Dim = n.dim;
    vm.mapN8Done = n.done;
    vm.mapN8Lock = n.lock;
    vm.mapN8R1 = n.r1;
    vm.mapN8R2 = n.r2;
    vm.mapN8R3 = n.r3;
    vm.mapN8C2 = n.c2;
    vm.mapN8C3 = n.c3;
    vm.mapN8Blocked = n.blocked;
    vm.mapN8P0 = n.pawns[0];
    vm.mapN8P1 = n.pawns[1];
    vm.mapN8P2 = n.pawns[2];
  }
  {
    const n = nodes[9]!;
    vm.mapN9X = n.x;
    vm.mapN9Y = n.y;
    vm.mapN9Icon = n.icon;
    vm.mapN9Tap = n.tap;
    vm.mapN9Sel = n.sel;
    vm.mapN9Dim = n.dim;
    vm.mapN9Done = n.done;
    vm.mapN9Lock = n.lock;
    vm.mapN9R1 = n.r1;
    vm.mapN9R2 = n.r2;
    vm.mapN9R3 = n.r3;
    vm.mapN9C2 = n.c2;
    vm.mapN9C3 = n.c3;
    vm.mapN9Blocked = n.blocked;
    vm.mapN9P0 = n.pawns[0];
    vm.mapN9P1 = n.pawns[1];
    vm.mapN9P2 = n.pawns[2];
  }
  {
    const n = nodes[10]!;
    vm.mapN10X = n.x;
    vm.mapN10Y = n.y;
    vm.mapN10Icon = n.icon;
    vm.mapN10Tap = n.tap;
    vm.mapN10Sel = n.sel;
    vm.mapN10Dim = n.dim;
    vm.mapN10Done = n.done;
    vm.mapN10Lock = n.lock;
    vm.mapN10R1 = n.r1;
    vm.mapN10R2 = n.r2;
    vm.mapN10R3 = n.r3;
    vm.mapN10C2 = n.c2;
    vm.mapN10C3 = n.c3;
    vm.mapN10Blocked = n.blocked;
    vm.mapN10P0 = n.pawns[0];
    vm.mapN10P1 = n.pawns[1];
    vm.mapN10P2 = n.pawns[2];
  }
  {
    const n = nodes[11]!;
    vm.mapN11X = n.x;
    vm.mapN11Y = n.y;
    vm.mapN11Icon = n.icon;
    vm.mapN11Tap = n.tap;
    vm.mapN11Sel = n.sel;
    vm.mapN11Dim = n.dim;
    vm.mapN11Done = n.done;
    vm.mapN11Lock = n.lock;
    vm.mapN11R1 = n.r1;
    vm.mapN11R2 = n.r2;
    vm.mapN11R3 = n.r3;
    vm.mapN11C2 = n.c2;
    vm.mapN11C3 = n.c3;
    vm.mapN11Blocked = n.blocked;
    vm.mapN11P0 = n.pawns[0];
    vm.mapN11P1 = n.pawns[1];
    vm.mapN11P2 = n.pawns[2];
  }
}

/** Short map name of a branch node (fits the node label). */
function branchNodeName(n: BranchNode): string {
  if (n.boss) return 'Boss';
  if (n.gauntlet) return 'Gauntlet';
  return n.icon.charAt(0).toUpperCase() + n.icon.slice(1);
}

function setChooserRows(vm: DcHudViewModel, r: RowView[]): void {
  {
    const x = r[0]!;
    vm.c0Show = x.show;
    vm.c0Text = x.text;
    vm.c0Sub = x.sub;
  }
  {
    const x = r[1]!;
    vm.c1Show = x.show;
    vm.c1Text = x.text;
    vm.c1Sub = x.sub;
  }
  {
    const x = r[2]!;
    vm.c2Show = x.show;
    vm.c2Text = x.text;
    vm.c2Sub = x.sub;
  }
  {
    const x = r[3]!;
    vm.c3Show = x.show;
    vm.c3Text = x.text;
    vm.c3Sub = x.sub;
  }
  {
    const x = r[4]!;
    vm.c4Show = x.show;
    vm.c4Text = x.text;
    vm.c4Sub = x.sub;
  }
  {
    const x = r[5]!;
    vm.c5Show = x.show;
    vm.c5Text = x.text;
    vm.c5Sub = x.sub;
  }
  {
    const x = r[6]!;
    vm.c6Show = x.show;
    vm.c6Text = x.text;
    vm.c6Sub = x.sub;
  }
  {
    const x = r[7]!;
    vm.c7Show = x.show;
    vm.c7Text = x.text;
    vm.c7Sub = x.sub;
  }
}


/* ---------- tutorial coach ---------- */

/** True when this intent is what the active highlight ids point at (action:<kind>, narrowed to the expected intent's target). */
function intentHighlighted(i: Intent, hl: ReadonlySet<string>, expected: Intent | null): boolean {
  const id = i.type === 'reinforce' ? (i.castle ? 'action:castle' : 'action:reinforce') : `action:${i.type}`;
  if (!hl.has(id)) return false;
  if (expected === null || expected.type !== i.type) return true;
  if (i.type === 'swing' && expected.type === 'swing') return i.dir === expected.dir;
  if (i.type === 'thief' && expected.type === 'thief') return i.target === expected.target;
  if (i.type === 'siege' && expected.type === 'siege') return i.from === expected.from && i.to === expected.to;
  return true;
}

/** A chooser row is lit when its intent, or any intent of its siege group, is highlighted. */
function rowHighlighted(r: Entry, hl: ReadonlySet<string>, expected: Intent | null): boolean {
  if (r.intent !== null) return intentHighlighted(r.intent, hl, expected);
  return r.group !== undefined && r.group.some((g) => intentHighlighted(g, hl, expected));
}

function entryHighlighted(e: Entry | null | undefined, rows: Entry[], hl: ReadonlySet<string>, expected: Intent | null): boolean {
  if (e === null || e === undefined || hl.size === 0) return false;
  if (e.kind === 'bribe') return hl.has('action:bribe');
  if (e.kind === 'chooser') return rows.some((r) => rowHighlighted(r, hl, expected));
  return e.intent !== null && intentHighlighted(e.intent, hl, expected);
}

function setSeatHighlights(vm: DcHudViewModel, human: number, hl: ReadonlySet<string>): void {
  const seat = (n: number): boolean => hl.has(`seat:${n}`);
  const gold = (n: number): boolean => hl.has('gold') && human === n;
  const sets = (n: number): boolean => hl.has('sets-badge') && human === n;
  vm.p0Hl = seat(0);
  vm.p0HlGold = gold(0);
  vm.p0HlSets = sets(0);
  vm.p1Hl = seat(1);
  vm.p1HlGold = gold(1);
  vm.p1HlSets = sets(1);
  vm.p2Hl = seat(2);
  vm.p2HlGold = gold(2);
  vm.p2HlSets = sets(2);
  vm.p3Hl = seat(3);
  vm.p3HlGold = gold(3);
  vm.p3HlSets = sets(3);
}

function setActionHighlights(vm: DcHudViewModel, f: boolean[]): void {
  vm.a0Hl = f[0] === true;
  vm.a1Hl = f[1] === true;
  vm.a2Hl = f[2] === true;
  vm.a3Hl = f[3] === true;
  vm.a4Hl = f[4] === true;
  vm.a5Hl = f[5] === true;
  vm.a6Hl = f[6] === true;
}

/** The Roll button is marked by its pulse, so its static highlight is not displayed (the computed flag is untouched). */
function hideRollHighlight(vm: DcHudViewModel, first: Entry | null | undefined): void {
  if (first !== null && first !== undefined && first.kind === 'intent' && first.intent !== null && first.intent.type === 'roll' && first.enabled !== false) vm.a0Hl = false;
}

function setChooserHighlights(vm: DcHudViewModel, f: boolean[]): void {
  vm.c0Hl = f[0] === true;
  vm.c1Hl = f[1] === true;
  vm.c2Hl = f[2] === true;
  vm.c3Hl = f[3] === true;
  vm.c4Hl = f[4] === true;
  vm.c5Hl = f[5] === true;
  vm.c6Hl = f[6] === true;
  vm.c7Hl = f[7] === true;
}

/** The siege fee the rules charge the human seat (table fee plus the seat's delta, never below 0; mirrors core/rules siegeFeeOf, which is not exported). */
function siegeFeeFor(match: Match): number {
  return Math.max(0, feeOf(match.game.config) + seatMod(match.game, match.humanSeat, 'siegeFeeDelta'));
}

/** A legal siege option (target set, attacking set, owner, bonus points, win chance). */
type SiegeLegal = Extract<LegalIntent, {type: 'siege'}>;

interface PickStrip {
  dim: string;
  edge: string;
  name: string;
  pct: string;
  pctClr: string;
}

interface PickRow {
  show: boolean;
  title: string;
  sub: string;
  pct: string;
  pctClr: string;
}

function emptyPickStrip(): PickStrip {
  return {dim: PICK_DIM_NONE, edge: PICK_DIM_NONE, name: '', pct: '', pctClr: PICK_DIM_NONE};
}

function emptyPickRow(): PickRow {
  return {show: false, title: '', sub: '', pct: '', pctClr: PICK_DIM_NONE};
}

function setPickStrips(vm: DcHudViewModel, s: PickStrip[]): void {
  {
    const x = s[0]!;
    vm.pk0Dim = x.dim;
    vm.pk0Edge = x.edge;
    vm.pk0Name = x.name;
    vm.pk0Pct = x.pct;
    vm.pk0PctClr = x.pctClr;
  }
  {
    const x = s[1]!;
    vm.pk1Dim = x.dim;
    vm.pk1Edge = x.edge;
    vm.pk1Name = x.name;
    vm.pk1Pct = x.pct;
    vm.pk1PctClr = x.pctClr;
  }
  {
    const x = s[2]!;
    vm.pk2Dim = x.dim;
    vm.pk2Edge = x.edge;
    vm.pk2Name = x.name;
    vm.pk2Pct = x.pct;
    vm.pk2PctClr = x.pctClr;
  }
  {
    const x = s[3]!;
    vm.pk3Dim = x.dim;
    vm.pk3Edge = x.edge;
    vm.pk3Name = x.name;
    vm.pk3Pct = x.pct;
    vm.pk3PctClr = x.pctClr;
  }
  {
    const x = s[4]!;
    vm.pk4Dim = x.dim;
    vm.pk4Edge = x.edge;
    vm.pk4Name = x.name;
    vm.pk4Pct = x.pct;
    vm.pk4PctClr = x.pctClr;
  }
  {
    const x = s[5]!;
    vm.pk5Dim = x.dim;
    vm.pk5Edge = x.edge;
    vm.pk5Name = x.name;
    vm.pk5Pct = x.pct;
    vm.pk5PctClr = x.pctClr;
  }
  {
    const x = s[6]!;
    vm.pk6Dim = x.dim;
    vm.pk6Edge = x.edge;
    vm.pk6Name = x.name;
    vm.pk6Pct = x.pct;
    vm.pk6PctClr = x.pctClr;
  }
  {
    const x = s[7]!;
    vm.pk7Dim = x.dim;
    vm.pk7Edge = x.edge;
    vm.pk7Name = x.name;
    vm.pk7Pct = x.pct;
    vm.pk7PctClr = x.pctClr;
  }
  {
    const x = s[8]!;
    vm.pk8Dim = x.dim;
    vm.pk8Edge = x.edge;
    vm.pk8Name = x.name;
    vm.pk8Pct = x.pct;
    vm.pk8PctClr = x.pctClr;
  }
  {
    const x = s[9]!;
    vm.pk9Dim = x.dim;
    vm.pk9Edge = x.edge;
    vm.pk9Name = x.name;
    vm.pk9Pct = x.pct;
    vm.pk9PctClr = x.pctClr;
  }
  {
    const x = s[10]!;
    vm.pk10Dim = x.dim;
    vm.pk10Edge = x.edge;
    vm.pk10Name = x.name;
    vm.pk10Pct = x.pct;
    vm.pk10PctClr = x.pctClr;
  }
  {
    const x = s[11]!;
    vm.pk11Dim = x.dim;
    vm.pk11Edge = x.edge;
    vm.pk11Name = x.name;
    vm.pk11Pct = x.pct;
    vm.pk11PctClr = x.pctClr;
  }
  {
    const x = s[12]!;
    vm.pk12Dim = x.dim;
    vm.pk12Edge = x.edge;
    vm.pk12Name = x.name;
    vm.pk12Pct = x.pct;
    vm.pk12PctClr = x.pctClr;
  }
  {
    const x = s[13]!;
    vm.pk13Dim = x.dim;
    vm.pk13Edge = x.edge;
    vm.pk13Name = x.name;
    vm.pk13Pct = x.pct;
    vm.pk13PctClr = x.pctClr;
  }
  {
    const x = s[14]!;
    vm.pk14Dim = x.dim;
    vm.pk14Edge = x.edge;
    vm.pk14Name = x.name;
    vm.pk14Pct = x.pct;
    vm.pk14PctClr = x.pctClr;
  }
  {
    const x = s[15]!;
    vm.pk15Dim = x.dim;
    vm.pk15Edge = x.edge;
    vm.pk15Name = x.name;
    vm.pk15Pct = x.pct;
    vm.pk15PctClr = x.pctClr;
  }
  {
    const x = s[16]!;
    vm.pk16Dim = x.dim;
    vm.pk16Edge = x.edge;
    vm.pk16Name = x.name;
    vm.pk16Pct = x.pct;
    vm.pk16PctClr = x.pctClr;
  }
  {
    const x = s[17]!;
    vm.pk17Dim = x.dim;
    vm.pk17Edge = x.edge;
    vm.pk17Name = x.name;
    vm.pk17Pct = x.pct;
    vm.pk17PctClr = x.pctClr;
  }
  {
    const x = s[18]!;
    vm.pk18Dim = x.dim;
    vm.pk18Edge = x.edge;
    vm.pk18Name = x.name;
    vm.pk18Pct = x.pct;
    vm.pk18PctClr = x.pctClr;
  }
  {
    const x = s[19]!;
    vm.pk19Dim = x.dim;
    vm.pk19Edge = x.edge;
    vm.pk19Name = x.name;
    vm.pk19Pct = x.pct;
    vm.pk19PctClr = x.pctClr;
  }
}

function setPickRows(vm: DcHudViewModel, r: PickRow[]): void {
  {
    const x = r[0]!;
    vm.pr0Show = x.show;
    vm.pr0Title = x.title;
    vm.pr0Sub = x.sub;
    vm.pr0Pct = x.pct;
    vm.pr0PctClr = x.pctClr;
  }
  {
    const x = r[1]!;
    vm.pr1Show = x.show;
    vm.pr1Title = x.title;
    vm.pr1Sub = x.sub;
    vm.pr1Pct = x.pct;
    vm.pr1PctClr = x.pctClr;
  }
  {
    const x = r[2]!;
    vm.pr2Show = x.show;
    vm.pr2Title = x.title;
    vm.pr2Sub = x.sub;
    vm.pr2Pct = x.pct;
    vm.pr2PctClr = x.pctClr;
  }
  {
    const x = r[3]!;
    vm.pr3Show = x.show;
    vm.pr3Title = x.title;
    vm.pr3Sub = x.sub;
    vm.pr3Pct = x.pct;
    vm.pr3PctClr = x.pctClr;
  }
}

function setPickHighlights(vm: DcHudViewModel, t: boolean[], r: boolean[]): void {
  vm.pk0Hl = t[0] === true;
  vm.pk1Hl = t[1] === true;
  vm.pk2Hl = t[2] === true;
  vm.pk3Hl = t[3] === true;
  vm.pk4Hl = t[4] === true;
  vm.pk5Hl = t[5] === true;
  vm.pk6Hl = t[6] === true;
  vm.pk7Hl = t[7] === true;
  vm.pk8Hl = t[8] === true;
  vm.pk9Hl = t[9] === true;
  vm.pk10Hl = t[10] === true;
  vm.pk11Hl = t[11] === true;
  vm.pk12Hl = t[12] === true;
  vm.pk13Hl = t[13] === true;
  vm.pk14Hl = t[14] === true;
  vm.pk15Hl = t[15] === true;
  vm.pk16Hl = t[16] === true;
  vm.pk17Hl = t[17] === true;
  vm.pk18Hl = t[18] === true;
  vm.pk19Hl = t[19] === true;
  vm.pr0Hl = r[0] === true;
  vm.pr1Hl = r[1] === true;
  vm.pr2Hl = r[2] === true;
  vm.pr3Hl = r[3] === true;
}

/** Win chance in whole percent and its color class: good from 60, mid 45 to 59, bad below 45 (as the web picker). */
function pickClass(pct: number): 0 | 1 | 2 {
  return pct >= 60 ? 0 : pct >= 45 ? 1 : 2;
}

/** "no ogre", "1 ogre", "2 ogres". */
function unitText(n: number): string {
  return n <= 0 ? `no ${EDITION.unit}` : n === 1 ? `1 ${EDITION.unit}` : `${n} ${EDITION.unitPlural}`;
}

function setCardButtons(vm: DcHudViewModel, card: TutorialCard | null): void {
  const c = card === null ? [] : card.choices;
  vm.k0Show = c[0] !== undefined;
  vm.k0Text = c[0] !== undefined ? c[0].label : '';
  vm.k0Pri = c[0] !== undefined && c[0].primary === true;
  vm.k1Show = c[1] !== undefined;
  vm.k1Text = c[1] !== undefined ? c[1].label : '';
  vm.k1Pri = c[1] !== undefined && c[1].primary === true;
  vm.k2Show = c[2] !== undefined;
  vm.k2Text = c[2] !== undefined ? c[2].label : '';
  vm.k2Pri = c[2] !== undefined && c[2].primary === true;
}

@component()
export class DcHud extends Component {
  /** Set while the guided tutorial runs; its match stands in for this.match. */
  private tut: TutorialSession | null = null;
  /** Local card (confirm skip, welcome back) shown over the session's own card. */
  private overlayCard: TutorialCard | null = null;
  private lastBeat: string = '';
  /** Set while board one's lesson match runs (also after its script is done, for the double-cross line); null otherwise. */
  private lesson: Lesson | null = null;
  /** Last lesson beat logged, and the timed closing / double-cross line with the seconds it has left. */
  private lessonBeatLogged: string = '';
  private lessonCardLogged: string = '';
  /** The lesson's welcome card (LESSON_WELCOME_CARD) was dismissed; false from the lesson's start until then. */
  private welcomeRead: boolean = true;
  /** A boss board was started and its introduction popup has not been queued yet (queued when the tile intro ends). */
  private bossIntroPending: boolean = false;
  private lessonLine: string = '';
  private lessonLineLeft: number = 0;
  private viewModel: DcHudViewModel = new DcHudViewModel();
  private match: Match | null = null;
  private customUi: CustomUiComponent | null = null;
  private seed: number = 0;
  private players: number = 2;
  /** The variant the current match was started with (null for a plain scrimmage); Play again repeats it. */
  private variant: MatchVariant | null = null;
  private matchesStarted: number = 0;
  /** The Dungeon Run in progress (null for scrimmage, tutorial, or after a run error). */
  private run: RunState | null = null;
  /** The saved profile: new runs start from it (gems, permanent items, pawn skins) and a finished run settles into it. */
  private profile: Profile = defaultProfile();
  /** A run still in progress that came from the save or was left through the menu: the Dungeon Run button continues it. */
  private pendingRun: RunState | null = null;
  /** Snapshot of the pending run's board in progress (null = the board restarts from its start). */
  private pendingMatch: MatchSnapshot | null = null;
  /** Snapshot of the run board being played, taken after each applied step (null = none). */
  private liveSnap: MatchSnapshot | null = null;
  /** The first DcSaveLoadedEvent was handled (later ones are ignored). */
  private saveHandled: boolean = false;
  /** A new run was started this session / gems were earned or spent this session: a late save load must not overwrite it. */
  private sessionRunStarted: boolean = false;
  private sessionEconomy: boolean = false;
  /** True when the run match just won and the run continues: the first end-panel button advances to the next board. */
  private runCanAdvance: boolean = false;
  /** Siege wins by the person on the run board being played; reset at each board start and paid out by runOnEnd. */
  private boardSiegeWins: number = 0;
  /** Gold the person gained from rules events on the board being played (goldGainFromEvents), castles and ogres placed; reset at each board start, folded in by runOnEnd. */
  private boardGold: number = 0;
  private boardCastles: number = 0;
  private boardOgres: number = 0;
  /** Seconds of active play not yet added to the run and profile (whole seconds move over). */
  private playFrac: number = 0;
  /** Win-chance history of the board being played, as saved rows [round, percent per seat...]; null = not tracked (lesson, resumed without one) so the tracker achievements are skipped. */
  private winRows: number[][] | null = null;
  /** Estimates waiting to finish (one is stepped a few rollouts per frame) and the last round one was queued for. */
  private winJobs: {round: number; job: WinChanceJob}[] = [];
  private winQueuedRound: number = 0;
  /** The board is over and settled (result, run, non-tracker achievements, end panel shown) but its win-chance queue is still draining in the background: only the five tracker achievements and the buttons that leave the board wait for it. */
  private endDrain: {humanWon: boolean; frames: number; match: Match} | null = null;
  /** The match whose end was already settled: a second settleBoard for it does nothing (no second run settle, no restarted drain clock). */
  private settledMatch: Match | null = null;
  /** True when a round is missing from the history (drain timed out, or a resume lost queued rounds): the tracker achievements are skipped. */
  private winIncomplete: boolean = false;
  /** The same history as samples (chances 0..1), kept after the match ends for the win-chance chart; null when not tracked. Read-only for others. */
  public winChanceHistory: WinChanceHistory | null = null;
  /** What the end-panel chart was last built from (history length / last sample, pending, incomplete, layout, seats); the view model is rewritten only when it changes. */
  private chartKey: string = '';
  /** Swings the person made in the current turn, and whether a second one ever happened this match (Double Swing). Not saved. */
  private swingsThisTurn: number = 0;
  private doubleSwing: boolean = false;
  /** Index of the last siege victory painting shown, so the same one never appears twice in a row (display only; not the game RNG). */
  private lastHeroIdx: number = -1;
  private lastBribeHeroIdx: number = -1;
  private lastSiegeFailIdx: number = -1;
  /** A late load was merged into this session already (at most once). */
  private lateMerged: boolean = false;
  /** A shop or power-up stop screen is up (the run sits at that stop); stopPicked = the selected offer id. */
  private stopOn: boolean = false;
  /** The Gem Store is up over the title screen (no match running). */
  private storeOn: boolean = false;
  /** The Achievements / Records screen is up over the title screen, and the achievements page shown (ACH_ROWS rows each). */
  private achOn: boolean = false;
  private recOn: boolean = false;
  private achPage: number = 0;
  /** Gem Store tab shown (STORE_TAB_UPGRADES or STORE_TAB_AVATARS); the store always opens on Upgrades. */
  private storeTab: number = STORE_TAB_UPGRADES;
  /** The last-rounds popup already queued this match. */
  private roundWarned: boolean = false;
  /** Castle tiles as they stood before the step now being shown (a doublecross event does not say whether the lost piece was a castle). */
  private castlesBefore: number[] = [];
  private stopPicked: string | null = null;
  /** Set false after any stop screen error: later stops are auto-passed. */
  private stopScreensOk: boolean = true;
  /** The run map screen is up (the run sits after a won board or after a stop); mapPick = the fork option node chosen on it. */
  private mapOn: boolean = false;
  private mapPick: string | null = null;
  /** Set false after any map screen error: the map is off for the session. */
  private mapScreensOk: boolean = true;
  private leaveOpen: boolean = false;
  private elapsed: number = 0;
  private ticker: string = 'Match starting';
  private ended: boolean = false;
  private halted: boolean = false;
  private popups: Popup[] = [];
  /** The siege battle panel now playing for popups[0] (null = none). */
  private battle: BattleRun | null = null;
  private slots: Array<Entry | null> = [null, null, null, null];
  private rows: Entry[] = [];
  private lastTurnLog = '';
  private chooserOpen: boolean = false;
  private chooserPage: number = 0;
  /** True while the siege picker was opened from the mixed 'Choose an option' list (Cancel then returns to that list). */
  private pickFromList: boolean = false;
  /** Siege picker state set by render: showing, the options behind the target buttons (first PICK_ROWS), and the option each board slot sends (null = not a target). */
  private pickShown: boolean = false;
  private pickRows: SiegeLegal[] = [];
  private pickTile: Array<SiegeLegal | null> = [];
  private bribeAmount: number = 0;
  private bribeMin: number = 0;
  private bribeMax: number = 0;
  private bribeKey: number = -1;
  /** Seconds the current popup has been up under fast pace. */
  private popupAge: number = 0;
  /** Last roll shown on the dice (null until someone rolls) and the "2 + 2 = 4" line when the latest event was a roll. */
  private lastDice: number[] | null = null;
  private tickerSub: string = '';
  /** Zoom target: board-layer transform p -> s * p + (x, y) in HUD design px; vm.zoomS/X/Y ease toward it each tick. */
  private zoomTarget: {s: number; x: number; y: number} = {s: OVERVIEW_S, x: OVERVIEW_TX, y: OVERVIEW_TY};
  /** Overview pose of the board length now showing (overviewPose; the 20 space pose until a match view says otherwise) and that length. */
  private overview: {s: number; x: number; y: number} = {s: OVERVIEW_S, x: OVERVIEW_TX, y: OVERVIEW_TY};
  private boardLen: number = FULL_BOARD_LEN;
  /** Board length last announced to DcGameComponent's 3D tiles (0 = nothing sent yet). */
  private sentBoardLen: number = 0;
  private sentTileKeys: string = '';
  private sentTileOwners: string = '';
  private sentTilePieces: string = '';
  /** Pawn tokens last sent to DcGameComponent, the seat colors showing the bribe-coin sprite, and the seat colors whose 3D pawn stands (DcPawnsStandingEvent). */
  private sentPawns: string = '';
  private pawnBribe: boolean[] = [false, false, false, false];
  private pawn3d: boolean[] = [false, false, false, false];
  /** Seat colors that have not moved yet (their 2D start-gate sprite shows unless the 3D pawn at the entrance stands). */
  private gateWait: boolean[] = [false, false, false, false];
  /** Per space: a 3D ogre or castle is standing there (DcGameComponent report); that space's 2D sprite is hidden. */
  private piecesStanding: boolean[] = [];
  /** Board intro (DcGameComponent): while true the HUD is hidden and match progress is held (onTick returns before any AI step, timer or popup). */
  private introActive: boolean = false;
  private introAge: number = 0;
  /** Seconds since the HUD was revealed (-1 = not revealed yet); at INTRO_HUD_FADE_S, finishIntro runs if Done has arrived. The HUD appears in one frame, no fade; the intro stays 'active' (input blocked) until then. */
  private introFade: number = -1;
  /** True when DcIntroDoneEvent arrived before the countdown ended (or was the reveal itself, quick intro): input then opens when the countdown ends. */
  private fadeThenFinish: boolean = false;
  /** Seconds into the hidden delay between DcIntroFadeEvent and the HUD reveal (-1 = no delay running). */
  private introDelay: number = -1;
  /** Set by runContinue so the next board of a run gets the quick intro; startMatch consumes it. */
  private quickIntroNext: boolean = false;
  /** Last values pushed to BoardCamera (starts at the identity BoardCamera starts at, so the first tick sends the overview pose),
   *  ticks left on which the pose is sent regardless, and whether the zoom-in log line is currently "open" (one log per transition). */
  private sentZoom: {s: number; x: number; y: number} = {s: 1, x: 0, y: 0};
  private resendTicks: number = CAMERA_RESEND_TICKS;
  private zoomLogged: boolean = false;
  /** Seconds since the HUD started ticking (advanced in onTick) and the tapClock time of the last zone tap. */
  private tapClock: number = 0;
  private rollPulseAcc: number = 0;
  private rollPulseLogged: boolean = false;
  private lastZoneTap: number = -Infinity;
  /** Manual zoom override: null = automatic. pose = target held (null = overview); auto = the automatic zoomIn value when it was set. */
  private manualZoom: {pose: {s: number; x: number; y: number} | null; auto: boolean} | null = null;
  /** The zoomIn value aimCamera last received. */
  private zoomAuto: boolean = false;
  /** Ease state: pose when the target last changed, the target that pose is easing to, and progress 0..1. */
  private zoomFrom: {s: number; x: number; y: number} = {s: OVERVIEW_S, x: OVERVIEW_TX, y: OVERVIEW_TY};
  private zoomGoal: {s: number; x: number; y: number} = {s: OVERVIEW_S, x: OVERVIEW_TX, y: OVERVIEW_TY};
  private zoomK: number = 1;
  /** Duration (seconds) of the ease now running: ZOOM_DURATION, or one hop while a pawn is followed. Same single ease. */
  private zoomDur: number = ZOOM_DURATION;
  /** The move being replayed (null = none), the view from before it (what it is replayed over), the hops last drawn, and the
   *  ticker line of the events after the landing, held back until the pawn arrives. */
  private anim: MoveAnimator | null = null;
  /** True from the local pawn landing after its move until play moves on (next move, zoom out): drives BoardCamera's landing swing. */
  private landed: boolean = false;
  private swingSent: boolean = false;
  /** Eased 0..1: how far the flat board overlays have faded out for the landing swing, and how far the placard has faded in. */
  private panFade: number = 0;
  private placardFade: number = 0;
  /** True while a zoom out waits for the landing swing to snap back to the normal angle (creator: snap first, then zoom out). */
  private snapHold: boolean = false;
  /** A roll waiting on its tumble: the applied step's events are held and shown only when the tumble ends. */
  private rollHold: {match: Match; events: MatchEvent[]; before: MatchView | null; t: number; dice: number[]; faces: number[]; seqs: number[][]} | null = null;
  private animBase: MatchView | null = null;
  private animLastShown: number = 0;
  /** Hop sounds already played for the running move (counted apart from animLastShown, since each sound leads its hop). */
  private animSounds: number = 0;
  private heldTicker: {ticker: string; sub: string} | null = null;
  /** Landing sounds (toll, castle income, theft...) held until the pawn has arrived; played by finishMove. */
  private heldSounds: Array<{e: DcFeedbackMatchEvent; step: DcFeedbackMatchEvent[]}> = [];
  /** The event popup (or lesson card) whose open sound already played, so a redraw never repeats it. */
  private popupSounded: object | null = null;
  private tutCardKey: string = '';
  /** The match whose end sound (BoardWon or RunLost) already played. */
  private endSoundedFor: Match | null = null;
  /** Highest round that has been announced (RoundStart plays when it rises). */
  private roundSeen: number = 0;
  /** A run board paid out: the payout sound follows the end sound after PAYOUT_DELAY_S (payoutDelay counts down, below 0 = idle). */
  private payoutDue: boolean = false;
  private payoutDelay: number = -1;
  private dbgFrames: number = 0;
  private dbgSum: number = 0;
  private dbgMax: number = 0;
  /** The tutorial step highlights the whole board: it must stay fully visible (no zoom). */
  private boardHighlighted: boolean = false;
  /** Logs once, the first time a match view reaches the view model. */
  private firstViewLogged: boolean = false;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      const customUi = this.entity.getComponent(CustomUiComponent);
      if (!customUi) throw new Error('DcHud entity has no CustomUiComponent');
      this.viewModel = new DcHudViewModel();
      console.log(
        `[DcHud] overview pose s=${OVERVIEW_S.toFixed(4)} tx=${OVERVIEW_TX.toFixed(1)} ty=${OVERVIEW_TY.toFixed(1)} cardsBox=${CARDS_X0},${CARDS_Y0},${CARDS_X1},${CARDS_Y1}`,
      );
      this.viewModel.ogreImage = dcTexture('ogre');
      this.viewModel.castleImage = dcTexture('castle');
      this.viewModel.actCoinImg = dcTexture('runmap_ui_coin');
      this.viewModel.pawnImage = pawnTexture(0, false);
      this.viewModel.pawnTex0 = pawnTexture(0, false);
      this.viewModel.pawnTex1 = pawnTexture(1, false);
      this.viewModel.pawnTex2 = pawnTexture(2, false);
      this.viewModel.pawnTex3 = pawnTexture(3, false);
      this.viewModel.archImage = dcTexture('arch_wide');
      this.viewModel.wallVImage = dcTexture('wall_v');
      this.viewModel.wallVrImage = dcTexture('wall_v_r');
      this.viewModel.wallHImage = dcTexture('wall_h_bond');
      this.viewModel.gateImage = dcTexture('gate');
      this.viewModel.plateWideImg = dcTexture('uia_plate_wide');
      this.viewModel.plateWidePressedImg = dcTexture('uia_plate_wide_pressed');
      this.viewModel.plateMidImg = dcTexture('uia_plate_mid');
      this.viewModel.plateMidPressedImg = dcTexture('uia_plate_mid_pressed');
      this.viewModel.plateGoldImg = dcTexture('uia_plate_gold');
      this.viewModel.plateGoldPressedImg = dcTexture('uia_plate_gold_pressed');
      this.viewModel.plateGoldWideImg = dcTexture('uia_plate_gold_wide');
      this.viewModel.storeRowImg = dcTexture('uia_row_plate');
      this.viewModel.gemIconImg = dcTexture('icon_gem');
      this.viewModel.gemStoreBannerImg = dcTexture('gem_store_banner');
      this.viewModel.marketBannerImg = dcTexture('market_banner');
      this.viewModel.plateSquareImg = dcTexture('uia_plate_square');
      this.viewModel.plateSquarePressedImg = dcTexture('uia_plate_square_pressed');
      this.viewModel.panelFrameImg = dcTexture('uia_panel_frame');
      this.viewModel.chipFrameImg = dcTexture('uia_chip_frame');
      this.viewModel.chipFrameActiveImg = dcTexture('uia_chip_frame_active');
      this.viewModel.logFrameImg = dcTexture('uia_log_frame');
      this.viewModel.paceText = paceLabel();
      customUi.dataContext = this.viewModel;
      console.log('[DcHud] ready bindings ok build=' + BUILD_STAMP);
      this.customUi = customUi;
      onPaceChanged(() => {
        this.viewModel.paceText = paceLabel();
      });
      this.refreshFx();
      onFxChanged(() => this.refreshFx());
      // the menu shows first: no match runs and the HUD stays hidden until Scrimmage is tapped
      customUi.isVisible = false;
      this.subscribe(OnWorldUpdateEvent, (ev: OnWorldUpdateEventPayload) => this.onTick(ev));
      EventService.sendLocally(DcSaveRequestEvent, {});
    } catch (e) {
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Watchdog / menu: hands the camera back to its normal pose and tells the game component to stop the intro, whatever state it is in. */
  private abortIntro(): void {
    EventService.sendLocally(DcBoardCamPoseEvent, {px: 0, py: 0, pz: 0, tx: 0, ty: 0, tz: 1, active: false});
    EventService.sendLocally(DcIntroAbortEvent, {});
  }

  /** The intro is over (or timed out): show the HUD and let the match proceed. */
  private finishIntro(): void {
    if (!this.introActive) return;
    this.introActive = false;
    this.introAge = 0;
    this.introFade = -1;
    this.introDelay = -1;
    this.fadeThenFinish = false;
    this.viewModel.hudOpacity = 1;
    if (this.customUi !== null && this.match !== null) this.customUi.isVisible = true;
    this.queueBossIntro();
    // Re-render now: the action buttons were built while the intro blocked input, and when the person moves first
    // nothing else redraws them, so the board would sit on 'Match starting' with no Roll button.
    if (this.match !== null) this.render();
  }

  /** Boss board only, once, right after the tile intro and before any turn: queues the boss introduction popup (the popup queue holds the person and the rivals until it is tapped). */
  private queueBossIntro(): void {
    if (!this.bossIntroPending) return;
    this.bossIntroPending = false;
    const run = this.run;
    if (run === null || this.match === null) return;
    const mapId = run.mapId;
    const boss = bossNameFor(mapId);
    const artKey = bossArtKeyFor(mapId);
    this.popups.push({title: boss, body: bossIntroBody(run), battle: null, cardKey: null, heroKey: dcTexture(artKey) !== null ? artKey : null, holds: true});
    this.popupAge = 0;
    console.log(`[DcHud] boss intro shown boss=${boss}`);
  }

  /** DcGameComponent -> here: all tiles landed and the camera is back at the gameplay pose. */
  @subscribe(DcIntroDoneEvent, {execution: ExecuteOn.Everywhere})
  onIntroDone(): void {
    if (this.introActive && (this.introDelay >= 0 || (this.introFade >= 0 && this.introFade < INTRO_HUD_FADE_S))) {
      // Full intro: the camera has landed but the HUD reveal countdown has not finished; input opens when it ends.
      this.fadeThenFinish = true;
      return;
    }
    if (this.introActive && this.introFade < 0 && this.customUi !== null && this.match !== null) {
      // Quick intro (no settle, so no DcIntroFadeEvent): reveal now, input opens when the countdown ends.
      this.fadeThenFinish = true;
      this.viewModel.hudOpacity = 0;
      this.introFade = 0;
      this.render(); // the final picture is in place before the first visible frame
      this.customUi.isVisible = true;
      this.viewModel.hudOpacity = 1; // the HUD appears in one frame, no fade
      return;
    }
    this.finishIntro();
  }

  /** DcGameComponent -> here: the camera is in its last INTRO_HUD_FADE_S; show the HUD after the delay, in one frame. Input stays blocked until DcIntroDoneEvent. */
  @subscribe(DcIntroFadeEvent, {execution: ExecuteOn.Everywhere})
  onIntroFade(): void {
    if (!this.introActive || this.introFade >= 0 || this.introDelay >= 0) return;
    if (this.customUi === null || this.match === null) {
      return;
    }
    // Hidden (isVisible stays false) for INTRO_HUD_FADE_DELAY_S, then onTick reveals the HUD.
    this.viewModel.hudOpacity = 0;
    this.introDelay = 0;
  }

  /** Runs a tap handler; a throw is logged, never propagated. */
  private guard(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Like guard, for the menu flow: errors log as [DcMenu] ERROR. */
  private guardMenu(fn: () => void): void {
    try {
      fn();
    } catch (e) {
      console.log(`[DcMenu] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Starts a match on a freshly random board (the tutorial lesson keeps its fixed board and seed below). */
  private startMatch(players: number, variant: MatchVariant | null = null, restored: Match | null = null): void {
    this.seed = freshBoardSeed();
    this.matchesStarted += 1;
    this.sentTileOwners = '';
    this.sentTileKeys = ''; // resend the tile keys for the new match even when the board is unchanged
    this.sentTilePieces = '';
    this.piecesStanding = [];
    this.sentPawns = '';
    this.players = players;
    this.variant = variant;
    this.runCanAdvance = false;
    this.boardSiegeWins = 0;
    this.boardGold = 0;
    this.boardCastles = 0;
    this.boardOgres = 0;
    this.liveSnap = null;
    this.stopOn = false;
    this.stopPicked = null;
    this.storeOn = false;
    this.achOn = false;
    this.recOn = false;
    this.viewModel.achShow = false;
    this.viewModel.recShow = false;
    this.roundWarned = false;
    this.viewModel.storeShow = false;
    this.viewModel.stopShow = false;
    this.viewModel.runEndShow = false;
    this.viewModel.chShow = false;
    this.chartKey = '';
    this.hideMap();
    this.tut = null;
    this.lesson = null;
    this.lessonBeatLogged = '';
    this.lessonCardLogged = '';
    this.lessonLine = '';
    this.lessonLineLeft = 0;
    this.payoutDue = false;
    this.payoutDelay = -1;
    this.tutCardKey = '';
    this.clearMove();
    this.overlayCard = null;
    this.lastBeat = '';
    this.leaveOpen = false;
    this.viewModel.showLeave = false;
    if (variant !== null && variant.lessonBoard && LESSON_ENABLED) {
      this.match = createLessonMatch();
      const lessonSkills: Record<string, RivalSkill> = {};
      variant.skills.forEach((k, i) => { if (i > 0 && k !== undefined) lessonSkills[`ai${i}`] = k; });
      if (Object.keys(lessonSkills).length > 0) this.match.skills = lessonSkills;
      this.lesson = new Lesson(this.match.humanSeat);
      this.welcomeRead = false;
      this.seed = LESSON_SEED;
    } else if (variant !== null && restored === null) {
      this.match = createMatch({seed: this.seed, players, personas: [...variant.personas], skills: [...variant.skills], config: variant.config});
    } else {
      // a resumed board (restored) or a plain scrimmage
      this.match = restored ?? createMatch({seed: this.seed, players});
    }
    this.roundSeen = this.match.game.round;
    this.winRows = this.lesson === null && restored === null ? [] : null;
    this.winJobs = [];
    this.winQueuedRound = 0;
    this.endDrain = null;
    this.settledMatch = null;
    this.winIncomplete = false;
    this.winChanceHistory = this.winRows !== null ? [] : null;
    this.swingsThisTurn = 0;
    this.doubleSwing = false;
    this.bossIntroPending = this.lesson === null && variant !== null && this.run !== null && runNode(this.run).boss && this.match.step === 0; // a boss board resumed after turns were taken is not introduced again
    console.log(`[DcMenu] start ${variant !== null ? variant.label : 'scrimmage'} players=${players} seed=${this.seed}`);
    this.ticker = 'Match starting';
    this.tickerSub = '';
    this.lastDice = null;
    this.rollHold = null;
    this.popups = [];
    this.ended = false;
    this.halted = false;
    this.chooserOpen = false;
    this.chooserPage = 0;
    this.elapsed = 0;
    this.bribeKey = -1;
    this.resendTicks = CAMERA_RESEND_TICKS;
    // New board: hide the HUD and hold the match until the tiles have fallen in (DcIntroDoneEvent, or the safety timeout in onTick). Sent before render() sends the tile keys.
    const full = !this.quickIntroNext;
    this.quickIntroNext = false;
    this.introActive = true;
    this.manualZoom = null;
    this.introAge = 0;
    this.introFade = -1;
    this.introDelay = -1;
    this.fadeThenFinish = false;
    this.viewModel.hudOpacity = 1;
    if (this.customUi !== null) this.customUi.isVisible = false;
    EventService.sendLocally(DcIntroStartEvent, {full});
    if (this.lesson === null && introTotalS(full) >= INTRO_CAPTION_MIN_S) EventService.sendLocally(DcIntroCaptionEvent, {line2: `${this.match.game.spaces.length} chambers dealt at random from ${dungeonPoolSize()}`});
    this.render();
    console.log(`[DcMatch] started seed=${this.seed} players=${players}`);
  }

  /** True while the person must decide: their turn, nothing blocking, match running. */
  /** deciding() as it will be once the intro ends; used only to draw the final picture while the HUD waits to be revealed. */
  private decidingAfterIntro(): boolean {
    const was = this.introActive;
    this.introActive = false;
    const r = this.deciding();
    this.introActive = was;
    return r;
  }

  private deciding(): boolean {
    const match = this.match;
    if (match === null || this.introActive || this.ended || this.halted || this.popups.length > 0 || this.overlayCard !== null || this.anim !== null || this.rollHold !== null) return false;
    if (this.tut !== null) return this.tut.awaiting() === 'human';
    const a = whoActs(match);
    return a !== null && a.human;
  }

  /** Starts the guided tutorial: a welcome-back card first when progress was stored this session. */
  private startTutorial(): void {
    const welcome = resumeCard(TUTORIAL_STORAGE);
    this.tut = startTutorialSession({storage: TUTORIAL_STORAGE, setPace});
    this.lesson = null;
    this.lessonLine = '';
    this.lessonLineLeft = 0;
    this.payoutDue = false;
    this.payoutDelay = -1;
    this.match = this.tut.match;
    this.roundSeen = this.match.game.round;
    this.tutCardKey = '';
    this.clearMove();
    this.variant = null;
    this.resendTicks = CAMERA_RESEND_TICKS;
    this.overlayCard = welcome;
    this.lastBeat = '';
    this.leaveOpen = false;
    this.viewModel.showLeave = false;
    this.ticker = 'Tutorial';
    this.tickerSub = '';
    this.lastDice = null;
    this.rollHold = null;
    this.popups = [];
    this.ended = false;
    this.halted = false;
    this.chooserOpen = false;
    this.chooserPage = 0;
    this.elapsed = 0;
    this.bribeKey = -1;
    this.render();
  }

  /** After any tutorial change: leave for the menu when the lesson was exited, else redraw. */
  private tutorialAfter(): void {
    if (this.tutorialExited()) return;
    this.render();
  }

  /** True (and the menu is shown) when the session has been exited. */
  private tutorialExited(): boolean {
    const t = this.tut;
    if (t === null || t.awaiting() !== 'exited') return false;
    const reason = t.view().exitReason ?? 'exit';
    console.log(`[DcTutorial] exit reason=${reason}`);
    // finished or skipped counts as handled for the first-launch offer; leaving mid-lesson does not
    if (reason !== 'exit' || t.view().finished) markTutorialHandled();
    if (t.view().finished && this.grantAchievements(['ropes'], false) > 0) this.writeSave(this.pendingRun, this.pendingMatch); // Learned the Ropes: no banner (the menu follows at once)
    this.goToMenu();
    return true;
  }

  private currentCard(): TutorialCard | null {
    if (this.overlayCard !== null) return this.overlayCard;
    return this.tut !== null ? this.tut.view().card : null;
  }

  private tapCoachNext(): void {
    const t = this.tut;
    if (t === null || this.overlayCard !== null || this.anim !== null) return;
    if (t.awaiting() !== 'screen' || t.view().advancedBy !== 'next') return;
    t.next();
    this.tutorialAfter();
  }

  private tapCoachSkip(): void {
    const t = this.tut;
    if (t === null || this.overlayCard !== null || t.awaiting() === 'exited') return;
    this.overlayCard = confirmSkipCard();
    this.render();
  }

  private tapCard(i: number): void {
    const t = this.tut;
    const card = this.currentCard();
    const choice = card !== null ? card.choices[i] : undefined;
    if (t === null || card === null || choice === undefined) return;
    if (card.kind === 'confirm-skip') {
      this.overlayCard = null;
      if (choice.id === 'skip') t.skipTutorial();
    } else if (card.kind === 'welcome-back') {
      this.overlayCard = null;
      if (choice.id === 'start-over') {
        clearProgress(TUTORIAL_STORAGE);
        this.tut = startTutorialSession({storage: TUTORIAL_STORAGE, setPace});
        this.match = this.tut.match;
        this.lastBeat = '';
        this.popups = [];
      } else if (choice.id === 'exit') {
        t.exit('exit');
      }
    } else {
      t.chooseCard(choice.id);
      this.popups = [];
    }
    this.chooserOpen = false;
    this.tutorialAfter();
  }

  private layoutSlots(c: Choices, show: boolean): SlotView[] {
    // slots 0..4 share row 1 (equal widths); slots 5 and 6 are row 2 under the bribe stepper
    const slots: Array<Entry | null> = [null, null, null, null, null, null, null];
    const dims = slots.map(() => ({w: HALF_W, h: 120}));
    const e = c.entries;
    if (show) {
      if (c.bribe !== null) {
        slots[5] = e[0] ?? null;
        slots[6] = e[1] ?? null;
        dims[5] = {w: 624, h: 120};
        dims[6] = {w: 396, h: 120};
      } else {
        const k = Math.min(5, e.length);
        const w = k === 0 ? FULL_W : Math.floor((FULL_W - 12 * (k - 1)) / k);
        const h = k <= 2 ? 220 : k <= 4 ? 190 : 150;
        for (let i = 0; i < k; i++) {
          slots[i] = e[i] ?? null;
          dims[i] = {w, h};
        }
      }
    }
    this.slots = slots;
    return slots.map((s, i) => ({
      show: s !== null,
      dim: s !== null && s.enabled === false ? STOP_DIM_ON : STOP_DIM_OFF,
      text: s === null || s.kind === 'bribe' || s.pack !== undefined ? '' : s.label,
      w: dims[i]!.w,
      h: dims[i]!.h,
      pack: s === null ? null : s.kind === 'bribe' ? {lead: 'Bribe', unit: null, price: String(this.bribeAmount)} : (s.pack ?? null),
    }));
  }

  /** The view from before an intent is applied, kept only when a move may be replayed over it. */
  private viewBefore(match: Match): MatchView | null {
    this.castlesBefore = [...(match.game.castles ?? [])];
    return MOVE_STEPS_ENABLED ? buildMatchView(match.game, match.humanSeat) : null;
  }

  /** Hops of the 'moved' events of one applied step (empty when the feature is off or nobody moved). */
  private hopsOf(match: Match, events: MatchEvent[]): Hop[] {
    if (!MOVE_STEPS_ENABLED) return [];
    const moves: MoveRecord[] = [];
    for (const m of events) {
      const e = m.event;
      if (e.type === 'moved') moves.push({seat: e.seat, from: e.from, to: e.to, path: e.path});
    }
    return planHops(moves, match.game.spaces.length);
  }

  private beginMove(match: Match, before: MatchView, hops: Hop[], held: {ticker: string; sub: string} | null): void {
    const first = hops[0];
    const last = hops[hops.length - 1];
    if (first === undefined || last === undefined) return;
    const t = moveTiming(getPace() === 'normal');
    this.anim = new MoveAnimator(hops, t.step, t.lead, t.tail);
    this.animBase = before;
    this.animLastShown = 0;
    this.animSounds = 0;
    this.heldTicker = held;
    const start = before.spaces.find((sp) => sp.pawns.some((p) => p.seat === first.seat));
    console.log(`[DcHud] move seat=${first.seat} from=${start !== undefined ? start.index : -1} to=${last.space} steps=${hops.length} follow=${first.seat === match.humanSeat}`);
  }

  /** Seat of the pawn being moved, or -1. */
  private animSeat(): number {
    const a = this.anim;
    const h = a !== null ? a.hops[0] : undefined;
    return h !== undefined ? h.seat : -1;
  }

  /** The view to draw: while a move plays, the view from before it with the moving pawn on its current hop. */
  private displayView(real: MatchView): MatchView {
    const a = this.anim;
    const base = this.animBase;
    if (a === null || base === null) return real;
    const cur = a.current;
    return cur === null ? base : viewWithPawnAt(base, cur.seat, cur.space);
  }

  /** Advances the move; redraws on each new hop and when it ends (then the held ticker, the landing's pop-ups and prompts show). */
  private tickMove(dt: number): void {
    const a = this.anim;
    if (a === null) return;
    if (this.match === null) {
      this.clearMove();
      return;
    }
    try {
      a.advance(dt);
      const due = a.soundsDue(PAWN_STEP_SOUND_LEAD_S);
      while (this.animSounds < due) {
        this.animSounds++;
        dcFeedback('pawnStep'); // a soft stone tap on every hop from tile to tile, fired slightly ahead of the hop being drawn
      }
      if (a.done) this.finishMove();
      else if (a.shown !== this.animLastShown) {
        this.animLastShown = a.shown;
        this.render();
      }
    } catch (e) {
      this.clearMove();
      console.log(`[DcMatch] ERROR move ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Drops any running move without showing anything. */
  private clearMove(): void {
    this.anim = null;
    this.animBase = null;
    this.animLastShown = 0;
    this.animSounds = 0;
    this.heldTicker = null;
    this.heldSounds = [];
  }

  /** Ends a running move at once and shows the real state (ticker, pop-ups, prompts). */
  private finishMove(): void {
    if (this.anim === null) return;
    this.landed = this.match !== null && this.animSeat() === this.match.humanSeat; // creator: slow zoom and pan around the landed tile, like the bestiary
    const held = this.heldTicker;
    const sounds = this.heldSounds;
    this.clearMove();
    for (const hs of sounds) dcMatchEventFeedback(hs.e, this.match !== null ? this.match.humanSeat : -1, hs.step);
    if (held !== null) {
      this.ticker = held.ticker;
      this.tickerSub = held.sub;
    }
    this.render();
  }

  /** An applied step: a roll first tumbles the dice with its rattle (ROLL_ANIM_S), then its events show; anything else shows at once. */
  private stepDone(match: Match, events: MatchEvent[], before: MatchView | null): void {
    let dice: number[] | null = null;
    let rollerSeat = -1;
    for (const m of events) {
      if (m.event.type === 'rolled') {
        dice = [...m.event.dice];
        rollerSeat = m.event.seat;
        break;
      }
    }
    if (dice === null || dice.length === 0 || ROLL_ANIM_S <= 0) {
      this.afterStep(match, events, before);
      return;
    }
    // each die gets a run of faces, one per quarter-turn flip, ending on its real number
    const seqs = dice.map((d, k) => {
      const flips = ROLL_FLIPS[k % ROLL_FLIPS.length]!;
      const seq: number[] = [];
      for (let i = 0; i < flips; i++) {
        let n = 1 + Math.floor(Math.random() * 6);
        const prev = seq.length > 0 ? seq[seq.length - 1]! : 0;
        if (n === prev || n === 7 - prev) n = (n % 6) + 1; // a flip never shows the same or opposite face
        seq.push(n);
      }
      seq.push(d);
      return seq;
    });
    this.rollHold = {match, events, before, t: 0, dice, faces: seqs.map((q) => q[0]!), seqs};
    const mine = rollerSeat === match.humanSeat; // creator: haptics for the player's own roll only, never an AI player's
    dcRollFeedback('dieRoll', mine);
    console.log(`[DcHud] roll tumble mine=${mine} dice=${dice.join(',')}`);
    this.pushRollDice(0);
  }

  /** Advances the dice tumble; when it ends the held roll is shown and applied on screen. */
  private tickRoll(dt: number): void {
    const h = this.rollHold;
    if (h === null) return;
    if (this.match !== h.match) {
      this.rollHold = null;
      return;
    }
    h.t += dt;
    const p = Math.min(1, h.t / ROLL_ANIM_S);
    if (p < 1) {
      this.pushRollDice(p);
      return;
    }
    this.rollHold = null;
    const vm = this.viewModel;
    vm.dRolling = false;
    vm.dRot0 = 0;
    vm.dRot1 = 0;
    vm.dLift = 0;
    vm.dSq0 = 1;
    vm.dSq1 = 1;
    vm.dShade0 = 0;
    vm.dShade1 = 0;
    console.log(`[DcHud] roll settled dice=${h.dice.join(',')}`);
    dcFeedback('diceSettle');
    try {
      this.afterStep(h.match, h.events, h.before);
    } catch (e) {
      this.halted = true;
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Draws the tumbling dice: random faces, a spin that slows to rest and a few shrinking bounces. */
  private pushRollDice(p: number): void {
    const h = this.rollHold;
    if (h === null) return;
    const vm = this.viewModel;
    // Both dice are drawn as solid 3D cubes rolling forward end over end, with a sideways spin and tilt
    // that unwind as they bounce to rest on the rolled faces (DcDice3D). The flat dice hide meanwhile.
    vm.dShow = false;
    vm.d1Show = false;
    vm.dRolling = true;
    const s = Math.min(1, p / ROLL_SETTLE_AT);
    const roll = 1 - (1 - s) * (1 - s) * (1 - s);
    const lift = -26 * Math.abs(Math.sin(p * Math.PI * 3)) * (1 - p);
    vm.dice3d = buildDice3D(h.dice, roll, lift);
    vm.statusText = 'Rolling...';
  }

  private render(): void {
    const match = this.match;
    if (match === null) return;
    if (this.rollHold !== null) return; // the tumble owns the HUD until the roll settles
    const vm = this.viewModel;
    const view = this.displayView(buildMatchView(match.game, match.humanSeat));
    this.useBoardLen(view.spaces.length);
    this.useTileKeys(view);
    this.useTileOwners(view);
    this.useTilePieces(view);
    pushView(vm, view, this.piecesStanding);
    this.usePawns(match, view);
    this.applyLastRounds(match, view);
    if (!this.firstViewLogged) {
      this.firstViewLogged = true;
      console.log('[DcHud] first view pushed');
    }
    vm.tickerText = this.ticker;
    vm.bannerShow = this.ticker !== '';
    vm.bannerTitle = this.ticker;
    vm.bannerSub = this.tickerSub;
    vm.statusText = view.header.promptText !== '' ? plain(view.header.promptText) : this.ticker;
    const dice = this.lastDice;
    vm.dShow = dice !== null && dice.length > 0;
    vm.d1Show = dice !== null && dice.length > 1;
    for (let k = 0; k < 2; k++) {
      const v = dice !== null ? (dice[k] ?? 0) : 0;
      const pips = [v > 1, v > 3, v === 6, v % 2 === 1, v === 6, v > 3, v > 1];
      if (k === 0) {
        vm.d0a = pips[0]!;
        vm.d0b = pips[1]!;
        vm.d0c = pips[2]!;
        vm.d0d = pips[3]!;
        vm.d0e = pips[4]!;
        vm.d0f = pips[5]!;
        vm.d0g = pips[6]!;
      } else {
        vm.d1a = pips[0]!;
        vm.d1b = pips[1]!;
        vm.d1c = pips[2]!;
        vm.d1d = pips[3]!;
        vm.d1e = pips[4]!;
        vm.d1f = pips[5]!;
        vm.d1g = pips[6]!;
      }
    }

    // While the HUD waits to be revealed the full post-intro picture is drawn, so finishing the intro changes nothing visible; taps stay blocked (the tap guards call deciding() without the override).
    const deciding = this.introActive && (this.introDelay >= 0 || this.introFade >= 0) ? this.decidingAfterIntro() : this.deciding();
    const legalAll = !deciding ? [] : this.tut !== null ? this.tut.humanOptions() : humanOptions(match);
    const choices = deciding ? buildChoices(match, view, legalAll) : EMPTY_CHOICES;
    if (deciding) {
      // diagnostic: one line per change of the human's decision state (why was/wasn't a siege offered)
      const g = match.game;
      const counts: Record<string, number> = {};
      for (const l of legalAll) counts[l.type] = (counts[l.type] ?? 0) + 1;
      const legalTxt = Object.keys(counts).map((t) => (counts[t]! > 1 ? `${t} x${counts[t]}` : t)).join(',');
      let ogreSets = 0;
      for (const k of Object.keys(g.owners)) {
        if (g.owners[k] === match.humanSeat && g.reinforced.some((j) => g.spaces[j]?.g === k)) ogreSets++;
      }
      const line = `[DcHud] turn r=${g.round} phase=${g.phase}/${g.step} gold=${g.players[match.humanSeat]?.coins ?? '?'} fee=${siegeFeeFor(match)} minLeft=${minLeft()} attacked=${g.attacked} legal=${legalTxt} ogreSets=${ogreSets}`;
      if (line !== this.lastTurnLog) {
        this.lastTurnLog = line;
        console.log(line);
      }
    }
    this.rows = choices.rows;
    if (!deciding || this.rows.length === 0) this.chooserOpen = false;
    const chooserShown = deciding && this.chooserOpen;
    const actionShown = deciding && !chooserShown;
    // the siege picker replaces the generic chooser when the open choice is the siege list alone, or when the mixed list's 'Siege...' row opened it
    const siegeLegal: SiegeLegal[] = [];
    for (const l of legalAll) if (l.type === 'siege') siegeLegal.push(l);
    if (!chooserShown || choices.siegeOnly) this.pickFromList = false;
    const pickWanted = chooserShown && siegeLegal.length > 0 && (choices.siegeOnly || this.pickFromList);
    const pickShown = pickWanted && !this.leaveOpen; // the Leave menu closes the picker (it comes back on Stay)
    const listShown = chooserShown && !pickWanted;

    // bribe stepper: amount resets to the minimum whenever the match has advanced (a new bribe prompt)
    if (deciding && choices.bribe !== null) {
      this.bribeMin = choices.bribe.min;
      this.bribeMax = choices.bribe.max;
      if (this.bribeKey !== match.step) {
        this.bribeKey = match.step;
        this.bribeAmount = this.bribeMin;
      }
      this.bribeAmount = Math.min(this.bribeMax, Math.max(this.bribeMin, this.bribeAmount));
      vm.bribeText = `Bribe ${money(this.bribeAmount)}`;
      vm.bribeRange = `Allowed ${money(this.bribeMin)} to ${money(this.bribeMax)}`;
    }
    if (deciding && this.lessonActive() && this.lesson !== null) {
      // the lesson shows every control a normal match would, but only the beat's own are enabled
      const lesson = this.lesson;
      const allowed = (i: Intent | null): boolean => i !== null && lesson.allows(i, match.game);
      let on = 0;
      for (const e of choices.entries) {
        e.enabled = e.kind === 'bribe' ? allowed({type: 'bribe', amount: this.bribeAmount}) : e.kind === 'chooser' ? choices.rows.some((r) => allowed(r.intent) || (r.group !== undefined && r.group.some((g) => allowed(g)))) : allowed(e.intent);
        if (e.enabled) on++;
      }
      if (on === 0 && legalAll.length > 0 && !this.lessonCardPending()) { // a pending card makes allows() false for everything: not a dead end
        this.releaseLesson(`no legal control at beat=${lesson.view(this.popups.length > 0).id}`);
        for (const e of choices.entries) e.enabled = undefined;
      }
    }
    vm.showStepper = actionShown && choices.bribe !== null;
    setActionSlots(vm, this.layoutSlots(choices, actionShown));

    // chooser overlay
    const pages = Math.max(1, Math.ceil(this.rows.length / CHOOSER_ROWS));
    if (this.chooserPage >= pages) this.chooserPage = 0;
    vm.showChooser = listShown;
    vm.chooserTitle = choices.rowsTitle;
    vm.chooserMoreShow = listShown && pages > 1;
    vm.chooserMoreText = `More (${this.chooserPage + 1}/${pages})`;
    const rowViews: RowView[] = [];
    for (let i = 0; i < CHOOSER_ROWS; i++) {
      const r = this.rows[this.chooserPage * CHOOSER_ROWS + i];
      rowViews.push({show: listShown && r !== undefined, text: r !== undefined ? r.label : '', sub: r !== undefined ? r.sub : ''});
    }
    setChooserRows(vm, rowViews);
    this.applyPick(match, view, siegeLegal, pickShown);

    // event popup
    const pop = this.anim === null ? this.popups[0] : undefined; // a landing's pop-up waits for the pawn to arrive
    if (this.battle !== null && pop !== this.battle.pop) this.battle = null;
    if (this.battle === null && pop !== undefined && pop.battle !== null) {
      this.battle = {pop, info: pop.battle, t: 0, attRollSound: false, defRollSound: false, attLanded: false, defLanded: false};
      this.popupSounded = pop; // the battle has its own sounds: its result popup stays silent
      dcFeedback(pop.battle.treasure !== undefined ? 'popupOpen' : 'siegeStart');
    }
    const battling = this.battle !== null;
    const exitPop = pop !== undefined && !battling && pop.exit === true;
    if (pop !== undefined && !battling && pop !== this.popupSounded) {
      this.popupSounded = pop;
      if (exitPop) {
        // the run ended with this knockout: the lost-run sound plays once, in place of the popup and knocked-out sounds
        if (this.endSoundedFor !== match) {
          this.endSoundedFor = match;
          dcFeedback('runLost');
        }
      } else {
        dcFeedback('popupOpen');
      }
    }
    vm.showBattle = battling;
    if (this.battle !== null) this.pushBattle(this.battle);
    vm.showPopup = pop !== undefined && !battling;
    vm.showPopupExit = exitPop;
    vm.popupTitle = pop !== undefined ? pop.title : '';
    vm.popupBody = pop !== undefined ? pop.body : '';
    vm.popupTap = exitPop
      ? (this.run !== null ? runGemsText(this.run) : 'Your run is over') + (this.endDrain !== null ? ' - Calculating who was favored...' : '')
      : this.popups.length > 1 ? `Tap to continue (${this.popups.length - 1} more)` : 'Tap to continue';
    const heroKey = pop !== undefined ? pop.heroKey : null;
    const heroArt = heroKey !== null ? dcTexture(heroKey) : null; // any hero key that resolves to a texture; one that does not falls back to the plain variant
    vm.popupArt = pop !== undefined && heroArt === null && pop.cardKey !== null ? cardTexture(pop.cardKey) : null;
    vm.showPopupHero = heroArt !== null;
    const exitBanner = exitPop && heroArt === null ? dcTexture('end_lose') : null;
    vm.popupExitBanner = exitBanner;
    vm.showPopupExitArt = exitBanner !== null;
    vm.showPopupExitPlain = exitPop && exitBanner === null;
    vm.showPopupPlain = heroArt === null && exitBanner === null;
    vm.popupHeroArt = heroArt;

    this.renderTutorial(match, chooserShown, pop !== undefined && !battling, deciding);
    this.writePlacard(view, match.humanSeat);
    const followMine = this.anim !== null && this.animSeat() === match.humanSeat; // the zoom follows the local pawn; a rival's move shows the whole board
    this.aimCamera(view, match.humanSeat, ((deciding && !chooserShown) || followMine) && !this.boardHighlighted && !this.leaveOpen && !this.introActive);

    // match-end panel (after any popups are dismissed)
    const result = this.tut !== null ? null : matchResult(match);
    const endShown = this.ended && result !== null && this.popups.length === 0 && this.anim === null && !this.lessonCardPending(); // the lesson's closing card comes first
    if (endShown && result !== null && this.endSoundedFor !== match) {
      this.endSoundedFor = match;
      if (this.variant !== null && result.humanWon && !this.runCanAdvance) {
        const runState = this.run === null ? 'null' : `${this.run.status}/${this.run.position.phase}`;
        console.log(`[DcRun] end panel without advance: run=${runState} ended=${String(this.ended)} lesson=${this.lesson === null ? 'none' : this.lesson.isDone ? 'done' : 'active'}`);
      }
      dcFeedback(result.humanWon ? 'boardWon' : 'runLost');
      if (this.payoutDue) {
        this.payoutDue = false;
        this.payoutDelay = PAYOUT_DELAY_S;
      }
    }
    const runOver = this.run !== null && this.variant !== null && this.run.status !== 'playing';
    vm.showEnd = endShown && !runOver;
    vm.runEndShow = endShown && runOver;
    if (endShown && result !== null && runOver && this.run !== null) {
      const run = this.run;
      const total = runBoardTotal(run);
      const cleared = run.history.filter((h) => h.type === 'match' && h.won === true).length;
      const winnerName = result.winner !== null ? plain(match.game.players[result.winner]?.name ?? '?') : '';
      const rivals = match.game.players.filter((_p, i) => i !== match.humanSeat).map((p) => plain(p.name));
      vm.runEndTitle = run.status === 'won' ? 'Dungeon cleared!' : 'The dungeon claims you';
      vm.runEndLine = run.status === 'won'
        ? `You defeated ${rivals.join(' and ')}`
        : result.winner === null ? `Nobody took board ${run.boardIndex} of ${total}` : `${winnerName} took board ${run.boardIndex} of ${total}`;
      vm.runEndBoards = `Boards cleared ${cleared} of ${total}`;
      vm.runEndGems = runGemsText(run);
      const favorGemsText = runFavorGemsText(run);
      vm.runEndFavorGems = favorGemsText;
      const runBanner = dcTexture(run.status === 'won' ? 'run_cleared' : 'run_lost');
      vm.runEndBanner = runBanner;
      vm.runEndArtShow = runBanner !== null;
      vm.runEndPlainShow = runBanner === null;
    }
    if (endShown && result !== null) {
      const winnerName = result.winner !== null ? (match.game.players[result.winner]?.name ?? '?') : '';
      const endBanner = dcTexture(result.humanWon ? 'end_win' : 'end_lose');
      vm.endBanner = endBanner;
      vm.endArtShow = endBanner !== null;
      vm.endPlainShow = endBanner === null;
      vm.endTitle = result.winner === null ? 'No winner' : result.humanWon ? 'You win!' : `${winnerName} wins`;
      vm.endReason = `Game over by ${END_REASONS[result.reason] ?? result.reason}.` + (this.runCanAdvance && this.run !== null ? ` Board ${Math.min(runBoardTotal(this.run), this.run.boardIndex + 1)} of ${runBoardTotal(this.run)} is next. You carry ${Math.max(1, this.run.gold) + itemLevel(this.run, 'deep-pockets') - leanPursesCut(this.run)} gold to the next board${leanPursesCut(this.run) > 0 ? `, after Lean Purses takes ${leanPursesCut(this.run)}` : ''}.` : '');
      const lines = view.seats.map((s) => `${s.name}  ${s.isOut ? 'Out' : s.goldText}  ${s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`}`);
      vm.endL0 = lines[0] ?? '';
      vm.endL1 = lines[1] ?? '';
      vm.endL2 = lines[2] ?? '';
      vm.endL3 = lines[3] ?? '';
    }
    this.applyWinChart(vm, match, view, endShown && result !== null, runOver);
    vm.playAgainText = this.runCanAdvance && this.run !== null ? 'Next board' : 'Play again';
    this.applyStop();
    this.applyMap();
  }

  /** The "Who was favored" chart on the match-end panel (every board that leaves the run going, and scrimmages) and on the run-end panel (the last board of a run). Pending drain: frame plus "Calculating..." and no bars; done: bars and legend; winIncomplete: what exists plus "Chart incomplete". Rebuilt only when its key changes. */
  private applyWinChart(vm: DcHudViewModel, match: Match, view: MatchView, shown: boolean, runOver: boolean): void {
    const history = this.winChanceHistory;
    if (!shown || history === null) {
      if (this.chartKey !== '') {
        this.chartKey = '';
        vm.chShow = false;
      }
      return;
    }
    const art = runOver ? vm.runEndArtShow : vm.endArtShow;
    const pending = this.endDrain !== null;
    const lastS = history[history.length - 1];
    const seats = view.seats.length;
    const key = `${history.length}|${lastS === undefined ? 0 : lastS.round}|${lastS === undefined ? '' : lastS.chances.join(',')}|${pending ? 1 : 0}|${this.winIncomplete ? 1 : 0}|${runOver ? 1 : 0}${art ? 1 : 0}|${seats}|${match.humanSeat}|${view.seats.map((s) => s.color).join(',')}`;
    if (key === this.chartKey) return;
    this.chartKey = key;
    const data = pending ? buildWinChart([], seats) : buildWinChart(history, seats);
    const colors: string[] = [];
    const legNames: string[] = [];
    const legPcts: string[] = [];
    for (let i = 0; i < Math.min(4, seats); i++) {
      const s = view.seats[i]!;
      colors.push(s.color.length === 7 && s.color.charAt(0) === '#' ? s.color : '#888888');
      legNames.push(i === match.humanSeat ? 'You' : plain(s.name));
      legPcts.push(!pending && history.length > 0 ? `${Math.round(data.last[i]! * 100)}%` : '');
    }
    const top = runOver ? (art ? 1275 : 1115) : (art ? 1345 : 1175);
    const calc = pending ? 'Calculating who was favored...' : history.length === 0 ? 'Too short to chart' : '';
    const note = pending ? '' : this.winIncomplete ? 'Chart incomplete' : history.length === 0 ? '' : `Chance to win by round (${history[0]!.round} to ${history[history.length - 1]!.round})`;
    setWinChart(vm, {
      show: true,
      top,
      calc,
      note,
      colW: data.colW,
      colors,
      legNames,
      legPcts,
      labels: data.columns.map((c) => c.label),
      tops: data.columns.map((c) => c.tops),
    });
  }

  /** Siege picker: fills the mini-map strips (every board slot), the target buttons and the title; hidden and cleared when it is not the open choice. */
  private applyPick(match: Match, view: MatchView, sieges: SiegeLegal[], shown: boolean): void {
    const vm = this.viewModel;
    const strips: PickStrip[] = [];
    for (let s = 0; s < 20; s++) strips.push(emptyPickStrip());
    const rows: PickRow[] = [];
    for (let i = 0; i < PICK_ROWS; i++) rows.push(emptyPickRow());
    this.pickShown = shown;
    this.pickRows = [];
    this.pickTile = [];
    for (let s = 0; s < 20; s++) this.pickTile.push(null);
    if (!shown) {
      setPickStrips(vm, strips);
      setPickRows(vm, rows);
      vm.showSiegePick = false;
      vm.pickTitle = '';
      return;
    }
    const boardLen = view.spaces.length;
    const targets = new Map<string, SiegeLegal>();
    const attackers = new Map<string, SiegeLegal>();
    for (const o of sieges) {
      targets.set(o.to, o);
      if (!attackers.has(o.from)) attackers.set(o.from, o);
    }
    let mine = match.game.players[match.humanSeat]?.color ?? '#888888';
    if (mine.length !== 7 || mine.charAt(0) !== '#') mine = '#888888';
    const wash = '#59' + mine.slice(1);
    const edgeMine = '#FF' + mine.slice(1);
    const seen = new Set<string>();
    const order: number[] = [];
    for (let s = SLOT_ROWS - 1; s >= 0; s--) order.push(s);
    for (let s = SLOT_ROWS; s < 2 * SLOT_ROWS; s++) order.push(s);
    for (const slot of order) {
      const sp = slotToSpace(boardLen, slot);
      if (sp < 0) continue;
      const g = match.game.spaces[sp]?.g;
      const tile = view.spaces[sp];
      const tileName = tile !== undefined ? plain(tile.name) : '';
      const st = strips[slot]!;
      st.dim = PICK_DIM_OFF;
      if (g === undefined) continue;
      const key = `${slot < SLOT_ROWS ? 0 : 1}:${g}`;
      const first = !seen.has(key);
      seen.add(key);
      const target = targets.get(g);
      const attacker = attackers.get(g);
      if (target !== undefined) {
        const pct = Math.round(target.pWin * 100);
        const k = pickClass(pct);
        st.dim = PICK_DIM_TARGET;
        st.edge = PICK_EDGE_TARGET;
        st.name = first ? setNameOf(g) : tileName;
        if (first) {
          st.pct = `${pct}%`;
          st.pctClr = k === 0 ? PICK_PILL_GOOD : k === 1 ? PICK_PILL_MID : PICK_PILL_BAD;
        }
        this.pickTile[slot] = target;
      } else if (attacker !== undefined) {
        st.dim = wash;
        st.edge = edgeMine;
        st.name = first ? setNameOf(g) : tileName;
        if (first) {
          st.pct = `+${unitBonus(attacker.att)}`;
          st.pctClr = PICK_PILL_NEUTRAL;
        }
      }
    }
    const fee = siegeFeeFor(match);
    const attackWord = EDITION.attackName.toLowerCase();
    vm.pickTitle = `Choose ${/^[aeiou]/.test(attackWord) ? 'an' : 'a'} ${attackWord}${fee > 0 ? ` — costs ${money(fee)}` : ''}`;
    const shownRows = Math.min(PICK_ROWS, sieges.length);
    for (let i = 0; i < shownRows; i++) {
      const o = sieges[i]!;
      const pct = Math.round(o.pWin * 100);
      const k = pickClass(pct);
      this.pickRows.push(o);
      rows[i] = {
        show: true,
        title: setNameOf(o.to),
        sub: `${plain(match.game.players[o.owner]?.name ?? '?')} · ${unitText(o.def)}${o.castleDef !== undefined && o.castleDef > 0 ? ` + ${EDITION.castle}` : ''}`,
        pct: `${pct}%`,
        pctClr: k === 0 ? PICK_PILL_GOOD : k === 1 ? PICK_PILL_MID : PICK_PILL_BAD,
      };
    }
    vm.pickH = PICK_FIXED_H + boardRows(boardLen) * PICK_STRIP_PITCH + shownRows * PICK_ROW_PITCH;
    setPickStrips(vm, strips);
    setPickRows(vm, rows);
    vm.showSiegePick = true;
  }

  /** Lights the target buttons and target strips whose option the flag accepts (coach/lesson highlights; none when nothing is lit). */
  private applyPickHighlights(flag: (o: SiegeLegal) => boolean): void {
    const rows: boolean[] = [];
    for (let i = 0; i < PICK_ROWS; i++) {
      const o = this.pickRows[i];
      rows.push(this.pickShown && o !== undefined && flag(o));
    }
    const tiles: boolean[] = [];
    for (let s = 0; s < 20; s++) {
      const o = this.pickTile[s];
      tiles.push(this.pickShown && o !== undefined && o !== null && flag(o));
    }
    setPickHighlights(this.viewModel, tiles, rows);
  }

  /** Last rounds (LAST_ROUNDS_WARN or fewer left, the current one counts): the Round text turns red and each seat plate shows its worth, computed by the rules' netWorth (the function that picks the winner at the round cap). Not on the scripted lesson. */
  private applyLastRounds(match: Match, view: MatchView): void {
    const vm = this.viewModel;
    const g = match.game;
    const left = g.config.maxRounds > 0 ? g.config.maxRounds - g.round + 1 : Infinity;
    const on = this.lesson === null && this.tut === null && left <= LAST_ROUNDS_WARN;
    vm.roundWarn = on;
    vm.roundCalm = !on;
    const worth = (i: number): string => {
      const s = view.seats[i];
      return on && s !== undefined && !s.isOut ? `Worth ${netWorth(g, s.seat)}` : '';
    };
    vm.p0Worth = worth(0);
    vm.p1Worth = worth(1);
    vm.p2Worth = worth(2);
    vm.p3Worth = worth(3);
  }

  /** Once per match, at the start of the person's turn when exactly LAST_ROUNDS_WARN rounds remain: a popup says how a capped board is won. Never on the lesson, never on a board too short to have that many rounds left after round one. */
  private warnLastRounds(match: Match): void {
    const g = match.game;
    const cap = g.config.maxRounds;
    if (this.roundWarned || this.lesson !== null || this.tut !== null || this.ended) return;
    if (cap <= LAST_ROUNDS_WARN || g.round !== cap - LAST_ROUNDS_WARN + 1) return;
    if (g.turn !== match.humanSeat || g.players[match.humanSeat]?.out === true || matchResult(match) !== null) return;
    this.roundWarned = true;
    this.popups.push({
      title: `${LAST_ROUNDS_WARN} rounds left`,
      body: 'If no one is knocked out, the richest player wins. Worth is your gold plus the value of your bribes, sets, ogres and castles.',
      battle: null,
      cardKey: null,
      heroKey: null,
    });
  }

  /** Fills the Gem Store from the profile: the rows (store0..store9) of the selected tab, the permanent upgrades or the avatars. Shows only while storeOn. */
  private applyStore(): void {
    const vm = this.viewModel;
    if (!this.storeOn) {
      vm.storeShow = false;
      return;
    }
    const entries = storeTabEntries(this.storeTab);
    vm.storeGems = `${this.profile.gems}`;
    vm.storeUpSel = this.storeTab !== STORE_TAB_AVATARS;
    vm.storeAvSel = this.storeTab === STORE_TAB_AVATARS;
    const rows: Array<StoreRow | undefined> = [];
    for (let i = 0; i < STORE_ROWS; i++) {
      const e = entries[i];
      rows.push(e === undefined ? undefined : this.storeRow(e));
    }
    vm.store0Name = rows[0]?.name ?? ''; vm.store0Desc = rows[0]?.desc ?? ''; vm.store0Price = rows[0]?.price ?? ''; vm.store0PriceShow = rows[0]?.priceShow ?? false;
    vm.store0Border = rows[0]?.border ?? STOP_CARD_BORDER; vm.store0Dim = rows[0]?.dim ?? STOP_DIM_ON; vm.store0Buy = rows[0]?.buy ?? false; vm.store0Owned = rows[0]?.owned ?? false;
    vm.store0Label = rows[0]?.label ?? ''; vm.store0Show = rows[0] !== undefined; vm.store0Soon = rows[0]?.soon ?? false;
    vm.store1Name = rows[1]?.name ?? ''; vm.store1Desc = rows[1]?.desc ?? ''; vm.store1Price = rows[1]?.price ?? ''; vm.store1PriceShow = rows[1]?.priceShow ?? false;
    vm.store1Border = rows[1]?.border ?? STOP_CARD_BORDER; vm.store1Dim = rows[1]?.dim ?? STOP_DIM_ON; vm.store1Buy = rows[1]?.buy ?? false; vm.store1Owned = rows[1]?.owned ?? false;
    vm.store1Label = rows[1]?.label ?? ''; vm.store1Show = rows[1] !== undefined; vm.store1Soon = rows[1]?.soon ?? false;
    vm.store2Name = rows[2]?.name ?? ''; vm.store2Desc = rows[2]?.desc ?? ''; vm.store2Price = rows[2]?.price ?? ''; vm.store2PriceShow = rows[2]?.priceShow ?? false;
    vm.store2Border = rows[2]?.border ?? STOP_CARD_BORDER; vm.store2Dim = rows[2]?.dim ?? STOP_DIM_ON; vm.store2Buy = rows[2]?.buy ?? false; vm.store2Owned = rows[2]?.owned ?? false;
    vm.store2Label = rows[2]?.label ?? ''; vm.store2Show = rows[2] !== undefined; vm.store2Soon = rows[2]?.soon ?? false;
    vm.store3Name = rows[3]?.name ?? ''; vm.store3Desc = rows[3]?.desc ?? ''; vm.store3Price = rows[3]?.price ?? ''; vm.store3PriceShow = rows[3]?.priceShow ?? false;
    vm.store3Border = rows[3]?.border ?? STOP_CARD_BORDER; vm.store3Dim = rows[3]?.dim ?? STOP_DIM_ON; vm.store3Buy = rows[3]?.buy ?? false; vm.store3Owned = rows[3]?.owned ?? false;
    vm.store3Label = rows[3]?.label ?? ''; vm.store3Show = rows[3] !== undefined; vm.store3Soon = rows[3]?.soon ?? false;
    vm.store4Name = rows[4]?.name ?? ''; vm.store4Desc = rows[4]?.desc ?? ''; vm.store4Price = rows[4]?.price ?? ''; vm.store4PriceShow = rows[4]?.priceShow ?? false;
    vm.store4Border = rows[4]?.border ?? STOP_CARD_BORDER; vm.store4Dim = rows[4]?.dim ?? STOP_DIM_ON; vm.store4Buy = rows[4]?.buy ?? false; vm.store4Owned = rows[4]?.owned ?? false;
    vm.store4Label = rows[4]?.label ?? ''; vm.store4Show = rows[4] !== undefined; vm.store4Soon = rows[4]?.soon ?? false;
    vm.store5Name = rows[5]?.name ?? ''; vm.store5Desc = rows[5]?.desc ?? ''; vm.store5Price = rows[5]?.price ?? ''; vm.store5PriceShow = rows[5]?.priceShow ?? false;
    vm.store5Border = rows[5]?.border ?? STOP_CARD_BORDER; vm.store5Dim = rows[5]?.dim ?? STOP_DIM_ON; vm.store5Buy = rows[5]?.buy ?? false; vm.store5Owned = rows[5]?.owned ?? false;
    vm.store5Label = rows[5]?.label ?? ''; vm.store5Show = rows[5] !== undefined; vm.store5Soon = rows[5]?.soon ?? false;
    vm.store6Name = rows[6]?.name ?? ''; vm.store6Desc = rows[6]?.desc ?? ''; vm.store6Price = rows[6]?.price ?? ''; vm.store6PriceShow = rows[6]?.priceShow ?? false;
    vm.store6Border = rows[6]?.border ?? STOP_CARD_BORDER; vm.store6Dim = rows[6]?.dim ?? STOP_DIM_ON; vm.store6Buy = rows[6]?.buy ?? false; vm.store6Owned = rows[6]?.owned ?? false;
    vm.store6Label = rows[6]?.label ?? ''; vm.store6Show = rows[6] !== undefined; vm.store6Soon = rows[6]?.soon ?? false;
    vm.store7Name = rows[7]?.name ?? ''; vm.store7Desc = rows[7]?.desc ?? ''; vm.store7Price = rows[7]?.price ?? ''; vm.store7PriceShow = rows[7]?.priceShow ?? false;
    vm.store7Border = rows[7]?.border ?? STOP_CARD_BORDER; vm.store7Dim = rows[7]?.dim ?? STOP_DIM_ON; vm.store7Buy = rows[7]?.buy ?? false; vm.store7Owned = rows[7]?.owned ?? false;
    vm.store7Label = rows[7]?.label ?? ''; vm.store7Show = rows[7] !== undefined; vm.store7Soon = rows[7]?.soon ?? false;
    vm.store8Name = rows[8]?.name ?? ''; vm.store8Desc = rows[8]?.desc ?? ''; vm.store8Price = rows[8]?.price ?? ''; vm.store8PriceShow = rows[8]?.priceShow ?? false;
    vm.store8Border = rows[8]?.border ?? STOP_CARD_BORDER; vm.store8Dim = rows[8]?.dim ?? STOP_DIM_ON; vm.store8Buy = rows[8]?.buy ?? false; vm.store8Owned = rows[8]?.owned ?? false;
    vm.store8Label = rows[8]?.label ?? ''; vm.store8Show = rows[8] !== undefined; vm.store8Soon = rows[8]?.soon ?? false;
    vm.store9Name = rows[9]?.name ?? ''; vm.store9Desc = rows[9]?.desc ?? ''; vm.store9Price = rows[9]?.price ?? ''; vm.store9PriceShow = rows[9]?.priceShow ?? false;
    vm.store9Border = rows[9]?.border ?? STOP_CARD_BORDER; vm.store9Dim = rows[9]?.dim ?? STOP_DIM_ON; vm.store9Buy = rows[9]?.buy ?? false; vm.store9Owned = rows[9]?.owned ?? false;
    vm.store9Label = rows[9]?.label ?? ''; vm.store9Show = rows[9] !== undefined; vm.store9Soon = rows[9]?.soon ?? false;
    vm.storeShow = true;
  }

  /** One store row from the profile. Upgrade: Buy when affordable, Owned once bought. Avatar: name, price and state: Buy, then Equip when owned, Equipped on the one in use; Earn the <achievement> achievement while locked; Coming soon in place of Buy while the avatar is not for sale. */
  private storeRow(e: StoreEntry): StoreRow {
    const p = this.profile;
    const level = e.skin ? 0 : itemLevel(p, e.id);
    const maxLevel = e.skin ? 1 : itemMaxLevel(e.id);
    const owned = e.skin ? e.id === 'basic' || p.ownedPawnSkinIds.includes(e.id) : level >= maxLevel;
    const nextPrice = e.skin ? e.price : itemPrice(e.id, level + 1);
    const equipped = e.skin && owned && p.pawnSkinId === e.id;
    const lockedBy = e.skin ? PAWN_SKINS.find((x) => x.id === e.id)?.unlockedBy : undefined;
    const locked = e.skin && lockedBy !== undefined && skinLocked(p, e.id);
    const need = locked && lockedBy !== undefined ? achievementDef(lockedBy)?.name ?? lockedBy : '';
    if (e.soon === true) {
      // not for sale yet: the requirement still shows so players can see what is coming; the Coming soon text takes the place of the Buy control
      return {name: e.name, desc: locked ? `Earn the ${plain(need)} achievement` : e.desc, price: `${e.price}`, priceShow: e.price > 0, border: STOP_CARD_BORDER, dim: STOP_DIM_ON, buy: false, owned: false, label: '', soon: true};
    }
    if (locked) {
      // the row label only shows on a Buy plate or an owned row, so the lock line goes in the description slot, in place of the buy action
      return {name: e.name, desc: `Earn the ${plain(need)} achievement`, price: `${e.price}`, priceShow: e.price > 0, border: STOP_CARD_BORDER, dim: STOP_DIM_ON, buy: false, owned: false, label: '', soon: false};
    }
    const buy = e.skin ? (!owned && p.gems >= e.price) || (owned && !equipped) : !owned && p.gems >= nextPrice;
    const showOwned = e.skin ? equipped : owned;
    return {
      name: e.name,
      desc: !e.skin && maxLevel > 1 ? `Level ${Math.min(level + 1, maxLevel)} of ${maxLevel}. ${e.desc}` : e.desc,
      price: owned ? '' : `${nextPrice}`,
      priceShow: !owned && nextPrice > 0,
      border: showOwned ? STORE_BORDER_OWNED : buy ? STOP_CARD_BORDER_PICKED : STOP_CARD_BORDER,
      dim: showOwned || buy ? STOP_DIM_OFF : STOP_DIM_ON,
      buy,
      owned: showOwned,
      label: e.skin ? (equipped ? 'Equipped' : owned ? 'Equip' : 'Buy') : owned ? (maxLevel > 1 ? 'Maxed' : 'Owned') : 'Buy',
      soon: false,
    };
  }

  /** DcMenu -> here: Gem Store tapped on the title screen. With no match running the store panel shows over the title; a stray tap while a match exists just returns to the menu. */
  @subscribe(DcOpenStoreEvent, {execution: ExecuteOn.Everywhere})
  onOpenStore(): void {
    if (this.customUi === null) return;
    try {
      if (this.match !== null) {
        EventService.sendLocally(DcShowMenuEvent, {});
        return;
      }
      this.storeOn = true;
      this.storeTab = STORE_TAB_UPGRADES;
      this.viewModel.hudOpacity = 1;
      this.applyStore();
      this.customUi.isVisible = true;
      console.log(`[DcStore] open gems=${this.profile.gems}`);
    } catch (e) {
      console.log(`[DcStore] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Fills the Achievements screen from the profile: ACH_ROWS rows per page in ACHIEVEMENT_ORDER; earned rows show Earned in green, the rest +N gems under a light dim. Shows only while achOn. */
  private applyAchievements(): void {
    const vm = this.viewModel;
    if (!this.achOn) {
      vm.achShow = false;
      return;
    }
    const p = this.profile;
    const total = ACHIEVEMENT_ORDER.length;
    const pages = Math.max(1, Math.ceil(total / ACH_ROWS));
    if (this.achPage >= pages) this.achPage = 0;
    let earned = 0;
    for (const id of ACHIEVEMENT_ORDER) if (hasAchievement(p.earnedAchievements, id)) earned++;
    vm.achGems = `${p.gems}`;
    vm.achCount = `${earned} of ${total}`;
    vm.achMoreText = `More (${this.achPage + 1}/${pages})`;
    const rows: Array<{name: string; desc: string; reward: string; done: boolean; border: string; dim: string; fade: number; icon: Maybe<TextureAsset>} | undefined> = [];
    for (let i = 0; i < ACH_ROWS; i++) {
      const id = ACHIEVEMENT_ORDER[this.achPage * ACH_ROWS + i];
      const def = id === undefined ? null : achievementDef(id);
      if (id === undefined || def === null) {
        rows.push(undefined);
        continue;
      }
      const done = hasAchievement(p.earnedAchievements, id);
      rows.push({name: achText(def.name), desc: achText(def.text), reward: done ? '' : `+${ACHIEVEMENT_GEMS[id] ?? def.gems} gems`, done, border: done ? STORE_BORDER_OWNED : STOP_CARD_BORDER, dim: done ? STOP_DIM_OFF : ACH_DIM_ON, fade: done ? 1 : ACH_UNEARNED_FADE, icon: dcTexture(`ach_${id}`)});
    }
    vm.ach0Show = rows[0] !== undefined; vm.ach0Name = rows[0]?.name ?? ''; vm.ach0Desc = rows[0]?.desc ?? ''; vm.ach0Reward = rows[0]?.reward ?? '';
    vm.ach0Done = rows[0]?.done ?? false; vm.ach0Border = rows[0]?.border ?? STOP_CARD_BORDER; vm.ach0Dim = rows[0]?.dim ?? STOP_DIM_OFF; vm.ach0Fade = rows[0]?.fade ?? 1;
    vm.ach0Icon = rows[0]?.icon ?? null; vm.ach0HasIcon = vm.ach0Icon !== null; vm.ach0NoIcon = vm.ach0Icon === null;
    vm.ach1Show = rows[1] !== undefined; vm.ach1Name = rows[1]?.name ?? ''; vm.ach1Desc = rows[1]?.desc ?? ''; vm.ach1Reward = rows[1]?.reward ?? '';
    vm.ach1Done = rows[1]?.done ?? false; vm.ach1Border = rows[1]?.border ?? STOP_CARD_BORDER; vm.ach1Dim = rows[1]?.dim ?? STOP_DIM_OFF; vm.ach1Fade = rows[1]?.fade ?? 1;
    vm.ach1Icon = rows[1]?.icon ?? null; vm.ach1HasIcon = vm.ach1Icon !== null; vm.ach1NoIcon = vm.ach1Icon === null;
    vm.ach2Show = rows[2] !== undefined; vm.ach2Name = rows[2]?.name ?? ''; vm.ach2Desc = rows[2]?.desc ?? ''; vm.ach2Reward = rows[2]?.reward ?? '';
    vm.ach2Done = rows[2]?.done ?? false; vm.ach2Border = rows[2]?.border ?? STOP_CARD_BORDER; vm.ach2Dim = rows[2]?.dim ?? STOP_DIM_OFF; vm.ach2Fade = rows[2]?.fade ?? 1;
    vm.ach2Icon = rows[2]?.icon ?? null; vm.ach2HasIcon = vm.ach2Icon !== null; vm.ach2NoIcon = vm.ach2Icon === null;
    vm.ach3Show = rows[3] !== undefined; vm.ach3Name = rows[3]?.name ?? ''; vm.ach3Desc = rows[3]?.desc ?? ''; vm.ach3Reward = rows[3]?.reward ?? '';
    vm.ach3Done = rows[3]?.done ?? false; vm.ach3Border = rows[3]?.border ?? STOP_CARD_BORDER; vm.ach3Dim = rows[3]?.dim ?? STOP_DIM_OFF; vm.ach3Fade = rows[3]?.fade ?? 1;
    vm.ach3Icon = rows[3]?.icon ?? null; vm.ach3HasIcon = vm.ach3Icon !== null; vm.ach3NoIcon = vm.ach3Icon === null;
    vm.ach4Show = rows[4] !== undefined; vm.ach4Name = rows[4]?.name ?? ''; vm.ach4Desc = rows[4]?.desc ?? ''; vm.ach4Reward = rows[4]?.reward ?? '';
    vm.ach4Done = rows[4]?.done ?? false; vm.ach4Border = rows[4]?.border ?? STOP_CARD_BORDER; vm.ach4Dim = rows[4]?.dim ?? STOP_DIM_OFF; vm.ach4Fade = rows[4]?.fade ?? 1;
    vm.ach4Icon = rows[4]?.icon ?? null; vm.ach4HasIcon = vm.ach4Icon !== null; vm.ach4NoIcon = vm.ach4Icon === null;
    vm.ach5Show = rows[5] !== undefined; vm.ach5Name = rows[5]?.name ?? ''; vm.ach5Desc = rows[5]?.desc ?? ''; vm.ach5Reward = rows[5]?.reward ?? '';
    vm.ach5Done = rows[5]?.done ?? false; vm.ach5Border = rows[5]?.border ?? STOP_CARD_BORDER; vm.ach5Dim = rows[5]?.dim ?? STOP_DIM_OFF; vm.ach5Fade = rows[5]?.fade ?? 1;
    vm.ach5Icon = rows[5]?.icon ?? null; vm.ach5HasIcon = vm.ach5Icon !== null; vm.ach5NoIcon = vm.ach5Icon === null;
    vm.ach6Show = rows[6] !== undefined; vm.ach6Name = rows[6]?.name ?? ''; vm.ach6Desc = rows[6]?.desc ?? ''; vm.ach6Reward = rows[6]?.reward ?? '';
    vm.ach6Done = rows[6]?.done ?? false; vm.ach6Border = rows[6]?.border ?? STOP_CARD_BORDER; vm.ach6Dim = rows[6]?.dim ?? STOP_DIM_OFF; vm.ach6Fade = rows[6]?.fade ?? 1;
    vm.ach6Icon = rows[6]?.icon ?? null; vm.ach6HasIcon = vm.ach6Icon !== null; vm.ach6NoIcon = vm.ach6Icon === null;
    vm.ach7Show = rows[7] !== undefined; vm.ach7Name = rows[7]?.name ?? ''; vm.ach7Desc = rows[7]?.desc ?? ''; vm.ach7Reward = rows[7]?.reward ?? '';
    vm.ach7Done = rows[7]?.done ?? false; vm.ach7Border = rows[7]?.border ?? STOP_CARD_BORDER; vm.ach7Dim = rows[7]?.dim ?? STOP_DIM_OFF; vm.ach7Fade = rows[7]?.fade ?? 1;
    vm.ach7Icon = rows[7]?.icon ?? null; vm.ach7HasIcon = vm.ach7Icon !== null; vm.ach7NoIcon = vm.ach7Icon === null;
    vm.ach8Show = rows[8] !== undefined; vm.ach8Name = rows[8]?.name ?? ''; vm.ach8Desc = rows[8]?.desc ?? ''; vm.ach8Reward = rows[8]?.reward ?? '';
    vm.ach8Done = rows[8]?.done ?? false; vm.ach8Border = rows[8]?.border ?? STOP_CARD_BORDER; vm.ach8Dim = rows[8]?.dim ?? STOP_DIM_OFF; vm.ach8Fade = rows[8]?.fade ?? 1;
    vm.ach8Icon = rows[8]?.icon ?? null; vm.ach8HasIcon = vm.ach8Icon !== null; vm.ach8NoIcon = vm.ach8Icon === null;
    vm.ach9Show = rows[9] !== undefined; vm.ach9Name = rows[9]?.name ?? ''; vm.ach9Desc = rows[9]?.desc ?? ''; vm.ach9Reward = rows[9]?.reward ?? '';
    vm.ach9Done = rows[9]?.done ?? false; vm.ach9Border = rows[9]?.border ?? STOP_CARD_BORDER; vm.ach9Dim = rows[9]?.dim ?? STOP_DIM_OFF; vm.ach9Fade = rows[9]?.fade ?? 1;
    vm.ach9Icon = rows[9]?.icon ?? null; vm.ach9HasIcon = vm.ach9Icon !== null; vm.ach9NoIcon = vm.ach9Icon === null;
    vm.ach10Show = rows[10] !== undefined; vm.ach10Name = rows[10]?.name ?? ''; vm.ach10Desc = rows[10]?.desc ?? ''; vm.ach10Reward = rows[10]?.reward ?? '';
    vm.ach10Done = rows[10]?.done ?? false; vm.ach10Border = rows[10]?.border ?? STOP_CARD_BORDER; vm.ach10Dim = rows[10]?.dim ?? STOP_DIM_OFF; vm.ach10Fade = rows[10]?.fade ?? 1;
    vm.ach10Icon = rows[10]?.icon ?? null; vm.ach10HasIcon = vm.ach10Icon !== null; vm.ach10NoIcon = vm.ach10Icon === null;
    vm.ach11Show = rows[11] !== undefined; vm.ach11Name = rows[11]?.name ?? ''; vm.ach11Desc = rows[11]?.desc ?? ''; vm.ach11Reward = rows[11]?.reward ?? '';
    vm.ach11Done = rows[11]?.done ?? false; vm.ach11Border = rows[11]?.border ?? STOP_CARD_BORDER; vm.ach11Dim = rows[11]?.dim ?? STOP_DIM_OFF; vm.ach11Fade = rows[11]?.fade ?? 1;
    vm.ach11Icon = rows[11]?.icon ?? null; vm.ach11HasIcon = vm.ach11Icon !== null; vm.ach11NoIcon = vm.ach11Icon === null;
    vm.achShow = true;
  }

  /** Fills the Records screen with the person's lifetime totals from the profile. Shows only while recOn. */
  private applyRecords(): void {
    const vm = this.viewModel;
    if (!this.recOn) {
      vm.recShow = false;
      return;
    }
    const p = this.profile;
    const mins = Math.floor((Math.max(0, p.playSecs) % 3600) / 60);
    vm.recGold = `${p.goldEarned}`;
    vm.recTime = `${Math.floor(Math.max(0, p.playSecs) / 3600)}:${mins < 10 ? '0' : ''}${mins}`;
    vm.recWins = `${p.runsWon}`;
    vm.recKos = `${p.knockouts}`;
    vm.recShow = true;
  }

  /** DcMenu -> here: the Achievements icon on the title screen (the profile in hand is the current one, as for the store). */
  @subscribe(DcOpenAchievementsEvent, {execution: ExecuteOn.Everywhere})
  onOpenAchievements(): void {
    if (this.customUi === null) return;
    try {
      if (this.match !== null) {
        EventService.sendLocally(DcShowMenuEvent, {});
        return;
      }
      this.achOn = true;
      this.achPage = 0;
      this.viewModel.hudOpacity = 1;
      this.applyAchievements();
      this.customUi.isVisible = true;
      console.log(`[DcAchievements] open earned=${this.viewModel.achCount}`);
    } catch (e) {
      console.log(`[DcAchievements] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** DcMenu -> here: the Records icon on the title screen. */
  @subscribe(DcOpenRecordsEvent, {execution: ExecuteOn.Everywhere})
  onOpenRecords(): void {
    if (this.customUi === null) return;
    try {
      if (this.match !== null) {
        EventService.sendLocally(DcShowMenuEvent, {});
        return;
      }
      this.recOn = true;
      this.viewModel.hudOpacity = 1;
      this.applyRecords();
      this.customUi.isVisible = true;
      console.log('[DcRecords] open');
    } catch (e) {
      console.log(`[DcRecords] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private tapAchBack(): void {
    if (!this.achOn) return;
    this.achOn = false;
    this.viewModel.achShow = false;
    if (this.customUi !== null) this.customUi.isVisible = false;
    EventService.sendLocally(DcShowMenuEvent, {});
  }

  private tapAchMore(): void {
    if (!this.achOn) return;
    this.achPage = (this.achPage + 1) % Math.max(1, Math.ceil(ACHIEVEMENT_ORDER.length / ACH_ROWS));
    this.applyAchievements();
  }

  private tapRecBack(): void {
    if (!this.recOn) return;
    this.recOn = false;
    this.viewModel.recShow = false;
    if (this.customUi !== null) this.customUi.isVisible = false;
    EventService.sendLocally(DcShowMenuEvent, {});
  }

  /** Back: closes the store and shows the title screen again. */
  private tapStoreBack(): void {
    if (!this.storeOn) return;
    this.storeOn = false;
    this.viewModel.storeShow = false;
    if (this.customUi !== null) this.customUi.isVisible = false;
    EventService.sendLocally(DcShowMenuEvent, {});
  }

  /** A Gem Store tab tapped: shows that tab's rows (the balance, title and Back stay). */
  private tapStoreTab(tab: number): void {
    if (!this.storeOn) return;
    this.storeTab = tab;
    this.applyStore();
  }

  /** Taps store row i of the shown tab: buys an affordable upgrade or avatar (a bought avatar is equipped), or equips an owned avatar. An owned upgrade, the equipped avatar, a locked, Coming soon or too-dear row changes nothing. Saved at once. */
  private tapStoreBuy(i: number): void {
    if (!this.storeOn) return;
    const e = storeTabEntries(this.storeTab)[i];
    if (e === undefined || e.soon === true || (e.skin && !MINIATURES_FOR_SALE)) return;
    const p = this.profile;
    let next: Profile | null = null;
    let spent = 0;
    if (!e.skin) {
      next = profileBuyItem(p, e.id);
      spent = next === null ? 0 : p.gems - next.gems;
    } else {
      next = profileBuyPawnSkin(p, e.id); // null for a locked, too-dear or already equipped avatar
      spent = next === null ? 0 : p.gems - next.gems;
    }
    if (next === null) return;
    this.profile = next;
    this.sessionEconomy = true;
    this.syncPendingRun(spent, e.skin ? null : e.id, e.skin ? e.id : null);
    console.log(`[DcStore] ${spent > 0 ? 'buy' : 'equip'} id=${e.id} gems=${next.gems}`);
    this.writeSave(this.pendingRun, this.pendingMatch);
    this.applyStore();
  }

  /** A saved run waiting on the title screen carries its own gems, items and skin, which would overwrite the store's changes when it ends: apply the same change to it. */
  private syncPendingRun(spent: number, itemId: string | null, skinId: string | null): void {
    const r = this.pendingRun;
    if (r === null) return;
    r.gems = Math.max(0, r.gems - spent);
    if (itemId !== null) r.ownedItemIds = mergeItemIds(r.ownedItemIds, this.profile.ownedItemIds);
    if (skinId !== null && !r.ownedPawnSkinIds.includes(skinId)) r.ownedPawnSkinIds = [...r.ownedPawnSkinIds, skinId];
    if (skinId !== null) r.pawnSkinId = skinId;
  }

  /** Fills the stop screen fields (shop / power-up) from the run state; while it is up the match-end panel, popups, coach and chooser are hidden. */
  private applyStop(): void {
    const vm = this.viewModel;
    const run = this.run;
    if (!this.stopOn || run === null) {
      vm.stopShow = false;
      return;
    }
    try {
      const offer = stopOffers(run);
      const hdr = stopHeader(run);
      vm.stopTitle = 'The Goblin Market';
      vm.stopSub = 'Spend your Favors before the next board.';
      vm.stopBannerShow = true;
      vm.stopShiftY = 0;
      vm.stopGold = `${hdr.gold}`;
      vm.stopFavors = `Favors ${hdr.favors}`;
      vm.stopFavorsIcon = dcTexture('favors_icon');
      vm.stopGems = `${hdr.gems}`;
      const cards: Array<{show: boolean; name: string; desc: string; price: string; priceImg: Maybe<TextureAsset>; plate: Maybe<TextureAsset>; dim: string; picked: boolean}> = [];
      for (let i = 0; i < 4; i++) {
        const e = offer.entries[i];
        if (e === undefined) {
          cards.push({show: false, name: '', desc: '', price: '', priceImg: null, plate: dcTexture('uia_card_plate'), dim: STOP_DIM_OFF, picked: false});
          continue;
        }
        const picked = this.stopPicked === e.id;
        const priced = !e.owned && e.price > 0;
        const price = e.owned ? 'Owned' : e.price <= 0 ? 'Free' : e.currency === 'favors' ? `${e.price} Favors` : `${e.price}`;
        const priceImg = priced ? (e.currency === 'favors' ? (dcTexture('favors_icon') ?? dcTexture('runmap_ui_coin')) : dcTexture('icon_gem')) : null;
        cards.push({
          show: true,
          name: plain(e.name),
          desc: plain(e.description),
          price,
          priceImg,
          plate: picked ? dcTexture('uia_card_plate_sel') : dcTexture('uia_card_plate'),
          dim: picked || stopEntrySelectable(e) ? STOP_DIM_OFF : STOP_DIM_ON,
          picked,
        });
      }
      vm.stop0Show = cards[0]!.show; vm.stop0Name = cards[0]!.name; vm.stop0Desc = cards[0]!.desc; vm.stop0Price = cards[0]!.price; vm.stop0PriceImg = cards[0]!.priceImg;
      vm.stop0Plate = cards[0]!.plate; vm.stop0Dim = cards[0]!.dim; vm.stop0Picked = cards[0]!.picked;
      vm.stop1Show = cards[1]!.show; vm.stop1Name = cards[1]!.name; vm.stop1Desc = cards[1]!.desc; vm.stop1Price = cards[1]!.price; vm.stop1PriceImg = cards[1]!.priceImg;
      vm.stop1Plate = cards[1]!.plate; vm.stop1Dim = cards[1]!.dim; vm.stop1Picked = cards[1]!.picked;
      vm.stop2Show = cards[2]!.show; vm.stop2Name = cards[2]!.name; vm.stop2Desc = cards[2]!.desc; vm.stop2Price = cards[2]!.price; vm.stop2PriceImg = cards[2]!.priceImg;
      vm.stop2Plate = cards[2]!.plate; vm.stop2Dim = cards[2]!.dim; vm.stop2Picked = cards[2]!.picked;
      vm.stop3Show = cards[3]!.show; vm.stop3Name = cards[3]!.name; vm.stop3Desc = cards[3]!.desc; vm.stop3Price = cards[3]!.price; vm.stop3PriceImg = cards[3]!.priceImg;
      vm.stop3Plate = cards[3]!.plate; vm.stop3Dim = cards[3]!.dim; vm.stop3Picked = cards[3]!.picked;
      const picked = this.stopPickedEntry(offer);
      const canGo = picked !== null && stopEntrySelectable(picked);
      vm.stopPrimaryText = 'Buy';
      vm.stopPrimaryDim = canGo ? STOP_DIM_OFF : STOP_DIM_ON;
      vm.stopSecondaryText = 'Leave';
      vm.stopShow = true;
      vm.showEnd = false;
      vm.chShow = false;
      this.chartKey = '';
      vm.showPopup = false;
      vm.coachShow = false;
      vm.lessonShow = false;
      setLessonCard(vm, false, null);
      vm.cardShow = false;
      vm.showChooser = false;
      vm.showSiegePick = false;
    } catch (e) {
      console.log(`[DcRun] ERROR ${e instanceof Error ? e.message : String(e)}`);
      this.stopOn = false;
      this.stopPicked = null;
      this.stopScreensOk = false;
      vm.stopShow = false;
    }
  }

  private stopPickedEntry(offer: StopOffer): OfferEntry | null {
    const id = this.stopPicked;
    if (id === null) return null;
    return offer.entries.find((e) => e.id === id) ?? null;
  }

  /** Shows the stop screen for the run's current stop. */
  private openStop(kind: 'shop'): void {
    const run = this.run;
    if (run === null) throw new Error('openStop: no run');
    const offer = stopOffers(run);
    this.stopOn = true;
    this.stopPicked = null;
    console.log(`[DcRun] stop show kind=${kind} entries=${offer.entries.map((e) => e.id).join(',')}`);
    this.render();
  }

  private tapStopCard(i: number): void {
    const run = this.run;
    if (!this.stopOn || run === null) return;
    try {
      const offer = stopOffers(run);
      const e = offer.entries[i];
      if (e === undefined || !stopEntrySelectable(e)) return;
      this.stopPicked = e.id;
      console.log(`[DcRun] stop pick id=${e.id}`);
      this.render();
    } catch (err) {
      this.stopFail(err);
    }
  }

  private tapStopPrimary(): void {
    const run = this.run;
    if (!this.stopOn || run === null) return;
    try {
      const offer = stopOffers(run);
      const e = this.stopPickedEntry(offer);
      if (e === null || !stopEntrySelectable(e)) return;
      const next = e.kind === 'purse' ? buyCoinPurse(run) : buyPowerUp(run, e.id);
      if (e.kind === 'purse') this.profile = profileAddMatchStats(this.profile, {goldEarned: COIN_PURSE.gold});
      this.run = next;
      this.sessionEconomy = true;
      this.saveRun();
      this.stopPicked = null;
      dcFeedback(e.kind === 'powerup' ? 'powerUp' : 'marketBuy');
      console.log(`[DcRun] stop buy id=${e.id} favors=${next.favors} gems=${next.gems}`);
      this.render();
    } catch (err) {
      this.stopFail(err);
    }
  }

  private tapStopSecondary(): void {
    if (!this.stopOn || this.run === null) return;
    this.stopLeave();
  }

  /** Leaves the stop the run is at and continues to the next board (or the next stop screen). */
  private stopLeave(): void {
    try {
      const run = this.run;
      if (run === null) return;
      console.log('[DcRun] stop leave');
      this.run = leaveStop(run);
      this.saveRun();
      this.stopOn = false;
      this.stopPicked = null;
      this.viewModel.stopShow = false;
      if (this.openMap()) return;
      this.runContinue(true);
    } catch (err) {
      this.stopFail(err);
    }
  }

  /** Any stop screen error: hide the panel, stop using screens, and carry on to the next board with the old auto-pass. */
  private stopFail(err: unknown): void {
    console.log(`[DcRun] ERROR ${err instanceof Error ? err.message : String(err)}`);
    this.stopOn = false;
    this.stopPicked = null;
    this.stopScreensOk = false;
    this.viewModel.stopShow = false;
    try {
      this.runContinue(false);
    } catch (err2) {
      console.log(`[DcRun] ERROR ${err2 instanceof Error ? err2.message : String(err2)}`);
      this.run = null;
      this.runCanAdvance = false;
      this.startMatch(this.players, this.variant);
    }
  }

  /**
   * Fills the painted run map from the run state; while the map is up the match-end panel, stop panel, popups, coach and chooser are hidden.
   * Slot i (MAP_SLOT_IDS[i]) shows the map's node with that id at MAP_POS[mapId][id]. Node states: cleared = on the visited path (dimmed icon, check),
   * reachable = one of the choices now (bright icon, ring, tappable; the picked one also gets the selection ring), locked ahead = can still be
   * reached from a choice (dimmed icon, padlock), passed by = everything else (dimmed icon, no mark). The pawn stands on the last cleared node.
   */
  private applyMap(): void {
    const vm = this.viewModel;
    const run = this.run;
    if (!this.mapOn || run === null) {
      vm.mapShow = false;
      return;
    }
    try {
      const nx = runNext(run);
      if (nx.kind !== 'choose') throw new Error('map: no choice is pending');
      const options = nx.options;
      if (options.length < 1) throw new Error('map: no choices');
      const map = runMap(run);
      const pos = MAP_POS[run.mapId];
      if (pos === undefined) throw new Error(`map: no positions for ${run.mapId}`);
      if (this.mapPick !== null && !options.some((o) => o.id === this.mapPick)) this.mapPick = null;
      const picked = this.mapPick;
      const reach = new Set(options.map((o) => o.id));
      const ahead = new Set<string>();
      const stack = options.map((o) => o.id);
      while (stack.length > 0) {
        const cur = stack.pop();
        if (cur === undefined) continue;
        const n = map.nodes.find((m) => m.id === cur);
        if (n === undefined) continue;
        for (const l of n.links) {
          if (!ahead.has(l)) {
            ahead.add(l);
            stack.push(l);
          }
        }
      }
      const views: MapNodeView[] = [];
      MAP_SLOT_IDS.forEach((id, slot) => {
        const node = map.nodes.find((n) => n.id === id);
        const at = pos[id];
        if (node === undefined || at === undefined) throw new Error(`map: node ${id} has no place`);
        const boss = slot === MAP_BOSS_SLOT;
        const done = run.visited.includes(id);
        const open = !done && reach.has(id);
        const lock = !done && !open && ahead.has(id);
        const blocked = !done && !open && !lock;
        const pawn = (k: number): Maybe<TextureAsset> => {
          const r = node.rivals[k];
          return r === undefined ? null : dcTexture(`runmap_ui_pawn_${r.skill}`);
        };
        views.push({
          x: at[0] - (boss ? MAP_BOSS_DX : MAP_NODE_DX),
          y: at[1] - (boss ? MAP_BOSS_DY : MAP_NODE_DY),
          icon: dcTexture(`runmap_icon_${node.icon}${open ? '' : '_dim'}`),
          tap: open,
          sel: open && picked === id,
          dim: !open,
          done,
          lock,
          r1: node.rivals.length === 1,
          r2: node.rivals.length === 2,
          r3: node.rivals.length >= 3,
          c2: node.rewardTier >= 2,
          c3: node.rewardTier >= 3,
          blocked,
          pawns: [pawn(0), pawn(1), pawn(2)],
        });
      });
      setMapNodes(vm, views);
      const here = pos[run.visited[run.visited.length - 1] ?? ''];
      if (here === undefined) throw new Error('map: the cleared node has no place');
      vm.mapPawnX = Math.max(8, here[0] + MAP_PAWN_DX);
      vm.mapPawnY = here[1] + MAP_PAWN_DY;
      vm.mapBg = dcTexture(`runmap_bg_${run.mapId}`);
      vm.mapTrails = dcTexture(`runmap_trails_${run.mapId}`);
      vm.mapUiPlaque = dcTexture('runmap_ui_plaque');
      vm.mapUiPawnWeak = dcTexture('runmap_ui_pawn_weak');
      vm.mapUiPawnAverage = dcTexture('runmap_ui_pawn_average');
      vm.mapUiPawnSharp = dcTexture('runmap_ui_pawn_sharp');
      vm.mapUiCoin = dcTexture('runmap_ui_coin');
      vm.mapUiFavorsIcon = dcTexture('favors_icon');
      vm.mapUiBadgeLock = dcTexture('runmap_ui_badge_lock');
      vm.mapUiBadgeCheck = dcTexture('runmap_ui_badge_check');
      vm.mapUiBadgeBlocked = dcTexture('runmap_ui_badge_blocked');
      vm.mapUiMarker = dcTexture('runmap_ui_marker');
      vm.mapUiHeader = dcTexture('runmap_ui_header');
      vm.mapUiGoldstack = dcTexture('runmap_ui_goldstack');
      vm.mapUiPanel = dcTexture('runmap_ui_panel');
      vm.mapBoard = `Board ${Math.min(runBoardTotal(run), run.boardIndex + 1)} of ${runBoardTotal(run)}`;
      vm.mapGold = `${run.gold}`;
      vm.mapFavors = `Favors ${run.favors}`;
      vm.mapGems = `${run.gems}`;
      const chosen = options.find((o) => o.id === picked);
      vm.mapLegendShow = chosen === undefined;
      vm.mapSelShow = chosen !== undefined;
      vm.mapSelName = '';
      vm.mapSelRule = '';
      vm.mapSelGold = '';
      vm.mapGrpWeak = false;
      vm.mapGrpAverage = false;
      vm.mapGrpSharp = false;
      if (chosen !== undefined) {
        // Selected dungeon spelled out with icons: name, rivals grouped by skill ("2 weak"), "+N gold"; the boss also shows its rule.
        const cnt = (skill: string): number => chosen.rivals.filter((x) => x.skill === skill).length;
        vm.mapSelName = branchNodeName(chosen);
        vm.mapGrpWeak = cnt('weak') > 0;
        vm.mapGrpWeakTxt = `${cnt('weak')} weak`;
        vm.mapGrpAverage = cnt('average') > 0;
        vm.mapGrpAverageTxt = `${cnt('average')} average`;
        vm.mapGrpSharp = cnt('sharp') > 0;
        vm.mapGrpSharpTxt = `${cnt('sharp')} sharp`;
        vm.mapSelGold = `+${branchDifficulty(chosen.rivals)} Favors`;
        const rule = chosen.boss ? BOSS_RESTRICTIONS.find((r) => r.id === bossRestrictionIdsFor(run.seed)[0]) : undefined;
        if (rule !== undefined) vm.mapSelRule = `${bossNameFor(run.mapId)}: ${bossPowerText(run.mapId)} Rule: ${plain(rule.name)}`;
      }
      vm.mapPrimaryText = 'Enter dungeon';
      vm.mapUiButton = dcTexture(chosen !== undefined ? 'runmap_ui_button' : 'runmap_ui_button_off');
      vm.mapPrimaryBg = chosen !== undefined ? STOP_PRIMARY_ON : STOP_PRIMARY_OFF;
      vm.mapPrimaryDim = chosen !== undefined ? STOP_DIM_OFF : STOP_DIM_ON;
      vm.mapPlateImg = dcTexture(chosen !== undefined ? 'uia_plate_gold_wide' : 'uia_plate_wide');
      vm.mapPrimaryOn = chosen !== undefined;
      vm.mapPrimaryOffShow = chosen === undefined;
      vm.mapShow = true;
      vm.stopShow = false;
      vm.showEnd = false;
      vm.chShow = false;
      this.chartKey = '';
      vm.showPopup = false;
      vm.coachShow = false;
      vm.lessonShow = false;
      setLessonCard(vm, false, null);
      vm.cardShow = false;
      vm.showChooser = false;
      vm.showSiegePick = false;
    } catch (e) {
      console.log(`[DcRun] ERROR ${e instanceof Error ? e.message : String(e)}`);
      this.mapOn = false;
      this.mapPick = null;
      this.mapScreensOk = false;
      vm.mapShow = false;
    }
  }

  /** Shows the run map for the run's current position. Returns false (map switched off, nothing shown) when it cannot be drawn. */
  private openMap(): boolean {
    const run = this.run;
    if (run === null || !MAP_SCREEN_ENABLED || !this.mapScreensOk) return false;
    this.mapOn = true;
    this.mapPick = null;
    this.stopOn = false;
    this.stopPicked = null;
    this.viewModel.stopShow = false;
    try {
      const nx = runNext(run);
      console.log(`[DcRun] map show next=${nx.kind} board=${run.boardIndex} choices=${nx.kind === 'choose' ? nx.options.map((o) => o.id).join(',') : ''}`);
      this.render();
    } catch (err) {
      console.log(`[DcRun] ERROR ${err instanceof Error ? err.message : String(err)}`);
      this.hideMap();
      this.mapScreensOk = false;
    }
    if (this.mapOn) dcFeedback('mapOpen');
    return this.mapOn;
  }

  private hideMap(): void {
    this.mapOn = false;
    this.mapPick = null;
    this.viewModel.mapShow = false;
  }

  /** Taps on the primary button: enters the picked node (a choice needs a pick first). */
  private tapMapPrimary(): void {
    const run = this.run;
    if (!this.mapOn || run === null) return;
    try {
      const nx = runNext(run);
      if (nx.kind !== 'choose') throw new Error('map: no choice is pending');
      const pick = this.mapPick;
      const node = pick === null ? undefined : nx.options.find((o) => o.id === pick);
      if (node === undefined) return;
      this.run = chooseNode(run, node.id);
      console.log(`[DcRun] map go node=${node.id}`);
      this.hideMap();
      this.runContinue(true);
    } catch (err) {
      this.mapFail(err);
    }
  }

  /** Taps on a node slot (slot = index in MAP_SLOT_IDS): a reachable node becomes the pick; any other node does nothing (its button is hidden anyway). */
  private tapMapNode(slot: number): void {
    const run = this.run;
    if (!this.mapOn || run === null) return;
    try {
      const nx = runNext(run);
      if (nx.kind !== 'choose') return;
      const id = MAP_SLOT_IDS[slot];
      const node = id === undefined ? undefined : nx.options.find((o) => o.id === id);
      if (node === undefined) return;
      this.mapPick = node.id;
      console.log(`[DcRun] select node=${node.id}`);
      this.render();
    } catch (err) {
      this.mapFail(err);
    }
  }

  /** Any map error: hide the map, turn it off for the session, and carry on exactly as without it. */
  private mapFail(err: unknown): void {
    console.log(`[DcRun] ERROR ${err instanceof Error ? err.message : String(err)}`);
    this.hideMap();
    this.mapScreensOk = false;
    try {
      if (this.run !== null && !this.stopOn) this.runContinue(STOP_SCREENS_ENABLED && this.stopScreensOk);
    } catch (err2) {
      console.log(`[DcRun] ERROR ${err2 instanceof Error ? err2.message : String(err2)}`);
      this.run = null;
      this.runCanAdvance = false;
      this.startMatch(this.players, this.variant);
    }
  }

  /**
   * Sets the zoom target. Board-layer transform: p -> s * p + (x, y) for a point p in DcHudRoot design px. Zoomed: s = ZOOM_SCALE and
   * (x, y) put the focus card's centre at the centre of the board rectangle, clamped so the scaled board rectangle still covers the
   * unscaled one (no empty band): x in [(BOARD_X + BOARD_W) * (1 - s), BOARD_X * (1 - s)], likewise for y. Focus = the card the local pawn
   * stands on (the first space, bottom-left, when it is not on the board yet). Otherwise s = 1, t = 0.
   */
  private aimCamera(view: MatchView, humanSeat: Seat, zoomIn: boolean): void {
    this.zoomAuto = zoomIn;
    const man = this.manualZoom;
    if (man !== null) {
      if (man.auto !== zoomIn) {
        this.manualZoom = null; // the automatic decision changed: resume automatic behaviour
      } else {
        this.zoomTarget = man.pose !== null ? {...man.pose} : {...this.overview};
        return;
      }
    }
    if (!ZOOM_ENABLED || !zoomIn) {
      if (this.match !== null && landSwing.amp > SNAP_DONE_AMP) {
        this.snapHold = true; // keep the close-up until the swing has snapped back; easeCamera then zooms out
        return;
      }
      this.snapHold = false;
      this.zoomTarget = {...this.overview};
      if (this.zoomLogged) {
        this.zoomLogged = false;
        console.log('[DcHud] zoom out');
      }
      return;
    }
    const here = view.spaces.find((sp) => sp.pawns.some((p) => p.seat === humanSeat));
    const cell = slotCell(spaceToSlot(view.spaces.length, here !== undefined ? here.index : 0)); // not on the board yet: the first space
    const cx = (cell.left ? CARD_X_LEFT : CARD_X_RIGHT) + CARD_W / 2;
    const cy = ROW0_Y + cell.row * ROW_PITCH + CARD_H / 2;
    const pose = this.focusPose(BOARD_X + cx, BOARD_Y + cy); // focus card centre in design px
    this.zoomTarget = pose;
    if (!this.zoomLogged) {
      this.zoomLogged = true;
      console.log(`[DcHud] zoom in space=${here !== undefined ? here.index : 0} s=${pose.s.toFixed(2)} tx=${pose.x.toFixed(1)} ty=${pose.y.toFixed(1)}`);
    }
  }

  /** Fills the landing placard from the tile the local pawn stands on: title, owner, standing bid and gold cost. */
  private writePlacard(view: MatchView, humanSeat: Seat): void {
    const vm = this.viewModel;
    const sp = view.spaces.find((x) => x.pawns.some((p) => p.seat === humanSeat));
    if (sp === undefined) return;
    const title = sp.name;
    const owner = sp.ownerName !== null ? `Owner: ${sp.ownerName}` : 'Owner: none';
    let bid = 'Bid: none';
    if (sp.bribe !== null) {
      const by = view.seats.find((x) => x.seat === sp.bribe!.seat);
      bid = `Bid: ${sp.bribe.amount}g${by !== undefined ? ` (${by.name})` : ''}`;
    }
    const cost = sp.priceText !== null ? plain(sp.priceText).replace(/^Cost\s*/i, '') : sp.tollText !== null ? plain(sp.tollText) : sp.sideText !== null ? plain(sp.sideText) : '-';
    const gold = sp.priceText !== null ? `Cost: ${cost}` : `Gold: ${cost}`;
    if (title !== vm.placardTitle) vm.placardTitle = title;
    if (owner !== vm.placardOwner) vm.placardOwner = owner;
    if (bid !== vm.placardBid) vm.placardBid = bid;
    if (gold !== vm.placardGold) vm.placardGold = gold;
  }

  /** Zoomed pose (s = ZOOM_SCALE) centring the design-px point (px, py) on the board rectangle, clamped so no empty band shows. */
  private focusPose(px: number, py: number): {s: number; x: number; y: number} {
    const s = ZOOM_SCALE;
    const x = Math.min(BOARD_X * (1 - s), Math.max((BOARD_X + BOARD_W) * (1 - s), BOARD_X + BOARD_W / 2 - px * s));
    const y = Math.min(BOARD_Y * (1 - s), Math.max((BOARD_Y + BOARD_H) * (1 - s), BOARD_Y + BOARD_H / 2 - py * s));
    return {s, x, y};
  }

  /** A tap on tap zone n (row * 2 + column). Two within DOUBLE_TAP_S toggle a manual zoom; a single tap only records the time. Never touches game state. */
  private tapZone(n: number): void {
    const vm = this.viewModel;
    if (!ZOOM_ENABLED || this.match === null || this.introActive || vm.hudOpacity < 1 || vm.showEnd || vm.runEndShow) return;
    const now = this.tapClock;
    if (now - this.lastZoneTap > DOUBLE_TAP_S) {
      this.lastZoneTap = now;
      return;
    }
    this.lastZoneTap = -Infinity; // the pair is consumed
    if (this.zoomTarget.s > this.overview.s + 1e-6) {
      this.manualZoom = {pose: null, auto: this.zoomAuto};
      this.zoomTarget = {...this.overview};
      this.zoomLogged = false;
      console.log('[DcHud] manual zoom out');
    } else {
      const col = n % 2;
      const row = Math.floor(n / 2);
      const pose = this.focusPose(BOARD_X + BOARD_W * (0.25 + 0.5 * col), BOARD_Y + (BOARD_H * (row + 0.5)) / 5);
      this.manualZoom = {pose, auto: this.zoomAuto};
      this.zoomTarget = {...pose};
      this.zoomLogged = true;
      console.log(`[DcHud] manual zoom in zone=${n}`);
    }
  }

  /** Moves the bound zoom values along one smoothstep progress k (0..1 over ZOOM_DURATION) from the pose where the target last changed
   *  to the current target, so s, x and y arrive together and the last frame is exactly the target. Tells BoardCamera on every change. */
  private easeCamera(dt: number): void {
    const vm = this.viewModel;
    if (this.match === null) this.zoomTarget = {...this.overview}; // menu showing: relax to the overview
    const t = this.zoomTarget;
    const g = this.zoomGoal;
    if (t.s !== g.s || t.x !== g.x || t.y !== g.y) {
      this.zoomGoal = {s: t.s, x: t.x, y: t.y};
      this.zoomFrom = {s: vm.zoomS, x: vm.zoomX, y: vm.zoomY};
      this.zoomK = 0;
      this.zoomDur = this.anim !== null && this.match !== null && this.animSeat() === this.match.humanSeat ? Math.max(MOVE_ZOOM_MIN, this.anim.step) : ZOOM_DURATION;
      this.dbgFrames = 0;
      this.dbgSum = 0;
      this.dbgMax = 0;
    }
    let s = t.s;
    let x = t.x;
    let y = t.y;
    if (this.zoomK < 1) {
      if (ZOOM_DEBUG) {
        this.dbgFrames++;
        this.dbgSum += dt;
        if (dt > this.dbgMax) this.dbgMax = dt;
      }
      // One tick advances at most 1/8 of the move, so a long first tick (after an AI step or popup) cannot finish the ease at once.
      this.zoomK = Math.min(1, this.zoomK + Math.min(dt / this.zoomDur, 0.125));
      if (this.zoomK >= 1 && ZOOM_DEBUG) {
        console.log(`[DcHud] zoom done frames=${this.dbgFrames} maxDt=${this.dbgMax.toFixed(4)} dur=${this.dbgSum.toFixed(3)}`);
      }
      if (this.zoomK < 1) {
        const k = this.zoomK;
        const e = this.zoomDur < ZOOM_DURATION ? k : k * k * (3 - 2 * k); // per-hop follow retarget: linear, so hops chain without stopping
        const f = this.zoomFrom;
        s = f.s + (t.s - f.s) * e;
        x = f.x + (t.x - f.x) * e;
        y = f.y + (t.y - f.y) * e;
      }
    }
    if (s !== vm.zoomS) vm.zoomS = s;
    // Card art (flat 2D overlay) fades out as the camera zooms in: smoothstep of the zoom progress, exactly 1 at the overview, 0 zoomed in.
    const zp = Math.max(0, Math.min(1, (s - OVERVIEW_S) / (ZOOM_SCALE - OVERVIEW_S)));
    const card = 1 - zp * zp * (3 - 2 * zp);
    if (card !== vm.cardOpacity && (Math.abs(card - vm.cardOpacity) >= 0.01 || card === 0 || card === 1)) vm.cardOpacity = card;
    if (x !== vm.zoomX) vm.zoomX = x;
    if (y !== vm.zoomY) vm.zoomY = y;
    // Mask on whenever the pose or its target is not the identity (always, with the overview pose): no toggle on the settle frame.
    const mask = t.s !== 1 || t.x !== 0 || t.y !== 0 || s !== 1 || x !== 0 || y !== 0;
    if (mask !== vm.zoomMask) vm.zoomMask = mask;
    // Tilt progress runs from the ACTUAL overview scale of this board (shorter boards fit larger) to the close-up scale; snapped so rest is exactly 0 or 1.
    const span = ZOOM_SCALE - this.overview.s;
    let tilt = span > 1e-6 ? (s - this.overview.s) / span : 0;
    if (!Number.isFinite(tilt) || tilt < 0.001) tilt = 0;
    else if (tilt > 0.999) tilt = 1;
    const nameOp = Math.round((1 + (CLOSEUP_NAME_OPACITY - 1) * tilt) * 100) / 100;
    if (nameOp !== vm.tileNameOpacity) vm.tileNameOpacity = nameOp;
    const pieceOp = Math.round((1 - tilt * tilt * (3 - 2 * tilt)) * 50) / 50;
    if (pieceOp !== vm.pieceOpacity) vm.pieceOpacity = pieceOp;
    this.applyPawnOpacity(); // 2D pawns of seats whose 3D pawn stands follow the same crossfade
    if (this.anim !== null || this.match === null || tilt < 1 || !this.zoomAuto) this.landed = false;
    if (this.snapHold && landSwing.amp <= SNAP_DONE_AMP) {
      this.snapHold = false;
      if (!this.zoomAuto && this.manualZoom === null) this.zoomTarget = {...this.overview}; // snapped back: now zoom out
    }
    if (this.landed !== this.swingSent) {
      this.swingSent = this.landed;
      EventService.sendLocally(DcBoardLandSwingEvent, {active: this.landed});
    }
    // Overlays fade out quickly once the swing starts and stay out until the camera has snapped back; the placard shows only while it swings.
    const fadeK = 1 - Math.exp(-PAN_FADE_K * Math.min(0.1, dt));
    const hideGoal = landSwing.started || landSwing.amp > SNAP_DONE_AMP ? 1 : 0;
    this.panFade += (hideGoal - this.panFade) * fadeK;
    if (Math.abs(hideGoal - this.panFade) < 0.01) this.panFade = hideGoal;
    const plGoal = landSwing.started ? 1 : 0;
    this.placardFade += (plGoal - this.placardFade) * fadeK;
    if (Math.abs(plGoal - this.placardFade) < 0.01) this.placardFade = plGoal;
    const layerOp = Math.round((1 - this.panFade) * 50) / 50;
    if (layerOp !== vm.boardLayerOpacity) vm.boardLayerOpacity = layerOp;
    const plOp = Math.round(this.placardFade * 50) / 50;
    if (plOp !== vm.placardOpacity) vm.placardOpacity = plOp;
    const plShow = plOp > 0;
    if (plShow !== vm.placardShow) vm.placardShow = plShow;
    const shift = Math.round(CLOSEUP_COIN_SHIFT_PX * tilt);
    if (-shift !== vm.coinShiftL) vm.coinShiftL = -shift;
    if (shift !== vm.coinShiftR) vm.coinShiftR = shift;
    const bidIn = Math.round(CLOSEUP_BID_INSET_PX * tilt);
    if (-bidIn !== vm.bidShiftL) vm.bidShiftL = -bidIn;
    if (bidIn !== vm.bidShiftR) vm.bidShiftR = bidIn;
    const lift = -Math.round(CLOSEUP_LABEL_LIFT_PX * tilt);
    if (lift !== vm.labelLiftY) vm.labelLiftY = lift;
    const sent = this.sentZoom;
    if (this.resendTicks > 0 || s !== sent.s || x !== sent.x || y !== sent.y) {
      if (this.resendTicks > 0) this.resendTicks--;
      this.sentZoom = {s, x, y};
      this.writeSlotWarp(s, x, y, tilt);
      this.writeOwnerFill(Math.round(tilt * 20) / 20);
      EventService.sendLocally(DcBoardZoomEvent, {scale: s, tx: x, ty: y, tilt, settled: this.zoomK >= 1});
    }
  }

  /** Sets the close-up progress for the owner fill and rewrites the owned slots tint strings whose alpha changed. */
  private writeOwnerFill(k: number): void {
    if (k === ownerFillK) return;
    ownerFillK = k;
    applyOwnerFill(this.viewModel);
  }

  /** Writes the per-slot overlay corrections (s{N}Wx, Wy, Wdx, Wdy) for the pose (s, x, y) and tilt; identity at tilt 0. */
  private writeSlotWarp(s: number, x: number, y: number, tilt: number): void {
    const vm = this.viewModel as unknown as Record<string, number>;
    const aspect = boardAspect();
    for (let n = 0; n < 2 * SLOT_ROWS; n++) {
      const o = slotLayerOrigin(n);
      const w = slotWarpFor(aspect, s, x, y, tilt, o.left, o.top);
      const set = (key: string, v: number): void => {
        if (vm[key] !== v) vm[key] = v;
      };
      set(`s${n}Wx`, w.sx);
      set(`s${n}Wy`, w.sy);
      set(`s${n}Wdx`, w.dx);
      set(`s${n}Wdy`, w.dy);
      // Text counter-scale: the slot warp stretches X and Y unevenly; scale its text back to one uniform size (their geometric mean).
      const g = Math.sqrt(Math.max(1e-4, w.sx * w.sy));
      set(`s${n}Tx`, Math.round((g / w.sx) * 1000) / 1000);
      set(`s${n}Ty`, Math.round((g / w.sy) * 1000) / 1000);
    }
  }

  /** Coach panel, tutorial card, skip control and every gold highlight; all cleared when no tutorial runs. */
  private renderTutorial(match: Match, chooserShown: boolean, popupShown: boolean, deciding: boolean): void {
    const vm = this.viewModel;
    const tut = this.tut;
    const none: ReadonlySet<string> = new Set<string>();
    this.boardHighlighted = false;
    if (tut === null) {
      vm.coachShow = false;
      vm.lessonShow = false;
      setLessonCard(vm, false, null);
      vm.hintShow = false;
      vm.nextShow = false;
      vm.skipShow = false;
      vm.cardShow = false;
      vm.hlBoard = false;
      vm.hlPopup = false;
      vm.hlStepper = false;
      vm.hlPace = false;
      setSeatHighlights(vm, -1, none);
      setActionHighlights(vm, []);
      setChooserHighlights(vm, []);
      this.applyPickHighlights(() => false);
      setCardButtons(vm, null);
      if (this.lesson !== null) this.renderLesson(popupShown, deciding);
      return;
    }
    const tv = tut.view();
    const awaiting = tut.awaiting();
    if (tv.beatId !== this.lastBeat) {
      this.lastBeat = tv.beatId;
      console.log(`[DcTutorial] beat=${tv.beatId} chapter=${tv.chapter} awaiting=${awaiting}`);
    }
    const card = this.overlayCard !== null ? this.overlayCard : tv.card;
    const cardKey = card !== null ? `${this.overlayCard !== null ? 'overlay' : tv.beatId}|${card.title}` : '';
    if (cardKey !== this.tutCardKey) {
      this.tutCardKey = cardKey;
      if (cardKey !== '') dcFeedback('popupOpen');
    }
    const hl: ReadonlySet<string> = this.overlayCard !== null ? none : new Set<string>(tv.highlights);
    let inAction = hl.has('popup');
    for (const h of hl) if (h.startsWith('action:')) inAction = true;
    const hint = tv.hintText !== null && tv.hintText !== '' ? tv.hintText : tv.notice !== null ? tv.notice : '';

    vm.lessonShow = false;
    setLessonCard(vm, false, null);
    vm.coachShow = card === null && tv.coachText !== '' && this.anim === null; // hidden while a move animates; shows again on arrival
    // Never cover what the step points at: while the person acts (buttons at the bottom) the coach goes to the top, under the
    // seat strip; a 'board' step or the chooser keeps the board in full view with the coach at the bottom.
    this.boardHighlighted = hl.has('board');
    vm.coachY = chooserShown || this.boardHighlighted ? COACH_Y_BOTTOM : deciding || inAction ? COACH_Y_TOP : COACH_Y_BOTTOM;
    vm.coachText = tv.coachText;
    vm.hintText = hint;
    vm.hintShow = hint !== '' && tv.advancedBy !== 'choice';
    vm.nextShow = card === null && awaiting === 'screen' && tv.advancedBy === 'next';
    vm.skipShow = card === null && awaiting !== 'exited';
    vm.cardShow = card !== null;
    vm.cardTitle = card !== null ? card.title : '';
    vm.cardBody = card !== null ? card.body : '';
    setCardButtons(vm, card);

    vm.hlBoard = hl.has('board');
    vm.hlPopup = hl.has('popup') && popupShown;
    vm.hlStepper = vm.showStepper && hl.has('action:bribe');
    vm.hlPace = hl.has('pace-buttons') && card !== null;
    setSeatHighlights(vm, match.humanSeat, hl);
    const exp = tv.expected;
    setActionHighlights(vm, this.slots.map((e) => entryHighlighted(e, this.rows, hl, exp)));
    hideRollHighlight(vm, this.slots[0]);
    const rowFlags: boolean[] = [];
    for (let i = 0; i < CHOOSER_ROWS; i++) {
      const r = this.rows[this.chooserPage * CHOOSER_ROWS + i];
      rowFlags.push(chooserShown && r !== undefined && rowHighlighted(r, hl, exp));
    }
    setChooserHighlights(vm, rowFlags);
    this.applyPickHighlights((o) => intentHighlighted({type: 'siege', from: o.from, to: o.to}, hl, exp));
  }

  /** True while board one's scripted lesson still gates the controls. */
  private lessonActive(): boolean {
    return this.lesson !== null && !this.lesson.isDone;
  }

  /** Failsafe: ends the lesson (counted as done, no further prompts) so the match continues with every control. */
  private releaseLesson(reason: string): void {
    console.log(`[DcHud] lesson released: ${reason}`);
    this.lesson = null;
    this.lessonLine = '';
    this.lessonLineLeft = 0;
    this.noteLessonPlayed();
  }

  /** The lesson was played (script finished, released or its board ended): sets the menu flag and stores profile.lessonDone once. Quitting mid-lesson never gets here. */
  private noteLessonPlayed(): void {
    markLessonDone();
    if (this.profile.lessonDone) return;
    this.profile = {...this.profile, lessonDone: true};
    this.saveAfterLateLoad();
  }

  /** True while the lesson has a card waiting to be read (shown or not yet: it waits for popups, battle and moves to clear). */
  private lessonCardPending(): boolean {
    const lesson = this.lesson;
    const match = this.match;
    return lesson !== null && match !== null && (!this.welcomeRead || lesson.view(this.popups.length > 0, match.game).card !== null);
  }

  /** Starts the timed line (closing line, double-cross line); its length follows the pace. */
  private showLessonLine(text: string): void {
    this.lessonLine = text;
    this.lessonLineLeft = getPace() === 'fast' ? LESSON_LINE_SECONDS_FAST : LESSON_LINE_SECONDS;
  }

  /** Lesson coach: at most one short line (the beat's, else the timed line), the one control highlighted, nothing else lit. */
  private renderLesson(popupShown: boolean, deciding: boolean): void {
    const lesson = this.lesson;
    if (lesson === null) return;
    const vm = this.viewModel;
    const v = lesson.view(this.popups.length > 0, this.match !== null ? this.match.game : undefined);
    let text = '';
    let hlPopup = false;
    let hlAction = false;
    if (!lesson.isDone && v.text !== '' && this.anim === null) {
      if (v.highlight === 'popup') {
        if (popupShown) {
          text = v.text;
          hlPopup = true;
        }
      } else if (deciding) {
        text = v.text;
        hlAction = true;
      }
    }
    // a pending card is shown big and modal once nothing else is up (intro, move, roll tumble, battle, event popup)
    const welcome = !this.welcomeRead && !lesson.isDone;
    const card = welcome ? LESSON_WELCOME_CARD : v.card;
    const cardUp = card !== null && !this.introActive && this.anim === null && this.battle === null && this.rollHold === null && this.popups.length === 0;
    if (card !== null && cardUp) {
      text = '';
      hlPopup = false;
      hlAction = false;
      const cardId = welcome ? 'welcome' : v.id;
      if (cardId !== this.lessonCardLogged) {
        this.lessonCardLogged = cardId;
        dcFeedback('popupOpen');
        console.log(`[DcHud] lesson card=${cardId}`);
      }
    }
    vm.lessonCardTitle = card !== null ? card.title : '';
    vm.lessonCardBody = card !== null ? card.body : '';
    setLessonCard(vm, cardUp, card);
    if (text !== '' && v.id !== this.lessonBeatLogged) {
      this.lessonBeatLogged = v.id;
      console.log(`[DcHud] lesson beat=${v.id}`);
    }
    if (text === '' && !cardUp && this.lessonLineLeft > 0 && this.anim === null && this.battle === null) text = this.lessonLine;
    // single-line lesson box (its own bindings); the tall coach panel stays for the guided tutorial
    vm.coachShow = false;
    vm.coachY = vm.showSiegePick ? COACH_Y_BOTTOM : vm.showChooser ? COACH_Y_ABOVE_CHOOSER : COACH_Y_TOP; // the chooser panel starts at 600: the one-line box sits just above it
    vm.lessonShow = text !== '';
    vm.lessonText = text;
    vm.hlPopup = hlPopup;
    setActionHighlights(vm, this.slots.map((e) => hlAction && e !== null && e.enabled !== false));
    hideRollHighlight(vm, this.slots[0]);
    // siege picker: when the lesson allows only some targets, light those (the tap gate is humanAct's lesson.allows, unchanged)
    const lm = this.match;
    if (hlAction && this.pickShown && lm !== null) {
      const ok = (o: SiegeLegal): boolean => lesson.allows({type: 'siege', from: o.from, to: o.to}, lm.game);
      const all = this.pickRows.every(ok) && this.pickTile.every((o) => o === null || ok(o));
      this.applyPickHighlights((o) => !all && ok(o));
    }
  }

  /** Feeds a step's events to the lesson. */
  private lessonObserve(events: MatchEvent[]): void {
    const lesson = this.lesson;
    if (lesson === null) return;
    lesson.observe(events.map((m) => m.event));
  }

  /** After a popup was dismissed: the double cross popup closes the lesson. */
  private lessonAfterPopup(): void {
    const lesson = this.lesson;
    if (lesson !== null && lesson.advanceOnPopup(this.popups.length > 0)) {
      this.noteLessonPlayed();
      console.log('[DcHud] lesson done');
      if (!this.ended) this.showLessonLine(LESSON_DONE_LINE); // the scripted ending is the rival's bankruptcy: the end panel follows instead
    }
  }

  /** The rival's next step: the lesson's scripted one while it runs, else the normal AI. */
  private stepRival(match: Match): MatchEvent[] {
    const lesson = this.lesson;
    if (lesson !== null) {
      try {
        const scripted = stepLessonRival(match, lesson);
        if (scripted !== null) return scripted;
      } catch (e) {
        this.releaseLesson(`rival script failed ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return stepAi(match);
  }

  /** Ticker, popups, end detection and redraw after any applied intent. */
  private afterStep(match: Match, events: MatchEvent[], before: MatchView | null = null): void {
    this.finishMove(); // a newer step arrived mid-move (not expected: input and the AI wait for the move): show it, then chain
    this.lessonObserve(events);
    let crossHeld = false;
    const hops = before !== null ? this.hopsOf(match, events) : [];
    let lastMoved = -1;
    if (hops.length > 0) events.forEach((m, i) => (lastMoved = m.event.type === 'moved' ? i : lastMoved));
    let held: {ticker: string; sub: string} | null = null;
    const step = events.map((x) => x.event as DcFeedbackMatchEvent);
    // the person knocked out on a dungeon run board that goes on without them: the run is settled as lost now and the popup offers the exits
    const exitOut =
      this.run !== null && this.run.status === 'playing' && this.variant !== null && this.tut === null && this.lesson === null && !this.ended && matchResult(match) === null &&
      events.some((x) => x.event.type === 'knocked_out' && x.event.seat === match.humanSeat);
    for (let i = 0; i < events.length; i++) {
      const m = events[i]!;
      const humanOut = exitOut && m.event.type === 'knocked_out' && m.event.seat === match.humanSeat;
      const text = describeEvent(match, m);
      let p = popupFor(match, m, text, events);
      if (p !== null && m.event.type === 'doublecross' && m.event.seat === match.humanSeat) {
        if (this.lesson !== null && !this.lesson.isDone) {
          // the guided script shows its own 'crossed' card: no popup, and the card is raised as after a dismissed popup
          p = null;
          crossHeld = true;
        } else {
          const ogre = m.event.removedTile !== null && !this.castlesBefore.includes(m.event.removedTile);
          const lost = m.event.outcome === 'set_lost' ? setNameOf(m.event.set, match.game) : `${ogre ? 'an ogre' : 'a castle'} on ${setNameOf(m.event.set, match.game)}`;
          p.body = `Doubles on your own set. You lost ${lost}.`;
        }
      }
      if (p !== null && m.event.type === 'siege') p.battle = battleFor(match, m.event, text);
      if (p !== null && m.event.type === 'lucky') p.battle = treasureFor(match, m.event, text);
      // a siege with a battle panel holds its line (and sound) until the reveal
      if (text !== '' && (p === null || p.battle === null)) {
        if (i > lastMoved && lastMoved >= 0) held = {ticker: text, sub: ''};
        else {
          this.ticker = text;
          this.tickerSub = '';
        }
      }
      if (m.event.type === 'rolled') {
        this.lastDice = [...m.event.dice];
        if (m.event.dice.length > 1) this.tickerSub = `${m.event.dice.join(' + ')} = ${m.event.total}`;
      }
      if (m.event.type === 'siege' && m.event.win && m.event.seat === match.humanSeat) this.boardSiegeWins += 1;
      if (m.event.type === 'moved' && m.event.via === 'swing' && m.event.seat === match.humanSeat) {
        this.swingsThisTurn += 1;
        if (this.swingsThisTurn >= 2) this.doubleSwing = true;
      } else if (m.event.type === 'turn_ended') {
        this.swingsThisTurn = 0;
      }
      if (this.tut === null) {
        this.boardGold += goldGainFromEvents([m.event], match.humanSeat);
        const built = buildsFromEvents([m.event], match.humanSeat);
        this.boardCastles += built.castles;
        this.boardOgres += built.ogres;
      }
      if (!humanOut && (p === null || p.battle === null)) {
        // siege won/lost, bribes, tolls, castles, thief...; events after the move wait for the pawn to arrive
        if (i > lastMoved && lastMoved >= 0) this.heldSounds.push({e: step[i]!, step});
        else dcMatchEventFeedback(step[i]!, match.humanSeat, step);
      }
      if (p !== null) {
        if (humanOut) p.exit = true; // no knockedOut sound: the lost-run sound plays when this popup shows
        // every siege popup carries siege art, whoever attacked (a rival's siege on the person shows the same pictures)
        if (m.event.type === 'siege' && m.event.win) {
          this.lastHeroIdx = pickArtIndex(SIEGE_WIN_KEYS.length, this.lastHeroIdx);
          p.heroKey = SIEGE_WIN_KEYS[this.lastHeroIdx] ?? null;
        } else if (m.event.type === 'siege' && !m.event.win) {
          this.lastSiegeFailIdx = pickArtIndex(SIEGE_FAIL_KEYS.length, this.lastSiegeFailIdx);
          p.heroKey = SIEGE_FAIL_KEYS[this.lastSiegeFailIdx] ?? null;
        } else if (m.event.type === 'grace') {
          p.heroKey = 'lesson_spare';
        } else if (m.event.type === 'bribe_raised') {
          p.heroKey = 'outbid_1'; // the human was outbid by a rival (own raises never pop up)
        } else if (m.event.type === 'phase_ended' && m.event.settled.length > 0) {
          this.lastBribeHeroIdx = pickArtIndex(BRIBE_SETTLED_KEYS.length, this.lastBribeHeroIdx);
          p.heroKey = BRIBE_SETTLED_KEYS[this.lastBribeHeroIdx] ?? null;
        }
        this.popups.push(p);
      }
    }
    if (hops.length > 0 && before !== null) this.beginMove(match, before, hops, held);
    if (match.game.round > this.roundSeen) {
      this.roundSeen = match.game.round;
      dcFeedback('roundStart');
    }
    this.queueWinChance(match); // a new round: its estimate is queued from the state right now (never throws)
    drainEvents(match);
    if (crossHeld) this.lessonAfterPopup();
    this.warnLastRounds(match);
    this.chooserOpen = false;
    this.chooserPage = 0;
    if (this.tut !== null) {
      // the scripted game ends inside the lesson: no end panel, the finish card takes over
      this.tutorialAfter();
      return;
    }
    if (exitOut && this.popups.some((x) => x.exit === true)) {
      // the normal end path for a lost board, once: the flag stops any later game_over from settling again and holds the rival steps
      this.ended = true;
      console.log(`[DcMatch] person knocked out, run settled as lost steps=${match.step}`);
      this.settleBoard(false);
    }
    const result = matchResult(match);
    if (result !== null && !this.ended) {
      this.ended = true;
      const winner = result.winner !== null ? (match.game.players[result.winner]?.name ?? '?') : 'none';
      console.log(`[DcMatch] ended winner=${winner} reason=${result.reason} steps=${match.step}`);
      this.settleBoard(result.humanWon);
    }
    if (!this.ended) this.saveStep(match);
    this.render();
  }

  /** Pulses the Roll button outline while it is the human's turn and the shown, enabled slot-0 action is the roll intent (throttled to ROLL_PULSE_HZ). */
  private tickRollPulse(dt: number): void {
    const vm = this.viewModel;
    const first = this.slots[0];
    const on =
      this.deciding() &&
      !this.leaveOpen &&
      this.anim === null &&
      this.rollHold === null &&
      first !== null &&
      first !== undefined &&
      first.kind === 'intent' &&
      first.intent !== null &&
      first.intent.type === 'roll' &&
      first.enabled !== false;
    if (!on) {
      this.rollPulseAcc = 0;
      if (vm.rollPulseOpacity !== 0) vm.rollPulseOpacity = 0;
      return;
    }
    if (!this.rollPulseLogged) {
      this.rollPulseLogged = true;
      console.log('[DcHud] roll pulse on');
    }
    this.rollPulseAcc += dt;
    if (this.rollPulseAcc < 1 / ROLL_PULSE_HZ) return;
    this.rollPulseAcc = 0;
    const wave = 0.5 - 0.5 * Math.cos((2 * Math.PI * this.tapClock) / ROLL_PULSE_PERIOD_S);
    const v = ROLL_PULSE_MIN + (ROLL_PULSE_MAX - ROLL_PULSE_MIN) * wave;
    if (Math.abs(v - vm.rollPulseOpacity) >= ROLL_PULSE_EPS) vm.rollPulseOpacity = v;
  }

  /** Active play time: counts while a board is on screen and not over; whole seconds go to the profile and, on a run in play, to the run. */
  private tickPlaySecs(dt: number): void {
    if (this.match === null || this.ended || this.stopOn || this.mapOn || !(dt > 0)) return;
    this.playFrac += Math.min(dt, 1);
    if (this.playFrac < 1) return;
    const whole = Math.floor(this.playFrac);
    this.playFrac -= whole;
    this.profile = profileAddPlaySecs(this.profile, whole);
    if (this.run !== null && this.run.status === 'playing') this.run = addRunPlaySecs(this.run, whole);
  }

  /** Queues this round's estimate (a copy of the state now) when the round has no sample yet. One per round, bounded by the board's round cap: memory is at most maxRounds + 1 state copies (about 20 on a run board, tens of KB each, normally only the few that have not finished). */
  private queueWinChance(match: Match): void {
    if (this.winRows === null || this.ended || this.tut !== null || this.lesson !== null) return;
    const g = match.game;
    if (g.step === 'over' || g.round <= this.winQueuedRound) return;
    if (g.config.maxRounds > 0 && this.winJobs.length > g.config.maxRounds) return; // cannot happen with one job per round; keeps the bound explicit
    this.winQueuedRound = g.round; // set first: a round whose estimate fails to start is not retried
    try {
      this.winJobs.push({round: g.round, job: startWinChance(g, this.seed)});
    } catch (e) {
      if (!this.winIncomplete) console.log(`[DcWinChance] start failed ${e instanceof Error ? e.message : String(e)}; history incomplete`); // once per board
      this.winIncomplete = true; // the board plays on; the five tracker achievements are skipped
    }
  }

  /** Steps the oldest estimate by up to `budget` rollouts (spilling into the next ones when it finishes); a finished one becomes a history row. */
  private stepWinJobs(budget: number): void {
    const rows = this.winRows;
    if (rows === null) return;
    let left = budget;
    while (left > 0 && this.winJobs.length > 0) {
      const cur = this.winJobs[0]!;
      const before = cur.job.completed;
      cur.job.step(left);
      left -= Math.max(1, cur.job.completed - before);
      if (!cur.job.done) return;
      this.winJobs.shift();
      rows.push([cur.round, ...cur.job.result().map((c) => Math.max(0, Math.min(100, Math.round(c * 100))))]);
      this.winChanceHistory = expandWinChance(rows);
    }
  }

  /** Records one win-chance sample per round: 1 rollout per frame during play (3 while nothing animates), never a whole estimate in one frame. After the board ends the queue drains faster, then the end handling runs. */
  private tickWinChance(): void {
    const match = this.match;
    const rows = this.winRows;
    if (this.endDrain !== null) {
      this.drainWinChance();
      return;
    }
    if (match === null || rows === null || this.ended || this.tut !== null || this.lesson !== null || match.game.step === 'over') return;
    this.queueWinChance(match);
    const idle = this.anim === null && this.battle === null && this.rollHold === null && this.popups.length === 0;
    try {
      this.stepWinJobs(idle ? WIN_CHANCE_ROLLOUTS_IDLE : WIN_CHANCE_ROLLOUTS_PER_FRAME);
    } catch (e) {
      // an estimator error must never escape the tick: the failing job (still at the head) is dropped, the board plays on, the trackers are skipped
      this.winJobs.shift();
      if (!this.winIncomplete) console.log(`[DcWinChance] step failed ${e instanceof Error ? e.message : String(e)}; history incomplete`);
      this.winIncomplete = true;
    }
  }

  /** The board is over: the end handling (non-tracker achievements, run settle, end panel) runs at once, exactly once per match. Estimates still queued drain in the background (WIN_CHANCE_DRAIN_MAX_FRAMES at most) while the panel shows "Calculating who was favored..."; the five tracker achievements and the leaving buttons wait for that. */
  private settleBoard(humanWon: boolean): void {
    const match = this.match;
    if (match !== null && this.settledMatch === match) return; // a second call neither settles again nor restarts the drain clock
    this.settledMatch = match;
    const pending = match !== null && this.winRows !== null && this.winJobs.length > 0;
    if (pending && match !== null) {
      this.endDrain = {humanWon, frames: 0, match};
      console.log(`[DcWinChance] draining ${this.winJobs.length} rounds in the background`);
    }
    this.runOnEnd(humanWon);
  }

  private drainWinChance(): void {
    const d = this.endDrain;
    if (d === null) return;
    if (this.match === null || this.match !== d.match) {
      this.endDrain = null; // the board was left: no tracker award for a board nobody is looking at
      this.winJobs = [];
      return;
    }
    d.frames += 1;
    try {
      this.stepWinJobs(WIN_CHANCE_DRAIN_PER_FRAME);
    } catch (e) {
      console.log(`[DcWinChance] drain failed ${e instanceof Error ? e.message : String(e)}`);
      this.winJobs = [];
      this.winIncomplete = true;
    }
    if (this.winJobs.length > 0 && d.frames >= WIN_CHANCE_DRAIN_MAX_FRAMES) {
      console.log(`[DcWinChance] drain timed out with ${this.winJobs.length} rounds left; history incomplete`);
      this.winJobs = [];
      this.winIncomplete = true;
    }
    if (this.winJobs.length > 0) return;
    this.endDrain = null; // before the award: the buttons work again and the award runs once
    try {
      this.awardMatchAchievements(d.match, 'trackers');
    } catch (e) {
      console.log(`[DcAchievement] tracker award after drain failed ${e instanceof Error ? e.message : String(e)}`);
    }
    this.render();
  }

  /** Before a mid-board save: finishes up to WIN_CHANCE_SAVE_FLUSH_MAX estimates of rounds already past, so a resume does not lose them. */
  private flushOlderWinJobs(match: Match): void {
    let n = 0;
    while (n < WIN_CHANCE_SAVE_FLUSH_MAX && this.winJobs.length > 0 && this.winJobs[0]!.round < match.game.round) {
      try {
        this.stepWinJobs(this.winJobs[0]!.job.total);
      } catch (e) {
        this.winJobs.shift();
        if (!this.winIncomplete) console.log(`[DcWinChance] save flush failed ${e instanceof Error ? e.message : String(e)}; history incomplete`);
        this.winIncomplete = true;
      }
      n += 1;
    }
  }

  /** Awards the achievements in `ids` that were never earned (gems once), shows each as a popup and returns how many were new. The run in play holds the live gems, so it gets them too. */
  private grantAchievements(ids: readonly string[], banner: boolean = true): number {
    if (ids.length === 0) return 0;
    const r = awardAchievements(this.profile, ids);
    if (r.newlyEarned.length === 0) return 0;
    this.profile = r.profile;
    this.sessionEconomy = true;
    if (this.run !== null && this.run.status === 'playing') this.run = {...this.run, gems: this.run.gems + r.gems, achGems: this.run.achGems + r.gems};
    else if (this.run !== null) this.run = {...this.run, achGems: this.run.achGems + r.gems}; // a finished run: the profile already holds its gems, only the end panel's tally grows
    else if (this.run === null && this.pendingRun !== null) this.pendingRun.gems += r.gems;
    for (const a of r.newlyEarned) {
      console.log(`[DcAchievement] earned ${a.id} +${a.gems}`);
      if (!banner) continue;
      const def = achievementDef(a.id);
      const popup: Popup = {title: `Achievement: ${a.name} +${a.gems} gems`, body: def !== null ? def.text.replace('{lucky}', 'lucky').replace('{tough}', 'tough').replace('{rent}', 'toll') : '', battle: null, cardKey: null, heroKey: dcTexture(`ach_${a.id}`) !== null ? `ach_${a.id}` : null};
      const at = this.popups.findIndex((x) => x.exit === true); // the knockout popup stays last: it only offers the exits
      if (at >= 0) this.popups.splice(at, 0, popup);
      else this.popups.push(popup);
    }
    return r.newlyEarned.length;
  }

  /** Match-end achievements (scrimmage and run boards, wins and losses; never the guided tutorial). Outside a run the profile is saved here; a run saves right after in runOnEnd. */
  private awardMatchAchievements(match: Match, part: 'all' | 'main' | 'trackers' = 'all'): void {
    if (this.tut !== null) return;
    try {
      const lessonBoard = this.lesson !== null || this.variant?.lessonBoard === true;
      // 'main' judges everything except the trackers (no history yet); 'trackers' only the five that need the finished history, once the drain is done
      const history = part !== 'main' && this.winRows !== null && !this.winIncomplete ? expandWinChance(this.winRows) : null;
      if (part === 'trackers' && history === null) return;
      let ids = evaluateMatchAchievements(match.game, {humanSeat: match.humanSeat, history, doubleSwing: this.doubleSwing, runBoard: this.run !== null && this.variant !== null, lessonBoard});
      if (part === 'trackers') ids = ids.filter((id) => ['comeback', 'odds', 'deadman', 'jaws', 'dominator'].includes(id));
      const n = this.grantAchievements(ids);
      if (n > 0 && part === 'trackers') {
        // late award: the run state is already settled. A run in play saves its run (the gems went to the run too), a finished run already holds its gems in the profile (this award went to the profile only), no run saves the pending one
        if (this.run === null) this.writeSave(this.pendingRun, this.pendingMatch);
        else if (this.run.status === 'playing') this.saveRun();
        else this.writeSave(null, null);
      }
      else if (n > 0 && this.run === null) this.writeSave(this.pendingRun, this.pendingMatch);
    } catch (e) {
      console.log(`[DcAchievement] match evaluation failed ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private onTick(ev: OnWorldUpdateEventPayload): void {
    const match = this.match;
    this.tapClock += ev.deltaTime;
    this.easeCamera(ev.deltaTime);
    if (this.introDelay >= 0) {
      this.introDelay += ev.deltaTime;
      if (this.introDelay >= INTRO_HUD_FADE_DELAY_S && this.customUi !== null) {
        if (match !== null) this.render(); // the final picture is in place before the first visible frame
        this.introDelay = -1;
        this.introFade = 0;
        this.viewModel.hudOpacity = 0;
        this.customUi.isVisible = true;
          this.viewModel.hudOpacity = 1; // the HUD appears in one frame, no fade
      }
    } else if (this.introFade >= 0) {
      this.introFade += ev.deltaTime;
      // The HUD is already fully shown; input opens INTRO_HUD_FADE_S after the reveal if Done already arrived (fadeThenFinish), else on DcIntroDoneEvent.
      if (this.fadeThenFinish && this.introFade >= INTRO_HUD_FADE_S) this.finishIntro();
    }
    if (this.introActive) {
      // Match progress is held: nothing below (AI steps, timers, popups) runs until the intro ends.
      this.introAge += ev.deltaTime;
      if (this.introAge >= INTRO_HUD_TIMEOUT_S) {
        console.log('[DcHud] intro timeout');
        this.abortIntro();
        this.finishIntro();
      }
      return;
    }
    this.tickPlaySecs(ev.deltaTime);
    this.tickWinChance();
    if (this.payoutDelay >= 0) {
      this.payoutDelay -= ev.deltaTime;
      if (this.payoutDelay < 0 && this.match !== null && this.ended && !this.stopOn && !this.mapOn && (this.viewModel.showEnd || this.viewModel.runEndShow)) dcFeedback('payout');
    }
    this.tickMove(ev.deltaTime);
    this.tickRollPulse(ev.deltaTime);
    if (this.rollHold !== null) {
      this.tickRoll(ev.deltaTime);
      return;
    }
    if (this.battle !== null) {
      this.tickBattle(ev.deltaTime);
      return;
    }
    // fast pace: a scrimmage popup dismisses itself (never in the tutorial, which waits on its own reads)
    if (this.lessonLineLeft > 0 && this.popups.length === 0 && this.anim === null) {
      this.lessonLineLeft -= ev.deltaTime;
      if (this.lessonLineLeft <= 0) {
        this.lessonLineLeft = 0;
        this.lessonLine = '';
        if (match !== null) this.render();
      }
    }
    if (match !== null && this.tut === null && !this.lessonActive() && this.popups.length > 0 && this.popups[0]?.exit !== true && this.popups[0]?.holds !== true && this.anim === null && getPace() === 'fast' && !this.leaveOpen) {
      this.popupAge += ev.deltaTime;
      if (this.popupAge >= FAST_POPUP_SECONDS) {
        this.popupAge = 0;
        this.popups.shift();
        this.render();
      }
    } else {
      this.popupAge = 0;
    }
    if (match === null || this.ended || this.halted || this.leaveOpen || this.overlayCard !== null || this.lessonCardPending()) return;
    const tut = this.tut;
    const a = tut === null ? whoActs(match) : null;
    // AI waits while a popup is up or the person has to decide (tutorial: until the lesson is on a rivals beat)
    const waiting = tut !== null ? tut.awaiting() !== 'rivals' : a === null || a.human;
    if (this.popups.length > 0 || waiting || this.anim !== null) {
      this.elapsed = 0;
      return;
    }
    this.elapsed += ev.deltaTime;
    if (this.elapsed < STEP_SECONDS) return;
    this.elapsed = 0;
    try {
      if (match.step >= MAX_STEPS) throw new Error(`no result after ${MAX_STEPS} steps`);
      const before = this.viewBefore(match);
      this.stepDone(match, tut !== null ? tut.stepAi() : this.stepRival(match), before);
    } catch (e) {
      this.halted = true;
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Every human tap ends here: one legal intent through applyHuman. */
  private humanAct(intent: Intent): void {
    const match = this.match;
    if (match === null || this.stopOn || this.mapOn || !this.deciding()) return;
    if (this.lessonActive() && this.lesson !== null && !this.lesson.allows(intent, match.game)) {
      console.log(`[DcHud] lesson blocked ${intent.type}`);
      return;
    }
    const before = this.viewBefore(match);
    const r = this.tut !== null ? this.tut.applyHuman(intent) : applyHuman(match, intent);
    if (!r.ok) {
      console.log(`[DcMatch] ERROR human ${intent.type} rejected: ${r.reason}`);
      this.render();
      return;
    }
    console.log(`[DcMatch] human ${intent.type}`);
    this.stepDone(match, r.events, before);
  }

  private tapAction(i: number): void {
    if (this.stopOn || this.mapOn) return;
    const e = this.slots[i];
    if (e === null || e === undefined || e.enabled === false) return;
    if (e.kind === 'chooser') {
      this.chooserOpen = true;
      this.chooserPage = 0;
      this.render();
    } else if (e.kind === 'bribe') {
      this.humanAct({type: 'bribe', amount: this.bribeAmount});
    } else if (e.intent !== null) {
      this.humanAct(e.intent);
    }
  }

  private tapChoose(i: number): void {
    if (this.stopOn || this.mapOn) return;
    const e = this.rows[this.chooserPage * CHOOSER_ROWS + i];
    if (e === undefined) return;
    if (e.kind === 'chooser') {
      // the mixed list's 'Siege...' row opens the picker
      this.pickFromList = true;
      this.render();
      return;
    }
    if (e.intent === null) return;
    this.humanAct(e.intent);
  }

  /** A siege picked from the picker (target button or board strip): the same humanAct path as a generic chooser row, so the lesson gate and animation gating apply. */
  private tapPick(o: SiegeLegal | null | undefined): void {
    if (this.stopOn || this.mapOn || !this.pickShown || o === null || o === undefined) return;
    this.humanAct({type: 'siege', from: o.from, to: o.to});
  }

  private tapPickRow(i: number): void {
    this.tapPick(this.pickRows[i]);
  }

  private tapPickTile(slot: number): void {
    this.tapPick(this.pickTile[slot]);
  }

  private tapChooserMore(): void {
    const pages = Math.max(1, Math.ceil(this.rows.length / CHOOSER_ROWS));
    this.chooserPage = (this.chooserPage + 1) % pages;
    this.render();
  }

  /** Cancel in the siege picker: back to the mixed list when it was opened from there, else out of the chooser. */
  private tapPickCancel(): void {
    if (this.pickFromList) {
      this.pickFromList = false;
      this.render();
      return;
    }
    this.tapChooserBack();
  }

  private tapChooserBack(): void {
    this.pickFromList = false;
    this.chooserOpen = false;
    this.chooserPage = 0;
    this.render();
  }

  private tapBribe(delta: number): void {
    this.bribeAmount = Math.min(this.bribeMax, Math.max(this.bribeMin, this.bribeAmount + delta));
    this.render();
  }

  /** Tapping the amount toggles between the minimum and the maximum. */
  private tapBribeAmount(): void {
    this.bribeAmount = this.bribeAmount < this.bribeMax ? this.bribeMax : this.bribeMin;
    this.render();
  }

  /** Draws the battle panel for the elapsed time: idle dice, tumbles that slow before each landing, totals and the Victory tag as they come due. */
  private pushBattle(b: BattleRun): void {
    const vm = this.viewModel;
    const i = b.info;
    const attAt = BATTLE_INTRO_S + BATTLE_TUMBLE_S;
    const defStart = attAt + BATTLE_PAUSE_S;
    const defAt = defStart + BATTLE_TUMBLE_S;
    const tagAt = defAt + BATTLE_TAG_DELAY_S;
    // a die is still (progress 0) until its own tumble starts; a cubic ease-out slows the spin and is settled when the total shows
    const frame = (value: number, startAt: number): DrawingCommandData => {
      const p = Math.max(0, Math.min(1, (b.t - startAt) / BATTLE_TUMBLE_S));
      const roll = 1 - Math.pow(1 - p, 3);
      const lift = -26 * Math.abs(Math.sin(p * Math.PI * 3)) * (1 - p) * (1 - p);
      return buildDice3D([value], roll, lift);
    };
    const tr = i.treasure;
    if (tr !== undefined) {
      // treasure roll: one die on the left, the result rows on the right; the matching row lights and the others dim when the die lands
      const landed = b.t >= attAt;
      vm.battleTitle = 'Treasure';
      vm.battleAttLabel = 'Roll';
      vm.battleDefLabel = 'Results';
      vm.battleVs = '';
      vm.battleTap = 'Tap to continue';
      vm.battleAttName = '';
      vm.battleDefName = '';
      vm.battleAttBonus = '';
      vm.battleDefBonus = '';
      vm.battleDefCastle = '';
      vm.battleAttTotal = '';
      vm.battleDefTotal = '';
      vm.battleAttTag = '';
      vm.battleDefTag = '';
      vm.battleResult = landed ? `You found ${tr.gold} gold.` : '';
      const hi = (k: number): string => (landed && tr.rows[k]?.hit === true ? TREASURE_ROW_HI : '#00000000');
      const dim = (k: number): string => (landed && tr.rows[k]?.hit === false ? TREASURE_ROW_DIM : '#00000000');
      vm.battleRow0Text = tr.rows[0]?.text ?? '';
      vm.battleRow0Hi = hi(0);
      vm.battleRow0Dim = dim(0);
      vm.battleRow1Text = tr.rows[1]?.text ?? '';
      vm.battleRow1Hi = hi(1);
      vm.battleRow1Dim = dim(1);
      vm.battleRow2Text = tr.rows[2]?.text ?? '';
      vm.battleRow2Hi = hi(2);
      vm.battleRow2Dim = dim(2);
      vm.battleRow3Text = tr.rows[3]?.text ?? '';
      vm.battleRow3Hi = hi(3);
      vm.battleRow3Dim = dim(3);
      vm.battleAttDice = frame(tr.roll, BATTLE_INTRO_S);
      vm.battleDefDice = new DrawingCommandData();
      return;
    }
    vm.battleAttLabel = 'Attacker';
    vm.battleDefLabel = 'Defender';
    vm.battleVs = 'vs';
    vm.battleTap = 'Tap to skip';
    vm.battleResult = '';
    vm.battleRow0Text = '';
    vm.battleRow0Hi = '#00000000';
    vm.battleRow0Dim = '#00000000';
    vm.battleRow1Text = '';
    vm.battleRow1Hi = '#00000000';
    vm.battleRow1Dim = '#00000000';
    vm.battleRow2Text = '';
    vm.battleRow2Hi = '#00000000';
    vm.battleRow2Dim = '#00000000';
    vm.battleRow3Text = '';
    vm.battleRow3Hi = '#00000000';
    vm.battleRow3Dim = '#00000000';
    vm.battleTitle = `Siege: ${i.setName}`;
    vm.battleAttName = i.attName;
    vm.battleDefName = i.defName;
    vm.battleAttBonus = ogresText(i.attOgres);
    vm.battleDefBonus = ogresText(i.defOgres);
    vm.battleDefCastle = i.castle > 0 ? `+${i.castle} castle` : '';
    vm.battleAttTotal = b.t >= attAt ? `Total ${i.attTotal}` : '';
    vm.battleDefTotal = b.t >= defAt ? `Total ${i.defTotal}` : '';
    vm.battleAttTag = b.t >= tagAt && i.attWins ? 'Victory' : '';
    vm.battleDefTag = b.t >= tagAt && !i.attWins ? 'Victory' : '';
    vm.battleAttDice = frame(i.attRoll, BATTLE_INTRO_S);
    vm.battleDefDice = frame(i.defRoll, defStart);
  }

  /** Advances the battle clock (double speed in fast pace), plays its sounds and closes it into the result popup at the end. */
  private tickBattle(dt: number): void {
    const b = this.battle;
    if (b === null) return;
    if (this.match === null || this.popups[0] !== b.pop) {
      this.battle = null;
      this.viewModel.showBattle = false;
      return;
    }
    b.t += dt * (getPace() === 'fast' ? BATTLE_FAST_SPEED : 1);
    const attAt = BATTLE_INTRO_S + BATTLE_TUMBLE_S;
    const defStart = attAt + BATTLE_PAUSE_S;
    const defAt = defStart + BATTLE_TUMBLE_S;
    if (!b.attRollSound && b.t >= BATTLE_INTRO_S) {
      b.attRollSound = true;
      dcRollFeedback('dieRoll', b.info.attMine);
    }
    const treasure = b.info.treasure !== undefined;
    if (!treasure && !b.defRollSound && b.t >= defStart) {
      b.defRollSound = true;
      dcRollFeedback('dieRoll', b.info.defMine);
    }
    if (!b.attLanded && b.t >= attAt) {
      b.attLanded = true;
      dcRollFeedback('introTileLanded', b.info.attMine);
    }
    if (!treasure && !b.defLanded && b.t >= defAt) {
      b.defLanded = true;
      dcRollFeedback('introTileLanded', b.info.defMine);
    }
    // the treasure panel is the whole popup: it waits for a tap at normal pace and closes itself BATTLE_HOLD_S after the landing in fast pace
    const closeAt = treasure ? attAt + BATTLE_HOLD_S : defAt + BATTLE_TAG_DELAY_S + BATTLE_HOLD_S;
    if (b.t >= closeAt && (!treasure || getPace() === 'fast')) {
      this.finishBattle();
      return;
    }
    this.pushBattle(b);
  }

  /** Ends the battle (time ran out or a tap): the held event line and siege sound go out, then the result popup shows. */
  private finishBattle(): void {
    const b = this.battle;
    const match = this.match;
    if (b === null) return;
    this.battle = null;
    this.popupAge = 0;
    this.ticker = b.info.ticker;
    this.tickerSub = '';
    if (match !== null) dcMatchEventFeedback(b.info.event, match.humanSeat);
    if (b.info.treasure !== undefined) {
      // no result popup behind the treasure panel: it is dismissed like a tapped popup
      if (this.popups[0] === b.pop) this.popups.shift();
      this.lessonAfterPopup();
    } else {
      b.pop.battle = null;
    }
    this.render();
  }

  private tapPopup(): void {
    if (this.stopOn || this.mapOn || this.anim !== null) return;
    if (this.battle !== null) {
      this.finishBattle();
      return;
    }
    if (this.popups[0]?.exit === true) return; // the knockout popup is left only through Main menu or New run
    this.popupAge = 0;
    this.popups.shift();
    this.lessonAfterPopup();
    this.render();
  }

  /** The big lesson card was read: it is acknowledged, then the lesson advances (the last card ends it) and the HUD redraws. */
  private tapLessonCardOk(): void {
    const lesson = this.lesson;
    if (lesson === null || this.stopOn || this.mapOn || !this.viewModel.showLessonCard) return;
    if (!this.welcomeRead) {
      this.welcomeRead = true;
      this.render();
      return;
    }
    lesson.ackCard();
    this.lessonAfterPopup();
    this.render();
  }

  private tapPlayAgain(): void {
    if (!this.ended || this.endDrain !== null || this.stopOn || this.mapOn) return;
    if (this.runCanAdvance && this.run !== null) {
      if (this.runAdvance()) return;
    } else if (this.run !== null && this.variant !== null) {
      // the run is over (lost or won the boss): Play again starts a fresh run from board one
      try {
        const seed = newRunSeed();
        this.run = createRunFromProfile(seed, this.profile); // carrying the saved gems, items and skins
        this.sessionRunStarted = true;
        console.log(`[DcRun] start seed=${this.run.seed} map=${this.run.mapId}`);
        this.logRunNode(this.run);
        this.saveRun();
        const board = boardOneVariant(this.run);
        this.startMatch(board.players, board);
        return;
      } catch (e) {
        console.log(`[DcRun] ERROR ${e instanceof Error ? e.message : String(e)}`);
        this.run = null;
        this.runCanAdvance = false;
      }
    }
    this.startMatch(this.players, this.variant);
  }

  /** A run match ended: record the result in the run state; on a win with the run still playing the end panel offers the next board. */
  private runOnEnd(humanWon: boolean): void {
    if (this.match !== null) this.awardMatchAchievements(this.match, this.endDrain !== null ? 'main' : 'all'); // a pending drain (set by settleBoard) means the five trackers are awarded when it completes // scrimmage and run boards alike, before the run settles (the run holds the live gems)
    if (humanWon && (this.lesson !== null || this.variant?.lessonBoard === true)) {
      // the scripted lesson board was won (first run board or the Tutorial button): Learned the Ropes, with the usual popup
      try {
        if (this.grantAchievements(['ropes']) > 0 && this.run === null) this.writeSave(this.pendingRun, this.pendingMatch);
      } catch (e) {
        console.log(`[DcAchievement] ropes award failed ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    const run = this.run;
    if (run === null) return;
    if (this.lesson !== null) {
      // the tutorial board ended (win or lose); a throw here (menu listeners, save) must never keep the run from settling
      try {
        this.noteLessonPlayed();
      } catch (e) {
        console.log(`[DcRun] lesson note failed ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    try {
      const board = run.boardIndex;
      const match = this.match;
      const humanCoins = match !== null ? (match.game.players[match.humanSeat]?.coins ?? 0) : 0;
      // every won board (the tutorial board too) carries the person's carry worth: coins, bribes held and the face value of owned sets (ogres and castles do not carry); Favors pay the rivals' skill and knockouts
      const goldAfter = goldAfterWin(run, match !== null ? carryWorth(match.game, match.humanSeat) : humanCoins, humanWon);
      const ownKos = match !== null ? ownKnockouts(match.game, match.humanSeat) : 0;
      const bailoutUsed = match !== null && (match.game.bailouts ?? []).includes(match.humanSeat);
      let next = runMatchResult(run, {won: humanWon, siegeWins: this.boardSiegeWins, goldAfter, ownKnockouts: ownKos, bailoutUsed});
      if (match !== null) next = foldMatchIntoRun(next, match.game, match.humanSeat, humanWon, {castles: this.boardCastles, ogres: this.boardOgres}, this.lesson !== null || this.variant?.lessonBoard === true);
      this.run = next;
      this.profile = profileAddMatchStats(this.profile, {goldEarned: this.boardGold, knockouts: ownKos});
      // goldAfter replaces the purse; the payout sound plays when the person came out ahead (a smaller purse is not shown as a gain)
      this.payoutDue = (humanWon && goldAfter > run.gold) || (this.run.status !== 'playing' && this.run.gemsEarned > 0);
      console.log(`[DcRun] result board=${board} won=${humanWon} gems=${this.run.gems} status=${this.run.status}`);
      this.runCanAdvance = humanWon && this.run.status === 'playing';
      this.liveSnap = null;
      this.sessionEconomy = true;
      if (this.run.status === 'playing') {
        this.saveRun();
      } else {
        // the run is over: its gems and purchases move into the profile and the saved run is cleared
        this.profile = profileAfterRun(this.profile, this.run);
        this.writeSave(null, null);
        try {
          // run feats and lifetime run counts, judged after the profile counted this run; saved again only when something was earned
          if (this.grantAchievements(evaluateRunAchievements(this.run, this.profile)) > 0) this.writeSave(null, null);
        } catch (e) {
          console.log(`[DcAchievement] run evaluation failed ${e instanceof Error ? e.message : String(e)}`);
        }
      }
    } catch (e) {
      console.log(`[DcRun] ERROR ${e instanceof Error ? e.message : String(e)}`);
      this.run = null;
      this.runCanAdvance = false;
    }
  }

  /** Moves the run on from the end panel: stop screens (STOP_SCREENS_ENABLED) or the auto-pass (RUN_STOPS_AUTO), then the map choice, then the next board. Returns false (run dropped) on error so the caller falls back. */
  private runAdvance(): boolean {
    try {
      if (this.run === null) return false;
      const screens = STOP_SCREENS_ENABLED && this.stopScreensOk;
      if (!screens && !RUN_STOPS_AUTO) return false;
      this.runContinue(screens);
      return true;
    } catch (e) {
      console.log(`[DcRun] ERROR ${e instanceof Error ? e.message : String(e)}`);
      this.run = null;
      this.runCanAdvance = false;
      return false;
    }
  }

  /** One log line for the node the run just entered. */
  private logRunNode(run: RunState): void {
    const node = runNode(run);
    const skills = node.rivals.map((r) => r.skill.charAt(0)).join('/');
    console.log(`[DcRun] node=${node.id} map=${run.mapId} seed=${run.seed} rivals=${node.rivals.length} skills=${skills} len=${branchBoardLen(node)} tier=${node.rewardTier}`);
  }

  /** Walks the run from its current position to the next board. At a choice the map opens (this returns with the match not started) or, with the map off, the first option is taken; at a stop either the stop screen opens (screens true) or the stop is auto-passed. Throws on error. */
  private runContinue(screens: boolean): void {
    let s = this.run;
    if (s === null) throw new Error('runContinue: no run');
    for (let guard = 0; guard < 8; guard++) {
      const n = runNext(s);
      if (n.kind === 'match') break;
      if (n.kind === 'choose') {
        this.run = s;
        if (this.openMap()) return;
        const pick = n.options[0]!.id;
        console.log(`[DcRun] map auto picked=${pick}`);
        s = chooseNode(s, pick);
      } else if (n.kind === 'shop') {
        if (screens) {
          this.run = s;
          this.openStop(n.kind);
          return;
        }
        console.log('[DcRun] stop auto kind=shop picked=none');
        s = leaveStop(s);
      } else {
        throw new Error('run ended before the next board');
      }
    }
    const setup = matchSetup(s, 0); // human is input seat 0; createGame re-keys seatMods to the shuffled engine seat
    const variant: MatchVariant = {label: 'dungeon run', players: setup.players, config: setup.config, personas: setup.personas, skills: setup.skills ?? [], lessonBoard: false};
    this.run = s;
    this.logRunNode(s);
    console.log(`[DcRun] board=${s.boardIndex} of ${RUN_BOARD_COUNT} spaces=${setup.config.boardLen ?? 'default'} players=${setup.players} powerups=${s.ownedPowerUpIds.join(',') || 'none'}`);
    this.saveRun();
    this.quickIntroNext = false; // every board of a run plays the full falling-tile intro, like board one
    this.startMatch(setup.players, variant);
  }

  /** Sets the overview pose for a board of this many spaces and tells the 3D tiles (DcGameComponent) when the length changes. */
  private useBoardLen(boardLen: number): void {
    if (boardLen !== this.boardLen) {
      this.boardLen = boardLen;
      this.overview = overviewPose(boardLen);
      const o = this.overview;
      console.log(`[DcHud] overview pose boardLen=${boardLen} s=${o.s.toFixed(4)} tx=${o.x.toFixed(1)} ty=${o.y.toFixed(1)}`);
    }
    if (boardLen !== this.sentBoardLen) {
      this.sentBoardLen = boardLen;
      EventService.sendLocally(DcBoardLenEvent, {boardLen});
    }
  }

  /** Tells the 3D tiles (DcGameComponent) which template each space wants, only when the list changed. */
  private useTileKeys(view: MatchView): void {
    const keys = view.spaces.map((sp) => (sp.isBossChamber ? bossTileKeyForName(sp.name) : tileTemplateKey(sp.name))).join(','); // the boss chamber (boss board only) shows its throne room wherever it was dealt
    if (keys === this.sentTileKeys) return;
    this.sentTileKeys = keys;
    EventService.sendLocally(DcTileKeysEvent, {keys});
    this.sentTileOwners = ''; // a new board resets the owners on the receiving side
    this.sentTilePieces = '';
    this.piecesStanding = [];
    this.sentPawns = '';
  }

  /** Tells the 3D tiles (DcGameComponent) each space's owner seat color index (-1 unowned; bids do not count), only when the list changed. */
  private useTileOwners(view: MatchView): void {
    const owners = view.spaces.map((sp) => (sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1)).join(',');
    if (owners === this.sentTileOwners) return;
    this.sentTileOwners = owners;
    EventService.sendLocally(DcTileOwnersEvent, {owners});
  }

  /** Tells the 3D pawns (DcGameComponent) where each seat's pawn is drawn and who is bribing, only when that changed, and gives each seat its 2D sprite (bribe-coin variant while it has not completed a lap). The displayed view is used, so a pawn hopping space by space is followed hop by hop. */
  private usePawns(match: Match, view: MatchView): void {
    const bribePhase = match.game.phase === 'bribe';
    const bribing = [false, false, false, false];
    const gate = [false, false, false, false];
    let tokens = '';
    const over = matchResult(match) !== null;
    let flagged = false;
    for (const seat of view.seats) {
      const c = colorIndex(seat.color);
      if (c < 0) continue;
      let space = -1;
      if (!seat.isOut) {
        for (let i = 0; i < view.spaces.length && space < 0; i++) {
          if (view.spaces[i]!.pawns.some((p) => p.seat === seat.seat)) space = i;
        }
        if (space < 0) space = -2; // not moved yet: the 3D pawn stands at the entrance (DcGameComponent PAWN_GATE_SPACE)
      }
      if (c < 4) gate[c] = space === -2;
      const pl = match.game.players.find((q) => q.seat === seat.seat);
      const brib = bribePhase && pl !== undefined && !pl.out && pl.laps <= 0;
      if (c < 4) bribing[c] = brib;
      const hops = over || seat.isOut || !seat.isTurn || flagged ? '' : '.1'; // 4th field: the one seat on turn hops (DcGameComponent pawnActiveSeat); nobody once the match is decided
      if (hops !== '') flagged = true;
      tokens += (tokens === '' ? '' : ',') + c + '.' + space + '.' + (brib ? '1' : '0') + hops;
    }
    if (tokens !== this.sentPawns) {
      this.sentPawns = tokens;
      EventService.sendLocally(DcPawnsEvent, {pawns: tokens});
    }
    const vm = this.viewModel;
    this.gateWait = gate;
    this.applyPawnOpacity(); // pushView just wrote the start-gate sprites; hide those whose 3D pawn stands at the entrance
    for (let c = 0; c < 4; c++) {
      if (bribing[c] === this.pawnBribe[c]) continue;
      this.pawnBribe[c] = bribing[c] === true;
      const tex = pawnTexture(c, this.pawnBribe[c] === true);
      if (c === 0) vm.pawnTex0 = tex;
      else if (c === 1) vm.pawnTex1 = tex;
      else if (c === 2) vm.pawnTex2 = tex;
      else vm.pawnTex3 = tex;
    }
  }

  /** DcGameComponent -> here: which seat colors have a 3D pawn standing; only those 2D pawns follow the zoom crossfade, the rest stay fully visible. */
  @subscribe(DcPawnsStandingEvent, {execution: ExecuteOn.Everywhere})
  onPawnsStanding(payload: DcPawnsStandingPayload): void {
    const next = [false, false, false, false];
    for (let c = 0; c < 4; c++) next[c] = payload.standing.charAt(c) === '1';
    let same = true;
    for (let c = 0; c < 4; c++) if (next[c] !== this.pawn3d[c]) same = false;
    if (same) return;
    this.pawn3d = next;
    this.applyPawnOpacity();
  }

  /** 2D pawn opacity per seat color: the zoom crossfade while its 3D pawn stands, else 1. */
  private applyPawnOpacity(): void {
    const vm = this.viewModel;
    const op = vm.pieceOpacity;
    const o0 = this.pawn3d[0] === true ? op : 1;
    const o1 = this.pawn3d[1] === true ? op : 1;
    const o2 = this.pawn3d[2] === true ? op : 1;
    const o3 = this.pawn3d[3] === true ? op : 1;
    if (o0 !== vm.pawnOp0) vm.pawnOp0 = o0;
    if (o1 !== vm.pawnOp1) vm.pawnOp1 = o1;
    if (o2 !== vm.pawnOp2) vm.pawnOp2 = o2;
    if (o3 !== vm.pawnOp3) vm.pawnOp3 = o3;
    // Start-gate sprites (no Opacity binding of their own): hidden once the crossfade is nearly over while that seat's 3D pawn stands at the entrance; back as soon as it is not (overview, no 3D pawn).
    const g = this.gateWait;
    if (g[0] === true) vm.wt0 = !(this.pawn3d[0] === true && op < 0.1);
    if (g[1] === true) vm.wt1 = !(this.pawn3d[1] === true && op < 0.1);
    if (g[2] === true) vm.wt2 = !(this.pawn3d[2] === true && op < 0.1);
    if (g[3] === true) vm.wt3 = !(this.pawn3d[3] === true && op < 0.1);
  }

  /** Tells the 3D tiles which space wants an ogre or castle piece and in whose color ('-' none, 'o<c>' ogre, 'c<c>' castle), only when the list changed. A tile never holds both. */
  private useTilePieces(view: MatchView): void {
    const pieces = view.spaces.map((sp) => (sp.ogres > 0 ? 'o' : sp.hasCastle ? 'c' : '-') + (sp.ogres > 0 || sp.hasCastle ? String(sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1) : '')).join(',');
    if (pieces === this.sentTilePieces) return;
    this.sentTilePieces = pieces;
    EventService.sendLocally(DcTilePiecesEvent, {pieces});
  }

  /** DcGameComponent -> here: which spaces have a 3D piece standing; re-renders so the 2D ogre / castle sprite shows exactly where no 3D piece stands. */
  @subscribe(DcPiecesStandingEvent, {execution: ExecuteOn.Everywhere})
  onPiecesStanding(payload: DcPiecesStandingPayload): void {
    const next: boolean[] = [];
    for (let k = 0; k < payload.standing.length; k++) next.push(payload.standing.charAt(k) === '1');
    let same = next.length === this.piecesStanding.length;
    for (let k = 0; same && k < next.length; k++) if (next[k] !== this.piecesStanding[k]) same = false;
    if (same) return;
    this.piecesStanding = next;
    if (this.match !== null) this.render();
  }

  /** Hides the HUD and shows the menu; the running match (if any) is discarded. */
  private goToMenu(): void {
    this.payoutDue = false;
    this.payoutDelay = -1;
    const left = this.run;
    if (left !== null && left.status === 'playing' && this.variant !== null && this.tut === null) {
      // leaving a run in progress keeps it: the Dungeon Run button continues it (the stored save already holds this state)
      this.pendingRun = left;
      setSavedRunPending(true);
      this.pendingMatch = this.liveSnap;
    }
    this.liveSnap = null;
    this.match = null;
    this.winJobs = [];
    this.endDrain = null;
    this.settledMatch = null;
    this.run = null;
    this.runCanAdvance = false;
    this.hideMap();
    this.clearMove();
    this.zoomLogged = false;
    this.manualZoom = null;
    this.tut = null;
    this.lesson = null;
    this.lessonLine = '';
    this.lessonLineLeft = 0;
    this.overlayCard = null;
    this.viewModel.coachShow = false;
    this.viewModel.lessonShow = false;
    setLessonCard(this.viewModel, false, null);
    this.viewModel.skipShow = false;
    this.viewModel.cardShow = false;
    this.popups = [];
    this.ended = false;
    this.halted = false;
    this.chooserOpen = false;
    this.leaveOpen = false;
    this.storeOn = false;
    this.achOn = false;
    this.recOn = false;
    this.viewModel.achShow = false;
    this.viewModel.recShow = false;
    this.viewModel.storeShow = false;
    this.viewModel.showLeave = false;
    this.viewModel.showEnd = false;
    this.viewModel.runEndShow = false;
    this.viewModel.chShow = false;
    this.chartKey = '';
    this.introActive = false;
    this.abortIntro();
    this.introFade = -1;
    this.introDelay = -1;
    this.fadeThenFinish = false;
    this.viewModel.hudOpacity = 1;
    if (this.customUi !== null) this.customUi.isVisible = false;
    EventService.sendLocally(DcShowMenuEvent, {});
  }

  /** Menu tapped on the match end panel. */
  private tapEndMenu(): void {
    if (!this.ended || this.endDrain !== null || this.stopOn || this.mapOn) return;
    this.goToMenu();
  }

  private tapMenuOpen(): void {
    if (this.match === null || this.ended || this.stopOn || this.mapOn) return;
    this.leaveOpen = true;
    this.refreshFx();
    this.viewModel.showLeave = true;
    this.render(); // full board while the Leave overlay is up
  }

  /** Copies the saved Music / Sound levels and Haptics state into the in-game menu's bindings. */
  private refreshFx(): void {
    this.viewModel.musicLevel = fxLevel('music');
    this.viewModel.sfxLevel = fxLevel('sfx');
    this.viewModel.musicLabel = fxLabel('music');
    this.viewModel.sfxLabel = fxLabel('sfx');
    this.viewModel.hapticsLabel = fxLabel('haptics');
  }

  private tapLeaveConfirm(): void {
    if (!this.leaveOpen) return;
    const t = this.tut;
    if (t !== null) {
      t.exit('exit');
      if (this.tutorialExited()) return;
    }
    this.goToMenu();
  }

  private tapLeaveStay(): void {
    this.leaveOpen = false;
    this.viewModel.showLeave = false;
    if (this.match !== null) this.render();
  }

  // ---- Run save (the string is built by core/runData encodeSave; DcGameComponent stores it) ----

  /** Sends the save: the profile plus the run in play (and its board snapshot). A snapshot that would not fit the storage limit is left out; its board accumulators (snap.a) go with it, so that board's gold/castle/ogre counts restart at 0 on resume. */
  private writeSave(run: RunState | null, snap: MatchSnapshot | null): void {
    try {
      let text = encodeSave(saveFromRun(this.profile, run, snap));
      if (snap !== null && JSON.stringify({v: 1, d: text}).length > SAVE_WRAPPED_MAX_CHARS) text = encodeSave(saveFromRun(this.profile, run, null));
      EventService.sendLocally(DcSaveWriteEvent, {json: text});
    } catch (e) {
      console.log(`[DcSave] hud write failed ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Saves the run in play at its position (no board snapshot). Scrimmage and tutorial have no run, so they never save. */
  private saveRun(): void {
    const run = this.run;
    if (run === null || run.status !== 'playing' || this.tut !== null) return;
    this.writeSave(run, null);
  }

  /** After an applied step of a run board: snapshot the match and save it with the run. The lesson board is scripted and is not snapshotted. */
  private saveStep(match: Match): void {
    const run = this.run;
    if (run === null || this.variant === null || this.tut !== null || this.lesson !== null || run.status !== 'playing' || run.position.phase !== 'match') return;
    let snap: MatchSnapshot | null = null;
    if (SAVE_SNAPSHOT_ENABLED) {
      try {
        this.flushOlderWinJobs(match);
        snap = snapshotMatch(match);
        snap.a = [this.boardGold, this.boardCastles, this.boardOgres];
        if (this.winRows !== null) snap.w = this.winRows.map((r) => [...r]);
      } catch (e) {
        console.log(`[DcSave] hud snapshot failed ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    this.liveSnap = snap;
    this.writeSave(run, snap);
  }

  /** DcGameComponent -> here: the stored save string. Only the first one is used. */
  @subscribe(DcSaveLoadedEvent, {execution: ExecuteOn.Everywhere})
  onSaveLoaded(p: DcSaveLoadedPayload): void {
    this.applySaveLoaded(p);
    if (this.achOn) this.applyAchievements();
    if (this.recOn) this.applyRecords();
    if (this.storeOn) this.applyStore(); // the store opened before the save arrived: show the loaded profile
  }

  private applySaveLoaded(p: DcSaveLoadedPayload): void {
    if (this.saveHandled) return;
    this.saveHandled = true;
    try {
      if (p.json.trim() === '') {
        console.log('[DcSave] hud ignored empty');
        // Nothing stored, and early writes were dropped: store the live run now.
        if (this.run !== null) this.saveAfterLateLoad();
        return;
      }
      const res = decodeSave(p.json);
      if (!res.ok) {
        console.log(`[DcSave] hud ignored ${res.reason}`);
        return;
      }
      if (this.sessionRunStarted && this.sessionEconomy) {
        console.log('[DcSave] hud ignored late load (this session already earned or spent)');
        this.mergeLateLoad(res.data.profile);
        return;
      }
      const profile = res.data.profile.lessonDone || !isLessonDone() ? res.data.profile : {...res.data.profile, lessonDone: true};
      this.profile = profile;
      setLessonDone(profile.lessonDone);
      const live = this.run;
      if (this.sessionRunStarted) {
        // late load, nothing earned or spent yet: the profile applies to the run already started, its own parts are dropped
        if (live !== null) {
          const skins = ['basic', ...profile.ownedPawnSkinIds.filter((id) => id !== 'basic')];
          this.run = {...live, gems: profile.gems, ownedItemIds: [...profile.ownedItemIds], ownedPawnSkinIds: skins, pawnSkinId: profile.pawnSkinId, runNo: profile.runsStarted};
        }
        console.log(`[DcSave] hud restored gems=${profile.gems} items=${profile.ownedItemIds.length} run=none`);
        // Early writes were dropped by the server, so store the live state now.
        if (this.run !== null) this.saveAfterLateLoad();
        return;
      }
      const run = res.data.run;
      const resumable = run !== null && run.status === 'playing' && run.position.phase !== 'done' ? run : null;
      this.pendingRun = resumable;
      setSavedRunPending(resumable !== null);
      this.pendingMatch = resumable !== null && resumable.position.phase === 'match' ? res.data.match : null;
      console.log(`[DcSave] hud restored gems=${profile.gems} items=${profile.ownedItemIds.length} run=${resumable === null ? 'none' : `board ${resumable.boardIndex}`}`);
    } catch (e) {
      console.log(`[DcSave] hud ignored ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** A load that arrived after this session earned or spent: add its gems once and union its owned items and skins (the loaded run is not taken). */
  private mergeLateLoad(loaded: Profile): void {
    if (this.lateMerged) return;
    this.lateMerged = true;
    const items = mergeItemIds(this.profile.ownedItemIds, loaded.ownedItemIds);
    const skins = [...this.profile.ownedPawnSkinIds];
    for (const id of loaded.ownedPawnSkinIds) if (!skins.includes(id)) skins.push(id);
    const cur = this.profile;
    this.profile = {
      ...cur, gems: cur.gems + loaded.gems, ownedItemIds: items, ownedPawnSkinIds: skins, lessonDone: cur.lessonDone || loaded.lessonDone,
      goldEarned: Math.max(cur.goldEarned, loaded.goldEarned), playSecs: Math.max(cur.playSecs, loaded.playSecs), knockouts: Math.max(cur.knockouts, loaded.knockouts),
      winStreak: Math.max(cur.winStreak, loaded.winStreak), bossesBeaten: cur.bossesBeaten | loaded.bossesBeaten, earnedAchievements: mergeAchievements(cur.earnedAchievements, loaded.earnedAchievements),
    };
    setLessonDone(this.profile.lessonDone);
    const live = this.run;
    if (live !== null) {
      const runItems = mergeItemIds(live.ownedItemIds, loaded.ownedItemIds);
      const runSkins = [...live.ownedPawnSkinIds];
      for (const id of loaded.ownedPawnSkinIds) if (id !== 'basic' && !runSkins.includes(id)) runSkins.push(id);
      this.run = {...live, gems: live.gems + loaded.gems, ownedItemIds: runItems, ownedPawnSkinIds: runSkins};
    }
    console.log(`[DcSave] hud merged late load gems=${loaded.gems} items=${loaded.ownedItemIds.length}`);
    this.saveAfterLateLoad();
  }

  /** Stores the state after a late load: a run still playing is saved with the profile; no run, or one already over, saves the profile alone (as runOnEnd does). */
  private saveAfterLateLoad(): void {
    const run = this.run;
    if (run !== null && run.status === 'playing') this.saveRun();
    else this.writeSave(null, null);
  }

  /** Continues a saved run at its position: the board (from its snapshot when there is one), the stop screen or the map. Returns false (nothing changed on screen) on error. */
  private resumeRun(run: RunState, snap: MatchSnapshot | null): boolean {
    try {
      this.run = run;
      this.sessionRunStarted = true;
      this.runCanAdvance = false;
      if (run.position.phase === 'match') {
        const setup = matchSetup(run, 0);
        const restored = snap !== null ? restoreMatch(snap, matchSkills(run)) : null;
        const variant: MatchVariant = {label: 'dungeon run', players: setup.players, config: setup.config, personas: setup.personas, skills: setup.skills ?? [], lessonBoard: restored === null && run.boardIndex === 1 && !isLessonDone()};
        this.logRunNode(run);
        console.log(`[DcSave] hud resume board=${run.boardIndex} snapshot=${restored !== null ? 'yes' : 'no'}`);
        this.startMatch(setup.players, variant, restored); // startMatch zeroes the board accumulators; a snapshot carries them back
        this.liveSnap = restored !== null ? snap : null;
        if (restored !== null && snap !== null && snap.a !== undefined) {
          this.boardGold = snap.a[0];
          this.boardCastles = snap.a[1];
          this.boardOgres = snap.a[2];
        }
        if (restored !== null && snap !== null && snap.w !== undefined) {
          this.winRows = snap.w.map((r) => [...r]); // the history carries on; a save without one stays untracked
          this.winQueuedRound = this.winRows.length > 0 ? (this.winRows[this.winRows.length - 1]![0] as number) : 0;
          this.winChanceHistory = expandWinChance(this.winRows);
          this.winIncomplete = this.winRows.some((r, i) => r[0] !== i + 1); // rounds lost with the unsaved queue: the trackers are skipped
        }
        const game = this.match !== null ? this.match.game : null;
        const human = this.match !== null ? this.match.humanSeat : 0;
        if (restored !== null && game !== null) this.boardSiegeWins = game.stats.siegeLog.filter((e) => e.att === human && e.win).length;
      } else {
        // between boards: the map or stop screen opens over a finished placeholder board
        console.log(`[DcSave] hud resume board=${run.boardIndex} phase=${run.position.phase}`);
        this.match =
          createMatch({seed: LATER_SEED_BASE, players: 2});
        this.players = 2;
        this.variant = null;
        this.tut = null;
        this.lesson = null;
        this.popups = [];
        this.ended = true;
        this.halted = false;
        this.introActive = false;
        this.sentTileOwners = '';
        this.sentTileKeys = '';
        this.sentTilePieces = '';
        this.piecesStanding = [];
        this.sentPawns = '';
        this.resendTicks = CAMERA_RESEND_TICKS;
        this.runContinue(true);
      }
      return true;
    } catch (e) {
      console.log(`[DcSave] hud resume failed ${e instanceof Error ? e.message : String(e)}`);
      this.run = null;
      return false;
    }
  }

  /** DcMenu -> here: Scrimmage tapped. players = opponents + 1. */
  @subscribe(DcStartScrimmageEvent, {execution: ExecuteOn.Everywhere})
  onStartScrimmage(p: DcStartScrimmagePayload): void {
    if (this.customUi === null) return;
    try {
      this.run = null;
      this.runCanAdvance = false;
      this.hideMap();
      const opponents = Math.min(3, Math.max(1, Math.floor(p.opponents)));
      this.startMatch(opponents + 1);
      this.customUi.isVisible = !this.introActive;
    } catch (e) {
      console.log(`[DcMenu] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** DcMenu -> here: Play or Tutorial tapped. Board one (see boardOneVariant); Play serves the lesson only until it was played once, Tutorial (p.tutorial) always starts a fresh run on the lesson and drops any saved run in progress. */
  @subscribe(DcStartDungeonRunEvent, {execution: ExecuteOn.Everywhere})
  onStartDungeonRun(p: DcStartDungeonRunPayload): void {
    if (this.customUi === null) return;
    try {
      this.run = null;
      const pending = p.tutorial ? null : this.pendingRun;
      const snap = p.tutorial ? null : this.pendingMatch;
      this.pendingRun = null;
      setSavedRunPending(false);
      this.pendingMatch = null;
      if (pending === null || !this.resumeRun(pending, snap)) {
        try {
          this.run = createRunFromProfile(newRunSeed(), this.profile);
          this.sessionRunStarted = true;
          console.log(`[DcRun] start seed=${this.run.seed} map=${this.run.mapId}`);
          this.logRunNode(this.run);
          this.saveRun();
        } catch (e) {
          console.log(`[DcRun] ERROR ${e instanceof Error ? e.message : String(e)}`);
        }
        const board = boardOneVariant(this.run, p.tutorial);
        this.startMatch(board.players, board);
      }
      this.customUi.isVisible = !this.introActive;
    } catch (e) {
      console.log(`[DcMenu] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** DcMenu -> here: Tutorial tapped. */
  @subscribe(DcStartTutorialEvent, {execution: ExecuteOn.Everywhere})
  onStartTutorial(): void {
    if (this.customUi === null) return;
    try {
      this.run = null;
      this.runCanAdvance = false;
      this.hideMap();
      this.startTutorial();
      this.customUi.isVisible = true;
    } catch (e) {
      console.log(`[DcTutorial] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  @subscribe(onStopCard0, {execution: ExecuteOn.Everywhere})
  handleStopCard0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapStopCard(0));
  }

  @subscribe(onStopCard1, {execution: ExecuteOn.Everywhere})
  handleStopCard1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapStopCard(1));
  }

  @subscribe(onStopCard2, {execution: ExecuteOn.Everywhere})
  handleStopCard2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapStopCard(2));
  }

  @subscribe(onStopCard3, {execution: ExecuteOn.Everywhere})
  handleStopCard3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapStopCard(3));
  }

  @subscribe(onStopPrimary, {execution: ExecuteOn.Everywhere})
  handleStopPrimary(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapStopPrimary());
  }

  @subscribe(onStopSecondary, {execution: ExecuteOn.Everywhere})
  handleStopSecondary(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapStopSecondary());
  }

  @subscribe(onMapPrimary, {execution: ExecuteOn.Everywhere})
  handleMapPrimary(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapPrimary());
  }

  @subscribe(onMapN0, {execution: ExecuteOn.Everywhere})
  handleMapN0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(0));
  }

  @subscribe(onMapN1, {execution: ExecuteOn.Everywhere})
  handleMapN1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(1));
  }

  @subscribe(onMapN2, {execution: ExecuteOn.Everywhere})
  handleMapN2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(2));
  }

  @subscribe(onMapN3, {execution: ExecuteOn.Everywhere})
  handleMapN3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(3));
  }

  @subscribe(onMapN4, {execution: ExecuteOn.Everywhere})
  handleMapN4(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(4));
  }

  @subscribe(onMapN5, {execution: ExecuteOn.Everywhere})
  handleMapN5(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(5));
  }

  @subscribe(onMapN6, {execution: ExecuteOn.Everywhere})
  handleMapN6(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(6));
  }

  @subscribe(onMapN7, {execution: ExecuteOn.Everywhere})
  handleMapN7(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(7));
  }

  @subscribe(onMapN8, {execution: ExecuteOn.Everywhere})
  handleMapN8(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(8));
  }

  @subscribe(onMapN9, {execution: ExecuteOn.Everywhere})
  handleMapN9(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(9));
  }

  @subscribe(onMapN10, {execution: ExecuteOn.Everywhere})
  handleMapN10(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(10));
  }

  @subscribe(onMapN11, {execution: ExecuteOn.Everywhere})
  handleMapN11(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapMapNode(11));
  }

  @subscribe(onPaceToggle, {execution: ExecuteOn.Everywhere})
  handlePaceToggle(): void {
    dcFeedback('buttonTap');
    this.guard(() => setPace(getPace() === 'fast' ? 'normal' : 'fast'));
  }

  @subscribe(onCoachNext, {execution: ExecuteOn.Everywhere})
  handleCoachNext(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapCoachNext());
  }

  @subscribe(onCoachSkip, {execution: ExecuteOn.Everywhere})
  handleCoachSkip(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapCoachSkip());
  }

  @subscribe(onCard0, {execution: ExecuteOn.Everywhere})
  handleCard0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapCard(0));
  }

  @subscribe(onCard1, {execution: ExecuteOn.Everywhere})
  handleCard1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapCard(1));
  }

  @subscribe(onCard2, {execution: ExecuteOn.Everywhere})
  handleCard2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapCard(2));
  }

  @subscribe(onZone0, {execution: ExecuteOn.Everywhere})
  handleZone0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(0));
  }

  @subscribe(onZone1, {execution: ExecuteOn.Everywhere})
  handleZone1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(1));
  }

  @subscribe(onZone2, {execution: ExecuteOn.Everywhere})
  handleZone2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(2));
  }

  @subscribe(onZone3, {execution: ExecuteOn.Everywhere})
  handleZone3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(3));
  }

  @subscribe(onZone4, {execution: ExecuteOn.Everywhere})
  handleZone4(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(4));
  }

  @subscribe(onZone5, {execution: ExecuteOn.Everywhere})
  handleZone5(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(5));
  }

  @subscribe(onZone6, {execution: ExecuteOn.Everywhere})
  handleZone6(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(6));
  }

  @subscribe(onZone7, {execution: ExecuteOn.Everywhere})
  handleZone7(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(7));
  }

  @subscribe(onZone8, {execution: ExecuteOn.Everywhere})
  handleZone8(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(8));
  }

  @subscribe(onZone9, {execution: ExecuteOn.Everywhere})
  handleZone9(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapZone(9));
  }

  @subscribe(onAct0, {execution: ExecuteOn.Everywhere})
  handleAct0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapAction(0));
  }

  @subscribe(onAct1, {execution: ExecuteOn.Everywhere})
  handleAct1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapAction(1));
  }

  @subscribe(onAct2, {execution: ExecuteOn.Everywhere})
  handleAct2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapAction(2));
  }

  @subscribe(onAct3, {execution: ExecuteOn.Everywhere})
  handleAct3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapAction(3));
  }

  @subscribe(onAct4, {execution: ExecuteOn.Everywhere})
  handleAct4(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapAction(4));
  }

  @subscribe(onAct5, {execution: ExecuteOn.Everywhere})
  handleAct5(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapAction(5));
  }

  @subscribe(onAct6, {execution: ExecuteOn.Everywhere})
  handleAct6(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapAction(6));
  }

  @subscribe(onBribeMinus, {execution: ExecuteOn.Everywhere})
  handleBribeMinus(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapBribe(-1));
  }

  @subscribe(onBribePlus, {execution: ExecuteOn.Everywhere})
  handleBribePlus(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapBribe(1));
  }

  @subscribe(onBribeAmount, {execution: ExecuteOn.Everywhere})
  handleBribeAmount(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapBribeAmount());
  }

  @subscribe(onChoose0, {execution: ExecuteOn.Everywhere})
  handleChoose0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(0));
  }

  @subscribe(onChoose1, {execution: ExecuteOn.Everywhere})
  handleChoose1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(1));
  }

  @subscribe(onChoose2, {execution: ExecuteOn.Everywhere})
  handleChoose2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(2));
  }

  @subscribe(onChoose3, {execution: ExecuteOn.Everywhere})
  handleChoose3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(3));
  }

  @subscribe(onChoose4, {execution: ExecuteOn.Everywhere})
  handleChoose4(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(4));
  }

  @subscribe(onChoose5, {execution: ExecuteOn.Everywhere})
  handleChoose5(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(5));
  }

  @subscribe(onChoose6, {execution: ExecuteOn.Everywhere})
  handleChoose6(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(6));
  }

  @subscribe(onChoose7, {execution: ExecuteOn.Everywhere})
  handleChoose7(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChoose(7));
  }

  @subscribe(onChooserMore, {execution: ExecuteOn.Everywhere})
  handleChooserMore(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChooserMore());
  }

  @subscribe(onChooserBack, {execution: ExecuteOn.Everywhere})
  handleChooserBack(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapChooserBack());
  }

  @subscribe(onPickTile0, {execution: ExecuteOn.Everywhere})
  handleOnPickTile0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(0));
  }

  @subscribe(onPickTile1, {execution: ExecuteOn.Everywhere})
  handleOnPickTile1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(1));
  }

  @subscribe(onPickTile2, {execution: ExecuteOn.Everywhere})
  handleOnPickTile2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(2));
  }

  @subscribe(onPickTile3, {execution: ExecuteOn.Everywhere})
  handleOnPickTile3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(3));
  }

  @subscribe(onPickTile4, {execution: ExecuteOn.Everywhere})
  handleOnPickTile4(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(4));
  }

  @subscribe(onPickTile5, {execution: ExecuteOn.Everywhere})
  handleOnPickTile5(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(5));
  }

  @subscribe(onPickTile6, {execution: ExecuteOn.Everywhere})
  handleOnPickTile6(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(6));
  }

  @subscribe(onPickTile7, {execution: ExecuteOn.Everywhere})
  handleOnPickTile7(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(7));
  }

  @subscribe(onPickTile8, {execution: ExecuteOn.Everywhere})
  handleOnPickTile8(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(8));
  }

  @subscribe(onPickTile9, {execution: ExecuteOn.Everywhere})
  handleOnPickTile9(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(9));
  }

  @subscribe(onPickTile10, {execution: ExecuteOn.Everywhere})
  handleOnPickTile10(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(10));
  }

  @subscribe(onPickTile11, {execution: ExecuteOn.Everywhere})
  handleOnPickTile11(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(11));
  }

  @subscribe(onPickTile12, {execution: ExecuteOn.Everywhere})
  handleOnPickTile12(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(12));
  }

  @subscribe(onPickTile13, {execution: ExecuteOn.Everywhere})
  handleOnPickTile13(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(13));
  }

  @subscribe(onPickTile14, {execution: ExecuteOn.Everywhere})
  handleOnPickTile14(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(14));
  }

  @subscribe(onPickTile15, {execution: ExecuteOn.Everywhere})
  handleOnPickTile15(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(15));
  }

  @subscribe(onPickTile16, {execution: ExecuteOn.Everywhere})
  handleOnPickTile16(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(16));
  }

  @subscribe(onPickTile17, {execution: ExecuteOn.Everywhere})
  handleOnPickTile17(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(17));
  }

  @subscribe(onPickTile18, {execution: ExecuteOn.Everywhere})
  handleOnPickTile18(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(18));
  }

  @subscribe(onPickTile19, {execution: ExecuteOn.Everywhere})
  handleOnPickTile19(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickTile(19));
  }

  @subscribe(onPickRow0, {execution: ExecuteOn.Everywhere})
  handleOnPickRow0(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickRow(0));
  }

  @subscribe(onPickRow1, {execution: ExecuteOn.Everywhere})
  handleOnPickRow1(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickRow(1));
  }

  @subscribe(onPickRow2, {execution: ExecuteOn.Everywhere})
  handleOnPickRow2(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickRow(2));
  }

  @subscribe(onPickRow3, {execution: ExecuteOn.Everywhere})
  handleOnPickRow3(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickRow(3));
  }

  @subscribe(onPickCancel, {execution: ExecuteOn.Everywhere})
  handleOnPickCancel(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPickCancel());
  }

  @subscribe(onPopupContinue, {execution: ExecuteOn.Everywhere})
  handlePopupContinue(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPopup());
  }

  @subscribe(onLessonCardOk, {execution: ExecuteOn.Everywhere})
  handleLessonCardOk(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapLessonCardOk());
  }

  @subscribe(onPlayAgain, {execution: ExecuteOn.Everywhere})
  handlePlayAgain(): void {
    dcFeedback('buttonTap');
    this.guard(() => this.tapPlayAgain());
  }

  @subscribe(onEndMenu, {execution: ExecuteOn.Everywhere})
  handleEndMenu(): void {
    dcFeedback('buttonTap');
    this.guardMenu(() => this.tapEndMenu());
  }

  @subscribe(onAchMore, {execution: ExecuteOn.Everywhere})
  handleAchMore(): void {
    this.guardMenu(() => this.tapAchMore());
  }

  @subscribe(onAchBack, {execution: ExecuteOn.Everywhere})
  handleAchBack(): void {
    this.guardMenu(() => this.tapAchBack());
  }

  @subscribe(onRecBack, {execution: ExecuteOn.Everywhere})
  handleRecBack(): void {
    this.guardMenu(() => this.tapRecBack());
  }

  @subscribe(onStoreTabUp, {execution: ExecuteOn.Everywhere})
  handleStoreTabUp(): void {
    this.guardMenu(() => this.tapStoreTab(STORE_TAB_UPGRADES));
  }

  @subscribe(onStoreTabAv, {execution: ExecuteOn.Everywhere})
  handleStoreTabAv(): void {
    this.guardMenu(() => this.tapStoreTab(STORE_TAB_AVATARS));
  }

  @subscribe(onStoreBack, {execution: ExecuteOn.Everywhere})
  handleStoreBack(): void {
    this.guardMenu(() => this.tapStoreBack());
  }

  @subscribe(onStoreBuy0, {execution: ExecuteOn.Everywhere})
  handleStoreBuy0(): void {
    this.guardMenu(() => this.tapStoreBuy(0));
  }

  @subscribe(onStoreBuy1, {execution: ExecuteOn.Everywhere})
  handleStoreBuy1(): void {
    this.guardMenu(() => this.tapStoreBuy(1));
  }

  @subscribe(onStoreBuy2, {execution: ExecuteOn.Everywhere})
  handleStoreBuy2(): void {
    this.guardMenu(() => this.tapStoreBuy(2));
  }

  @subscribe(onStoreBuy3, {execution: ExecuteOn.Everywhere})
  handleStoreBuy3(): void {
    this.guardMenu(() => this.tapStoreBuy(3));
  }

  @subscribe(onStoreBuy4, {execution: ExecuteOn.Everywhere})
  handleStoreBuy4(): void {
    this.guardMenu(() => this.tapStoreBuy(4));
  }

  @subscribe(onStoreBuy5, {execution: ExecuteOn.Everywhere})
  handleStoreBuy5(): void {
    this.guardMenu(() => this.tapStoreBuy(5));
  }

  @subscribe(onStoreBuy6, {execution: ExecuteOn.Everywhere})
  handleStoreBuy6(): void {
    this.guardMenu(() => this.tapStoreBuy(6));
  }

  @subscribe(onStoreBuy7, {execution: ExecuteOn.Everywhere})
  handleStoreBuy7(): void {
    this.guardMenu(() => this.tapStoreBuy(7));
  }

  @subscribe(onStoreBuy8, {execution: ExecuteOn.Everywhere})
  handleStoreBuy8(): void {
    this.guardMenu(() => this.tapStoreBuy(8));
  }

  @subscribe(onStoreBuy9, {execution: ExecuteOn.Everywhere})
  handleStoreBuy9(): void {
    this.guardMenu(() => this.tapStoreBuy(9));
  }

  @subscribe(onMenuOpen, {execution: ExecuteOn.Everywhere})
  handleMenuOpen(): void {
    dcFeedback('buttonTap');
    this.guardMenu(() => this.tapMenuOpen());
  }

  @subscribe(onLeaveConfirm, {execution: ExecuteOn.Everywhere})
  handleLeaveConfirm(): void {
    dcFeedback('buttonTap');
    this.guardMenu(() => this.tapLeaveConfirm());
  }

  @subscribe(onLeaveStay, {execution: ExecuteOn.Everywhere})
  handleLeaveStay(): void {
    dcFeedback('buttonTap');
    this.guardMenu(() => this.tapLeaveStay());
  }

  @subscribe(onHudMusicLevel, {execution: ExecuteOn.Everywhere})
  handleHudMusicLevel(payload: DcHudLevelPayload): void {
    this.guardMenu(() => setFxLevel('music', parseFloat(payload.parameter)));
  }

  @subscribe(onHudSfxLevel, {execution: ExecuteOn.Everywhere})
  handleHudSfxLevel(payload: DcHudLevelPayload): void {
    const before = fxLevel('sfx');
    this.guardMenu(() => setFxLevel('sfx', parseFloat(payload.parameter)));
    if (fxLevel('sfx') !== before) dcFeedback('buttonTap', {}); // a click at the new level, so the player hears it
  }

  @subscribe(onHudToggleHaptics, {execution: ExecuteOn.Everywhere})
  handleHudToggleHaptics(): void {
    this.guardMenu(() => toggleFx('haptics'));
    dcFeedback('buttonTap'); // after the toggle, so turning haptics on answers with the click
  }
}
