/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 */
import {hudPxPerMeter, hudPxToTable} from './Board/BoardCamera';
import {DcBoardLenEvent} from './DcMenu';
import type {DcBoardLenPayload} from './DcMenu';
import {slotCell, slotToSpace} from './DcHud';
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

// Temporary full-board mock: spawns a tile for every HUD slot in use (Toll Gate and Glowcap Den alternating in pairs).
const TILE_BOARD_MOCK = true;
const TOLL_GATE_TEMPLATE = new TemplateAsset('@Templates/Tiles/TollGate.hstf');
const GLOWCAP_DEN_TEMPLATE = new TemplateAsset('@Templates/Tiles/GlowcapDen.hstf');

// HUD card geometry in the 1080 x 2340 design, mirrored from scripts/DcHud.ts (card geometry constants) and UI/DcHud.xaml
// (board rect Margin 24,564; card Grids Margin 46|540, 210 + 109 * row, 446 x 102).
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
// HUD slots 0..19 (10 rows per column, a U); DcHud's spaceToSlot / slotToSpace say which slots a board of L spaces uses.
const SLOT_COUNT = 20;
// Y of every tile origin (table top).
const TILE_Y = 0;
// Unused slots' tiles wait here, far off to the side of the table (the camera never sees it).
const PARK_X = 5000;

// Temporary pattern until tiles are chosen from the dealt board: slots alternate in pairs
// (0,1 Toll Gate; 2,3 Glowcap Den; 4,5 Toll Gate; ...). Same as the old space pattern on a 20 space board.
function mockTileFor(slot: number): TemplateAsset {
  return Math.floor(slot / 2) % 2 === 0 ? TOLL_GATE_TEMPLATE : GLOWCAP_DEN_TEMPLATE;
}

type SpawnedTile = Awaited<ReturnType<typeof WorldService.prototype.spawnTemplate>>;

/**
 * World position and orientation for an HUD slot. Slots 0..9 run up the left column (slot 0 at the bottom row);
 * slots 10..19 run down the right column (slot 10 at the top row); DcHud's slotCell gives column and row.
 * Left-column tiles are flipped 180 degrees about Y so the vat faces the outer edge; right-column tiles are not turned.
 * Verified in Horizon 2026-11-25: unrotated, the tile's vat (model -X end) appears on screen right.
 */
function tileSlotTransform(aspect: number, slot: number): {x: number; z: number; flipped: boolean} {
  const cell = slotCell(slot);
  const cx = BOARD_X + (cell.left ? CARD_X_LEFT : CARD_X_RIGHT) + CARD_W / 2;
  const cy = BOARD_Y + ROW0_Y + cell.row * ROW_PITCH + CARD_H / 2;
  const p = hudPxToTable(aspect, cx, cy);
  return {x: p.x, z: p.z, flipped: cell.left};
}

@component()
export class DcGameComponent extends Component {
  // Spawned tile per HUD slot (undefined until the slot is first in use).
  private tiles: Array<SpawnedTile | undefined> = [];
  // Board length of the match showing; the full board until DcHud says otherwise.
  private boardLen = SLOT_COUNT;
  private syncing = false;
  private again = false;
  private logged = false;

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    if (NetworkingService.get().isServerContext()) return;
    if (TILE_BOARD_MOCK) this.requestTileSync();
  }

  @subscribe(DcBoardLenEvent, {execution: ExecuteOn.Everywhere})
  onBoardLen(payload: DcBoardLenPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    if (!TILE_BOARD_MOCK || payload.boardLen === this.boardLen) return;
    this.boardLen = payload.boardLen;
    this.requestTileSync();
  }

  private requestTileSync(): void {
    this.syncTiles().catch((error: unknown) => {
      console.log(`[DcTile] board mock failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Spawns a tile for every slot in use that has none, moves the tiles of slots in use to their slot and parks the rest. */
  private async syncTiles(): Promise<void> {
    if (this.syncing) {
      this.again = true;
      return;
    }
    this.syncing = true;
    try {
      do {
        this.again = false;
        await this.syncOnce();
      } while (this.again);
    } finally {
      this.syncing = false;
    }
  }

  private async syncOnce(): Promise<void> {
    // No clock is available in this file without a new import, so elapsed time is not measured.
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    const boardLen = this.boardLen;
    if (!this.logged) {
      this.logged = true;
      try {
        const f = (slot: number): string => {
          const t = tileSlotTransform(aspect, slot);
          return `(${t.x.toFixed(2)},${t.z.toFixed(2)})`;
        };
        const ppm = hudPxPerMeter(aspect);
        console.log(`[DcTile] slots aspect=${aspect.toFixed(2)} slot0=${f(0)} slot9=${f(9)} slot10=${f(10)} slot19=${f(19)} pxPerM=${ppm.toFixed(1)}`);
        console.log(`[DcTile] card=${(CARD_W / ppm).toFixed(2)}m x ${(CARD_H / ppm).toFixed(2)}m tile=${TILE_W_M}m x ${TILE_H_M}m`);
      } catch (error: unknown) {
        console.log(`[DcTile] slot log failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    let spawned = 0;
    let used = 0;
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      if (this.again) return; // the board length changed mid-pass: start over
      const inUse = slotToSpace(boardLen, slot) >= 0;
      if (inUse) used++;
      try {
        const slotPos = tileSlotTransform(aspect, slot);
        const existing = this.tiles[slot];
        if (existing !== undefined) {
          const tf = existing.getComponent(TransformComponent);
          if (tf) tf.worldPosition = inUse ? new Vec3(slotPos.x, TILE_Y, slotPos.z) : new Vec3(PARK_X, TILE_Y, 0);
          else console.log(`[DcTile] no transform on tile slot=${slot}`);
        } else if (inUse) {
          const entity = await WorldService.get().spawnTemplate({
            templateAsset: mockTileFor(slot),
            networkMode: NetworkMode.LocalOnly,
            position: new Vec3(slotPos.x, TILE_Y, slotPos.z),
            rotation: slotPos.flipped ? Quaternion.fromAxisAngle(Vec3.up, Math.PI) : null,
            scale: null,
          });
          if (entity.valid) {
            this.tiles[slot] = entity;
            spawned++;
          } else console.log(`[DcTile] spawn failed slot=${slot}: entity not valid`);
        }
      } catch (error: unknown) {
        console.log(`[DcTile] spawn failed slot=${slot}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.log(`[DcTile] board mock boardLen=${boardLen} slotsInUse=${used} newlySpawned=${spawned} ms=n/a`);
  }
}
