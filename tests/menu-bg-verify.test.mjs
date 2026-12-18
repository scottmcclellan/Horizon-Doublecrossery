import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { creatureHomeKeys } from './menuProfiles.mjs';

// 2026-12-07 (menu-4): the menu backdrop is the REAL board (tray + 20 chambers via wantedKey/syncTiles/syncSlabs), a minotaur on slot 5's creature pad and an orbiting camera.
// DcGameComponent.ts imports meta/worlds (SDK) so it cannot be loaded: the menu constants and methods are lifted by text and run against stubs.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const GC = read('scripts/DcGameComponent.ts');
const HUD = read('scripts/DcHud.ts');
const XAML = read('UI/DcMenu.xaml');
const near = (x, y, e = 1e-9) => assert.ok(Math.abs(x - y) < e, `${x} vs ${y}`);

const between = (src, from, to) => {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `section ${from} .. ${to}`);
  return src.slice(a, b);
};
const CONST_SRC = between(GC, 'const SKELETON_SPREAD_M', '// Intro camera tuning');
const METHODS_SRC = between(GC, '/** Menu entered', '/** HUD: a new board is starting');
// Per-creature state field, lifted verbatim so the stand-in holds exactly the state the component declares (one CreatureState per CREATURES row).
const CREATURES_LIFT = between(GC, 'private readonly creatures', 'private menuOrbitT');
const CREATURES_FIELD = stripTypeScriptTypes('class X {\n  ' + CREATURES_LIFT + '\n}').replace(/^class X \{/, '').replace(/\}\s*$/, '');
const POSE_SRC = between(GC, 'private sendPose(', 'private snapTiles(');
// requestTileSync, wantedKey, releaseSlot, releaseSlab, syncSlabs, syncTiles, syncOnce (the rest of the class)
const SYNC_SRC = GC.slice(GC.indexOf('  private requestTileSync()'), GC.lastIndexOf('\n}'));
const NAMES = ['MENU_MINOTAUR_SLOT', 'MENU_TILE_KEYS', 'MENU_CAM_DIST_M', 'MENU_CAM_PITCH_DEG', 'MENU_ORBIT_PERIOD_S', 'MENU_ORBIT_START_DEG', 'MENU_CAM_TARGET_Y', 'MENU_CREATURE_LOCAL_X', 'MENU_CREATURE_YAW_DEG', 'MENU_CREATURE_SCALE', 'MENU_FLOOR_Y', 'MENU_CREATURE_TEMPLATE', 'CREATURES', 'MENU_TOUR_HOLD_S', 'MENU_TOUR_GLIDE_BASE_S', 'MENU_TOUR_GLIDE_PER_M_S', 'MENU_TOUR_GLIDE_MAX_S'];
const ANNOTATED = NAMES.filter((n) => n !== 'MENU_CREATURE_TEMPLATE' && n !== 'MENU_TILE_KEYS' && n !== 'CREATURES' && !n.startsWith('MENU_TOUR_'));
const TEMPLATE_KEYS = (() => {
  const t = GC.slice(GC.indexOf('const TEMPLATES: Record<string, TemplateAsset> = {'));
  return [...t.slice(0, t.indexOf('\n};')).matchAll(/^  (\w+): /gm)].map((m) => m[1]);
})();

class AnimatorStub {}
class LoopStub {} // stands for CreatureLoopAnimator
// main (2026-12-18): the menu camera tours the creatures from a random start picked once per launch; the lifted code gets a Math whose random() is 0, so the start is always tour index 0
const FIXED_MATH = Object.create(Math); FIXED_MATH.random = () => 0;
class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
class TemplateAsset { constructor(path) { this.path = path; } }
const PARK = 5000;
// Stub layout: left column (slots 0..9, flipped, yaw PI) at x=-2.5, right column at x=+2.5; flipped:false on the right.
const slotXform = (slot) => ({ x: slot < 10 ? -2.5 : 2.5, z: (slot % 10) * 1.1, flipped: slot < 10 });

/**
 * Builds a fake component: the lifted menu methods, pose methods and the real sync/slab methods, with SDK stubs.
 * `gate(kind, slotOrKey)` may return a promise that delays a spawn (kind 'tile' | 'slab' | 'creature').
 */
function make({ server = false, spawn, gate, mockKey = 'goblinpit' } = {}) {
  const sent = [];
  const logs = [];
  const spawned = [];
  const calls = { stopIntro: [] };
  const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
  const src = `class H {
    ${CREATURES_FIELD}
    poseActive = false; menuShowing = true; menuOrbitT = 0; menuLogPending = true;
    tiles = []; pool = {}; slabs = []; slabPool = [[], [], [], []]; spaceOwners = []; spaceKeys = []; boardLen = 20; keysSig = '';
    menuTour = null; menuTourLogged = -1; menuFocus = null; bestiaryIdx = -1; bestiaryStages = []; bestiaryT = 0; bestiaryFocus = null; syncing = false; again = false; logged = true; intro = null; spawnFailed = []; slabFailures = 0; slabError = ''; stopped = [];
    ensureTray() { return Promise.resolve(); }
    stopIntro(a, why, done) { this.stopped.push({why, done}); this.intro = null; }
    ${stripTypeScriptTypes(`class X {\n${stripDecorators(METHODS_SRC)}\n${POSE_SRC}\n${SYNC_SRC}\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '')}
  }
  return H;`;
  const consts = stripTypeScriptTypes(CONST_SRC);
  const names = ['Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'EventService', 'TransformComponent', 'NetworkMode', 'DcBoardCamPoseEvent', 'TEMPLATES', 'LIQUID_TEMPLATES',
    'PARK_X', 'TILE_Y', 'VAT_OFFSET_X', 'VAT_OFFSET_Y', 'SLOT_COUNT', 'CameraService', 'tileSlotTransform', 'slotToSpace', 'mockTileFor', 'REAL_TILES_ENABLED', 'console', 'MinotaurShapeAnimator', 'CreatureLoopAnimator', 'resetMenuZoom', 'stepMenuZoom', 'MENU_ZOOM_MIN', 'Math'];
  const factoryFn = new Function(...names, 'creatureHomeKeys', `${consts}\n${src.replace('return H;', '')}\nreturn {H, C: {${NAMES.join(',')}}};`);
  const factory = (...a) => factoryFn(...a, creatureHomeKeys); // the REAL creatureHomeKeys of DcMenu.ts
  const templates = {};
  for (const k of TEMPLATE_KEYS) templates[k] = { key: k };
  const mk = (opts) => {
    const tf = { worldPosition: opts.position, worldRotation: opts.rotation };
    const e = { valid: true, tf, template: opts.templateAsset, getComponent: (k) => (k === AnimatorStub || k === LoopStub ? { setPhase() {} } : tf) };
    spawned.push(e);
    return e;
  };
  const world = {
    spawnTemplate: async (opts) => {
      const kind = opts.templateAsset && opts.templateAsset.path ? 'creature' : (opts.templateAsset && opts.templateAsset.liquid ? 'slab' : 'tile');
      if (gate) await gate(kind, opts.templateAsset);
      if (spawn) return spawn(opts, kind);
      return mk(opts);
    },
  };
  const liquids = [0, 1, 2, 3].map((i) => ({ liquid: i }));
  const { H, C } = factory(
    Vec3, Quaternion, TemplateAsset,
    { get: () => ({ isServerContext: () => server }) },
    { get: () => world },
    { sendLocally: (ev, p) => sent.push({ ev, p }) },
    class TransformComponent {},
    { LocalOnly: 'LocalOnly' },
    'POSE',
    templates, liquids,
    PARK, 0, 1.955, 0.66, 20,
    { get: () => ({ aspectRatio: 0.46 }) },
    (aspect, slot) => slotXform(slot),
    (boardLen, slot) => (slot < boardLen ? slot : -1),
    (slot) => mockKey,
    true,
    { log: (m) => logs.push(m) },
    AnimatorStub, LoopStub, () => {}, () => 1, 0.5, FIXED_MATH,
  );
  return { c: new H(), C, sent, logs, spawned, calls, liquids };
}
const filled = (c) => c.tiles.filter((t) => t !== undefined).length;
const parked = (e) => e.tf.worldPosition.x === PARK;

test('constants: menu constants exist with explicit wide annotations (string/number), sane ranges; removed ones are gone', () => {
  for (const n of ANNOTATED) assert.ok(new RegExp(`^const ${n}: (string|number) = `, 'm').test(CONST_SRC), n + ' annotated');
  assert.match(CONST_SRC, /^const MENU_TILE_KEYS: string\[\] = \[/m);
  const { C } = make();
  assert.ok(Number.isInteger(C.MENU_MINOTAUR_SLOT) && C.MENU_MINOTAUR_SLOT >= 0 && C.MENU_MINOTAUR_SLOT < 10, 'minotaur slot is a left-column slot');
  assert.ok(C.MENU_CAM_DIST_M > 3 && C.MENU_CAM_DIST_M < 40);
  assert.ok(C.MENU_CAM_PITCH_DEG > 5 && C.MENU_CAM_PITCH_DEG < 80);
  assert.ok(C.MENU_ORBIT_PERIOD_S > 10 && C.MENU_ORBIT_PERIOD_S < 600, 'slow orbit');
  assert.ok(C.MENU_ORBIT_START_DEG >= -360 && C.MENU_ORBIT_START_DEG <= 360);
  assert.ok(C.MENU_CAM_TARGET_Y >= 0 && C.MENU_CAM_TARGET_Y < 2);
  assert.ok(Math.abs(C.MENU_CREATURE_LOCAL_X) < 2.2, 'creature inside the 4.4 m chamber');
  assert.ok(C.MENU_CREATURE_YAW_DEG >= -360 && C.MENU_CREATURE_YAW_DEG <= 360);
  assert.ok(C.MENU_CREATURE_SCALE > 0.1 && C.MENU_CREATURE_SCALE < 10);
  assert.ok(C.MENU_FLOOR_Y >= 0 && C.MENU_FLOOR_Y < 0.2);
  assert.equal(C.MENU_CREATURE_TEMPLATE.path, '@Templates/Creatures/MinotaurShapes.hstf');
  assert.ok(fs.existsSync(new URL('../Templates/Creatures/MinotaurShapes.hstf', import.meta.url)), 'creature template exists');
  for (const gone of ['MENU_TILE_KEY\\b', 'MENU_TILE_POS', 'MENU_CAM_YAW_DEG', 'MENU_CAM_TARGET_LOCAL_X', 'MENU_LIQUID_COLOR', 'MENU_CAM_DRIFT', '\\bmenuTile\\b', '\\bmenuLiquid\\b', '\\bmenuSpawning\\b', '\\bmenuTried\\b', 'placeMenuTile', 'ensureMenuTile', '\\bmenuT\\b']) {
    assert.ok(!new RegExp(gone).test(GC), gone + ' removed');
  }
});

test('MENU_TILE_KEYS: exactly 20, every key has a TEMPLATES entry, slot 5 is bullshall, no duplicates', () => {
  const { C } = make();
  assert.equal(C.MENU_TILE_KEYS.length, 20);
  assert.equal(new Set(C.MENU_TILE_KEYS).size, 20, 'no duplicates');
  for (const k of C.MENU_TILE_KEYS) assert.ok(TEMPLATE_KEYS.includes(k), k + ' in TEMPLATES');
  assert.equal(C.MENU_TILE_KEYS[C.MENU_MINOTAUR_SLOT], 'bullshall');
  assert.equal(C.MENU_MINOTAUR_SLOT, 5);
});

test('strict TS: the menu constants are never compared; menu code makes no new TemplateAsset(...) (asset literal rule)', () => {
  for (const n of ['DcShowMenuEvent', 'DcStartDungeonRunEvent', 'DcStartScrimmageEvent', 'DcStartTutorialEvent']) {
    assert.equal([...GC.matchAll(new RegExp(`^  ${n},$|@subscribe\\(${n},`, 'gm'))].length, 2, `${n}: import + one @subscribe`);
  }
  assert.equal([...(CONST_SRC + METHODS_SRC + SYNC_SRC).matchAll(/MENU_\w+\s*(===|!==|==|!=)/g)].length, 0, 'menu constants are never compared');
  assert.ok(!/new TemplateAsset\(/.test(METHODS_SRC), 'no inline asset constructor in menu methods');
  assert.match(CONST_SRC, /^const MENU_CREATURE_TEMPLATE = new TemplateAsset\('@Templates\/Creatures\/MinotaurShapes\.hstf'\);$/m);
});

test('wantedKey: menu gives MENU_TILE_KEYS[slot] for all 20 slots (real=false), ignoring spaceKeys/boardLen/intro; match gives real/mock keys the instant menuShowing is false', () => {
  const { c, C } = make();
  c.spaceKeys = Array.from({ length: 20 }, () => 'warroom');
  c.boardLen = 12;
  for (let s = 0; s < 20; s++) assert.deepEqual(c.wantedKey(12, s), { key: C.MENU_TILE_KEYS[s], real: false }, 'slot ' + s);
  c.intro = { keysIn: false };
  assert.equal(c.wantedKey(20, 3).key, C.MENU_TILE_KEYS[3], 'menu wins over an unfinished intro');
  c.menuShowing = false;
  assert.equal(c.wantedKey(20, 3), undefined, 'intro without keys: nothing');
  c.intro = null;
  assert.deepEqual(c.wantedKey(20, 3), { key: 'warroom', real: true });
  c.spaceKeys = [];
  assert.deepEqual(c.wantedKey(20, 3), { key: 'goblinpit', real: false }, 'mock pattern');
  assert.equal(c.wantedKey(12, 19), undefined, 'unused slot of a short board');
});

test('menu board: syncTiles places 20 menu chambers at their slots with no intro, block-cycled vat slabs (floor(slot/5)%4), logs showing tiles=20 once', async () => {
  const { c, C, logs, spawned } = make();
  await c.syncTiles();
  assert.equal(filled(c), 20);
  for (let s = 0; s < 20; s++) {
    assert.equal(c.tiles[s].key, C.MENU_TILE_KEYS[s]);
    const p = c.tiles[s].entity.tf.worldPosition;
    near(p.x, slotXform(s).x); near(p.z, slotXform(s).z); assert.equal(p.y, 0);
    assert.equal(c.slabs[s].color, Math.floor(s / 5) % 4, 'slab color slot ' + s);
  }
  assert.equal(spawned.length, 40, '20 tiles + 20 slabs');
  assert.equal(logs.filter((l) => l === '[DcMenuBg] showing tiles=20').length, 1);
  await c.syncTiles();
  assert.equal(logs.filter((l) => l.startsWith('[DcMenuBg] showing')).length, 1, 'logged once');
  assert.equal(spawned.length, 40, 'a second pass spawns nothing');
});

test('menu board: a spawn failure logs "[DcMenuBg] tile failed <key> <msg>" (throw and invalid entity) and the rest of the board still fills', async () => {
  for (const mode of ['throw', 'invalid']) {
    let n = 0;
    const { c, logs, C } = make({ spawn: async (opts, kind) => {
      if (kind === 'tile' && ++n === 2) { if (mode === 'throw') throw new Error('nope'); return { valid: false }; }
      const tf = { worldPosition: opts.position, worldRotation: opts.rotation }; return { valid: true, tf, getComponent: () => tf };
    } });
    await c.syncTiles();
    assert.ok(logs.includes(`[DcMenuBg] tile failed ${C.MENU_TILE_KEYS[1]} ${mode === 'throw' ? 'nope' : 'entity not valid'}`), mode);
    assert.equal(filled(c), 19);
  }
});

test('leaveMenu: releases every slot and slab to the pools parked at PARK_X, parks the creature, releases the pose once; a second leave is a no-op', async () => {
  const { c, C, sent } = make();
  await c.syncTiles();
  await c.ensureMenuCreature();
  c.menuCamera(0.016);
  assert.equal(c.poseActive, true);
  assert.ok(!parked(c.creatures[0].entity), 'creature on stage');
  c.leaveMenu(false); // the resync variant is covered by its own test
  assert.equal(c.menuShowing, false);
  assert.equal(filled(c), 0);
  assert.equal(c.slabs.filter((s) => s !== undefined).length, 0);
  for (const k of C.MENU_TILE_KEYS) { assert.equal(c.pool[k].length, 1, k); assert.ok(parked(c.pool[k][0]), k + ' parked'); }
  assert.equal(c.slabPool.reduce((a, l) => a + l.length, 0), 20);
  for (const l of c.slabPool) for (const e of l) assert.ok(parked(e));
  assert.ok(parked(c.creatures[0].entity));
  assert.equal(c.creatures[0].placed, false);
  assert.equal(sent[sent.length - 1].p.active, false);
  assert.equal(c.poseActive, false);
  const n = sent.length;
  c.leaveMenu();
  assert.equal(sent.length, n);
});

test('leaveMenu while a menu syncTiles pass is awaiting a tile spawn: no menu tile stays on an intro board (intro owns the slots), the stale spawn ends parked in the pool', async () => {
  let release;
  const g = new Promise((r) => { release = r; });
  const { c, C } = make({ gate: async (kind) => { if (kind === 'tile' && c.tiles[3] === undefined && c.tiles[2] !== undefined && !release.fired) { release.fired = true; await g; } } });
  const pass = c.syncTiles(); // awaits at slot 3's spawn
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(c.syncing, true);
  assert.equal(filled(c), 3);
  c.leaveMenu();
  assert.equal(c.again, true, 'in-flight pass flagged to restart');
  c.intro = { keysIn: false, t: 0 }; // DcIntroStartEvent: slots empty, no keys yet
  release();
  await pass;
  assert.equal(c.syncing, false);
  assert.equal(filled(c), 0, 'no menu tile left in a slot');
  assert.equal(c.slabs.filter((s) => s !== undefined).length, 0, 'no slab');
  const all = Object.values(c.pool).flat();
  for (const e of all) assert.ok(parked(e), 'every pooled tile parked');
  assert.ok(all.length >= 3);
  assert.ok(Object.keys(c.pool).every((k) => C.MENU_TILE_KEYS.includes(k)));
});

test('leaveMenu mid-spawn without an intro (scrimmage/tutorial path): the stale menu tile is replaced by the match key (mock/real), never a menu key unless equal', async () => {
  let release;
  const g = new Promise((r) => { release = r; });
  let held = false;
  const { c, C } = make({ gate: async (kind) => { if (kind === 'tile' && !held && c.tiles[4] === undefined && c.tiles[3] !== undefined) { held = true; await g; } } });
  c.spaceKeys = Array.from({ length: 20 }, () => 'warroom');
  const pass = c.syncTiles();
  await new Promise((r) => setTimeout(r, 0));
  c.leaveMenu();
  release();
  await pass;
  assert.equal(filled(c), 20);
  for (let s = 0; s < 20; s++) assert.equal(c.tiles[s].key, 'warroom', 'slot ' + s);
  assert.equal(c.slabs.filter((s) => s !== undefined).length, 0, 'unowned: no menu slab colors persist');
});

test('leaveMenu while a slab spawn is in flight: the stale slab is released by the restarted pass', async () => {
  let release;
  const g = new Promise((r) => { release = r; });
  let held = false;
  const { c } = make({ gate: async (kind) => { if (kind === 'slab' && !held) { held = true; await g; } } });
  const pass = c.syncTiles();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(filled(c), 20);
  c.leaveMenu();
  c.intro = { keysIn: false, t: 0 };
  release();
  await pass;
  assert.equal(c.slabs.filter((s) => s !== undefined).length, 0);
  assert.equal(filled(c), 0);
});

test('onMenuShown after a match: stops a leftover intro, releases all slots/slabs, resets orbit/log/creature flags, the next sync shows the 20 menu chambers (match keys replaced)', async () => {
  const { c, C, logs } = make();
  c.menuShowing = false;
  c.spaceKeys = Array.from({ length: 20 }, () => 'warroom');
  c.spaceOwners = Array.from({ length: 20 }, () => 2);
  await c.syncTiles();
  assert.equal(c.tiles[0].key, 'warroom');
  assert.equal(c.slabs[0].color, 2, 'match owner color');
  c.intro = { keysIn: true, t: 1 };
  c.menuOrbitT = 33; c.menuLogPending = false; c.creatures[0].placed = true; c.spawnFailed = [true];
  c.onMenuShown();
  assert.deepEqual(c.stopped, [{ why: ' (menu)', done: false }]);
  assert.equal(c.menuShowing, true);
  assert.equal(c.menuOrbitT, 0);
  assert.equal(c.menuLogPending, true);
  assert.equal(c.creatures[0].placed, false);
  assert.deepEqual(c.spawnFailed, []);
  await new Promise((r) => setTimeout(r, 0));
  while (c.syncing) await new Promise((r) => setTimeout(r, 0));
  assert.equal(filled(c), 20);
  for (let s = 0; s < 20; s++) { assert.equal(c.tiles[s].key, C.MENU_TILE_KEYS[s]); assert.equal(c.slabs[s].color, Math.floor(s / 5) % 4, 'menu colors, not the stale owner 2 (slot ' + s + ')'); }
  assert.ok(logs.includes('[DcMenuBg] showing tiles=20'));
  assert.equal(c.spaceOwners[0], 2, 'documented: spaceOwners itself is untouched (ignored while the menu shows)');
});

// Fix 1: leaveMenu(resync = true) requests a sync when no intro is running (tutorial start has no intro), so a same-keys tutorial restart is not left with an empty board.
test('leaveMenu without an intro requests a tile sync so a same-keys tutorial restart is not left with an empty board', async () => {
  const { c } = make();
  await c.syncTiles();
  c.keysSig = 'a,b';
  c.spaceKeys = Array.from({ length: 20 }, () => 'warroom'); // retained from the previous tutorial; the HUD dedupes an unchanged keys event
  c.leaveMenu();
  assert.equal(c.keysSig, '', 'next keys event is not deduped');
  while (c.syncing) await new Promise((r) => setTimeout(r, 0));
  assert.equal(filled(c), 20, 'board repopulated for the match');
  for (let s = 0; s < 20; s++) assert.equal(c.tiles[s].key, 'warroom', 'retained keys used, slot ' + s);
});

test('leaveMenu(false) and leaveMenu with an intro running do not resync; both release, clear keysSig and flag a pass in flight', async () => {
  for (const [label, run] of [['leaveMenu(false)', (c) => c.leaveMenu(false)], ['intro running', (c) => { c.intro = { keysIn: false, t: 0 }; c.leaveMenu(true); }]]) {
    const { c } = make();
    await c.syncTiles();
    let requests = 0;
    c.requestTileSync = () => { requests++; };
    c.keysSig = 'x';
    run(c);
    assert.equal(requests, 0, label + ': no resync');
    assert.equal(c.keysSig, '', label);
    assert.equal(filled(c), 0, label);
    assert.equal(c.slabs.filter((x) => x !== undefined).length, 0, label);
    assert.equal(c.menuShowing, false);
  }
  const { c } = make();
  c.syncing = true;
  c.leaveMenu(false);
  assert.equal(c.again, true, 'in-flight pass restarts');
  const t = make();
  t.c.leaveMenu(false);
  assert.equal(t.c.again, false, 'no pass in flight: no restart flag');
  assert.match(between(GC, 'onIntroStart(', 'this.releasePose();'), /this\.leaveMenu\(false\);/);
  for (const m of ['onMenuLeaveRun', 'onMenuLeaveScrimmage', 'onMenuLeaveTutorial']) assert.match(between(GC, m + '(', '\n  }'), /this\.leaveMenu\(\);/, m + ' resyncs');
});

test('Play from the menu: the pre-intro resync parks nothing visible after onIntroStart; a pass in flight yields only parked pooled tiles', async () => {
  // Second match of a session: spaceKeys still hold the previous match keys when Play is tapped.
  let release;
  const g = new Promise((r) => { release = r; });
  let held = false;
  const { c } = make({ gate: async (kind) => { if (kind === 'tile' && !held && c.tiles[3] !== undefined) { held = true; await g; } } });
  c.spaceKeys = Array.from({ length: 20 }, () => 'warroom');
  c.menuShowing = true;
  c.leaveMenu(true); // DcStartDungeonRunEvent first, DcIntroStartEvent not yet delivered
  c.intro = { full: true, t: 0, keysIn: false }; // onIntroStart (releases, resets spaceKeys, requests its own pass)
  for (let s = 0; s < 20; s++) { c.releaseSlot(s); c.releaseSlab(s); }
  c.spaceKeys = [];
  c.requestTileSync();
  release();
  while (c.syncing) await new Promise((r) => setTimeout(r, 0));
  assert.equal(filled(c), 0, 'no tile at a slot while the intro waits for keys');
  assert.equal(c.slabs.filter((x) => x !== undefined).length, 0);
});

test('stale spawn: a tile whose key changed during the await is pooled parked, never written to the slot, never marks spawnFailed', async () => {
  let release;
  const g = new Promise((r) => { release = r; });
  let held = false;
  const { c, spawned } = make({ gate: async (kind) => { if (kind === 'tile' && !held && c.tiles[2] !== undefined) { held = true; await g; } } });
  c.menuShowing = false;
  c.spaceKeys = Array.from({ length: 20 }, () => 'warroom');
  const pass = c.syncTiles();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(held, true);
  c.spaceKeys = Array.from({ length: 20 }, () => 'ossuary'); // slot 3's wanted key changes, no restart flag
  release();
  await pass;
  assert.equal(c.spawnFailed[3], undefined, 'stale result does not touch spawnFailed');
  const staleEntity = spawned.find((e) => e.template.key === 'warroom' && parked(e) && c.pool.warroom && c.pool.warroom.includes(e));
  assert.ok(staleEntity, 'stale warroom tile sits parked in the warroom pool');
});

test('stale spawn from an unrelated restart (again set mid-pass): parked, then reused by the restarted pass; no leak, no extra spawn, no endless loop', async () => {
  let release;
  const g = new Promise((r) => { release = r; });
  let held = false;
  const { c, spawned } = make({ gate: async (kind) => { if (kind === 'tile' && !held && c.tiles[3] !== undefined) { held = true; await g; } } });
  c.menuShowing = false;
  c.spaceKeys = Array.from({ length: 20 }, () => 'warroom');
  const pass = c.syncTiles();
  await new Promise((r) => setTimeout(r, 0));
  c.requestTileSync(); // e.g. an owners event: sets again, key unchanged
  assert.equal(c.again, true);
  const before = spawned.length;
  release();
  await pass;
  assert.equal(c.syncing, false, 'loop terminates');
  assert.equal(filled(c), 20);
  const tileEntities = spawned.filter((e) => e.template.key !== undefined);
  assert.ok(before < 20);
  assert.equal(tileEntities.length, 20, 'exactly one entity per slot: the parked stale entity was reused, no respawn');
  assert.equal(new Set(c.tiles.map((t) => t.entity)).size, 20, 'every slot has its own entity');
  assert.equal(Object.values(c.pool).reduce((a, l) => a + l.length, 0), 0, 'pool drained: nothing leaked');
  assert.equal(c.spawnFailed.filter(Boolean).length, 0);
});

test('stale spawn that throws: spawnFailed untouched; a still-current failing spawn does set it', async () => {
  for (const stale of [true, false]) {
    let release;
    const g = new Promise((r) => { release = r; });
    let held = false;
    let threw = false;
    const { c } = make({
      gate: async (kind) => { if (kind === 'tile' && !held && c.tiles[3] !== undefined) { held = true; await g; } },
      spawn: async (opts) => {
        if (held && !threw) { threw = true; throw new Error('boom'); }
        const tf = { worldPosition: opts.position };
        return { valid: true, tf, template: opts.templateAsset, getComponent: () => tf };
      },
    });
    c.menuShowing = false;
    c.spaceKeys = Array.from({ length: 20 }, () => 'warroom');
    const pass = c.syncTiles();
    await new Promise((r) => setTimeout(r, 0));
    if (stale) c.spaceKeys = Array.from({ length: 20 }, () => 'ossuary');
    let seen;
    c.requestTileSync = () => {};
    release();
    // observe spawnFailed right after the throwing spawn, before any later pass could rewrite it
    while (!threw) await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    seen = c.spawnFailed[4];
    await pass;
    assert.equal(seen === true, !stale, stale ? 'stale throw ignored' : 'current throw recorded');
  }
});

test('server context: menu handlers do nothing', () => {
  const { c, sent } = make({ server: true });
  c.onMenuShown(); c.leaveMenu();
  assert.equal(c.menuShowing, true, 'unchanged');
  assert.equal(sent.length, 0);
  assert.equal(c.stopped.length, 0);
});

test('menuShowing transitions: starts true; leave events and intro start clear it; DcShowMenuEvent sets it', () => {
  assert.match(GC, /private menuShowing = true;/);
  const { c } = make();
  assert.equal(c.menuShowing, true);
  c.leaveMenu();
  assert.equal(c.menuShowing, false);
  c.onMenuShown();
  assert.equal(c.menuShowing, true);
  assert.equal(c.menuLogPending, true);
  for (const m of ['onMenuLeaveRun', 'onMenuLeaveScrimmage', 'onMenuLeaveTutorial']) {
    c.menuShowing = true; c[m]();
    assert.equal(c.menuShowing, false, m);
  }
  assert.match(between(GC, 'onIntroStart(', 'this.releasePose();'), /this\.leaveMenu\(false\);/);
  for (const [ev, m] of [['DcShowMenuEvent', 'onMenuShown'], ['DcStartDungeonRunEvent', 'onMenuLeaveRun'], ['DcStartScrimmageEvent', 'onMenuLeaveScrimmage'], ['DcStartTutorialEvent', 'onMenuLeaveTutorial']]) {
    assert.match(GC, new RegExp(`@subscribe\\(${ev}, \\{execution: ExecuteOn\\.Everywhere\\}\\)\\s+${m}\\(`));
  }
});

test('minotaur: the slot 5 creature pad (tile-local -X end, away from the vat), inside the tile footprint, facing the open room (tile +X); left-column yaw PI', () => {
  const { c, C } = make();
  const m = c.menuMinotaur();
  const slot = slotXform(C.MENU_MINOTAUR_SLOT);
  assert.equal(slot.flipped, true);
  near(m.yaw, Math.PI);
  near(C.MENU_CREATURE_LOCAL_X, -1.7); // main (2026-12-18): every creature stands near the side opposite the liquid (liquid at local +1.79..2.12); was -1.3
  near(m.x, slot.x + 1.7); // yaw PI: local -1.7 -> world +1.7
  near(m.z, slot.z, 1e-9);
  const vatDx = -1.955; // slabs of a flipped slot sit at -VAT_OFFSET_X
  assert.ok(Math.sign(m.x - slot.x) === -Math.sign(vatDx), 'opposite end from the vat');
  assert.ok(Math.abs(m.x - slot.x) < 2.2 && Math.abs(m.z - slot.z) < 0.5, 'inside the 4.4 m x 1.0 m footprint');
  const angle = m.yaw + (C.MENU_CREATURE_YAW_DEG * Math.PI) / 180;
  // built facing -X; rotated by `angle` about +Y the facing is (-cos(angle), sin(angle)) in (x, z).
  // 2026-12-16 (Studio): MENU_CREATURE_YAW_DEG is 180: each creature faces from its pad (tile -X) toward the open room (tile +X).
  // The left-column tile is flipped (yaw PI), so tile +X is world -X there: angle = 2 PI, facing (-1, 0).
  const facingX = -Math.cos(angle), facingZ = Math.sin(angle);
  near(C.MENU_CREATURE_YAW_DEG, 180);
  near(facingX, -1, 1e-9);
  near(facingZ, 0, 1e-9);
  // tile-local facing: undo the tile yaw (rotation by -m.yaw about +Y); must be +X, away from the pad.
  const localX = facingX * Math.cos(m.yaw) - facingZ * Math.sin(m.yaw);
  near(localX, 1, 1e-9);
});

test('minotaur: spawned parked; menuCamera places it every frame while its menu chamber has a tile, parks it once when the tile goes away, no write when no tile', async () => {
  const { c, C, spawned, logs } = make();
  await c.ensureMenuCreature();
  await c.ensureMenuCreature();
  assert.equal(C.CREATURES.length, 33, 'shipped table: 22 (castle + minotaur + ogre + orc + skeleton + spider + darkelf + basilisk + kobold + goblin + wyrm + slime + thief + vampire + wizard + cultist + shrineguardians + toad + lich + three bosses) + wraith + ten extra-copy rows (main 2026-12-18)');
  assert.deepEqual(C.CREATURES.map((r) => r.id), ['minotaur', 'ogre', 'orc', 'skeleton', 'spider', 'darkelf', 'basilisk', 'kobold', 'goblin', 'wyrm', 'slime', 'thief', 'vampire', 'wizard', 'cultist', 'shrineguardians', 'toad', 'lich', 'gorehorn', 'ssarak', 'castle', 'frostbight', 'wraith', 'wraith2', 'slime2', 'orc2', 'orc3', 'cultist2', 'cultist3', 'skeleton2', 'skeleton3', 'skeleton4', 'skeleton5']);
  assert.equal(spawned.length, C.CREATURES.reduce((n, d) => n + (d.spreadM ?? [[0, 0]]).length, 0), 'one spawn per table row plus one per extra copy (spreadM), each once');
  assert.deepEqual(c.creatures.map((cs) => cs.extras.length), [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, ...Array(11).fill(0)], 'two skeletons, two cultists');
  assert.equal(c.creatures[0].entity.template, C.MENU_CREATURE_TEMPLATE);
  assert.equal(c.creatures[1].entity.template, C.CREATURES[1].template);
  assert.equal(c.creatures[1].entity.template.path, '@Templates/Creatures/OgreShapes.hstf');
  assert.ok(logs.includes('[DcMenuBg] creature spawned phase=0.00s'));
  assert.ok(logs.includes('[DcMenuBg] creature ogre spawned phase=0.00s'));
  assert.equal(c.creatures[3].entity.template, C.CREATURES[3].template);
  assert.equal(c.creatures[3].entity.template.path, '@Templates/Creatures/SkeletonShapes.hstf');
  assert.ok(logs.includes('[DcMenuBg] creature skeleton spawned phase=0.00s'));
  assert.ok(logs.includes('[DcMenuBg] creature skeleton2 spawned phase=0.80s'), 'an extra-copy row logs its idle phase');
  assert.ok(parked(c.creatures[3].entity), 'the skeleton is spawned parked');
  assert.ok(parked(c.creatures[0].entity));
  assert.ok(parked(c.creatures[1].entity), 'the ogre is spawned but never staged on the menu backdrop');
  // the menu tour places each non-skipped row on the first menu chamber (MENU_TILE_KEYS order) among its home keys; the minotaur's is Maze Gate (slot 1), not Bull's Hall (slot 5)
  const home0 = C.MENU_TILE_KEYS.findIndex((k) => C.CREATURES[0].homeKeys.includes(k));
  assert.equal(home0, 1);
  assert.equal(C.MENU_TILE_KEYS[home0], 'mazegate');
  const tf = c.creatures[0].entity.tf;
  let writes = 0;
  let pos = tf.worldPosition;
  Object.defineProperty(tf, 'worldPosition', { get: () => pos, set: (v) => { writes++; pos = v; } });
  c.menuCamera(0.016); // creature exists, its tile does not yet
  assert.equal(writes, 0, 'no transform write while the tile is missing and the creature is already parked');
  assert.ok(parked(c.creatures[0].entity));
  await c.syncTiles();
  c.menuCamera(0.016);
  near(tf.worldPosition.x, slotXform(home0).x + 1.7); near(tf.worldPosition.y, C.MENU_FLOOR_Y); near(tf.worldPosition.z, slotXform(home0).z);
  near(tf.worldRotation.angle, Math.PI + (C.MENU_CREATURE_YAW_DEG * Math.PI) / 180);
  assert.equal(tf.worldRotation.axis, Vec3.up);
  pos = new Vec3(1, 2, 3);
  c.menuCamera(0.016);
  near(tf.worldPosition.x, slotXform(home0).x + 1.7); // re-placed every frame
  assert.equal(c.creatures[0].placed, true);
  const w = writes;
  c.releaseSlot(home0); // tile gone (e.g. key change): park once
  c.menuCamera(0.016);
  assert.ok(parked(c.creatures[0].entity));
  assert.equal(c.creatures[0].placed, false);
  const w2 = writes;
  c.menuCamera(0.016); c.menuCamera(0.016);
  assert.equal(writes, w2, 'no per-frame write on the parked creature');
  assert.ok(w2 > w);
  await c.syncTiles();
  c.menuCamera(0.016);
  assert.ok(!parked(c.creatures[0].entity), 'placed again when the tile returns');
  assert.ok(parked(c.creatures[1].entity), 'the ogre has no home chamber: it stays parked throughout');
  // every tour stop is placed; rows that are not stops (no menu chamber, or an extra-copy row) are not
  const stops = new Set(c.menuTourList().map((e) => e.i));
  assert.ok(stops.has(0) && stops.has(3) && !stops.has(1));
  assert.deepEqual(c.creatures.map((cs) => cs.placed), c.creatures.map((_, i) => stops.has(i)), 'exactly the tour stops are placed');
  // no creature spawned yet: no throw
  const t = make();
  assert.doesNotThrow(() => { t.c.menuCamera(0.016); });
  // mid-spawn leave
  let release;
  const g = new Promise((r) => { release = r; });
  const u = make({ gate: async (kind) => { if (kind === 'creature') await g; } });
  const p = u.c.ensureMenuCreature();
  u.c.leaveMenu();
  release();
  await p;
  assert.ok(parked(u.c.creatures[0].entity), 'spawned parked, never staged while the menu is left');
});

test('creature failure (throw or invalid): logs "creature failed", not retried, camera keeps working', async () => {
  for (const mode of ['throw', 'invalid']) {
    const { c, C, logs, sent } = make({ spawn: async () => { if (mode === 'throw') throw new Error('nope'); return { valid: false }; } });
    await c.ensureMenuCreature();
    assert.ok(logs.includes(mode === 'throw' ? '[DcMenuBg] creature failed nope' : '[DcMenuBg] creature failed entity not valid'), mode);
    assert.ok(logs.includes(mode === 'throw' ? '[DcMenuBg] creature ogre failed nope' : '[DcMenuBg] creature ogre failed entity not valid'), mode + ' ogre');
    assert.ok(logs.includes(mode === 'throw' ? '[DcMenuBg] creature skeleton failed nope' : '[DcMenuBg] creature skeleton failed entity not valid'), mode + ' skeleton');
    assert.equal(c.creatures[0].entity, null);
    assert.equal(c.creatures[0].spawning, false);
    await c.ensureMenuCreature();
    assert.equal(logs.length, C.CREATURES.length, 'one failure log per row, no retry');
    c.menuCamera(0.1);
    assert.equal(sent[sent.length - 1].p.active, true);
  }
});

// main (2026-12-18): the menu camera TOURS the creatures instead of orbiting the minotaur: it holds MENU_TOUR_HOLD_S on each stop (orbiting it), then glides (smootherstep) to the next stop of a
// nearest-neighbour loop. The schedule is recomputed here from the table, the menu keys and the tour constants (the component's own list gives only the order of the stops).
function schedule(c, C) {
  const stops = c.menuTourList().map((e) => ({ ...e, pad: c.creaturePad(e.slot, e.i) }));
  const glide = (k) => { const a = stops[k].pad, b = stops[(k + 1) % stops.length].pad; return Math.min(C.MENU_TOUR_GLIDE_MAX_S, C.MENU_TOUR_GLIDE_BASE_S + C.MENU_TOUR_GLIDE_PER_M_S * Math.hypot(b.x - a.x, b.z - a.z)); };
  let t = 0;
  stops.forEach((st, k) => { st.start = t; st.glide = stops.length > 1 ? glide(k) : 0; t += C.MENU_TOUR_HOLD_S + st.glide; });
  return { stops, cycle: t };
}
// expected look-at point at tour time T (seconds since the menu showed)
function focusAt(sch, C, T) {
  let t = sch.cycle > 0 ? T % sch.cycle : 0;
  for (let k = 0; k < sch.stops.length; k++) {
    const st = sch.stops[k], nx = sch.stops[(k + 1) % sch.stops.length];
    if (t < C.MENU_TOUR_HOLD_S) return { x: st.pad.x, z: st.pad.z, k, u: 0 };
    t -= C.MENU_TOUR_HOLD_S;
    if (t < st.glide) { const x = t / st.glide, u = x * x * x * (x * (x * 6 - 15) + 10); return { x: st.pad.x + (nx.pad.x - st.pad.x) * u, z: st.pad.z + (nx.pad.z - st.pad.z) * u, k, u }; }
    t -= st.glide;
  }
  return { x: sch.stops[0].pad.x, z: sch.stops[0].pad.z, k: 0, u: 0 };
}

test('menu tour: stops are the non-skipped rows with a menu chamber, one per slot, starting at the (fixed-random) first row; the hold is 10 s', () => {
  const { c, C } = make();
  const tour = c.menuTourList();
  assert.equal(C.MENU_TOUR_HOLD_S, 10, 'creator: stay on each creature for 10 seconds');
  assert.ok(tour.length >= 5, "several stops: " + tour.length);
  assert.equal(new Set(tour.map((e) => e.slot)).size, tour.length, 'one stop per slot');
  for (const e of tour) {
    const row = C.CREATURES[e.i];
    assert.notEqual(row.bestiarySkip, true, row.id + ' is not an extra-copy row');
    assert.ok(row.homeKeys.includes(C.MENU_TILE_KEYS[e.slot]), `${row.id} stands on one of its own chambers (${C.MENU_TILE_KEYS[e.slot]})`);
  }
  const expectedRows = C.CREATURES.map((r, i) => i).filter((i) => C.CREATURES[i].bestiarySkip !== true && C.CREATURES[i].homeKeys.some((k) => C.MENU_TILE_KEYS.includes(k)));
  assert.deepEqual([...tour.map((e) => e.i)].sort((a, b) => a - b), expectedRows.filter((i) => tour.some((e) => e.i === i)), 'only rows with a menu chamber');
  assert.equal(c.menuTourFirst(), tour[0].i);
  assert.equal(tour[0].i, expectedRows[0], 'with Math.random() = 0 the tour starts on the first stop of the table');
  assert.ok(tour.some((e) => e.i === 0), 'the minotaur is a stop');
});

test('menuCamera: tour about the current creature at MENU_CAM_DIST_M, fixed pitch, continuous orbit (no jump), full turn per MENU_ORBIT_PERIOD_S, always above the floor, target on the stop (held 10 s, then a smooth glide to the next)', () => {
  const { c, C, sent } = make();
  const sch = schedule(c, C);
  assert.ok(sch.stops.length >= 5);
  let prev = null, prevT = null;
  const total = sch.cycle * 1.02;
  const dt = 0.1;
  let maxStep = 0, maxJump = 0, sawGlide = false;
  const holdsSeen = new Set();
  for (let i = 0; i < total / dt; i++) {
    c.menuCamera(dt);
    const T = (i + 1) * dt;
    const { p } = sent[sent.length - 1];
    assert.equal(p.active, true);
    const d = [p.px - p.tx, p.py - p.ty, p.pz - p.tz];
    near(Math.hypot(...d), C.MENU_CAM_DIST_M, 1e-9);
    near(Math.asin(d[1] / C.MENU_CAM_DIST_M), (C.MENU_CAM_PITCH_DEG * Math.PI) / 180, 1e-9);
    const f = focusAt(sch, C, T);
    near(p.tx, f.x, 1e-6); near(p.tz, f.z, 1e-6); near(p.ty, C.MENU_CAM_TARGET_Y);
    if (f.u > 0) sawGlide = true; else holdsSeen.add(f.k);
    assert.ok(p.py > 1, 'camera above floor');
    const ang = Math.atan2(d[2], d[0]);
    if (i === 0) { const e = ((C.MENU_ORBIT_START_DEG + (360 * dt) / C.MENU_ORBIT_PERIOD_S) * Math.PI) / 180; near(Math.atan2(Math.sin(ang - e), Math.cos(ang - e)), 0, 1e-9); }
    if (prev !== null) {
      let step = ang - prev; step = Math.atan2(Math.sin(step), Math.cos(step));
      near(step, (2 * Math.PI * dt) / C.MENU_ORBIT_PERIOD_S, 1e-9);
      maxStep = Math.max(maxStep, Math.abs(step));
      maxJump = Math.max(maxJump, Math.hypot(p.tx - prevT[0], p.tz - prevT[1]));
    }
    prev = ang; prevT = [p.tx, p.tz];
  }
  assert.ok(maxStep < 0.01, 'no orbit jump ' + maxStep);
  assert.ok(maxJump < 0.5, 'the look-at point glides, it never cuts: largest 0.1 s move ' + maxJump);
  assert.ok(sawGlide && holdsSeen.size === sch.stops.length, 'every stop was held and every hop glided');
  assert.equal(c.menuOrbitT > C.MENU_ORBIT_PERIOD_S, true);
  c.menuOrbitT = 0; // re-entry resets the orbit to the start angle
  c.menuCamera(0);
  const { p } = sent[sent.length - 1];
  near((Math.atan2(p.pz - p.tz, p.px - p.tx) * 180) / Math.PI, C.MENU_ORBIT_START_DEG, 1e-9);
  near(p.tx, sch.stops[0].pad.x); near(p.tz, sch.stops[0].pad.z);
});

test('menuCamera: with a 22 deg vertical FOV in portrait (0.46) the view is a ~3.1 m tall, ~1.4 m wide window; every tour stop is in frame at its hold, at every orbit angle', () => {
  const { c, C, sent } = make();
  const sch = schedule(c, C);
  const tanV = Math.tan((22 / 2) * Math.PI / 180);
  assert.ok(2 * C.MENU_CAM_DIST_M * tanV > 2.5 && 2 * C.MENU_CAM_DIST_M * tanV < 4, 'visible height at the target');
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const nrm = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };
  for (const st of sch.stops) {
    const row = C.CREATURES[st.i];
    for (const into of [0.5, 3, 6, 9.5]) { // seconds into this stop's hold: different orbit angles
      c.menuOrbitT = st.start + into - 0.001;
      c.menuCamera(0.001);
      const { p } = sent[sent.length - 1];
      near(p.tx, st.pad.x, 1e-9); near(p.tz, st.pad.z, 1e-9);
      const cam = [p.px, p.py, p.pz];
      const f = nrm(sub([p.tx, p.ty, p.tz], cam));
      const k = f[1];
      const up = nrm([-k * f[0], 1 - k * f[1], -k * f[2]]);
      const right = nrm([f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]]);
      const proj = (pt) => { const v = sub(pt, cam); const z = dot(v, f); return { x: dot(v, right) / (z * tanV * 0.46), y: dot(v, up) / (z * tanV) }; };
      for (const h of [row.floorY, row.floorY + 0.5 * row.scale]) {
        const q = proj([st.pad.x, h, st.pad.z]);
        assert.ok(Math.abs(q.x) < 1 && Math.abs(q.y) < 1, `${row.id} in frame ${q.x},${q.y} (${into} s into its hold)`);
      }
    }
  }
});

test('onUpdate: menu branch gated by menuShowing and not server, clamps dt to 0.1, spawns the creature; the intro code below still runs', () => {
  const body = between(GC, 'onUpdate(ev: OnWorldUpdateEventPayload): void {', 'const t = intro.t;');
  assert.match(body, /if \(this\.menuShowing && !NetworkingService\.get\(\)\.isServerContext\(\)\) \{/);
  assert.match(body, /this\.menuCamera\(Math\.min\(ev\.deltaTime, 0\.1\)\);/);
  assert.match(body, /this\.ensureMenuCreature\(\)\.catch\(/);
  assert.match(body, /const intro = this\.intro;\s+if \(intro === null\) return;/);
  assert.ok(!/menuLogPending/.test(body), 'the showing log moved to syncOnce');
});

test('build stamp: format kept', () => {
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
});

const BLEED = String.raw`Margin="(-\d+),(-?\d+),(-\d+),(-?\d+)"`;
const assertBleed = (m, what) => {
  assert.ok(Number(m[1]) <= -600 && Number(m[3]) <= -600, `${what} has full-bleed negative left/right margin (${m[1]}, ${m[3]})`);
};

test('XAML: main backdrop is see-through (alpha <= 0xB0), full-bleed, well-formed attribute spacing', () => {
  const m = XAML.match(new RegExp(String.raw`<!-- See-through[^>]*-->\s*<Rectangle ${BLEED} Fill="#([0-9A-F]{2})0B1020"(\s?)`));
  assert.ok(m, 'backdrop rectangle found');
  const a = parseInt(m[5], 16);
  assert.ok(a > 0 && a <= 0xb0, 'alpha ' + m[5]);
  assertBleed(m, 'backdrop');
  assert.equal(m[6], ' ', 'whitespace between Fill and the next attribute (XML well-formedness)');
});

test('XAML: every attribute is separated from the previous one by whitespace (whole file)', () => {
  const bad = [...XAML.matchAll(/="[^"]*"[A-Za-z:]/g)];
  assert.deepEqual(bad.map((x) => x[0]), []);
});

test('XAML: scrimmage and options dim rectangles are darker than the backdrop, full-bleed, first child of the Grid with the same visibility binding', () => {
  const back = parseInt(XAML.match(/<!-- See-through[^>]*-->\s*<Rectangle Margin="[^"]*" Fill="#([0-9A-F]{2})/)[1], 16);
  for (const name of ['showScrimmage', 'showOptions']) {
    const m = XAML.match(new RegExp(String.raw`<Grid Visibility="\{Binding ${name}, Converter=\{StaticResource BoolToVis\}\}">\s*<Rectangle ${BLEED} Fill="#([0-9A-F]{2})0B1020" HorizontalAlignment="Stretch" VerticalAlignment="Stretch" IsHitTestVisible="False"/>`));
    assert.ok(m, name + ' dim rectangle is the first child of its Grid');
    const a = parseInt(m[5], 16);
    assert.ok(a > back && a <= 0xff, `${name} alpha ${m[5]} > backdrop`);
    assertBleed(m, name + ' dim');
  }
  const mainGrid = XAML.match(/<Grid Visibility="\{Binding showMain, Converter=\{StaticResource BoolToVis\}\}">\s*<(\w+)/);
  assert.notEqual(mainGrid[1], 'Rectangle', 'main screen has no extra dim');
});

const ASSETS = read('scripts/DcAssets.ts');
const MENU_TS = read('scripts/DcMenu.ts');
const REFS = JSON.parse(read('.genstudio_asset_refs.json'));

test('assets: title_logo registered in DC_TEXTURES with the neighbours\' exact format, matches the asset refs package', () => {
  const m = ASSETS.match(/^  title_logo: new TextureAsset\("(trashbyrdsteam\/title_logo_png_[0-9a-f]{8}@title_logo\.png)"\),$/m);
  assert.ok(m, 'entry found');
  const [pkg] = m[1].split('@')[0].split('/').slice(1);
  const ref = JSON.stringify(REFS).includes(`"packageName":"${pkg}"`) || JSON.stringify(REFS, null, 2).includes(`"packageName": "${pkg}"`);
  assert.ok(ref, 'package name present in .genstudio_asset_refs.json');
  assert.match(ASSETS, /^  steps: new TextureAsset\("trashbyrdsteam\/steps_png_[0-9a-f]{8}@steps\.png"\),$/m, 'neighbour format');
});

test('DcMenu.ts: titleLogo view-model field typed Maybe<TextureAsset>, assigned dcTexture("uia_title_logo") in onStart, imports used and consistent with DcHud', () => {
  assert.match(MENU_TS, /public titleLogo: Maybe<TextureAsset> = null;/);
  assert.match(MENU_TS, /this\.viewModel\.titleLogo = dcTexture\('uia_title_logo'\);/);
  assert.match(MENU_TS, /^import type \{Maybe, TextureAsset\} from 'meta\/worlds';$/m);
  assert.match(MENU_TS, /^import \{dcTexture\} from '\.\/DcAssets';$/m);
  assert.match(HUD, /^import type \{Maybe, OnWorldUpdateEventPayload, TextureAsset\} from 'meta\/worlds';$/m);
  assert.match(HUD, /^import \{dcTexture\} from '\.\/DcAssets';$/m);
  assert.ok(!/from '\.\/DcHud'/.test(ASSETS + MENU_TS), 'no import cycle through DcHud');
});

test('XAML: title is an Image bound to titleLogo (no leftover text title), clear of the Play button', () => {
  const main = between(XAML, '<!-- Main screen', '</Grid>');
  const m = main.match(/<Image Margin="(\d+),(\d+),0,0" Width="(\d+)" Height="(\d+)"[^>]*Source="\{Binding titleLogo\}"[^>]*Stretch="Uniform"[^>]*IsHitTestVisible="False"\/>/);
  assert.ok(m, 'logo image found');
  assert.ok(!/Text="Doublecrossery"/.test(XAML), 'old text title removed');
  const bottom = +m[2] + +m[4];
  const play = main.match(/<Button[^>]*Margin="(\d+),(\d+),0,0" Width="(\d+)" Height="(\d+)"[^>]*\s+Command="\{Binding events\.onDungeonRun\}"/);
  assert.ok(play, 'play button found');
  assert.ok(bottom <= +play[2], `logo bottom ${bottom} above play top ${play[2]}`);
  assert.ok(+m[1] + +m[3] <= 1080, 'logo within the 1080 wide canvas');
});

const MAIN_TEX = { playBtnImg: 'uia_btn_play_b', scrimmageBtnImg: 'uia_btn_scrimmage', optionsBtnImg: 'uia_btn_options' };
const MAIN_BTNS = [['events.onDungeonRun', 'playBtnImg', 'menu_btn_play'], ['events.onScrimmage', 'scrimmageBtnImg', 'menu_btn_scrimmage'], ['events.onOptions', 'optionsBtnImg', 'menu_btn_options']];
const mainButtons = () => [...between(XAML, '<!-- Main screen', '</Grid>').matchAll(/<Button(?=[\s>])[^>]*\/>|<Button(?=[\s>])[^>]*[^\/]>[\s\S]*?<\/Button>/g)].map((m) => m[0]);

const MAIN_STYLES = { 'events.onDungeonRun': 'DcPaintPlay', 'events.onScrimmage': 'DcPaintScrimmage', 'events.onOptions': 'DcPaintOptions' };

test('XAML: the three main buttons are empty, keep their Command, and their own style binds the normal and pressed images', () => {
  const btns = mainButtons();
  assert.ok(btns.length >= 3, 'at least the three main buttons (achievements/leaderboard buttons may follow)');
  assert.doesNotMatch(XAML, /DcSwapBtn/, 'old swap style removed');
  for (const [cmd, field] of MAIN_BTNS) {
    const b = btns.find((x) => x.includes(`Command="{Binding ${cmd}}"`));
    assert.ok(b, `button for ${cmd}`);
    const styleName = MAIN_STYLES[cmd];
    assert.ok(b.includes(`Style="{StaticResource ${styleName}}"`), `${cmd} uses ${styleName}`);
    assert.ok(!/<Image|<TextBlock/.test(b), `${cmd} is an empty button (no Image or TextBlock content)`);
    const st = between(XAML, `<Style x:Key="${styleName}"`, '</Style>');
    const pressed = field.replace('BtnImg', 'BtnPressedImg');
    assert.match(st, new RegExp(String.raw`<Image x:Name="Down" Source="\{Binding ${pressed}\}"[^>]*Opacity="0"`), `${styleName} pressed field`);
    assert.match(st, new RegExp(String.raw`<Image x:Name="Up" Source="\{Binding ${field}\}"`), `${styleName} normal field`);
    assert.match(st, /<Trigger Property="IsPressed" Value="True">/);
    assert.match(st, /TargetName="Up" Property="Opacity" Value="0"/);
    assert.match(st, /TargetName="Down" Property="Opacity" Value="1"/);
  }
});

test('XAML: DcImgBtn has a transparent hit Grid, a press ScaleTransform trigger and no Border', () => {
  const st = between(XAML, '<Style x:Key="DcImgBtn"', '</Style>');
  assert.match(st, /<Grid x:Name="Root" Background="#01000000"/);
  assert.match(st, /<ScaleTransform x:Name="Scale"/);
  assert.match(st, /<Trigger Property="IsPressed" Value="True">/);
  assert.match(st, /TargetName="Scale" Property="ScaleX"/);
  assert.match(st, /TargetName="Scale" Property="ScaleY"/);
  assert.ok(!/<Border/.test(st), 'no Border');
});

test('DcAssets: menu button textures match the format and .genstudio_asset_refs.json', () => {
  const refs = JSON.parse(fs.readFileSync(new URL('../.genstudio_asset_refs.json', import.meta.url), 'utf8')).entries;
  for (const [, , name] of MAIN_BTNS) {
    const m = ASSETS.match(new RegExp(String.raw`^  ${name}: new TextureAsset\("trashbyrdsteam/(${name}_png_[0-9a-f]{8})@${name}\.png"\),$`, 'm'));
    assert.ok(m, `${name} registry entry`);
    assert.ok(refs.some((e) => e.packageName === m[1] && e.packagedFileName === `${name}.png` && e.assetType === 'texture'), `${name} in refs`);
  }
});

test('DcMenu.ts: playBtnImg / scrimmageBtnImg / optionsBtnImg declared and assigned via dcTexture', () => {
  for (const [, field] of MAIN_BTNS) {
    const name = MAIN_TEX[field];
    assert.ok(MENU_TS.includes(`public ${field}: Maybe<TextureAsset> = null;`), `${field} declared`);
    assert.ok(MENU_TS.includes(`this.viewModel.${field} = dcTexture('${name}');`), `${field} assigned`);
    assert.ok(new RegExp(`^  ${name}: new TextureAsset\\(`, 'm').test(ASSETS), `${name} key exists in DcAssets`);
  }
});
