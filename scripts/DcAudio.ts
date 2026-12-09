/**
 * DcAudio: plays the music loop (Audio/Music/doublecrossery_lofi.ogg) and saves the Options settings (Music and Sound sliders, Haptics).
 * Attached to the DcAudio scene entity, which carries the music SoundComponent (doublecrossery_lofi.ogg, loop, non-spatial,
 * script-triggered). The music starts once on the client and never restarts between menu and board; the Music slider sets its
 * volume, and stops it at 0. Settings are one number (fxEncoded, see DcFeedback) in the player variable DC_FX_VAR, read on the server when
 * the player joins and written whenever a toggle changes after that read.
 */
import {
  Component,
  EventService,
  ExecuteOn,
  NetworkEvent,
  NetworkingService,
  OnEntityStartEvent,
  OnPlayerCreateEvent,
  PlayerService,
  PlayerVariablesService,
  SoundComponent,
  component,
  property,
  serializable,
  subscribe,
} from 'meta/worlds';
import type {Entity, Maybe, OnPlayerCreateEventPayload} from 'meta/worlds';
import {applySavedFx, fxEncoded, fxLevelFraction, onFxChanged} from './DcFeedback';

/** The player variable holding the settings bitmask. Renaming it resets every player's settings. */
const DC_FX_VAR = 'dc_fx_v1';
/** Seconds the music fades out when the Music toggle is switched off. */
const MUSIC_FADE_OUT_S = 0.4;
/** Music volume with the Music slider at full; the default slider level 7 of 10 gives the old quiet 0.35. */
const MUSIC_MAX_VOLUME = 0.5;

@serializable()
export class DcFxNetPayload {
  @property() public readonly player: Maybe<Entity> = null;
  @property() public readonly mask: number = 0;
  constructor(player: Maybe<Entity> = null, mask: number = 0) {
    this.player = player;
    this.mask = mask;
  }
}
/** Server -> clients: a player's saved settings. */
export const DcFxNetLoadedEvent = new NetworkEvent('DcFxNetLoaded', DcFxNetPayload);
/** Client -> server: store these settings for the player. */
export const DcFxNetWriteEvent = new NetworkEvent('DcFxNetWrite', DcFxNetPayload);

@component()
export class DcAudio extends Component {
  private music: SoundComponent | null = null;
  private musicPlaying = false;
  /** Server: players whose settings have been read (writes before the read are dropped, so a slow load never overwrites). */
  private loaded = new Set<Entity>();

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      this.music = this.entity.getComponent(SoundComponent);
      if (this.music === null) console.log('[DcAudio] no music SoundComponent');
      this.syncMusic();
      onFxChanged((fromUser) => {
        this.syncMusic();
        if (fromUser) this.sendWrite();
      });
    } catch (e) {
      console.log(`[DcAudio] start failed ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private syncMusic(): void {
    const m = this.music;
    if (m === null) return;
    const vol = MUSIC_MAX_VOLUME * fxLevelFraction('music');
    const want = vol > 0;
    m.playVolume = vol;
    if (want === this.musicPlaying) return;
    this.musicPlaying = want;
    if (want) m.play();
    else m.stop(MUSIC_FADE_OUT_S);
    console.log(`[DcAudio] music ${want ? 'playing' : 'stopped'} volume=${vol.toFixed(2)}`);
  }

  private sendWrite(): void {
    try {
      const local = PlayerService.get().getLocalPlayer();
      if (local == null) return;
      EventService.sendGlobally(DcFxNetWriteEvent, new DcFxNetPayload(local, fxEncoded()));
    } catch (e) {
      console.log(`[DcAudio] save failed ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ---- Server ----
  @subscribe(OnPlayerCreateEvent, {execution: ExecuteOn.Everywhere})
  onPlayerCreate(payload: OnPlayerCreateEventPayload): void {
    if (!NetworkingService.get().isServerContext() || payload.entity == null) return;
    const player = payload.entity;
    PlayerVariablesService.get()
      .fetchVariable<number>(player, DC_FX_VAR)
      .then((saved) => {
        const raw: unknown = saved;
        // Stored as DcFeedback's fxEncoded number (>= 1000), or as the old on/off bitmask + 1; 0 = never saved.
        if (typeof raw !== 'number' || raw < 1) {
          this.loaded.add(player);
          console.log('[DcAudio] settings never saved, defaults kept');
          return;
        }
        const mask = raw >= 1000 ? Math.floor(raw) : Math.floor(raw) - 1;
        this.loaded.add(player);
        console.log(`[DcAudio] settings loaded value=${mask}`);
        EventService.sendGlobally(DcFxNetLoadedEvent, new DcFxNetPayload(player, mask));
      })
      .catch((e: unknown) => console.log(`[DcAudio] settings load failed ${e instanceof Error ? e.message : String(e)}`));
  }

  @subscribe(DcFxNetWriteEvent, {execution: ExecuteOn.Everywhere})
  onNetWrite(payload: DcFxNetPayload): void {
    if (!NetworkingService.get().isServerContext() || payload.player == null) return;
    let found: Entity | null = null;
    for (const p of this.loaded) {
      if (p === payload.player || (p.name !== '' && p.name === payload.player.name)) found = p;
    }
    if (found === null) return;
    PlayerVariablesService.get()
      .setVariable(found, DC_FX_VAR, Math.floor(payload.mask))
      .then(() => console.log(`[DcAudio] settings saved value=${payload.mask}`))
      .catch((e: unknown) => console.log(`[DcAudio] settings save failed ${e instanceof Error ? e.message : String(e)}`));
  }

  // ---- Client ----
  @subscribe(DcFxNetLoadedEvent, {execution: ExecuteOn.Everywhere})
  onNetLoaded(payload: DcFxNetPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    const ps = PlayerService.get();
    if (ps.getLocalPlayer() == null || !ps.isLocalPlayer(payload.player)) return;
    applySavedFx(payload.mask);
  }
}
