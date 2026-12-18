/**
 * DcGameComponent: the client-side game script for Doublecrossery,
 * attached to the GameRoot entity. Add the game rules here.
 */
import {gameplayCameraPose, hudPxPerMeter, hudPxToTable} from './Board/BoardCamera';
import {
  CREATURE_DELAY_S,
  DcBoardCamPoseEvent,
  DcPiecesStandingEvent,
  DcTilePiecesEvent,
  DcBoardLenEvent,
  DcBestiaryEvent,
  DcBestiaryInfoEvent,
  DcIntroAbortEvent,
  DcIntroDoneEvent,
  DcIntroFadeEvent,
  DcSaveLoadedEvent,
  DcSaveRequestEvent,
  DcSaveWriteEvent,
  DcIntroStartEvent,
  DcMenuBgReadyEvent,
  DcShowMenuEvent,
  DcStartDungeonRunEvent,
  DcStartScrimmageEvent,
  DcStartTutorialEvent,
  DcTileKeysEvent,
  DcTileOwnersEvent,
  DROP_TIME_S,
  BOUNCE_TIME_S,
  INTRO_MAX_S,
  LEAD_IN_S,
  INTRO_ORDER,
  SETTLE_S,
  INTRO_HUD_FADE_S,
  SLIDE_S,
  STAGGER_S,
  introDropStartS,
  tileDropHeight,
  creatureHomeKeys,
} from './DcMenu';
import type {DcBestiaryPayload, DcBoardLenPayload, DcIntroStartPayload, DcSaveWritePayload, DcTileKeysPayload, DcTileOwnersPayload, DcTilePiecesPayload} from './DcMenu';
import {DcPawnsEvent, DcPawnsStandingEvent, slotCell, slotToSpace, spaceToSlot} from './DcHud';
import type {DcPawnsPayload} from './DcHud';
import {dcFeedback} from './DcFeedback';
import {MinotaurShapeAnimator} from './Creatures/MinotaurShapeAnimator';
import {CreatureLoopAnimator} from './Creatures/CreatureLoopAnimator';
import {MENU_ZOOM_MIN, installMenuZoomKeys, menuZoomTouchEnd, menuZoomTouchMove, menuZoomTouchStart, resetMenuZoom, stepMenuZoom} from './Camera/DcMenuZoom';
import {OnTouchInputEndedEvent, OnTouchInputMovedEvent, OnTouchInputStartedEvent} from 'meta/worlds';
import type {TouchInputEventPayload} from 'meta/worlds';
import {
  CameraService,
  Component,
  component,
  EventService,
  ExecuteOn,
  NetworkEvent,
  OnPlayerCreateEvent,
  OnPlayerDestroyEvent,
  PlayerService,
  PlayerVariablesService,
  property,
  serializable,
  VfxComponent,
  NetworkingService,
  NetworkMode,
  OnEntityStartEvent,
  OnWorldUpdateEvent,
  OnWorldUpdateEventPayload,
  Quaternion,
  subscribe,
  TemplateAsset,
  TransformComponent,
  Vec3,
  WorldService,
} from 'meta/worlds';
import type {Entity, Maybe, OnPlayerCreateEventPayload, OnPlayerDestroyEventPayload} from 'meta/worlds';

// ---- Run save (one string in a player variable) ----
// PlayerVariablesService is server only and takes numbers or JSON objects, never raw strings, so the string is stored as {v: 1, d: string}.
// HUD side (this client): the local events DcSaveLoadedEvent / DcSaveWriteEvent / DcSaveRequestEvent live in DcMenu.ts (DcHud cannot import this file: cycle). Client <-> server: the Net events below.

/** Client -> server: store this string for the player. */
@serializable()
export class DcSaveNetWritePayload {
  @property() public readonly player: Maybe<Entity> = null;
  @property() public readonly json: string = '';
  constructor(player: Maybe<Entity> = null, json: string = '') {
    this.player = player;
    this.json = json;
  }
}
export const DcSaveNetWriteEvent = new NetworkEvent('DcSaveNetWrite', DcSaveNetWritePayload);
/** Client -> server: send the loaded saves again. */
@serializable()
export class DcSaveNetResendPayload {
  @property() public readonly variableName: string = '';
  constructor(variableName: string = '') {
    this.variableName = variableName;
  }
}
export const DcSaveNetResendEvent = new NetworkEvent('DcSaveNetResend', DcSaveNetResendPayload);
/** Server -> clients: a player's saved string (each client keeps only its own player's). */
@serializable()
export class DcSaveNetLoadedPayload {
  @property() public readonly player: Maybe<Entity> = null;
  @property() public readonly json: string = '';
  constructor(player: Maybe<Entity> = null, json: string = '') {
    this.player = player;
    this.json = json;
  }
}
export const DcSaveNetLoadedEvent = new NetworkEvent('DcSaveNetLoaded', DcSaveNetLoadedPayload);

/** The player variable that holds the save (created by the backend on first write). Renaming it starts every player from nothing. */
const DC_SAVE_VAR: string = 'dc_save_v1';
/** A player variable holds a number or a JSON object of at most this many characters (SavedPlayerNumber.ts header). */
const DC_SAVE_MAX_CHARS: number = 10000;
/** Fewest seconds between two writes sent to the server. */
const DC_SAVE_MIN_WRITE_S: number = 2;
/** How many times a failed save load is retried before giving up. */
const DC_SAVE_LOAD_RETRIES: number = 5;
/** Seconds between save load retries. */
const DC_SAVE_LOAD_RETRY_S: number = 5;

/** True when the save object for `json` fits the player variable limit (the string is JSON-escaped inside the object). */
function dcSaveFits(json: string): boolean {
  return JSON.stringify({v: 1, d: json}).length <= DC_SAVE_MAX_CHARS;
}

function dcSaveMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The string inside a stored save object, or '' for nothing saved or anything malformed. */
function dcSaveUnwrap(raw: unknown): string {
  if (typeof raw !== 'object' || raw === null) return '';
  const o = raw as {v?: unknown; d?: unknown};
  return o.v === 1 && typeof o.d === 'string' ? o.d : '';
}

/** Server-side state of one player's save. */
class DcSaveSlot {
  public loaded = false;
  public json = '';
  public writing = false;
  public pending: string | null = null;
  /** A fetch is in flight. */
  public fetching = false;
  /** Load attempts that have failed so far. */
  public failures = 0;
  /** Seconds until the next retry; null when no retry is scheduled. */
  public retryIn: number | null = null;
  /** The write-before-load log line has been printed for this session. */
  public dropLogged = false;
}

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
const ASSASSINS_GATE_TEMPLATE = new TemplateAsset('@Templates/Tiles/AssassinsGate.hstf');
const BLOOD_FOUNTAIN_TEMPLATE = new TemplateAsset('@Templates/Tiles/BloodFountain.hstf');
const BONE_STACKS_TEMPLATE = new TemplateAsset('@Templates/Tiles/BoneStacks.hstf');
const CATACOMB_STAIRS_TEMPLATE = new TemplateAsset('@Templates/Tiles/CatacombStairs.hstf');
const COFFIN_HALL_TEMPLATE = new TemplateAsset('@Templates/Tiles/CoffinHall.hstf');
const DRIP_CAVE_TEMPLATE = new TemplateAsset('@Templates/Tiles/DripCave.hstf');
const EGG_CHAMBER_TEMPLATE = new TemplateAsset('@Templates/Tiles/EggChamber.hstf');
const FORGOTTEN_SHRINE_TEMPLATE = new TemplateAsset('@Templates/Tiles/ForgottenShrine.hstf');
const FUNGAL_ARCH_TEMPLATE = new TemplateAsset('@Templates/Tiles/FungalArch.hstf');
const GOBLIN_PIT_TEMPLATE = new TemplateAsset('@Templates/Tiles/GoblinPit.hstf');
const GREEN_GROTTO_TEMPLATE = new TemplateAsset('@Templates/Tiles/GreenGrotto.hstf');
const JUNK_HEAP_TEMPLATE = new TemplateAsset('@Templates/Tiles/JunkHeap.hstf');
const LAMP_ROOM_TEMPLATE = new TemplateAsset('@Templates/Tiles/LampRoom.hstf');
const MINE_CART_TEMPLATE = new TemplateAsset('@Templates/Tiles/MineCart.hstf');
const MUD_TUNNELS_TEMPLATE = new TemplateAsset('@Templates/Tiles/MudTunnels.hstf');
const OOZE_PIT_TEMPLATE = new TemplateAsset('@Templates/Tiles/OozePit.hstf');
const ORE_SHAFT_TEMPLATE = new TemplateAsset('@Templates/Tiles/OreShaft.hstf');
const OSSUARY_TEMPLATE = new TemplateAsset('@Templates/Tiles/Ossuary.hstf');
const POISON_GARDEN_TEMPLATE = new TemplateAsset('@Templates/Tiles/PoisonGarden.hstf');
const SERPENT_PIT_TEMPLATE = new TemplateAsset('@Templates/Tiles/SerpentPit.hstf');
const SHADOW_COURT_TEMPLATE = new TemplateAsset('@Templates/Tiles/ShadowCourt.hstf');
const SILK_SHAFT_TEMPLATE = new TemplateAsset('@Templates/Tiles/SilkShaft.hstf');
const SPORE_FIELD_TEMPLATE = new TemplateAsset('@Templates/Tiles/SporeField.hstf');
const STONE_GARDEN_TEMPLATE = new TemplateAsset('@Templates/Tiles/StoneGarden.hstf');
const WEBBED_HALL_TEMPLATE = new TemplateAsset('@Templates/Tiles/WebbedHall.hstf');
const WIZARDS_TOWER_TEMPLATE = new TemplateAsset('@Templates/Tiles/WizardsTower.hstf');
// Owned-chamber liquid slabs, index = seat color index (orange, blue, purple, green; same order as DcHud colorIndex).
const LIQUID_TEMPLATES: TemplateAsset[] = [
  new TemplateAsset('@Templates/Liquid/LiquidOrange.hstf'),
  new TemplateAsset('@Templates/Liquid/LiquidBlue.hstf'),
  new TemplateAsset('@Templates/Liquid/LiquidPurple.hstf'),
  new TemplateAsset('@Templates/Liquid/LiquidGreen.hstf'),
];
// Vat liquid in tile-local metres: centre 1.955 m from the tile centre toward local +X (verified on device 2026-12-06: the imported models have the vat at local +X). Every tile template lifts its model 0.0502 m (child <Tile>_Floor), so the liquid surface is at about 0.63 m, not 0.58; the 0.02 m slab centred at 0.66 spans 0.65-0.67, above the liquid and below the vat rim at about 0.70. (The old value put the slab under the liquid surface, invisible.)
const VAT_OFFSET_X = 1.955;
const VAT_OFFSET_Y = 0.66;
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
  assassinsgate: ASSASSINS_GATE_TEMPLATE,
  bloodfountain: BLOOD_FOUNTAIN_TEMPLATE,
  bonestacks: BONE_STACKS_TEMPLATE,
  catacombstairs: CATACOMB_STAIRS_TEMPLATE,
  coffinhall: COFFIN_HALL_TEMPLATE,
  dripcave: DRIP_CAVE_TEMPLATE,
  eggchamber: EGG_CHAMBER_TEMPLATE,
  forgottenshrine: FORGOTTEN_SHRINE_TEMPLATE,
  fungalarch: FUNGAL_ARCH_TEMPLATE,
  goblinpit: GOBLIN_PIT_TEMPLATE,
  greengrotto: GREEN_GROTTO_TEMPLATE,
  junkheap: JUNK_HEAP_TEMPLATE,
  lamproom: LAMP_ROOM_TEMPLATE,
  minecart: MINE_CART_TEMPLATE,
  mudtunnels: MUD_TUNNELS_TEMPLATE,
  oozepit: OOZE_PIT_TEMPLATE,
  oreshaft: ORE_SHAFT_TEMPLATE,
  ossuary: OSSUARY_TEMPLATE,
  poisongarden: POISON_GARDEN_TEMPLATE,
  serpentpit: SERPENT_PIT_TEMPLATE,
  shadowcourt: SHADOW_COURT_TEMPLATE,
  silkshaft: SILK_SHAFT_TEMPLATE,
  sporefield: SPORE_FIELD_TEMPLATE,
  stonegarden: STONE_GARDEN_TEMPLATE,
  webbedhall: WEBBED_HALL_TEMPLATE,
  wizardstower: WIZARDS_TOWER_TEMPLATE,
  treasure: new TemplateAsset('@Templates/Tiles/Treasure.hstf'),
  treasuretrove: new TemplateAsset('@Templates/Tiles/GemCache.hstf'),
  trap: new TemplateAsset('@Templates/Tiles/Trap.hstf'),
  deathtrap: new TemplateAsset('@Templates/Tiles/Deathtrap.hstf'),
  thief: new TemplateAsset('@Templates/Tiles/ThiefDen.hstf'),
  tribute: new TemplateAsset('@Templates/Tiles/Tribute.hstf'),
  chainswing: new TemplateAsset('@Templates/Tiles/ChainSwing.hstf'),
  cavein: new TemplateAsset('@Templates/Tiles/CaveIn.hstf'),
  gorehornthrone: new TemplateAsset('@Templates/Tiles/GorehornThrone.hstf'),
  ssaraktomb: new TemplateAsset('@Templates/Tiles/SsarakTomb.hstf'),
  frostbightcitadel: new TemplateAsset('@Templates/Tiles/FrostbightCitadel.hstf'),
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
// Tray (stone frame with the 20 compartments). MIRRORED and YAW are tuned by eye in Studio: the entrance door must sit
// below slot 0, the left column's near-end chamber. Y is the table top.
const TRAY_MIRRORED: boolean = false;
// Studio's import puts the entrance door at -Z (far end), so the tray is turned 180 degrees to bring it to slot 0 (bottom-left).
const TRAY_YAW_DEG: number = 180;
const TRAY_Y: number = 0;
/** One creature that stands on a home chamber's pad during a match (the menu backdrop uses row 0 only). */
type CreatureDef = {
  id: string; // used in logs
  template: TemplateAsset;
  homeKeys: string[]; // exact TEMPLATES keys in priority order; the first one on the dealt board and not taken by an earlier row is its home
  localX: number; // tile-local pad offset (m)
  localZ?: number; // tile-local depth offset (m), default 0
  yawDeg: number; // turn added to the tile yaw
  bestiaryYawDeg?: number; // world turn on the unturned bestiary stage (same frame as a board tile at yaw 0), default BESTIARY_FACE_YAW_DEG
  scale: number;
  floorY: number; // pad floor height above the table (m)
  spreadM?: number[][]; // tile-local [x, z] offset (m) of each copy standing in the room; omitted = one creature on the pad
  bestiaryKeys?: string[]; // chambers the debug bestiary stands it on instead of homeKeys (for a piece with no home chamber)
  phaseS?: number; // idle clock start (s), so this row's creature moves out of step with the other rows of its kind; default 0
  homeYawDeg?: Record<string, number>; // extra turn (degrees) when this row stands in the named chamber, on top of yawDeg
  bestiarySkip?: boolean; // a second copy of an earlier row (so a creature can stand on two chambers of one board); the bestiary steps past it
};
// Creator: two skeletons share their room, a small gap apart, idles out of step (copy k starts its idle clock k * this many seconds in).
const SKELETON_SPREAD_M: number[][] = [[0.1, -0.2], [-0.1, 0.2]]; // side by side across the chamber, one a step ahead
const CREATURE_COPY_PHASE_S: number = 2.37;
// Creator: one more cultist in its room too, idles out of step like the skeletons. Slime and orc: exactly one per chamber tile (creator), so they have no spread.
const CULTIST_SPREAD_M: number[][] = [[0.1, -0.2], [-0.1, 0.2]];
const ORC_SCALE: number = 1.5; // owner asked for 1.5x
const THIEF_SCALE: number = 1.5; // owner asked for 1.5x
const VAMPIRE_SCALE: number = 1.25; // owner asked for 1.25x
const WIZARD_SCALE: number = 2.0; // owner asked for 2.0x
const TOAD_SCALE: number = 2.0; // owner asked for 2.0x
const SHRINEGUARDIANS_SCALE: number = 1.5; // owner asked for 1.5x
const WRAITH_SECOND_HOME_KEYS: string[] = ['tollgate', 'chasmbridge']; // reverse order of the wraith's homes, so the second wraith takes the chamber the first did not
// Creator: no two creatures of one kind move in step. Each extra row of a kind starts its idle clock this far in (s); copies inside one row add CREATURE_COPY_PHASE_S on top.
const WRAITH2_PHASE_S: number = 1.9; // about half the wraith's 4 s hover loop
const SLIME2_PHASE_S: number = 1.45;
// Creator: the Fighting Pit, War Room and Mess Hall orcs must be clearly out of step (orc idles breathe every 4 s, look round every 7 s and sway every 5 s, so these sit well apart on all three loops).
const ORC2_PHASE_S: number = 3.3;
const ORC3_PHASE_S: number = 1.7;
// Creator: the War Room orc is turned a small amount, whichever orc row stands there.
const ORC_HOME_YAW_DEG: Record<string, number> = {warroom: 14};
// Creator: a cultist in Ritual Circle and Crypt Stairs, and a skeleton in Bone Stacks, Catacomb Stairs, Assassin's Gate and Serpent Pit, each out of step with the others of its kind.
const CULTIST2_HOME_KEYS: string[] = ['ritualcircle', 'cryptstairs'];
const CULTIST3_HOME_KEYS: string[] = ['cryptstairs', 'ritualcircle'];
const CULTIST2_PHASE_S: number = 1.2;
const CULTIST3_PHASE_S: number = 3.5;
const SKELETON2_HOME_KEYS: string[] = ['bonestacks', 'catacombstairs'];
const SKELETON3_HOME_KEYS: string[] = ['catacombstairs', 'bonestacks'];
const SKELETON4_HOME_KEYS: string[] = ['assassinsgate'];
const SKELETON5_HOME_KEYS: string[] = ['serpentpit'];
const SKELETON2_PHASE_S: number = 0.8;
const SKELETON3_PHASE_S: number = 1.6;
const SKELETON4_PHASE_S: number = 3.2;
const SKELETON5_PHASE_S: number = 6.1;
// Creator: Drip Cave gets its own slime, and War Room and Mess Hall each their own orc. Each extra row prefers its chamber and is parked when that chamber is not dealt or already holds one of its kind.
const SLIME2_HOME_KEYS: string[] = ['dripcave'];
const ORC2_HOME_KEYS: string[] = ['warroom', 'messhall'];
const ORC3_HOME_KEYS: string[] = ['messhall', 'warroom'];
const WRAITH_SCALE: number = 1.25; // the wraith model is 0.53 m high and its lantern reaches 0.27 m ahead; at 1.25 it matches the orc's height and stays clear of the side wall
// Main-menu backdrop: the real board (tray plus 20 chambers) with Bull's Hall in a left-column slot, a minotaur on its pad, and a slow orbiting camera.
// Wide types so Studio's TS2367 never fires. MENU_TILE_KEYS[slot] is the chamber shown in each slot (index MENU_MINOTAUR_SLOT is Bull's Hall).
const MENU_MINOTAUR_SLOT: number = 5;
// Board-intro drop-in of the match creature (tunables). It waits this long (s) after its home tile finishes landing and bouncing.
const CREATURE_DROP_DELAY_S: number = 0.25;
// Height (m) above the pad floor it falls from.
const CREATURE_DROP_HEIGHT_M: number = 3.0;
// Fall time (s); the fall accelerates like gravity (height follows t squared).
const CREATURE_DROP_FALL_S: number = 0.4;
// One small bounce on landing: peak height (m) and duration (s); then it rests exactly on the pad.
const CREATURE_BOUNCE_PEAK_M: number = 0.1;
const CREATURE_BOUNCE_S: number = 0.18;
const MENU_TILE_KEYS: string[] = [
  'tollgate', 'mazegate', 'goblinpit', 'mudtunnels', 'junkheap',
  'bullshall', 'hornedthrone', 'hoardchamber', 'warroom', 'fightingpit',
  'messhall', 'candlenave', 'ritualcircle', 'forgottenshrine', 'bloodfountain',
  'cryptstairs', 'ossuary', 'bonestacks', 'coffinhall', 'soulvault',
];
// Camera orbits the minotaur: distance, pitch, seconds per full turn, start angle (degrees about +X toward +Z) and target height (m).
const MENU_CAM_DIST_M: number = 8;
const MENU_CAM_PITCH_DEG: number = 30;
const MENU_ORBIT_PERIOD_S: number = 80;
const MENU_ORBIT_START_DEG: number = 20;
const MENU_CAM_TARGET_Y: number = 0.3;
// Creator: the menu camera tours the creatures. It starts on a random one (picked once per app launch), pans around it for MENU_TOUR_HOLD_S,
// then glides to the next creature standing on the menu board, and loops back to the first. Coming back to the menu in the same session restarts from that same creature.
// Creator: stay on each creature for 10 seconds, then glide slowly and smoothly to a creature already close by (tour order is a short nearest-neighbour loop).
const MENU_TOUR_HOLD_S: number = 10;
const MENU_TOUR_GLIDE_BASE_S: number = 5; // glide seconds between creatures, eased in and out
const MENU_TOUR_GLIDE_PER_M_S: number = 0.35; // extra glide seconds per metre travelled, so longer hops stay just as gentle
const MENU_TOUR_GLIDE_MAX_S: number = 9;
let menuTourStart: number = -1; // index into the tour list, chosen once per launch
// Close-up zoom (scripts/Camera/DcMenuZoom.ts): pitch at the closest zoom, so the camera clears the chamber walls.
const MENU_ZOOM_CLOSE_PITCH_DEG: number = 55;
// Minotaur on the creature pad (tile-local X, toward -X). Built facing is -X, so tile yaw + 180 turns it toward the vat end. Model is about 0.5 m tall at scale 1.
// Creator: every creature stands close to the side edge opposite the coloured liquid (liquid at tile-local +X 1.79-2.12, so the far inner wall is near -2.12), leaving the centre for the players. Was -1.3.
const MENU_CREATURE_LOCAL_X: number = -1.7;
const BASILISK_LOCAL_X: number = -1.5; // the basilisk is about 1.24 m long at its scale, so its tail end stops at the wall
const WYRM_LOCAL_X: number = -1.6; // the curled wyrm is about 1.08 m across at its scale
// Turn added to the tile's yaw so each creature faces from its pad (vat end, tile -X) toward the open room (tile +X), in every slot;
// left-column tiles carry their own 180 flip. Matches BESTIARY_FACE_YAW_DEG on the unturned bestiary tiles (creator: face the open room).
const MENU_CREATURE_YAW_DEG: number = 180;
const MENU_CREATURE_SCALE: number = 1.5; // creator asked for 1.5x the original size
const SPIDER_SCALE: number = 1.5; // the spider model is small, tuned on screen
const DARKELF_SCALE: number = 1.2; // the seated dark elf model is 0.566 m high, tuned on screen
const BASILISK_SCALE: number = 1.8; // the basilisk model is 0.69 m long and 0.28 m high, tuned on screen, owner asked for 50% larger
const KOBOLD_SCALE: number = 1.15; // the kobold model is about 0.45 m high, tuned on screen
const GOBLIN_SCALE: number = 1.4; // the goblin model is 0.32 m high, tuned on screen
const WYRM_SCALE: number = 1.5; // the curled wyrm model is 0.345 m high and 0.72 x 0.60 m on the floor, owner asked for 50% larger
const SLIME_SCALE: number = 1.3; // the slime model is 0.379 m high and 0.51 x 0.47 m on the floor
const LICH_SCALE: number = 1.5; // owner asked for 1.5x; the seated lich model is 0.494 m high and 0.387 x 0.307 m on the floor
const LICH_SEAT_LOCAL_X: number = 1.08; // Bone Throne seat centre: the tile model's (-1.08, -0.19) turned 180 degrees by Studio's import, so it is at the vat end
const LICH_SEAT_LOCAL_Z: number = 0.19;
const LICH_SEAT_HEIGHT_M: number = 0.16; // seat slab top above the tile floor; the lich pose assumes it 0.16 m above his origin
// The spider is built with its head toward -Z, where the bipeds face -X (live board check: at MENU_CREATURE_YAW_DEG it stood
// side-on to the room, head at a side wall), so it turns a further 90 degrees to face the open room like the others.
const SPIDER_YAW_DEG: number = MENU_CREATURE_YAW_DEG + 90;
const KOBOLD_YAW_DEG: number = MENU_CREATURE_YAW_DEG + 90; // built facing the same way as the spider
const WYRM_YAW_DEG: number = MENU_CREATURE_YAW_DEG + 90; // the wyrm snout points to model +Z, like the kobold
const LICH_YAW_DEG: number = MENU_CREATURE_YAW_DEG + 180; // owner saw him sitting backwards at MENU_CREATURE_YAW_DEG, so turned half a turn to put his back to the backrest
const MENU_FLOOR_Y: number = 0.0502;
const BOSS_SCALE: number = 0.7; // the boss models are about 1.0 m tall, tuned on screen
const BOSS_STAND_LOCAL_X: number = 1.25; // Gorehorn and Ssarak: centre of the raised standing area of their throne-room tiles, at the vat end
const FROSTBIGHT_STAND_LOCAL_X: number = 1.22; // Frostbight's citadel stands a little nearer the middle, also at the vat end
const BOSS_YAW_DEG: number = MENU_CREATURE_YAW_DEG + 180; // the bosses stand at the vat end and face back down the room
const BOSS_STAND_Y: number = MENU_FLOOR_Y + 0.30; // standing area top above the tile floor
// Tile pieces: a 3D ogre or castle stands on a tile whose owner bought one (DcTilePiecesEvent); the HUD hides that slot's 2D sprite while the piece stands (DcPiecesStandingEvent).
// Position to confirm on screen (ogre scale 2.0 per the owner, size still to confirm). Castle scale 1.10 and the camera offset start from design-docs/tiles/models/castle/placement.txt; the piece stands on the side of the tile opposite the resident creature (the tile is 4.4 m long, so +1.3 is on the floor).
// That file also pitches the piece 54 degrees back; the SDK stub has no quaternion multiply, so pieces stand upright for now.
const PIECE_LOCAL_X: number = -MENU_CREATURE_LOCAL_X; // tile-local, rotated with the tile like a creature pad; mirrored so the piece never overlaps the resident creature
const PIECE_LOCAL_Z: number = 0;
// Creator: the ogre and castle overlapped the coloured vat liquid (tile-local x 1.79-2.12) by the side wall, so each stands further in from it. The castle is 0.81 m wide at scale 1.1 (outer edge 1.51); the ogre at scale 2 and a quarter turn reaches 0.88 m to one side and 0.66 m to the other (0.88 on a flipped tile), so it stands nearer the middle (outer edge 1.58 at most).
// Creator: the pieces now stand on the creatures' side, away from the liquid: the ogre just toward the centre from the creatures, the castle against that side wall (centre 0.405 m in from about -2.12), overlapping the creatures there.
const PIECE_LOCAL_X_OGRE: number = -0.95;
const PIECE_LOCAL_X_CASTLE: number = -1.7;
const PIECE_TOWARD_CAMERA_M: number = 0.25; // tunable: world +Z (the camera side), not rotated with the tile; placement.txt gives 0.65 for the pitched piece, less here as it stands upright inside the tile
const PIECE_TOWARD_CAMERA_M_OGRE: number = 0; // creator: the ogre stood on the wall of the tile in front of its chamber; at scale 1.6 and a quarter turn it spans world z -0.28..+0.41 about this point, so centred it stays inside the 1 m tile (front edge +0.5), as in the bestiary
const PIECE_YAW_DEG: number = 0; // castle: door faces the camera after Studio's 180 degree import turn (world yaw, not added to the tile yaw so both columns face the camera)
const PIECE_YAW_DEG_OGRE: number = 90; // the ogre is built facing -X (the creature rows), so a quarter turn faces the camera
const PIECE_SCALE_OGRE: number = 1.6; // owner: 20% smaller than the earlier 2.0 (board and bestiary); the castle stays 1.1
const PIECE_SCALE_CASTLE: number = 1.1;
const PIECE_OGRE_POOL_MAX = 8; // ogre pieces ever spawned; a bought ogre beyond this keeps its 2D sprite
const PIECE_CASTLE_POOL_MAX = 8; // castle pieces ever spawned (one template shared by every owner); a bought castle beyond this keeps its 2D sprite
const PIECE_OGRE_TEMPLATE = new TemplateAsset('@Templates/Creatures/OgreShapes.hstf');
// One castle template for every owner (neutral flag; the tile color already shows the owner). The template exists on main. Set it back to null to switch the 3D castle off (the 2D sprite then shows).
const CASTLE_TEMPLATE: TemplateAsset | null = new TemplateAsset('@Templates/Pieces/Castle.hstf');
// Creator: ogre and castle in the bestiary. Neither has a home chamber, so each gets its own bestiary tile set: the ogre its old fungal set, the castle a treasure-hall set.
const OGRE_BESTIARY_KEYS: string[] = ['sporefield', 'fungalarch', 'glowcapden'];
const CASTLE_BESTIARY_KEYS: string[] = ['tollgate', 'hoardchamber', 'treasuretrove'];
const MENU_CREATURE_TEMPLATE = new TemplateAsset('@Templates/Creatures/MinotaurShapes.hstf');
// Match creatures, in home-assignment order (an earlier row wins a contested chamber). Adding a creature is one new row.
// A row may only be enabled after its template exists in Studio, because a TemplateAsset pointing at a missing template breaks the Studio build.
// Row 0 (the minotaur) also stands on the menu backdrop. Homes: the minotaur takes Bull's Hall, Horned Throne and Maze Gate (the guided lesson has no Bull's Hall, so the later keys cover it); the ogre has no home (it stands on bought tiles, see the tile pieces); the orc takes Fighting Pit, War Room and Mess Hall; the vampire takes Coffin Hall and Blood Fountain; the wizard takes Wizard's Tower; the skeleton takes Ossuary, Bone Stacks and Catacomb Stairs.
const CREATURES: CreatureDef[] = [
  {id: 'minotaur', template: MENU_CREATURE_TEMPLATE, homeKeys: creatureHomeKeys('minotaur'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: MENU_CREATURE_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'ogre', template: new TemplateAsset('@Templates/Creatures/OgreShapes.hstf'), homeKeys: creatureHomeKeys('ogre'), localX: PIECE_LOCAL_X_OGRE, yawDeg: MENU_CREATURE_YAW_DEG, bestiaryYawDeg: PIECE_YAW_DEG_OGRE, scale: PIECE_SCALE_OGRE, floorY: MENU_FLOOR_Y, bestiaryKeys: OGRE_BESTIARY_KEYS}, // the ogre has no home chamber: a 3D ogre stands on a tile only when a player buys an ogre for it (the tile pieces below); the row stays for the debug bestiary
  {id: 'orc', template: new TemplateAsset('@Templates/Creatures/OrcShapes.hstf'), homeKeys: creatureHomeKeys('orc'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, homeYawDeg: ORC_HOME_YAW_DEG, scale: ORC_SCALE, floorY: MENU_FLOOR_Y}, // faces +X like the ogre; yaw and scale to confirm on screen
  {id: 'skeleton', template: new TemplateAsset('@Templates/Creatures/SkeletonShapes.hstf'), homeKeys: creatureHomeKeys('skeleton'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, spreadM: SKELETON_SPREAD_M},
  {id: 'spider', template: new TemplateAsset('@Templates/Creatures/SpiderShapes.hstf'), homeKeys: creatureHomeKeys('spider'), localX: MENU_CREATURE_LOCAL_X, yawDeg: SPIDER_YAW_DEG, scale: SPIDER_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'darkelf', template: new TemplateAsset('@Templates/Creatures/DarkElfShapes.hstf'), homeKeys: creatureHomeKeys('darkelf'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: DARKELF_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'basilisk', template: new TemplateAsset('@Templates/Creatures/BasiliskShapes.hstf'), homeKeys: creatureHomeKeys('basilisk'), localX: BASILISK_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: BASILISK_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'kobold', template: new TemplateAsset('@Templates/Creatures/KoboldShapes.hstf'), homeKeys: creatureHomeKeys('kobold'), localX: MENU_CREATURE_LOCAL_X, yawDeg: KOBOLD_YAW_DEG, scale: KOBOLD_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'goblin', template: new TemplateAsset('@Templates/Creatures/GoblinShapes.hstf'), homeKeys: creatureHomeKeys('goblin'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: GOBLIN_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'wyrm', template: new TemplateAsset('@Templates/Creatures/WyrmShapes.hstf'), homeKeys: creatureHomeKeys('wyrm'), localX: WYRM_LOCAL_X, yawDeg: WYRM_YAW_DEG, scale: WYRM_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'slime', template: new TemplateAsset('@Templates/Creatures/SlimeShapes.hstf'), homeKeys: creatureHomeKeys('slime'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: SLIME_SCALE, floorY: MENU_FLOOR_Y},
  {id: 'thief', template: new TemplateAsset('@Templates/Creatures/ThiefShapes.hstf'), homeKeys: creatureHomeKeys('thief'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: THIEF_SCALE, floorY: MENU_FLOOR_Y}, // the thief lives in the Thief space; yaw and scale to confirm on screen
  {id: 'vampire', template: new TemplateAsset('@Templates/Creatures/VampireShapes.hstf'), homeKeys: creatureHomeKeys('vampire'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: VAMPIRE_SCALE, floorY: MENU_FLOOR_Y}, // yaw and scale to confirm on screen
  {id: 'wizard', template: new TemplateAsset('@Templates/Creatures/WizardShapes.hstf'), homeKeys: creatureHomeKeys('wizard'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: WIZARD_SCALE, floorY: MENU_FLOOR_Y}, // yaw and scale to confirm on screen
  {id: 'cultist', template: new TemplateAsset('@Templates/Creatures/CultistShapes.hstf'), homeKeys: creatureHomeKeys('cultist'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, spreadM: CULTIST_SPREAD_M}, // yaw and scale to confirm on screen
  {id: 'shrineguardians', template: new TemplateAsset('@Templates/Creatures/ShrineGuardiansShapes.hstf'), homeKeys: creatureHomeKeys('shrineguardians'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: SHRINEGUARDIANS_SCALE, floorY: MENU_FLOOR_Y}, // yaw and scale to confirm on screen
  {id: 'toad', template: new TemplateAsset('@Templates/Creatures/ToadShapes.hstf'), homeKeys: creatureHomeKeys('toad'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: TOAD_SCALE, floorY: MENU_FLOOR_Y}, // the Poison Toad lives in the fungal tile set, the same three chambers as the ogre (the toad is the only creature homed there now); yaw and scale to confirm on screen
  {id: 'lich', template: new TemplateAsset('@Templates/Creatures/LichShapes.hstf'), homeKeys: creatureHomeKeys('lich'), localX: LICH_SEAT_LOCAL_X, localZ: LICH_SEAT_LOCAL_Z, yawDeg: LICH_YAW_DEG, bestiaryYawDeg: LICH_YAW_DEG, scale: LICH_SCALE, floorY: MENU_FLOOR_Y + LICH_SEAT_HEIGHT_M * (1 - LICH_SCALE)}, // his seat contact is LICH_SEAT_HEIGHT_M above his origin at scale 1 and grows with his scale, so his origin drops to keep it on the seat top (owner saw him floating)
  {id: 'gorehorn', template: new TemplateAsset('@Templates/Creatures/GorehornShapes.hstf'), homeKeys: creatureHomeKeys('gorehorn'), localX: BOSS_STAND_LOCAL_X, yawDeg: BOSS_YAW_DEG, bestiaryYawDeg: BOSS_YAW_DEG, scale: BOSS_SCALE, floorY: BOSS_STAND_Y},
  {id: 'ssarak', template: new TemplateAsset('@Templates/Creatures/SsarakShapes.hstf'), homeKeys: creatureHomeKeys('ssarak'), localX: BOSS_STAND_LOCAL_X, yawDeg: BOSS_YAW_DEG, bestiaryYawDeg: BOSS_YAW_DEG, scale: BOSS_SCALE, floorY: BOSS_STAND_Y},
  {id: 'castle', template: new TemplateAsset('@Templates/Pieces/Castle.hstf'), homeKeys: [], localX: PIECE_LOCAL_X_CASTLE, yawDeg: PIECE_YAW_DEG, bestiaryYawDeg: PIECE_YAW_DEG, scale: PIECE_SCALE_CASTLE, floorY: MENU_FLOOR_Y, bestiaryKeys: CASTLE_BESTIARY_KEYS}, // creator: the castle in the bestiary; no home chamber (it stands on bought tiles as a tile piece), so it is never placed on the board through this row
  {id: 'frostbight', template: new TemplateAsset('@Templates/Creatures/FrostbightShapes.hstf'), homeKeys: creatureHomeKeys('frostbight'), localX: FROSTBIGHT_STAND_LOCAL_X, yawDeg: BOSS_YAW_DEG, bestiaryYawDeg: BOSS_YAW_DEG, scale: BOSS_SCALE, floorY: BOSS_STAND_Y},
  {id: 'wraith', template: new TemplateAsset('@Templates/Creatures/WraithShapes.hstf'), homeKeys: creatureHomeKeys('wraith'), localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: WRAITH_SCALE, floorY: MENU_FLOOR_Y}, // creator: Chasm Bridge and Toll Gate; faces -X like the minotaur and goblin, so it takes the creatures' wall-side pad and yaw; its template plays the wraith hover idle (CreatureLoopAnimator 'wraith')
  {id: 'wraith2', template: new TemplateAsset('@Templates/Creatures/WraithShapes.hstf'), homeKeys: WRAITH_SECOND_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: WRAITH_SCALE, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: WRAITH2_PHASE_S}, // creator: the wraith appears in BOTH chambers; this second wraith takes whichever of the two the first one left, and is parked when only one is dealt
  {id: 'slime2', template: new TemplateAsset('@Templates/Creatures/SlimeShapes.hstf'), homeKeys: SLIME2_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: SLIME_SCALE, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: SLIME2_PHASE_S}, // creator: a slime in Drip Cave too, out of step with the first slime
  {id: 'orc2', template: new TemplateAsset('@Templates/Creatures/OrcShapes.hstf'), homeKeys: ORC2_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, homeYawDeg: ORC_HOME_YAW_DEG, scale: ORC_SCALE, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: ORC2_PHASE_S}, // creator: an orc in War Room, out of step with the others
  {id: 'orc3', template: new TemplateAsset('@Templates/Creatures/OrcShapes.hstf'), homeKeys: ORC3_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, homeYawDeg: ORC_HOME_YAW_DEG, scale: ORC_SCALE, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: ORC3_PHASE_S}, // creator: an orc in Mess Hall, out of step with the others
  {id: 'cultist2', template: new TemplateAsset('@Templates/Creatures/CultistShapes.hstf'), homeKeys: CULTIST2_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: CULTIST2_PHASE_S}, // creator: a cultist in Ritual Circle and Crypt Stairs, out of step with the others
  {id: 'cultist3', template: new TemplateAsset('@Templates/Creatures/CultistShapes.hstf'), homeKeys: CULTIST3_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: CULTIST3_PHASE_S}, // creator: a cultist in Ritual Circle and Crypt Stairs, out of step with the others
  {id: 'skeleton2', template: new TemplateAsset('@Templates/Creatures/SkeletonShapes.hstf'), homeKeys: SKELETON2_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: SKELETON2_PHASE_S}, // creator: a skeleton in Bone Stacks, Catacomb Stairs, Assassin's Gate and Serpent Pit, out of step with the others
  {id: 'skeleton3', template: new TemplateAsset('@Templates/Creatures/SkeletonShapes.hstf'), homeKeys: SKELETON3_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: SKELETON3_PHASE_S}, // creator: a skeleton in Bone Stacks, Catacomb Stairs, Assassin's Gate and Serpent Pit, out of step with the others
  {id: 'skeleton4', template: new TemplateAsset('@Templates/Creatures/SkeletonShapes.hstf'), homeKeys: SKELETON4_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: SKELETON4_PHASE_S}, // creator: a skeleton in Bone Stacks, Catacomb Stairs, Assassin's Gate and Serpent Pit, out of step with the others
  {id: 'skeleton5', template: new TemplateAsset('@Templates/Creatures/SkeletonShapes.hstf'), homeKeys: SKELETON5_HOME_KEYS, localX: MENU_CREATURE_LOCAL_X, yawDeg: MENU_CREATURE_YAW_DEG, scale: 1, floorY: MENU_FLOOR_Y, bestiarySkip: true, phaseS: SKELETON5_PHASE_S}, // creator: a skeleton in Bone Stacks, Catacomb Stairs, Assassin's Gate and Serpent Pit, out of step with the others
];
// Debug bestiary (five title taps on the menu): each creature stands on the middle of its three home chambers, laid out in rows
// like the board (row pitch as on the board), on a private stage far from the table; the camera swings slowly in front of it.
const BESTIARY_STAGE_X = -400; // stage of creature i sits at x = BESTIARY_STAGE_X - i * BESTIARY_STAGE_GAP
const BESTIARY_STAGE_GAP = 40;
const BESTIARY_ROW_PITCH_M = 1.08;
const BESTIARY_FACE_YAW_DEG = 180; // creator: flipped 180 from 0 to face the open room; before that: a further 90 degrees clockwise from 90; creature turn on the stage so it faces the camera side (+Z); models are built facing -X (live check: yaw 180 faced +X)
const BESTIARY_CAM_DIST_M = 8; // board camera lens is narrow (22 deg vertical); pinch / preview zoom keys bring it down to MENU_ZOOM_MIN of this
const BESTIARY_CAM_PITCH_DEG = 34;
const BESTIARY_SWING_DEG = 50; // camera swings this far either side of straight-on
const BESTIARY_SWING_PERIOD_S = 16;
const BESTIARY_TARGET_Y = 0.32;
const BESTIARY_FOCUS_K = 7; // 1/s smoothing of the look-at point when stepping between creatures
const CHAMBER_NAMES: Record<string, string> = {
  bullshall: "Bull's Hall", hornedthrone: 'Horned Throne', mazegate: 'Maze Gate',
  fightingpit: 'Fighting Pit', warroom: 'War Room', messhall: 'Mess Hall',
  ossuary: 'Ossuary', bonestacks: 'Bone Stacks', catacombstairs: 'Catacomb Stairs',
  oreshaft: 'Ore Shaft', minecart: 'Mine Cart', lamproom: 'Lamp Room',
};
// Intro camera tuning (metres). Equal height and back give a 45 degree view down into the chambers. Timing constants live in DcMenu.ts.
// 2026-12-07 owner found 3.4 too close (only the dark outer wall faces showed).
// 2026-12-07 owner asked for another 20% out from 7.0.
// 2026-12-07 owner asked for another 10% out from 11.0.
// 2026-12-09 owner asked for another 15% out from 12.1 (12.1 * 1.15 = 13.915, same 45 degree direction).
// Now 16.002 (was 13.915, originally 12.1): another 15% out (13.915 * 1.15 = 16.002).
const CAM_HEIGHT_M = 16.002;
const CAM_BACK_M = 16.002;

// Built lazily inside try/catch (never at module load) so a bad SDK name cannot stop the component loading.
// Dust puffs spawned once and reused round-robin (never spawned per landing, never destroyed). Tuning: raise if puffs cut each other off.
const DUST_POOL_SIZE = 12;
// Dust height above the tile floor (m).
const DUST_Y_M = 0.08;
// Full intro: two puffs per landing, this far either side of the tile centre along its long axis (world X) (m).
const DUST_SPREAD_M = 1.3;
// Quick intro: the thud plays only on every Nth landing so 20 fast landings are not a wall of noise.
const QUICK_THUD_EVERY = 3;
// The tile-drop recording (stone-thud) reaches its impact about this long after it starts, so its sound is
// started this many seconds BEFORE each tile's predicted first contact; the haptic and dust still fire at contact.
const THUD_SOUND_LEAD_S = 0.25;

function smoothstep01(u: number): number {
  const c = Math.max(0, Math.min(1, u));
  return c * c * (3 - 2 * c);
}

// Player pawns: one pooled pawn and one pooled bribe coin per seat color index (PlayerPawn<i>.hstf and PawnCoin.hstf, see design-docs/PAWN-HANDOFF.md). Pawn 0.175 x 0.35 x 0.197 m, coin 0.25 m across and 0.02 thick, both with the origin on the floor.
const PAWN_COLORS = 6; // orange, blue, purple, green, red, pink (GAME_DATA.playerColors order)
const PAWN_SCALE: number = 2.4; // owner: the pawns read too small at 1, then 20% smaller than the earlier 3; pawn 0.47 x 0.84 m (half-width 0.236), pedestal 0.36 m at this scale
const PAWN_COIN_SCALE: number = 1.76; // the coin is a base slightly wider than the pedestal: 0.44 m across, 0.035 m thick
const PAWN_YAW_TOWARD_DEG: number = 90; // Studio's 180 degree import turn leaves the pawn facing -X (as the ogre); +90 degrees about Y turns -X to +Z, toward the camera (the board camera looks from +Z toward -Z). Right-column tiles: players walk down, toward the viewer
const PAWN_YAW_AWAY_DEG: number = -90; // -90 degrees about Y turns -X to -Z, away from the camera, looking up the board. Left-column tiles: players walk up. If these come out reversed on screen, swap the two constants
const PAWN_LIFT_M: number = 0.02 * PAWN_COIN_SCALE; // a bribing pawn stands on its coin (0.02 m thick at scale 1)
const PAWN_LOCAL_X0_OPEN: number = -0.6; // lowest centre on a tile without an ogre: six pawns centred on 0 span -0.58..0.58 (bodies to -0.82), well short of the creature pad (-1.7) and the castle edge (-1.295)
const PAWN_LOCAL_X0: number = -0.005; // lowest tile-local x (m) a pawn centre may take on a tile WITH an ogre. Body half-width 0.236: the ogre (pad -0.95, scale 1.6, quarter turn) reaches 0.88 x 1.6 / 2 = 0.704 m toward the middle, to -0.246, so a centre at -0.005 leaves a 0.005 m margin; the creature pad (-1.7) and castle (-1.7, edge -1.295) are far clear
const PAWN_LOCAL_X1: number = 1.55; // highest tile-local x of a pawn centre: the body edge (+0.236) just touches the vat liquid (1.79); six pawns at PAWN_LOCAL_DX span 1.16 m, inside X0..X1
const PAWN_LOCAL_CX: number = 0; // x of a lone pawn (and the middle of a small group): the exact tile middle. The ogre (scale 1.6, was 2) reaches only to -0.246, and the 0.236 m body at 0 reaches -0.236, 0.010 m clear
const PAWN_GATE_SPACE: number = -2; // DcPawnsEvent space of a seat that has not moved yet: its pawn stands at the entrance (the row below the tile of space 0)
const PAWN_GATE_SLOT: number = -2; // internal "slot" of those pawns in matchPawns (-1 = parked)
const PAWN_LOCAL_DX: number = 0.232; // zigzag (0.8 x the old 0.29): neighbours are 0.232 along x and 2 x PAWN_ROW_DZ across, 0.476 m apart (coin 0.44 m), same-row seats 0.464 m apart
const PAWN_TOWARD_CAMERA_M: number = 0; // world +Z centre of the two rows; the tile is 1 m deep, so the rows sit at +-PAWN_ROW_DZ about its middle
const PAWN_ROW_DZ: number = 0.208; // 0.8 x the old 0.26. Even colors stand in the front row (+Z, toward the camera), odd colors in the rear row (-Z); not mirrored with the tile. Edges reach 0.444 (body) and 0.428 (coin), inside the 1 m deep tile
const PAWN_HOP_M: number = 0.06; // the active seat's pawn bounces this high (peak of the half-wave); the coin stays on the floor
const PAWN_HOP_S: number = 0.45; // seconds of one rise and fall
const PAWN_HOP_REST_S: number = 0.55; // seconds standing still between two hops
const PAWN_HOP_SETTLE_S: number = 0.1; // seconds for a full-height offset to ease back to the floor when the turn passes or the pawn glides
const PAWN_GLIDE_S: number = 0.3; // seconds to glide when the seat's tile or spot changed (a hop of the 2D move retargets from where the pawn is)

/** Hop height (m, never negative) `t` seconds into the hop cycle: a sin half-wave over PAWN_HOP_S (0 at start and end, PAWN_HOP_M at the middle), then 0 for PAWN_HOP_REST_S. */
function pawnHopOffset(t: number): number {
  const ph = t % (PAWN_HOP_S + PAWN_HOP_REST_S);
  return ph < PAWN_HOP_S ? PAWN_HOP_M * Math.sin((Math.PI * ph) / PAWN_HOP_S) : 0;
}

/** Tile-local spot of the pawn with `rank` (0-based, by seat color) among `count` pawns on one tile: a lone pawn stands at (PAWN_LOCAL_CX, 0); a group zigzags (even ranks front row, odd rear) with x spaced PAWN_LOCAL_DX about PAWN_LOCAL_CX (0), shifted so it stays inside PAWN_LOCAL_X0_OPEN..PAWN_LOCAL_X1, or PAWN_LOCAL_X0..PAWN_LOCAL_X1 on a tile with an ogre (`ogre`). */
function pawnSpot(count: number, rank: number, ogre: boolean = false): {x: number; z: number} {
  if (count <= 1) return {x: PAWN_LOCAL_CX, z: 0};
  const half = ((count - 1) / 2) * PAWN_LOCAL_DX;
  const mid = Math.max((ogre ? PAWN_LOCAL_X0 : PAWN_LOCAL_X0_OPEN) + half, Math.min(PAWN_LOCAL_X1 - half, PAWN_LOCAL_CX));
  return {x: mid + (rank - (count - 1) / 2) * PAWN_LOCAL_DX, z: rank % 2 === 0 ? PAWN_ROW_DZ : -PAWN_ROW_DZ};
}

/** Seat color `i`'s pawn template, created only when a spawn is attempted (never at module load, the asset may not exist yet). Studio needs a string literal in each TemplateAsset. */
function pawnTemplate(i: number): TemplateAsset {
  switch (i) {
    case 0: return new TemplateAsset('@Templates/Pieces/PlayerPawn0.hstf');
    case 1: return new TemplateAsset('@Templates/Pieces/PlayerPawn1.hstf');
    case 2: return new TemplateAsset('@Templates/Pieces/PlayerPawn2.hstf');
    case 3: return new TemplateAsset('@Templates/Pieces/PlayerPawn3.hstf');
    case 4: return new TemplateAsset('@Templates/Pieces/PlayerPawn4.hstf');
    default: return new TemplateAsset('@Templates/Pieces/PlayerPawn5.hstf');
  }
}

/** Board intro in progress (see DcIntroStartEvent). dropAt/contactAt are intro-clock seconds per slot (-1 = not yet). */
interface IntroState {
  full: boolean;
  t: number;
  keysIn: boolean;
  dropAt: number[];
  contactAt: number[];
  thudSent: boolean[]; // the early-started thud sound for this slot has been played
  creatureDone: boolean[];
  done: boolean[];
  landed: number;
  snapped: boolean; // max time hit: tiles were snapped to their slots
  doneAt: number; // intro-clock time all tiles were done (-1 = not yet)
  lastPose: {cam: number[]; target: number[]} | null;
  fadeSent: boolean; // DcIntroFadeEvent already sent
}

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

/** Runtime state of one CREATURES row (the array is parallel to the table). Drop state: 0 = not started, 1 = running, 2 = finished or skipped (rest on the pad). */
interface CreatureState {
  entity: SpawnedTile | null;
  extras: Entity[]; // further copies of the same creature (CreatureDef.spreadM), placed and parked with it
  spawning: boolean;
  tried: boolean;
  placed: boolean;
  dropState: number;
  dropT: number;
  dropSlot: number;
  landSent: boolean;
  log: string; // last [DcCreature] verdict logged for this board ('' = none yet)
  parked: boolean; // standing at PARK_X (the spawn position), so a repeat park needs no transform write
  homeSlot: number; // the home on the dealt board (-1 = none)
  homeKey: string;
}

/** What DcHud wants for one seat color: the space its pawn is drawn on and whether it is bribing (has not completed a lap). */
interface PawnWant {
  space: number;
  bribe: boolean;
}

/** One seat color's pooled pawn and coin (null until spawned; stays null for good when the spawn failed). */
interface PawnPiece {
  pawn: SpawnedTile | null;
  coin: SpawnedTile | null;
  pawnSpawning: boolean;
  coinSpawning: boolean;
  parked: boolean; // pawn and coin both at PARK_X
  placed: boolean; // on a tile since the last park (the next placement snaps instead of gliding)
  stand: boolean; // standing on its tile this frame (reported to the HUD)
  curX: number;
  curZ: number;
  fromX: number;
  fromZ: number;
  goalX: number;
  goalZ: number;
  glideT: number;
  wroteY: number; // pawn height last written
  coinOn: boolean; // coin lying on its tile
  yawDeg: number; // yaw last written to the pawn (NaN = none yet)
  hopT: number; // seconds into the hop cycle (0 while not hopping)
  hopOff: number; // hop height now (m), added to the body only
  wroteHop: number; // hop height last written
}

/** A pooled piece standing on a slot: key 0 = ogre, 1 = castle; aspect = the camera aspect it was placed for (-1 = not placed yet). */
interface PieceSlot {
  key: number;
  entity: SpawnedTile;
  aspect: number;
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

/** Entrance (start gate) for the seats that have not moved: one tile row below the left-column tile `slot0` of space 0 (the tray's entrance door sits below slot 0), flipped like every left-column tile so its pawns face up the board. */
function gateSlotTransform(aspect: number, slot0: number): {x: number; z: number; flipped: boolean} {
  const cell = slotCell(slot0);
  const cx = BOARD_X + CARD_X_LEFT + CARD_W / 2;
  const cy = BOARD_Y + ROW0_Y + (cell.row + 1) * ROW_PITCH + CARD_H / 2;
  const p = hudPxToTable(aspect, cx, cy);
  return {x: p.x, z: p.z, flipped: true};
}

interface SlotSlab {
  entity: SpawnedTile;
  color: number;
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
  // Liquid slab per HUD slot (undefined while the slot is not owned) and parked slabs per seat color index.
  private slabs: Array<SlotSlab | undefined> = [];
  private slabPool: SpawnedTile[][] = [[], [], [], []];
  // Owner seat color index per space from DcHud (-1 = unowned).
  private spaceOwners: number[] = [];
  private slabFailures = 0;
  private slabError = '';
  private ownersSig = '';
  // Tile pieces: wanted kind (0 none, 1 ogre, 2 castle) and owner color per space from DcHud, the piece standing per HUD slot, parked pieces and spawn bookkeeping per piece key (0 ogre, 1 castle). The owner color is parsed but unused by the 3D side (one castle template).
  private pieceKind: number[] = [];
  private pieceColor: number[] = [];
  private piecesSig = '';
  private readonly pieceSlots: Array<PieceSlot | undefined> = [];
  private readonly pieceFree: SpawnedTile[][] = [[], []];
  private readonly pieceCount: number[] = [0, 0];
  private readonly pieceSpawning: boolean[] = [false, false];
  private readonly pieceFailed: boolean[] = [false, false];
  private readonly pieceStand: number[] = [];
  private pieceStandSent = '';
  private piecesOut = false; // some piece is placed on a tile (so the menu must park it)
  // Player pawns: wanted state per seat color index from DcHud, the pooled pawn and coin per color, spawn failures (final: no retry), and the standing report last sent.
  private pawnsSig = '';
  private pawnWant: Array<PawnWant | undefined> = [];
  private readonly pawns: PawnPiece[] = [];
  private readonly pawnFailed: boolean[] = [];
  private coinFailed = false;
  private coinBusy = false; // one coin spawn at a time, so a missing template fails once, not once per seat
  private pawnStandSent = '';
  private pawnActiveSeat = -1; // seat color index whose pawn hops (the seat on turn); -1 = nobody. Set in onPawns from the optional 4th token field
  private pawnsOut = false; // some pawn is placed on a tile (so the menu must park it)
  private pawnErrorLogged = false;
  private syncing = false;
  private again = false;
  private logged = false;
  private intro: IntroState | null = null;
  // True while a DcBoardCamPoseEvent active=true is outstanding (no active=false sent since).
  private poseActive = false;
  // Slot whose last spawn failed (treated as landed by the intro).
  private spawnFailed: boolean[] = [];
  // Dust puff pool (filled once, lazily, at the first intro start), next puff index, and the log-once flag for fx failures.
  private dust: SpawnedTile[] = [];
  private dustSpawning = false;
  private dustNext = 0;
  private fxFailLogged = false;
  // Tray entity (spawned once per session); trayTried makes a failure final (no retry loop).
  private tray: SpawnedTile | null = null;
  private traySpawning = false;
  private trayTried = false;
  private quickLandings = 0;
  // Menu backdrop: the menu shows first at launch, so this starts true; DcShowMenuEvent re-enters, run/scrimmage/tutorial/intro start leaves.
  private menuShowing = true;
  // Per-creature runtime state, parallel to CREATURES (spawn flags, placement, drop-in clock, last log verdict).
  private readonly creatures: CreatureState[] = CREATURES.map((): CreatureState => ({
    entity: null, extras: [], spawning: false, tried: false, placed: false, dropState: 0, dropT: 0, dropSlot: -1, landSent: false, log: '', parked: true, homeSlot: -1, homeKey: '',
  }));
  // Inputs wantedKey reads for a match board, as last used to assign homes (a copy of spaceKeys, compared element by element; homeSigLen -1 = never computed).
  private homeSigKeys: string[] | null = null;
  private homeSigLen: number = -1;
  private homeSigMenu = false;
  private homeSigKeysIn = false;
  private menuOrbitT = 0;
  // Menu creature tour: creatures with a home chamber on the menu board, each with its slot (built on first use), and the smoothed look-at point.
  private menuTour: Array<{i: number; slot: number}> | null = null;
  private menuFocus: number[] | null = null;
  private menuTourLogged = -1;
  // Debug bestiary: shown creature (-1 = closed), its stage clock, smoothed look-at point, and the stage chambers per creature (null = not spawned yet).
  private bestiaryIdx = -1;
  private bestiaryT = 0;
  private bestiaryFocus: number[] | null = null;
  private readonly bestiaryStages: Array<SpawnedTile[] | null> = CREATURES.map(() => null);
  private menuLogPending = true;
  // Load screen: set once the first menu pass has placed its tiles; menuReadySent makes DcMenuBgReadyEvent fire once per session.
  private menuTilesReady = false;
  private menuReadySent = false;
  // Save: client side (the HUD's string, coalesced writes) and server side (one slot per tracked player).
  private saveLoaded = false;
  private saveJson = '';
  private saveQueued: string | null = null;
  private saveLastSentMs = 0;
  private readonly saveSlots = new Map<Entity, DcSaveSlot>();

  /** Menu entered (first launch is the field initialiser): rebuild the menu board from scratch (no stale match tiles) and restart the orbit. */
  @subscribe(DcShowMenuEvent, {execution: ExecuteOn.Everywhere})
  onMenuShown(): void {
    if (NetworkingService.get().isServerContext()) return;
    if (this.intro !== null) this.stopIntro(Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46)), ' (menu)', false);
    this.menuShowing = true;
    this.closeBestiary();
    resetMenuZoom();
    this.resetCreatureDrops();
    this.menuLogPending = true;
    for (const cs of this.creatures) cs.placed = false;
    this.menuOrbitT = 0;
    this.menuFocus = null; // the tour restarts on this session's first creature, with the camera cut straight to it
    this.menuTourLogged = -1;
    this.spawnFailed = [];
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      this.releaseSlot(slot);
      this.releaseSlab(slot);
    }
    this.requestTileSync(); // wantedKey / syncSlabs now give the menu keys and the block-cycled vat colors; the per-frame update sends the pose
  }

  @subscribe(DcStartDungeonRunEvent, {execution: ExecuteOn.Everywhere})
  onMenuLeaveRun(): void {
    this.leaveMenu();
  }

  @subscribe(DcStartScrimmageEvent, {execution: ExecuteOn.Everywhere})
  onMenuLeaveScrimmage(): void {
    this.leaveMenu();
  }

  @subscribe(DcStartTutorialEvent, {execution: ExecuteOn.Everywhere})
  onMenuLeaveTutorial(): void {
    this.leaveMenu();
  }

  /** Stops the menu poses and returns every menu tile and slab to the pool; the intro/gameplay camera owns the camera from here. */
  private leaveMenu(resync: boolean = true): void {
    if (NetworkingService.get().isServerContext() || !this.menuShowing) return;
    this.closeBestiary();
    this.menuShowing = false;
    resetMenuZoom();
    this.resetCreatureDrops();
    for (let i = 0; i < CREATURES.length; i++) this.parkCreature(i);
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      this.releaseSlot(slot);
      this.releaseSlab(slot);
    }
    this.keysSig = ''; // the next tile-keys event must not be skipped as unchanged
    if (this.syncing) this.again = true; // a menu pass in flight stops at its next slot check
    if (resync && this.intro === null) this.requestTileSync(); // rebuild from the current match keys (tutorial start has no intro)
    this.releasePose();
  }

  /** Tells the load screen the menu backdrop is in place: every menu tile placed and the minotaur (row 0) standing on Bull's Hall (or its spawn failed). */
  private checkMenuReady(): void {
    if (this.menuReadySent || !this.menuTilesReady) return;
    const cs = this.creatures[this.menuTourFirst()]!;
    const creatureDone = cs.placed || (cs.tried && !cs.spawning && cs.entity === null);
    if (!creatureDone) return;
    this.menuReadySent = true;
    console.log('[DcMenuBg] backdrop ready');
    EventService.sendLocally(DcMenuBgReadyEvent, {});
  }

  private parkCreature(i: number): void {
    const cs = this.creatures[i]!;
    cs.placed = false;
    if (cs.parked) return;
    const tf = cs.entity?.getComponent(TransformComponent);
    if (tf) {
      tf.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
      for (const extra of cs.extras) {
        const etf = extra.getComponent(TransformComponent);
        if (etf) etf.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
      }
      cs.parked = true;
    }
  }

  /** World spot and tile yaw of creature `i`'s pad in `slot` (tile-local X rotated by the slot's yaw). */
  private creaturePad(slot: number, i: number = 0, offsetX: number = 0, offsetZ: number = 0): {x: number; z: number; yaw: number} {
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    const p = tileSlotTransform(aspect, slot);
    const yaw = p.flipped ? Math.PI : 0;
    const localX = CREATURES[i]!.localX + offsetX;
    const localZ = (CREATURES[i]!.localZ ?? 0) + offsetZ;
    return {x: p.x + localX * Math.cos(yaw) + localZ * Math.sin(yaw), z: p.z - localX * Math.sin(yaw) + localZ * Math.cos(yaw), yaw};
  }

  /** Stands creature `i` on its pad in the tile in `slot` (no-op until it has spawned). */
  private placeCreature(i: number, slot: number, lift: number = 0): void {
    const cs = this.creatures[i]!;
    const tf = cs.entity?.getComponent(TransformComponent);
    if (!tf) return;
    const def = CREATURES[i]!;
    const spread = def.spreadM ?? [[0, 0]];
    cs.placed = true;
    cs.parked = false;
    for (let k = 0; k < spread.length; k++) {
      const ctf = k === 0 ? tf : cs.extras[k - 1]?.getComponent(TransformComponent);
      if (!ctf) continue;
      const m = this.creaturePad(slot, i, spread[k]![0]!, spread[k]![1]!);
      ctf.worldPosition = new Vec3(m.x, TILE_Y + def.floorY + lift, m.z);
      const homeYaw = def.homeYawDeg?.[this.tiles[slot]?.key ?? ''] ?? 0;
      ctf.worldRotation = Quaternion.fromAxisAngle(Vec3.up, m.yaw + ((def.yawDeg + homeYaw) * Math.PI) / 180);
    }
  }

  /** The cached copy of spaceKeys the homes were last assigned from (created on first use). */
  private homeSigStore(): string[] {
    if (this.homeSigKeys === null || this.homeSigKeys === undefined) this.homeSigKeys = [];
    return this.homeSigKeys;
  }

  /** Gives every creature its home on the dealt board: rows in table order, each takes the first of its homeKeys present and not taken by an earlier row (-1 = parked). */
  private assignCreatureHomes(): void {
    // wantedKey answers from menuShowing, boardLen, intro (keysIn) and spaceKeys only, so the homes are recomputed only when one of those changed (no per-frame probing garbage)
    const keysIn = this.intro === null || this.intro.keysIn;
    const sig = this.homeSigStore();
    const keys = this.spaceKeys;
    let same = this.homeSigLen === this.boardLen && this.homeSigMenu === this.menuShowing && this.homeSigKeysIn === keysIn && sig.length === keys.length;
    for (let k = 0; same && k < keys.length; k++) if (sig[k] !== keys[k]) same = false;
    if (same) return;
    sig.length = keys.length;
    for (let k = 0; k < keys.length; k++) sig[k] = keys[k]!;
    this.homeSigLen = this.boardLen;
    this.homeSigMenu = this.menuShowing;
    this.homeSigKeysIn = keysIn;
    for (let i = 0; i < CREATURES.length; i++) {
      const cs = this.creatures[i]!;
      cs.homeSlot = -1;
      cs.homeKey = '';
      for (const key of CREATURES[i]!.homeKeys) {
        for (let s = 0; s < SLOT_COUNT && cs.homeSlot < 0; s++) {
          if (this.wantedKey(this.boardLen, s)?.key !== key) continue;
          let taken = false;
          for (let j = 0; j < i; j++) if (this.creatures[j]!.homeSlot === s) taken = true;
          if (!taken) {
            cs.homeSlot = s;
            cs.homeKey = key;
          }
        }
        if (cs.homeSlot >= 0) break;
      }
    }
  }

  /** Height (m) above the pad at seconds `e` after the drop starts: t squared fall, then one small parabolic bounce, then 0 (rest). */
  private creatureDropLift(e: number): number {
    if (e < CREATURE_DROP_FALL_S) {
      const k = e / CREATURE_DROP_FALL_S;
      return CREATURE_DROP_HEIGHT_M * (1 - k * k);
    }
    const u = (e - CREATURE_DROP_FALL_S) / CREATURE_BOUNCE_S;
    if (u >= 1) return 0;
    return CREATURE_BOUNCE_PEAK_M * 4 * u * (1 - u);
  }

  /** New board or menu: every creature's drop is cancelled and its logged verdict forgotten. */
  private resetCreatureDrops(): void {
    for (const cs of this.creatures) {
      cs.dropState = 0;
      cs.dropT = 0;
      cs.dropSlot = -1;
      cs.landSent = false;
      cs.log = '';
    }
  }

  /** Starts creature `i`'s drop clock when the running intro has settled its home tile (homes must be current: assignCreatureHomes). */
  private armCreatureDrop(i: number, intro: IntroState): void {
    const cs = this.creatures[i]!;
    if (cs.dropState !== 0 || intro.snapped) return;
    if (cs.homeSlot < 0 || this.tiles[cs.homeSlot]?.key !== cs.homeKey || !intro.done[cs.homeSlot]) return;
    cs.dropState = 1;
    cs.dropT = 0;
    cs.dropSlot = cs.homeSlot;
    cs.landSent = false;
  }

  /** Match: each creature stands on its home chamber's pad (after a board intro it drops in once the tile has settled, on its own clock), parked otherwise. Logs once per board per creature. */
  private matchCreature(dt: number): void {
    const intro = this.intro;
    this.assignCreatureHomes();
    for (let i = 0; i < CREATURES.length; i++) this.matchOneCreature(i, intro, dt);
  }

  private matchOneCreature(i: number, intro: IntroState | null, dt: number): void {
    const cs = this.creatures[i]!;
    const id = CREATURES[i]!.id;
    const slot = cs.homeSlot;
    let lift = 0;
    let ready = slot >= 0 && this.tiles[slot]?.key === cs.homeKey;
    if (intro !== null && intro.snapped) cs.dropState = 2; // max time: straight to rest
    if (intro !== null) this.armCreatureDrop(i, intro);
    if (ready && intro !== null && cs.dropState === 0) ready = false; // tile still dropping: stays parked
    if (cs.dropState === 1) {
      if (ready && slot === cs.dropSlot) {
        cs.dropT += dt;
        const e = cs.dropT - CREATURE_DROP_DELAY_S;
        if (e < 0) {
          ready = false; // the beat after the tile settles: still parked, never hovering
        } else {
          lift = this.creatureDropLift(e);
          if (e >= CREATURE_DROP_FALL_S && !cs.landSent) {
            cs.landSent = true;
            try {
              const m = this.creaturePad(slot, i);
              dcFeedback('introTileLanded', {position: new Vec3(m.x, TILE_Y, m.z), haptic: false}); // the tile thud, sound only
            } catch (error: unknown) {
              this.logFxFailure(error);
            }
          }
          if (e >= CREATURE_DROP_FALL_S + CREATURE_BOUNCE_S) cs.dropState = 2;
        }
      } else {
        ready = false; // home tile gone mid-drop: park
        if (intro === null && !this.syncing) {
          // no intro to wait for and no deal in flight: the tile is gone for good, so the drop is cancelled (the parked verdict logs below)
          cs.dropState = 0;
          cs.dropT = 0;
          cs.dropSlot = -1;
          cs.landSent = false;
        }
      }
    }
    if (ready) {
      this.placeCreature(i, slot, lift);
      if (cs.placed && cs.log !== `slot=${slot}`) {
        cs.log = `slot=${slot}`;
        console.log(`[DcCreature] ${id} slot=${slot} key=${cs.homeKey}`);
      }
      return;
    }
    if (cs.placed) this.parkCreature(i);
    // the "parked" verdict waits for the deal to finish (no intro, no sync in flight) so a half-built board never logs it
    if (intro === null && !this.syncing && cs.dropState !== 1 && cs.log !== 'parked') {
      cs.log = 'parked';
      console.log(`[DcCreature] ${id} parked`);
    }
  }

  /** The menu's minotaur spot: Bull's Hall's pad in the menu slot (the menu uses creature row 0 only). */
  private menuMinotaur(): {x: number; z: number; yaw: number} {
    return this.creaturePad(MENU_MINOTAUR_SLOT, 0);
  }

  /** Spawns creature `i` once, parked. A failure only logs. */
  private async ensureCreature(i: number): Promise<void> {
    const cs = this.creatures[i]!;
    if (cs.entity !== null || cs.spawning || cs.tried) return;
    const def = CREATURES[i]!;
    const label = i === 0 ? 'creature' : `creature ${def.id}`;
    cs.spawning = true;
    cs.tried = true;
    try {
      const creature = await WorldService.get().spawnTemplate({
        templateAsset: def.template,
        networkMode: NetworkMode.LocalOnly,
        position: new Vec3(PARK_X, TILE_Y, 0),
        rotation: null,
        scale: new Vec3(def.scale, def.scale, def.scale),
      });
      if (!creature.valid) throw new Error('entity not valid');
      cs.entity = creature;
      const phase0 = def.phaseS ?? 0;
      if (phase0 > 0) {
        creature.getComponent(MinotaurShapeAnimator)?.setPhase(phase0);
        creature.getComponent(CreatureLoopAnimator)?.setPhase(phase0);
      }
      console.log(`[DcMenuBg] ${label} spawned phase=${phase0.toFixed(2)}s`);
      const copies = (def.spreadM ?? [[0, 0]]).length;
      for (let k = 1; k < copies; k++) {
        const extra = await WorldService.get().spawnTemplate({
          templateAsset: def.template,
          networkMode: NetworkMode.LocalOnly,
          position: new Vec3(PARK_X, TILE_Y, 0),
          rotation: null,
          scale: new Vec3(def.scale, def.scale, def.scale),
        });
        if (!extra.valid) throw new Error(`copy ${k} not valid`);
        extra.getComponent(MinotaurShapeAnimator)?.setPhase(phase0 + k * CREATURE_COPY_PHASE_S);
        extra.getComponent(CreatureLoopAnimator)?.setPhase(phase0 + k * CREATURE_COPY_PHASE_S);
        cs.extras.push(extra);
        cs.parked = false; // the new copy must be moved by the next park or place
        console.log(`[DcMenuBg] ${label} copy ${k} spawned phase=${(phase0 + k * CREATURE_COPY_PHASE_S).toFixed(2)}s`);
      }
    } catch (error: unknown) {
      console.log(`[DcMenuBg] ${label} failed ${error instanceof Error ? error.message : String(error)}`);
    }
    cs.spawning = false;
  }

  /** Spawns every creature that has not been tried yet (cheap flag checks per frame once they have). */
  private async ensureMenuCreature(): Promise<void> {
    for (let i = 0; i < CREATURES.length; i++) {
      const cs = this.creatures[i]!;
      if (cs.entity === null && !cs.spawning && !cs.tried) await this.ensureCreature(i);
    }
  }

  /** Bestiary open / step / close (DcMenu). Steps wrap through CREATURES, so a new creature row joins the bestiary by itself. */
  @subscribe(DcBestiaryEvent, {execution: ExecuteOn.Everywhere})
  onBestiary(p: DcBestiaryPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    if (!p.open) {
      this.closeBestiary();
      return;
    }
    const n = CREATURES.length;
    const prev = this.bestiaryIdx;
    this.bestiaryIdx = prev < 0 ? 0 : (((prev + p.step) % n) + n) % n;
    const dir = p.step < 0 ? -1 : 1;
    for (let guard = 0; guard < n && CREATURES[this.bestiaryIdx]!.bestiarySkip === true; guard++) this.bestiaryIdx = (((this.bestiaryIdx + dir) % n) + n) % n;
    if (prev >= 0 && prev !== this.bestiaryIdx) this.unstageCreature(prev);
    if (prev < 0) {
      this.bestiaryFocus = null;
      resetMenuZoom();
    }
    this.bestiaryT = 0;
    const def = CREATURES[this.bestiaryIdx]!;
    this.ensureBestiaryStage(this.bestiaryIdx).catch(() => undefined);
    const name = def.id.charAt(0).toUpperCase() + def.id.slice(1);
    const tiles = (def.bestiaryKeys ?? def.homeKeys).map(k => CHAMBER_NAMES[k] ?? k).join(' \u00B7 ');
    console.log(`[DcBestiary] showing ${def.id} (${this.bestiaryIdx + 1}/${n}) on ${(def.bestiaryKeys ?? def.homeKeys).join(',')}`);
    EventService.sendLocally(DcBestiaryInfoEvent, {name, tiles, index: this.bestiaryIdx + 1, count: n});
  }

  /** Leaves the bestiary: the shown creature goes back to where the menu keeps it (the minotaur back on Bull's Hall next frame, the rest parked). */
  private closeBestiary(): void {
    if (this.bestiaryIdx < 0) return;
    this.unstageCreature(this.bestiaryIdx);
    this.bestiaryIdx = -1;
    resetMenuZoom();
    console.log('[DcBestiary] closed');
  }

  private unstageCreature(i: number): void {
    const cs = this.creatures[i]!;
    cs.parked = false; // it stood on the stage, so the park must really move it
    if (i === 0 && this.menuShowing && this.tiles[MENU_MINOTAUR_SLOT] !== undefined) this.placeCreature(0, MENU_MINOTAUR_SLOT);
    else this.parkCreature(i);
  }

  /** Spawns creature `i`'s three home chambers once (local only, never destroyed): first home in the middle row, the others behind and in front. */
  private async ensureBestiaryStage(i: number): Promise<void> {
    if (this.bestiaryStages[i] !== null) return;
    const stage: SpawnedTile[] = [];
    this.bestiaryStages[i] = stage;
    const keys = CREATURES[i]!.bestiaryKeys ?? CREATURES[i]!.homeKeys;
    const rowZ = [0, -BESTIARY_ROW_PITCH_M, BESTIARY_ROW_PITCH_M];
    const sx = BESTIARY_STAGE_X - i * BESTIARY_STAGE_GAP;
    for (let r = 0; r < keys.length && r < rowZ.length; r++) {
      const tpl = TEMPLATES[keys[r]!];
      if (tpl === undefined) continue;
      try {
        const e = await WorldService.get().spawnTemplate({
          templateAsset: tpl,
          networkMode: NetworkMode.LocalOnly,
          position: new Vec3(sx, TILE_Y, rowZ[r]!),
          rotation: null,
          scale: null,
        });
        if (e.valid) stage.push(e);
      } catch (error: unknown) {
        console.log(`[DcBestiary] chamber ${keys[r]} failed ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    console.log(`[DcBestiary] stage ${CREATURES[i]!.id} chambers=${stage.length}/${keys.length}`);
  }

  /** Per-frame bestiary view: the shown creature stands on its middle chamber's pad, the camera swings slowly in front of it, close up. */
  private bestiaryCamera(dt: number): void {
    const i = this.bestiaryIdx;
    const def = CREATURES[i]!;
    const cs = this.creatures[i]!;
    this.bestiaryT += dt;
    const px = BESTIARY_STAGE_X - i * BESTIARY_STAGE_GAP + def.localX;
    const pz = def.localZ ?? 0;
    const tf = cs.entity?.getComponent(TransformComponent);
    if (tf) {
      cs.placed = true;
      cs.parked = false;
      const spread = def.spreadM ?? [[0, 0]];
      for (let k = 0; k < spread.length; k++) {
        const ctf = k === 0 ? tf : cs.extras[k - 1]?.getComponent(TransformComponent);
        if (!ctf) continue;
        ctf.worldPosition = new Vec3(px + spread[k]![0]!, TILE_Y + def.floorY, pz + spread[k]![1]!);
        ctf.worldRotation = Quaternion.fromAxisAngle(Vec3.up, ((def.bestiaryYawDeg ?? BESTIARY_FACE_YAW_DEG) * Math.PI) / 180); // lich and bosses sit at the vat end, so they turn like on the board
      }
    }
    const goal = [px, TILE_Y + BESTIARY_TARGET_Y * def.scale, pz];
    if (this.bestiaryFocus === null) this.bestiaryFocus = goal.slice();
    const f = this.bestiaryFocus;
    const k = 1 - Math.exp(-BESTIARY_FOCUS_K * dt);
    for (let c = 0; c < 3; c++) f[c] = f[c]! + (goal[c]! - f[c]!) * (Math.abs(goal[c]! - f[c]!) > 20 ? 1 : k); // a jump between far stages cuts
    const deg = Math.PI / 180;
    const a = (90 + BESTIARY_SWING_DEG * Math.sin((2 * Math.PI * this.bestiaryT) / BESTIARY_SWING_PERIOD_S)) * deg;
    const zoom = stepMenuZoom(dt);
    const dist = BESTIARY_CAM_DIST_M * zoom;
    const pitch = BESTIARY_CAM_PITCH_DEG * deg;
    const horiz = dist * Math.cos(pitch);
    this.sendPose([f[0]! + horiz * Math.cos(a), f[1]! + dist * Math.sin(pitch), f[2]! + horiz * Math.sin(a)], [f[0]!, f[1]!, f[2]!], true);
  }

  /** The menu tour: every creature with a home chamber on the fixed menu board, in table order, each on its own slot; the start is random once per launch. */
  private menuTourList(): Array<{i: number; slot: number}> {
    if (this.menuTour !== null) return this.menuTour;
    const tour: Array<{i: number; slot: number}> = [];
    for (let i = 0; i < CREATURES.length; i++) {
      if (CREATURES[i]!.bestiarySkip === true) continue; // one tour stop per kind of creature (extra orcs, slimes and wraiths still stand on the menu board)
      for (let s = 0; s < MENU_TILE_KEYS.length; s++) {
        if (CREATURES[i]!.homeKeys.indexOf(MENU_TILE_KEYS[s]!) < 0) continue;
        if (tour.some(t => t.slot === s)) continue;
        tour.push({i, slot: s});
        break;
      }
    }
    if (tour.length === 0) tour.push({i: 0, slot: MENU_MINOTAUR_SLOT});
    if (menuTourStart < 0 || menuTourStart >= tour.length) menuTourStart = Math.floor(Math.random() * tour.length) % tour.length;
    // Order the loop so each hop goes to a creature close by: nearest-neighbour from the start, then 2-opt to shorten the whole loop.
    const pos = tour.map(t => this.creaturePad(t.slot, t.i));
    const d = (a: number, b: number): number => Math.hypot(pos[a]!.x - pos[b]!.x, pos[a]!.z - pos[b]!.z);
    const order: number[] = [menuTourStart];
    const left = new Set<number>(tour.map((_, k) => k));
    left.delete(menuTourStart);
    while (left.size > 0) {
      const last = order[order.length - 1]!;
      let best = -1;
      for (const k of left) if (best < 0 || d(last, k) < d(last, best)) best = k;
      order.push(best);
      left.delete(best);
    }
    const n = order.length;
    for (let pass = 0, improved = true; improved && pass < 20; pass++) {
      improved = false;
      for (let a = 1; a < n - 1; a++) {
        for (let b = a + 1; b < n; b++) {
          const p0 = order[a - 1]!, p1 = order[a]!, q0 = order[b]!, q1 = order[(b + 1) % n]!;
          if (d(p0, q0) + d(p1, q1) < d(p0, p1) + d(q0, q1) - 1e-4) {
            order.splice(a, b - a + 1, ...order.slice(a, b + 1).reverse());
            improved = true;
          }
        }
      }
    }
    const ordered = order.map(k => tour[k]!);
    this.menuTour = ordered;
    console.log(`[DcMenuTour] ${ordered.map(t => CREATURES[t.i]!.id).join(',')} start=${CREATURES[ordered[0]!.i]!.id}`);
    return ordered;
  }

  /** Creature row the tour starts on this session (the load screen waits for it). */
  private menuTourFirst(): number {
    const tour = this.menuTourList();
    return tour[0]!.i; // the list is ordered from this launch's random start
  }

  /** Per-frame menu camera: places every touring creature on its menu chamber, then orbits slowly around the current one, holding MENU_TOUR_HOLD_S on each, then an eased glide to the next. */
  private menuCamera(dt: number): void {
    this.menuOrbitT += dt;
    const tour = this.menuTourList();
    for (const t of tour) {
      // re-placed every frame so an aspect change follows; the tile must exist first
      if (this.tiles[t.slot] !== undefined && this.tiles[t.slot]!.key === MENU_TILE_KEYS[t.slot]) this.placeCreature(t.i, t.slot);
      else if (this.creatures[t.i]!.placed) this.parkCreature(t.i);
    }
    // Walk the loop's schedule: each stop holds MENU_TOUR_HOLD_S, then an eased glide to the next stop.
    const pads = tour.map(t => this.creaturePad(t.slot, t.i));
    const glideS = (k: number): number => {
      const a0 = pads[k]!, b0 = pads[(k + 1) % tour.length]!;
      return Math.min(MENU_TOUR_GLIDE_MAX_S, MENU_TOUR_GLIDE_BASE_S + MENU_TOUR_GLIDE_PER_M_S * Math.hypot(b0.x - a0.x, b0.z - a0.z));
    };
    let cycle = 0;
    for (let k = 0; k < tour.length; k++) cycle += MENU_TOUR_HOLD_S + (tour.length > 1 ? glideS(k) : 0);
    let t = cycle > 0 ? this.menuOrbitT % cycle : 0;
    let k = 0;
    let u = 0; // 0 while holding, eased 0..1 while gliding to the next stop
    for (; k < tour.length; k++) {
      if (t < MENU_TOUR_HOLD_S) break;
      t -= MENU_TOUR_HOLD_S;
      const g = tour.length > 1 ? glideS(k) : 0;
      if (t < g) { const x = t / g; u = x * x * x * (x * (x * 6 - 15) + 10); break; }
      t -= g;
    }
    if (k >= tour.length) k = 0;
    const step = Math.floor(this.menuOrbitT / Math.max(1, cycle)) * tour.length + k;
    const cur = tour[k]!;
    if (this.menuTourLogged !== step) {
      this.menuTourLogged = step;
      console.log(`[DcMenuTour] showing ${CREATURES[cur.i]!.id} slot=${cur.slot} (${k + 1}/${tour.length})`);
    }
    const m0 = pads[k]!, m1 = pads[(k + 1) % tour.length]!;
    const f = [m0.x + (m1.x - m0.x) * u, m0.z + (m1.z - m0.z) * u];
    this.menuFocus = f;
    const deg = Math.PI / 180;
    const a = (MENU_ORBIT_START_DEG + (360 * this.menuOrbitT) / MENU_ORBIT_PERIOD_S) * deg;
    const zoom = stepMenuZoom(dt); // pinch / preview keys bring the orbit in for creature close-ups
    const closeT = (1 - zoom) / (1 - MENU_ZOOM_MIN); // 0 = normal view, 1 = closest
    const pitch = (MENU_CAM_PITCH_DEG + (MENU_ZOOM_CLOSE_PITCH_DEG - MENU_CAM_PITCH_DEG) * closeT) * deg; // look down over the tile walls up close
    const dist = MENU_CAM_DIST_M * zoom;
    const horiz = dist * Math.cos(pitch);
    this.sendPose([f[0]! + horiz * Math.cos(a), MENU_CAM_TARGET_Y + dist * Math.sin(pitch), f[1]! + horiz * Math.sin(a)], [f[0]!, MENU_CAM_TARGET_Y, f[1]!], true);
  }

  /** HUD: a new board is starting. Parks every tile and slab (no old map, no placeholders) and starts the intro clock. */
  @subscribe(DcIntroStartEvent, {execution: ExecuteOn.Everywhere})
  onIntroStart(payload: DcIntroStartPayload): void {
    if (NetworkingService.get().isServerContext() || !TILE_BOARD_MOCK) return;
    const aspect0 = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    if (this.intro !== null) this.stopIntro(aspect0, ' (replaced)', false);
    this.leaveMenu(false); // no resync here: the intro below releases, resets and requests its own pass
    this.releasePose();
    this.spawnFailed = [];
    this.quickLandings = 0;
    this.ensureTray().catch(() => undefined);
    this.ensureDustPool().catch((error: unknown) => this.logFxFailure(error));
    console.log(`[DcTiles] intro start full=${payload.full}`);
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      this.releaseSlot(slot);
      this.releaseSlab(slot);
    }
    this.keysSig = ''; // the keys for this board must trigger a sync even when unchanged
    this.resetCreatureDrops(); // new board: drops in flight are cancelled and each creature logs its verdict again
    this.spaceKeys = [];
    this.intro = {
      full: payload.full,
      t: 0,
      keysIn: false,
      dropAt: new Array<number>(SLOT_COUNT).fill(-1),
      contactAt: new Array<number>(SLOT_COUNT).fill(-1),
      thudSent: new Array<boolean>(SLOT_COUNT).fill(false),
      creatureDone: new Array<boolean>(SLOT_COUNT).fill(false),
      done: new Array<boolean>(SLOT_COUNT).fill(false),
      landed: 0,
      snapped: false,
      doneAt: -1,
      lastPose: null,
      fadeSent: false,
    };
    this.requestTileSync(); // fresh pass (sets `again` when one is in flight) so no tile is left visible at its slot
  }

  /** The HUD's 13 s intro watchdog or leaving to the menu aborts the intro (the player cannot skip it): tiles to their slots, camera released, no DcIntroDoneEvent. */
  @subscribe(DcIntroAbortEvent, {execution: ExecuteOn.Everywhere})
  onIntroAbort(): void {
    if (NetworkingService.get().isServerContext()) return;
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    if (this.intro !== null) this.stopIntro(aspect, ' (aborted)', false);
    for (const cs of this.creatures) cs.dropState = 2; // every creature goes straight to rest, no drop
    this.releasePose();
  }

  /** Spawns the dust puffs once (parked off the table). Safe to call repeatedly; failures are logged once and leave the pool short. */
  private async ensureDustPool(): Promise<void> {
    if (this.dustSpawning || this.dust.length >= DUST_POOL_SIZE) return;
    this.dustSpawning = true;
    try {
      const dustTemplate = new TemplateAsset('@Templates/Intro/DustPuff.hstf');
      while (this.dust.length < DUST_POOL_SIZE) {
        const entity = await WorldService.get().spawnTemplate({
          templateAsset: dustTemplate,
          networkMode: NetworkMode.LocalOnly,
          position: new Vec3(PARK_X, TILE_Y, 0),
          rotation: null,
          scale: null,
        });
        if (!entity.valid) break;
        this.dust.push(entity);
      }
    } catch (error: unknown) {
      this.logFxFailure(error);
    }
    this.dustSpawning = false;
  }

  /** Spawns the stone tray (frame with 20 compartments) once per session at the world origin. Never retries, never throws. */
  private async ensureTray(): Promise<void> {
    if (this.tray !== null || this.traySpawning || this.trayTried) return;
    this.traySpawning = true;
    this.trayTried = true;
    try {
      // Literals at the constructor call sites: Studio rejects asset paths passed through constants.
      const trayTemplate = TRAY_MIRRORED ? new TemplateAsset('@Templates/Board/TrayM.hstf') : new TemplateAsset('@Templates/Board/Tray.hstf');
      const entity = await WorldService.get().spawnTemplate({
        templateAsset: trayTemplate,
        networkMode: NetworkMode.LocalOnly,
        position: new Vec3(0, TRAY_Y, 0),
        rotation: TRAY_YAW_DEG === 0 ? null : Quaternion.fromAxisAngle(Vec3.up, (TRAY_YAW_DEG * Math.PI) / 180),
        scale: null,
      });
      if (!entity.valid) {
        console.log('[DcTiles] tray failed invalid entity');
      } else {
        this.tray = entity;
        console.log(`[DcTiles] tray spawned mirrored=${TRAY_MIRRORED} yaw=${TRAY_YAW_DEG}`);
      }
    } catch (error: unknown) {
      console.log(`[DcTiles] tray failed ${error instanceof Error ? error.message : String(error)}`);
    }
    this.traySpawning = false;
  }

  private logFxFailure(error: unknown): void {
    if (this.fxFailLogged) return;
    this.fxFailLogged = true;
    console.log(`[DcTiles] intro fx failed ${error instanceof Error ? error.message : String(error)}`);
  }

  /** Moves the next pooled puff to pos and replays it; skips silently when the pool is not ready or the puff has no VfxComponent. */
  private playDust(pos: Vec3): void {
    if (this.dust.length === 0) return;
    const puff = this.dust[this.dustNext % this.dust.length]!;
    this.dustNext = (this.dustNext + 1) % this.dust.length;
    const tf = puff.getComponent(TransformComponent);
    const vfx = puff.getComponent(VfxComponent);
    if (!tf || !vfx) return;
    tf.worldPosition = pos;
    vfx.play();
  }

  private parkDust(): void {
    for (const puff of this.dust) {
      const tf = puff.getComponent(TransformComponent);
      if (tf) tf.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
    }
  }

  /** Thud and dust at each tile's FIRST contact with its slot (before the bounce). Never throws. */
  private introTileLandedHook(slot: number, worldPos: Vec3): void {
    void slot;
    const intro = this.intro;
    if (intro === null) return;
    try {
      let thud = true;
      if (!intro.full) {
        thud = this.quickLandings % QUICK_THUD_EVERY === 0;
        this.quickLandings++;
      }
      // The thud haptic at contact; its sound was started early (introThudSound) so the recording's impact lands here too.
      if (thud) dcFeedback('introTileLanded', {position: worldPos, sound: false});
    } catch (error: unknown) {
      this.logFxFailure(error);
    }
    try {
      const y = worldPos.y + DUST_Y_M;
      if (intro.full) {
        this.playDust(new Vec3(worldPos.x - DUST_SPREAD_M, y, worldPos.z));
        this.playDust(new Vec3(worldPos.x + DUST_SPREAD_M, y, worldPos.z));
      } else {
        this.playDust(new Vec3(worldPos.x, y, worldPos.z));
      }
    } catch (error: unknown) {
      this.logFxFailure(error);
    }
  }

  /** Starts the tile-drop recording THUD_SOUND_LEAD_S before the tile at drop order `order` lands, once per tile (quick intro: every Nth). Never throws. */
  private introThudSound(order: number, worldPos: Vec3): void {
    const intro = this.intro;
    if (intro === null) return;
    if (!intro.full && order % QUICK_THUD_EVERY !== 0) return;
    try {
      dcFeedback('introTileLanded', {position: worldPos, haptic: false});
    } catch (error: unknown) {
      this.logFxFailure(error);
    }
  }

  /** Hook for the later creature drops: called CREATURE_DELAY_S after a tile's first contact. Does nothing yet. */
  private introCreatureDropHook(slot: number, worldPos: Vec3): void {
    void slot;
    void worldPos;
  }

  /** Camera focus point (tile floor centre) at fractional drop-order position f within a column (base 0 = left 0..9, base 10 = right 10..19). */
  private focusAt(aspect: number, base: number, f: number): {x: number; z: number} {
    const fl = Math.max(0, Math.min(9, f));
    const i = Math.min(Math.floor(fl), 8);
    const k = fl - i;
    const a = tileSlotTransform(aspect, INTRO_ORDER[base + i]!);
    const b = tileSlotTransform(aspect, INTRO_ORDER[base + i + 1]!);
    return {x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k};
  }

  /** Full-intro camera pose at intro time t before the settle: left pass, slide, right pass (always facing -Z, up the screen; the camera sits on the bottom-of-screen side of the focus tile). */
  private introPose(aspect: number, t: number): {cam: number[]; target: number[]} {
    const tl = t - LEAD_IN_S;
    const slideStart = 9 * STAGGER_S + DROP_TIME_S / 2;
    const slideEnd = slideStart + SLIDE_S;
    let fx: number;
    let fz: number;
    if (tl < slideStart) {
      const p = this.focusAt(aspect, 0, (tl - DROP_TIME_S / 2) / STAGGER_S);
      fx = p.x;
      fz = p.z;
    } else if (tl < slideEnd) {
      const a = this.focusAt(aspect, 0, 9);
      const b = this.focusAt(aspect, 10, 0);
      const s = smoothstep01((tl - slideStart) / SLIDE_S);
      fx = a.x + (b.x - a.x) * s;
      fz = a.z + (b.z - a.z) * s;
    } else {
      const p = this.focusAt(aspect, 10, (tl - slideEnd) / STAGGER_S);
      fx = p.x;
      fz = p.z;
    }
    return {cam: [fx, TILE_Y + CAM_HEIGHT_M, fz + CAM_BACK_M], target: [fx, TILE_Y, fz]};
  }

  private sendPose(cam: number[], target: number[], active: boolean): void {
    this.poseActive = active;
    EventService.sendLocally(DcBoardCamPoseEvent, {
      px: cam[0]!, py: cam[1]!, pz: cam[2]!,
      tx: target[0]!, ty: target[1]!, tz: target[2]!,
      active,
    });
  }

  /** Hands the camera back to BoardCamera if any active pose is outstanding (independent of full/quick). */
  private releasePose(): void {
    if (this.poseActive) this.sendPose([0, 0, 0], [0, 0, 1], false);
  }

  private snapTiles(aspect: number): void {
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const tile = this.tiles[slot];
      if (tile === undefined) continue;
      const tf = tile.entity.getComponent(TransformComponent);
      const p = tileSlotTransform(aspect, slot);
      if (tf) tf.worldPosition = new Vec3(p.x, TILE_Y, p.z);
    }
  }

  private endIntro(aspect: number, why: string): void {
    this.stopIntro(aspect, why, true);
  }

  /** Ends the running intro: tiles snapped to their slots, camera released, optionally DcIntroDoneEvent. */
  private stopIntro(aspect: number, why: string, done: boolean): void {
    const intro = this.intro;
    if (intro === null) return;
    if (done && !intro.snapped) {
      // natural end: a home tile that just settled still gets its drop
      this.assignCreatureHomes();
      for (let i = 0; i < CREATURES.length; i++) this.armCreatureDrop(i, intro);
    }
    this.intro = null;
    this.parkDust();
    this.snapTiles(aspect);
    this.releasePose();
    console.log(`[DcTiles] intro done t=${intro.t.toFixed(2)} landed=${intro.landed}${intro.snapped ? ' (max time, snapped)' : ''}${why}`);
    if (done) EventService.sendLocally(DcIntroDoneEvent, {});
    this.requestTileSync(); // slabs and any late spawns, now at their slots
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdate(ev: OnWorldUpdateEventPayload): void {
    if (this.menuShowing && !NetworkingService.get().isServerContext()) {
      this.ensureMenuCreature().catch(() => undefined);
      if (this.bestiaryIdx >= 0) this.bestiaryCamera(Math.min(ev.deltaTime, 0.1));
      else this.menuCamera(Math.min(ev.deltaTime, 0.1));
      this.checkMenuReady();
    } else if (!this.menuShowing && !NetworkingService.get().isServerContext()) {
      this.ensureMenuCreature().catch(() => undefined);
      this.matchCreature(Math.min(ev.deltaTime, 0.1));
    }
    const intro = this.intro;
    if (intro === null) return;
    intro.t += Math.min(ev.deltaTime, 0.1);
    const t = intro.t;
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    if (intro.doneAt < 0) {
      let allDone = true;
      for (let order = 0; order < INTRO_ORDER.length; order++) {
        const slot = INTRO_ORDER[order]!;
        if (intro.done[slot]) continue;
        if (this.wantedKey(this.boardLen, slot) === undefined && this.tiles[slot] === undefined) {
          if (intro.keysIn) intro.done[slot] = true; // unused slot: nothing to drop
          else allDone = false;
          continue;
        }
        const tile = this.tiles[slot];
        if (tile === undefined && this.spawnFailed[slot] === true) {
          intro.done[slot] = true; // failed spawn counts as landed so it cannot hold the intro
          intro.landed++;
          continue;
        }
        allDone = false;
        if (tile !== undefined && !intro.thudSent[slot]) {
          // Contact is predictable (drop start + fall time), so the recording is started early enough for its impact to land on it.
          const dropStart = intro.dropAt[slot]! >= 0 ? intro.dropAt[slot]! : introDropStartS(order, intro.full);
          if (t >= dropStart + DROP_TIME_S - THUD_SOUND_LEAD_S) {
            intro.thudSent[slot] = true;
            const ps = tileSlotTransform(aspect, slot);
            this.introThudSound(order, new Vec3(ps.x, TILE_Y, ps.z));
          }
        }
        if (tile === undefined || t < introDropStartS(order, intro.full)) continue; // spawn not finished or not its turn: stays parked
        const tf = tile.entity.getComponent(TransformComponent);
        if (!tf) continue;
        if (intro.dropAt[slot]! < 0) intro.dropAt[slot] = t; // starts now (late spawns drop as soon as ready)
        const local = t - intro.dropAt[slot]!;
        const p = tileSlotTransform(aspect, slot);
        tf.worldPosition = new Vec3(p.x, TILE_Y + tileDropHeight(local), p.z);
        if (local >= DROP_TIME_S && intro.contactAt[slot]! < 0) {
          intro.contactAt[slot] = t;
          intro.landed++;
          this.introTileLandedHook(slot, new Vec3(p.x, TILE_Y, p.z));
        }
        if (intro.contactAt[slot]! >= 0 && !intro.creatureDone[slot] && t - intro.contactAt[slot]! >= CREATURE_DELAY_S) {
          intro.creatureDone[slot] = true;
          this.introCreatureDropHook(slot, new Vec3(p.x, TILE_Y, p.z));
        }
        if (local >= DROP_TIME_S + BOUNCE_TIME_S) {
          tf.worldPosition = new Vec3(p.x, TILE_Y, p.z);
          intro.done[slot] = true;
        }
      }
      if (allDone && intro.keysIn) intro.doneAt = t;
      else if (t >= INTRO_MAX_S) {
        // Max time: snap every tile to its slot, then still run the normal settle (full) or finish (quick).
        intro.snapped = true;
        intro.doneAt = t;
        this.snapTiles(aspect);
      }
    }
    if (!intro.full) {
      if (intro.doneAt >= 0) this.endIntro(aspect, '');
      return;
    }
    // Camera: planned flight while tiles drop, then the settle to the gameplay pose
    let pose = this.introPose(aspect, intro.doneAt < 0 ? t : Math.min(t, intro.doneAt));
    if (t < LEAD_IN_S) {
      // lead-in: ease from the gameplay pose to the first fly-over pose
      const g0 = gameplayCameraPose(aspect);
      const k = smoothstep01(t / LEAD_IN_S);
      const mix = (a: number[], b: number[]): number[] => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * k);
      pose = {cam: mix(g0.pos, pose.cam), target: mix(g0.target, pose.target)};
    }
    if (intro.doneAt < 0) {
      intro.lastPose = pose;
      this.sendPose(pose.cam, pose.target, true);
      return;
    }
    const from = intro.lastPose ?? pose;
    const g = gameplayCameraPose(aspect);
    const s = smoothstep01((t - intro.doneAt) / SETTLE_S);
    const lerp = (a: number[], b: number[]): number[] => [0, 1, 2].map((i) => a[i]! + (b[i]! - a[i]!) * s);
    this.sendPose(lerp(from.cam, g.pos), lerp(from.target, g.target), true);
    if (!intro.fadeSent && t - intro.doneAt >= SETTLE_S - INTRO_HUD_FADE_S) {
      // The HUD fades in during the last INTRO_HUD_FADE_S of the settle; input opens on DcIntroDoneEvent, when the camera lands.
      intro.fadeSent = true;
      EventService.sendLocally(DcIntroFadeEvent, {});
    }
    if (t - intro.doneAt >= SETTLE_S) this.endIntro(aspect, '');
  }

  @subscribe(OnEntityStartEvent, {execution: ExecuteOn.Everywhere})
  onStart(): void {
    this.saveStart();
    if (NetworkingService.get().isServerContext()) return;
    installMenuZoomKeys(this);
    if (TILE_BOARD_MOCK) this.requestTileSync();
  }

  // Menu close-up zoom (DcMenuZoom): pinch is read only while the menu backdrop shows; touches are observed, never consumed.
  @subscribe(OnTouchInputStartedEvent, {execution: ExecuteOn.Everywhere})
  onZoomTouchStart(p: TouchInputEventPayload): void {
    if (this.menuShowing) menuZoomTouchStart(p.interactionIndex, p.screenPosition);
  }

  @subscribe(OnTouchInputMovedEvent, {execution: ExecuteOn.Everywhere})
  onZoomTouchMove(p: TouchInputEventPayload): void {
    if (this.menuShowing) menuZoomTouchMove(p.interactionIndex, p.screenPosition);
  }

  @subscribe(OnTouchInputEndedEvent, {execution: ExecuteOn.Everywhere})
  onZoomTouchEnd(p: TouchInputEventPayload): void {
    menuZoomTouchEnd(p.interactionIndex);
  }

  // ---- Run save ----

  private saveStart(): void {
    try {
      if (NetworkingService.get().isServerContext()) {
        for (const player of PlayerService.get().getAllPlayers()) this.saveLoad(player);
      } else {
        this.saveAskResend();
      }
    } catch (error: unknown) {
      console.log(`[DcSave] load failed ${dcSaveMessage(error)}`);
    }
  }

  @subscribe(OnPlayerCreateEvent, {execution: ExecuteOn.Everywhere})
  onSavePlayerCreate(payload: OnPlayerCreateEventPayload): void {
    try {
      if (payload.entity == null) return;
      if (NetworkingService.get().isServerContext()) this.saveLoad(payload.entity);
      else if (payload.isLocal) this.saveAskResend();
    } catch (error: unknown) {
      console.log(`[DcSave] load failed ${dcSaveMessage(error)}`);
    }
  }

  @subscribe(OnPlayerDestroyEvent, {execution: ExecuteOn.Everywhere})
  onSavePlayerDestroy(payload: OnPlayerDestroyEventPayload): void {
    if (payload.entity == null || !NetworkingService.get().isServerContext()) return;
    const slot = this.saveSlots.get(payload.entity);
    if (slot !== undefined && !slot.writing) this.saveSlots.delete(payload.entity);
  }

  private saveAskResend(): void {
    EventService.sendGlobally(DcSaveNetResendEvent, new DcSaveNetResendPayload(DC_SAVE_VAR));
  }

  /** Client: the server sent a player's string; keep the local player's and hand it to the HUD. */
  @subscribe(DcSaveNetLoadedEvent, {execution: ExecuteOn.Everywhere})
  onSaveNetLoaded(payload: DcSaveNetLoadedPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    const playerService = PlayerService.get();
    // Entities in a network payload are new references, so compare with isLocalPlayer, not ===.
    if (playerService.getLocalPlayer() == null || !playerService.isLocalPlayer(payload.player)) return;
    this.saveLoaded = true;
    this.saveJson = payload.json;
    EventService.sendLocally(DcSaveLoadedEvent, {json: this.saveJson});
  }

  /** Client: the HUD asks for the loaded string again. Before the first load arrives the server is asked; its reply is the answer. */
  @subscribe(DcSaveRequestEvent, {execution: ExecuteOn.Everywhere})
  onSaveRequest(): void {
    if (NetworkingService.get().isServerContext()) return;
    if (this.saveLoaded) EventService.sendLocally(DcSaveLoadedEvent, {json: this.saveJson});
    else this.saveAskResend();
  }

  /** Client: the HUD wants this string saved. Keep only the latest; onSaveUpdate sends it when the interval allows. */
  @subscribe(DcSaveWriteEvent, {execution: ExecuteOn.Everywhere})
  onSaveWrite(payload: DcSaveWritePayload): void {
    if (NetworkingService.get().isServerContext()) return;
    if (!dcSaveFits(payload.json)) {
      console.log(`[DcSave] too large bytes=${payload.json.length}`);
      return;
    }
    this.saveQueued = payload.json;
    this.saveFlush();
  }

  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onSaveUpdate(ev: OnWorldUpdateEventPayload): void {
    if (NetworkingService.get().isServerContext()) {
      for (const [player, slot] of this.saveSlots) {
        if (slot.retryIn === null) continue;
        slot.retryIn -= ev.deltaTime;
        if (slot.retryIn > 0) continue;
        slot.retryIn = null;
        this.saveFetch(player, slot);
      }
      return;
    }
    if (this.saveQueued !== null) this.saveFlush();
  }

  private saveFlush(): void {
    const queued = this.saveQueued;
    if (queued === null || NetworkingService.get().isServerContext()) return;
    const now = Date.now();
    if (now - this.saveLastSentMs < DC_SAVE_MIN_WRITE_S * 1000) return;
    try {
      const local = PlayerService.get().getLocalPlayer();
      if (local == null) return;
      this.saveQueued = null;
      this.saveLastSentMs = now;
      EventService.sendGlobally(DcSaveNetWriteEvent, new DcSaveNetWritePayload(local, queued));
    } catch (error: unknown) {
      console.log(`[DcSave] write failed ${dcSaveMessage(error)}`);
    }
  }

  /** Server: a client asks for the loaded strings again. */
  @subscribe(DcSaveNetResendEvent, {execution: ExecuteOn.Everywhere})
  onSaveNetResend(payload: DcSaveNetResendPayload): void {
    if (!NetworkingService.get().isServerContext() || payload.variableName !== DC_SAVE_VAR) return;
    for (const [player, slot] of this.saveSlots) {
      if (slot.loaded) EventService.sendGlobally(DcSaveNetLoadedEvent, new DcSaveNetLoadedPayload(player, slot.json));
    }
  }

  /** Server: store a client's string. The sender is matched to a tracked player by reference or name; an unmatched sender is dropped. */
  @subscribe(DcSaveNetWriteEvent, {execution: ExecuteOn.Everywhere})
  onSaveNetWrite(payload: DcSaveNetWritePayload): void {
    try {
      if (!NetworkingService.get().isServerContext() || payload.player == null) return;
      if (!dcSaveFits(payload.json)) {
        console.log(`[DcSave] too large bytes=${payload.json.length}`);
        return;
      }
      const sender = payload.player;
      let found: Entity | null = null;
      for (const player of this.saveSlots.keys()) {
        const name: unknown = sender.name;
        const pname: unknown = player.name;
        if (player === sender || (typeof name === 'string' && name !== '' && pname === name)) {
          found = player;
          break;
        }
      }
      if (found === null) {
        console.log('[DcSave] write from unknown player dropped');
        return;
      }
      const slot = this.saveSlots.get(found);
      if (slot === undefined) return;
      // Refused until the load has finished: dropped (not queued) until a load has succeeded, so a stored save is never overwritten by a session that has not read it; the HUD sends a fresh save after the load.
      if (!slot.loaded) {
        if (!slot.dropLogged) {
          slot.dropLogged = true;
          console.log('[DcSave] write before load dropped');
        }
        return;
      }
      slot.pending = payload.json;
      this.saveWriteNext(found, slot);
    } catch (error: unknown) {
      console.log(`[DcSave] write failed ${dcSaveMessage(error)}`);
    }
  }

  private saveLoad(player: Entity): void {
    if (this.saveSlots.has(player)) return;
    const slot = new DcSaveSlot();
    this.saveSlots.set(player, slot);
    this.saveFetch(player, slot);
  }

  private saveFetch(player: Entity, slot: DcSaveSlot): void {
    if (slot.fetching || slot.loaded) return;
    slot.fetching = true;
    PlayerVariablesService.get()
      .fetchVariable<number>(player, DC_SAVE_VAR)
      .then((saved) => {
        const raw: unknown = saved;
        slot.fetching = false;
        slot.json = dcSaveUnwrap(raw);
        slot.loaded = true;
        console.log(`[DcSave] loaded bytes=${slot.json.length}`);
        EventService.sendGlobally(DcSaveNetLoadedEvent, new DcSaveNetLoadedPayload(player, slot.json));
      })
      .catch((error: unknown) => {
        slot.fetching = false;
        slot.failures += 1;
        console.log(`[DcSave] load failed ${dcSaveMessage(error)}`);
        // Session only until a retry succeeds: nothing is written after a failed load (it could overwrite real progress).
        // Nothing goes to the client on a failure; writes stay refused until a retry succeeds (and for the whole session if none does).
        if (slot.failures < DC_SAVE_LOAD_RETRIES) slot.retryIn = DC_SAVE_LOAD_RETRY_S;
        else console.log(`[DcSave] load gave up after ${slot.failures} tries`);
      });
  }

  private saveWriteNext(player: Entity, slot: DcSaveSlot): void {
    const json = slot.pending;
    if (json === null || slot.writing) return;
    slot.pending = null;
    slot.writing = true;
    // The PVar accepts a number or a JSON object; the cast keeps the compile independent of the SDK's declared parameter type.
    const wire = {v: 1, d: json} as unknown as number;
    PlayerVariablesService.get()
      .setVariable(player, DC_SAVE_VAR, wire)
      .then(() => {
        slot.writing = false;
        slot.json = json;
        console.log(json === '' ? '[DcSave] cleared' : `[DcSave] wrote bytes=${json.length}`);
        this.saveWriteNext(player, slot);
      })
      .catch((error: unknown) => {
        slot.writing = false;
        console.log(`[DcSave] write failed ${dcSaveMessage(error)}`);
        this.saveWriteNext(player, slot);
      });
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
    this.piecesSig = ''; // a new board: DcHud resends the pieces and the standing report starts over
    this.pieceKind = [];
    this.pieceColor = [];
    this.pieceStandSent = '';
    this.pawnsSig = ''; // DcHud resends the pawns for the new board
    this.pawnWant = [];
    this.pawnStandSent = '';
    if (this.intro !== null) this.intro.keysIn = true;
    this.spaceKeys = payload.keys.split(',');
    this.requestTileSync();
  }

  @subscribe(DcTileOwnersEvent, {execution: ExecuteOn.Everywhere})
  onTileOwners(payload: DcTileOwnersPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    if (!TILE_BOARD_MOCK || payload.owners === this.ownersSig) return;
    this.ownersSig = payload.owners;
    this.spaceOwners = payload.owners === '' ? [] : payload.owners.split(',').map((x) => Number(x));
    this.requestTileSync();
  }

  // ---------------------------------------------------------------- player pawns

  @subscribe(DcPawnsEvent, {execution: ExecuteOn.Everywhere})
  onPawns(payload: DcPawnsPayload): void {
    if (NetworkingService.get().isServerContext() || payload.pawns === this.pawnsSig) return;
    this.pawnsSig = payload.pawns;
    const want: Array<PawnWant | undefined> = [];
    let active = -1;
    for (const token of payload.pawns === '' ? [] : payload.pawns.split(',')) {
      const f = token.split('.');
      const c = Number(f[0]);
      const space = Number(f[1]);
      if (!Number.isInteger(c) || c < 0 || c >= PAWN_COLORS || !Number.isInteger(space) || (space < 0 && space !== PAWN_GATE_SPACE)) continue; // a knocked-out seat (space -1) has no pawn; space -2 = not moved yet, at the entrance
      want[c] = {space, bribe: f[2] === '1'};
      if (f[3] === '1') active = c; // SINGLE PLACE the active seat is read: optional 4th field of the token, '1' on the seat on turn (DcHud.usePawns must send it)
    }
    this.pawnActiveSeat = active;
    this.pawnWant = want;
  }

  /** True while the 3D tile of `slot` stands there for its space (the condition the ogre and castle use). */
  private slotTileUp(slot: number): boolean {
    if (this.menuShowing || this.intro !== null) return false;
    const space = slotToSpace(this.boardLen, slot);
    const tile = this.tiles[slot];
    return space >= 0 && tile !== undefined && tile.key !== '' && tile.key === this.spaceKeys[space];
  }

  /** Tile slot of seat color `c`'s pawn: PAWN_GATE_SLOT at the entrance while the seat has not moved (once the tile of space 0 stands), -1 when it has no pawn to show. */
  private pawnSlot(c: number): number {
    const w = this.pawnWant[c];
    if (w === undefined) return -1;
    if (w.space === PAWN_GATE_SPACE) return this.slotTileUp(spaceToSlot(this.boardLen, 0)) ? PAWN_GATE_SLOT : -1;
    if (w.space >= this.boardLen) return -1;
    const s = spaceToSlot(this.boardLen, w.space);
    return this.slotTileUp(s) ? s : -1;
  }

  private pawnPiece(c: number): PawnPiece {
    let pc = this.pawns[c];
    if (pc === undefined) {
      pc = {pawn: null, coin: null, pawnSpawning: false, coinSpawning: false, parked: true, placed: false, stand: false, curX: 0, curZ: 0, fromX: 0, fromZ: 0, goalX: 0, goalZ: 0, glideT: 1, wroteY: -1, coinOn: false, yawDeg: NaN, hopT: 0, hopOff: 0, wroteHop: 0};
      this.pawns[c] = pc;
    }
    return pc;
  }

  /** Spawns the pooled pawn of color `c`, parked. One spawn at a time; a failure (throw or invalid entity, e.g. the template is not in the project yet) is logged once and final. */
  private async spawnPawn(c: number): Promise<void> {
    const pc = this.pawnPiece(c);
    if (pc.pawn !== null || pc.pawnSpawning || this.pawnFailed[c] === true) return;
    pc.pawnSpawning = true;
    try {
      const entity = await WorldService.get().spawnTemplate({
        templateAsset: pawnTemplate(c),
        networkMode: NetworkMode.LocalOnly,
        position: new Vec3(PARK_X, TILE_Y, 0),
        rotation: null,
        scale: new Vec3(PAWN_SCALE, PAWN_SCALE, PAWN_SCALE),
      });
      if (!entity.valid) throw new Error('entity not valid');
      pc.pawn = entity;
      console.log(`[DcPawn] color=${c} spawned`);
    } catch (error: unknown) {
      this.pawnFailed[c] = true;
      console.log(`[DcPawn] color=${c} failed ${error instanceof Error ? error.message : String(error)}`);
    }
    pc.pawnSpawning = false;
  }

  /** Spawns the pooled bribe coin of color `c`, parked. A failure is logged once and final; the pawn then simply stands without its coin. */
  private async spawnCoin(c: number): Promise<void> {
    const pc = this.pawnPiece(c);
    if (pc.coin !== null || pc.coinSpawning || this.coinBusy || this.coinFailed) return;
    pc.coinSpawning = true;
    this.coinBusy = true;
    try {
      const entity = await WorldService.get().spawnTemplate({
        templateAsset: new TemplateAsset('@Templates/Pieces/PawnCoin.hstf'),
        networkMode: NetworkMode.LocalOnly,
        position: new Vec3(PARK_X, TILE_Y, 0),
        rotation: null,
        scale: new Vec3(PAWN_COIN_SCALE, PAWN_COIN_SCALE, PAWN_COIN_SCALE),
      });
      if (!entity.valid) throw new Error('entity not valid');
      pc.coin = entity;
      console.log(`[DcPawn] coin color=${c} spawned`);
    } catch (error: unknown) {
      this.coinFailed = true;
      console.log(`[DcPawn] coin failed ${error instanceof Error ? error.message : String(error)}`);
    }
    pc.coinSpawning = false;
    this.coinBusy = false;
  }

  /** Puts a color's pawn and coin back at the park spot (once) and forgets its placement. */
  private parkPawn(pc: PawnPiece): void {
    pc.stand = false;
    pc.placed = false;
    pc.coinOn = false;
    pc.hopT = 0;
    pc.hopOff = 0;
    pc.wroteHop = 0;
    if (pc.parked) return;
    pc.parked = true;
    const a = pc.pawn?.getComponent(TransformComponent);
    if (a) a.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
    const b = pc.coin?.getComponent(TransformComponent);
    if (b) b.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
  }

  /** Own per-frame hook: the player pawns follow the match boards only. Never throws: a failure is logged once and the pawns are parked (the 2D pawns then stay fully visible). */
  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdatePawns(ev: OnWorldUpdateEventPayload): void {
    if (NetworkingService.get().isServerContext()) return;
    try {
      if (this.menuShowing) {
        if (this.pawnsOut || this.pawnStandSent !== '') this.parkAllPawns(); // menu (or match left): every pawn parked once
        return;
      }
      this.matchPawns(Math.min(ev.deltaTime, 0.1));
    } catch (error: unknown) {
      if (!this.pawnErrorLogged) {
        this.pawnErrorLogged = true;
        console.log(`[DcPawn] update failed ${error instanceof Error ? error.message : String(error)}`);
      }
      try {
        this.parkAllPawns();
      } catch {
        // nothing more to do; the 2D pawns stay visible
      }
    }
  }

  /** Match, every frame: each seat whose pawn is on a space with a standing 3D tile gets its pooled pawn (and coin while bribing) on that tile at its own spot, gliding when the spot changed; the rest are parked. Reports the standing seats to the HUD when they changed. */
  private matchPawns(dt: number): void {
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    let anyOut = false;
    // Occupancy: the tile slot each placeable pawn stands on (-1 = parked); a pawn's spot depends on how many share its tile and its rank among them.
    const slotOf: number[] = [];
    for (let c = 0; c < PAWN_COLORS; c++) {
      slotOf.push(this.pawnPiece(c).pawn === null ? -1 : this.pawnSlot(c));
    }
    for (let c = 0; c < PAWN_COLORS; c++) {
      const pc = this.pawnPiece(c);
      const want = this.pawnWant[c];
      const slot = this.pawnSlot(c);
      if (want === undefined || slot === -1) {
        this.parkPawn(pc);
        continue;
      }
      if (pc.pawn === null) {
        this.spawnPawn(c).catch(() => undefined); // no-op while spawning or after a failure; the 2D pawn shows meanwhile
        this.parkPawn(pc);
        continue;
      }
      const ptf = pc.pawn.getComponent(TransformComponent);
      if (!ptf) {
        this.parkPawn(pc);
        continue;
      }
      if (want.bribe && pc.coin === null) this.spawnCoin(c).catch(() => undefined);
      const t = slot === PAWN_GATE_SLOT ? gateSlotTransform(aspect, spaceToSlot(this.boardLen, 0)) : tileSlotTransform(aspect, slot);
      const yaw = t.flipped ? Math.PI : 0;
      let count = 0;
      let rank = 0;
      for (let k = 0; k < PAWN_COLORS; k++) {
        if (slotOf[k] !== slot) continue;
        count++;
        if (k < c) rank++;
      }
      const spot = pawnSpot(count, rank, slot !== PAWN_GATE_SLOT && this.pieceKind[slotToSpace(this.boardLen, slot)] === 1);
      const lx = spot.x;
      const goalX = t.x + lx * Math.cos(yaw);
      const goalZ = t.z - lx * Math.sin(yaw) + PAWN_TOWARD_CAMERA_M + spot.z;
      const floorY = TILE_Y + MENU_FLOOR_Y;
      const coinOn = want.bribe && pc.coin !== null;
      const y = floorY + (coinOn ? PAWN_LIFT_M : 0);
      let write = false;
      if (!pc.placed) {
        pc.placed = true;
        pc.curX = goalX;
        pc.curZ = goalZ;
        pc.goalX = goalX;
        pc.goalZ = goalZ;
        pc.glideT = 1;
        pc.yawDeg = NaN; // rewrite the facing on a fresh placement
        write = true;
      } else if (goalX !== pc.goalX || goalZ !== pc.goalZ) {
        pc.fromX = pc.curX;
        pc.fromZ = pc.curZ;
        pc.goalX = goalX;
        pc.goalZ = goalZ;
        pc.glideT = 0;
      }
      if (pc.glideT < 1) {
        pc.glideT = Math.min(1, pc.glideT + dt / PAWN_GLIDE_S);
        const e = smoothstep01(pc.glideT);
        pc.curX = pc.fromX + (pc.goalX - pc.fromX) * e;
        pc.curZ = pc.fromZ + (pc.goalZ - pc.fromZ) * e;
        write = true;
      }
      if (y !== pc.wroteY) write = true;
      // Hop: only the seat on turn, only while standing (not gliding); the cycle restarts from 0 after a glide, and a pawn that stops hopping eases back to the floor.
      if (c === this.pawnActiveSeat && pc.glideT >= 1) {
        pc.hopT += dt;
        pc.hopOff = pawnHopOffset(pc.hopT);
      } else {
        pc.hopT = 0;
        pc.hopOff = Math.max(0, pc.hopOff - (PAWN_HOP_M * dt) / PAWN_HOP_SETTLE_S);
      }
      if (pc.hopOff !== pc.wroteHop) write = true;
      // Facing: left-column tiles (flipped) are walked up the board, away from the viewer; right-column tiles down, toward the viewer. Snapped when the tile's column changes.
      const faceDeg = t.flipped ? PAWN_YAW_AWAY_DEG : PAWN_YAW_TOWARD_DEG;
      if (faceDeg !== pc.yawDeg) {
        ptf.worldRotation = Quaternion.fromAxisAngle(Vec3.up, (faceDeg * Math.PI) / 180);
        pc.yawDeg = faceDeg;
      }
      if (write || pc.parked) {
        ptf.worldPosition = new Vec3(pc.curX, y + pc.hopOff, pc.curZ);
        pc.wroteY = y;
        pc.wroteHop = pc.hopOff;
        const ctf = coinOn ? pc.coin!.getComponent(TransformComponent) : null;
        if (ctf) ctf.worldPosition = new Vec3(pc.curX, floorY, pc.curZ);
      }
      if (!coinOn && pc.coinOn) {
        const ctf = pc.coin?.getComponent(TransformComponent);
        if (ctf) ctf.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
      }
      pc.coinOn = coinOn;
      pc.parked = false;
      pc.stand = true;
      anyOut = true;
    }
    this.pawnsOut = anyOut;
    this.reportPawns();
  }

  /** Parks every pawn and coin (menu, match end, a failure) and tells the HUD nothing stands. */
  private parkAllPawns(): void {
    for (let c = 0; c < PAWN_COLORS; c++) this.parkPawn(this.pawnPiece(c));
    this.pawnsOut = false;
    this.reportPawns();
  }

  /** Sends DcPawnsStandingEvent ('1'/'0' per seat color) when it differs from the last report; no allocation while nothing changed. */
  private reportPawns(): void {
    let any = false;
    for (let c = 0; c < PAWN_COLORS; c++) if (this.pawnPiece(c).stand) any = true;
    if (!any && this.pawnStandSent === '') return;
    let same = this.pawnStandSent.length === (any ? PAWN_COLORS : 0);
    for (let c = 0; same && c < this.pawnStandSent.length; c++) if ((this.pawnStandSent.charAt(c) === '1') !== this.pawnPiece(c).stand) same = false;
    if (same) return;
    let standing = '';
    if (any) for (let c = 0; c < PAWN_COLORS; c++) standing += this.pawnPiece(c).stand ? '1' : '0';
    this.pawnStandSent = standing;
    EventService.sendLocally(DcPawnsStandingEvent, {standing});
  }

  @subscribe(DcTilePiecesEvent, {execution: ExecuteOn.Everywhere})
  onTilePieces(payload: DcTilePiecesPayload): void {
    if (NetworkingService.get().isServerContext() || payload.pieces === this.piecesSig) return;
    this.piecesSig = payload.pieces;
    const tokens = payload.pieces === '' ? [] : payload.pieces.split(',');
    this.pieceKind = tokens.map((t) => (t.charAt(0) === 'o' ? 1 : t.charAt(0) === 'c' ? 2 : 0));
    this.pieceColor = tokens.map((t) => (t.length > 1 ? Number(t.slice(1)) : -1)); // the 'c<c>' owner color is not used by the 3D side: one castle template serves every owner
  }

  /** Piece key wanted on `slot` right now (-1 = none): the space's piece when its 3D tile is standing there, no intro runs and, for a castle, the castle template exists. No allocation. */
  private wantedPieceKey(slot: number): number {
    if (this.menuShowing || this.intro !== null) return -1;
    const space = slotToSpace(this.boardLen, slot);
    const tile = this.tiles[slot];
    if (space < 0 || tile === undefined || tile.key === '' || tile.key !== this.spaceKeys[space]) return -1;
    const kind = this.pieceKind[space] ?? 0;
    if (kind === 1) return 0;
    return kind === 2 && CASTLE_TEMPLATE !== null ? 1 : -1;
  }

  /** Spawns one more pooled piece of `key`, parked; one spawn at a time per key, never past the cap, and one failure ends spawning for that key (no retry loop). */
  private async spawnPiece(key: number): Promise<void> {
    const template = key === 0 ? PIECE_OGRE_TEMPLATE : CASTLE_TEMPLATE;
    const max = key === 0 ? PIECE_OGRE_POOL_MAX : PIECE_CASTLE_POOL_MAX;
    const scale = key === 0 ? PIECE_SCALE_OGRE : PIECE_SCALE_CASTLE;
    if (template === null || this.pieceSpawning[key] || this.pieceFailed[key] || this.pieceCount[key]! >= max) return;
    this.pieceSpawning[key] = true;
    this.pieceCount[key] = this.pieceCount[key]! + 1;
    try {
      const entity = await WorldService.get().spawnTemplate({
        templateAsset: template,
        networkMode: NetworkMode.LocalOnly,
        position: new Vec3(PARK_X, TILE_Y, 0),
        rotation: null,
        scale: new Vec3(scale, scale, scale),
      });
      if (!entity.valid) throw new Error('entity not valid');
      this.pieceFree[key]!.push(entity);
      console.log(`[DcPiece] key=${key} spawned (${this.pieceCount[key]})`);
    } catch (error: unknown) {
      this.pieceFailed[key] = true;
      this.pieceCount[key] = this.pieceCount[key]! - 1;
      console.log(`[DcPiece] key=${key} failed ${error instanceof Error ? error.message : String(error)}`);
    }
    this.pieceSpawning[key] = false;
  }

  /** Moves a slot's piece onto its tile: the pad point turned with the tile, then a world offset toward the camera. */
  private placePiece(slot: number, piece: PieceSlot, aspect: number): boolean {
    const tf = piece.entity.getComponent(TransformComponent);
    if (!tf) return false;
    const p = tileSlotTransform(aspect, slot);
    const yaw = p.flipped ? Math.PI : 0;
    const pieceX = piece.key === 0 ? PIECE_LOCAL_X_OGRE : PIECE_LOCAL_X_CASTLE;
    tf.worldPosition = new Vec3(
      p.x + pieceX * Math.cos(yaw) + PIECE_LOCAL_Z * Math.sin(yaw),
      TILE_Y + MENU_FLOOR_Y,
      p.z - pieceX * Math.sin(yaw) + PIECE_LOCAL_Z * Math.cos(yaw) + (piece.key === 0 ? PIECE_TOWARD_CAMERA_M_OGRE : PIECE_TOWARD_CAMERA_M),
    );
    tf.worldRotation = Quaternion.fromAxisAngle(Vec3.up, (((piece.key === 0 ? PIECE_YAW_DEG_OGRE : PIECE_YAW_DEG)) * Math.PI) / 180);
    piece.aspect = aspect;
    return true;
  }

  /** A slot's piece goes back to the parked pool of its key. */
  private releasePiece(slot: number): void {
    const cur = this.pieceSlots[slot];
    if (cur === undefined) return;
    this.pieceSlots[slot] = undefined;
    const tf = cur.entity.getComponent(TransformComponent);
    if (tf) tf.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
    this.pieceFree[cur.key]!.push(cur.entity);
  }

  /** Match, every frame: each slot whose 3D tile is up and whose space holds a bought ogre or castle gets a pooled piece (placed again only when the camera aspect changed), the rest are parked. Reports the standing spaces to the HUD when they changed. */
  private matchPieces(): void {
    const aspect = Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46));
    for (let i = 0; i < SLOT_COUNT; i++) this.pieceStand[i] = 0;
    let anyOut = false;
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const want = this.wantedPieceKey(slot);
      let cur = this.pieceSlots[slot];
      if (cur !== undefined && cur.key !== want) {
        this.releasePiece(slot);
        cur = undefined;
      }
      if (want < 0) continue;
      if (cur === undefined) {
        const entity = this.pieceFree[want]!.pop();
        if (entity === undefined) {
          this.spawnPiece(want).catch(() => undefined); // no-op when spawning, failed or at the cap; the sprite shows meanwhile
          continue;
        }
        cur = {key: want, entity, aspect: -1};
        this.pieceSlots[slot] = cur;
      }
      anyOut = true;
      if (cur.aspect !== aspect && !this.placePiece(slot, cur, aspect)) continue;
      this.pieceStand[slotToSpace(this.boardLen, slot)] = 1; // want >= 0 means the slot has a space
    }
    this.piecesOut = anyOut;
    this.reportPieces();
  }

  /** Own per-frame hook (kept out of onUpdate): the tile pieces follow the match boards only. */
  @subscribe(OnWorldUpdateEvent, {execution: ExecuteOn.Everywhere})
  onUpdatePieces(): void {
    if (NetworkingService.get().isServerContext()) return;
    if (this.menuShowing) {
      if (this.pieceStandSent !== '' || this.piecesOut) this.parkAllPieces(); // menu (or match left): every piece parked once
      return;
    }
    this.matchPieces();
  }

  /** Parks every piece (menu, match end) and tells the HUD nothing stands. */
  private parkAllPieces(): void {
    for (let slot = 0; slot < SLOT_COUNT; slot++) this.releasePiece(slot);
    for (let i = 0; i < SLOT_COUNT; i++) this.pieceStand[i] = 0;
    this.piecesOut = false;
    this.reportPieces();
  }

  /** Sends DcPiecesStandingEvent when the standing spaces differ from the last report. The string is built only on a change. */
  private reportPieces(): void {
    let any = false;
    for (let i = 0; i < SLOT_COUNT; i++) if (this.pieceStand[i] === 1) any = true;
    if (!any && this.pieceStandSent === '') return;
    const len = any ? Math.min(this.boardLen, SLOT_COUNT) : 0; // slotToSpace never returns a space >= SLOT_COUNT
    let same = this.pieceStandSent.length === len;
    for (let i = 0; same && i < len; i++) if ((this.pieceStandSent.charAt(i) === '1') !== (this.pieceStand[i] === 1)) same = false;
    if (same) return; // no allocation while nothing changed
    let standing = '';
    for (let i = 0; i < len; i++) standing += this.pieceStand[i] === 1 ? '1' : '0';
    this.pieceStandSent = standing;
    EventService.sendLocally(DcPiecesStandingEvent, {standing});
  }

  private requestTileSync(): void {
    this.syncTiles().catch((error: unknown) => {
      console.log(`[DcTile] board mock failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  /** Template key a slot should show: the real one for its space when known, else the mock pattern; undefined when the slot is unused. */
  private wantedKey(boardLen: number, slot: number): {key: string; real: boolean} | undefined {
    if (this.menuShowing) return {key: MENU_TILE_KEYS[slot] ?? '', real: false}; // menu board: all 20 slots, fixed chambers
    const space = slotToSpace(boardLen, slot);
    if (space < 0) return undefined;
    if (this.intro !== null && !this.intro.keysIn) return undefined; // intro: no placeholder tiles before the real keys arrive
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

  /** Puts a slot's liquid slab back in the pool of its color, parked off the table. */
  private releaseSlab(slot: number): void {
    const cur = this.slabs[slot];
    if (cur === undefined) return;
    this.slabs[slot] = undefined;
    const tf = cur.entity.getComponent(TransformComponent);
    if (tf) tf.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
    const list = this.slabPool[cur.color] ?? [];
    list.push(cur.entity);
    this.slabPool[cur.color] = list;
  }

  /** Shows a liquid slab in the vat of every owned slot that has a 3D tile, parks the rest. Returns the owned count. */
  private async syncSlabs(aspect: number, boardLen: number): Promise<number> {
    let owned = 0;
    this.slabFailures = 0;
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      if (this.again) return owned; // the board changed mid-pass: start over
      try {
        const space = slotToSpace(boardLen, slot);
        const color = this.menuShowing
          ? (this.tiles[slot] === undefined ? -1 : Math.floor(slot / 5) % 4) // menu: vats glow in blocks of five slots
          : space < 0 || this.tiles[slot] === undefined || this.intro !== null ? -1 : (this.spaceOwners[space] ?? -1);
        const template = LIQUID_TEMPLATES[color];
        const cur = this.slabs[slot];
        if (cur !== undefined && (template === undefined || cur.color !== color)) this.releaseSlab(slot);
        if (template === undefined) continue;
        owned++;
        const slotPos = tileSlotTransform(aspect, slot);
        const rot = Quaternion.fromAxisAngle(Vec3.up, slotPos.flipped ? Math.PI : 0);
        // Tile-local offset rotated by the tile's yaw about Y: yaw 0 (right column) gives +1.955, yaw PI (left column) gives -1.955 (z offset is 0).
        const dx = slotPos.flipped ? -VAT_OFFSET_X : VAT_OFFSET_X;
        const pos = new Vec3(slotPos.x + dx, TILE_Y + VAT_OFFSET_Y, slotPos.z);
        const have = this.slabs[slot];
        if (have !== undefined) {
          const tf = have.entity.getComponent(TransformComponent);
          if (tf) {
            tf.worldPosition = pos;
            tf.worldRotation = rot;
          }
          continue;
        }
        const pooled = (this.slabPool[color] ?? []).pop();
        if (pooled !== undefined) {
          const tf = pooled.getComponent(TransformComponent);
          if (tf) {
            tf.worldPosition = pos;
            tf.worldRotation = rot;
            this.slabs[slot] = {entity: pooled, color};
            continue;
          }
        }
        const entity = await WorldService.get().spawnTemplate({
          templateAsset: template,
          networkMode: NetworkMode.LocalOnly,
          position: pos,
          rotation: slotPos.flipped ? rot : null,
          scale: null,
        });
        if (entity.valid) this.slabs[slot] = {entity, color};
        else this.slabFailures++;
      } catch (error: unknown) {
        this.slabFailures++;
        this.slabError = error instanceof Error ? error.message : String(error);
      }
    }
    return owned;
  }

  /** Makes every slot in use show its wanted template (reusing pooled tiles, spawning only when the pool is empty) and parks the rest. */
  private async syncTiles(): Promise<void> {
    this.ensureTray().catch(() => undefined); // not awaited: never delays tiles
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
        const parkX = this.intro !== null ? PARK_X : slotPos.x; // intro: new tiles wait parked until their drop begins
        const parkZ = this.intro !== null ? 0 : slotPos.z;
        if (this.tiles[slot] !== undefined) {
          if (this.intro !== null) continue; // the intro timeline owns tile positions
          const tf = this.tiles[slot]!.entity.getComponent(TransformComponent);
          if (tf) tf.worldPosition = new Vec3(slotPos.x, TILE_Y, slotPos.z);
          else console.log(`[DcTile] no transform on tile slot=${slot}`);
          continue;
        }
        const pooled = (this.pool[want.key] ?? []).pop();
        if (pooled !== undefined) {
          const tf = pooled.getComponent(TransformComponent);
          if (tf) {
            tf.worldPosition = new Vec3(parkX, TILE_Y, parkZ);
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
          position: new Vec3(parkX, TILE_Y, parkZ),
          rotation: slotPos.flipped ? rot : null,
          scale: null,
        });
        const stale = this.again || this.tiles[slot] !== undefined || this.wantedKey(boardLen, slot)?.key !== want.key;
        if (stale) {
          // superseded during the await (leaveMenu / key change / restart): pool it parked, never write it into the slot
          if (entity.valid) {
            const tfStale = entity.getComponent(TransformComponent);
            if (tfStale) tfStale.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
            const staleList = this.pool[want.key] ?? [];
            staleList.push(entity);
            this.pool[want.key] = staleList;
          }
        } else if (entity.valid) {
          this.spawnFailed[slot] = false;
          this.tiles[slot] = {entity, key: want.key};
          spawned++;
          if (this.intro !== null) {
            // the intro may have started during the await: re-park (the position above was computed before it)
            const tfNew = entity.getComponent(TransformComponent);
            if (tfNew) tfNew.worldPosition = new Vec3(PARK_X, TILE_Y, 0);
          }
        } else {
          this.spawnFailed[slot] = true;
          console.log(`[DcTile] spawn failed slot=${slot}: entity not valid`);
          if (this.menuShowing) console.log(`[DcMenuBg] tile failed ${want.key} entity not valid`);
        }
      } catch (error: unknown) {
        if (!this.again && this.wantedKey(boardLen, slot)?.key === want?.key) this.spawnFailed[slot] = true;
        console.log(`[DcTile] spawn failed slot=${slot}: ${error instanceof Error ? error.message : String(error)}`);
        if (this.menuShowing) console.log(`[DcMenuBg] tile failed ${want?.key ?? '?'} ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const owned = await this.syncSlabs(aspect, boardLen);
    if (this.menuShowing && this.menuLogPending && !this.again) {
      this.menuLogPending = false;
      console.log(`[DcMenuBg] showing tiles=${this.tiles.filter((t) => t !== undefined).length}`);
      this.menuTilesReady = true;
    }
    console.log(`[DcTiles] sync real=${real} mock=${mock} spawned=${spawned} reused=${reused} [tiles] liquid slabs owned=${owned}${this.slabFailures > 0 ? ` failed=${this.slabFailures} ${this.slabError}` : ''}`);
  }
}
