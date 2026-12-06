/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 */
import {hudPxPerMeter, hudPxToTable} from './Board/BoardCamera';
import {DcBoardLenEvent, DcTileKeysEvent} from './DcMenu';
import type {DcBoardLenPayload, DcTileKeysPayload} from './DcMenu';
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
const MAZE_GATE_TEMPLATE = new TemplateAsset('@Templates/Tiles/MazeGate.hstf');
const BULLS_HALL_TEMPLATE = new TemplateAsset('@Templates/Tiles/BullsHall.hstf');
const HORNED_THRONE_TEMPLATE = new TemplateAsset('@Templates/Tiles/HornedThrone.hstf');
const HOARD_CHAMBER_TEMPLATE = new TemplateAsset('@Templates/Tiles/HoardChamber.hstf');
const SCORCHED_HALL_TEMPLATE = new TemplateAsset('@Templates/Tiles/ScorchedHall.hstf');
const BONE_THRONE_TEMPLATE = new TemplateAsset('@Templates/Tiles/BoneThrone.hstf');
const SOUL_VAULT_TEMPLATE = new TemplateAsset('@Templates/Tiles/SoulVault.hstf');
const CHASM_BRIDGE_TEMPLATE = new TemplateAsset('@Templates/Tiles/ChasmBridge.hstf');
const MESS_HALL_TEMPLATE = new TemplateAsset('@Templates/Tiles/MessHall.hstf');
const WAR_ROOM_TEMPLATE = new TemplateAsset('@Templates/Tiles/WarRoom.hstf');
const FIGHTING_PIT_TEMPLATE = new TemplateAsset('@Templates/Tiles/FightingPit.hstf');
const CANDLE_NAVE_TEMPLATE = new TemplateAsset('@Templates/Tiles/CandleNave.hstf');
const RITUAL_CIRCLE_TEMPLATE = new TemplateAsset('@Templates/Tiles/RitualCircle.hstf');
const CRYPT_STAIRS_TEMPLATE = new TemplateAsset('@Templates/Tiles/CryptStairs.hstf');
// Show the real template for the chamber dealt to each space (keys from DcHud); false = the mock pattern only, as before.
const REAL_TILES_ENABLED = true;

// Template per key (DcMenu tileTemplateKey); the mock pattern uses the first two.
const TEMPLATES: Record<string, TemplateAsset> = {
  tollgate: TOLL_GATE_TEMPLATE,
  glowcapden: GLOWCAP_DEN_TEMPLATE,
  mazegate: MAZE_GATE_TEMPLATE,
  bullshall: BULLS_HALL_TEMPLATE,
  hornedthrone: HORNED_THRONE_TEMPLATE,
  hoardchamber: HOARD_CHAMBER_TEMPLATE,
  scorchedhall: SCORCHED_HALL_TEMPLATE,
  bonethrone: BONE_THRONE_TEMPLATE,
  soulvault: SOUL_VAULT_TEMPLATE,
  chasmbridge: CHASM_BRIDGE_TEMPLATE,
  messhall: MESS_HALL_TEMPLATE,
  warroom: WAR_ROOM_TEMPLATE,
  fightingpit: FIGHTING_PIT_TEMPLATE,
  candlenave: CANDLE_NAVE_TEMPLATE,
  ritualcircle: RITUAL_CIRCLE_TEMPLATE,
  cryptstairs: CRYPT_STAIRS_TEMPLATE,
};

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
function mockTileFor(slot: number): string {
  return Math.floor(slot / 2) % 2 === 0 ? 'tollgate' : 'glowcapden';
}

type SpawnedTile = Awaited<ReturnType<typeof WorldService.prototype.spawnTemplate>>;
interface SlotTile {
  entity: SpawnedTile;
  key: string;
}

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
  // Tile per HUD slot with the template key it shows (undefined while the slot has none).
  private tiles: Array<SlotTile | undefined> = [];
  // Parked tiles per template key, reused instead of spawning again.
  private pool: Record<string, SpawnedTile[]> = {};
  // Template key per space from DcHud (empty = no real tile); empty until the first event, which gives the mock board.
  private spaceKeys: string[] = [];
  private keysSig = '';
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

  @subscribe(DcTileKeysEvent, {execution: ExecuteOn.Everywhere})
  onTileKeys(payload: DcTileKeysPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    if (!TILE_BOARD_MOCK || !REAL_TILES_ENABLED || payload.keys === this.keysSig) return;
    this.keysSig = payload.keys;
    this.spaceKeys = payload.keys.split(',');
    this.requestTileSync();
  }

  private requestTileSync(): void {
    this.syncTiles().catch((error: unknown) => {
      console.log(`[DcTile] board mock failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Template key a slot should show: the real one for its space when known, else the mock pattern; undefined when the slot is unused. */
  private wantedKey(boardLen: number, slot: number): {key: string; real: boolean} | undefined {
    const space = slotToSpace(boardLen, slot);
    if (space < 0) return undefined;
    const k = REAL_TILES_ENABLED ? (this.spaceKeys[space] ?? '') : '';
    if (k !== '' && TEMPLATES[k] !== undefined) return {key: k, real: true};
    return {key: mockTileFor(slot), real: false};
  }

  /** Puts a slot's tile back in the pool of its template key, parked off the table. */
  private releaseSlot(slot: number): void {
    const cur = this.tiles[slot];
    if (cur === undefined) return;
    this.tiles[slot] = undefined;
    const tf = cur.entity.getComponent(TransformComponent);
    if (tf) tf.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
    const list = this.pool[cur.key] ?? [];
    list.push(cur.entity);
    this.pool[cur.key] = list;
  }

  /** Makes every slot in use show its wanted template (reusing pooled tiles, spawning only when the pool is empty) and parks the rest. */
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
    let reused = 0;
    let real = 0;
    let mock = 0;
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      if (this.again) return; // the board changed mid-pass: start over
      const want = this.wantedKey(boardLen, slot);
      if (want !== undefined) {
        if (want.real) real++;
        else mock++;
      }
      try {
        const slotPos = tileSlotTransform(aspect, slot);
        const rot = Quaternion.fromAxisAngle(Vec3.up, slotPos.flipped ? Math.PI : 0);
        const cur = this.tiles[slot];
        if (cur !== undefined && (want === undefined || cur.key !== want.key)) this.releaseSlot(slot);
        if (want === undefined) continue;
        if (this.tiles[slot] !== undefined) {
          const tf = this.tiles[slot]!.entity.getComponent(TransformComponent);
          if (tf) tf.worldPosition = new Vec3(slotPos.x, TILE_Y, slotPos.z);
          else console.log(`[DcTile] no transform on tile slot=${slot}`);
          continue;
        }
        const pooled = (this.pool[want.key] ?? []).pop();
        if (pooled !== undefined) {
          const tf = pooled.getComponent(TransformComponent);
          if (tf) {
            tf.worldPosition = new Vec3(slotPos.x, TILE_Y, slotPos.z);
            tf.worldRotation = rot;
            this.tiles[slot] = {entity: pooled, key: want.key};
            reused++;
            continue;
          }
          console.log(`[DcTile] no transform on pooled tile key=${want.key}`);
        }
        const template = TEMPLATES[want.key];
        if (template === undefined) continue;
        const entity = await WorldService.get().spawnTemplate({
          templateAsset: template,
          networkMode: NetworkMode.LocalOnly,
          position: new Vec3(slotPos.x, TILE_Y, slotPos.z),
          rotation: slotPos.flipped ? rot : null,
          scale: null,
        });
        if (entity.valid) {
          this.tiles[slot] = {entity, key: want.key};
          spawned++;
        } else console.log(`[DcTile] spawn failed slot=${slot}: entity not valid`);
      } catch (error: unknown) {
        console.log(`[DcTile] spawn failed slot=${slot}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.log(`[DcTiles] sync real=${real} mock=${mock} spawned=${spawned} reused=${reused}`);
  }
}
