/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 *
 * TEMPORARY (plan p1-t7 runtime test): on start it spawns 6 local-only copies of
 * Templates/Board/BoardPiece.hstf in a row beside the scene's BoardPiece_1, logs one
 * "[DcSpawn] spawned=..." line, then bobs the last piece up and down from code for
 * 10 seconds and logs "[DcSpawn] moved ok". Remove once the result is recorded.
 */
import {
  Component,
  component,
  ExecuteOn,
  NetworkingService,
  NetworkMode,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  subscribe,
  TemplateAsset,
  TransformComponent,
  Vec3,
  WorldService,
  type Entity,
  type EventSubscription,
  type OnWorldUpdateEventPayload,
} from 'meta/worlds';

// Temporary test tuning. BoardPiece_1 in space.hstf sits at (0, 0.1, 0) under the
// identity-transform SurfaceObjects parent; the piece mesh size is not decodable
// from the scene file, so the footprint and height below are assumptions.
const BOARD_PIECE_TEMPLATE = new TemplateAsset('@Templates/Board/BoardPiece.hstf');
const PIECE_COUNT = 6;
const BASE_POSITION = {x: 0, y: 0.1, z: 0}; // BoardPiece_1 world position
const ROW_OFFSET_Z = 2.5; // row sits toward the camera (+Z) of BoardPiece_1
const ROW_SPACING_X = 1.5;
const PIECE_HEIGHT = 0.2; // assumed slab height; bob amplitude
const BOB_PERIOD_SEC = 2;
const MOVE_DURATION_SEC = 10;

function round2(n: number): string {
  return (Math.round(n * 100) / 100).toFixed(2);
}

@component()
export class DcGameComponent extends Component {
  private bobPiece: Entity | null = null;
  private bobBaseY = 0;
  private bobElapsedSec = 0;
  private bobTick: EventSubscription | null = null;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    void this.runSpawnTest();
  }

  private async runSpawnTest(): Promise<void> {
    const results = await Promise.all(
      Array.from({length: PIECE_COUNT}, (_, i) => {
        const x = BASE_POSITION.x + (i - (PIECE_COUNT - 1) / 2) * ROW_SPACING_X;
        const position = new Vec3(x, BASE_POSITION.y, BASE_POSITION.z + ROW_OFFSET_Z);
        return WorldService.get()
          .spawnTemplate({
            templateAsset: BOARD_PIECE_TEMPLATE,
            networkMode: NetworkMode.LocalOnly,
            position,
            rotation: null,
            scale: null,
          })
          .then((entity): Entity | string => entity)
          .catch((error: unknown): Entity | string => (error instanceof Error ? error.message : String(error)));
      }),
    );

    const spawned: Entity[] = [];
    let firstError: string | null = null;
    for (const r of results) {
      if (typeof r === 'string') {
        firstError = firstError ?? r;
      } else if (r.valid) {
        spawned.push(r);
      }
    }
    const positions = spawned.map(e => {
      const p = e.getComponent(TransformComponent)?.worldPosition;
      return p ? `${round2(p.x)},${round2(p.y)},${round2(p.z)}` : 'n/a';
    });
    const failed = PIECE_COUNT - spawned.length;
    console.log(
      `[DcSpawn] spawned=${spawned.length}/${PIECE_COUNT} failed=${failed} positions=${positions.join(' ')}` +
        (firstError != null ? ` firstError=${firstError}` : ''),
    );

    const last = spawned.length > 0 ? spawned[spawned.length - 1] : null;
    const tx = last?.getComponent(TransformComponent);
    if (last == null || !tx) return;
    this.bobPiece = last;
    this.bobBaseY = tx.worldPosition.y;
    this.bobElapsedSec = 0;
    this.bobTick = this.subscribe(OnWorldUpdateEvent, (ev: OnWorldUpdateEventPayload) => this.onBobTick(ev));
  }

  private onBobTick(ev: OnWorldUpdateEventPayload): void {
    const piece = this.bobPiece;
    const tx = piece != null && piece.valid ? piece.getComponent(TransformComponent) : null;
    if (!tx) {
      this.stopBob();
      return;
    }
    this.bobElapsedSec += ev.deltaTime;
    const pos = tx.worldPosition;
    if (this.bobElapsedSec >= MOVE_DURATION_SEC) {
      tx.worldPosition = new Vec3(pos.x, this.bobBaseY, pos.z);
      const end = tx.worldPosition;
      console.log(`[DcSpawn] moved ok, final=${round2(end.x)},${round2(end.y)},${round2(end.z)}`);
      this.stopBob();
      return;
    }
    const offset = PIECE_HEIGHT * Math.sin((2 * Math.PI * this.bobElapsedSec) / BOB_PERIOD_SEC);
    tx.worldPosition = new Vec3(pos.x, this.bobBaseY + offset, pos.z);
  }

  private stopBob(): void {
    this.bobTick?.disconnect();
    this.bobTick = null;
    this.bobPiece = null;
  }
}
