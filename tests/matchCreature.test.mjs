import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createLessonMatch } from '../scripts/core/runData.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';

// art-15: during a match the single minotaur stands on the creature pad of its home chamber (first of CREATURE_HOME_KEYS on the dealt board).
// After a board intro it waits CREATURE_DROP_DELAY_S once the home tile has settled, falls from CREATURE_DROP_HEIGHT_M, bounces once and rests.
// DcGameComponent.ts imports meta/worlds so it cannot be loaded: constants and methods are lifted by text (as menu-bg-verify does) and run on stubs.
// Not exercisable here: the intro tick itself (tile drops, INTRO_MAX_S snapping, doneAt/settle) is not lifted, so intro.done / intro.snapped / endIntro
// are driven by hand (stopIntro, endIntro, snapTiles and onIntroAbort ARE the real source); the real Studio spawn, audio and haptics are stubs (dcFeedback is recorded).
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const GC = read('scripts/DcGameComponent.ts');
const HUD = read('scripts/DcHud.ts');
const MENU = read('scripts/DcMenu.ts');
const between = (src, from, to) => {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `section ${from} .. ${to}`);
  return src.slice(a, b);
};
const near = (x, y, e = 1e-9) => assert.ok(Math.abs(x - y) < e, `${x} vs ${y}`);
const CONST_SRC = between(GC, '// Main-menu backdrop:', '// Intro camera tuning');
const METHODS_SRC = between(GC, '/** Menu entered', '/** HUD: a new board is starting');
const INTRO_START_SRC = between(GC, '@subscribe(DcIntroStartEvent', '/** The HUD menu / watchdog aborts');
const INTRO_ABORT_SRC = between(GC, '@subscribe(DcIntroAbortEvent', '/** Spawns the dust puffs');
const STOP_SRC = between(GC, '  private snapTiles(', '  @subscribe(OnWorldUpdateEvent');
const ONUPDATE_HEAD = between(GC, 'onUpdate(ev: OnWorldUpdateEventPayload): void {', '    const intro = this.intro;\n    if (intro === null) return;');
const RELEASE_SRC = between(GC, '  private releaseSlot(', '  /** Shows a liquid slab');
const WANTED_SRC = between(GC, '  private wantedKey(', '  /** Puts a slot\'s tile back');
const MOCK_SRC = between(GC, 'function mockTileFor', 'type SpawnedTile');
const SLOT_TO_SPACE_SRC = between(HUD, 'function boardRows', '/** Column and row of an XAML slot').replace(/^export /gm, '');
const TEMPLATE_KEYS = [...between(GC, 'const TEMPLATES:', '\n};').matchAll(/^ {2}([a-z]+): /gm)].map((m) => m[1]);
const NAMES = ['MENU_MINOTAUR_SLOT', 'MENU_CREATURE_LOCAL_X', 'MENU_CREATURE_YAW_DEG', 'MENU_FLOOR_Y', 'MENU_CREATURE_TEMPLATE', 'CREATURE_HOME_KEYS',
  'CREATURE_DROP_DELAY_S', 'CREATURE_DROP_HEIGHT_M', 'CREATURE_DROP_FALL_S', 'CREATURE_BOUNCE_PEAK_M', 'CREATURE_BOUNCE_S'];

class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
class TemplateAsset { constructor(path) { this.path = path; } }
const PARK = 5000;
const SLOTS = 20;
// Stub layout depends on aspect so an aspect change is observable. Left column (slots 0..9) is flipped.
const slotXform = (aspect, slot) => ({ x: (slot < 10 ? -2.5 : 2.5) * aspect, z: (slot % 10) * 1.1 + aspect, flipped: slot < 10 });
// Test-side copies of the spec numbers (checked against the source constants in the first test).
const DELAY = 0.25, HEIGHT = 3.0, FALL = 0.4, PEAK = 0.1, BOUNCE = 0.18, TOTAL = DELAY + FALL + BOUNCE;
// Independent expectation of the lift at `e` seconds after the delay.
const expLift = (e) => {
  if (e < FALL) return HEIGHT * (1 - (e / FALL) * (e / FALL));
  const u = (e - FALL) / BOUNCE;
  return u >= 1 ? 0 : PEAK * 4 * u * (1 - u);
};

function make({ spawn } = {}) {
  const logs = [];
  const creatureSpawns = [];
  const feedback = [];
  const events = [];
  const camera = { aspectRatio: 0.46 };
  const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
  const parts = [METHODS_SRC, INTRO_START_SRC, INTRO_ABORT_SRC, STOP_SRC, RELEASE_SRC, WANTED_SRC].map(stripDecorators).join('\n');
  const body = stripTypeScriptTypes(`class X {\n${parts}\n${ONUPDATE_HEAD}\n  }\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '');
  const src = `class H {
    menuShowing = true; menuCreature = null; menuCreatureSpawning = false; menuCreatureTried = false; menuCreaturePlaced = false; menuOrbitT = 0; menuLogPending = true;
    matchCreatureLog = ''; tiles = []; pool = {}; slabs = []; slabPool = [[], [], [], []]; spaceKeys = []; keysSig = ''; syncing = false; intro = null; boardLen = 20;
    spawnFailed = []; quickLandings = 0; poseActive = false; syncRequests = 0;
    creatureDropState = 0; creatureDropT = 0; creatureDropSlot = -1; creatureLandSent = false;
    ensureTray() { return Promise.resolve(); } ensureDustPool() { return Promise.resolve(); } logFxFailure() {} releasePose() {} parkDust() {}
    requestTileSync() { this.syncRequests++; } checkMenuReady() {} sendPose() {}
    ${body}
  }
  return H;`;
  const consts = stripTypeScriptTypes(CONST_SRC);
  const names = ['Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'TransformComponent', 'NetworkMode', 'PARK_X', 'TILE_Y', 'SLOT_COUNT',
    'CameraService', 'tileSlotTransform', 'TILE_BOARD_MOCK', 'REAL_TILES_ENABLED', 'TEMPLATES', 'MENU_TILE_KEYS_UNUSED', 'console', 'dcFeedback', 'EventService', 'DcIntroDoneEvent'];
  const helpers = `const SLOT_ROWS = 10;\n${stripTypeScriptTypes(SLOT_TO_SPACE_SRC)}\n${stripTypeScriptTypes(MOCK_SRC)}`;
  const factory = new Function(...names, `${consts}\n${helpers}\n${src.replace('return H;', '')}\nreturn {H, C: {${NAMES.join(',')}}};`);
  const world = {
    spawnTemplate: async (opts) => {
      creatureSpawns.push(opts);
      if (spawn) return spawn(opts);
      const tf = { worldPosition: opts.position, worldRotation: opts.rotation };
      return { valid: true, tf, getComponent: () => tf };
    },
  };
  const templates = Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, {}]));
  const { H, C } = factory(Vec3, Quaternion, TemplateAsset, { get: () => ({ isServerContext: () => false }) }, { get: () => world }, class TransformComponent {},
    { LocalOnly: 'LocalOnly' }, PARK, 0, SLOTS, { get: () => camera }, slotXform, true, true, templates, null, { log: (m) => logs.push(m) },
    (name, opts) => feedback.push({ name, opts }), { sendLocally: (e, p) => events.push({ e, p }) }, 'DcIntroDoneEvent');
  const c = new H();
  return { c, C, logs, camera, creatureSpawns, feedback, events, tf: () => c.menuCreature.tf };
}

// A dealt tile in `slot` (slot == space on the 20-chamber board); entity present unless `entity` is false (keys wanted but tile still spawning).
const tileAt = (c, slot, key, entity = true) => {
  c.spaceKeys[slot] = key;
  if (!entity) return;
  const tf = { worldPosition: new Vec3(0, 0, 0) };
  c.tiles[slot] = { key, entity: { valid: true, getComponent: () => tf } };
};
const parked = (c) => c.menuCreature.tf.worldPosition.x === PARK;
const frame = (c, dt = 0.016) => c.onUpdate({ deltaTime: dt });
const settle = async (c) => { await c.ensureMenuCreature(); }; // spawn finished
const creatureLogs = (logs) => logs.filter((l) => l.startsWith('[DcCreature]'));
const landed = (t) => t.feedback.filter((f) => f.name === 'introTileLanded');
const startIntro = (c, full = true, keysIn = true) => { c.onIntroStart({ full }); c.intro.keysIn = keysIn; };
const matchSetup = async (full = true) => {
  const t = make();
  t.c.menuShowing = false;
  await settle(t.c);
  startIntro(t.c, full);
  return t;
};
const floorY = (C) => 0 + C.MENU_FLOOR_Y;
// expected pad maths, independent of the component
const expectPad = (C, aspect, slot) => {
  const p = slotXform(aspect, slot);
  const yaw = p.flipped ? Math.PI : 0;
  return { x: p.x + C.MENU_CREATURE_LOCAL_X * Math.cos(yaw), z: p.z - C.MENU_CREATURE_LOCAL_X * Math.sin(yaw), yaw };
};
const assertOnPad = (c, C, aspect, slot) => {
  const e = expectPad(C, aspect, slot);
  const tf = c.menuCreature.tf;
  near(tf.worldPosition.x, e.x); near(tf.worldPosition.z, e.z);
  assert.equal(tf.worldPosition.y, floorY(C), 'floor height exactly');
  near(tf.worldRotation.angle, e.yaw + (C.MENU_CREATURE_YAW_DEG * Math.PI) / 180);
  assert.equal(tf.worldRotation.axis, Vec3.up);
  const m = c.creaturePad(slot);
  near(m.x, e.x); near(m.z, e.z); near(m.yaw, e.yaw);
};
// Runs frames with the given dts. `before(i, T)` runs ahead of frame i. Samples: T = drop clock (sum of clamped dt since arming, accumulated like the component), pose and feedback count.
function run(t, dts, { before } = {}) {
  const { c, camera } = t;
  const out = [];
  let T = 0;
  dts.forEach((dt, i) => {
    if (before) before(i, T);
    if (c.creatureDropState === 1 || c.intro?.done?.some((d) => d)) T += Math.min(dt, 0.1);
    frame(c, dt);
    const pos = c.menuCreature.tf.worldPosition;
    out.push({ i, dt, T, parked: pos.x === PARK, x: pos.x, y: pos.y, z: pos.z, angle: c.menuCreature.tf.worldRotation?.angle, aspect: camera.aspectRatio, fb: landed(t).length, state: c.creatureDropState });
  });
  return out;
}
// Deterministic uneven frame times, including values above the 0.1 clamp.
const UNEVEN = [0.1, 0.016, 0.033, 0.5, 0.007, 0.05, 0.1, 0.02, 0.012, 0.09, 0.004, 0.06, 0.1, 0.025];
const unevenDts = (n) => Array.from({ length: n }, (_, i) => UNEVEN[i % UNEVEN.length]);
const fixedDts = (n, dt) => Array.from({ length: n }, () => dt);

test('constants and wiring: CREATURE_* values; onUpdate match branch passes the clamped dt to matchCreature; BULLS_HALL_KEY is gone', () => {
  const { C } = make();
  assert.deepEqual(C.CREATURE_HOME_KEYS, ['bullshall', 'fightingpit', 'hornedthrone', 'mazegate', 'warroom']);
  assert.equal(C.CREATURE_DROP_DELAY_S, DELAY);
  assert.equal(C.CREATURE_DROP_HEIGHT_M, HEIGHT);
  assert.equal(C.CREATURE_DROP_FALL_S, FALL);
  assert.equal(C.CREATURE_BOUNCE_PEAK_M, PEAK);
  assert.equal(C.CREATURE_BOUNCE_S, BOUNCE);
  assert.ok(!GC.includes('BULLS_HALL_KEY'));
  assert.match(ONUPDATE_HEAD, /else if \(!this\.menuShowing && !NetworkingService\.get\(\)\.isServerContext\(\)\) \{\s+this\.ensureMenuCreature\(\)\.catch\(\(\) => undefined\);\s+this\.matchCreature\(Math\.min\(ev\.deltaTime, 0\.1\)\);/);
  assert.ok(HUD.includes("const BUILD_STAMP = '2026-12-16-art-15';"));
  // the lifted helper agrees with the real slot mapping of the 20-chamber board (slot == space)
  const { c } = make();
  c.menuShowing = false;
  c.spaceKeys = Array.from({ length: 20 }, (_, s) => (s === 18 ? 'fightingpit' : ''));
  assert.equal(c.wantedKey(20, 18).key, 'fightingpit');
});

test('(a) menu unchanged: menuMinotaur equals creaturePad(MENU_MINOTAUR_SLOT); menuCamera and the menu onUpdate branch place it there at floor height, no drop, no sound', async () => {
  const t = make();
  const { c, C, camera } = t;
  assert.deepEqual(c.menuMinotaur(), c.creaturePad(C.MENU_MINOTAUR_SLOT));
  await settle(c);
  tileAt(c, C.MENU_MINOTAUR_SLOT, 'bullshall');
  c.menuCamera(0.016);
  assertOnPad(c, C, 0.46, C.MENU_MINOTAUR_SLOT);
  camera.aspectRatio = 1.2;
  c.menuCamera(0.016);
  assertOnPad(c, C, 1.2, C.MENU_MINOTAUR_SLOT);
  c.menuShowing = true; frame(c);
  assertOnPad(c, C, 1.2, C.MENU_MINOTAUR_SLOT);
  assert.equal(c.creatureDropState, 0);
  assert.equal(t.feedback.length, 0);
});

for (const [name, slot] of [['left column (flipped)', 3], ['right column', 13]]) {
  test(`(b) match, bullshall in ${name} slot ${slot}, no intro: placed straight at rest on that pad, follows aspect change, logs key`, async () => {
    const t = make();
    const { c, C, camera, logs } = t;
    c.menuShowing = false;
    await settle(c);
    assert.ok(parked(c), 'spawned parked');
    frame(c); // no tile yet
    assert.ok(parked(c));
    tileAt(c, slot, 'bullshall');
    frame(c);
    assertOnPad(c, C, 0.46, slot);
    assert.equal(c.menuCreaturePlaced, true);
    camera.aspectRatio = 1.4;
    frame(c);
    assertOnPad(c, C, 1.4, slot);
    camera.aspectRatio = 0.1; // clamped to 0.3
    frame(c);
    assertOnPad(c, C, 0.3, slot);
    assert.equal(slotXform(0.3, slot).flipped, slot < 10);
    assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked', `[DcCreature] minotaur slot=${slot} key=bullshall`]);
    assert.equal(t.feedback.length, 0, 'no drop, no sound');
  });
}

test('(b) a non-home tile never attracts the creature; the menu slot number is irrelevant in a match', async () => {
  const { c, C } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, C.MENU_MINOTAUR_SLOT, 'goblinpit');
  tileAt(c, 12, 'tollgate');
  frame(c);
  assert.ok(parked(c));
});

test('(c) board with none of the five home chambers: stays at PARK_X, logs parked once, no per-frame transform writes', async () => {
  const { c, logs } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 2, 'goblinpit');
  let writes = 0;
  const tf = c.menuCreature.tf;
  let pos = tf.worldPosition;
  Object.defineProperty(tf, 'worldPosition', { get: () => pos, set: (v) => { writes++; pos = v; } });
  for (let i = 0; i < 5; i++) frame(c);
  assert.equal(pos.x, PARK);
  assert.equal(writes, 0);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked']);
});

test('(c) the home chamber leaving the board parks a placed creature', async () => {
  const { c } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 4, 'bullshall');
  frame(c);
  assert.ok(!parked(c));
  c.releaseSlot(4);
  frame(c);
  assert.ok(parked(c));
  assert.equal(c.menuCreaturePlaced, false);
});

test('(d) intro: parked until the home slot is done; no tile entity never places; a done tile starts the delay (still parked, no log), then the drop', async () => {
  const { c, C, logs } = await matchSetup();
  const slot = 6;
  frame(c);
  assert.ok(parked(c));
  // done flag set but the tile entity does not exist (spawn failed / not yet): still parked, drop not started
  tileAt(c, slot, 'bullshall', false);
  c.intro.done[slot] = true;
  c.matchCreature(0.016);
  assert.ok(parked(c), 'no tile entity: never placed');
  assert.equal(c.creatureDropState, 0);
  // tile exists but still dropping
  tileAt(c, slot, 'bullshall');
  c.intro.done[slot] = false;
  for (let i = 0; i < 10; i++) c.matchCreature(0.016);
  assert.ok(parked(c), 'dropping: parked');
  assert.equal(c.creatureDropState, 0);
  assert.deepEqual(creatureLogs(logs), [], 'no verdict mid-intro');
  // settled: the delay runs first, still parked and silent
  c.intro.done[slot] = true;
  c.matchCreature(0.016);
  assert.equal(c.creatureDropState, 1);
  assert.ok(parked(c), 'delay beat: parked');
  assert.deepEqual(creatureLogs(logs), []);
  for (let i = 0; i < 80; i++) c.matchCreature(0.016);
  assertOnPad(c, C, 0.46, slot);
  assert.deepEqual(creatureLogs(logs), [`[DcCreature] minotaur slot=${slot} key=bullshall`]);
});

test('(d) another slot finishing does not start the creature on a still-dropping home tile', async () => {
  const { c } = await matchSetup();
  tileAt(c, 1, 'tollgate'); tileAt(c, 9, 'bullshall');
  c.intro.done[1] = true;
  for (let i = 0; i < 100; i++) c.matchCreature(0.016);
  assert.ok(parked(c));
  assert.equal(c.creatureDropState, 0);
});

test('(e) new deal: onIntroStart re-parks, the creature then drops onto the new slot; the log repeats for the new board', async () => {
  const { c, C, logs } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 3, 'bullshall');
  frame(c);
  assertOnPad(c, C, 0.46, 3);
  startIntro(c, true, false);
  assert.equal(c.matchCreatureLog, '');
  assert.equal(c.tiles[3], undefined, 'old tile released');
  frame(c);
  assert.ok(parked(c), 're-parked on the new deal');
  c.intro.keysIn = true;
  tileAt(c, 14, 'bullshall');
  c.intro.done[14] = true;
  for (let i = 0; i < 70; i++) frame(c);
  assertOnPad(c, C, 0.46, 14);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=3 key=bullshall', '[DcCreature] minotaur slot=14 key=bullshall']);
});

test('(e) leaving to the menu then back: matchCreatureLog reset by leaveMenu; creature parked', async () => {
  const { c, C } = make();
  await settle(c);
  tileAt(c, C.MENU_MINOTAUR_SLOT, 'bullshall');
  c.menuCamera(0.016);
  assert.ok(!parked(c));
  c.matchCreatureLog = 'slot=5';
  c.leaveMenu(false);
  assert.equal(c.matchCreatureLog, '');
  assert.ok(parked(c));
});

test('(f) template spawned at most once across menu -> match -> menu -> match, and when the match starts without the menu spawning it', async () => {
  const a = make();
  frame(a.c); // menu frame starts the spawn
  await a.c.ensureMenuCreature();
  await new Promise((r) => setImmediate(r));
  assert.equal(a.creatureSpawns.length, 1);
  a.c.leaveMenu(false);
  for (let i = 0; i < 3; i++) frame(a.c);
  a.c.menuShowing = true; frame(a.c);
  a.c.leaveMenu(false);
  frame(a.c); frame(a.c);
  await new Promise((r) => setImmediate(r));
  assert.equal(a.creatureSpawns.length, 1);
  assert.equal(a.logs.filter((l) => l === '[DcMenuBg] creature spawned').length, 1);
  const b = make();
  b.c.menuShowing = false;
  frame(b.c); frame(b.c); frame(b.c);
  await new Promise((r) => setImmediate(r));
  assert.equal(b.creatureSpawns.length, 1);
  assert.ok(b.c.menuCreature !== null);
  assert.ok(parked(b.c));
  tileAt(b.c, 7, 'bullshall');
  frame(b.c);
  assertOnPad(b.c, b.C, 0.46, 7);
  frame(b.c);
  assert.equal(b.creatureSpawns.length, 1);
  const d = make();
  d.c.menuShowing = false;
  tileAt(d.c, 7, 'bullshall');
  assert.doesNotThrow(() => d.c.matchCreature(0.016));
  assert.equal(d.c.menuCreaturePlaced, false);
  // a drop that runs before the spawn finishes does not throw either (placeCreature is a no-op until the entity exists)
  const e = make();
  e.c.menuShowing = false;
  startIntro(e.c);
  tileAt(e.c, 7, 'bullshall');
  e.c.intro.done[7] = true;
  for (let i = 0; i < 80; i++) assert.doesNotThrow(() => e.c.matchCreature(0.016));
});

for (const mode of ['throw', 'invalid']) {
  test(`(g) failed spawn (${mode}): only logs, never throws in the per-frame path, not retried`, async () => {
    const { c, logs, creatureSpawns } = make({ spawn: async () => { if (mode === 'throw') throw new Error('nope'); return { valid: false }; } });
    c.menuShowing = false;
    tileAt(c, 4, 'bullshall');
    assert.doesNotThrow(() => frame(c));
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 4; i++) assert.doesNotThrow(() => frame(c));
    await new Promise((r) => setImmediate(r));
    assert.equal(creatureSpawns.length, 1, 'no retry');
    assert.equal(c.menuCreature, null);
    assert.equal(c.menuCreaturePlaced, false);
    assert.ok(logs.includes(mode === 'throw' ? '[DcMenuBg] creature failed nope' : '[DcMenuBg] creature failed entity not valid'));
    assert.ok(creatureLogs(logs).length <= 1);
  });
}

test('(h) log lines appear at most once per board: slot verdict once over many frames; parked once; none while syncing; none while the intro runs; a new board logs again', async () => {
  const { c, logs } = make();
  c.menuShowing = false;
  await settle(c);
  c.syncing = true;
  frame(c);
  assert.deepEqual(creatureLogs(logs), [], 'no parked verdict while a sync is in flight');
  c.syncing = false;
  for (let i = 0; i < 6; i++) frame(c);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked']);
  tileAt(c, 2, 'bullshall');
  for (let i = 0; i < 6; i++) frame(c);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked', '[DcCreature] minotaur slot=2 key=bullshall']);
  startIntro(c); // new board, same verdict again allowed once
  tileAt(c, 2, 'bullshall');
  c.intro.done[2] = true;
  for (let i = 0; i < 100; i++) frame(c);
  assert.equal(creatureLogs(logs).filter((l) => l === '[DcCreature] minotaur slot=2 key=bullshall').length, 2);
  // board 2 has no home chamber: parked verdict only after the intro ends, once
  const n = make();
  n.c.menuShowing = false; await settle(n.c);
  startIntro(n.c);
  for (let i = 0; i < 3; i++) n.c.matchCreature(0.016);
  assert.deepEqual(creatureLogs(n.logs), [], 'no parked verdict during the intro');
  n.c.intro = null;
  for (let i = 0; i < 3; i++) n.c.matchCreature(0.016);
  assert.deepEqual(creatureLogs(n.logs), ['[DcCreature] minotaur parked']);
});

// ---------------------------------------------------------------- (i) home priority
const KEYS5 = ['bullshall', 'fightingpit', 'hornedthrone', 'mazegate', 'warroom'];
test('(i) home priority over all 32 subsets of the five keys: the first present in bullshall > fightingpit > hornedthrone > mazegate > warroom wins; none parks', async () => {
  // distinct slots across both columns, deliberately in REVERSE priority order so slot order cannot explain the result
  const SLOT_OF = { bullshall: 17, fightingpit: 12, hornedthrone: 8, mazegate: 3, warroom: 1 };
  for (let mask = 0; mask < 32; mask++) {
    const present = KEYS5.filter((_, i) => mask & (1 << i));
    const t = make();
    t.c.menuShowing = false;
    await settle(t.c);
    tileAt(t.c, 19, 'goblinpit'); // a bystander
    for (const k of present) tileAt(t.c, SLOT_OF[k], k);
    frame(t.c);
    const label = `subset [${present}]`;
    if (present.length === 0) {
      assert.ok(parked(t.c), label);
      assert.deepEqual(creatureLogs(t.logs), ['[DcCreature] minotaur parked'], label);
    } else {
      const want = present[0];
      assert.equal(t.c.creatureHome().key, want, label);
      assert.equal(t.c.creatureHome().slot, SLOT_OF[want], label);
      assertOnPad(t.c, t.C, 0.46, SLOT_OF[want]);
      assert.deepEqual(creatureLogs(t.logs), [`[DcCreature] minotaur slot=${SLOT_OF[want]} key=${want}`], label);
    }
  }
});

test('(i) a higher-priority chamber that is dealt but still spawning keeps the creature parked; it never falls back to a lower one', async () => {
  const { c, C, logs } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 5, 'warroom');
  tileAt(c, 9, 'fightingpit');
  tileAt(c, 14, 'bullshall', false); // wanted, no entity yet
  for (let i = 0; i < 5; i++) frame(c);
  assert.equal(c.creatureHome().key, 'bullshall');
  assert.ok(parked(c), 'not on warroom or fightingpit while bullshall spawns');
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked'].slice(0, 1));
  tileAt(c, 14, 'bullshall'); // spawned
  frame(c);
  assertOnPad(c, C, 0.46, 14);
});

test('(i) the same key twice: the lowest slot gets the creature', async () => {
  const { c, C } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 15, 'mazegate'); tileAt(c, 6, 'mazegate');
  frame(c);
  assertOnPad(c, C, 0.46, 6);
});

test('(i) the guided lesson board (LESSON_BOARD from real data): Fighting Pit is space/slot 18 and is the creature home (no Bull\'s Hall, War Room loses to Fighting Pit); drops onto slot 18', async () => {
  const lesson = createLessonMatch();
  const names = buildMatchView(lesson.game, 0).spaces.map((s) => s.name);
  assert.equal(names.length, 20);
  const validKeys = [...between(MENU, 'const TILE_TEMPLATE_KEYS', '];').matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  const keyOf = (n) => { const k = n.toLowerCase().replace(/[^a-z]/g, ''); return validKeys.includes(k) ? k : ''; };
  const keys = names.map(keyOf);
  assert.equal(keys.indexOf('fightingpit'), 18);
  assert.equal(keys.indexOf('warroom'), 17);
  for (const k of ['bullshall', 'hornedthrone', 'mazegate']) assert.equal(keys.indexOf(k), -1, `${k} not on the lesson board`);
  const { c, C, logs, feedback } = await matchSetup();
  c.spaceKeys = keys; // what DcTileKeysEvent delivers
  for (let s = 0; s < 20; s++) {
    const w = c.wantedKey(20, s);
    if (w && w.real) tileAt(c, s, w.key);
  }
  assert.equal(c.creatureHome().slot, 18);
  assert.equal(c.creatureHome().key, 'fightingpit');
  // slot 17 (War Room) settling first does not start anything; only the home slot does
  c.intro.done[17] = true;
  for (let i = 0; i < 100; i++) frame(c);
  assert.ok(parked(c));
  c.intro.done[18] = true;
  for (let i = 0; i < 80; i++) frame(c);
  assertOnPad(c, C, 0.46, 18);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=18 key=fightingpit']);
  assert.equal(feedback.filter((f) => f.name === 'introTileLanded').length, 1);
});

// ---------------------------------------------------------------- (j) drop timeline
// Full and quick intros, 60 fps and uneven frame times.
for (const full of [true, false]) {
  for (const [rate, mk] of [['60 fps', () => fixedDts(70, 1 / 60)], ['uneven 4-100 ms (with a 0.5 s hitch, clamped to 0.1)', () => unevenDts(40)]]) {
    test(`(j) drop timeline, ${full ? 'full' : 'quick'} intro, ${rate}: parked delay, t-squared fall 3.0 -> 0, one bounce, rest exactly on the pad, never below the floor`, async () => {
      const t = await matchSetup(full);
      const { c, C } = t;
      const slot = 13;
      tileAt(c, slot, 'bullshall');
      c.intro.done[slot] = true; // home tile has settled before the first sampled frame
      const dts = mk();
      const s = run(t, dts);
      const floor = floorY(C);
      let prevLift = Infinity;
      let sawBounce = false, sawFall = false, restAt = -1;
      for (const r of s) {
        const e = r.T - DELAY;
        if (e < 0) {
          assert.ok(r.parked, `frame ${r.i}: parked during the ${DELAY} s delay (T=${r.T})`);
          assert.equal(r.fb, 0);
          continue;
        }
        assert.ok(!r.parked, `frame ${r.i}: on the pad after the delay`);
        assert.ok(r.y >= floor, `frame ${r.i}: never below the pad floor (${r.y} < ${floor})`);
        const lift = r.y - floor;
        near(lift, expLift(e), 1e-9);
        const pad = expectPad(C, 0.46, slot);
        near(r.x, pad.x); near(r.z, pad.z);
        if (e < FALL) {
          sawFall = true;
          assert.ok(lift <= prevLift + 1e-12, `frame ${r.i}: fall is monotonically decreasing`);
          assert.ok(lift <= HEIGHT + 1e-12);
          assert.equal(r.fb, 0, 'no touchdown sound before touchdown');
          prevLift = lift;
        } else {
          assert.equal(r.fb, 1, `frame ${r.i}: touchdown sound sent at/after touchdown`);
          if (e < FALL + BOUNCE) { sawBounce = true; assert.ok(lift <= PEAK + 1e-12); }
        }
        if (e >= FALL + BOUNCE) { assert.equal(r.y, floor, 'at rest exactly on the floor'); if (restAt < 0) restAt = r.T; }
      }
      assert.ok(sawFall && sawBounce, 'fall and bounce both sampled');
      assert.ok(restAt >= TOTAL && restAt < TOTAL + 0.1 + 1e-9, `rest reached at T=${restAt}, total about ${TOTAL}`);
      const first = s.find((r) => !r.parked);
      assert.ok(first.y - floor <= HEIGHT && first.y - floor > HEIGHT * 0.9, 'first visible frame is near the 3.0 m start');
      assertOnPad(c, C, 0.46, slot);
      assert.equal(c.creatureDropState, 2);
    });
  }
}

test('(j) fine-grained (1 ms) run: fall starts at 3.0 m, bounce peak about 0.10 m, total duration about 0.83 s, strictly monotone fall, a single bounce hump', async () => {
  const t = await matchSetup();
  const { c, C } = t;
  tileAt(c, 2, 'bullshall');
  c.intro.done[2] = true;
  const s = run(t, fixedDts(1000, 0.001));
  const floor = floorY(C);
  const visible = s.filter((r) => !r.parked);
  assert.ok(visible[0].y - floor > 2.99);
  let peak = 0, humps = 0, up = false, last = null;
  for (const r of visible) {
    const e = r.T - DELAY;
    const lift = r.y - floor;
    if (e >= FALL && e < FALL + BOUNCE) {
      peak = Math.max(peak, lift);
      const rising = last !== null && lift > last + 1e-12;
      if (rising && !up) humps++;
      up = rising || (up && !(last !== null && lift < last - 1e-12));
    }
    last = lift;
  }
  assert.ok(Math.abs(peak - PEAK) < 1e-3, `peak ${peak}`);
  assert.equal(humps, 1, 'exactly one bounce');
  const rest = s.find((r) => r.state === 2);
  assert.ok(rest.T >= TOTAL - 1e-9 && rest.T < TOTAL + 0.0011, `rest at ${rest.T}`);
  // the fall lasts FALL s: first frame at lift ~0 is within one ms of delay + fall
  const touch = s.find((r) => !r.parked && r.y - floor < 0.01 && r.T - DELAY >= FALL - 0.01);
  assert.ok(Math.abs(touch.T - (DELAY + FALL)) < 0.012);
});

test('(j) X/Z/yaw track creaturePad every frame of the drop, including an aspect change mid-fall (and a clamped one in the bounce)', async () => {
  const t = await matchSetup();
  const { c, C, camera } = t;
  const slot = 4; // left column: flipped yaw
  tileAt(c, slot, 'bullshall');
  c.intro.done[slot] = true;
  const s = run(t, fixedDts(60, 1 / 60), {
    before: (i, T) => {
      if (T - DELAY >= 0.2 && camera.aspectRatio === 0.46) camera.aspectRatio = 1.4; // mid-fall
      if (T - DELAY >= 0.5 && camera.aspectRatio === 1.4) camera.aspectRatio = 0.1; // bounce, clamps to 0.3
    },
  });
  let changedMid = 0, clampedLate = 0;
  for (const r of s) {
    if (r.parked) continue;
    const a = Math.max(0.3, Math.min(2.5, r.aspect));
    const pad = expectPad(C, a, slot);
    near(r.x, pad.x); near(r.z, pad.z);
    near(r.angle, pad.yaw + (C.MENU_CREATURE_YAW_DEG * Math.PI) / 180);
    if (r.aspect === 1.4 && r.T - DELAY < FALL) changedMid++;
    if (r.aspect === 0.1) clampedLate++;
  }
  assert.ok(changedMid > 3, 'aspect changed while falling');
  assert.ok(clampedLate > 3, 'aspect clamped during the bounce');
  assertOnPad(c, C, 0.3, slot);
});

// ---------------------------------------------------------------- (k) touchdown feedback
for (const full of [true, false]) {
  test(`(k) ${full ? 'full' : 'quick'} intro: dcFeedback('introTileLanded', {haptic:false}) fires exactly once per drop, at touchdown, at the pad`, async () => {
    const t = await matchSetup(full);
    const { c, C, feedback } = t;
    tileAt(c, 7, 'bullshall');
    c.intro.done[7] = true;
    const s = run(t, fixedDts(120, 1 / 60));
    assert.equal(feedback.length, 1);
    assert.equal(feedback[0].name, 'introTileLanded');
    assert.equal(feedback[0].opts.haptic, false);
    const pad = expectPad(C, 0.46, 7);
    near(feedback[0].opts.position.x, pad.x); near(feedback[0].opts.position.z, pad.z); assert.equal(feedback[0].opts.position.y, 0);
    const firstFb = s.find((r) => r.fb === 1);
    assert.ok(firstFb.T - DELAY >= FALL && firstFb.T - DELAY < FALL + 0.017, 'first frame at or past touchdown');
    assert.equal(s[s.length - 1].fb, 1, 'never repeated through bounce and rest');
  });
}

test('(k) a throwing dcFeedback is swallowed (logFxFailure) and the drop still completes, sound not retried', async () => {
  const t = await matchSetup();
  const { c, C } = t;
  let calls = 0;
  // swap in a throwing feedback by wrapping the creature's pad lookup after touchdown is impossible; instead make the position build throw once
  tileAt(c, 7, 'bullshall');
  c.intro.done[7] = true;
  const orig = c.creaturePad.bind(c);
  c.creaturePad = (s) => { if (c.creatureDropT - DELAY >= FALL) { calls++; if (calls === 1) throw new Error('fx'); } return orig(s); };
  assert.doesNotThrow(() => run(t, fixedDts(70, 1 / 60)));
  assert.equal(c.creatureDropState, 2);
  assert.equal(c.creatureLandSent, true);
  c.creaturePad = orig;
  assertOnPad(c, C, 0.46, 7);
});

test('(k) no feedback ever when there is no drop: no intro, snapped, aborted, menu backdrop', async () => {
  // no intro
  const a = make(); a.c.menuShowing = false; await settle(a.c);
  tileAt(a.c, 5, 'bullshall'); for (let i = 0; i < 100; i++) frame(a.c);
  assert.equal(a.feedback.length, 0);
  // menu
  const m = make(); await settle(m.c); tileAt(m.c, m.C.MENU_MINOTAUR_SLOT, 'bullshall'); for (let i = 0; i < 100; i++) frame(m.c);
  assert.equal(m.feedback.length, 0);
  // snapped
  const s = await matchSetup(); tileAt(s.c, 5, 'bullshall'); s.c.intro.snapped = true; for (let i = 0; i < 100; i++) frame(s.c);
  assert.equal(s.feedback.length, 0);
  // aborted
  const b = await matchSetup(); tileAt(b.c, 5, 'bullshall'); b.c.intro.done[5] = true; b.c.onIntroAbort(); for (let i = 0; i < 100; i++) frame(b.c);
  assert.equal(b.feedback.length, 0);
});

// ---------------------------------------------------------------- (l) the drop outlives the intro object
test('(l) intro object cleared (c.intro = null) mid-delay: the drop still plays out on its own clock, sound once, rests on the pad', async () => {
  const t = await matchSetup();
  const { c, C } = t;
  tileAt(c, 9, 'bullshall');
  c.intro.done[9] = true;
  run(t, fixedDts(6, 1 / 60)); // 0.1 s into the 0.25 s delay
  assert.equal(c.creatureDropState, 1);
  assert.ok(parked(c));
  c.intro = null;
  const s = run(t, fixedDts(90, 1 / 60));
  assert.ok(s.some((r) => !r.parked && r.y - floorY(C) > 2), 'fell from above');
  assert.equal(t.feedback.length, 1);
  assertOnPad(c, C, 0.46, 9);
  assert.equal(c.creatureDropState, 2);
});

test('(l) intro object cleared mid-fall: continues to touchdown, bounce and rest; sound once', async () => {
  const t = await matchSetup();
  const { c, C } = t;
  tileAt(c, 9, 'bullshall');
  c.intro.done[9] = true;
  run(t, fixedDts(25, 1 / 60)); // T ~ 0.417, e ~ 0.167: falling
  assert.equal(t.feedback.length, 0);
  assert.ok(!parked(c));
  const midY = c.menuCreature.tf.worldPosition.y;
  assert.ok(midY - floorY(C) > 1);
  c.intro = null;
  run(t, fixedDts(60, 1 / 60));
  assert.equal(t.feedback.length, 1);
  assertOnPad(c, C, 0.46, 9);
});

test('(l) full-intro case: the home tile is the LAST to land; the drop starts then and the creature stays parked until it does', async () => {
  const t = await matchSetup(true);
  const { c, C } = t;
  for (let s = 0; s < 20; s++) tileAt(c, s, s === 11 ? 'bullshall' : 'tollgate');
  for (let s = 0; s < 20; s++) if (s !== 11) c.intro.done[s] = true;
  run(t, fixedDts(60, 1 / 60));
  assert.ok(parked(c), 'all other tiles done, home tile still dropping');
  assert.equal(c.creatureDropState, 0);
  c.intro.done[11] = true;
  run(t, fixedDts(70, 1 / 60));
  assertOnPad(c, C, 0.46, 11);
  assert.equal(t.feedback.length, 1);
});

test('(l) quick intro ending in the same frame the home tile settles (matchCreature ran first, then done + real endIntro -> stopIntro arms the drop)', async () => {
  const t = await matchSetup(false);
  const { c, C, events } = t;
  tileAt(c, 16, 'bullshall');
  frame(c); // creature update of this frame: tile not settled yet
  assert.equal(c.creatureDropState, 0);
  assert.ok(parked(c));
  c.intro.done[16] = true; // the intro tick settles the tile ...
  c.endIntro(0.46, ''); // ... and ends the intro in the same frame
  assert.equal(c.intro, null);
  assert.ok(events.some((x) => x.e === 'DcIntroDoneEvent'), 'natural end sends done');
  assert.equal(c.creatureDropState, 1, 'stopIntro armed the drop');
  assert.ok(parked(c));
  const s = run(t, fixedDts(70, 1 / 60));
  assert.ok(s.some((r) => !r.parked && r.y - floorY(C) > 2));
  assert.equal(t.feedback.length, 1);
  assertOnPad(c, C, 0.46, 16);
});

test('(l) natural end without a settled home tile does not arm (no drop for a missing tile)', async () => {
  const t = await matchSetup(false);
  const { c } = t;
  tileAt(c, 16, 'bullshall');
  c.endIntro(0.46, '');
  assert.equal(c.creatureDropState, 0);
});

// ---------------------------------------------------------------- (m) straight to rest, no sound
test('(m) intro snapped at max time: straight to rest on the pad, no fall, no sound (full intro, intro object still alive)', async () => {
  const t = await matchSetup(true);
  const { c, C } = t;
  tileAt(c, 12, 'bullshall');
  assert.ok(!c.intro.done[12]);
  c.intro.snapped = true;
  frame(c);
  assertOnPad(c, C, 0.46, 12);
  assert.equal(c.creatureDropState, 2);
  for (let i = 0; i < 80; i++) { frame(c); assertOnPad(c, C, 0.46, 12); }
  assert.equal(t.feedback.length, 0);
});

test('(m) snapped quick intro ending right away (stopIntro with snapped): placed at rest immediately, no fall, no sound', async () => {
  const t = await matchSetup(false);
  const { c, C } = t;
  tileAt(c, 12, 'bullshall');
  c.intro.snapped = true;
  c.endIntro(0.46, ' (max time)');
  assert.equal(c.creatureDropState, 0, 'stopIntro does not arm a snapped intro');
  frame(c);
  assertOnPad(c, C, 0.46, 12);
  assert.equal(t.feedback.length, 0);
});

test('(m) snapped even if the home tile had settled: no drop is armed by a snapped intro', async () => {
  const t = await matchSetup(true);
  const { c, C } = t;
  tileAt(c, 12, 'bullshall');
  c.intro.done[12] = true;
  c.intro.snapped = true;
  frame(c);
  assertOnPad(c, C, 0.46, 12);
  assert.equal(t.feedback.length, 0);
});

test('(m) player/watchdog abort (onIntroAbort) mid-intro: the creature is at rest immediately with no fall and no sound', async () => {
  const t = await matchSetup(true);
  const { c, C } = t;
  tileAt(c, 12, 'bullshall');
  c.intro.done[12] = true;
  frame(c); // arms, in the delay
  assert.equal(c.creatureDropState, 1);
  c.onIntroAbort();
  assert.equal(c.intro, null);
  frame(c);
  assertOnPad(c, C, 0.46, 12);
  for (let i = 0; i < 80; i++) frame(c);
  assertOnPad(c, C, 0.46, 12);
  assert.equal(t.feedback.length, 0);
  // abort before the home tile settled (state 0): rest as soon as the tile exists, no drop
  const u = await matchSetup(true);
  tileAt(u.c, 12, 'bullshall');
  u.c.onIntroAbort();
  frame(u.c);
  assertOnPad(u.c, u.C, 0.46, 12);
  assert.equal(u.feedback.length, 0);
});

test('(m) no intro at all (resume / sync / tutorial start): placed at rest at once, no fall, no sound', async () => {
  const t = make();
  t.c.menuShowing = false;
  await settle(t.c);
  tileAt(t.c, 6, 'fightingpit');
  frame(t.c);
  assertOnPad(t.c, t.C, 0.46, 6);
  assert.equal(t.feedback.length, 0);
  assert.equal(t.c.creatureDropState, 0);
});

// ---------------------------------------------------------------- (n) cancel and re-arm
const midFall = async () => {
  const t = await matchSetup();
  tileAt(t.c, 9, 'bullshall');
  t.c.intro.done[9] = true;
  run(t, fixedDts(25, 1 / 60));
  assert.equal(t.c.creatureDropState, 1);
  assert.ok(!parked(t.c));
  return t;
};
const dropAgain = async (t, slot) => {
  startIntro(t.c, true);
  tileAt(t.c, slot, 'bullshall');
  t.c.intro.done[slot] = true;
  const before = t.feedback.length;
  const s = run(t, fixedDts(70, 1 / 60));
  assert.ok(s.some((r) => !r.parked && r.y - floorY(t.C) > 2), 'falls again from height');
  assert.equal(t.feedback.length, before + 1, 'second drop has its own touchdown sound');
  assertOnPad(t.c, t.C, 0.46, slot);
};
const assertDropReset = (c) => {
  assert.equal(c.creatureDropState, 0);
  assert.equal(c.creatureDropT, 0);
  assert.equal(c.creatureDropSlot, -1);
  assert.equal(c.creatureLandSent, false);
};
test('(n) onIntroStart mid-fall cancels the drop (parked, state reset); the next deal drops again with its own sound', async () => {
  const t = await midFall();
  startIntro(t.c, true);
  assertDropReset(t.c);
  frame(t.c);
  assert.ok(parked(t.c));
  assert.equal(t.feedback.length, 0);
  await dropAgain(t, 14);
});

test('(n) onIntroStart after touchdown (sound already sent) also resets creatureLandSent so the next drop is audible', async () => {
  const t = await matchSetup();
  tileAt(t.c, 9, 'bullshall');
  t.c.intro.done[9] = true;
  run(t, fixedDts(45, 1 / 60)); // past touchdown, in the bounce
  assert.equal(t.feedback.length, 1);
  assert.equal(t.c.creatureLandSent, true);
  startIntro(t.c, false);
  assertDropReset(t.c);
  await dropAgain(t, 3);
  assert.equal(t.feedback.length, 2);
});

test('(n) leaveMenu mid-fall cancels the drop; onMenuShown mid-fall cancels it and the menu backdrop shows no drop; a following deal drops again', async () => {
  const a = await midFall();
  a.c.menuShowing = true; // as if the menu were up, then leaving it
  a.c.leaveMenu(false);
  assertDropReset(a.c);
  assert.ok(parked(a.c));
  await dropAgain(a, 6);
  const b = await midFall();
  b.c.onMenuShown();
  assertDropReset(b.c);
  assert.equal(b.c.menuShowing, true);
  // menu frames: the creature stands at rest on slot 5, never lifted, no sound
  tileAt(b.c, b.C.MENU_MINOTAUR_SLOT, 'bullshall');
  for (let i = 0; i < 40; i++) { frame(b.c); assertOnPad(b.c, b.C, 0.46, b.C.MENU_MINOTAUR_SLOT); }
  assert.equal(b.feedback.length, 0);
  b.c.leaveMenu(false);
  await dropAgain(b, 8);
});

test('(n) onMenuShown with a live intro stops it (not done) and resets the drop', async () => {
  const t = await midFall();
  assert.ok(t.c.intro !== null);
  t.c.onMenuShown();
  assert.equal(t.c.intro, null);
  assertDropReset(t.c);
});

// ---------------------------------------------------------------- (o) never early, park when the tile is gone
test('(o) the creature is never on the pad before the home tile has settled: every frame of a long unsettled intro stays parked, silent and unlogged', async () => {
  const t = await matchSetup(true);
  const { c, logs } = t;
  tileAt(c, 5, 'bullshall');
  const s = run(t, unevenDts(120));
  assert.ok(s.every((r) => r.parked && r.state === 0));
  assert.equal(t.feedback.length, 0);
  assert.deepEqual(creatureLogs(logs), []);
});

test('(o) the home tile entity vanishing mid-fall parks the creature (position PARK_X, no sound before touchdown); a missing tile in the delay also parks', async () => {
  const t = await midFall();
  const { c } = t;
  c.releaseSlot(9);
  frame(c);
  assert.ok(parked(c));
  assert.equal(c.menuCreaturePlaced, false);
  for (let i = 0; i < 100; i++) frame(c);
  assert.ok(parked(c), 'stays parked while the tile is missing');
  assert.equal(t.feedback.length, 0);
  // missing in the delay
  const d = await matchSetup();
  tileAt(d.c, 9, 'bullshall');
  d.c.intro.done[9] = true;
  run(d, fixedDts(6, 1 / 60));
  d.c.releaseSlot(9);
  run(d, fixedDts(100, 1 / 60));
  assert.ok(parked(d.c));
  assert.equal(d.feedback.length, 0);
});
