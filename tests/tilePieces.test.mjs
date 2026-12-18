import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { creatureHomeKeys } from './menuProfiles.mjs';
import { GAME_DATA } from '../scripts/core/data.ts';

// Tile pieces (commits 561d69f, 8cb3872, 8f65a06): a 3D ogre or castle stands on a tile whose owner bought one.
// HUD -> 3D DcTilePiecesEvent ('-' | 'o<c>' | 'c<c>' per space), 3D -> HUD DcPiecesStandingEvent ('1'/'0' per space).
// DcGameComponent.ts and DcHud.ts import the Horizon SDK, so the real source text of the piece code is lifted (as matchCreature.test.mjs does) and run on stubs.
// Lifted verbatim: the piece constants, fields and methods of DcGameComponent (onTilePieces .. reportPieces, onTileKeys), the real slotToSpace of DcHud,
// and from DcHud pushView, useTilePieces, useTileKeys and onPiecesStanding.
// Not drivable here: the real Studio spawn, transforms and event bus (all stubs); the real tile sync (tiles are set by hand); the match-start reset in
// DcHud.startMatch (pinned by source text only); the real Castle.hstf asset (the shipped CASTLE_TEMPLATE is a TemplateAsset path; a second harness variant swaps it for null to test the no-template path).
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const GC = read('scripts/DcGameComponent.ts');
const HUD = read('scripts/DcHud.ts');
const between = (src, from, to) => {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `section ${from} .. ${to}`);
  return src.slice(a, b);
};
const near = (x, y, e = 1e-9) => assert.ok(Math.abs(x - y) < e, `${x} vs ${y}`);
const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
const unclass = (s) => stripTypeScriptTypes(`class X {\n${s}\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '');

// ---------------------------------------------------------------- lifted source
const CONST_SRC = between(GC, 'const SKELETON_SPREAD_M', '// Intro camera tuning');
const FIELDS_SRC = (() => {
  const a = GC.indexOf('  private pieceKind: number[]');
  const end = GC.indexOf('private piecesOut = false;', a);
  return GC.slice(a, GC.indexOf('\n', end));
})();
const METHODS_SRC = between(GC, '  @subscribe(DcTilePiecesEvent', '  private requestTileSync()');
const TILEKEYS_SRC = between(GC, '  @subscribe(DcTileKeysEvent', '  @subscribe(DcTileOwnersEvent');
const SLOT_TO_SPACE_SRC = between(HUD, 'function boardRows', '/** Column and row of an XAML slot').replace(/^export /gm, '');
const PUSHVIEW_SRC = (() => {
  const a = HUD.indexOf('function pushView(');
  const b = HUD.indexOf('\n}\n', a);
  return HUD.slice(a, b + 3);
})();
const HUD_METHODS_SRC = between(HUD, '  /** Tells the 3D tiles (DcGameComponent) which template each space wants', '  /** Tells the 3D tiles (DcGameComponent) each space\'s owner')
  + between(HUD, '  /** Tells the 3D tiles which space wants an ogre or castle piece', '  /** Hides the HUD and shows the menu');

const SLOT_COUNT = 20;
const PARK = 5000;
class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
class TemplateAsset { constructor(path) { this.path = path; } }
class TransformComponent {}
// Left column (slots 0..9) is flipped, like the real tileSlotTransform; x/z depend on the aspect so an aspect change is observable.
const slotXform = (aspect, slot) => ({ x: (slot < 10 ? -2.5 : 2.5) * aspect, z: (slot % 10) * 1.1 + aspect, flipped: slot < 10 });
const PIECES_STANDING = 'DcPiecesStandingEvent';

// ---------------------------------------------------------------- 3D harness
function make3d({ spawn, noCastleTemplate = false } = {}) {
  const events = [];
  const spawns = [];
  const logs = [];
  const camera = { aspectRatio: 0.46 };
  let constText = CONST_SRC;
  if (noCastleTemplate) {
    const marker = "const CASTLE_TEMPLATE: TemplateAsset | null = new TemplateAsset('@Templates/Pieces/Castle.hstf');";
    assert.ok(constText.includes(marker), 'CASTLE_TEMPLATE is the Castle.hstf asset in the shipped source');
    constText = constText.replace(marker, 'const CASTLE_TEMPLATE: TemplateAsset | null = null;');
  }
  const consts = stripTypeScriptTypes(constText);
  const src = `class H {
    ${unclass(FIELDS_SRC)}
    menuShowing = true; intro = null; boardLen = 20; tiles = []; spaceKeys = []; keysSig = ''; syncRequests = 0;
    requestTileSync() { this.syncRequests++; }
    ${unclass(stripDecorators(METHODS_SRC))}
    ${unclass(stripDecorators(TILEKEYS_SRC))}
  }
  return H;`;
  const PIECE_NAMES = ['PIECE_LOCAL_X', 'PIECE_LOCAL_X_OGRE', 'PIECE_LOCAL_X_CASTLE', 'PIECE_LOCAL_Z', 'PIECE_TOWARD_CAMERA_M', 'PIECE_TOWARD_CAMERA_M_OGRE', 'PIECE_YAW_DEG', 'PIECE_YAW_DEG_OGRE', 'PIECE_SCALE_OGRE', 'PIECE_SCALE_CASTLE', 'PIECE_OGRE_POOL_MAX', 'PIECE_CASTLE_POOL_MAX', 'PIECE_OGRE_TEMPLATE', 'CASTLE_TEMPLATE', 'MENU_CREATURE_LOCAL_X', 'MENU_FLOOR_Y'];
  const names = ['Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'TransformComponent', 'NetworkMode', 'PARK_X', 'TILE_Y', 'SLOT_COUNT', 'CameraService',
    'tileSlotTransform', 'TILE_BOARD_MOCK', 'REAL_TILES_ENABLED', 'TEMPLATES', 'MENU_TILE_KEYS_UNUSED', 'console', 'EventService', 'DcPiecesStandingEvent', 'DcIntroDoneEvent', 'MinotaurShapeAnimator', 'resetMenuZoom', 'stepMenuZoom', 'MENU_ZOOM_MIN', 'SLOT_ROWS'];
  const factoryFn = new Function(...names, 'creatureHomeKeys', `${consts}\n${stripTypeScriptTypes(SLOT_TO_SPACE_SRC)}\n${src.replace('return H;', '')}\nreturn {H, C: {${PIECE_NAMES.join(',')}}};`);
  const factory = (...a) => factoryFn(...a, creatureHomeKeys); // the REAL creatureHomeKeys of DcMenu.ts
  const world = {
    spawnTemplate: async (opts) => {
      spawns.push(opts);
      if (spawn) return spawn(opts, spawns.length);
      const tf = { worldPosition: opts.position, worldRotation: opts.rotation };
      return { valid: true, tf, getComponent: (k) => (k === TransformComponent ? tf : null) };
    },
  };
  const { H, C } = factory(Vec3, Quaternion, TemplateAsset, { get: () => ({ isServerContext: () => false }) }, { get: () => world }, TransformComponent, { LocalOnly: 'LocalOnly' },
    PARK, 0, SLOT_COUNT, { get: () => camera }, slotXform, true, true, {}, null, { log: (m) => logs.push(m) },
    { sendLocally: (e, p) => events.push({ e, p }) }, PIECES_STANDING, 'DcIntroDoneEvent', class {}, () => {}, () => 1, 0.5, 10);
  return { c: new H(), C, events, spawns, logs, camera };
}

const tileAt = (c, slot, key) => {
  c.spaceKeys[slot] = key;
  c.tiles[slot] = { key, entity: { valid: true } };
};
const pieces = (c, tokens) => c.onTilePieces({ pieces: tokens.join(',') });
const board = (n = 20, over = {}) => { const a = new Array(n).fill('-'); for (const [k, v] of Object.entries(over)) a[Number(k)] = v; return a; };
const frame = (c) => c.onUpdatePieces();
const flush = () => new Promise((r) => setImmediate(r));
const standingEvents = (t) => t.events.filter((x) => x.e === PIECES_STANDING).map((x) => x.p.standing);
const parkedAt = (e) => e.tf.worldPosition.x === PARK;
/** Match running, every slot has a 3D tile (slot == space on the 20 board), no intro. */
const matchWith = (t, keyOf = (s) => 'k' + s) => {
  t.c.menuShowing = false;
  for (let s = 0; s < 20; s++) tileAt(t.c, s, keyOf(s));
};
/** Drives frames until the spawn queue is drained (each frame starts at most one spawn per key). */
const settle = async (t, frames = 14) => { for (let i = 0; i < frames; i++) { frame(t.c); await flush(); } };

// ---------------------------------------------------------------- HUD harness
function makeHud() {
  const events = [];
  const renders = [];
  const colorIndex = (hex) => GAME_DATA.playerColors.indexOf(hex);
  const src = `class HudStub {
    sentTileKeys = ''; sentTileOwners = 'x'; sentTilePieces = ''; piecesStanding = []; match = {}; renders = 0;
    render() { this.renders++; }
    ${unclass(stripDecorators(HUD_METHODS_SRC))}
  }
  return HudStub;`;
  const factory = new Function('EventService', 'DcTileKeysEvent', 'DcTilePiecesEvent', 'tileTemplateKey', 'bossTileKeyForName', 'colorIndex', 'DcPiecesStandingPayload', src);
  const H = factory({ sendLocally: (e, p) => events.push({ e, p }) }, 'keys', 'pieces', (n) => n, (n) => n, colorIndex, null);
  return { h: new H(), events, renders, colorIndex };
}
const sp = (name, o = {}) => ({ name, isBossChamber: false, ogres: 0, hasCastle: false, ownerColor: null, ...o });
const COL = GAME_DATA.playerColors;

// pushView is lifted whole; every helper it calls other than the real slot mapping is a permissive stub (the ogre/castle flags only need slotToSpace).
function runPushView(view, standing) {
  const permissive = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : permissive), apply: () => permissive });
  const scope = new Proxy({}, { has: (_t, k) => typeof k === 'string' && !(k in globalThis) && !['vm', 'view', 'standing', 'boardLen'].includes(k), get: (_t, k) => (k === Symbol.unscopables ? undefined : permissive) });
  const code = `const SLOT_ROWS = 10; const ROW_PITCH = 1;\n${stripTypeScriptTypes(SLOT_TO_SPACE_SRC)}\n${stripTypeScriptTypes(PUSHVIEW_SRC.replace(/^function pushView/, 'function pushViewLifted'))}\nreturn pushViewLifted;`;
  const factory = new Function('__scope', `with (__scope) { ${code} }`);
  const push = factory(scope);
  const vm = {};
  push(vm, view, standing);
  return vm;
}
const viewOf = (spaces) => ({ spaces, seats: [], waitingSeats: [], header: { roundText: '', turnText: '', phaseText: '', promptText: '' } });

// ================================================================ 1. HUD payload
test('1. useTilePieces: o<c> / c<c> / - tokens, owner color index, board order, one token per space', () => {
  const { h, events } = makeHud();
  const spaces = Array.from({ length: 20 }, (_, i) => sp('S' + i));
  spaces[3] = sp('S3', { ogres: 2, ownerColor: COL[2] });
  spaces[11] = sp('S11', { hasCastle: true, ownerColor: COL[1] });
  const view = { spaces };
  h.useTilePieces(view);
  assert.equal(events.length, 1);
  assert.equal(events[0].e, 'pieces');
  const p = events[0].p.pieces;
  const tokens = p.split(',');
  assert.equal(tokens.length, 20, 'one token per board space');
  assert.deepEqual(tokens.map((t, i) => [i, t]).filter(([, t]) => t !== '-'), [[3, 'o2'], [11, 'c1']]);
  assert.equal(tokens[0], '-');
  assert.equal(tokens[19], '-');
  // an unowned piece (owner unknown) carries -1; an ogre wins over a castle on the same space (a tile never holds both)
  spaces[5] = sp('S5', { ogres: 1, hasCastle: true, ownerColor: null });
  h.useTilePieces({ spaces });
  assert.equal(events[1].p.pieces.split(',')[5], 'o-1');
});

test('1. useTilePieces: shorter boards give one token per space', () => {
  const { h, events } = makeHud();
  h.useTilePieces({ spaces: Array.from({ length: 12 }, (_, i) => sp('S' + i, i === 7 ? { hasCastle: true, ownerColor: COL[0] } : {})) });
  assert.equal(events[0].p.pieces.split(',').length, 12);
  assert.equal(events[0].p.pieces.split(',')[7], 'c0');
});

test('1. useTilePieces: re-sent only on change; a new board (useTileKeys with new keys) resets so the same pieces go out again', () => {
  const { h, events } = makeHud();
  const spaces = Array.from({ length: 20 }, (_, i) => sp('S' + i));
  spaces[4] = sp('S4', { ogres: 1, ownerColor: COL[0] });
  h.useTileKeys({ spaces }); // sends keys, resets pieces
  h.useTilePieces({ spaces });
  h.useTilePieces({ spaces });
  h.useTilePieces({ spaces });
  const sent = () => events.filter((e) => e.e === 'pieces');
  assert.equal(sent().length, 1, 'identical state is not re-sent');
  const spaces2 = spaces.map((s) => ({ ...s }));
  spaces2[9] = sp('S9', { hasCastle: true, ownerColor: COL[3] });
  h.useTilePieces({ spaces: spaces2 });
  assert.equal(sent().length, 2, 'a change is sent');
  assert.equal(sent()[1].p.pieces.split(',')[9], 'c3');
  // new board: different keys -> reset; the identical piece string is sent again
  h.piecesStanding = [true, false];
  const next = Array.from({ length: 20 }, (_, i) => sp('T' + i));
  next[9] = spaces2[9];
  h.useTileKeys({ spaces: next });
  assert.deepEqual(h.piecesStanding, [], 'the standing report of the old board is dropped');
  assert.equal(h.sentTilePieces, '');
  h.useTilePieces({ spaces: next });
  assert.equal(sent().length, 3);
  h.useTileKeys({ spaces: next }); // same keys again: not a new board, no reset
  h.piecesStanding = [true];
  h.useTilePieces({ spaces: next });
  assert.equal(sent().length, 3);
  assert.deepEqual(h.piecesStanding, [true], 'unchanged keys do not reset the standing report');
});

test('1. source pins: a new match resets sentTilePieces and piecesStanding next to sentTileOwners; render sends pieces before pushView and passes piecesStanding', () => {
  assert.match(HUD, /this\.sentTileOwners = '';\s*this\.sentTileKeys = ''; [^\n]*\n\s*this\.sentTilePieces = '';\s*this\.piecesStanding = \[\];/);
  assert.match(HUD, /this\.useTileOwners\(view\);\s*this\.useTilePieces\(view\);\s*pushView\(vm, view, this\.piecesStanding\);/);
});

// ================================================================ 2. HUD flags
// main (2026-12-18, Studio): pushView no longer hides a 2D sprite from the standing report; the flags follow the 2D rule and vm.pieceOpacity (a zoom crossfade) hides the sprite.
test('2. pushView flags: ogre/castle flags follow the 2D rule whatever the standing report says', () => {
  const spaces = Array.from({ length: 20 }, (_, i) => sp('S' + i));
  spaces[3] = sp('S3', { ogres: 1, ownerColor: COL[0] });
  spaces[4] = sp('S4', { hasCastle: true, ownerColor: COL[1] });
  spaces[12] = sp('S12', { ogres: 3, ownerColor: COL[2] });
  spaces[13] = sp('S13', { hasCastle: true, ownerColor: COL[3] });
  const view = viewOf(spaces);
  const base = runPushView(view, []);
  for (let s = 0; s < 20; s++) {
    assert.equal(base[`s${s}Ogre`], spaces[s].ogres > 0, `ogre flag ${s}`);
    assert.equal(base[`s${s}Castle`], spaces[s].hasCastle, `castle flag ${s}`);
  }
  const standing = new Array(20).fill(false);
  standing[3] = true;
  standing[13] = true;
  for (const rep of [standing, new Array(20).fill(true), standing.map((_, i) => i === 7)]) {
    const v = runPushView(view, rep);
    for (let s = 0; s < 20; s++) { assert.equal(v[`s${s}Ogre`], base[`s${s}Ogre`], `ogre ${s}`); assert.equal(v[`s${s}Castle`], base[`s${s}Castle`], `castle ${s}`); }
  }
});

test('2. pushView flags: a short or stale standing report changes no flag', () => {
  const spaces = Array.from({ length: 20 }, (_, i) => sp('S' + i, i === 15 ? { ogres: 1, ownerColor: COL[0] } : i === 2 ? { hasCastle: true, ownerColor: COL[1] } : {}));
  const view = viewOf(spaces);
  const short = runPushView(view, [false, false, true]);
  assert.equal(short.s15Ogre, true);
  assert.equal(short.s2Castle, true, 'a standing 1 no longer hides the castle flag');
  const stale = runPushView(view, new Array(12).fill(false).map((_, i) => i === 5));
  assert.equal(stale.s15Ogre, true);
  assert.equal(stale.s2Castle, true);
});

test('2. pushView flags on a 12-space board: the slot -> space mapping still places the flags', () => {
  const spaces = Array.from({ length: 12 }, (_, i) => sp('S' + i));
  spaces[0] = sp('S0', { ogres: 1, ownerColor: COL[0] });
  spaces[8] = sp('S8', { hasCastle: true, ownerColor: COL[0] });
  const view = viewOf(spaces);
  // 12 spaces -> 6 rows: left column space k is slot 4 + k, right column space 6 + m is slot 10 + m
  for (const rep of [[], new Array(12).fill(false).map((_, i) => i === 0 || i === 8)]) {
    const v = runPushView(view, rep);
    assert.equal(v.s4Ogre, true);
    assert.equal(v.s12Castle, true);
    assert.equal(v.s5Ogre, false);
  }
});

test('2. pieceOpacity hides the 2D piece: computed from the zoom tilt, bound by all 40 piece Images, pushView never reads standing', () => {
  assert.match(HUD, /const pieceOp = Math\.round\(\(1 - tilt \* tilt \* \(3 - 2 \* tilt\)\) \* 50\) \/ 50;\s*if \(pieceOp !== vm\.pieceOpacity\) vm\.pieceOpacity = pieceOp;/);
  const pv = PUSHVIEW_SRC;
  assert.ok(!/standing\[/.test(pv), 'pushView body has no standing[...] suppression');
  const XAML = read('UI/DcHud.xaml');
  assert.equal([...XAML.matchAll(/Opacity="\{Binding pieceOpacity\}"/g)].length, 40);
  for (let s = 0; s < 20; s++) {
    for (const k of ['Ogre', 'Castle']) {
      assert.equal([...XAML.matchAll(new RegExp(`<Image [^>]*Source="\\{Binding ${k.toLowerCase()}Image\\}"[^>]*Opacity="\\{Binding pieceOpacity\\}"[^>]*Visibility="\\{Binding s${s}${k}, `, 'g'))].length, 1, `s${s}${k} Image binds pieceOpacity`);
    }
  }
});

test('2. onPiecesStanding: parses 1/0, re-renders only on a change and only while a match runs', () => {
  const { h } = makeHud();
  h.onPiecesStanding({ standing: '0100' });
  assert.deepEqual(h.piecesStanding, [false, true, false, false]);
  assert.equal(h.renders, 1);
  h.onPiecesStanding({ standing: '0100' });
  assert.equal(h.renders, 1, 'same report: no render');
  h.onPiecesStanding({ standing: '' });
  assert.deepEqual(h.piecesStanding, []);
  assert.equal(h.renders, 2);
  h.match = null;
  h.onPiecesStanding({ standing: '1' });
  assert.deepEqual(h.piecesStanding, [true]);
  assert.equal(h.renders, 2, 'no match: stored but not rendered');
});

// ================================================================ 3. 3D ogre
test('3. an o token on a slot whose tile is up: one ogre spawned, placed at the mirrored pad plus PIECE_TOWARD_CAMERA_M, scaled, reported standing; token removed parks it', async () => {
  const t = make3d();
  const t2 = make3d();
  matchWith(t2);
  pieces(t2.c, board(20, { 3: 'o1' }));
  await settle(t2, 3);
  assert.equal(t2.spawns.length, 1, 'one ogre spawned for one token');
  assert.equal(t2.spawns[0].templateAsset, t2.C.PIECE_OGRE_TEMPLATE);
  assert.equal(t2.spawns[0].templateAsset.path, '@Templates/Creatures/OgreShapes.hstf');
  assert.equal(t2.spawns[0].scale.x, t2.C.PIECE_SCALE_OGRE);
  assert.equal(t2.C.PIECE_SCALE_OGRE, 1.6);
  const e = t2.c.pieceSlots[3].entity;
  const a = t2.camera.aspectRatio;
  const p = slotXform(a, 3);
  assert.equal(p.flipped, true);
  // resident creature pad (independent maths, the formula matchCreature.test.mjs pins): flipped tile, yaw PI
  const creatureDx = t2.C.MENU_CREATURE_LOCAL_X * Math.cos(Math.PI);
  const pieceDx = e.tf.worldPosition.x - p.x;
  near(pieceDx, t2.C.PIECE_LOCAL_X_OGRE * Math.cos(Math.PI), 1e-9);
  // main (2026-12-18): the ogre now stands on the creatures' side (same sign as the resident pad), just toward the centre from it; it was on the mirrored side before
  assert.ok(Math.sign(pieceDx) === Math.sign(creatureDx) && Math.abs(pieceDx) < Math.abs(creatureDx) && pieceDx !== 0, 'x offset has the resident creature pad sign, nearer the centre');
  near(e.tf.worldPosition.x, p.x + t2.C.PIECE_LOCAL_X_OGRE * Math.cos(Math.PI), 1e-9);
  near(e.tf.worldPosition.z, p.z + t2.C.PIECE_TOWARD_CAMERA_M_OGRE, 1e-9);
  assert.equal(t2.C.PIECE_TOWARD_CAMERA_M_OGRE, 0, 'the ogre is centred on the tile front-to-back (the castle keeps PIECE_TOWARD_CAMERA_M)');
  near(e.tf.worldPosition.y, 0 + t2.C.MENU_FLOOR_Y, 1e-9);
  assert.equal(t2.C.PIECE_TOWARD_CAMERA_M, 0.25);
  near(e.tf.worldRotation.angle, (t2.C.PIECE_YAW_DEG_OGRE * Math.PI) / 180);
  assert.equal(e.tf.worldRotation.axis, Vec3.up);
  assert.equal(standingEvents(t2).at(-1), '0001' + '0'.repeat(16));
  // right column (not flipped): the offset has the other sign and the same piece offset is not turned
  const t3 = make3d();
  matchWith(t3);
  pieces(t3.c, board(20, { 14: 'o0' }));
  await settle(t3, 3);
  const e3 = t3.c.pieceSlots[14].entity;
  const p3 = slotXform(t3.camera.aspectRatio, 14);
  assert.equal(p3.flipped, false);
  near(e3.tf.worldPosition.x - p3.x, t3.C.PIECE_LOCAL_X_OGRE, 1e-9);
  assert.ok(Math.sign(e3.tf.worldPosition.x - p3.x) === Math.sign(t3.C.MENU_CREATURE_LOCAL_X * 1), 'unflipped: same side as the creature pad');
  near(e3.tf.worldPosition.z, p3.z + t3.C.PIECE_TOWARD_CAMERA_M_OGRE, 1e-9);
  // the aspect changes: the piece is placed again for the new aspect, not respawned
  t3.camera.aspectRatio = 0.6;
  frame(t3.c);
  near(e3.tf.worldPosition.x, slotXform(0.6, 14).x + t3.C.PIECE_LOCAL_X_OGRE, 1e-9);
  assert.equal(t3.spawns.length, 1);
  // token removed: parked, report cleared
  pieces(t2.c, board(20));
  frame(t2.c);
  assert.ok(parkedAt(e), 'the ogre is parked again');
  assert.equal(t2.c.pieceSlots[3], undefined);
  assert.equal(standingEvents(t2).at(-1), '');
  assert.equal(t2.c.piecesOut, false);
});

test('3. a pooled ogre is reused: token moved to another slot parks and re-places the same entity, no second spawn', async () => {
  const t = make3d();
  matchWith(t);
  pieces(t.c, board(20, { 5: 'o0' }));
  await settle(t, 3);
  const first = t.c.pieceSlots[5].entity;
  pieces(t.c, board(20, { 6: 'o0' }));
  frame(t.c);
  assert.equal(t.spawns.length, 1);
  assert.equal(t.c.pieceSlots[6].entity, first);
  assert.equal(t.c.pieceSlots[5], undefined);
  assert.equal(standingEvents(t).at(-1), '0000001' + '0'.repeat(13));
});

test('3. no piece without its 3D tile: tile missing or showing another template, a token is wanted but nothing stands', async () => {
  const t = make3d();
  matchWith(t);
  t.c.tiles[4] = undefined; // tile not spawned yet
  tileAt(t.c, 5, 'k5');
  t.c.spaceKeys[5] = 'other'; // the tile on screen is not the one the space wants
  pieces(t.c, board(20, { 4: 'o0', 5: 'o0' }));
  await settle(t, 4);
  assert.equal(t.spawns.length, 0, 'nothing wanted, so nothing spawned');
  assert.deepEqual(standingEvents(t), []);
});

// ================================================================ 4. castle
test('4. castle token with the shipped CASTLE_TEMPLATE (Castle.hstf): one castle per wanted slot from the castle template, at the piece pad with PIECE_SCALE_CASTLE, reported standing', async () => {
  const t = make3d();
  assert.equal(t.C.CASTLE_TEMPLATE.path, '@Templates/Pieces/Castle.hstf', 'shipped: the castle template is the Castle.hstf asset');
  matchWith(t);
  pieces(t.c, board(20, { 2: 'c0', 12: 'c3' }));
  await settle(t, 8);
  assert.equal(t.spawns.length, 2, 'one pooled castle per wanted slot');
  assert.ok(t.spawns.every((s) => s.templateAsset === t.C.CASTLE_TEMPLATE), 'the same template whatever the owner color');
  assert.equal(t.spawns[0].scale.x, t.C.PIECE_SCALE_CASTLE);
  assert.equal(standingEvents(t).at(-1), [...'0'.repeat(20)].map((_, i) => (i === 2 || i === 12 ? '1' : '0')).join(''));
  near(t.c.pieceSlots[12].entity.tf.worldRotation.angle, (t.C.PIECE_YAW_DEG * Math.PI) / 180);
  // pad maths (independent): space 2 is a flipped (left column) tile, space 12 an unflipped one
  const a = t.camera.aspectRatio;
  const p2 = slotXform(a, 2), p12 = slotXform(a, 12);
  assert.equal(p2.flipped, true);
  assert.equal(p12.flipped, false);
  const e2 = t.c.pieceSlots[2].entity, e12 = t.c.pieceSlots[12].entity;
  near(e2.tf.worldPosition.x, p2.x + t.C.PIECE_LOCAL_X_CASTLE * Math.cos(Math.PI), 1e-9);
  near(e2.tf.worldPosition.z, p2.z + t.C.PIECE_TOWARD_CAMERA_M, 1e-9);
  near(e2.tf.worldPosition.y, 0 + t.C.MENU_FLOOR_Y, 1e-9);
  near(e12.tf.worldPosition.x, p12.x + t.C.PIECE_LOCAL_X_CASTLE, 1e-9);
  near(e12.tf.worldPosition.z, p12.z + t.C.PIECE_TOWARD_CAMERA_M, 1e-9);
});

test('4. castle token with the castle template set to null (variant): nothing spawned, nothing reported standing', async () => {
  const t = make3d({ noCastleTemplate: true });
  assert.equal(t.C.CASTLE_TEMPLATE, null);
  matchWith(t);
  pieces(t.c, board(20, { 2: 'c0', 12: 'c3' }));
  await settle(t, 6);
  assert.equal(t.spawns.length, 0);
  assert.deepEqual(standingEvents(t), []);
  assert.equal(t.c.piecesOut, false);
});

// ================================================================ 5. pool cap
test('5. more ogre tokens than PIECE_OGRE_POOL_MAX: at most the cap spawned, the extra spaces are not reported standing', async () => {
  const t = make3d();
  matchWith(t);
  const max = t.C.PIECE_OGRE_POOL_MAX;
  assert.equal(max, 8);
  const over = {};
  for (let s = 0; s < max + 3; s++) over[s] = 'o0';
  pieces(t.c, board(20, over));
  await settle(t, 40);
  assert.equal(t.spawns.length, max, 'spawning stops at the cap');
  const last = standingEvents(t).at(-1);
  assert.equal(last.length, 20);
  assert.equal([...last].filter((x) => x === '1').length, max);
  assert.equal(last, [...'0'.repeat(20)].map((_, i) => (i < max ? '1' : '0')).join(''), 'slots served in slot order, the rest keep their 2D sprite');
  // freeing one token lets the pooled ogre serve a waiting space without another spawn
  pieces(t.c, board(20, Object.fromEntries([...Array(max + 3).keys()].filter((s) => s !== 0).map((s) => [s, 'o0']))));
  await settle(t, 4);
  assert.equal(t.spawns.length, max);
  assert.equal([...standingEvents(t).at(-1)].filter((x) => x === '1').length, max);
});

// ================================================================ 6. spawn failure
for (const how of ['throw', 'invalid']) {
  test(`6. spawn failure (${how}): never retried on later frames, the space is not reported standing`, async () => {
    const spawn = how === 'throw' ? () => { throw new Error('no template'); } : () => ({ valid: false, getComponent: () => null });
    const t = make3d({ spawn });
    matchWith(t);
    pieces(t.c, board(20, { 3: 'o0', 4: 'o0' }));
    await settle(t, 30);
    assert.equal(t.spawns.length, 1, 'one attempt, then the key is disabled for good');
    assert.equal(t.c.pieceFailed[0], true);
    assert.equal(t.c.pieceCount[0], 0);
    assert.deepEqual(standingEvents(t), []);
    assert.equal(t.logs.filter((l) => l.startsWith('[DcPiece]')).length, 1, 'logged once');
    // a new board does not re-enable it either
    t.c.onTileKeys({ keys: 'a,b' });
    matchWith(t);
    pieces(t.c, board(20, { 3: 'o0' }));
    await settle(t, 10);
    assert.equal(t.spawns.length, 1);
  });
}

test('6. a castle failure does not disable the ogre key', async () => {
  const t = make3d({ spawn: (o, n) => { if (o.templateAsset.path === '@Templates/Pieces/Castle.hstf') throw new Error('x'); const tf = { worldPosition: o.position, worldRotation: o.rotation }; return { valid: true, tf, getComponent: (k) => (k === TransformComponent ? tf : null) }; } });
  matchWith(t);
  pieces(t.c, board(20, { 2: 'c0', 3: 'o0' }));
  await settle(t, 10);
  assert.equal(t.c.pieceFailed[1], true);
  assert.equal(t.c.pieceFailed[0], false);
  assert.equal(standingEvents(t).at(-1), '0001' + '0'.repeat(16));
});

// ================================================================ 7. menu / intro
test('7. menu showing: no piece placed, standing report empty; pieces out are parked once', async () => {
  const t = make3d();
  matchWith(t);
  pieces(t.c, board(20, { 3: 'o0', 9: 'o1' }));
  await settle(t, 6);
  const out = [t.c.pieceSlots[3].entity, t.c.pieceSlots[9].entity];
  assert.equal(standingEvents(t).at(-1), '0001000001' + '0'.repeat(10));
  t.c.menuShowing = true;
  const before = t.events.length;
  frame(t.c);
  assert.ok(out.every(parkedAt), 'both parked');
  assert.equal(standingEvents(t).at(-1), '', 'report cleared');
  assert.equal(t.events.length, before + 1, 'one event for the whole park');
  for (let i = 0; i < 5; i++) frame(t.c);
  assert.equal(t.events.length, before + 1, 'parked once, nothing more sent');
  assert.equal(t.spawns.length, 2);
  // back in a match the same tokens stand again from the pool, no spawn
  t.c.menuShowing = false;
  frame(t.c);
  assert.equal(t.spawns.length, 2);
  assert.equal(standingEvents(t).at(-1), '0001000001' + '0'.repeat(10));
});

test('7. a menu that never saw a piece sends nothing', () => {
  const t = make3d();
  for (let i = 0; i < 5; i++) frame(t.c);
  assert.deepEqual(t.events, []);
});

test('7. intro running: nothing placed or spawned, report empty; pieces out are parked when an intro starts', async () => {
  const t = make3d();
  matchWith(t);
  t.c.intro = { keysIn: true };
  pieces(t.c, board(20, { 3: 'o0' }));
  await settle(t, 5);
  assert.equal(t.spawns.length, 0, 'no spawn while an intro runs');
  assert.deepEqual(standingEvents(t), []);
  t.c.intro = null;
  await settle(t, 5);
  assert.equal(standingEvents(t).at(-1), '0001' + '0'.repeat(16));
  const e = t.c.pieceSlots[3].entity;
  t.c.intro = { keysIn: true }; // a new deal's intro
  frame(t.c);
  assert.ok(parkedAt(e), 'parked while the intro runs');
  assert.equal(standingEvents(t).at(-1), '');
});

// ================================================================ 8. new board
test('8. onTileKeys clears the previous piece state: no space of the new board is reported standing from the old one', async () => {
  const t = make3d();
  matchWith(t);
  t.c.keysSig = 'old';
  pieces(t.c, board(20, { 3: 'o0', 12: 'o2' }));
  await settle(t, 6);
  assert.equal(standingEvents(t).at(-1), [...'0'.repeat(20)].map((_, i) => (i === 3 || i === 12 ? '1' : '0')).join(''));
  const sent = t.events.length;
  t.c.onTileKeys({ keys: Array.from({ length: 20 }, (_, i) => 'n' + i).join(',') });
  assert.equal(t.c.piecesSig, '');
  assert.deepEqual(t.c.pieceKind, []);
  assert.deepEqual(t.c.pieceColor, []);
  assert.equal(t.c.pieceStandSent, '');
  // new board tiles arrive, but the new board's tokens have not: nothing is wanted, the old ones are parked, nothing is reported standing
  matchWith(t, (s) => 'n' + s);
  const out = [t.c.pieceSlots[3].entity, t.c.pieceSlots[12].entity];
  frame(t.c);
  assert.ok(out.every(parkedAt));
  assert.equal(t.c.pieceSlots[3], undefined);
  assert.ok(t.events.slice(sent).every((x) => x.e !== PIECES_STANDING || x.p.standing === ''), 'no stale standing report on the new board');
  assert.equal([...t.c.pieceStand].filter((x) => x === 1).length, 0);
  // the identical piece string for the new board is accepted again (piecesSig was cleared)
  pieces(t.c, board(20, { 3: 'o0', 12: 'o2' }));
  assert.deepEqual(t.c.pieceKind.slice(0, 13).filter((k) => k === 1).length, 2);
  frame(t.c);
  assert.equal(standingEvents(t).at(-1), [...'0'.repeat(20)].map((_, i) => (i === 3 || i === 12 ? '1' : '0')).join(''));
  // an unchanged keys string is ignored (no clear)
  const kinds = t.c.pieceKind.slice();
  t.c.onTileKeys({ keys: t.c.keysSig });
  assert.deepEqual(t.c.pieceKind, kinds);
});

// ================================================================ 9. no per-frame resend
test('9. reportPieces sends only when the standing set changes', async () => {
  const t = make3d();
  matchWith(t);
  pieces(t.c, board(20, { 3: 'o0' }));
  await settle(t, 3);
  const n = standingEvents(t).length;
  assert.equal(n, 1);
  for (let i = 0; i < 120; i++) frame(t.c);
  assert.equal(standingEvents(t).length, n, 'identical frames send nothing');
  pieces(t.c, board(20, { 3: 'o0', 8: 'o1' }));
  await settle(t, 3); // the second ogre must be spawned first
  assert.equal(standingEvents(t).length, n + 1, 'a second ogre changes the set');
  assert.equal(standingEvents(t).at(-1), '0001000010' + '0'.repeat(10));
  for (let i = 0; i < 60; i++) frame(t.c);
  assert.equal(standingEvents(t).length, n + 1);
  pieces(t.c, board(20, { 8: 'o1' }));
  frame(t.c);
  assert.equal(standingEvents(t).length, n + 2);
  pieces(t.c, board(20));
  frame(t.c);
  assert.equal(standingEvents(t).at(-1), '');
  for (let i = 0; i < 60; i++) frame(t.c);
  assert.equal(standingEvents(t).length, n + 3, 'cleared once, then silent');
  // the same token string again is ignored by onTilePieces
  const kinds = t.c.pieceKind;
  pieces(t.c, board(20));
  assert.equal(t.c.pieceKind, kinds, 'unchanged payload is not re-parsed');
});

test('constants: the piece constants match the brief (pool caps 8, ogre scale 1.6 and castle scale 1.1, ogre and castle pad offsets)', () => {
  const { C } = make3d();
  assert.equal(C.PIECE_LOCAL_X, -C.MENU_CREATURE_LOCAL_X);
  assert.equal(C.PIECE_LOCAL_Z, 0);
  assert.equal(C.PIECE_OGRE_POOL_MAX, 8);
  assert.equal(C.PIECE_CASTLE_POOL_MAX, 8);
  assert.equal(C.PIECE_SCALE_OGRE, 1.6);
  assert.equal(C.PIECE_LOCAL_X_OGRE, -0.95); // main 2026-12-18: was 0.7; the ogre stands on the creatures' side, toward the centre from them
  assert.equal(C.PIECE_LOCAL_X_CASTLE, -1.7); // was 1.1; against the creatures' side wall (equals MENU_CREATURE_LOCAL_X)
  assert.equal(C.PIECE_LOCAL_X_CASTLE, C.MENU_CREATURE_LOCAL_X);
  assert.ok(Math.abs(C.PIECE_LOCAL_X_OGRE) < Math.abs(C.MENU_CREATURE_LOCAL_X));
  assert.equal(C.PIECE_SCALE_CASTLE, 1.1);
});
