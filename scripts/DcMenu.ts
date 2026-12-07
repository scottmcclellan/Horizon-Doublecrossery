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
/** DcHud -> DcGameComponent: the owner of each space, one seat color index per space joined by ',' (-1 = unowned; bids do not count). Drives the 3D liquid slabs. */
@serializable()
export class DcTileOwnersPayload {
  @property() readonly owners: string = '';
}
export const DcTileOwnersEvent = new LocalEvent('Dc-TileOwners', DcTileOwnersPayload);

const TILE_TEMPLATE_KEYS: readonly string[] = [
  'tollgate', 'glowcapden', 'mazegate', 'bullshall', 'hornedthrone',
  'hoardchamber', 'scorchedhall', 'bonethrone', 'soulvault', 'chasmbridge', 'messhall',
  'warroom', 'fightingpit', 'candlenave', 'ritualcircle', 'cryptstairs',
  'assassinsgate', 'bloodfountain', 'bonestacks', 'catacombstairs', 'coffinhall', 'dripcave',
  'eggchamber', 'forgottenshrine', 'fungalarch', 'goblinpit', 'greengrotto', 'junkheap',
  'lamproom', 'minecart', 'mudtunnels', 'oozepit', 'oreshaft', 'ossuary',
  'poisongarden', 'serpentpit', 'shadowcourt', 'silkshaft', 'sporefield', 'stonegarden',
  'webbedhall', 'wizardstower',
];

/** Template key for a chamber name: lower-case letters only, or '' when no real tile exists. TILE_TEMPLATE_KEYS is the source of the valid keys and must match TEMPLATES in DcGameComponent.ts. */
export function tileTemplateKey(name: string): string {
  const k = name.toLowerCase().replace(/[^a-z]/g, '');
  return TILE_TEMPLATE_KEYS.indexOf(k) >= 0 ? k : '';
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
const onDungeonRun = new UiEvent('DcMenu-onDungeonRun');
const onOptions = new UiEvent('DcMenu-onOptions');
const onBack = new UiEvent('DcMenu-onBack');
const onStart = new UiEvent('DcMenu-onStart');
const onOptionsBack = new UiEvent('DcMenu-onOptionsBack');
const onHowToPlay = new UiEvent('DcMenu-onHowToPlay');
const onPlayers2 = new UiEvent('DcMenu-onPlayers2');
const onPlayers3 = new UiEvent('DcMenu-onPlayers3');
const onPlayers4 = new UiEvent('DcMenu-onPlayers4');
const onModeNormal = new UiEvent('DcMenu-onModeNormal');
const onModeFast = new UiEvent('DcMenu-onModeFast');

@uiViewModel()
export class DcMenuViewModel extends UiViewModel {
  public showMain: boolean = true;
  public showScrimmage: boolean = false;
  public showOptions: boolean = false;
  public showHow: boolean = false;
  public players2Sel: boolean = true;
  public players3Sel: boolean = false;
  public players4Sel: boolean = false;
  public modeNormalSel: boolean = true;
  public modeFastSel: boolean = false;
  /** Tap commands: XAML Buttons bind Command="{Binding events.onX}" (same pattern as DcHud). */
  override readonly events = {
    onScrimmage,
    onDungeonRun,
    onOptions,
    onBack,
    onStart,
    onOptionsBack,
    onHowToPlay,
    onPlayers2,
    onPlayers3,
    onPlayers4,
    onModeNormal,
    onModeFast,
  };
}

@component()
export class DcMenu extends Component {
  private viewModel: DcMenuViewModel = new DcMenuViewModel();
  private customUi: CustomUiComponent | null = null;
  /** Total seats including the human (2 to 4); AI rivals = players - 1. */
  private players: number = 2;
  private mode: DcPace = 'normal';

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      this.customUi = this.entity.getComponent(CustomUiComponent);
      if (!this.customUi) throw new Error('DcMenu entity has no CustomUiComponent');
      this.viewModel = new DcMenuViewModel();
      this.customUi.dataContext = this.viewModel;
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

  private showScreen(main: boolean, scrimmage: boolean, options: boolean): void {
    this.viewModel.showMain = main;
    this.viewModel.showScrimmage = scrimmage;
    this.viewModel.showOptions = options;
    this.viewModel.showHow = false;
  }

  private showMenu(): void {
    if (this.customUi === null) return;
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

  @subscribe(DcShowMenuEvent, {execution: ExecuteOn.Everywhere})
  onShowMenu(): void {
    this.guard(() => this.showMenu());
  }

  /** Scrimmage button: opens the setup screen (does not start a match). */
  @subscribe(onScrimmage, {execution: ExecuteOn.Everywhere})
  handleScrimmage(): void {
    this.guard(() => {
      if (this.customUi === null) return;
      this.setMode(getPace());
      this.showScreen(false, true, false);
      console.log('[DcMenu] scrimmage screen open');
    });
  }

  /** Start on the scrimmage screen: Players = total seats (rivals = players - 1), Mode drives the existing pace setting. */
  @subscribe(onStart, {execution: ExecuteOn.Everywhere})
  handleStart(): void {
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
    this.guard(() => this.showScreen(true, false, false));
  }

  @subscribe(onOptions, {execution: ExecuteOn.Everywhere})
  handleOptions(): void {
    this.guard(() => this.showScreen(false, false, true));
  }

  @subscribe(onOptionsBack, {execution: ExecuteOn.Everywhere})
  handleOptionsBack(): void {
    this.guard(() => this.showScreen(true, false, false));
  }

  /** Play: the roguelike Dungeon Run, no tutorial offer, straight onto board one (DcHud plays the lesson the first time). */
  @subscribe(onDungeonRun, {execution: ExecuteOn.Everywhere})
  handleDungeonRun(): void {
    this.guard(() => {
      if (this.customUi === null) return;
      setPace('normal'); // the run is always played at normal pace, even after a Fast scrimmage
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

  @subscribe(onPlayers2, {execution: ExecuteOn.Everywhere})
  handlePlayers2(): void {
    this.guard(() => this.setPlayers(2));
  }

  @subscribe(onPlayers3, {execution: ExecuteOn.Everywhere})
  handlePlayers3(): void {
    this.guard(() => this.setPlayers(3));
  }

  @subscribe(onPlayers4, {execution: ExecuteOn.Everywhere})
  handlePlayers4(): void {
    this.guard(() => this.setPlayers(4));
  }

  @subscribe(onModeNormal, {execution: ExecuteOn.Everywhere})
  handleModeNormal(): void {
    this.guard(() => this.setMode('normal'));
  }

  @subscribe(onModeFast, {execution: ExecuteOn.Everywhere})
  handleModeFast(): void {
    this.guard(() => this.setMode('fast'));
  }
}
