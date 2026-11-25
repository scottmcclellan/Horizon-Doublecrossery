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

// Temporary full-board mock: spawns 20 copies of the Toll Gate tile, one per board slot.
const TILE_BOARD_MOCK = true;
const TOLL_GATE_TEMPLATE = new TemplateAsset('@Templates/Tiles/TollGate.hstf');

// Board layout, world meters, table top at Y = 0, +Z toward the bottom of the screen (from the HUD layout; tune here).
// Left column at X = -COLUMN_X, right column at X = +COLUMN_X.
const COLUMN_X = 2.44;
// Z of the center of the top row (row 0).
const ROW_TOP_Z = -4.9;
// Z distance between adjacent row centers.
const ROW_PITCH_Z = 1.114;
// Number of rows per column (20 spaces in a U).
const ROW_COUNT = 10;
// Y of every tile origin (table top).
const TILE_Y = 0;
// Total board spaces.
const SPACE_COUNT = ROW_COUNT * 2;

type SpawnedTile = Awaited<ReturnType<typeof WorldService.prototype.spawnTemplate>>;

/**
 * World position and orientation for a board space. Spaces 0..9 run up the left column
 * (space 0 at the bottom row); spaces 10..19 run down the right column (space 10 at the top row).
 * Left-column tiles (spaces 0..9) are flipped 180 degrees about Y so the vat faces the outer edge;
 * right-column tiles are not turned.
 * Verified in Horizon 2026-11-25: unrotated, the tile's vat (model -X end) appears on screen right.
 */
function tileSlotTransform(space: number): {x: number; z: number; flipped: boolean} {
  const isRight = space >= ROW_COUNT;
  const row = isRight ? space - ROW_COUNT : ROW_COUNT - 1 - space;
  return {
    x: isRight ? COLUMN_X : -COLUMN_X,
    z: ROW_TOP_Z + row * ROW_PITCH_Z,
    flipped: !isRight,
  };
}

@component()
export class DcGameComponent extends Component {
  private tiles: SpawnedTile[] = [];

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    if (TILE_BOARD_MOCK) {
      this.spawnTileBoardMock().catch((error: unknown) => {
        console.log(`[DcTile] board mock failed: ${error instanceof Error ? error.message : String(error)}`);
      });
    }
  }

  private async spawnTileBoardMock(): Promise<void> {
    // No clock is available in this file without a new import, so elapsed time is not measured.
    for (let space = 0; space < SPACE_COUNT; space++) {
      try {
        const slot = tileSlotTransform(space);
        const entity = await WorldService.get().spawnTemplate({
          templateAsset: TOLL_GATE_TEMPLATE,
          networkMode: NetworkMode.LocalOnly,
          position: new Vec3(slot.x, TILE_Y, slot.z),
          rotation: slot.flipped ? Quaternion.fromAxisAngle(Vec3.up, Math.PI) : null,
          scale: null,
        });
        if (entity.valid) this.tiles.push(entity);
        else console.log(`[DcTile] spawn failed space=${space}: entity not valid`);
      } catch (error: unknown) {
        console.log(`[DcTile] spawn failed space=${space}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.log(`[DcTile] board mock spawned=${this.tiles.length}/${SPACE_COUNT} ms=n/a`);
  }
}
