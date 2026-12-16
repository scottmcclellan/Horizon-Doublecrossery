import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// art-14: during a match the single minotaur stands on Bull's Hall's creature pad once that tile is settled, parked otherwise.
// DcGameComponent.ts imports meta/worlds so it cannot be loaded: constants and methods are lifted by text (as menu-bg-verify does) and run on stubs.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const GC = read('scripts/DcGameComponent.ts');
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
const ONUPDATE_HEAD = between(GC, 'onUpdate(ev: OnWorldUpdateEventPayload): void {', '    const intro = this.intro;\n    if (intro === null) return;') ;
const RELEASE_SRC = between(GC, '  private releaseSlot(', '  /** Shows a liquid slab');
const NAMES = ['MENU_MINOTAUR_SLOT', 'MENU_CREATURE_LOCAL_X', 'MENU_CREATURE_YAW_DEG', 'MENU_FLOOR_Y', 'MENU_CREATURE_TEMPLATE', 'BULLS_HALL_KEY'];

class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
class TemplateAsset { constructor(path) { this.path = path; } }
const PARK = 5000;
const SLOTS = 20;
// Stub layout depends on aspect so an aspect change is observable. Left column (slots 0..9) is flipped.
const slotXform = (aspect, slot) => ({ x: (slot < 10 ? -2.5 : 2.5) * aspect, z: (slot % 10) * 1.1 + aspect, flipped: slot < 10 });

function make({ spawn } = {}) {
  const logs = [];
  const creatureSpawns = [];
  const camera = { aspectRatio: 0.46 };
  const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
  const body = stripTypeScriptTypes(`class X {\n${stripDecorators(METHODS_SRC)}\n${stripDecorators(INTRO_START_SRC)}\n${RELEASE_SRC}\n${ONUPDATE_HEAD}\n  }\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '');
  const src = `class H {
    menuShowing = true; menuCreature = null; menuCreatureSpawning = false; menuCreatureTried = false; menuCreaturePlaced = false; menuOrbitT = 0; menuLogPending = true;
    matchCreatureLog = ''; tiles = []; pool = {}; slabs = []; slabPool = [[], [], [], []]; spaceKeys = []; keysSig = ''; syncing = false; intro = null;
    spawnFailed = []; quickLandings = 0; poseActive = false; stopped = []; syncRequests = 0;
    ensureTray() { return Promise.resolve(); } ensureDustPool() { return Promise.resolve(); } logFxFailure() {} releasePose() {}
    requestTileSync() { this.syncRequests++; } checkMenuReady() {} sendPose() {}
    stopIntro(a, why) { this.stopped.push(why); this.intro = null; }
    ${body}
  }
  return H;`;
  const consts = stripTypeScriptTypes(CONST_SRC);
  const names = ['Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'TransformComponent', 'NetworkMode', 'PARK_X', 'TILE_Y', 'SLOT_COUNT',
    'CameraService', 'tileSlotTransform', 'TILE_BOARD_MOCK', 'MENU_TILE_KEYS_UNUSED', 'console'];
  const factory = new Function(...names, `${consts}\n${src.replace('return H;', '')}\nreturn {H, C: {${NAMES.join(',')}}};`);
  const world = {
    spawnTemplate: async (opts) => {
      creatureSpawns.push(opts);
      if (spawn) return spawn(opts);
      const tf = { worldPosition: opts.position, worldRotation: opts.rotation };
      return { valid: true, tf, getComponent: () => tf };
    },
  };
  const { H, C } = factory(Vec3, Quaternion, TemplateAsset, { get: () => ({ isServerContext: () => false }) }, { get: () => world }, class TransformComponent {},
    { LocalOnly: 'LocalOnly' }, PARK, 0, SLOTS, { get: () => camera }, slotXform, true, null, { log: (m) => logs.push(m) });
  const c = new H();
  return { c, C, logs, camera, creatureSpawns, tf: () => c.menuCreature.tf };
}

const tileAt = (c, slot, key) => {
  const tf = { worldPosition: new Vec3(0, 0, 0) };
  c.tiles[slot] = { key, entity: { valid: true, getComponent: () => tf } };
};
const parked = (c) => c.menuCreature.tf.worldPosition.x === PARK;
const frame = (c, dt = 0.016) => c.onUpdate({ deltaTime: dt });
const settle = async (c) => { await c.ensureMenuCreature(); }; // spawn finished
const creatureLogs = (logs) => logs.filter((l) => l.startsWith('[DcCreature]'));
const startIntro = (c) => c.onIntroStart({ full: true });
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
  assert.equal(tf.worldPosition.y, 0 + C.MENU_FLOOR_Y, 'floor height');
  near(tf.worldRotation.angle, e.yaw + (C.MENU_CREATURE_YAW_DEG * Math.PI) / 180);
  assert.equal(tf.worldRotation.axis, Vec3.up);
  const m = c.creaturePad(slot);
  near(m.x, e.x); near(m.z, e.z); near(m.yaw, e.yaw);
};

test('constant: BULLS_HALL_KEY is bullshall; onUpdate has a match branch calling ensureMenuCreature then matchCreature', () => {
  const { C } = make();
  assert.equal(C.BULLS_HALL_KEY, 'bullshall');
  assert.match(ONUPDATE_HEAD, /else if \(!this\.menuShowing && !NetworkingService\.get\(\)\.isServerContext\(\)\) \{\s+this\.ensureMenuCreature\(\)\.catch\(\(\) => undefined\);\s+this\.matchCreature\(\);/);
});

test('(a) menu unchanged: menuMinotaur equals creaturePad(MENU_MINOTAUR_SLOT); menuCamera places it there (position, yaw, floor)', async () => {
  const { c, C, camera } = make();
  assert.deepEqual(c.menuMinotaur(), c.creaturePad(C.MENU_MINOTAUR_SLOT));
  await settle(c);
  tileAt(c, C.MENU_MINOTAUR_SLOT, 'bullshall');
  c.menuCamera(0.016);
  assertOnPad(c, C, 0.46, C.MENU_MINOTAUR_SLOT);
  camera.aspectRatio = 1.2;
  c.menuCamera(0.016);
  assertOnPad(c, C, 1.2, C.MENU_MINOTAUR_SLOT);
  // via the real onUpdate menu branch too
  c.menuShowing = true; frame(c);
  assertOnPad(c, C, 1.2, C.MENU_MINOTAUR_SLOT);
});

for (const [name, slot] of [['left column (flipped)', 3], ['right column', 13]]) {
  test(`(b) match, bullshall in ${name} slot ${slot}: placed on that pad once settled, follows aspect change`, async () => {
    const { c, C, camera, logs } = make();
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
    // the empty frame before the tile existed (no intro, no sync) legitimately logged parked once
    assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked', `[DcCreature] minotaur slot=${slot}`]);
  });
}

test('(b) a non-bullshall tile never attracts the creature; bullshall in the menu slot number is irrelevant in a match', async () => {
  const { c, C } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, C.MENU_MINOTAUR_SLOT, 'goblinpit');
  tileAt(c, 12, 'warroom');
  frame(c);
  assert.ok(parked(c));
});

test('(c) board without Bull\'s Hall: creature stays at PARK_X, logs parked once, no per-frame transform writes', async () => {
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

test('(c) Bull\'s Hall leaving the board parks a placed creature', async () => {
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

test('(d) intro: parked until that slot is done; never placed when the tile entity does not exist; snapped counts as settled', async () => {
  const { c, C, logs } = make();
  c.menuShowing = false;
  await settle(c);
  startIntro(c);
  assert.ok(c.intro !== null);
  const slot = 6;
  // keys in, but slot 6 tile not spawned yet and not done: parked
  frame(c);
  assert.ok(parked(c));
  // marked done but the tile entity does not exist (spawn failed / not yet): still parked
  c.intro.done[slot] = true;
  c.intro.keysIn = true;
  c.matchCreature();
  assert.ok(parked(c), 'no tile entity: never placed');
  // tile exists but still dropping
  c.intro.done[slot] = false;
  tileAt(c, slot, 'bullshall');
  c.matchCreature();
  assert.ok(parked(c), 'dropping: parked');
  assert.deepEqual(creatureLogs(logs), [], 'no verdict mid-intro');
  // settled
  c.intro.done[slot] = true;
  c.matchCreature();
  assertOnPad(c, C, 0.46, slot);
  assert.deepEqual(creatureLogs(logs), [`[DcCreature] minotaur slot=${slot}`]);
  // snapped (max time) also counts for a not-done slot
  const t = make();
  t.c.menuShowing = false; await settle(t.c); startIntro(t.c);
  tileAt(t.c, 8, 'bullshall');
  t.c.matchCreature();
  assert.ok(parked(t.c));
  t.c.intro.snapped = true;
  t.c.matchCreature();
  assertOnPad(t.c, t.C, 0.46, 8);
});

test('(d) another slot finishing does not place the creature on a still-dropping Bull\'s Hall', async () => {
  const { c } = make();
  c.menuShowing = false;
  await settle(c);
  startIntro(c);
  tileAt(c, 1, 'goblinpit'); tileAt(c, 9, 'bullshall');
  c.intro.done[1] = true;
  c.matchCreature();
  assert.ok(parked(c));
});

test('(e) new deal: onIntroStart re-parks (releases tiles), then the creature is placed on the new slot; the log repeats for the new board', async () => {
  const { c, C, logs } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 3, 'bullshall');
  frame(c);
  assertOnPad(c, C, 0.46, 3);
  startIntro(c);
  assert.equal(c.matchCreatureLog, '');
  assert.equal(c.tiles[3], undefined, 'old tile released');
  frame(c);
  assert.ok(parked(c), 're-parked on the new deal');
  tileAt(c, 14, 'bullshall');
  c.intro.keysIn = true; c.intro.done[14] = true;
  frame(c);
  assertOnPad(c, C, 0.46, 14);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=3', '[DcCreature] minotaur slot=14']);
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
  // match with no prior menu frame: first match frame spawns once, repeated frames while spawning do not re-spawn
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
  // matchCreature before the spawn finishes: no throw, nothing placed
  const d = make();
  d.c.menuShowing = false;
  tileAt(d.c, 7, 'bullshall');
  assert.doesNotThrow(() => d.c.matchCreature());
  assert.equal(d.c.menuCreaturePlaced, false);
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
    // a Bull's Hall board with a missing creature logs the slot verdict without crashing; once only
    assert.ok(creatureLogs(logs).length <= 1);
  });
}

test('(h) log lines appear at most once per board: slot verdict once over many frames; parked once; none while syncing; a new board logs again', async () => {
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
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked', '[DcCreature] minotaur slot=2']);
  startIntro(c); // new board, same verdict again allowed once
  c.intro.keysIn = true; c.intro.done[2] = true;
  tileAt(c, 2, 'bullshall');
  for (let i = 0; i < 6; i++) c.matchCreature();
  assert.equal(creatureLogs(logs).filter((l) => l === '[DcCreature] minotaur slot=2').length, 2);
  // board 2 has no Bull's Hall: parked verdict after the intro ends, once
  const n = make();
  n.c.menuShowing = false; await settle(n.c);
  startIntro(n.c);
  for (let i = 0; i < 3; i++) n.c.matchCreature();
  assert.deepEqual(creatureLogs(n.logs), [], 'no parked verdict during the intro');
  n.c.intro = null;
  for (let i = 0; i < 3; i++) n.c.matchCreature();
  assert.deepEqual(creatureLogs(n.logs), ['[DcCreature] minotaur parked']);
});
