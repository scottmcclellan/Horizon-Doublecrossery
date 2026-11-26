/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 */
import {hudPxPerMeter, hudPxToTable} from './Board/BoardCamera';
import {
  CameraService,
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

// Temporary full-board mock: spawns 20 tiles (Toll Gate and Glowcap Den), one per board slot.
const TILE_BOARD_MOCK = true;
const TOLL_GATE_TEMPLATE = new TemplateAsset('@Templates/Tiles/TollGate.hstf');
const GLOWCAP_DEN_TEMPLATE = new TemplateAsset('@Templates/Tiles/GlowcapDen.hstf');

// HUD card geometry in the 1080 x 2340 design, mirrored from scripts/DcHud.ts lines 117-124 and UI/DcHud.xaml
// (board rect Margin 24,564 at line 150; card Grids Margin 46|540, 210 + 109 * row, 446 x 102 at lines 203-859).
const BOARD_X = 24;
const BOARD_Y = 564;
const CARD_X_LEFT = 46;
const CARD_X_RIGHT = 540;
const CARD_W = 446;
const CARD_H = 102;
const ROW0_Y = 210;
const ROW_PITCH = 109;
const TILE_W_M = 4.4;
const TILE_H_M = 1.0;
// Number of rows per column (20 spaces in a U).
const ROW_COUNT = 10;
// Y of every tile origin (table top).
const TILE_Y = 0;
// Total board spaces.
const SPACE_COUNT = ROW_COUNT * 2;

// Temporary pattern until tiles are chosen from the dealt board: spaces alternate in pairs
// (0,1 Toll Gate; 2,3 Glowcap Den; 4,5 Toll Gate; ...).
function mockTileFor(space: number): TemplateAsset {
  return Math.floor(space / 2) % 2 === 0 ? TOLL_GATE_TEMPLATE : GLOWCAP_DEN_TEMPLATE;
}

type SpawnedTile = Awaited<ReturnType<typeof WorldService.prototype.spawnTemplate>>;

/**
 * World position and orientation for a board space. Spaces 0..9 run up the left column
 * (space 0 at the bottom row); spaces 10..19 run down the right column (space 10 at the top row).
 * Left-column tiles (spaces 0..9) are flipped 180 degrees about Y so the vat faces the outer edge;
 * right-column tiles are not turned.
 * Verified in Horizon 2026-11-25: unrotated, the tile's vat (model -X end) appears on screen right.
 */
function tileSlotTransform(aspect: number, space: number): {x: number; z: number; flipped: boolean} {
  const isRight = space >= ROW_COUNT;
  const row = isRight ? space - ROW_COUNT : ROW_COUNT - 1 - space;
  const cx = BOARD_X + (isRight ? CARD_X_RIGHT : CARD_X_LEFT) + CARD_W / 2;
  const cy = BOARD_Y + ROW0_Y + row * ROW_PITCH + CARD_H / 2;
  const p = hudPxToTable(aspect, cx, cy);
  return {x: p.x, z: p.z, flipped: !isRight};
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
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    try {
      const f = (s: number): string => {
        const t = tileSlotTransform(aspect, s);
        return `(${t.x.toFixed(2)},${t.z.toFixed(2)})`;
      };
      const ppm = hudPxPerMeter(aspect);
      console.log(`[DcTile] slots aspect=${aspect.toFixed(2)} space0=${f(0)} space9=${f(9)} space10=${f(10)} space19=${f(19)} pxPerM=${ppm.toFixed(1)}`);
      console.log(`[DcTile] card=${(CARD_W / ppm).toFixed(2)}m x ${(CARD_H / ppm).toFixed(2)}m tile=${TILE_W_M}m x ${TILE_H_M}m`);
    } catch (error: unknown) {
      console.log(`[DcTile] slot log failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    let tollGate = 0;
    let glowcapDen = 0;
    for (let space = 0; space < SPACE_COUNT; space++) {
      try {
        const slot = tileSlotTransform(aspect, space);
        const template = mockTileFor(space);
        const entity = await WorldService.get().spawnTemplate({
          templateAsset: template,
          networkMode: NetworkMode.LocalOnly,
          position: new Vec3(slot.x, TILE_Y, slot.z),
          rotation: slot.flipped ? Quaternion.fromAxisAngle(Vec3.up, Math.PI) : null,
          scale: null,
        });
        if (entity.valid) {
          this.tiles.push(entity);
          if (template === GLOWCAP_DEN_TEMPLATE) glowcapDen++;
          else tollGate++;
        } else console.log(`[DcTile] spawn failed space=${space}: entity not valid`);
      } catch (error: unknown) {
        console.log(`[DcTile] spawn failed space=${space}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.log(`[DcTile] board mock spawned=${this.tiles.length}/${SPACE_COUNT} tollGate=${tollGate} glowcapDen=${glowcapDen} ms=n/a`);
  }
}
