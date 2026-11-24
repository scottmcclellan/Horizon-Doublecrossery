/**
 * DcHud: client-side HUD script, attached to the DcHud entity (ScreenSpace CustomUi panel
 * showing UI/DcHud.xaml). Currently only the p2-t2 sprite test: binds the arch texture
 * from ./DcSpriteProbe to the XAML Image via the view model and logs one "[DcHudTest]" line.
 */
import {
  Component,
  CustomUiComponent,
  ExecuteOn,
  NetworkingService,
  OnEntityStartEvent,
  UiViewModel,
  component,
  subscribe,
  uiViewModel,
} from 'meta/worlds';
import type {Maybe, TextureAsset} from 'meta/worlds';
import {DC_SPRITE_PROBE} from './DcSpriteProbe';

@uiViewModel()
export class DcHudViewModel extends UiViewModel {
  /** Bound to the Image Source in UI/DcHud.xaml. */
  public spriteImage: Maybe<TextureAsset> = DC_SPRITE_PROBE;
}

@component()
export class DcHud extends Component {
  private viewModel: DcHudViewModel = new DcHudViewModel();

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      const customUi = this.entity.getComponent(CustomUiComponent);
      if (!customUi) throw new Error('DcHud entity has no CustomUiComponent');
      this.viewModel = new DcHudViewModel();
      customUi.dataContext = this.viewModel;
      console.log('[DcHudTest] image bound ok');
    } catch (e) {
      console.log(`[DcHudTest] ERROR ${e instanceof Error ? e.message : String(e)}`);
    }
  }
}
