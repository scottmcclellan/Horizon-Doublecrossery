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
/** DcHud -> DcMenu: show the menu (the HUD hides itself). */
export const DcShowMenuEvent = new LocalEvent('Dc-ShowMenu', DcMenuEmptyPayload);

const onScrimmage = new UiEvent('DcMenu-onScrimmage');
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
  /** Tap commands: XAML Buttons bind Command="{Binding events.onX}" (same pattern as DcHud). */
  override readonly events = {
    onScrimmage,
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
      if (this.customUi === null) return;
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcStartScrimmageEvent, {opponents: this.opponents});
    });
  }

  @subscribe(onTutorial, {execution: ExecuteOn.Everywhere})
  handleTutorial(): void {
    this.guard(() => {
      if (this.customUi === null) return;
      this.customUi.isVisible = false;
      this.viewModel.showHow = false;
      EventService.sendLocally(DcStartTutorialEvent, {});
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
