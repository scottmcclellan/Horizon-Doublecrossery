/**
 * DcMenu: Doublecrossery's full-screen menu panel script, attached to the DcMenu entity (ScreenSpace CustomUi panel
 * showing UI/DcMenu.xaml). Shown at start; Scrimmage hides it and tells DcHud to start a match.
 *
 * Cross-component pattern (copied from Decathlon): LocalEvent + EventService.sendLocally(evt, payload) to send
 * (GameOverScreen.ts:482), @subscribe(evt, {execution: ExecuteOn.Everywhere}) with the payload as the parameter
 * to receive (LongJumpHud.ts:90). Panel show/hide: CustomUiComponent.isVisible (GameOverScreen.ts:457/466).
 * Both events live here because DcHud imports this file (and this file must not import DcHud).
 */
import {
  Component,
  CustomUiComponent,
  EventService,
  ExecuteOn,
  LocalEvent,
  NetworkingService,
  OnEntityStartEvent,
  UiEvent,
  UiViewModel,
  component,
  property,
  serializable,
  subscribe,
  uiViewModel,
} from 'meta/worlds';
import type {Maybe, TextureAsset} from 'meta/worlds';
import {dcTexture} from './DcAssets';

@serializable()
export class DcStartScrimmagePayload {
  /** AI opponents, 1 to 3. */
  @property() readonly opponents: number = 1;
}

@serializable()
export class DcMenuEmptyPayload {}

/** DcMenu -> DcHud: start a scrimmage against this many AI opponents. */
export const DcStartScrimmageEvent = new LocalEvent('Dc-StartScrimmage', DcStartScrimmagePayload);
/** DcMenu -> DcHud: start the guided tutorial. */
export const DcStartTutorialEvent = new LocalEvent('Dc-StartTutorial', DcMenuEmptyPayload);
/** DcMenu -> DcHud: start the Dungeon Run board one test match. */
export const DcStartDungeonRunEvent = new LocalEvent('Dc-StartDungeonRun', DcMenuEmptyPayload);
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

/** Template key for a chamber name: lower-case letters only; 'tollgate' | 'glowcapden' | 'mazegate' | 'bullshall' | 'hornedthrone', or '' when no real tile exists. */
export function tileTemplateKey(name: string): string {
  const k = name.toLowerCase().replace(/[^a-z]/g, '');
  return k === 'tollgate' || k === 'glowcapden' || k === 'mazegate' || k === 'bullshall' || k === 'hornedthrone' ? k : '';
}
/** DcHud -> DcMenu: show the menu (the HUD hides itself). */
export const DcShowMenuEvent = new LocalEvent('Dc-ShowMenu', DcMenuEmptyPayload);

/** Event pace: 'normal' popups wait for a tap, 'fast' popups dismiss themselves (DcHud). */
export type DcPace = 'normal' | 'fast';

// Session-only module state shared with DcHud; p3-t4 (permanent save) makes both of these persistent.
let paceSetting: DcPace = 'normal';
let tutorialHandled = false;
let lessonDone = false;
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

/** True once board one's lesson was played to its end on this device (session-only for now, like tutorialHandled; p3-t4 makes it persistent). */
export function isLessonDone(): boolean {
  return lessonDone;
}

export function markLessonDone(): void {
  lessonDone = true;
}

export function paceLabel(): string {
  return paceSetting === 'fast' ? 'Pace: Fast' : 'Pace: Normal';
}

const onScrimmage = new UiEvent('DcMenu-onScrimmage');
const onPace = new UiEvent('DcMenu-onPace');
const onOfferPlay = new UiEvent('DcMenu-onOfferPlay');
const onOfferSkip = new UiEvent('DcMenu-onOfferSkip');
const onDungeonRun = new UiEvent('DcMenu-onDungeonRun');
const onTutorial = new UiEvent('DcMenu-onTutorial');
const onHowToPlay = new UiEvent('DcMenu-onHowToPlay');
const onOpp1 = new UiEvent('DcMenu-onOpp1');
const onOpp2 = new UiEvent('DcMenu-onOpp2');
const onOpp3 = new UiEvent('DcMenu-onOpp3');

@uiViewModel()
export class DcMenuViewModel extends UiViewModel {
  public logoImage: Maybe<TextureAsset> = null;
  public showHow: boolean = false;
  public opp1Sel: boolean = true;
  public opp2Sel: boolean = false;
  public opp3Sel: boolean = false;
  public paceText: string = 'Pace: Normal';
  public showOffer: boolean = false;
  /** Tap commands: XAML Buttons bind Command="{Binding events.onX}" (same pattern as DcHud). */
  override readonly events = {
    onScrimmage,
    onPace,
    onOfferPlay,
    onOfferSkip,
    onDungeonRun,
    onTutorial,
    onHowToPlay,
    onOpp1,
    onOpp2,
    onOpp3,
  };
}

@component()
export class DcMenu extends Component {
  private viewModel: DcMenuViewModel = new DcMenuViewModel();
  private customUi: CustomUiComponent | null = null;
  private opponents: number = 1;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      this.customUi = this.entity.getComponent(CustomUiComponent);
      if (!this.customUi) throw new Error('DcMenu entity has no CustomUiComponent');
      this.viewModel = new DcMenuViewModel();
      this.viewModel.logoImage = dcTexture('arch');
      this.customUi.dataContext = this.viewModel;
      this.viewModel.paceText = paceLabel();
      onPaceChanged(() => {
        this.viewModel.paceText = paceLabel();
      });
      this.showMenu();
    } catch (e) {
      this.logError(e);
    }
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

  private showMenu(): void {
    if (this.customUi === null) return;
    this.viewModel.showOffer = false;
    this.customUi.isVisible = true;
    console.log('[DcMenu] shown');
  }

  private setOpponents(n: number): void {
    this.opponents = n;
    this.viewModel.opp1Sel = n === 1;
    this.viewModel.opp2Sel = n === 2;
    this.viewModel.opp3Sel = n === 3;
  }

  @subscribe(DcShowMenuEvent, {execution: ExecuteOn.Everywhere})
  onShowMenu(): void {
    this.guard(() => this.showMenu());
  }

  @subscribe(onScrimmage, {execution: ExecuteOn.Everywhere})
  handleScrimmage(): void {
    this.guard(() => {
      if (this.customUi === null || this.viewModel.showOffer) return;
      if (TUTORIAL_OFFER_ENABLED && !tutorialHandled) {
        // first Scrimmage of the session: offer the tutorial before starting
        this.viewModel.showOffer = true;
        return;
      }
      this.startScrimmage();
    });
  }

  private startScrimmage(): void {
    if (this.customUi === null) return;
    this.customUi.isVisible = false;
    this.viewModel.showHow = false;
    this.viewModel.showOffer = false;
    EventService.sendLocally(DcStartScrimmageEvent, {opponents: this.opponents});
  }

  @subscribe(onOfferPlay, {execution: ExecuteOn.Everywhere})
  handleOfferPlay(): void {
    this.guard(() => {
      if (!this.viewModel.showOffer) return;
      this.viewModel.showOffer = false;
      this.startTutorial();
    });
  }

  @subscribe(onOfferSkip, {execution: ExecuteOn.Everywhere})
  handleOfferSkip(): void {
    this.guard(() => {
      if (!this.viewModel.showOffer) return;
      tutorialHandled = true;
      this.startScrimmage();
    });
  }

  @subscribe(onPace, {execution: ExecuteOn.Everywhere})
  handlePace(): void {
    this.guard(() => setPace(paceSetting === 'fast' ? 'normal' : 'fast'));
  }

  private startTutorial(): void {
    if (this.customUi === null) return;
    this.customUi.isVisible = false;
    this.viewModel.showHow = false;
    EventService.sendLocally(DcStartTutorialEvent, {});
  }

  @subscribe(onTutorial, {execution: ExecuteOn.Everywhere})
  handleTutorial(): void {
    this.guard(() => {
      if (this.viewModel.showOffer) return;
      this.startTutorial();
    });
  }

  /** Dungeon Run: no tutorial offer, straight onto board one (DcHud plays the lesson the first time). */
  @subscribe(onDungeonRun, {execution: ExecuteOn.Everywhere})
  handleDungeonRun(): void {
    this.guard(() => {
      if (this.customUi === null || this.viewModel.showOffer) return;
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcStartDungeonRunEvent, {});
    });
  }

  @subscribe(onHowToPlay, {execution: ExecuteOn.Everywhere})
  handleHowToPlay(): void {
    this.guard(() => {
      this.viewModel.showHow = !this.viewModel.showHow;
    });
  }

  @subscribe(onOpp1, {execution: ExecuteOn.Everywhere})
  handleOpp1(): void {
    this.guard(() => this.setOpponents(1));
  }

  @subscribe(onOpp2, {execution: ExecuteOn.Everywhere})
  handleOpp2(): void {
    this.guard(() => this.setOpponents(2));
  }

  @subscribe(onOpp3, {execution: ExecuteOn.Everywhere})
  handleOpp3(): void {
    this.guard(() => this.setOpponents(3));
  }
}
