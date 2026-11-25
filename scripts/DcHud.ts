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
  CustomUiComponent,
  EventService,
  ExecuteOn,
  NetworkingService,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  UiEvent,
  UiViewModel,
  component,
  subscribe,
  uiViewModel,
} from 'meta/worlds';
import type {Maybe, OnWorldUpdateEventPayload, TextureAsset} from 'meta/worlds';
import {dcTexture} from './DcAssets';
import {DcShowMenuEvent, DcStartScrimmageEvent, DcStartTutorialEvent, getPace, markTutorialHandled, onPaceChanged, paceLabel, setPace} from './DcMenu';
import type {DcStartScrimmagePayload} from './DcMenu';
import {GAME_DATA} from './core/data';
import {applyHuman, createMatch, drainEvents, humanOptions, matchResult, stepAi, whoActs} from './core/matchController';
import type {Match, MatchEvent} from './core/matchController';
import {buildMatchView, cardSpriteKey} from './core/matchView';
import type {MatchView, SpaceView} from './core/matchView';
import type {Intent, LegalIntent, Seat} from './core/types';
import {confirmSkipCard} from './core/tutorial/coach-text';
import type {TutorialCard} from './core/tutorial/coach-text';
import {memoryStorage} from './core/tutorial/controller';
import {clearProgress, resumeCard, startTutorialSession} from './core/tutorial/session';
import type {TutorialSession} from './core/tutorial/session';

/** The fixed opening of the FIRST scrimmage started in a session, one entry per player count (2 to 4).
 *  Chosen by simulation on 2026-11-25 (seeds 1..20000 per player count): with five different AI personas standing in for the human, each seed gives a win in 5 of 5 runs, no early knockout, and a won bribe, a completed set, a toll received and a siege chance within the first 8 rounds. Runner-ups: 2p 23, 60; 3p 44, 69; 4p 100, 124. Re-run the search if LIVE_MATCH_CONFIG, the AI or the default opponent line-up changes. */
interface ScrimmageOpening {
  players: number;
  seed: number;
  diceQueue?: readonly number[];
}
const SCRIMMAGE_OPENINGS: readonly ScrimmageOpening[] = [
  {players: 2, seed: 13},
  {players: 3, seed: 33},
  {players: 4, seed: 15},
];
/** Later scrimmages in the same session use seed = this base + matches started so far (no Math.random). */
const LATER_SEED_BASE = 20000;
/** Seconds between AI actions. */
const STEP_SECONDS = 0.6;
/** Fast pace: seconds a scrimmage event popup stays before it dismisses itself. */
const FAST_POPUP_SECONDS = 1.2;
/** Safety stop: a match never needs this many intents. */
const MAX_STEPS = 5000;
/** Chooser rows per page (the XAML pool size). */
const CHOOSER_ROWS = 8;

const onAct0 = new UiEvent('DcHud-onAct0');
const onAct1 = new UiEvent('DcHud-onAct1');
const onAct2 = new UiEvent('DcHud-onAct2');
const onAct3 = new UiEvent('DcHud-onAct3');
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
const onPopupContinue = new UiEvent('DcHud-onPopupContinue');
const onPlayAgain = new UiEvent('DcHud-onPlayAgain');
const onEndMenu = new UiEvent('DcHud-onEndMenu');
const onMenuOpen = new UiEvent('DcHud-onMenuOpen');
const onLeaveConfirm = new UiEvent('DcHud-onLeaveConfirm');
const onLeaveStay = new UiEvent('DcHud-onLeaveStay');
const onCoachNext = new UiEvent('DcHud-onCoachNext');
const onCoachSkip = new UiEvent('DcHud-onCoachSkip');
const onCard0 = new UiEvent('DcHud-onCard0');
const onCard1 = new UiEvent('DcHud-onCard1');
const onCard2 = new UiEvent('DcHud-onCard2');
const onPaceToggle = new UiEvent('DcHud-onPaceToggle');

/** Tutorial progress lasts for the session (in-memory only; nothing is persisted yet). */
const TUTORIAL_STORAGE = memoryStorage();
/** Vertical position of the coach panel (design px): above the action zone, at the top of the board, or beside the chooser. */
const COACH_Y_BOTTOM = 1590;
const COACH_Y_TOP = 570;
const COACH_Y_MID = 1230;


@uiViewModel()
export class DcHudViewModel extends UiViewModel {
  public roundText: string = '';
  public turnText: string = '';
  public statusText: string = '';
  public tickerText: string = '';
  public ogreImage: Maybe<TextureAsset> = null;
  public castleImage: Maybe<TextureAsset> = null;
  public pawnImage: Maybe<TextureAsset> = null;
  public p0Show: boolean = false;
  public p0Name: string = '';
  public p0Gold: string = '';
  public p0Sets: string = '';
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
  public p3Turn: boolean = false;
  public p3Opacity: number = 1;
  public p3C0: boolean = false;
  public p3C1: boolean = false;
  public p3C2: boolean = false;
  public p3C3: boolean = false;
  public s0Card: Maybe<TextureAsset> = null;
  public s0Name: string = '';
  public s0L1: string = '';
  public s0L2: string = '';
  public s0Here: boolean = false;
  public s0Ogre: boolean = false;
  public s0Castle: boolean = false;
  public s0O0: boolean = false;
  public s0O1: boolean = false;
  public s0O2: boolean = false;
  public s0O3: boolean = false;
  public s0P0: boolean = false;
  public s0P1: boolean = false;
  public s0P2: boolean = false;
  public s0P3: boolean = false;
  public s1Card: Maybe<TextureAsset> = null;
  public s1Name: string = '';
  public s1L1: string = '';
  public s1L2: string = '';
  public s1Here: boolean = false;
  public s1Ogre: boolean = false;
  public s1Castle: boolean = false;
  public s1O0: boolean = false;
  public s1O1: boolean = false;
  public s1O2: boolean = false;
  public s1O3: boolean = false;
  public s1P0: boolean = false;
  public s1P1: boolean = false;
  public s1P2: boolean = false;
  public s1P3: boolean = false;
  public s2Card: Maybe<TextureAsset> = null;
  public s2Name: string = '';
  public s2L1: string = '';
  public s2L2: string = '';
  public s2Here: boolean = false;
  public s2Ogre: boolean = false;
  public s2Castle: boolean = false;
  public s2O0: boolean = false;
  public s2O1: boolean = false;
  public s2O2: boolean = false;
  public s2O3: boolean = false;
  public s2P0: boolean = false;
  public s2P1: boolean = false;
  public s2P2: boolean = false;
  public s2P3: boolean = false;
  public s3Card: Maybe<TextureAsset> = null;
  public s3Name: string = '';
  public s3L1: string = '';
  public s3L2: string = '';
  public s3Here: boolean = false;
  public s3Ogre: boolean = false;
  public s3Castle: boolean = false;
  public s3O0: boolean = false;
  public s3O1: boolean = false;
  public s3O2: boolean = false;
  public s3O3: boolean = false;
  public s3P0: boolean = false;
  public s3P1: boolean = false;
  public s3P2: boolean = false;
  public s3P3: boolean = false;
  public s4Card: Maybe<TextureAsset> = null;
  public s4Name: string = '';
  public s4L1: string = '';
  public s4L2: string = '';
  public s4Here: boolean = false;
  public s4Ogre: boolean = false;
  public s4Castle: boolean = false;
  public s4O0: boolean = false;
  public s4O1: boolean = false;
  public s4O2: boolean = false;
  public s4O3: boolean = false;
  public s4P0: boolean = false;
  public s4P1: boolean = false;
  public s4P2: boolean = false;
  public s4P3: boolean = false;
  public s5Card: Maybe<TextureAsset> = null;
  public s5Name: string = '';
  public s5L1: string = '';
  public s5L2: string = '';
  public s5Here: boolean = false;
  public s5Ogre: boolean = false;
  public s5Castle: boolean = false;
  public s5O0: boolean = false;
  public s5O1: boolean = false;
  public s5O2: boolean = false;
  public s5O3: boolean = false;
  public s5P0: boolean = false;
  public s5P1: boolean = false;
  public s5P2: boolean = false;
  public s5P3: boolean = false;
  public s6Card: Maybe<TextureAsset> = null;
  public s6Name: string = '';
  public s6L1: string = '';
  public s6L2: string = '';
  public s6Here: boolean = false;
  public s6Ogre: boolean = false;
  public s6Castle: boolean = false;
  public s6O0: boolean = false;
  public s6O1: boolean = false;
  public s6O2: boolean = false;
  public s6O3: boolean = false;
  public s6P0: boolean = false;
  public s6P1: boolean = false;
  public s6P2: boolean = false;
  public s6P3: boolean = false;
  public s7Card: Maybe<TextureAsset> = null;
  public s7Name: string = '';
  public s7L1: string = '';
  public s7L2: string = '';
  public s7Here: boolean = false;
  public s7Ogre: boolean = false;
  public s7Castle: boolean = false;
  public s7O0: boolean = false;
  public s7O1: boolean = false;
  public s7O2: boolean = false;
  public s7O3: boolean = false;
  public s7P0: boolean = false;
  public s7P1: boolean = false;
  public s7P2: boolean = false;
  public s7P3: boolean = false;
  public s8Card: Maybe<TextureAsset> = null;
  public s8Name: string = '';
  public s8L1: string = '';
  public s8L2: string = '';
  public s8Here: boolean = false;
  public s8Ogre: boolean = false;
  public s8Castle: boolean = false;
  public s8O0: boolean = false;
  public s8O1: boolean = false;
  public s8O2: boolean = false;
  public s8O3: boolean = false;
  public s8P0: boolean = false;
  public s8P1: boolean = false;
  public s8P2: boolean = false;
  public s8P3: boolean = false;
  public s9Card: Maybe<TextureAsset> = null;
  public s9Name: string = '';
  public s9L1: string = '';
  public s9L2: string = '';
  public s9Here: boolean = false;
  public s9Ogre: boolean = false;
  public s9Castle: boolean = false;
  public s9O0: boolean = false;
  public s9O1: boolean = false;
  public s9O2: boolean = false;
  public s9O3: boolean = false;
  public s9P0: boolean = false;
  public s9P1: boolean = false;
  public s9P2: boolean = false;
  public s9P3: boolean = false;
  public s10Card: Maybe<TextureAsset> = null;
  public s10Name: string = '';
  public s10L1: string = '';
  public s10L2: string = '';
  public s10Here: boolean = false;
  public s10Ogre: boolean = false;
  public s10Castle: boolean = false;
  public s10O0: boolean = false;
  public s10O1: boolean = false;
  public s10O2: boolean = false;
  public s10O3: boolean = false;
  public s10P0: boolean = false;
  public s10P1: boolean = false;
  public s10P2: boolean = false;
  public s10P3: boolean = false;
  public s11Card: Maybe<TextureAsset> = null;
  public s11Name: string = '';
  public s11L1: string = '';
  public s11L2: string = '';
  public s11Here: boolean = false;
  public s11Ogre: boolean = false;
  public s11Castle: boolean = false;
  public s11O0: boolean = false;
  public s11O1: boolean = false;
  public s11O2: boolean = false;
  public s11O3: boolean = false;
  public s11P0: boolean = false;
  public s11P1: boolean = false;
  public s11P2: boolean = false;
  public s11P3: boolean = false;
  public s12Card: Maybe<TextureAsset> = null;
  public s12Name: string = '';
  public s12L1: string = '';
  public s12L2: string = '';
  public s12Here: boolean = false;
  public s12Ogre: boolean = false;
  public s12Castle: boolean = false;
  public s12O0: boolean = false;
  public s12O1: boolean = false;
  public s12O2: boolean = false;
  public s12O3: boolean = false;
  public s12P0: boolean = false;
  public s12P1: boolean = false;
  public s12P2: boolean = false;
  public s12P3: boolean = false;
  public s13Card: Maybe<TextureAsset> = null;
  public s13Name: string = '';
  public s13L1: string = '';
  public s13L2: string = '';
  public s13Here: boolean = false;
  public s13Ogre: boolean = false;
  public s13Castle: boolean = false;
  public s13O0: boolean = false;
  public s13O1: boolean = false;
  public s13O2: boolean = false;
  public s13O3: boolean = false;
  public s13P0: boolean = false;
  public s13P1: boolean = false;
  public s13P2: boolean = false;
  public s13P3: boolean = false;
  public s14Card: Maybe<TextureAsset> = null;
  public s14Name: string = '';
  public s14L1: string = '';
  public s14L2: string = '';
  public s14Here: boolean = false;
  public s14Ogre: boolean = false;
  public s14Castle: boolean = false;
  public s14O0: boolean = false;
  public s14O1: boolean = false;
  public s14O2: boolean = false;
  public s14O3: boolean = false;
  public s14P0: boolean = false;
  public s14P1: boolean = false;
  public s14P2: boolean = false;
  public s14P3: boolean = false;
  public s15Card: Maybe<TextureAsset> = null;
  public s15Name: string = '';
  public s15L1: string = '';
  public s15L2: string = '';
  public s15Here: boolean = false;
  public s15Ogre: boolean = false;
  public s15Castle: boolean = false;
  public s15O0: boolean = false;
  public s15O1: boolean = false;
  public s15O2: boolean = false;
  public s15O3: boolean = false;
  public s15P0: boolean = false;
  public s15P1: boolean = false;
  public s15P2: boolean = false;
  public s15P3: boolean = false;
  public s16Card: Maybe<TextureAsset> = null;
  public s16Name: string = '';
  public s16L1: string = '';
  public s16L2: string = '';
  public s16Here: boolean = false;
  public s16Ogre: boolean = false;
  public s16Castle: boolean = false;
  public s16O0: boolean = false;
  public s16O1: boolean = false;
  public s16O2: boolean = false;
  public s16O3: boolean = false;
  public s16P0: boolean = false;
  public s16P1: boolean = false;
  public s16P2: boolean = false;
  public s16P3: boolean = false;
  public s17Card: Maybe<TextureAsset> = null;
  public s17Name: string = '';
  public s17L1: string = '';
  public s17L2: string = '';
  public s17Here: boolean = false;
  public s17Ogre: boolean = false;
  public s17Castle: boolean = false;
  public s17O0: boolean = false;
  public s17O1: boolean = false;
  public s17O2: boolean = false;
  public s17O3: boolean = false;
  public s17P0: boolean = false;
  public s17P1: boolean = false;
  public s17P2: boolean = false;
  public s17P3: boolean = false;
  public s18Card: Maybe<TextureAsset> = null;
  public s18Name: string = '';
  public s18L1: string = '';
  public s18L2: string = '';
  public s18Here: boolean = false;
  public s18Ogre: boolean = false;
  public s18Castle: boolean = false;
  public s18O0: boolean = false;
  public s18O1: boolean = false;
  public s18O2: boolean = false;
  public s18O3: boolean = false;
  public s18P0: boolean = false;
  public s18P1: boolean = false;
  public s18P2: boolean = false;
  public s18P3: boolean = false;
  public s19Card: Maybe<TextureAsset> = null;
  public s19Name: string = '';
  public s19L1: string = '';
  public s19L2: string = '';
  public s19Here: boolean = false;
  public s19Ogre: boolean = false;
  public s19Castle: boolean = false;
  public s19O0: boolean = false;
  public s19O1: boolean = false;
  public s19O2: boolean = false;
  public s19O3: boolean = false;
  public s19P0: boolean = false;
  public s19P1: boolean = false;
  public s19P2: boolean = false;
  public s19P3: boolean = false;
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
  public showEnd: boolean = false;
  public showLeave: boolean = false;
  public endTitle: string = '';
  public endReason: string = '';
  public endL0: string = '';
  public endL1: string = '';
  public endL2: string = '';
  public endL3: string = '';
  public a0Show: boolean = false;
  public a0Text: string = '';
  public a0W: number = 510;
  public a0H: number = 120;
  public a1Show: boolean = false;
  public a1Text: string = '';
  public a1W: number = 510;
  public a1H: number = 120;
  public a2Show: boolean = false;
  public a2Text: string = '';
  public a2W: number = 510;
  public a2H: number = 120;
  public a3Show: boolean = false;
  public a3Text: string = '';
  public a3W: number = 510;
  public a3H: number = 120;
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
  public a1Hl: boolean = false;
  public a2Hl: boolean = false;
  public a3Hl: boolean = false;
  public c0Hl: boolean = false;
  public c1Hl: boolean = false;
  public c2Hl: boolean = false;
  public c3Hl: boolean = false;
  public c4Hl: boolean = false;
  public c5Hl: boolean = false;
  public c6Hl: boolean = false;
  public c7Hl: boolean = false;
  /** Tap commands: XAML Buttons bind Command="{Binding events.onX}" (JungleSwing GameOverScreen pattern). */
  override readonly events = {
    onAct0,
    onAct1,
    onAct2,
    onAct3,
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
    onPopupContinue,
    onPlayAgain,
    onEndMenu,
    onMenuOpen,
    onLeaveConfirm,
    onLeaveStay,
    onCoachNext,
    onCoachSkip,
    onCard0,
    onCard1,
    onCard2,
    onPaceToggle,
  };
}

function colorIndex(hex: string): number {
  return GAME_DATA.playerColors.indexOf(hex);
}

function plain(s: string): string {
  return s.replace(/−/g, '-').replace(/’/g, "'");
}

function slotText(view: MatchView, sp: SpaceView): {l1: string; l2: string} {
  const l1 = sp.priceText ?? (sp.sideText !== null ? plain(sp.sideText) : '');
  let l2 = '';
  if (sp.ownerName !== null) l2 = `${sp.ownerName}  ${sp.tollText ?? ''}`;
  else if (sp.bribe !== null) l2 = `Bribe ${sp.bribe.amount} ${view.seats[sp.bribe.seat]?.name ?? ''}`;
  else if (sp.tollText !== null) l2 = sp.tollText;
  return {l1, l2};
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
  sets: Record<string, {name: string}>;
  moneyPrefix: string;
  moneySuffix: string;
  unit: string;
};

function money(n: number): string {
  return `${EDITION.moneyPrefix}${n}${EDITION.moneySuffix}`;
}

function setNameOf(g: string): string {
  return plain(EDITION.sets[g]?.name ?? g);
}

/** One event in words, or '' when it is not worth a ticker line. */
function describeEvent(match: Match, m: MatchEvent): string {
  const n = (seat: number | null): string => (seat === null ? 'nobody' : (match.game.players[seat]?.name ?? '?'));
  const setName = setNameOf;
  const you = (seat: number | null): boolean => seat !== null && seat === match.humanSeat;
  const e = m.event;
  switch (e.type) {
    case 'rolled':
      return `${n(e.seat)} rolled ${e.total}`;
    case 'moved':
      return `${n(e.seat)} moved to space ${e.to}`;
    case 'bribed':
      return `${n(e.seat)} bribed ${e.amount} for ${setName(e.set)}`;
    case 'bribe_raised':
      return `${n(e.seat)} outbid ${n(e.previous)} for ${setName(e.set)} (${e.amount})`;
    case 'bought':
      return `${n(e.seat)} bought ${setName(e.set)} for ${e.price}`;
    case 'toll_paid':
      return `${n(e.seat)} paid ${e.amount} toll to ${n(e.owner)}`;
    case 'grace':
      return `${n(e.seat)} ${you(e.seat) ? 'were' : 'was'} spared a toll by ${n(e.owner)}`;
    case 'lucky':
      return `${n(e.seat)} found ${e.amount} gold`;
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
      return `${n(e.seat)} doublecrossed ${setName(e.set)} (${e.outcome === 'set_lost' ? 'set lost' : 'ogre lost'})`;
    case 'siege':
      return `${n(e.seat)} besieged ${n(e.defender)} (${setName(e.from)} against ${setName(e.to)}): ${e.win ? 'won' : 'failed'}`;
    case 'phase_ended':
      return e.settled.length === 0 ? '' : `Bribes settled: ${e.settled.map((s) => `${n(s.who)} won ${setName(s.set)} for ${s.amount}`).join(', ')}`;
    case 'knocked_out':
      return `${n(e.seat)} ${you(e.seat) ? 'are' : 'is'} knocked out`;
    case 'timed_out':
      return `${n(e.seat)} ran out of time`;
    case 'game_over':
      return 'Game over';
    default:
      return '';
  }
}

function pushView(vm: DcHudViewModel, view: MatchView): void {
  vm.roundText = view.header.roundText;
  vm.turnText = plain(view.header.phaseText !== '' ? `${view.header.turnText}  ${view.header.phaseText}` : view.header.turnText);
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
      const sp = view.spaces[0]!;
      const t = slotText(view, sp);
      vm.s0Card = dcTexture(sp.cardKey);
      vm.s0Name = sp.name;
      vm.s0L1 = t.l1;
      vm.s0L2 = t.l2;
      vm.s0Here = sp.isCurrentPlayerHere;
      vm.s0Ogre = sp.ogres > 0;
      vm.s0Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s0O0 = o === 0;
      vm.s0O1 = o === 1;
      vm.s0O2 = o === 2;
      vm.s0O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s0P0 = pw[0];
      vm.s0P1 = pw[1];
      vm.s0P2 = pw[2];
      vm.s0P3 = pw[3];
    }
    {
      const sp = view.spaces[1]!;
      const t = slotText(view, sp);
      vm.s1Card = dcTexture(sp.cardKey);
      vm.s1Name = sp.name;
      vm.s1L1 = t.l1;
      vm.s1L2 = t.l2;
      vm.s1Here = sp.isCurrentPlayerHere;
      vm.s1Ogre = sp.ogres > 0;
      vm.s1Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s1O0 = o === 0;
      vm.s1O1 = o === 1;
      vm.s1O2 = o === 2;
      vm.s1O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s1P0 = pw[0];
      vm.s1P1 = pw[1];
      vm.s1P2 = pw[2];
      vm.s1P3 = pw[3];
    }
    {
      const sp = view.spaces[2]!;
      const t = slotText(view, sp);
      vm.s2Card = dcTexture(sp.cardKey);
      vm.s2Name = sp.name;
      vm.s2L1 = t.l1;
      vm.s2L2 = t.l2;
      vm.s2Here = sp.isCurrentPlayerHere;
      vm.s2Ogre = sp.ogres > 0;
      vm.s2Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s2O0 = o === 0;
      vm.s2O1 = o === 1;
      vm.s2O2 = o === 2;
      vm.s2O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s2P0 = pw[0];
      vm.s2P1 = pw[1];
      vm.s2P2 = pw[2];
      vm.s2P3 = pw[3];
    }
    {
      const sp = view.spaces[3]!;
      const t = slotText(view, sp);
      vm.s3Card = dcTexture(sp.cardKey);
      vm.s3Name = sp.name;
      vm.s3L1 = t.l1;
      vm.s3L2 = t.l2;
      vm.s3Here = sp.isCurrentPlayerHere;
      vm.s3Ogre = sp.ogres > 0;
      vm.s3Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s3O0 = o === 0;
      vm.s3O1 = o === 1;
      vm.s3O2 = o === 2;
      vm.s3O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s3P0 = pw[0];
      vm.s3P1 = pw[1];
      vm.s3P2 = pw[2];
      vm.s3P3 = pw[3];
    }
    {
      const sp = view.spaces[4]!;
      const t = slotText(view, sp);
      vm.s4Card = dcTexture(sp.cardKey);
      vm.s4Name = sp.name;
      vm.s4L1 = t.l1;
      vm.s4L2 = t.l2;
      vm.s4Here = sp.isCurrentPlayerHere;
      vm.s4Ogre = sp.ogres > 0;
      vm.s4Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s4O0 = o === 0;
      vm.s4O1 = o === 1;
      vm.s4O2 = o === 2;
      vm.s4O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s4P0 = pw[0];
      vm.s4P1 = pw[1];
      vm.s4P2 = pw[2];
      vm.s4P3 = pw[3];
    }
    {
      const sp = view.spaces[5]!;
      const t = slotText(view, sp);
      vm.s5Card = dcTexture(sp.cardKey);
      vm.s5Name = sp.name;
      vm.s5L1 = t.l1;
      vm.s5L2 = t.l2;
      vm.s5Here = sp.isCurrentPlayerHere;
      vm.s5Ogre = sp.ogres > 0;
      vm.s5Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s5O0 = o === 0;
      vm.s5O1 = o === 1;
      vm.s5O2 = o === 2;
      vm.s5O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s5P0 = pw[0];
      vm.s5P1 = pw[1];
      vm.s5P2 = pw[2];
      vm.s5P3 = pw[3];
    }
    {
      const sp = view.spaces[6]!;
      const t = slotText(view, sp);
      vm.s6Card = dcTexture(sp.cardKey);
      vm.s6Name = sp.name;
      vm.s6L1 = t.l1;
      vm.s6L2 = t.l2;
      vm.s6Here = sp.isCurrentPlayerHere;
      vm.s6Ogre = sp.ogres > 0;
      vm.s6Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s6O0 = o === 0;
      vm.s6O1 = o === 1;
      vm.s6O2 = o === 2;
      vm.s6O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s6P0 = pw[0];
      vm.s6P1 = pw[1];
      vm.s6P2 = pw[2];
      vm.s6P3 = pw[3];
    }
    {
      const sp = view.spaces[7]!;
      const t = slotText(view, sp);
      vm.s7Card = dcTexture(sp.cardKey);
      vm.s7Name = sp.name;
      vm.s7L1 = t.l1;
      vm.s7L2 = t.l2;
      vm.s7Here = sp.isCurrentPlayerHere;
      vm.s7Ogre = sp.ogres > 0;
      vm.s7Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s7O0 = o === 0;
      vm.s7O1 = o === 1;
      vm.s7O2 = o === 2;
      vm.s7O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s7P0 = pw[0];
      vm.s7P1 = pw[1];
      vm.s7P2 = pw[2];
      vm.s7P3 = pw[3];
    }
    {
      const sp = view.spaces[8]!;
      const t = slotText(view, sp);
      vm.s8Card = dcTexture(sp.cardKey);
      vm.s8Name = sp.name;
      vm.s8L1 = t.l1;
      vm.s8L2 = t.l2;
      vm.s8Here = sp.isCurrentPlayerHere;
      vm.s8Ogre = sp.ogres > 0;
      vm.s8Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s8O0 = o === 0;
      vm.s8O1 = o === 1;
      vm.s8O2 = o === 2;
      vm.s8O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s8P0 = pw[0];
      vm.s8P1 = pw[1];
      vm.s8P2 = pw[2];
      vm.s8P3 = pw[3];
    }
    {
      const sp = view.spaces[9]!;
      const t = slotText(view, sp);
      vm.s9Card = dcTexture(sp.cardKey);
      vm.s9Name = sp.name;
      vm.s9L1 = t.l1;
      vm.s9L2 = t.l2;
      vm.s9Here = sp.isCurrentPlayerHere;
      vm.s9Ogre = sp.ogres > 0;
      vm.s9Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s9O0 = o === 0;
      vm.s9O1 = o === 1;
      vm.s9O2 = o === 2;
      vm.s9O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s9P0 = pw[0];
      vm.s9P1 = pw[1];
      vm.s9P2 = pw[2];
      vm.s9P3 = pw[3];
    }
    {
      const sp = view.spaces[10]!;
      const t = slotText(view, sp);
      vm.s10Card = dcTexture(sp.cardKey);
      vm.s10Name = sp.name;
      vm.s10L1 = t.l1;
      vm.s10L2 = t.l2;
      vm.s10Here = sp.isCurrentPlayerHere;
      vm.s10Ogre = sp.ogres > 0;
      vm.s10Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s10O0 = o === 0;
      vm.s10O1 = o === 1;
      vm.s10O2 = o === 2;
      vm.s10O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s10P0 = pw[0];
      vm.s10P1 = pw[1];
      vm.s10P2 = pw[2];
      vm.s10P3 = pw[3];
    }
    {
      const sp = view.spaces[11]!;
      const t = slotText(view, sp);
      vm.s11Card = dcTexture(sp.cardKey);
      vm.s11Name = sp.name;
      vm.s11L1 = t.l1;
      vm.s11L2 = t.l2;
      vm.s11Here = sp.isCurrentPlayerHere;
      vm.s11Ogre = sp.ogres > 0;
      vm.s11Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s11O0 = o === 0;
      vm.s11O1 = o === 1;
      vm.s11O2 = o === 2;
      vm.s11O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s11P0 = pw[0];
      vm.s11P1 = pw[1];
      vm.s11P2 = pw[2];
      vm.s11P3 = pw[3];
    }
    {
      const sp = view.spaces[12]!;
      const t = slotText(view, sp);
      vm.s12Card = dcTexture(sp.cardKey);
      vm.s12Name = sp.name;
      vm.s12L1 = t.l1;
      vm.s12L2 = t.l2;
      vm.s12Here = sp.isCurrentPlayerHere;
      vm.s12Ogre = sp.ogres > 0;
      vm.s12Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s12O0 = o === 0;
      vm.s12O1 = o === 1;
      vm.s12O2 = o === 2;
      vm.s12O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s12P0 = pw[0];
      vm.s12P1 = pw[1];
      vm.s12P2 = pw[2];
      vm.s12P3 = pw[3];
    }
    {
      const sp = view.spaces[13]!;
      const t = slotText(view, sp);
      vm.s13Card = dcTexture(sp.cardKey);
      vm.s13Name = sp.name;
      vm.s13L1 = t.l1;
      vm.s13L2 = t.l2;
      vm.s13Here = sp.isCurrentPlayerHere;
      vm.s13Ogre = sp.ogres > 0;
      vm.s13Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s13O0 = o === 0;
      vm.s13O1 = o === 1;
      vm.s13O2 = o === 2;
      vm.s13O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s13P0 = pw[0];
      vm.s13P1 = pw[1];
      vm.s13P2 = pw[2];
      vm.s13P3 = pw[3];
    }
    {
      const sp = view.spaces[14]!;
      const t = slotText(view, sp);
      vm.s14Card = dcTexture(sp.cardKey);
      vm.s14Name = sp.name;
      vm.s14L1 = t.l1;
      vm.s14L2 = t.l2;
      vm.s14Here = sp.isCurrentPlayerHere;
      vm.s14Ogre = sp.ogres > 0;
      vm.s14Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s14O0 = o === 0;
      vm.s14O1 = o === 1;
      vm.s14O2 = o === 2;
      vm.s14O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s14P0 = pw[0];
      vm.s14P1 = pw[1];
      vm.s14P2 = pw[2];
      vm.s14P3 = pw[3];
    }
    {
      const sp = view.spaces[15]!;
      const t = slotText(view, sp);
      vm.s15Card = dcTexture(sp.cardKey);
      vm.s15Name = sp.name;
      vm.s15L1 = t.l1;
      vm.s15L2 = t.l2;
      vm.s15Here = sp.isCurrentPlayerHere;
      vm.s15Ogre = sp.ogres > 0;
      vm.s15Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s15O0 = o === 0;
      vm.s15O1 = o === 1;
      vm.s15O2 = o === 2;
      vm.s15O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s15P0 = pw[0];
      vm.s15P1 = pw[1];
      vm.s15P2 = pw[2];
      vm.s15P3 = pw[3];
    }
    {
      const sp = view.spaces[16]!;
      const t = slotText(view, sp);
      vm.s16Card = dcTexture(sp.cardKey);
      vm.s16Name = sp.name;
      vm.s16L1 = t.l1;
      vm.s16L2 = t.l2;
      vm.s16Here = sp.isCurrentPlayerHere;
      vm.s16Ogre = sp.ogres > 0;
      vm.s16Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s16O0 = o === 0;
      vm.s16O1 = o === 1;
      vm.s16O2 = o === 2;
      vm.s16O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s16P0 = pw[0];
      vm.s16P1 = pw[1];
      vm.s16P2 = pw[2];
      vm.s16P3 = pw[3];
    }
    {
      const sp = view.spaces[17]!;
      const t = slotText(view, sp);
      vm.s17Card = dcTexture(sp.cardKey);
      vm.s17Name = sp.name;
      vm.s17L1 = t.l1;
      vm.s17L2 = t.l2;
      vm.s17Here = sp.isCurrentPlayerHere;
      vm.s17Ogre = sp.ogres > 0;
      vm.s17Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s17O0 = o === 0;
      vm.s17O1 = o === 1;
      vm.s17O2 = o === 2;
      vm.s17O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s17P0 = pw[0];
      vm.s17P1 = pw[1];
      vm.s17P2 = pw[2];
      vm.s17P3 = pw[3];
    }
    {
      const sp = view.spaces[18]!;
      const t = slotText(view, sp);
      vm.s18Card = dcTexture(sp.cardKey);
      vm.s18Name = sp.name;
      vm.s18L1 = t.l1;
      vm.s18L2 = t.l2;
      vm.s18Here = sp.isCurrentPlayerHere;
      vm.s18Ogre = sp.ogres > 0;
      vm.s18Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s18O0 = o === 0;
      vm.s18O1 = o === 1;
      vm.s18O2 = o === 2;
      vm.s18O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s18P0 = pw[0];
      vm.s18P1 = pw[1];
      vm.s18P2 = pw[2];
      vm.s18P3 = pw[3];
    }
    {
      const sp = view.spaces[19]!;
      const t = slotText(view, sp);
      vm.s19Card = dcTexture(sp.cardKey);
      vm.s19Name = sp.name;
      vm.s19L1 = t.l1;
      vm.s19L2 = t.l2;
      vm.s19Here = sp.isCurrentPlayerHere;
      vm.s19Ogre = sp.ogres > 0;
      vm.s19Castle = sp.hasCastle;
      const o = sp.ownerColor !== null ? colorIndex(sp.ownerColor) : -1;
      vm.s19O0 = o === 0;
      vm.s19O1 = o === 1;
      vm.s19O2 = o === 2;
      vm.s19O3 = o === 3;
      const pw = pawnMask(sp);
      vm.s19P0 = pw[0];
      vm.s19P1 = pw[1];
      vm.s19P2 = pw[2];
      vm.s19P3 = pw[3];
    }
}


/* ---------- human decision model (p2-t5) ---------- */

/** One tappable option. kind 'chooser' opens the chooser overlay; kind 'bribe' confirms the stepper amount. */
interface Entry {
  label: string;
  sub: string;
  kind: 'intent' | 'chooser' | 'bribe';
  intent: Intent | null;
}

interface Choices {
  /** What the action buttons show (at most 4). */
  entries: Entry[];
  /** What the chooser overlay lists. */
  rows: Entry[];
  rowsTitle: string;
  bribe: {min: number; max: number} | null;
}

interface Popup {
  title: string;
  body: string;
  cardKey: string | null;
}

interface SlotView {
  show: boolean;
  text: string;
  w: number;
  h: number;
}

interface RowView {
  show: boolean;
  text: string;
  sub: string;
}

const EMPTY_CHOICES: Choices = {entries: [], rows: [], rowsTitle: '', bribe: null};
const FULL_W = 1032;
const HALF_W = 510;

/** Labels and options come from humanOptions (the legal intents) plus matchView's promptData; no rule is decided here. */
function buildChoices(match: Match, view: MatchView, legal: LegalIntent[]): Choices {
  const pd = view.promptData;
  const space = (i: number | undefined): string => (i === undefined ? '?' : plain(view.spaces[i]?.name ?? `space ${i}`));
  const seatName = (s: Seat): string => match.game.players[s]?.name ?? '?';
  const rc = pd !== null && pd.kind === 'reinforce' ? pd : null;
  const mc = pd !== null && pd.kind === 'move_choice' ? pd : null;
  const sw = pd !== null && pd.kind === 'swing' ? pd : null;
  const th = pd !== null && pd.kind === 'thief' ? pd : null;
  let entries: Entry[] = [];
  const sieges: Entry[] = [];
  let bribe: {min: number; max: number} | null = null;
  const add = (label: string, intent: Intent, sub: string = ''): void => {
    entries.push({label, sub, kind: 'intent', intent});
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
        add(pd !== null && pd.kind === 'buy' ? `Buy for ${money(pd.price)}` : 'Buy', {type: 'buy'});
        break;
      case 'pass':
        add('Pass', {type: 'pass'});
        break;
      case 'reinforce': {
        const price = rc === null ? undefined : l.castle ? rc.castlePrice : rc.price;
        const what = l.castle ? 'castle' : EDITION.unit;
        add(`Add ${what}${price !== undefined ? ` (${money(price)})` : ''}`, l.castle ? {type: 'reinforce', castle: true} : {type: 'reinforce'});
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
  if (sieges.length > 0) entries.push({label: 'Siege...', sub: '', kind: 'chooser', intent: null});
  if (entries.length > 4) {
    rows = [...entries.filter((e) => e.kind === 'intent'), ...sieges];
    rowsTitle = 'Choose an option';
    entries = [{label: 'Choose...', sub: '', kind: 'chooser', intent: null}];
  }
  return {entries, rows, rowsTitle, bribe};
}

const EVENT_TITLES: Record<string, string> = {
  toll_paid: 'Toll',
  grace: 'Spared',
  lucky: 'Lucky!',
  tough: 'Ouch!',
  thief: 'Thief!',
  tribute: 'Tribute',
  fee_paid: 'Fee',
  doublecross: 'Doublecross!',
  siege: 'Siege',
  knocked_out: 'Knocked out',
  bribe_raised: 'Outbid',
  phase_ended: 'Bribes settled',
  timed_out: 'Out of time',
};

/** The human's own routine actions go to the ticker; everything else that involves the human blocks with a popup. */
const OWN_QUIET = new Set<string>(['rolled', 'moved', 'bribed', 'bribe_raised', 'bought', 'reinforced']);

function popupFor(match: Match, m: MatchEvent, text: string): Popup | null {
  if (!m.involvesHuman || m.kind === 'game_over' || text === '') return null;
  const seat = (m.event as {seat?: number}).seat;
  if (seat === match.humanSeat && OWN_QUIET.has(m.kind)) return null;
  const tile = (m.event as {tile?: number}).tile;
  const sp = tile !== undefined ? match.game.spaces[tile] : undefined;
  return {title: EVENT_TITLES[m.kind] ?? 'Event', body: text, cardKey: sp !== undefined ? cardSpriteKey(sp) : null};
}

const END_REASONS: Record<string, string> = {
  knockout: 'knockout',
  rounds: 'the round limit',
  suddenDeath: 'sudden death',
};

function setActionSlots(vm: DcHudViewModel, s: SlotView[]): void {
  {
    const x = s[0]!;
    vm.a0Show = x.show;
    vm.a0Text = x.text;
    vm.a0W = x.w;
    vm.a0H = x.h;
  }
  {
    const x = s[1]!;
    vm.a1Show = x.show;
    vm.a1Text = x.text;
    vm.a1W = x.w;
    vm.a1H = x.h;
  }
  {
    const x = s[2]!;
    vm.a2Show = x.show;
    vm.a2Text = x.text;
    vm.a2W = x.w;
    vm.a2H = x.h;
  }
  {
    const x = s[3]!;
    vm.a3Show = x.show;
    vm.a3Text = x.text;
    vm.a3W = x.w;
    vm.a3H = x.h;
  }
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

function entryHighlighted(e: Entry | null | undefined, rows: Entry[], hl: ReadonlySet<string>, expected: Intent | null): boolean {
  if (e === null || e === undefined || hl.size === 0) return false;
  if (e.kind === 'bribe') return hl.has('action:bribe');
  if (e.kind === 'chooser') return rows.some((r) => r.intent !== null && intentHighlighted(r.intent, hl, expected));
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
  private viewModel: DcHudViewModel = new DcHudViewModel();
  private match: Match | null = null;
  private customUi: CustomUiComponent | null = null;
  private seed: number = 0;
  private players: number = 2;
  private matchesStarted: number = 0;
  private leaveOpen: boolean = false;
  private elapsed: number = 0;
  private ticker: string = 'Match starting';
  private ended: boolean = false;
  private halted: boolean = false;
  private popups: Popup[] = [];
  private slots: Array<Entry | null> = [null, null, null, null];
  private rows: Entry[] = [];
  private chooserOpen: boolean = false;
  private chooserPage: number = 0;
  private bribeAmount: number = 0;
  private bribeMin: number = 0;
  private bribeMax: number = 0;
  private bribeKey: number = -1;
  /** Seconds the current popup has been up under fast pace. */
  private popupAge: number = 0;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      const customUi = this.entity.getComponent(CustomUiComponent);
      if (!customUi) throw new Error('DcHud entity has no CustomUiComponent');
      this.viewModel = new DcHudViewModel();
      this.viewModel.ogreImage = dcTexture('ogre');
      this.viewModel.castleImage = dcTexture('castle');
      this.viewModel.pawnImage = dcTexture('pawn');
      this.viewModel.paceText = paceLabel();
      customUi.dataContext = this.viewModel;
      this.customUi = customUi;
      onPaceChanged(() => {
        this.viewModel.paceText = paceLabel();
      });
      // the menu shows first: no match runs and the HUD stays hidden until Scrimmage is tapped
      customUi.isVisible = false;
      this.subscribe(OnWorldUpdateEvent, (ev: OnWorldUpdateEventPayload) => this.onTick(ev));
    } catch (e) {
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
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

  /** Starts a match: the first one of the session uses its fixed opening, later ones a counter-based seed. */
  private startMatch(players: number): void {
    let diceQueue: readonly number[] | undefined;
    const opening = this.matchesStarted === 0 ? SCRIMMAGE_OPENINGS.find((o) => o.players === players) : undefined;
    if (opening !== undefined) {
      this.seed = opening.seed;
      diceQueue = opening.diceQueue;
    } else {
      this.seed = LATER_SEED_BASE + this.matchesStarted;
    }
    this.matchesStarted += 1;
    this.players = players;
    this.tut = null;
    this.overlayCard = null;
    this.lastBeat = '';
    this.leaveOpen = false;
    this.viewModel.showLeave = false;
    this.match = diceQueue !== undefined ? createMatch({seed: this.seed, players, diceQueue}) : createMatch({seed: this.seed, players});
    console.log(`[DcMenu] start scrimmage players=${players} seed=${this.seed}`);
    this.ticker = 'Match starting';
    this.popups = [];
    this.ended = false;
    this.halted = false;
    this.chooserOpen = false;
    this.chooserPage = 0;
    this.elapsed = 0;
    this.bribeKey = -1;
    this.render();
    console.log(`[DcMatch] started seed=${this.seed} players=${players}`);
  }

  /** True while the person must decide: their turn, nothing blocking, match running. */
  private deciding(): boolean {
    const match = this.match;
    if (match === null || this.ended || this.halted || this.popups.length > 0 || this.overlayCard !== null) return false;
    if (this.tut !== null) return this.tut.awaiting() === 'human';
    const a = whoActs(match);
    return a !== null && a.human;
  }

  /** Starts the guided tutorial: a welcome-back card first when progress was stored this session. */
  private startTutorial(): void {
    const welcome = resumeCard(TUTORIAL_STORAGE);
    this.tut = startTutorialSession({storage: TUTORIAL_STORAGE, setPace});
    this.match = this.tut.match;
    this.overlayCard = welcome;
    this.lastBeat = '';
    this.leaveOpen = false;
    this.viewModel.showLeave = false;
    this.ticker = 'Tutorial';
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
    this.goToMenu();
    return true;
  }

  private currentCard(): TutorialCard | null {
    if (this.overlayCard !== null) return this.overlayCard;
    return this.tut !== null ? this.tut.view().card : null;
  }

  private tapCoachNext(): void {
    const t = this.tut;
    if (t === null || this.overlayCard !== null) return;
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
    const slots: Array<Entry | null> = [null, null, null, null];
    const dims = [
      {w: HALF_W, h: 120},
      {w: HALF_W, h: 120},
      {w: HALF_W, h: 120},
      {w: HALF_W, h: 120},
    ];
    const e = c.entries;
    if (show) {
      if (c.bribe !== null) {
        slots[2] = e[0] ?? null;
        slots[3] = e[1] ?? null;
        dims[2] = {w: 624, h: 120};
        dims[3] = {w: 396, h: 120};
      } else if (e.length === 1) {
        slots[0] = e[0] ?? null;
        dims[0] = {w: FULL_W, h: 252};
      } else if (e.length === 2) {
        slots[0] = e[0] ?? null;
        slots[1] = e[1] ?? null;
        dims[0] = {w: HALF_W, h: 252};
        dims[1] = {w: HALF_W, h: 252};
      } else if (e.length === 3) {
        slots[0] = e[0] ?? null;
        slots[1] = e[1] ?? null;
        slots[2] = e[2] ?? null;
        dims[2] = {w: FULL_W, h: 120};
      } else {
        for (let i = 0; i < 4; i++) slots[i] = e[i] ?? null;
      }
    }
    this.slots = slots;
    return slots.map((s, i) => ({
      show: s !== null,
      text: s === null ? '' : s.kind === 'bribe' ? `Bribe ${money(this.bribeAmount)}` : s.label,
      w: dims[i]!.w,
      h: dims[i]!.h,
    }));
  }

  private render(): void {
    const match = this.match;
    if (match === null) return;
    const vm = this.viewModel;
    const view = buildMatchView(match.game, match.humanSeat);
    pushView(vm, view);
    vm.tickerText = this.ticker;

    const deciding = this.deciding();
    const legal = !deciding ? [] : this.tut !== null ? this.tut.humanOptions() : humanOptions(match);
    const choices = deciding ? buildChoices(match, view, legal) : EMPTY_CHOICES;
    this.rows = choices.rows;
    if (!deciding || this.rows.length === 0) this.chooserOpen = false;
    const chooserShown = deciding && this.chooserOpen;
    const actionShown = deciding && !chooserShown;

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
    vm.showStepper = actionShown && choices.bribe !== null;
    setActionSlots(vm, this.layoutSlots(choices, actionShown));

    // chooser overlay
    const pages = Math.max(1, Math.ceil(this.rows.length / CHOOSER_ROWS));
    if (this.chooserPage >= pages) this.chooserPage = 0;
    vm.showChooser = chooserShown;
    vm.chooserTitle = choices.rowsTitle;
    vm.chooserMoreShow = chooserShown && pages > 1;
    vm.chooserMoreText = `More (${this.chooserPage + 1}/${pages})`;
    const rowViews: RowView[] = [];
    for (let i = 0; i < CHOOSER_ROWS; i++) {
      const r = this.rows[this.chooserPage * CHOOSER_ROWS + i];
      rowViews.push({show: chooserShown && r !== undefined, text: r !== undefined ? r.label : '', sub: r !== undefined ? r.sub : ''});
    }
    setChooserRows(vm, rowViews);

    // event popup
    const pop = this.popups[0];
    vm.showPopup = pop !== undefined;
    vm.popupTitle = pop !== undefined ? pop.title : '';
    vm.popupBody = pop !== undefined ? pop.body : '';
    vm.popupTap = this.popups.length > 1 ? `Tap to continue (${this.popups.length - 1} more)` : 'Tap to continue';
    vm.popupArt = pop !== undefined && pop.cardKey !== null ? dcTexture(pop.cardKey) : null;

    this.renderTutorial(match, chooserShown, pop !== undefined);

    // match-end panel (after any popups are dismissed)
    const result = this.tut !== null ? null : matchResult(match);
    const endShown = this.ended && result !== null && this.popups.length === 0;
    vm.showEnd = endShown;
    if (endShown && result !== null) {
      const winnerName = result.winner !== null ? (match.game.players[result.winner]?.name ?? '?') : '';
      vm.endTitle = result.winner === null ? 'No winner' : result.humanWon ? 'You win!' : `${winnerName} wins`;
      vm.endReason = `Game over by ${END_REASONS[result.reason] ?? result.reason}.`;
      const lines = view.seats.map((s) => `${s.name}  ${s.isOut ? 'Out' : s.goldText}  ${s.setsOwned === 1 ? '1 set' : `${s.setsOwned} sets`}`);
      vm.endL0 = lines[0] ?? '';
      vm.endL1 = lines[1] ?? '';
      vm.endL2 = lines[2] ?? '';
      vm.endL3 = lines[3] ?? '';
    }
  }

  /** Coach panel, tutorial card, skip control and every gold highlight; all cleared when no tutorial runs. */
  private renderTutorial(match: Match, chooserShown: boolean, popupShown: boolean): void {
    const vm = this.viewModel;
    const tut = this.tut;
    const none: ReadonlySet<string> = new Set<string>();
    if (tut === null) {
      vm.coachShow = false;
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
      setCardButtons(vm, null);
      return;
    }
    const tv = tut.view();
    const awaiting = tut.awaiting();
    if (tv.beatId !== this.lastBeat) {
      this.lastBeat = tv.beatId;
      console.log(`[DcTutorial] beat=${tv.beatId} chapter=${tv.chapter} awaiting=${awaiting}`);
    }
    const card = this.overlayCard !== null ? this.overlayCard : tv.card;
    const hl: ReadonlySet<string> = this.overlayCard !== null ? none : new Set<string>(tv.highlights);
    let inAction = hl.has('popup');
    for (const h of hl) if (h.startsWith('action:')) inAction = true;
    const hint = tv.hintText !== null && tv.hintText !== '' ? tv.hintText : tv.notice !== null ? tv.notice : '';

    vm.coachShow = card === null && tv.coachText !== '';
    vm.coachY = chooserShown ? COACH_Y_MID : inAction ? COACH_Y_TOP : COACH_Y_BOTTOM;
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
    const rowFlags: boolean[] = [];
    for (let i = 0; i < CHOOSER_ROWS; i++) {
      const r = this.rows[this.chooserPage * CHOOSER_ROWS + i];
      rowFlags.push(chooserShown && r !== undefined && r.intent !== null && intentHighlighted(r.intent, hl, exp));
    }
    setChooserHighlights(vm, rowFlags);
  }

  /** Ticker, popups, end detection and redraw after any applied intent. */
  private afterStep(match: Match, events: MatchEvent[]): void {
    for (const m of events) {
      const text = describeEvent(match, m);
      if (text !== '') this.ticker = text;
      const p = popupFor(match, m, text);
      if (p !== null) this.popups.push(p);
    }
    drainEvents(match);
    this.chooserOpen = false;
    this.chooserPage = 0;
    if (this.tut !== null) {
      // the scripted game ends inside the lesson: no end panel, the finish card takes over
      this.tutorialAfter();
      return;
    }
    const result = matchResult(match);
    if (result !== null && !this.ended) {
      this.ended = true;
      const winner = result.winner !== null ? (match.game.players[result.winner]?.name ?? '?') : 'none';
      console.log(`[DcMatch] ended winner=${winner} reason=${result.reason} steps=${match.step}`);
    }
    this.render();
  }

  private onTick(ev: OnWorldUpdateEventPayload): void {
    const match = this.match;
    // fast pace: a scrimmage popup dismisses itself (never in the tutorial, which waits on its own reads)
    if (match !== null && this.tut === null && this.popups.length > 0 && getPace() === 'fast' && !this.leaveOpen) {
      this.popupAge += ev.deltaTime;
      if (this.popupAge >= FAST_POPUP_SECONDS) {
        this.popupAge = 0;
        this.popups.shift();
        this.render();
      }
    } else {
      this.popupAge = 0;
    }
    if (match === null || this.ended || this.halted || this.leaveOpen || this.overlayCard !== null) return;
    const tut = this.tut;
    const a = tut === null ? whoActs(match) : null;
    // AI waits while a popup is up or the person has to decide (tutorial: until the lesson is on a rivals beat)
    const waiting = tut !== null ? tut.awaiting() !== 'rivals' : a === null || a.human;
    if (this.popups.length > 0 || waiting) {
      this.elapsed = 0;
      return;
    }
    this.elapsed += ev.deltaTime;
    if (this.elapsed < STEP_SECONDS) return;
    this.elapsed = 0;
    try {
      if (match.step >= MAX_STEPS) throw new Error(`no result after ${MAX_STEPS} steps`);
      this.afterStep(match, tut !== null ? tut.stepAi() : stepAi(match));
    } catch (e) {
      this.halted = true;
      console.log(`[DcMatch] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** Every human tap ends here: one legal intent through applyHuman. */
  private humanAct(intent: Intent): void {
    const match = this.match;
    if (match === null || !this.deciding()) return;
    const r = this.tut !== null ? this.tut.applyHuman(intent) : applyHuman(match, intent);
    if (!r.ok) {
      console.log(`[DcMatch] ERROR human ${intent.type} rejected: ${r.reason}`);
      this.render();
      return;
    }
    console.log(`[DcMatch] human ${intent.type}`);
    this.afterStep(match, r.events);
  }

  private tapAction(i: number): void {
    const e = this.slots[i];
    if (e === null || e === undefined) return;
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
    const e = this.rows[this.chooserPage * CHOOSER_ROWS + i];
    if (e === undefined || e.intent === null) return;
    this.humanAct(e.intent);
  }

  private tapChooserMore(): void {
    const pages = Math.max(1, Math.ceil(this.rows.length / CHOOSER_ROWS));
    this.chooserPage = (this.chooserPage + 1) % pages;
    this.render();
  }

  private tapChooserBack(): void {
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

  private tapPopup(): void {
    this.popupAge = 0;
    this.popups.shift();
    this.render();
  }

  private tapPlayAgain(): void {
    if (!this.ended) return;
    this.startMatch(this.players);
  }

  /** Hides the HUD and shows the menu; the running match (if any) is discarded. */
  private goToMenu(): void {
    this.match = null;
    this.tut = null;
    this.overlayCard = null;
    this.viewModel.coachShow = false;
    this.viewModel.skipShow = false;
    this.viewModel.cardShow = false;
    this.popups = [];
    this.ended = false;
    this.halted = false;
    this.chooserOpen = false;
    this.leaveOpen = false;
    this.viewModel.showLeave = false;
    this.viewModel.showEnd = false;
    if (this.customUi !== null) this.customUi.isVisible = false;
    EventService.sendLocally(DcShowMenuEvent, {});
  }

  /** Menu tapped on the match end panel. */
  private tapEndMenu(): void {
    if (!this.ended) return;
    this.goToMenu();
  }

  private tapMenuOpen(): void {
    if (this.match === null || this.ended) return;
    this.leaveOpen = true;
    this.viewModel.showLeave = true;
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
  }

  /** DcMenu -> here: Scrimmage tapped. players = opponents + 1. */
  @subscribe(DcStartScrimmageEvent, {execution: ExecuteOn.Everywhere})
  onStartScrimmage(p: DcStartScrimmagePayload): void {
    if (this.customUi === null) return;
    try {
      const opponents = Math.min(3, Math.max(1, Math.floor(p.opponents)));
      this.startMatch(opponents + 1);
      this.customUi.isVisible = true;
    } catch (e) {
      console.log(`[DcMenu] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** DcMenu -> here: Tutorial tapped. */
  @subscribe(DcStartTutorialEvent, {execution: ExecuteOn.Everywhere})
  onStartTutorial(): void {
    if (this.customUi === null) return;
    try {
      this.startTutorial();
      this.customUi.isVisible = true;
    } catch (e) {
      console.log(`[DcTutorial] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  @subscribe(onPaceToggle, {execution: ExecuteOn.Everywhere})
  handlePaceToggle(): void {
    this.guard(() => setPace(getPace() === 'fast' ? 'normal' : 'fast'));
  }

  @subscribe(onCoachNext, {execution: ExecuteOn.Everywhere})
  handleCoachNext(): void {
    this.guard(() => this.tapCoachNext());
  }

  @subscribe(onCoachSkip, {execution: ExecuteOn.Everywhere})
  handleCoachSkip(): void {
    this.guard(() => this.tapCoachSkip());
  }

  @subscribe(onCard0, {execution: ExecuteOn.Everywhere})
  handleCard0(): void {
    this.guard(() => this.tapCard(0));
  }

  @subscribe(onCard1, {execution: ExecuteOn.Everywhere})
  handleCard1(): void {
    this.guard(() => this.tapCard(1));
  }

  @subscribe(onCard2, {execution: ExecuteOn.Everywhere})
  handleCard2(): void {
    this.guard(() => this.tapCard(2));
  }

  @subscribe(onAct0, {execution: ExecuteOn.Everywhere})
  handleAct0(): void {
    this.guard(() => this.tapAction(0));
  }

  @subscribe(onAct1, {execution: ExecuteOn.Everywhere})
  handleAct1(): void {
    this.guard(() => this.tapAction(1));
  }

  @subscribe(onAct2, {execution: ExecuteOn.Everywhere})
  handleAct2(): void {
    this.guard(() => this.tapAction(2));
  }

  @subscribe(onAct3, {execution: ExecuteOn.Everywhere})
  handleAct3(): void {
    this.guard(() => this.tapAction(3));
  }

  @subscribe(onBribeMinus, {execution: ExecuteOn.Everywhere})
  handleBribeMinus(): void {
    this.guard(() => this.tapBribe(-1));
  }

  @subscribe(onBribePlus, {execution: ExecuteOn.Everywhere})
  handleBribePlus(): void {
    this.guard(() => this.tapBribe(1));
  }

  @subscribe(onBribeAmount, {execution: ExecuteOn.Everywhere})
  handleBribeAmount(): void {
    this.guard(() => this.tapBribeAmount());
  }

  @subscribe(onChoose0, {execution: ExecuteOn.Everywhere})
  handleChoose0(): void {
    this.guard(() => this.tapChoose(0));
  }

  @subscribe(onChoose1, {execution: ExecuteOn.Everywhere})
  handleChoose1(): void {
    this.guard(() => this.tapChoose(1));
  }

  @subscribe(onChoose2, {execution: ExecuteOn.Everywhere})
  handleChoose2(): void {
    this.guard(() => this.tapChoose(2));
  }

  @subscribe(onChoose3, {execution: ExecuteOn.Everywhere})
  handleChoose3(): void {
    this.guard(() => this.tapChoose(3));
  }

  @subscribe(onChoose4, {execution: ExecuteOn.Everywhere})
  handleChoose4(): void {
    this.guard(() => this.tapChoose(4));
  }

  @subscribe(onChoose5, {execution: ExecuteOn.Everywhere})
  handleChoose5(): void {
    this.guard(() => this.tapChoose(5));
  }

  @subscribe(onChoose6, {execution: ExecuteOn.Everywhere})
  handleChoose6(): void {
    this.guard(() => this.tapChoose(6));
  }

  @subscribe(onChoose7, {execution: ExecuteOn.Everywhere})
  handleChoose7(): void {
    this.guard(() => this.tapChoose(7));
  }

  @subscribe(onChooserMore, {execution: ExecuteOn.Everywhere})
  handleChooserMore(): void {
    this.guard(() => this.tapChooserMore());
  }

  @subscribe(onChooserBack, {execution: ExecuteOn.Everywhere})
  handleChooserBack(): void {
    this.guard(() => this.tapChooserBack());
  }

  @subscribe(onPopupContinue, {execution: ExecuteOn.Everywhere})
  handlePopupContinue(): void {
    this.guard(() => this.tapPopup());
  }

  @subscribe(onPlayAgain, {execution: ExecuteOn.Everywhere})
  handlePlayAgain(): void {
    this.guard(() => this.tapPlayAgain());
  }

  @subscribe(onEndMenu, {execution: ExecuteOn.Everywhere})
  handleEndMenu(): void {
    this.guardMenu(() => this.tapEndMenu());
  }

  @subscribe(onMenuOpen, {execution: ExecuteOn.Everywhere})
  handleMenuOpen(): void {
    this.guardMenu(() => this.tapMenuOpen());
  }

  @subscribe(onLeaveConfirm, {execution: ExecuteOn.Everywhere})
  handleLeaveConfirm(): void {
    this.guardMenu(() => this.tapLeaveConfirm());
  }

  @subscribe(onLeaveStay, {execution: ExecuteOn.Everywhere})
  handleLeaveStay(): void {
    this.guardMenu(() => this.tapLeaveStay());
  }
}
