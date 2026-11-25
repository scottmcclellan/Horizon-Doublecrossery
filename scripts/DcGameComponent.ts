/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 */
import {
  Component,
  component,
  ExecuteOn,
  NetworkingService,
  NetworkMode,
  OnEntityStartEvent,
  Quaternion,
  subscribe,
  TemplateAsset,
  TransformComponent,
  Vec3,
  WorldService,
} from 'meta/worlds';

// Temporary probe: spawns two copies of the Toll Gate tile template.
const TILE_SPAWN_PROBE = true;
const TOLL_GATE_TEMPLATE = new TemplateAsset('@Templates/Tiles/TollGate.hstf');

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

@component()
export class DcGameComponent extends Component {
  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    if (TILE_SPAWN_PROBE) {
      this.runTileSpawnProbe().catch((error: unknown) => {
        console.log(`[DcTile] spawn failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  private async runTileSpawnProbe(): Promise<void> {
    const specs = [
      {label: 'A', position: new Vec3(-2.5, 0, 2.5), rotation: null as Quaternion | null},
      // Right-hand column tiles are turned around: 180 degrees about world Y.
      {label: 'B', position: new Vec3(2.5, 0, 2.5), rotation: Quaternion.fromAxisAngle(Vec3.up, Math.PI)},
    ];
    for (const spec of specs) {
      try {
        const entity = await WorldService.get().spawnTemplate({
          templateAsset: TOLL_GATE_TEMPLATE,
          networkMode: NetworkMode.LocalOnly,
          position: spec.position,
          rotation: spec.rotation,
          scale: null,
        });
        const ok = entity.valid;
        const p = entity.getComponent(TransformComponent)?.worldPosition;
        const pos = p ? `${round2(p.x)},${round2(p.y)},${round2(p.z)}` : 'n/a';
        console.log(`[DcTile] spawn ${spec.label} ok=${ok} pos=${pos}`);
      } catch (error: unknown) {
        console.log(`[DcTile] spawn failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }
}
