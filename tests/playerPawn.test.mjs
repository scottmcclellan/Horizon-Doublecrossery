import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { GAME_DATA } from '../scripts/core/data.ts';

// Player pawns: a 3D pawn per seat (and a coin while the seat is bribing) on the tile of its space, plus a per-seat 2D sprite.
// HUD -> 3D DcPawnsEvent ('c.s.b' per seat), 3D -> HUD DcPawnsStandingEvent ('1'/'0' per seat color).
// DcGameComponent.ts and DcHud.ts import the Horizon SDK, so the real source text is lifted (as tilePieces.test.mjs does) and run on stubs.
// Lifted verbatim: the pawn constants, fields and methods of DcGameComponent (smoothstep01, the pawn block, onTileKeys), the real spaceToSlot/slotToSpace of DcHud,
// and from DcHud pawnSpriteKey, pawnTexture, usePawns, onPawnsStanding, applyPawnOpacity.
// Not drivable here: the real Studio spawn, transforms and event bus (all stubs), the real tileSlotTransform (a stub with the same left-column flip), the real templates.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const GC = read('scripts/DcGameComponent.ts');
const HUD = read('scripts/DcHud.ts');
const XAML = read('UI/DcHud.xaml');
const between = (src, from, to) => {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `section ${from} .. ${to}`);
  return src.slice(a, b);
};
const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
const unclass = (s) => stripTypeScriptTypes(`class X {\n${s}\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '');

const CONST_SRC = between(GC, 'function smoothstep01', '/** Board intro in progress');
const FIELDS_SRC = (() => {
  const a = GC.indexOf('  private pawnsSig');
  const end = GC.indexOf('private pawnErrorLogged = false;', a);
  return GC.slice(a, GC.indexOf('\n', end));
})();
const METHODS_SRC = between(GC, '  @subscribe(DcPawnsEvent', '  @subscribe(DcTilePiecesEvent');
const TILEKEYS_SRC = between(GC, '  @subscribe(DcTileKeysEvent', '  @subscribe(DcTileOwnersEvent');
const SLOTS_SRC = between(HUD, 'function boardRows', '/** Column and row of an XAML slot').replace(/^export /gm, '');
const HUD_FUNCS_SRC = between(HUD, '/** Texture key of the 2D pawn sprite', '/** Slider level payload').replace(/^export /gm, '');
const HUD_METHODS_SRC = between(HUD, '  /** Tells the 3D pawns (DcGameComponent) where each seat', '  /** Tells the 3D tiles which space wants an ogre or castle piece');
const FLOOR_Y = Number(/const MENU_FLOOR_Y: number = ([0-9.]+);/.exec(GC)[1]);

const PARK = 5000;
class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
class TemplateAsset { constructor(path) { this.path = path; } }
class TransformComponent {}
const TILE_Y = 0;
// Left column (slots 0..9) is flipped, like the real tileSlotTransform; x/z depend on the aspect.
const slotXform = (aspect, slot) => ({ x: (slot < 10 ? -2.5 : 2.5) * aspect, z: (slot % 10) * 1.1 + aspect, flipped: slot < 10 });
// The entrance: one row beyond the tile of space 0, left column (flipped), like the real gateSlotTransform.
const gateXform = (aspect, slot0) => ({ x: slotXform(aspect, slot0).x, z: slotXform(aspect, slot0).z - 1.1, flipped: true });
const STANDING = 'DcPawnsStandingEvent';
const COL = GAME_DATA.playerColors;

// ---------------------------------------------------------------- 3D harness
function make3d({ spawn } = {}) {
  const events = [];
  const spawns = [];
  const logs = [];
  const camera = { aspectRatio: 0.46 };
  const src = `class H {
    ${unclass(FIELDS_SRC)}
    menuShowing = true; intro = null; boardLen = 20; tiles = []; spaceKeys = []; keysSig = ''; syncRequests = 0;
    pieceStandSent = ''; piecesSig = ''; pieceKind = []; pieceColor = [];
    requestTileSync() { this.syncRequests++; }
    ${unclass(stripDecorators(METHODS_SRC))}
    ${unclass(stripDecorators(TILEKEYS_SRC))}
  }
  return {H, pawnTemplate, PAWN_COLORS, PAWN_LIFT_M, PAWN_LOCAL_X0, PAWN_LOCAL_X0_OPEN, PAWN_LOCAL_X1, PAWN_LOCAL_CX, pawnSpot, PAWN_LOCAL_DX, PAWN_GLIDE_S, PAWN_TOWARD_CAMERA_M, PAWN_ROW_DZ, PAWN_SCALE, PAWN_COIN_SCALE, PAWN_YAW_TOWARD_DEG, PAWN_YAW_AWAY_DEG};`;
  const names = ['Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'TransformComponent', 'NetworkMode', 'PARK_X', 'TILE_Y', 'CameraService', 'tileSlotTransform', 'gateSlotTransform',
    'console', 'EventService', 'DcPawnsStandingEvent', 'DcPawnsEvent', 'SLOT_ROWS', 'MENU_FLOOR_Y', 'TILE_BOARD_MOCK', 'REAL_TILES_ENABLED', 'DcIntroDoneEvent'];
  const body = `${stripTypeScriptTypes(SLOTS_SRC)}\n${stripTypeScriptTypes(CONST_SRC)}\n${src}`;
  const world = {
    spawnTemplate: async (opts) => {
      spawns.push(opts);
      if (spawn) return spawn(opts, spawns.length);
      const tf = { worldPosition: opts.position, worldRotation: opts.rotation };
      return { valid: true, tf, getComponent: (k) => (k === TransformComponent ? tf : null) };
    },
  };
  const fn = new Function(...names, body);
  const { H, ...C } = fn(Vec3, Quaternion, TemplateAsset, { get: () => ({ isServerContext: () => false }) }, { get: () => world }, TransformComponent, { LocalOnly: 'LocalOnly' },
    PARK, TILE_Y, { get: () => camera }, slotXform, gateXform, { log: (m) => logs.push(m) }, { sendLocally: (e, p) => events.push({ e, p }) }, STANDING, 'DcPawnsEvent', 10, FLOOR_Y, true, true, 'DcIntroDoneEvent');
  return { c: new H(), C, events, spawns, logs, camera };
}
const tileAt = (c, slot, key) => { c.spaceKeys[slot] = key; c.tiles[slot] = { key, entity: { valid: true } }; };
/** Match running, every slot has a 3D tile (slot == space on the 20 board), no intro. */
const matchWith = (t) => { t.c.menuShowing = false; for (let s = 0; s < 20; s++) tileAt(t.c, s, 'k' + s); };
const want = (c, tokens) => c.onPawns({ pawns: tokens.join(',') });
const frame = (c, dt = 0.05) => c.onUpdatePawns({ deltaTime: dt });
const flush = () => new Promise((r) => setImmediate(r));
const settle = async (t, frames = 6) => { for (let i = 0; i < frames; i++) { frame(t.c); await flush(); } };
const standing = (t) => t.events.filter((x) => x.e === STANDING).map((x) => x.p.standing);
const pos = (pc) => pc.pawn.tf.worldPosition;

// ---------------------------------------------------------------- HUD harness
function makeHud({ registered = [] } = {}) {
  const events = [];
  const colorIndex = (hex) => COL.indexOf(hex);
  const dcTexture = (k) => (k === 'pawn' || registered.includes(k) ? 'tex:' + k : null);
  const src = `${stripTypeScriptTypes(HUD_FUNCS_SRC)}
  class HudStub {
    pawnBribe = [false, false, false, false]; pawn3d = [false, false, false, false]; gateWait = [false, false, false, false]; sentPawns = '';
    viewModel = {pieceOpacity: 1, pawnOp0: 1, pawnOp1: 1, pawnOp2: 1, pawnOp3: 1, pawnTex0: null, pawnTex1: null, pawnTex2: null, pawnTex3: null, wt0: true, wt1: true, wt2: true, wt3: true};
    ${unclass(stripDecorators(HUD_METHODS_SRC))}
  }
  return {HudStub, pawnSpriteKey, pawnTexture};`;
  const { HudStub, pawnSpriteKey, pawnTexture } = new Function('EventService', 'DcPawnsEvent', 'DcPawnsStandingEvent', 'colorIndex', 'dcTexture', 'matchResult', src)(
    { sendLocally: (e, p) => events.push({ e, p }) }, 'DcPawnsEvent', STANDING, colorIndex, dcTexture, (m) => (m.game.step === 'over' ? {} : null));
  return { h: new HudStub(), events, pawnSpriteKey, pawnTexture };
}
const seat = (n, color, isOut = false) => ({ seat: n, color: COL[color], isOut });
const viewWith = (seats, where) => ({
  seats,
  spaces: Array.from({ length: 20 }, (_, i) => ({ pawns: seats.filter((s) => where[s.seat] === i).map((s) => ({ seat: s.seat })) })),
});
const game = (phase, laps, out = []) => ({ phase, players: laps.map((l, i) => ({ seat: i, laps: l, out: out.includes(i) })) });

// ================================================================ 1. template paths, colors, HUD payload
test('1. templates: PlayerPawn0..5 and PawnCoin under Templates/Pieces, one spawn request per seat color with the matching path', async () => {
  const t = make3d();
  assert.equal(t.C.PAWN_COLORS, 6);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((i) => t.C.pawnTemplate(i).path), [0, 1, 2, 3, 4, 5].map((i) => `@Templates/Pieces/PlayerPawn${i}.hstf`));
  matchWith(t);
  want(t.c, ['0.2.0', '1.2.0', '4.7.0', '5.12.0']);
  await settle(t);
  const paths = t.spawns.map((s) => s.templateAsset.path).sort();
  assert.deepEqual(paths, [0, 1, 4, 5].map((i) => `@Templates/Pieces/PlayerPawn${i}.hstf`).sort());
  for (const s of t.spawns) {
    assert.equal(s.networkMode, 'LocalOnly');
    assert.equal(s.position.x, PARK, 'spawned parked');
  }
  assert.equal(standing(t).at(-1), '110011');
});

test('1. color mapping: seat colors are GAME_DATA.playerColors indices (orange, blue, purple, green, red, pink); HUD tokens use them', () => {
  assert.deepEqual(COL, ['#F49D37', '#3A86FF', '#9B5DE5', '#06A77D', '#E4572E', '#FF5D8F']);
  const { h, events } = makeHud();
  const seats = [seat(0, 2), seat(1, 0), seat(2, 3, true)];
  h.usePawns({ game: game('main', [1, 1, 1]) }, viewWith(seats, { 0: 5, 1: 5, 2: 5 }));
  assert.equal(events.length, 1);
  assert.equal(events[0].e, 'DcPawnsEvent');
  assert.equal(events[0].p.pawns, '2.5.0,0.5.0,3.-1.0', 'seat color, drawn space, knocked-out seat -1');
});

test('1. HUD tokens: bribing while the game is in the bribe phase and the seat has no lap; sent only on change', () => {
  const { h, events } = makeHud();
  const seats = [seat(0, 0), seat(1, 1)];
  const g = game('bribe', [0, 1]);
  h.usePawns({ game: g }, viewWith(seats, { 0: 0, 1: 0 }));
  assert.equal(events[0].p.pawns, '0.0.1,1.0.0');
  h.usePawns({ game: g }, viewWith(seats, { 0: 0, 1: 0 }));
  assert.equal(events.length, 1, 'unchanged: not re-sent');
  g.players[0].laps = 1;
  h.usePawns({ game: g }, viewWith(seats, { 0: 0, 1: 0 }));
  assert.equal(events[1].p.pawns, '0.0.0,1.0.0', 'a completed lap ends the bribing state');
  h.usePawns({ game: game('main', [0, 0]) }, viewWith(seats, { 0: 3, 1: 0 }));
  assert.equal(events[2].p.pawns, '0.3.0,1.0.0', 'outside the bribe phase nobody is bribing');
});

// ================================================================ 2. placement
test('2. every seat on one tile stands apart: distinct spots on that tile, camera side, inside the 1 m tile, clear of the creature, ogre and castle pads', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.13.0', '1.13.0', '2.13.0', '3.13.0', '4.13.0', '5.13.0']);
  await settle(t);
  const slot = 13; // right column: not flipped
  const base = slotXform(t.camera.aspectRatio, slot);
  const spots = [0, 1, 2, 3, 4, 5].map((c) => pos(t.c.pawns[c]));
  const keys = new Set(spots.map((p) => `${p.x.toFixed(4)},${p.z.toFixed(4)}`));
  assert.equal(keys.size, 6, 'six distinct spots');
  for (let i = 0; i < 6; i++) {
    for (let j = i + 1; j < 6; j++) assert.ok(Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z) >= 0.464 - 1e-9, `pawns ${i}/${j} do not overlap (coin is 0.44 m)`);
  }
  for (const p of spots) {
    const dx = p.x - base.x;
    const dz = p.z - base.z;
    assert.ok(Math.abs(dz) + 0.22 < 0.5, 'two rows about the middle of the 1 m tile, coin edge at most a hair into the tile gap');
    assert.ok(Math.abs(dx) < 2.2, 'on the tile');
    // right column: tile-local x equals world dx; creature -1.7, castle -1.7, ogre -0.95 (to about -0.246), vat from 1.79
    assert.ok(dx > -0.6 && dx < 1.6, `dx ${dx} clear of the pads and the vat`);
  }
  assert.equal(pos(t.c.pawns[0]).y, FLOOR_Y, 'not bribing: stands at the floor');
  assert.equal(standing(t).at(-1), '111111');
  assert.equal(t.spawns[0].scale.x, 2.4, 'pawn spawned at PAWN_SCALE 2.4');
});

test('2. left (flipped) column mirrors the spot with the tile, the camera-side offset is not mirrored', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['1.4.0', '1.14.0'].slice(0, 1));
  await settle(t);
  const left = { ...pos(t.c.pawns[1]) };
  const lb = slotXform(t.camera.aspectRatio, 4);
  assert.ok(Math.abs(left.x - lb.x + t.C.PAWN_LOCAL_CX) < 1e-9, 'flipped tile: tile-local +x is world -x');
  assert.ok(Math.abs(left.z - lb.z - t.C.PAWN_TOWARD_CAMERA_M) < 1e-9, 'a lone pawn stands on the middle row, whatever its color');
  want(t.c, ['1.14.0']);
  await settle(t, 12);
  const rb = slotXform(t.camera.aspectRatio, 14);
  assert.ok(Math.abs(pos(t.c.pawns[1]).x - rb.x - t.C.PAWN_LOCAL_CX) < 1e-9, 'unflipped tile: tile-local +x is world +x');
});

test('2. layout: one pawn at the tile centre line, two or more staggered, six all inside the x extent with no shared spot', () => {
  const { pawnSpot, PAWN_LOCAL_X0: x0ogre, PAWN_LOCAL_X0_OPEN: x0, PAWN_LOCAL_X1: x1, PAWN_LOCAL_CX: cx, PAWN_ROW_DZ: dz, PAWN_LOCAL_DX: dx } = make3d().C;
  assert.deepEqual(pawnSpot(1, 0), { x: cx, z: 0 }, 'count 1: centre');
  assert.equal(cx, 0, 'a lone pawn stands at the exact tile centre');
  assert.ok(cx >= x0 && cx <= x1 && cx - 0.236 >= -0.246 && cx - 0.236 > -0.25, 'centre clear of the ogre (scale 1.6: pad -0.95 + 0.88 x 1.6 / 2 = reaches -0.246)');
  assert.ok(x0ogre - 0.236 >= -0.246 - 1e-9 && x0ogre - 0.236 < -0.24, 'X0 is the lowest centre clear of the ogre');
  for (let n = 2; n <= 6; n++) for (let r = 0; r < n; r++) assert.ok(pawnSpot(n, r, true).x - 0.236 >= -0.246 - 1e-9, `count ${n} on an ogre tile stays clear of the ogre`);
  for (let n = 2; n <= 6; n++) assert.ok(Math.abs((pawnSpot(n, 0).x + pawnSpot(n, n - 1).x) / 2) < 1e-12, `count ${n} on a plain tile is centred on 0`);
  const two = [pawnSpot(2, 0), pawnSpot(2, 1)];
  assert.ok(Math.abs((two[0].x + two[1].x) / 2 - cx) < 1e-12, 'count 2: symmetric about the centre');
  assert.equal(two[0].z, dz);
  assert.equal(two[1].z, -dz);
  assert.ok(Math.hypot(two[0].x - two[1].x, two[0].z - two[1].z) >= 0.464, 'coins do not overlap');
  for (let n = 2; n <= 6; n++) {
    const spots = Array.from({ length: n }, (_, r) => pawnSpot(n, r));
    for (const s of spots) assert.ok(s.x >= x0 - 1e-12 && s.x <= x1 + 1e-12, `count ${n}: x ${s.x} inside ${x0}..${x1}`);
    assert.equal(new Set(spots.map((s) => `${s.x.toFixed(6)},${s.z.toFixed(6)}`)).size, n, `count ${n}: no shared spot`);
    for (let i = 1; i < n; i++) assert.ok(Math.abs(spots[i].x - spots[i - 1].x - dx) < 1e-12, 'step is PAWN_LOCAL_DX');
  }
});

test('2. a lone pawn is centred; a second pawn joining its tile glides both to staggered spots, leaving restores the centre; no snapping', async () => {
  const t = make3d();
  matchWith(t);
  const base = slotXform(t.camera.aspectRatio, 13);
  want(t.c, ['0.13.0']);
  await settle(t, 14);
  assert.ok(Math.abs(pos(t.c.pawns[0]).x - base.x - t.C.PAWN_LOCAL_CX) < 1e-9 && Math.abs(pos(t.c.pawns[0]).z - base.z) < 1e-9, 'alone: centred');
  want(t.c, ['0.13.0', '3.13.0']);
  await settle(t, 14);
  const s = [t.C.pawnSpot(2, 0), t.C.pawnSpot(2, 1)];
  assert.ok(Math.abs(pos(t.c.pawns[0]).x - base.x - s[0].x) < 1e-9 && Math.abs(pos(t.c.pawns[0]).z - base.z - s[0].z) < 1e-9, 'rank 0 moved to its two-pawn spot');
  assert.ok(Math.abs(pos(t.c.pawns[3]).x - base.x - s[1].x) < 1e-9 && Math.abs(pos(t.c.pawns[3]).z - base.z - s[1].z) < 1e-9, 'rank 1');
  want(t.c, ['0.13.0', '3.-1.0']);
  frame(t.c, 0.05);
  const mid = pos(t.c.pawns[0]);
  assert.ok(mid.z < base.z + s[0].z - 1e-6 && mid.z > base.z, 'glides back toward the centre, not a snap');
  await settle(t, 14);
  assert.ok(Math.abs(pos(t.c.pawns[0]).x - base.x - t.C.PAWN_LOCAL_CX) < 1e-9 && Math.abs(pos(t.c.pawns[0]).z - base.z) < 1e-9, 'alone again: centred');
});

test('2. a pawn shows only while its tile stands for that space (no tile, intro or menu: parked and not reported)', async () => {
  const t = make3d();
  matchWith(t);
  t.c.tiles[6] = undefined;
  want(t.c, ['0.6.0', '1.7.0']);
  await settle(t, 14);
  assert.equal(standing(t).at(-1), '010000', 'color 1 stands, color 0 has no tile');
  assert.equal(t.c.pawns[0].pawn, null, 'no pawn is spawned for a seat without a tile');
  t.c.intro = {};
  frame(t.c);
  assert.equal(standing(t).at(-1), '', 'intro: nothing stands');
  assert.equal(pos(t.c.pawns[1]).x, PARK);
  t.c.intro = null;
  t.c.spaceKeys[7] = 'other';
  frame(t.c);
  assert.equal(pos(t.c.pawns[1]).x, PARK, 'tile key no longer the one wanted for the space');
});

test('2. a knocked-out seat (space -1) is parked and not reported', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.3.0', '1.4.0']);
  await settle(t, 14);
  assert.equal(standing(t).at(-1), '110000');
  want(t.c, ['0.3.0', '1.-1.0']);
  frame(t.c);
  assert.equal(pos(t.c.pawns[1]).x, PARK);
  assert.equal(standing(t).at(-1), '100000');
});

test('2. a changed space glides (not a teleport) and lands exactly on the new spot; the first placement snaps', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['2.3.0']);
  await settle(t, 14);
  const a = { ...pos(t.c.pawns[2]) };
  want(t.c, ['2.4.0']);
  frame(t.c, 0.05);
  const mid = { ...pos(t.c.pawns[2]) };
  const goal = slotXform(t.camera.aspectRatio, 4);
  const goalZ = goal.z + t.C.PAWN_TOWARD_CAMERA_M;
  assert.ok(mid.z > a.z && mid.z < goalZ, 'partway between the two tiles');
  for (let i = 0; i < 10; i++) frame(t.c, 0.05);
  const end = pos(t.c.pawns[2]);
  assert.ok(Math.abs(end.z - goalZ) < 1e-9, 'arrives');
  assert.equal(standing(t).filter((s) => s !== '').length, 1, 'standing was reported once, no flicker during the glide');
});

test('2. facing: a pawn on a left-column tile faces away from the viewer, on a right-column tile toward it, and changes when it crosses columns', async () => {
  const { PAWN_YAW_TOWARD_DEG: toward, PAWN_YAW_AWAY_DEG: away } = make3d().C;
  assert.equal(toward, 90, 'toward the camera (+Z)');
  assert.equal(away, -90, 'away from the camera (-Z)');
  const yawDeg = (pc) => (pc.pawn.tf.worldRotation.angle * 180) / Math.PI;
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.4.0', '1.14.0']);
  await settle(t);
  assert.ok(Math.abs(yawDeg(t.c.pawns[0]) - away) < 1e-9, 'left column (slot 4, walked up): away');
  assert.ok(Math.abs(yawDeg(t.c.pawns[1]) - toward) < 1e-9, 'right column (slot 14, walked down): toward');
  want(t.c, ['0.14.0', '1.4.0']);
  await settle(t, 12);
  assert.ok(Math.abs(yawDeg(t.c.pawns[0]) - toward) < 1e-9, 'moved left to right: now toward');
  assert.ok(Math.abs(yawDeg(t.c.pawns[1]) - away) < 1e-9, 'moved right to left: now away');
});

// ================================================================ 3. bribing coin
test('3. coin lies under the pawn and the pawn is lifted 0.0352 m (0.02 x coin scale 1.76) only while bribing', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['3.9.1']);
  await settle(t, 8);
  const pc = t.c.pawns[3];
  assert.ok(t.spawns.some((s) => s.templateAsset.path === '@Templates/Pieces/PawnCoin.hstf'), 'the coin template is spawned');
  const coin = pc.coin.tf.worldPosition;
  assert.ok(Math.abs(coin.y - FLOOR_Y) < 1e-12, 'coin on the floor');
  assert.ok(Math.abs(pos(pc).y - (FLOOR_Y + 0.0352)) < 1e-12, 'pawn lifted 0.02 x coin scale 1.76 = 0.0352');
  assert.ok(Math.abs(t.C.PAWN_LIFT_M - 0.0352) < 1e-12);
  assert.equal(t.spawns.find((s) => s.templateAsset.path.endsWith('PawnCoin.hstf')).scale.x, 1.76, 'coin spawned at PAWN_COIN_SCALE');
  assert.ok(Math.abs(coin.x - pos(pc).x) < 1e-12 && Math.abs(coin.z - pos(pc).z) < 1e-12, 'coin under the pawn');
  want(t.c, ['3.9.0']);
  frame(t.c);
  assert.equal(pc.coin.tf.worldPosition.x, PARK, 'coin parked once the seat completed a lap');
  assert.equal(pos(pc).y, FLOOR_Y, 'pawn back on the floor');
});

test('3. bribing with a missing coin template: logged once, the pawn stands at the floor, nothing throws', async () => {
  const t = make3d({ spawn: async (opts) => {
    if (opts.templateAsset.path.includes('PawnCoin')) throw new Error('no such template');
    const tf = { worldPosition: opts.position };
    return { valid: true, tf, getComponent: () => tf };
  } });
  matchWith(t);
  want(t.c, ['0.2.1', '1.2.1']);
  await settle(t, 10);
  assert.equal(t.logs.filter((l) => l.includes('coin failed')).length, 1);
  assert.equal(t.spawns.filter((s) => s.templateAsset.path.includes('PawnCoin')).length, 1, 'not retried');
  assert.equal(pos(t.c.pawns[0]).y, FLOOR_Y);
  assert.equal(standing(t).at(-1), '110000');
});

// ================================================================ 4. spawn failures and the 2D pawn
for (const [name, spawn] of [
  ['throws', async () => { throw new Error('template not found'); }],
  ['returns an invalid entity', async () => ({ valid: false, getComponent: () => null })],
]) {
  test(`4. spawn ${name}: logged once per pawn, never retried, no throw, nothing reported standing`, async () => {
    const t = make3d({ spawn });
    matchWith(t);
    want(t.c, ['0.2.0', '1.5.1']);
    await settle(t, 20);
    assert.equal(t.spawns.length, 2, 'one attempt per pawn, no coin attempt without a pawn, no retry');
    assert.equal(t.logs.filter((l) => l.includes('[DcPawn]') && l.includes('failed')).length, 2, 'each failure logged once');
    assert.deepEqual(standing(t), [], 'nothing ever stood');
    assert.equal(t.c.pawnErrorLogged, false);
  });
}

test('4. a throwing update is swallowed, logged once and everything parked', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.2.0']);
  await settle(t);
  t.c.slotTileUp = () => { throw new Error('boom'); };
  frame(t.c);
  frame(t.c);
  assert.equal(t.logs.filter((l) => l.includes('update failed')).length, 1);
  assert.equal(pos(t.c.pawns[0]).x, PARK);
  assert.equal(standing(t).at(-1), '');
});

test('4. 2D pawn stays fully visible for a seat unless its 3D pawn is reported standing (crossfade only for standing seats)', () => {
  const { h } = makeHud();
  h.viewModel.pieceOpacity = 0; // fully zoomed in: the 2D overlay of a standing piece is gone
  h.applyPawnOpacity();
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [1, 1, 1, 1], 'no 3D pawn reported: all 2D pawns visible at any zoom');
  h.onPawnsStanding({ standing: '010000' });
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [1, 0, 1, 1], 'only the seat with a standing 3D pawn fades');
  h.viewModel.pieceOpacity = 0.5;
  h.applyPawnOpacity();
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [1, 0.5, 1, 1], 'follows the piece crossfade');
  h.onPawnsStanding({ standing: '' }); // pawns parked (menu / failure)
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [1, 1, 1, 1]);
});

test('4. end to end: failed template for one color keeps that seat at opacity 1 while the other fades', async () => {
  const t = make3d({ spawn: async (opts) => {
    if (opts.templateAsset.path.endsWith('PlayerPawn0.hstf')) throw new Error('missing');
    const tf = { worldPosition: opts.position };
    return { valid: true, tf, getComponent: () => tf };
  } });
  const { h } = makeHud();
  matchWith(t);
  want(t.c, ['0.2.0', '1.2.0']);
  await settle(t, 6);
  for (const e of t.events) if (e.e === STANDING) h.onPawnsStanding(e.p);
  h.viewModel.pieceOpacity = 0;
  h.applyPawnOpacity();
  assert.equal(h.viewModel.pawnOp0, 1, 'failed pawn: 2D stays');
  assert.equal(h.viewModel.pawnOp1, 0, 'standing pawn: 2D crossfades away');
});

// ================================================================ 5. 2D sprites
test('5. 2D sprite per seat color and bribe state; falls back to the old pawn while the uploads are not registered', () => {
  const all = [];
  for (let c = 0; c < 6; c++) all.push(`pawn2d_${c}`, `pawn2d_${c}_bribe`);
  const reg = makeHud({ registered: all });
  assert.equal(reg.pawnSpriteKey(3, false), 'pawn2d_3');
  assert.equal(reg.pawnSpriteKey(3, true), 'pawn2d_3_bribe');
  assert.equal(reg.pawnTexture(1, false), 'tex:pawn2d_1');
  assert.equal(reg.pawnTexture(1, true), 'tex:pawn2d_1_bribe');
  const seats = [seat(0, 1), seat(1, 3)];
  reg.h.usePawns({ game: game('bribe', [0, 1]) }, viewWith(seats, { 0: 2, 1: 2 }));
  assert.equal(reg.h.viewModel.pawnTex1, 'tex:pawn2d_1_bribe', 'seat color 1 has no lap: coin sprite');
  assert.equal(reg.h.viewModel.pawnTex3, null, 'untouched until a state change (set at start by the component)');
  reg.h.usePawns({ game: game('bribe', [1, 1]) }, viewWith(seats, { 0: 2, 1: 2 }));
  assert.equal(reg.h.viewModel.pawnTex1, 'tex:pawn2d_1', 'lap done: plain sprite');
  const none = makeHud();
  assert.equal(none.pawnTexture(2, true), 'tex:pawn', 'nothing registered: the old single pawn, as today');
  assert.equal(none.pawnTexture(0, false), 'tex:pawn');
});

test('5. source pins: every pawn image binds the per-color texture, the map pawn keeps pawnImage, Opacity only on board pawns', () => {
  assert.equal((XAML.match(/Binding pawnImage\}/g) ?? []).length, 1, 'only the run-map pawn still binds pawnImage');
  for (let c = 0; c < 4; c++) {
    assert.equal((XAML.match(new RegExp(`Binding pawnTex${c}\\}`, 'g')) ?? []).length, 21, `color ${c}: 20 board slots and the waiting strip`);
    assert.equal((XAML.match(new RegExp(`Opacity="\\{Binding pawnOp${c}\\}"`, 'g')) ?? []).length, 20, `color ${c}: one fade per board slot`);
  }
  assert.ok(HUD.includes("const BUILD_STAMP = '2026-12-18-art-62';"));
  assert.ok(!/^(const|let|var)[^\n]*PlayerPawn/m.test(GC), 'pawn templates are created inside the guarded spawn, never at module load');
});

// ================================================================ 6. release
test('6. leaving the match (menu) parks every pawn and coin once and reports nothing standing; a new board starts clean', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.2.1', '1.3.0']);
  await settle(t, 8);
  assert.equal(standing(t).at(-1), '110000');
  const writes = [];
  const wrap = (e) => { const tf = e.tf; let p = tf.worldPosition; Object.defineProperty(tf, 'worldPosition', { get: () => p, set: (v) => { writes.push(v.x); p = v; } }); };
  wrap(t.c.pawns[0].pawn); wrap(t.c.pawns[0].coin); wrap(t.c.pawns[1].pawn);
  t.c.menuShowing = true;
  frame(t.c);
  frame(t.c);
  frame(t.c);
  assert.deepEqual(writes, [PARK, PARK, PARK], 'each parked once, not rewritten every frame');
  assert.equal(standing(t).at(-1), '');
  assert.equal(standing(t).length, 2);
  // back in a match: the pooled pawns are reused (no new spawn) and snap to their tile
  const spawned = t.spawns.length;
  t.c.menuShowing = false;
  t.c.onTileKeys({ keys: 'a' });
  matchWith(t); // the new board's tiles
  want(t.c, ['0.2.1', '1.3.0']);
  await settle(t, 3);
  assert.equal(t.spawns.length, spawned, 'pool reused');
  assert.equal(standing(t).at(-1), '110000');
});

// ================================================================ 7. added by the independent check
test('7. four seats on one tile, both columns: tile-local spots are exact, on the tile, clear of the creature (-1.7), ogre (to -0.246) and castle (-1.7) pads and short of the vat (1.79)', async () => {
  for (const slot of [13, 4]) {
    const t = make3d();
    matchWith(t);
    want(t.c, [0, 1, 2, 3].map((c) => `${c}.${slot}.0`));
    await settle(t);
    const base = slotXform(t.camera.aspectRatio, slot);
    const flipped = base.flipped;
    const local = [0, 1, 2, 3].map((c) => {
      const p = pos(t.c.pawns[c]);
      return { x: (flipped ? -1 : 1) * (p.x - base.x), z: p.z - base.z };
    });
    local.forEach((l, c) => {
      assert.ok(Math.abs(l.x - (-0.348 + 0.232 * c)) < 1e-9, `slot ${slot} color ${c}: tile-local x ${l.x}`);
      assert.ok(Math.abs(l.z - (c % 2 === 0 ? 0.208 : -0.208)) < 1e-9, 'even colors front row (+0.208), odd colors rear row (-0.208)');
      assert.ok(l.x - 0.236 > -1.2, 'clear of the creature pad');
      assert.ok(l.x + 0.236 < 1.79, 'short of the vat');
      assert.ok(l.x - 0.236 > -1.7 + 0.5, 'clear of the creature and castle pads');
      assert.ok(Math.abs(l.z) + 0.22 < 0.5, 'coin (half 0.22) at most a hair past the 1 m deep tile');
    });
    for (let c = 1; c < 4; c++) {
      assert.ok(Math.hypot(local[c].x - local[c - 1].x, local[c].z - local[c - 1].z) >= 0.464 - 1e-9, 'neighbouring coins (0.44 m) do not overlap');
    }
    assert.ok(local[2].x - local[0].x >= 0.44 && local[3].x - local[1].x >= 0.44, 'same-row coins do not overlap');
  }
});

test('7. a glide ends exactly on the goal in x and z, in the mirrored column too', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['3.4.0']);
  await settle(t);
  want(t.c, ['3.15.0']);
  for (let i = 0; i < 12; i++) frame(t.c, 0.05);
  const g = slotXform(t.camera.aspectRatio, 15);
  const p = pos(t.c.pawns[3]);
  assert.equal(p.x, g.x + t.C.PAWN_LOCAL_CX);
  assert.equal(p.z, g.z, 'lone pawn: middle row');
});

test('7. stale standing report: a new board (tile keys change) or a knockout parks the pawn and the HUD gets all-clear, so the 2D pawn is visible again', async () => {
  const t = make3d();
  const { h } = makeHud();
  matchWith(t);
  want(t.c, ['0.3.0', '2.8.0']);
  await settle(t);
  const feed = () => { for (const e of t.events.splice(0)) if (e.e === STANDING) h.onPawnsStanding(e.p); };
  feed();
  h.viewModel.pieceOpacity = 0;
  h.applyPawnOpacity();
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [0, 1, 0, 1]);
  want(t.c, ['0.3.0', '2.-1.0']); // seat 2 knocked out
  frame(t.c);
  feed();
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [0, 1, 1, 1], 'knocked out: 2D rule falls back to visible');
  for (let s = 0; s < 20; s++) t.c.spaceKeys[s] = 'new' + s; // a new board whose tiles are not up yet
  frame(t.c);
  feed();
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [1, 1, 1, 1], 'new board, tiles not standing: every 2D pawn visible');
  assert.equal(pos(t.c.pawns[0]).x, PARK);
});

test('7. seat colors 4 and 5 (only reachable beyond four players): HUD never throws and has no 2D stack for them; 3D is their only pawn', async () => {
  const { h, events } = makeHud();
  const seats = [seat(0, 4), seat(1, 5)];
  assert.doesNotThrow(() => h.usePawns({ game: game('bribe', [0, 0]) }, viewWith(seats, { 0: 2, 1: 3 })));
  assert.equal(events[0].p.pawns, '4.2.1,5.3.1');
  h.onPawnsStanding({ standing: '000011' });
  assert.deepEqual([0, 1, 2, 3].map((c) => h.viewModel['pawnOp' + c]), [1, 1, 1, 1], 'standing bits 4 and 5 do not touch the four opacities');
  for (let c = 4; c < 6; c++) assert.equal((XAML.match(new RegExp(`pawnTex${c}\\b`, 'g')) ?? []).length, 0, `no 2D binding for color ${c}`);
  const t = make3d({ spawn: async () => { throw new Error('missing'); } });
  matchWith(t);
  want(t.c, ['4.2.0']);
  await settle(t, 6);
  assert.deepEqual(standing(t), [], 'a failed 3D pawn for color 4 leaves that seat with no pawn at all (documented gap)');
});

// ================================================================ 8. occupancy ranking (pawnSpot / matchPawns pre-pass)
const goalOf = (t, c) => ({ x: t.c.pawns[c].goalX, z: t.c.pawns[c].goalZ });
const localOf = (t, c, slot) => {
  const b = slotXform(t.camera.aspectRatio, slot);
  const g = goalOf(t, c);
  return { x: (b.flipped ? -1 : 1) * (g.x - b.x), z: g.z - b.z };
};

test('8. the lowest color leaving retargets the others exactly once, with no oscillation frame to frame', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.13.0', '2.13.0', '4.13.0']);
  await settle(t, 14);
  want(t.c, ['0.-1.0', '2.13.0', '4.13.0']);
  const seen = [];
  for (let i = 0; i < 12; i++) { frame(t.c, 0.05); await flush(); seen.push(`${localOf(t, 2, 13).x.toFixed(9)},${localOf(t, 4, 13).x.toFixed(9)}`); }
  assert.equal(new Set(seen).size, 1, 'goals fixed from the first frame after the change');
  const s = [t.C.pawnSpot(2, 0), t.C.pawnSpot(2, 1)];
  assert.ok(Math.abs(localOf(t, 2, 13).x - s[0].x) < 1e-9 && Math.abs(localOf(t, 4, 13).x - s[1].x) < 1e-9, 'colors 2 and 4 are now ranks 0 and 1');
  assert.ok(Math.abs(pos(t.c.pawns[2]).x - (slotXform(t.camera.aspectRatio, 13).x + s[0].x)) < 1e-9, 'glide finished on the new spot');
});

test('8. a pawn mid-glide between tiles counts on its destination tile only', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.4.0', '2.3.0']);
  await settle(t, 14);
  want(t.c, ['0.4.0', '2.4.0']); // color 2 starts moving 3 -> 4
  frame(t.c, 0.05);
  const s = [t.C.pawnSpot(2, 0), t.C.pawnSpot(2, 1)];
  assert.ok(Math.abs(localOf(t, 0, 4).x - s[0].x) < 1e-9 && Math.abs(localOf(t, 0, 4).z - s[0].z) < 1e-9, 'color 0 already has its two-pawn spot at the first frame of the glide');
  assert.ok(Math.abs(localOf(t, 2, 4).x - s[1].x) < 1e-9, 'color 2 heads for rank 1 of 2 on the destination');
  want(t.c, ['0.4.0', '2.5.0']); // redirected mid-glide: tile 4 is alone again
  frame(t.c, 0.05);
  assert.ok(Math.abs(localOf(t, 0, 4).x - t.C.PAWN_LOCAL_CX) < 1e-9 && Math.abs(localOf(t, 0, 4).z) < 1e-9, 'a pawn that left mid-glide no longer counts on the old destination');
});

test('8. two pawns arriving on one tile in the same frame take ranks 0 and 1 at once; the third seat on that tile keeps rank by color', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['1.5.0', '3.6.0', '5.7.0']);
  await settle(t, 14);
  want(t.c, ['1.13.0', '3.13.0', '5.7.0']);
  frame(t.c, 0.05);
  const s = [t.C.pawnSpot(2, 0), t.C.pawnSpot(2, 1)];
  const a = localOf(t, 1, 13);
  const b = localOf(t, 3, 13);
  assert.ok(Math.abs(a.x - s[0].x) < 1e-9 && Math.abs(a.z - s[0].z) < 1e-9, 'lower color rank 0');
  assert.ok(Math.abs(b.x - s[1].x) < 1e-9 && Math.abs(b.z - s[1].z) < 1e-9, 'higher color rank 1');
  assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= 0.464, 'distinct spots');
});

test('2. facing: yaw maths turns the model forward (-X) to +Z for toward and -Z for away, and is set in world space (not tile-relative)', () => {
  // Rotation of (-1,0,0) about +Y by theta (right-handed): x' = x cos + z sin, z' = -x sin + z cos.
  const turn = (deg) => { const r = (deg * Math.PI) / 180; return { x: -Math.cos(r), z: Math.sin(r) }; };
  const { PAWN_YAW_TOWARD_DEG: toward, PAWN_YAW_AWAY_DEG: away } = make3d().C;
  assert.ok(turn(toward).z > 0.999 && Math.abs(turn(toward).x) < 1e-9, 'toward: +Z, the camera side');
  assert.ok(turn(away).z < -0.999 && Math.abs(turn(away).x) < 1e-9, 'away: -Z');
  const m = GC.slice(GC.indexOf('private matchPawns'));
  const body = m.slice(0, m.indexOf('private parkAllPawns'));
  assert.ok(/ptf\.worldRotation\s*=/.test(body) && !/localRotation/.test(body), 'pawn yaw is written as a world rotation, so the flipped tile 180 degree turn cannot add to it');
});

test('2. facing: a pawn parked (menu) and placed again, and a pooled pawn reused on the other column, gets its facing rewritten', async () => {
  const { PAWN_YAW_TOWARD_DEG: toward, PAWN_YAW_AWAY_DEG: away } = make3d().C;
  const yawDeg = (pc) => (pc.pawn.tf.worldRotation.angle * 180) / Math.PI;
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.4.0']);
  await settle(t);
  assert.ok(Math.abs(yawDeg(t.c.pawns[0]) - away) < 1e-9, 'first placement on a left tile: away');
  t.c.menuShowing = true;
  frame(t.c);
  t.c.pawns[0].pawn.tf.worldRotation = null; // whatever the pool left on it
  t.c.menuShowing = false;
  want(t.c, ['0.14.0']);
  await settle(t, 4);
  assert.ok(Math.abs(yawDeg(t.c.pawns[0]) - toward) < 1e-9, 'reused after parking on a right tile: toward');
  t.c.menuShowing = true;
  frame(t.c);
  t.c.menuShowing = false;
  want(t.c, ['0.4.0']);
  await settle(t, 4);
  assert.ok(Math.abs(yawDeg(t.c.pawns[0]) - away) < 1e-9, 'reused after parking on a left tile: away');
});

test('2. facing: seats sharing one left tile all face away; the coin gets no rotation write', async () => {
  const { PAWN_YAW_AWAY_DEG: away } = make3d().C;
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.2.1', '1.2.0', '4.2.0']);
  await settle(t, 8);
  for (const c of [0, 1, 4]) assert.ok(Math.abs((t.c.pawns[c].pawn.tf.worldRotation.angle * 180) / Math.PI - away) < 1e-9, `color ${c} away`);
  assert.ok(t.c.pawns[0].coin.tf.worldRotation == null, 'coin keeps the spawn rotation');
});

// ================================================================ 9. exact centre and the entrance (start gate)
const gateLocal = (t, c) => {
  const g = gateXform(t.camera.aspectRatio, 0);
  const p = t.c.pawns[c];
  return { x: -(p.goalX - g.x), z: p.goalZ - g.z };
};

test('9. a solo pawn stands at the exact tile centre (tile-local 0, 0) in both columns, and the ogre/castle pads stay clear', async () => {
  assert.equal(make3d().C.PAWN_LOCAL_CX, 0);
  for (const slot of [13, 4]) {
    const t = make3d();
    matchWith(t);
    want(t.c, [`2.${slot}.0`]);
    await settle(t);
    const b = slotXform(t.camera.aspectRatio, slot);
    assert.equal(pos(t.c.pawns[2]).x, b.x, `slot ${slot}: x on the tile centre`);
    assert.equal(pos(t.c.pawns[2]).z, b.z, `slot ${slot}: z on the tile centre`);
  }
  // ogre: pad -0.95, scale 1.6, 0.88 m reach at scale 2 -> -0.95 + 0.88 x 0.8 = -0.246; the body (0.236) at 0 reaches -0.236
  assert.ok(-0.95 + 0.88 * (1.6 / 2) < -0.236, 'ogre reach is short of the pawn body at the centre');
});

test('9. match start: every unmoved seat has a 3D pawn at its own gate spot, facing away, and is reported standing', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.-2.0', '1.-2.0', '3.-2.0', '4.-2.0']);
  await settle(t, 14);
  assert.equal(standing(t).at(-1), '110110');
  const g = gateXform(t.camera.aspectRatio, 0);
  const spots = [0, 1, 3, 4].map((c) => pos(t.c.pawns[c]));
  assert.equal(new Set(spots.map((p) => `${p.x.toFixed(4)},${p.z.toFixed(4)}`)).size, 4, 'distinct gate spots');
  [0, 1, 3, 4].forEach((c, rank) => {
    const e = t.C.pawnSpot(4, rank);
    const l = gateLocal(t, c);
    assert.ok(Math.abs(l.x - e.x) < 1e-9 && Math.abs(l.z - e.z) < 1e-9, `color ${c}: rank ${rank} of 4 at the entrance`);
    assert.ok(Math.abs(pos(t.c.pawns[c]).z - g.z) <= 0.208 + 1e-9, 'around the entrance row');
    assert.ok(Math.abs((t.c.pawns[c].pawn.tf.worldRotation.angle * 180) / Math.PI - t.C.PAWN_YAW_AWAY_DEG) < 1e-9, 'facing away, up the left column');
  });
  // a lone unmoved seat stands exactly at the gate
  const u = make3d();
  matchWith(u);
  want(u.c, ['2.-2.0']);
  await settle(u, 6);
  assert.equal(pos(u.c.pawns[2]).x, gateXform(u.camera.aspectRatio, 0).x);
  assert.equal(pos(u.c.pawns[2]).z, gateXform(u.camera.aspectRatio, 0).z);
  // not before the board is shown: intro and menu park them, and so does a missing tile of space 0
  u.c.intro = {};
  frame(u.c);
  assert.equal(pos(u.c.pawns[2]).x, PARK);
  u.c.intro = null;
  frame(u.c);
  assert.notEqual(pos(u.c.pawns[2]).x, PARK, 'board shown: back at the gate');
  u.c.tiles[0] = undefined;
  frame(u.c);
  assert.equal(pos(u.c.pawns[2]).x, PARK, 'tile of space 0 not up: parked');
  assert.equal(standing(u).at(-1), '');
});

test('9. the first move glides from the gate to the tile (no snap), the others at the gate re-center', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.-2.0', '1.-2.0', '3.-2.0']);
  await settle(t, 14);
  const before = { ...pos(t.c.pawns[0]) };
  want(t.c, ['0.0.0', '1.-2.0', '3.-2.0']);
  frame(t.c, 0.05);
  const mid = pos(t.c.pawns[0]);
  const tile = slotXform(t.camera.aspectRatio, 0);
  const goalZ = tile.z + t.C.pawnSpot(1, 0).z;
  assert.ok(mid.z !== before.z && Math.abs(mid.z - before.z) < Math.abs(goalZ - before.z), 'partway, not teleported');
  assert.equal(t.c.pawns[0].glideT < 1, true);
  for (let i = 0; i < 10; i++) frame(t.c, 0.05);
  assert.ok(Math.abs(pos(t.c.pawns[0]).x - (tile.x - t.C.pawnSpot(1, 0).x)) < 1e-9 && Math.abs(pos(t.c.pawns[0]).z - goalZ) < 1e-9, 'arrives on its tile spot (left column: x mirrored)');
  for (const [c, rank] of [[1, 0], [3, 1]]) {
    const e = t.C.pawnSpot(2, rank);
    const l = gateLocal(t, c);
    assert.ok(Math.abs(l.x - e.x) < 1e-9 && Math.abs(l.z - e.z) < 1e-9, `color ${c} re-centred as rank ${rank} of 2`);
  }
  assert.equal(standing(t).at(-1), '110100', 'still all standing, no flicker');
  assert.equal(standing(t).filter((x) => x !== '').length, 1, 'reported once');
});

test('9. a knocked-out or absent seat has no gate pawn; the gate pawn of a seat that is knocked out before moving is parked', async () => {
  const t = make3d();
  matchWith(t);
  want(t.c, ['0.-2.0', '1.-1.0']); // seat colors 2..5 are not in the match
  await settle(t, 6);
  assert.equal(standing(t).at(-1), '100000');
  assert.equal(t.c.pawns[1]?.pawn ?? null, null, 'knocked-out seat: nothing spawned');
  assert.equal(t.c.pawns[2]?.pawn ?? null, null, 'absent seat: nothing spawned');
  assert.ok(Math.abs(gateLocal(t, 0).x) < 1e-9 && Math.abs(gateLocal(t, 0).z) < 1e-9, 'the one gate pawn is alone: exactly centred');
  want(t.c, ['0.-1.0']);
  frame(t.c);
  assert.equal(pos(t.c.pawns[0]).x, PARK);
  assert.equal(standing(t).at(-1), '');
  t.c.menuShowing = true;
  want(t.c, ['0.-2.0']);
  frame(t.c);
  assert.equal(pos(t.c.pawns[0]).x, PARK, 'menu: parked');
});

test('9. HUD: an unmoved seat sends space -2 (a knocked-out one -1); its 2D start-gate sprite hides only while its 3D pawn stands and the crossfade is nearly done', () => {
  const { h, events } = makeHud();
  const seats = [seat(0, 0), seat(1, 1), seat(2, 2, true)];
  h.usePawns({ game: game('main', [0, 0, 0]) }, viewWith(seats, { 0: 3 }));
  assert.equal(events[0].p.pawns, '0.3.0,1.-2.0,2.-1.0');
  assert.deepEqual(h.gateWait, [false, true, false, false]);
  const vm = h.viewModel;
  vm.pieceOpacity = 0;
  h.applyPawnOpacity();
  assert.equal(vm.wt1, true, 'no 3D pawn reported: the 2D sprite stays');
  h.onPawnsStanding({ standing: '110000' });
  assert.equal(vm.wt1, false, 'zoomed in with its 3D pawn standing: 2D sprite hidden');
  vm.pieceOpacity = 1;
  h.applyPawnOpacity();
  assert.equal(vm.wt1, true, 'overview: the sprite shows again');
  vm.pieceOpacity = 0;
  h.applyPawnOpacity();
  h.usePawns({ game: game('main', [0, 0, 0]) }, viewWith(seats, { 0: 3, 1: 0 }));
  assert.deepEqual(h.gateWait, [false, false, false, false]);
  assert.equal(vm.wt0, true, 'a seat that is not waiting is untouched here (pushView owns it)');
});

test('9. source pins: the gate sits one row below the tile of space 0, wired through the existing standing event', () => {
  assert.ok(/function gateSlotTransform\(aspect: number, slot0: number\)/.test(GC) && /ROW0_Y \+ \(cell\.row \+ 1\) \* ROW_PITCH/.test(GC));
  assert.ok(GC.includes('const PAWN_GATE_SPACE: number = -2;'));
  assert.equal((XAML.match(/Opacity=/g) ?? []).length, 182, 'no Opacity attribute added to the XAML');
});

test('9. on a tile with an ogre a group stays clear of it (centres from -0.005), on a plain tile it is centred on 0', async () => {
  const t = make3d();
  matchWith(t);
  t.c.pieceKind = []; t.c.pieceKind[13] = 1; // space 13 (slot 13 on the 20 board) holds an ogre
  want(t.c, ['0.13.0', '1.13.0', '0.-1.0'].slice(0, 2).concat(['2.14.0', '3.14.0']));
  await settle(t, 14);
  const base13 = slotXform(t.camera.aspectRatio, 13);
  const base14 = slotXform(t.camera.aspectRatio, 14);
  const a = pos(t.c.pawns[0]).x - base13.x;
  const b = pos(t.c.pawns[1]).x - base13.x;
  assert.ok(Math.abs(a - -0.005) < 1e-9 && Math.abs(b - 0.227) < 1e-9, 'ogre tile: pair pushed right of the ogre');
  const c2 = pos(t.c.pawns[2]).x - base14.x;
  const c3 = pos(t.c.pawns[3]).x - base14.x;
  assert.ok(Math.abs(c2 + c3) < 1e-9 && Math.abs(c3 - c2 - 0.232) < 1e-9, 'plain tile: pair centred on 0');
});

// ================================================================ 10. verifier additions: real geometry sign, group clearances, ogre arriving
test('10. REAL geometry: the gate is one row on the camera side (+Z, down the screen) of slot 0, and slot 1 is on the far side', () => {
  const CAM = read('scripts/Board/BoardCamera.ts');
  const layout = between(CAM, 'function hudLayout', '/** Screen fractions');
  const ray = between(CAM, 'function rayToTable', '/**\n * Camera for (aspect, s, tx, ty)');
  const num = (n) => Number(new RegExp(`const ${n}\\s*=\\s*([0-9.]+)`).exec(GC)[1]);
  const consts = ['BOARD_X', 'BOARD_Y', 'CARD_X_LEFT', 'CARD_W', 'CARD_H', 'ROW0_Y', 'ROW_PITCH'].map(num);
  const slotCellSrc = between(HUD, 'export function slotCell', '/** Overview pose').replace(/^export /, '');
  const src = `const REF_W = 1080, REF_H = 2340, SLOT_ROWS = 10;
    const [BOARD_X, BOARD_Y, CARD_X_LEFT, CARD_W, CARD_H, ROW0_Y, ROW_PITCH] = K;
    ${stripTypeScriptTypes(layout)}
    ${stripTypeScriptTypes(ray)}
    ${stripTypeScriptTypes(slotCellSrc)}
    // a camera on the +Z side looking toward -Z, as cameraFor builds it (cam = [0, d sin p, tz + d cos p])
    const hudPxToTable = (a, x, y) => rayToTable([0, 12 * Math.sin(1.2), 3 + 12 * Math.cos(1.2)], 1.2, Math.tan(0.4), a, x, y);
    ${stripTypeScriptTypes(between(GC, 'function tileSlotTransform', 'interface SlotSlab').replace(/^\/\*\*[^]*?\*\/\n(?=function gate)/m, ''))}
    return {tileSlotTransform, gateSlotTransform};`;
  const f = new Function('K', src)(consts);
  for (const aspect of [0.46, 0.56]) {
    const s0 = f.tileSlotTransform(aspect, 0);
    const s1 = f.tileSlotTransform(aspect, 1);
    const g = f.gateSlotTransform(aspect, 0);
    assert.ok(s1.z < s0.z, 'slot 1 is further from the camera (smaller z) than slot 0: the left column runs up/away');
    assert.ok(g.z > s0.z, 'the gate is nearer the camera (larger z) than slot 0');
    assert.ok(Math.abs((g.z - s0.z) / (s0.z - s1.z) - 1) < 0.25, 'about one row away (perspective makes nearer rows a little deeper)');
    assert.ok(g.x < 0 && s0.x < 0 && g.flipped === true, 'same (left) column, flipped');
  }
});

test('10. pawnSpot groups of 2..6 are distinct and clear of the ogre (-0.246), castle edge (-1.295) and vat (1.79) on ogre and plain tiles', () => {
  const C = make3d().C;
  for (const ogre of [true, false]) {
    for (let n = 2; n <= 6; n++) {
      const spots = Array.from({ length: n }, (_, r) => C.pawnSpot(n, r, ogre));
      assert.equal(new Set(spots.map((p) => `${p.x.toFixed(4)},${p.z}`)).size, n, `n=${n} ogre=${ogre}: distinct`);
      const lo = Math.min(...spots.map((p) => p.x)) - 0.236;
      const hi = Math.max(...spots.map((p) => p.x)) + 0.236;
      assert.ok(lo >= (ogre ? -0.246 : -1.295) - 1e-9, `n=${n} ogre=${ogre}: low body edge ${lo}`);
      assert.ok(hi < 1.79, `n=${n} ogre=${ogre}: high body edge ${hi}`);
    }
  }
});

test('10. a tile that gains an ogre while a pair stands on it re-targets them with a glide (no snap)', async () => {
  const t = make3d();
  matchWith(t);
  t.c.pieceKind = [];
  want(t.c, ['0.13.0', '1.13.0']);
  await settle(t, 14);
  const base = slotXform(t.camera.aspectRatio, 13);
  assert.ok(Math.abs(pos(t.c.pawns[0]).x - base.x + 0.116) < 1e-9, 'plain tile: pair centred on 0');
  t.c.pieceKind[13] = 1;
  frame(t.c, 0.05);
  assert.ok(t.c.pawns[0].glideT < 1, 'glide started');
  const mid = pos(t.c.pawns[0]).x - base.x;
  assert.ok(mid > -0.116 && mid < -0.005, 'partway between the two spots');
  for (let i = 0; i < 10; i++) frame(t.c, 0.05);
  assert.ok(Math.abs(pos(t.c.pawns[0]).x - base.x - -0.005) < 1e-9 && Math.abs(pos(t.c.pawns[1]).x - base.x - 0.227) < 1e-9, 'settled clear of the ogre');
});
