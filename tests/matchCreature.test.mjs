import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { creatureHomeKeys } from './menuProfiles.mjs';
import { createLessonMatch } from '../scripts/core/runData.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { bossTileKey, bossTileKeyForName, bossChamberNameFor, bossNameFor, BRANCH_MAP_IDS, runNode as runNodeOf } from '../scripts/core/runData.ts';
import { runBoards, seedOfMap, buildMatch } from './bossHelpers.mjs';

// art-17: during a match each creature in the CREATURES table stands on the creature pad of its home chamber (first of its homeKeys on the dealt board, not taken by an earlier row).
// Rows 1 and 2 used by the multi-creature cases are INJECTED into the lifted CREATURES table (stub templates); by default the table is reduced to one controlled minotaur row with the legacy five home keys (make({shipped: true}) keeps the real two-row table).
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
const CONST_SRC = between(GC, 'const SKELETON_SPREAD_M', '// Intro camera tuning');
const METHODS_SRC = between(GC, '/** Menu entered', '/** HUD: a new board is starting');
const INTRO_START_SRC = between(GC, '@subscribe(DcIntroStartEvent', "/** The HUD's 13 s intro watchdog");
const INTRO_ABORT_SRC = between(GC, '@subscribe(DcIntroAbortEvent', '/** Spawns the dust puffs');
const STOP_SRC = between(GC, '  private snapTiles(', '  @subscribe(OnWorldUpdateEvent');
const ONUPDATE_HEAD = between(GC, 'onUpdate(ev: OnWorldUpdateEventPayload): void {', '    const intro = this.intro;\n    if (intro === null) return;');
const RELEASE_SRC = between(GC, '  private releaseSlot(', '  /** Shows a liquid slab');
const WANTED_SRC = between(GC, '  private wantedKey(', '  /** Puts a slot\'s tile back');
// Per-creature state field, lifted verbatim (one CreatureState per CREATURES row, built when the component is constructed).
const CREATURES_FIELD = stripTypeScriptTypes('class X {\n  ' + between(GC, 'private readonly creatures', 'private menuOrbitT') + '\n}').replace(/^class X \{/, '').replace(/\}\s*$/, '');
const MOCK_SRC = between(GC, 'function mockTileFor', 'type SpawnedTile');
const SLOT_TO_SPACE_SRC = between(HUD, 'function boardRows', '/** Column and row of an XAML slot').replace(/^export /gm, '');
const TEMPLATE_KEYS = [...between(GC, 'const TEMPLATES:', '\n};').matchAll(/^ {2}([a-z]+): /gm)].map((m) => m[1]);
const NAMES = ['MENU_MINOTAUR_SLOT', 'MENU_CREATURE_LOCAL_X', 'MENU_CREATURE_YAW_DEG', 'MENU_FLOOR_Y', 'MENU_CREATURE_TEMPLATE', 'MENU_CREATURE_SCALE', 'CREATURES',
  'MENU_TILE_KEYS', 'CREATURE_DROP_DELAY_S', 'CREATURE_DROP_HEIGHT_M', 'CREATURE_DROP_FALL_S', 'CREATURE_BOUNCE_PEAK_M', 'CREATURE_BOUNCE_S'];

// main (2026-12-18): the menu camera tours the creatures from a random start picked once per launch; the lifted code gets a Math whose random() is 0, so the start is always tour index 0
const FIXED_MATH = Object.create(Math); FIXED_MATH.random = () => 0;
class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
class TemplateAsset { constructor(path) { this.path = path; } }
class AnimatorStub {}
class LoopStub {} // stands for CreatureLoopAnimator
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

// `extra` rows are appended to the lifted CREATURES table before the component is built (stub templates, path '@Test/<id>').
// By default the lifted table is reduced to ONE controlled row (the minotaur with the legacy five-key home list) so the generic behavior cases keep their fixture; { shipped: true } keeps the real shipped table untouched.
const LEGACY_HOME_KEYS = ['bullshall', 'fightingpit', 'hornedthrone', 'mazegate', 'warroom'];
function make({ spawn, extra = [], shipped = false } = {}) {
  const logs = [];
  const creatureSpawns = [];
  const feedback = [];
  const events = [];
  const camera = { aspectRatio: 0.46 };
  const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
  const parts = [METHODS_SRC, INTRO_START_SRC, INTRO_ABORT_SRC, STOP_SRC, RELEASE_SRC, WANTED_SRC].map(stripDecorators).join('\n');
  const body = stripTypeScriptTypes(`class X {\n${parts}\n${ONUPDATE_HEAD}\n  }\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '');
  const src = `class H {
    ${CREATURES_FIELD}
    menuShowing = true; menuOrbitT = 0; menuLogPending = true; menuTour = null; menuTourLogged = -1; menuFocus = null;
    tiles = []; pool = {}; slabs = []; slabPool = [[], [], [], []]; spaceKeys = []; keysSig = ''; syncing = false; intro = null; boardLen = 20;
    bestiaryIdx = -1; bestiaryStages = []; bestiaryT = 0; bestiaryFocus = null; spawnFailed = []; quickLandings = 0; poseActive = false; syncRequests = 0;
    home(i = 0) { this.assignCreatureHomes(); return { slot: this.creatures[i].homeSlot, key: this.creatures[i].homeKey }; }
    ensureTray() { return Promise.resolve(); } ensureDustPool() { return Promise.resolve(); } logFxFailure() {} releasePose() {} parkDust() {}
    requestTileSync() { this.syncRequests++; } checkMenuReady() {} sendPose() {}
    ${body}
  }
  return H;`;
  const consts = stripTypeScriptTypes(CONST_SRC);
  const names = ['Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'TransformComponent', 'NetworkMode', 'PARK_X', 'TILE_Y', 'SLOT_COUNT',
    'CameraService', 'tileSlotTransform', 'TILE_BOARD_MOCK', 'REAL_TILES_ENABLED', 'TEMPLATES', 'MENU_TILE_KEYS_UNUSED', 'console', 'dcFeedback', 'EventService', 'DcIntroDoneEvent', 'MinotaurShapeAnimator', 'CreatureLoopAnimator', 'resetMenuZoom', 'stepMenuZoom', 'MENU_ZOOM_MIN', 'Math'];
  const helpers = `const SLOT_ROWS = 10;\n${stripTypeScriptTypes(SLOT_TO_SPACE_SRC)}\n${stripTypeScriptTypes(MOCK_SRC)}`;
  const factoryFn = new Function(...names, 'creatureHomeKeys', `${consts}\n${helpers}\n${src.replace('return H;', '')}\nreturn {H, C: {${NAMES.join(',')}}};`);
  const factory = (...a) => factoryFn(...a, creatureHomeKeys); // the REAL creatureHomeKeys of DcMenu.ts
  const world = {
    spawnTemplate: async (opts) => {
      creatureSpawns.push(opts);
      if (spawn) return spawn(opts);
      const tf = { worldPosition: opts.position, worldRotation: opts.rotation };
      const e = { valid: true, tf, phases: [], loopPhases: [], getComponent: (k) => (k === AnimatorStub ? { setPhase: (v) => e.phases.push(v) } : k === LoopStub ? { setPhase: (v) => e.loopPhases.push(v) } : tf) };
      return e;
    },
  };
  const templates = Object.fromEntries(TEMPLATE_KEYS.map((k) => [k, {}]));
  const { H, C } = factory(Vec3, Quaternion, TemplateAsset, { get: () => ({ isServerContext: () => false }) }, { get: () => world }, class TransformComponent {},
    { LocalOnly: 'LocalOnly' }, PARK, 0, SLOTS, { get: () => camera }, slotXform, true, true, templates, null, { log: (m) => logs.push(m) },
    (name, opts) => feedback.push({ name, opts }), { sendLocally: (e, p) => events.push({ e, p }) }, 'DcIntroDoneEvent', AnimatorStub, LoopStub, () => {}, () => 1, 0.5, FIXED_MATH);
  if (!shipped) {
    C.CREATURES.length = 1;
    C.CREATURES[0] = { ...C.CREATURES[0], homeKeys: LEGACY_HOME_KEYS };
  }
  extra.forEach((d, k) => C.CREATURES.push({ id: d.id, template: new TemplateAsset('@Test/' + d.id), homeKeys: d.homeKeys, localX: d.localX ?? -0.7 - 0.1 * k, yawDeg: d.yawDeg ?? 0, scale: d.scale ?? 1, floorY: d.floorY ?? 0.2, spreadM: d.spreadM }));
  const c = new H();
  return { c, C, logs, camera, creatureSpawns, feedback, events, tf: () => c.creatures[0].entity.tf };
}

// A dealt tile in `slot` (slot == space on the 20-chamber board); entity present unless `entity` is false (keys wanted but tile still spawning).
const tileAt = (c, slot, key, entity = true) => {
  c.spaceKeys[slot] = key;
  if (!entity) return;
  const tf = { worldPosition: new Vec3(0, 0, 0) };
  c.tiles[slot] = { key, entity: { valid: true, getComponent: () => tf } };
};
const parked = (c, i = 0) => c.creatures[i].entity.tf.worldPosition.x === PARK;
const frame = (c, dt = 0.016) => c.onUpdate({ deltaTime: dt });
const settle = async (c) => { await c.ensureMenuCreature(); }; // spawn finished
const creatureLogs = (logs) => logs.filter((l) => l.startsWith('[DcCreature]'));
const landed = (t) => t.feedback.filter((f) => f.name === 'introTileLanded');
const startIntro = (c, full = true, keysIn = true) => { c.onIntroStart({ full }); c.intro.keysIn = keysIn; };
const matchSetup = async (full = true, opts = {}) => {
  const t = make(opts);
  t.c.menuShowing = false;
  await settle(t.c);
  startIntro(t.c, full);
  return t;
};
const floorY = (C) => 0 + C.MENU_FLOOR_Y;
// main (2026-12-18): the menu backdrop tours the creatures; each non-skipped row stands on the FIRST menu slot (MENU_TILE_KEYS order) whose chamber is one of its home keys and not taken by an earlier row.
// Independent of the component: the slot of row i is found here from the table and the menu keys only.
const menuSlotOf = (C, i, taken = []) => C.MENU_TILE_KEYS.findIndex((k, s) => C.CREATURES[i].homeKeys.includes(k) && !taken.includes(s));
// A menu chamber dealt in `slot` with its real menu key.
const menuTile = (c, C, slot) => tileAt(c, slot, C.MENU_TILE_KEYS[slot]);
// expected pad maths, independent of the component
// Row 0 uses the MENU_* constants (so a change of the table row 0 values is caught); injected rows use their own row.
const rowLocalX = (C, i) => (i === 0 ? C.MENU_CREATURE_LOCAL_X : C.CREATURES[i].localX);
const rowFloor = (C, i) => (i === 0 ? C.MENU_FLOOR_Y : C.CREATURES[i].floorY);
const rowYaw = (C, i) => (i === 0 ? C.MENU_CREATURE_YAW_DEG : C.CREATURES[i].yawDeg);
// Tile-local (x along the tile's long axis, z across it) rotated by the tile yaw (flipped tiles are turned half a circle).
const expectPad = (C, aspect, slot, i = 0, ox = 0, oz = 0) => {
  const p = slotXform(aspect, slot);
  const yaw = p.flipped ? Math.PI : 0;
  const lx = rowLocalX(C, i) + ox;
  return { x: p.x + lx * Math.cos(yaw) + oz * Math.sin(yaw), z: p.z - lx * Math.sin(yaw) + oz * Math.cos(yaw), yaw };
};
const spreadOf = (C, i) => C.CREATURES[i].spreadM ?? [[0, 0]];
const copiesOf = (c, i) => [c.creatures[i].entity, ...c.creatures[i].extras];
// Every copy of creature i stands at its own offset on the same chamber, all with the same yaw.
const assertOnPad = (c, C, aspect, slot, i = 0) => {
  const spread = spreadOf(C, i);
  const copies = copiesOf(c, i);
  assert.equal(copies.length, spread.length, 'one entity per spread entry');
  spread.forEach(([ox, oz], k) => {
    const e = expectPad(C, aspect, slot, i, ox, oz);
    const tf = copies[k].tf;
    near(tf.worldPosition.x, e.x); near(tf.worldPosition.z, e.z);
    assert.equal(tf.worldPosition.y, rowFloor(C, i), 'floor height exactly');
    const homeYaw = C.CREATURES[i].homeYawDeg?.[c.tiles[slot]?.key ?? ''] ?? 0; // main (2026-12-18): the orcs turn 14 degrees in the War Room
    near(tf.worldRotation.angle, e.yaw + ((rowYaw(C, i) + homeYaw) * Math.PI) / 180);
    assert.equal(tf.worldRotation.axis, Vec3.up);
    const m = c.creaturePad(slot, i, ox, oz);
    near(m.x, e.x); near(m.z, e.z); near(m.yaw, e.yaw);
  });
};
// Runs frames with the given dts. `before(i, T)` runs ahead of frame i. Samples: T = drop clock (sum of clamped dt since arming, accumulated like the component), pose and feedback count.
function run(t, dts, { before } = {}) {
  const { c, camera } = t;
  const out = [];
  let T = 0;
  dts.forEach((dt, i) => {
    if (before) before(i, T);
    if (c.creatures[0].dropState === 1 || c.intro?.done?.some((d) => d)) T += Math.min(dt, 0.1);
    frame(c, dt);
    const pos = c.creatures[0].entity.tf.worldPosition;
    out.push({ i, dt, T, parked: pos.x === PARK, x: pos.x, y: pos.y, z: pos.z, angle: c.creatures[0].entity.tf.worldRotation?.angle, aspect: camera.aspectRatio, fb: landed(t).length, state: c.creatures[0].dropState });
  });
  return out;
}
// Deterministic uneven frame times, including values above the 0.1 clamp.
const UNEVEN = [0.1, 0.016, 0.033, 0.5, 0.007, 0.05, 0.1, 0.02, 0.012, 0.09, 0.004, 0.06, 0.1, 0.025];
const unevenDts = (n) => Array.from({ length: n }, (_, i) => UNEVEN[i % UNEVEN.length]);
const fixedDts = (n, dt) => Array.from({ length: n }, () => dt);

test('constants and wiring: CREATURE_* values; onUpdate match branch passes the clamped dt to matchCreature; BULLS_HALL_KEY is gone', () => {
  const { C } = make({ shipped: true });
  assert.equal(C.CREATURES.length, 33, 'the shipped table has exactly thirty-three rows: 22 (the castle piece row sits among the bosses) + the wraith and ten extra copies (wraith2, slime2, orc2, orc3, cultist2, cultist3, skeleton2..5; main 2026-12-18)');
  assert.deepEqual(C.CREATURES.map((r) => r.id), ['minotaur', 'ogre', 'orc', 'skeleton', 'spider', 'darkelf', 'basilisk', 'kobold', 'goblin', 'wyrm', 'slime', 'thief', 'vampire', 'wizard', 'cultist', 'shrineguardians', 'toad', 'lich', 'gorehorn', 'ssarak', 'castle', 'frostbight', 'wraith', 'wraith2', 'slime2', 'orc2', 'orc3', 'cultist2', 'cultist3', 'skeleton2', 'skeleton3', 'skeleton4', 'skeleton5']);
  const byId = (id) => C.CREATURES.find((r) => r.id === id);
  const row = C.CREATURES[0];
  assert.deepEqual(row.homeKeys, ['bullshall', 'hornedthrone', 'mazegate']);
  assert.equal(row.template, C.MENU_CREATURE_TEMPLATE);
  assert.equal(C.MENU_CREATURE_TEMPLATE.path, '@Templates/Creatures/MinotaurShapes.hstf');
  const ogre = byId('ogre');
  assert.equal(ogre.template.path, '@Templates/Creatures/OgreShapes.hstf');
  assert.deepEqual(ogre.homeKeys, [], 'the ogre has no home chamber; a 3D ogre stands only on a tile a player bought one for');
  assert.deepEqual(byId('toad').homeKeys, ['sporefield', 'fungalarch', 'glowcapden'], 'the Poison Toad alone homes in the fungal tile set');
  assert.equal(ogre.localX, -0.95, 'PIECE_LOCAL_X_OGRE: on the creatures\' side, nearer the middle than the creature default (main 2026-12-18; was 0.7 on the far side)');
  assert.equal(ogre.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.equal(C.MENU_CREATURE_YAW_DEG, 180);
  assert.equal(ogre.scale, 1.6, 'PIECE_SCALE_OGRE: 20% under the earlier 2.0');
  assert.equal(byId('castle').scale, 1.1);
  assert.equal(byId('castle').localX, -1.7, 'PIECE_LOCAL_X_CASTLE: against the creatures\' side wall (main 2026-12-18; was 1.1)');
  assert.deepEqual(byId('castle').homeKeys, [], 'the castle row has no home chamber: bestiary only');
  assert.deepEqual(byId('castle').bestiaryKeys, ['tollgate', 'hoardchamber', 'treasuretrove']);
  assert.deepEqual(ogre.bestiaryKeys, ['sporefield', 'fungalarch', 'glowcapden']);
  for (const [id, s] of [['orc', 1.5], ['thief', 1.5], ['vampire', 1.25], ['wizard', 2.0], ['toad', 2.0], ['shrineguardians', 1.5], ['lich', 1.5], ['cultist', 1]]) assert.equal(byId(id).scale, s, id + ' scale');
  assert.deepEqual(byId('cultist').spreadM, [[0.1, -0.2], [-0.1, 0.2]], 'two cultists, spread like the skeletons');
  assert.equal(ogre.floorY, C.MENU_FLOOR_Y);
  const skel = byId('skeleton');
  assert.equal(skel.template.path, '@Templates/Creatures/SkeletonShapes.hstf');
  assert.deepEqual(skel.homeKeys, ['ossuary', 'bonestacks', 'catacombstairs']);
  assert.equal(skel.localX, C.MENU_CREATURE_LOCAL_X);
  assert.equal(skel.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.deepEqual(skel.spreadM, [[0.1, -0.2], [-0.1, 0.2]], 'two skeletons');
  assert.equal(ogre.spreadM, undefined);
  assert.equal(row.spreadM, undefined);
  assert.equal(skel.scale, 1);
  assert.equal(skel.floorY, C.MENU_FLOOR_Y);
  const spider = byId('spider');
  assert.equal(spider.template.path, '@Templates/Creatures/SpiderShapes.hstf');
  assert.deepEqual(spider.homeKeys, ['webbedhall', 'eggchamber', 'silkshaft']);
  assert.equal(spider.scale, 1.5);
  assert.equal(spider.yawDeg, 270, 'spider turns a further 90 degrees: MENU_CREATURE_YAW_DEG + 90');
  assert.equal(spider.yawDeg, C.MENU_CREATURE_YAW_DEG + 90);
  assert.equal(spider.spreadM, undefined);
  const darkelf = byId('darkelf');
  assert.equal(darkelf.template.path, '@Templates/Creatures/DarkElfShapes.hstf');
  assert.deepEqual(darkelf.homeKeys, ['poisongarden', 'shadowcourt', 'assassinsgate']);
  assert.equal(darkelf.scale, 1.2);
  assert.equal(darkelf.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.equal(darkelf.spreadM, undefined);
  const basilisk = byId('basilisk');
  assert.equal(basilisk.template.path, '@Templates/Creatures/BasiliskShapes.hstf');
  assert.deepEqual(basilisk.homeKeys, ['stonegarden', 'serpentpit']);
  assert.equal(basilisk.scale, 1.8);
  assert.equal(basilisk.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.equal(basilisk.spreadM, undefined);
  const kobold = byId('kobold');
  assert.equal(kobold.template.path, '@Templates/Creatures/KoboldShapes.hstf');
  assert.deepEqual(kobold.homeKeys, ['oreshaft', 'minecart', 'lamproom']);
  assert.equal(kobold.scale, 1.15);
  assert.equal(kobold.yawDeg, 270, 'kobold turns a further 90 degrees like the spider');
  assert.equal(kobold.yawDeg, C.MENU_CREATURE_YAW_DEG + 90);
  assert.equal(kobold.spreadM, undefined);
  const goblin = byId('goblin');
  assert.equal(goblin.template.path, '@Templates/Creatures/GoblinShapes.hstf');
  assert.deepEqual(goblin.homeKeys, ['mudtunnels', 'goblinpit', 'junkheap']);
  assert.equal(goblin.scale, 1.4);
  assert.equal(goblin.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.equal(goblin.spreadM, undefined);
  const wyrm = byId('wyrm');
  assert.equal(wyrm.template.path, '@Templates/Creatures/WyrmShapes.hstf');
  assert.deepEqual(wyrm.homeKeys, ['scorchedhall', 'hoardchamber']);
  assert.equal(wyrm.scale, 1.5);
  assert.equal(wyrm.yawDeg, C.MENU_CREATURE_YAW_DEG + 90, 'the wyrm snout points to model +Z like the kobold');
  assert.equal(wyrm.spreadM, undefined);
  const slime = byId('slime');
  assert.equal(slime.template.path, '@Templates/Creatures/SlimeShapes.hstf');
  assert.deepEqual(slime.homeKeys, ['oozepit', 'greengrotto', 'dripcave']);
  assert.equal(slime.scale, 1.3);
  assert.equal(slime.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.equal(slime.spreadM, undefined);
  const lich = byId('lich');
  assert.equal(lich.template.path, '@Templates/Creatures/LichShapes.hstf');
  assert.deepEqual(lich.homeKeys, ['bonethrone']);
  assert.equal(lich.scale, 1.5);
  assert.equal(lich.yawDeg, C.MENU_CREATURE_YAW_DEG + 180, 'the lich is turned half a turn from the default to put his back to the backrest (LICH_YAW_DEG)');
  assert.equal(lich.spreadM, undefined);
  const wraith = byId('wraith');
  assert.equal(wraith.template.path, '@Templates/Creatures/WraithShapes.hstf');
  assert.deepEqual(wraith.homeKeys, ['chasmbridge', 'tollgate']);
  assert.equal(wraith.scale, 1.25, 'WRAITH_SCALE');
  assert.equal(wraith.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.equal(wraith.localX, C.MENU_CREATURE_LOCAL_X);
  assert.equal(wraith.spreadM, undefined);
  // the extra copies reuse their first row's template and scale and are skipped by the bestiary; wraith2 takes whichever of the wraith's two chambers the first left
  for (const [id, of] of [['wraith2', 'wraith'], ['slime2', 'slime'], ['orc2', 'orc'], ['orc3', 'orc'], ['cultist2', 'cultist'], ['cultist3', 'cultist'], ['skeleton2', 'skeleton'], ['skeleton3', 'skeleton'], ['skeleton4', 'skeleton'], ['skeleton5', 'skeleton']]) {
    assert.equal(byId(id).template.path, byId(of).template.path, id + ' template');
    assert.equal(byId(id).scale, byId(of).scale, id + ' scale');
    assert.equal(byId(id).bestiarySkip, true, id + ' bestiary skips it');
    assert.ok(byId(id).homeKeys.length > 0, id + ' has home keys');
  }
  assert.deepEqual([...byId('wraith2').homeKeys].sort(), [...wraith.homeKeys].sort());
  const sets = [row.homeKeys, byId('toad').homeKeys, skel.homeKeys, spider.homeKeys, darkelf.homeKeys, basilisk.homeKeys, kobold.homeKeys, goblin.homeKeys, wyrm.homeKeys, slime.homeKeys, lich.homeKeys];
  for (let a = 0; a < 11; a++) for (let b = a + 1; b < 11; b++) assert.ok(sets[a].every((k) => !sets[b].includes(k)), `home sets ${a} and ${b} are disjoint`);
  const all = sets.flat();
  assert.equal(new Set(all).size, 29, 'twenty-nine distinct home keys');
  assert.equal(row.localX, C.MENU_CREATURE_LOCAL_X);
  assert.equal(row.yawDeg, C.MENU_CREATURE_YAW_DEG);
  assert.equal(row.scale, C.MENU_CREATURE_SCALE);
  assert.equal(row.floorY, C.MENU_FLOOR_Y);
  assert.equal(C.CREATURE_DROP_DELAY_S, DELAY);
  assert.equal(C.CREATURE_DROP_HEIGHT_M, HEIGHT);
  assert.equal(C.CREATURE_DROP_FALL_S, FALL);
  assert.equal(C.CREATURE_BOUNCE_PEAK_M, PEAK);
  assert.equal(C.CREATURE_BOUNCE_S, BOUNCE);
  assert.ok(!GC.includes('BULLS_HALL_KEY'));
  assert.match(ONUPDATE_HEAD, /else if \(!this\.menuShowing && !NetworkingService\.get\(\)\.isServerContext\(\)\) \{\s+this\.ensureMenuCreature\(\)\.catch\(\(\) => undefined\);\s+this\.matchCreature\(Math\.min\(ev\.deltaTime, 0\.1\)\);/);
  assert.ok(HUD.includes("const BUILD_STAMP = '2026-12-17-art-51';"));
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
  // the one lifted row takes the first menu chamber among its legacy home keys (Maze Gate, slot 1), not slot 5 any more: the tour places each row on its own home chamber
  const slot = menuSlotOf(C, 0);
  assert.equal(slot, 1);
  assert.deepEqual(c.menuTourList(), [{ i: 0, slot }]);
  menuTile(c, C, slot);
  c.menuCamera(0.016);
  assertOnPad(c, C, 0.46, slot);
  camera.aspectRatio = 1.2;
  c.menuCamera(0.016);
  assertOnPad(c, C, 1.2, slot);
  c.menuShowing = true; frame(c);
  assertOnPad(c, C, 1.2, slot);
  assert.equal(c.creatures[0].dropState, 0);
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
    assert.equal(c.creatures[0].placed, true);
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
  const tf = c.creatures[0].entity.tf;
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
  assert.equal(c.creatures[0].placed, false);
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
  assert.equal(c.creatures[0].dropState, 0);
  // tile exists but still dropping
  tileAt(c, slot, 'bullshall');
  c.intro.done[slot] = false;
  for (let i = 0; i < 10; i++) c.matchCreature(0.016);
  assert.ok(parked(c), 'dropping: parked');
  assert.equal(c.creatures[0].dropState, 0);
  assert.deepEqual(creatureLogs(logs), [], 'no verdict mid-intro');
  // settled: the delay runs first, still parked and silent
  c.intro.done[slot] = true;
  c.matchCreature(0.016);
  assert.equal(c.creatures[0].dropState, 1);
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
  assert.equal(c.creatures[0].dropState, 0);
});

test('(e) new deal: onIntroStart re-parks, the creature then drops onto the new slot; the log repeats for the new board', async () => {
  const { c, C, logs } = make();
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 3, 'bullshall');
  frame(c);
  assertOnPad(c, C, 0.46, 3);
  startIntro(c, true, false);
  assert.equal(c.creatures[0].log, '');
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
  menuTile(c, C, menuSlotOf(C, 0));
  c.menuCamera(0.016);
  assert.ok(!parked(c));
  c.creatures[0].log = 'slot=5';
  c.leaveMenu(false);
  assert.equal(c.creatures[0].log, '');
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
  assert.equal(a.logs.filter((l) => l === '[DcMenuBg] creature spawned phase=0.00s').length, 1);
  const b = make();
  b.c.menuShowing = false;
  frame(b.c); frame(b.c); frame(b.c);
  await new Promise((r) => setImmediate(r));
  assert.equal(b.creatureSpawns.length, 1);
  assert.ok(b.c.creatures[0].entity !== null);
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
  assert.equal(d.c.creatures[0].placed, false);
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
    assert.equal(c.creatures[0].entity, null);
    assert.equal(c.creatures[0].placed, false);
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
      assert.equal(t.c.home().key, want, label);
      assert.equal(t.c.home().slot, SLOT_OF[want], label);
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
  assert.equal(c.home().key, 'bullshall');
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

test('(i) the guided lesson board (LESSON_BOARD from real data, shipped three-row table): Ossuary 3, Bone Stacks 4, Catacomb Stairs 5, Mess Hall 16, War Room 17, Fighting Pit 18; the skeleton takes Ossuary (slot 3), the orc Fighting Pit (slot 18), each drops there; the minotaur has no home and stays parked', async () => {
  const lesson = createLessonMatch();
  const names = buildMatchView(lesson.game, 0).spaces.map((s) => s.name);
  assert.equal(names.length, 20);
  const validKeys = [...between(MENU, 'const TILE_TEMPLATE_KEYS', '];').matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
  const keyOf = (n) => { const k = n.toLowerCase().replace(/[^a-z]/g, ''); return validKeys.includes(k) ? k : ''; };
  const keys = names.map(keyOf);
  assert.equal(keys.indexOf('ossuary'), 3);
  assert.equal(keys.indexOf('bonestacks'), 4);
  assert.equal(keys.indexOf('catacombstairs'), 5);
  assert.equal(keys.indexOf('messhall'), 16);
  assert.equal(keys.indexOf('warroom'), 17);
  assert.equal(keys.indexOf('fightingpit'), 18);
  for (const k of ['bullshall', 'hornedthrone', 'mazegate']) assert.equal(keys.indexOf(k), -1, `${k} not on the lesson board`);
  const { c, C, logs, feedback } = await matchSetup(true, { shipped: true });
  c.spaceKeys = keys; // what DcTileKeysEvent delivers
  for (let s = 0; s < 20; s++) {
    const w = c.wantedKey(20, s);
    if (w && w.real) tileAt(c, s, w.key);
  }
  assert.equal(c.home(0).slot, -1, 'minotaur: no home on the lesson board');
  assert.equal(c.home(1).slot, -1, 'ogre: its Mushroom Grove set is not on the lesson board');
  assert.equal(c.home(2).slot, 18, 'orc');
  assert.equal(c.home(2).key, 'fightingpit');
  assert.equal(c.home(3).slot, 3, 'skeleton');
  assert.equal(c.home(3).key, 'ossuary');
  // main (2026-12-18): the extra copies orc2 (War Room first) and skeleton2 (Bone Stacks first) have their own homes, so slots 17 and 4 settling drops THEM; the first orc and skeleton still wait for Fighting Pit and Ossuary
  const orc2 = rowIdx(C, 'orc2'), skeleton2 = rowIdx(C, 'skeleton2');
  assert.equal(c.home(orc2).slot, 17, 'orc2: War Room'); assert.equal(c.home(orc2).key, 'warroom');
  assert.equal(c.home(skeleton2).slot, 4, 'skeleton2: Bone Stacks'); assert.equal(c.home(skeleton2).key, 'bonestacks');
  c.intro.done[17] = true;
  c.intro.done[4] = true;
  for (let i = 0; i < 100; i++) frame(c);
  assert.ok(parked(c, 0));
  assert.ok(parked(c, 1));
  assert.ok(parked(c, 2));
  assert.ok(parked(c, 3));
  assertOnPad(c, C, 0.46, 17, orc2);
  assertOnPad(c, C, 0.46, 4, skeleton2);
  c.intro.done[18] = true;
  c.intro.done[3] = true;
  for (let i = 0; i < 80; i++) frame(c);
  assert.ok(parked(c, 0), 'minotaur stays parked');
  assertOnPad(c, C, 0.46, 18, 2);
  assertOnPad(c, C, 0.46, 3, 3);
  assert.deepEqual(creatureLogs(logs).slice().sort(), ['[DcCreature] orc slot=18 key=fightingpit', '[DcCreature] orc2 slot=17 key=warroom', '[DcCreature] skeleton slot=3 key=ossuary', '[DcCreature] skeleton2 slot=4 key=bonestacks'], 'no parked verdict while the intro runs');
  c.intro = null; // intro over: the minotaur's parked verdict is now logged once
  for (let i = 0; i < 3; i++) frame(c);
  // every row's verdict on the lesson board; main (2026-12-18) rows: cultist2/3 take Ritual Circle and Crypt Stairs, orc2/orc3 War Room and Mess Hall, skeleton2..5 Bone Stacks, Catacomb Stairs, Assassin's Gate, Serpent Pit; slime2 (Drip Cave) and both wraiths (Chasm Bridge, Toll Gate) have no home here
  assert.deepEqual(creatureLogs(logs).slice().sort(), ['[DcCreature] basilisk slot=10 key=stonegarden', '[DcCreature] castle parked', '[DcCreature] cultist slot=12 key=candlenave', '[DcCreature] cultist2 slot=13 key=ritualcircle', '[DcCreature] cultist3 slot=14 key=cryptstairs', '[DcCreature] darkelf slot=7 key=poisongarden', '[DcCreature] frostbight parked', '[DcCreature] goblin parked', '[DcCreature] gorehorn parked', '[DcCreature] kobold parked', '[DcCreature] lich parked', '[DcCreature] minotaur parked', '[DcCreature] ogre parked', '[DcCreature] orc slot=18 key=fightingpit', '[DcCreature] orc2 slot=17 key=warroom', '[DcCreature] orc3 slot=16 key=messhall', '[DcCreature] shrineguardians parked', '[DcCreature] skeleton slot=3 key=ossuary', '[DcCreature] skeleton2 slot=4 key=bonestacks', '[DcCreature] skeleton3 slot=5 key=catacombstairs', '[DcCreature] skeleton4 slot=9 key=assassinsgate', '[DcCreature] skeleton5 slot=11 key=serpentpit', '[DcCreature] slime parked', '[DcCreature] slime2 parked', '[DcCreature] spider slot=0 key=webbedhall', '[DcCreature] ssarak parked', '[DcCreature] thief slot=19 key=thief', '[DcCreature] toad parked', '[DcCreature] vampire parked', '[DcCreature] wizard parked', '[DcCreature] wraith parked', '[DcCreature] wraith2 parked', '[DcCreature] wyrm parked']);
  assert.ok(parked(c, 0));
  assert.equal(feedback.filter((f) => f.name === 'introTileLanded').length, 4, 'orc, skeleton, orc2 and skeleton2 each drop once');
});

test('shipped table: a board holding both home sets places both, each on its own chamber, in table order; disjoint sets never contest', async () => {
  const { c, C } = make({ shipped: true });
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 3, 'mazegate'); tileAt(c, 5, 'warroom'); tileAt(c, 9, 'hornedthrone'); tileAt(c, 12, 'fightingpit'); tileAt(c, 14, 'messhall');
  assert.deepEqual(c.home(0), { slot: 9, key: 'hornedthrone' }, 'hornedthrone outranks mazegate');
  assert.deepEqual(c.home(1), { slot: -1, key: '' }, 'ogre: no home');
  assert.deepEqual(c.home(16), { slot: 2, key: 'glowcapden' }, 'toad (row 16): the empty-slot mock pattern deals Glowcap Den at slot 2');
  assert.deepEqual(c.home(2), { slot: 12, key: 'fightingpit' }, 'orc');
  frame(c);
  assertOnPad(c, C, 0.46, 9, 0);
  assertOnPad(c, C, 0.46, 12, 2);
  // the minotaur takes its first key in table order (bullshall > hornedthrone > mazegate), the orc its own (fightingpit > warroom > messhall)
  tileAt(c, 7, 'bullshall');
  assert.equal(c.home(0).slot, 7);
  assert.equal(c.home(0).key, 'bullshall');
  assert.equal(c.home(2).slot, 12);
});

test('shipped table: a board holding all three home sets places each creature on its own chamber, in table order', async () => {
  const { c, C } = make({ shipped: true });
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 2, 'catacombstairs'); tileAt(c, 3, 'mazegate'); tileAt(c, 5, 'warroom'); tileAt(c, 8, 'bonestacks'); tileAt(c, 9, 'hornedthrone');
  tileAt(c, 12, 'fightingpit'); tileAt(c, 14, 'messhall'); tileAt(c, 16, 'ossuary');
  assert.deepEqual(c.home(0), { slot: 9, key: 'hornedthrone' });
  assert.deepEqual(c.home(1), { slot: -1, key: '' }, 'ogre: no home');
  assert.deepEqual(c.home(16), { slot: 6, key: 'glowcapden' }, 'toad (row 16): the empty-slot mock pattern deals Glowcap Den at slot 6');
  assert.deepEqual(c.home(2), { slot: 12, key: 'fightingpit' }, 'orc');
  assert.deepEqual(c.home(3), { slot: 16, key: 'ossuary' }, 'ossuary outranks bonestacks and catacombstairs');
  frame(c);
  assertOnPad(c, C, 0.46, 9, 0);
  assertOnPad(c, C, 0.46, 12, 2);
  assertOnPad(c, C, 0.46, 16, 3);
  assert.equal(new Set([0, 16, 2, 3].map((i) => c.creatures[i].homeSlot)).size, 4, 'four distinct chambers');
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
      assert.equal(c.creatures[0].dropState, 2);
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
  c.creaturePad = (s, i) => { if (c.creatures[0].dropT - DELAY >= FALL) { calls++; if (calls === 1) throw new Error('fx'); } return orig(s, i); };
  assert.doesNotThrow(() => run(t, fixedDts(70, 1 / 60)));
  assert.equal(c.creatures[0].dropState, 2);
  assert.equal(c.creatures[0].landSent, true);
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
  assert.equal(c.creatures[0].dropState, 1);
  assert.ok(parked(c));
  c.intro = null;
  const s = run(t, fixedDts(90, 1 / 60));
  assert.ok(s.some((r) => !r.parked && r.y - floorY(C) > 2), 'fell from above');
  assert.equal(t.feedback.length, 1);
  assertOnPad(c, C, 0.46, 9);
  assert.equal(c.creatures[0].dropState, 2);
});

test('(l) intro object cleared mid-fall: continues to touchdown, bounce and rest; sound once', async () => {
  const t = await matchSetup();
  const { c, C } = t;
  tileAt(c, 9, 'bullshall');
  c.intro.done[9] = true;
  run(t, fixedDts(25, 1 / 60)); // T ~ 0.417, e ~ 0.167: falling
  assert.equal(t.feedback.length, 0);
  assert.ok(!parked(c));
  const midY = c.creatures[0].entity.tf.worldPosition.y;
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
  assert.equal(c.creatures[0].dropState, 0);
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
  assert.equal(c.creatures[0].dropState, 0);
  assert.ok(parked(c));
  c.intro.done[16] = true; // the intro tick settles the tile ...
  c.endIntro(0.46, ''); // ... and ends the intro in the same frame
  assert.equal(c.intro, null);
  assert.ok(events.some((x) => x.e === 'DcIntroDoneEvent'), 'natural end sends done');
  assert.equal(c.creatures[0].dropState, 1, 'stopIntro armed the drop');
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
  assert.equal(c.creatures[0].dropState, 0);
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
  assert.equal(c.creatures[0].dropState, 2);
  for (let i = 0; i < 80; i++) { frame(c); assertOnPad(c, C, 0.46, 12); }
  assert.equal(t.feedback.length, 0);
});

test('(m) snapped quick intro ending right away (stopIntro with snapped): placed at rest immediately, no fall, no sound', async () => {
  const t = await matchSetup(false);
  const { c, C } = t;
  tileAt(c, 12, 'bullshall');
  c.intro.snapped = true;
  c.endIntro(0.46, ' (max time)');
  assert.equal(c.creatures[0].dropState, 0, 'stopIntro does not arm a snapped intro');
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
  assert.equal(c.creatures[0].dropState, 1);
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
  assert.equal(t.c.creatures[0].dropState, 0);
});

// ---------------------------------------------------------------- (n) cancel and re-arm
const midFall = async () => {
  const t = await matchSetup();
  tileAt(t.c, 9, 'bullshall');
  t.c.intro.done[9] = true;
  run(t, fixedDts(25, 1 / 60));
  assert.equal(t.c.creatures[0].dropState, 1);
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
  assert.equal(c.creatures[0].dropState, 0);
  assert.equal(c.creatures[0].dropT, 0);
  assert.equal(c.creatures[0].dropSlot, -1);
  assert.equal(c.creatures[0].landSent, false);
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
  assert.equal(t.c.creatures[0].landSent, true);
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
  // menu frames: the creature stands at rest on its menu chamber, never lifted, no sound
  const slotN = menuSlotOf(b.C, 0);
  menuTile(b.c, b.C, slotN);
  for (let i = 0; i < 40; i++) { frame(b.c); assertOnPad(b.c, b.C, 0.46, slotN); }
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
  assert.equal(c.creatures[0].placed, false);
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

// ================================================================ multi-creature cases (rows 1 and 2 injected into the lifted CREATURES table)
const okEntity = (opts) => { const tf = { worldPosition: opts.position, worldRotation: opts.rotation }; const e = { valid: true, tf, phases: [], loopPhases: [], getComponent: (k) => (k === AnimatorStub ? { setPhase: (v) => e.phases.push(v) } : k === LoopStub ? { setPhase: (v) => e.loopPhases.push(v) } : tf) };
      return e; };
const matchSetupX = async (extra, full = true) => {
  const t = make({ extra });
  t.c.menuShowing = false;
  await settle(t.c);
  startIntro(t.c, full);
  return t;
};
const idLogs = (logs, id) => creatureLogs(logs).filter((l) => l.startsWith(`[DcCreature] ${id} `));
const KOB = { id: 'kobold', homeKeys: ['goblinpit', 'junkheap'] };
const slotOf = (c, i) => c.creatures[i].homeSlot;

// ---------------------------------------------------------------- (q) shared home keys never share a chamber
test('(q) overlapping homeKeys: table order wins a contested chamber; the loser takes its next key; nobody shares a pad', async () => {
  const t = make({ extra: [{ id: 'alt', homeKeys: ['bullshall', 'warroom'] }, { id: 'third', homeKeys: ['bullshall', 'fightingpit', 'mazegate'] }] });
  const { c, C, logs } = t;
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 4, 'bullshall'); tileAt(c, 15, 'warroom'); tileAt(c, 11, 'fightingpit'); tileAt(c, 2, 'mazegate');
  frame(c);
  assert.deepEqual([0, 1, 2].map((i) => [c.creatures[i].homeSlot, c.creatures[i].homeKey]), [[4, 'bullshall'], [15, 'warroom'], [11, 'fightingpit']]);
  for (const [i, slot] of [[0, 4], [1, 15], [2, 11]]) assertOnPad(c, C, 0.46, slot, i);
  assert.equal(new Set([0, 1, 2].map((i) => slotOf(c, i))).size, 3);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=4 key=bullshall', '[DcCreature] alt slot=15 key=warroom', '[DcCreature] third slot=11 key=fightingpit']);
});

test('(q) only the contested chamber on the board: the first row takes it, later rows park (never share)', async () => {
  const t = make({ extra: [{ id: 'alt', homeKeys: ['bullshall'] }, { id: 'third', homeKeys: ['bullshall', 'warroom'] }] });
  const { c, C, logs } = t;
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 7, 'bullshall');
  for (let i = 0; i < 4; i++) frame(c);
  assertOnPad(c, C, 0.46, 7, 0);
  assert.ok(parked(c, 1) && parked(c, 2));
  assert.deepEqual([c.creatures[1].placed, c.creatures[2].placed], [false, false]);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=7 key=bullshall', '[DcCreature] alt parked', '[DcCreature] third parked']);
});

test('(q) the same key dealt twice: row 0 takes the lowest slot, row 1 the next one (a chamber is taken per slot, not per key)', async () => {
  const t = make({ extra: [{ id: 'alt', homeKeys: ['bullshall'] }, { id: 'third', homeKeys: ['bullshall'] }] });
  const { c, C } = t;
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 15, 'bullshall'); tileAt(c, 6, 'bullshall');
  frame(c);
  assertOnPad(c, C, 0.46, 6, 0);
  assertOnPad(c, C, 0.46, 15, 1);
  assert.ok(parked(c, 2), 'no third chamber: parked');
});

test('(q) exhaustive: all 64 boards over 6 keys, with and without duplicate chambers, match an independent greedy reference', () => {
  const POOL = ['bullshall', 'fightingpit', 'warroom', 'goblinpit', 'mazegate', 'ritualcircle'];
  const extra = [{ id: 'alt', homeKeys: ['warroom', 'bullshall', 'goblinpit'] }, { id: 'third', homeKeys: ['bullshall', 'ritualcircle', 'fightingpit'] }];
  for (const dup of [false, true]) {
    for (let mask = 0; mask < 64; mask++) {
      const t = make({ extra });
      const { c, C } = t;
      c.menuShowing = false;
      const keyAt = new Array(20).fill('soulvault'); // empty slots show the mock pattern (tollgate/glowcapden) in a match, so fill with a key no row wants
      POOL.forEach((k, i) => {
        if (!(mask & (1 << i))) return;
        keyAt[(i * 3 + 1) % 20] = k;
        if (dup && i % 2 === 0) keyAt[(i * 3 + 10) % 20] = k;
      });
      keyAt.forEach((k, s) => { c.spaceKeys[s] = k; });
      c.assignCreatureHomes();
      const taken = new Set();
      C.CREATURES.forEach((row, i) => {
        let want = { slot: -1, key: '' };
        for (const k of row.homeKeys) {
          const s = keyAt.findIndex((kk, ss) => kk === k && !taken.has(ss));
          if (s >= 0) { want = { slot: s, key: k }; break; }
        }
        if (want.slot >= 0) taken.add(want.slot);
        assert.deepEqual({ slot: c.creatures[i].homeSlot, key: c.creatures[i].homeKey }, want, `mask ${mask} dup ${dup} row ${i}`);
      });
    }
  }
});

// ---------------------------------------------------------------- (r) independent drop clocks
for (const [label, slots] of [['row 0 tile settles first, row 1 last', [3, 12]], ['row 1 tile settles first, row 0 last', [12, 3]]]) {
  test(`(r) each creature drops on its own clock: ${label}; one touchdown feedback each, at its own pad`, async () => {
    const t = await matchSetupX([KOB]);
    const { c, C, feedback } = t;
    const [s0, s1] = [slots[0] === 3 ? 3 : 12, slots[0] === 3 ? 12 : 3]; // slot of the row that settles first / last
    const first = slots[0] === 3 ? 0 : 1;
    const second = 1 - first;
    const slotFor = { 0: 3, 1: 12 };
    tileAt(c, 3, 'bullshall'); tileAt(c, 12, 'goblinpit');
    assert.ok(s0 !== s1);
    c.intro.done[slotFor[first]] = true;
    for (let i = 0; i < 70; i++) frame(c, 1 / 60);
    assert.equal(c.creatures[first].dropState, 2, 'early creature has finished');
    assert.equal(c.creatures[second].dropState, 0, 'late creature has not started');
    assert.ok(parked(c, second));
    assert.equal(c.creatures[second].dropT, 0);
    assert.equal(feedback.length, 1);
    assertOnPad(c, C, 0.46, slotFor[first], first);
    const doneClock = c.creatures[first].dropT;
    // the late tile settles: its clock starts from zero, the finished one is untouched
    c.intro.done[slotFor[second]] = true;
    let sawFall = false;
    for (let n = 1; n <= 70; n++) {
      frame(c, 1 / 60);
      assert.equal(c.creatures[first].dropT, doneClock, 'finished creature clock frozen');
      if (c.creatures[second].dropState === 1) near(c.creatures[second].dropT, n / 60, 1e-9);
      const e = c.creatures[second].dropT - DELAY;
      if (c.creatures[second].dropState === 1 && e >= 0 && e < FALL) {
        sawFall = true;
        near(c.creatures[second].entity.tf.worldPosition.y - rowFloor(C, second), expLift(e), 1e-9);
      }
      assertOnPad(c, C, 0.46, slotFor[first], first);
    }
    assert.ok(sawFall);
    assert.equal(c.creatures[second].dropState, 2);
    assertOnPad(c, C, 0.46, slotFor[second], second);
    assert.equal(feedback.length, 2, 'one touchdown each');
    for (const [k, who] of [[0, first], [1, second]]) {
      const m = c.creaturePad(slotFor[who], who);
      assert.equal(feedback[k].name, 'introTileLanded');
      near(feedback[k].opts.position.x, m.x); near(feedback[k].opts.position.z, m.z);
      assert.equal(feedback[k].opts.haptic, false);
    }
    assert.deepEqual([c.creatures[0].landSent, c.creatures[1].landSent], [true, true]);
    for (let i = 0; i < 100; i++) frame(c, 1 / 60);
    assert.equal(feedback.length, 2, 'never repeated');
  });
}

test('(r) both home tiles settle in the same frame: both drop together, each with exactly one touchdown; an uneven-dt run keeps both clocks equal', async () => {
  const t = await matchSetupX([KOB]);
  const { c, C, feedback } = t;
  tileAt(c, 3, 'bullshall'); tileAt(c, 12, 'goblinpit');
  c.intro.done[3] = true; c.intro.done[12] = true;
  for (const dt of unevenDts(60)) { frame(c, dt); assert.equal(c.creatures[0].dropT, c.creatures[1].dropT); }
  assert.deepEqual([c.creatures[0].dropState, c.creatures[1].dropState], [2, 2]);
  assert.equal(feedback.length, 2);
  assertOnPad(c, C, 0.46, 3, 0); assertOnPad(c, C, 0.46, 12, 1);
});

test('(r) snapped intro and abort send every creature straight to rest, no sound; the natural end arms each settled row', async () => {
  const a = await matchSetupX([KOB]);
  tileAt(a.c, 3, 'bullshall'); tileAt(a.c, 12, 'goblinpit');
  a.c.intro.snapped = true;
  frame(a.c);
  assert.deepEqual([a.c.creatures[0].dropState, a.c.creatures[1].dropState], [2, 2]);
  assertOnPad(a.c, a.C, 0.46, 3, 0); assertOnPad(a.c, a.C, 0.46, 12, 1);
  assert.equal(a.feedback.length, 0);
  const b = await matchSetupX([KOB]);
  tileAt(b.c, 3, 'bullshall'); tileAt(b.c, 12, 'goblinpit');
  b.c.intro.done[3] = true;
  frame(b.c);
  b.c.onIntroAbort();
  for (let i = 0; i < 90; i++) frame(b.c);
  assertOnPad(b.c, b.C, 0.46, 3, 0); assertOnPad(b.c, b.C, 0.46, 12, 1);
  assert.equal(b.feedback.length, 0);
  const n = await matchSetupX([KOB], false);
  tileAt(n.c, 3, 'bullshall'); tileAt(n.c, 12, 'goblinpit');
  n.c.intro.done[3] = true; n.c.intro.done[12] = true;
  n.c.endIntro(0.46, '');
  assert.deepEqual([n.c.creatures[0].dropState, n.c.creatures[1].dropState], [1, 1], 'stopIntro armed both');
});

// ---------------------------------------------------------------- (s) spawn once each, failures independent
test('(s) each creature is spawned exactly once across menu -> match -> menu -> match, with its own spawned log', async () => {
  const t = make({ extra: [KOB, { id: 'imp', homeKeys: ['ritualcircle'] }] });
  const { c, creatureSpawns, logs } = t;
  frame(c);
  await settle(c);
  await new Promise((r) => setImmediate(r));
  c.leaveMenu(false);
  for (let i = 0; i < 3; i++) frame(c);
  c.menuShowing = true; frame(c);
  c.leaveMenu(false);
  frame(c); frame(c);
  c.onMenuShown(); frame(c); c.leaveMenu(false); frame(c);
  await new Promise((r) => setImmediate(r));
  const paths = creatureSpawns.map((o) => o.templateAsset.path);
  assert.deepEqual(paths.slice().sort(), [t.C.CREATURES[0].template.path, '@Test/imp', '@Test/kobold'].sort());
  assert.deepEqual(logs.filter((l) => l.startsWith('[DcMenuBg] creature')).sort(), ['[DcMenuBg] creature imp spawned phase=0.00s', '[DcMenuBg] creature kobold spawned phase=0.00s', '[DcMenuBg] creature spawned phase=0.00s']);
  assert.ok(c.creatures.every((cs) => cs.entity !== null && cs.tried));
  // each spawn carries its own row's scale and parks off the table
  creatureSpawns.forEach((o) => { assert.equal(o.position.x, PARK); });
});

for (const [failing, mode] of [['@Test/kobold', 'throw'], ['@Test/kobold', 'invalid'], ['minotaur', 'throw']]) {
  test(`(s) a failed spawn of ${failing} (${mode}) is logged once with its id, not retried, and does not touch the other creature`, async () => {
    const isFail = (opts) => (failing === 'minotaur' ? opts.templateAsset.path.startsWith('@Templates/') : opts.templateAsset.path === failing);
    const spawn = async (opts) => { if (isFail(opts)) { if (mode === 'throw') throw new Error('nope'); return { valid: false }; } return okEntity(opts); };
    const t = make({ spawn, extra: [KOB] });
    const { c, C, logs, creatureSpawns } = t;
    c.menuShowing = false;
    tileAt(c, 4, 'bullshall'); tileAt(c, 12, 'goblinpit');
    for (let i = 0; i < 3; i++) assert.doesNotThrow(() => frame(c));
    await new Promise((r) => setImmediate(r));
    for (let i = 0; i < 4; i++) assert.doesNotThrow(() => frame(c));
    await new Promise((r) => setImmediate(r));
    assert.equal(creatureSpawns.length, 2, 'one attempt each, no retry');
    const bad = failing === 'minotaur' ? 0 : 1, good = 1 - bad;
    const label = bad === 0 ? 'creature' : 'creature kobold';
    assert.equal(c.creatures[bad].entity, null);
    assert.equal(c.creatures[bad].placed, false);
    assert.equal(c.creatures[bad].spawning, false);
    assert.equal(logs.filter((l) => l.startsWith(`[DcMenuBg] ${label} failed`)).length, 1);
    assert.ok(logs.includes(`[DcMenuBg] ${label} failed ${mode === 'throw' ? 'nope' : 'entity not valid'}`));
    assert.ok(c.creatures[good].entity !== null && c.creatures[good].placed, 'the other creature is on its pad');
    assertOnPad(c, C, 0.46, good === 0 ? 4 : 12, good);
    assert.ok(logs.includes(`[DcMenuBg] ${good === 0 ? 'creature' : 'creature kobold'} spawned phase=0.00s`));
  });
}

// ---------------------------------------------------------------- (t) the menu backdrop tours the creatures (main 2026-12-18; it showed row 0 only before)
test('(t) menu backdrop: every touring row stands on its own home chamber, a row whose chamber is not dealt stays parked and is never written', async () => {
  const t = make({ extra: [{ id: 'alt', homeKeys: ['bullshall'] }, KOB] });
  const { c, C } = t;
  await settle(c);
  // rows: 0 takes Maze Gate (slot 1, the first menu chamber among its legacy keys), alt takes Bull's Hall (slot 5), kobold Goblin Pit (slot 2)
  const slots = [menuSlotOf(C, 0), menuSlotOf(C, 1), menuSlotOf(C, 2)];
  assert.deepEqual(slots, [1, 5, 2]);
  assert.deepEqual(c.menuTourList().map((e) => [e.i, e.slot]).sort((a, b) => a[0] - b[0]), [[0, 1], [1, 5], [2, 2]]);
  menuTile(c, C, slots[0]);
  menuTile(c, C, slots[1]); // the kobold's chamber (slot 2) is not dealt
  let writes = 0;
  {
    const tf = c.creatures[2].entity.tf;
    let pos = tf.worldPosition;
    Object.defineProperty(tf, 'worldPosition', { get: () => pos, set: (v) => { writes++; pos = v; } });
  }
  for (let i = 0; i < 30; i++) { frame(c); c.menuCamera(0.016); }
  assertOnPad(c, C, 0.46, slots[0], 0);
  assertOnPad(c, C, 0.46, slots[1], 1);
  assert.equal(writes, 0, 'the kobold row (no chamber on the board) never moved');
  assert.ok(parked(c, 2));
  assert.equal(c.creatures[2].placed, false);
  assert.equal(t.feedback.length, 0);
  // its chamber arrives: it is placed on that slot too
  menuTile(c, C, slots[2]);
  c.menuCamera(0.016);
  assertOnPad(c, C, 0.46, slots[2], 2);
  // leaving the menu parks every row
  c.leaveMenu(false);
  assert.ok(parked(c, 0) && parked(c, 1) && parked(c, 2));
});

test('(t) menu ready: only the tour\'s first row gates DcMenuBgReadyEvent (a failed or unspawned later row never holds the load screen)', () => {
  const body = between(GC, '  private checkMenuReady(', '  private parkCreature(');
  assert.match(body, /const cs = this\.creatures\[this\.menuTourFirst\(\)\]!;/);
  assert.ok(!/CREATURES\.length|for \(/.test(body), 'no loop over the other rows');
  assert.match(between(GC, '  private menuTourFirst(', '  /** Per-frame menu camera'), /return tour\[0\]!\.i;/);
});

// ---------------------------------------------------------------- (u) per-creature logs
test('(u) log lines carry the creature id, appear at most once per board each, repeat on a new board', async () => {
  const t = await matchSetupX([KOB, { id: 'imp', homeKeys: ['ritualcircle'] }]);
  const { c, logs } = t;
  c.intro.keysIn = true;
  for (let i = 0; i < 5; i++) frame(c);
  assert.deepEqual(creatureLogs(logs), [], 'nothing mid-intro');
  c.intro = null; // intro over with no home chambers at all
  for (let i = 0; i < 5; i++) frame(c);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur parked', '[DcCreature] kobold parked', '[DcCreature] imp parked']);
  tileAt(c, 5, 'goblinpit'); // kobold finds a home
  for (let i = 0; i < 5; i++) frame(c);
  tileAt(c, 9, 'ritualcircle');
  for (let i = 0; i < 5; i++) frame(c);
  assert.deepEqual(creatureLogs(logs).slice(3), ['[DcCreature] kobold slot=5 key=goblinpit', '[DcCreature] imp slot=9 key=ritualcircle']);
  assert.equal(idLogs(logs, 'minotaur').length, 1);
  // a new board: everyone logs once again
  startIntro(c);
  tileAt(c, 5, 'goblinpit'); tileAt(c, 9, 'ritualcircle'); tileAt(c, 2, 'bullshall');
  for (const s of [5, 9, 2]) c.intro.done[s] = true;
  const before = creatureLogs(logs).length;
  for (let i = 0; i < 100; i++) frame(c);
  const fresh = creatureLogs(logs).slice(before);
  assert.deepEqual(fresh, ['[DcCreature] minotaur slot=2 key=bullshall', '[DcCreature] kobold slot=5 key=goblinpit', '[DcCreature] imp slot=9 key=ritualcircle']);
  for (const l of creatureLogs(logs)) assert.match(l, /^\[DcCreature\] (minotaur|kobold|imp) (parked|slot=\d+ key=[a-z]+)$/);
});

// ---------------------------------------------------------------- (v) a later creature has a home, an earlier one has none
test('(v) a board with a home for creature 2 but none for creature 1 places 2 and parks 1 (no intro, and with an intro: only 2 drops)', async () => {
  const extra = [{ id: 'alt', homeKeys: ['goblinpit'] }, { id: 'third', homeKeys: ['junkheap'] }];
  const a = make({ extra });
  a.c.menuShowing = false; await settle(a.c);
  tileAt(a.c, 8, 'junkheap');
  for (let i = 0; i < 4; i++) frame(a.c);
  assert.ok(parked(a.c, 0) && parked(a.c, 1));
  assertOnPad(a.c, a.C, 0.46, 8, 2);
  assert.deepEqual(creatureLogs(a.logs), ['[DcCreature] minotaur parked', '[DcCreature] alt parked', '[DcCreature] third slot=8 key=junkheap']);
  const b = await matchSetupX(extra);
  tileAt(b.c, 8, 'junkheap');
  b.c.intro.done[8] = true;
  for (let i = 0; i < 90; i++) frame(b.c, 1 / 60);
  assertOnPad(b.c, b.C, 0.46, 8, 2);
  assert.ok(parked(b.c, 0) && parked(b.c, 1));
  assert.deepEqual(b.c.creatures.map((cs) => cs.dropState), [0, 0, 2]);
  assert.equal(b.feedback.length, 1);
});

// ---------------------------------------------------------------- (w) a drop running with no intro and no sync whose home tile changes slot or vanishes
const midDrop = async () => {
  const t = await matchSetupX([KOB]);
  tileAt(t.c, 9, 'bullshall');
  t.c.intro.done[9] = true;
  for (let i = 0; i < 25; i++) frame(t.c, 1 / 60); // mid-fall
  assert.equal(t.c.creatures[0].dropState, 1);
  t.c.intro = null; // the intro object is gone; no sync in flight
  return t;
};
const assertStateReset = (cs) => {
  assert.equal(cs.dropState, 0); assert.equal(cs.dropT, 0); assert.equal(cs.dropSlot, -1); assert.equal(cs.landSent, false);
};
for (const how of ['vanishes', 'moves to another slot']) {
  test(`(w) drop running, no intro, no sync, home tile ${how}: state reset, parked verdict logged exactly once, and a later deal drops again`, async () => {
    const t = await midDrop();
    const { c, C, logs } = t;
    assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=9 key=bullshall'], 'the drop started on slot 9');
    c.releaseSlot(9);
    if (how !== 'vanishes') tileAt(c, 14, 'bullshall');
    c.spaceKeys[9] = how === 'vanishes' ? c.spaceKeys[9] : '';
    frame(c, 1 / 60);
    assertStateReset(c.creatures[0]);
    assert.ok(parked(c), 'not left hovering');
    assert.equal(idLogs(logs, 'minotaur').filter((l) => l.endsWith('parked')).length, 1);
    for (let i = 0; i < 20; i++) frame(c, 1 / 60);
    assert.equal(idLogs(logs, 'minotaur').filter((l) => l.endsWith('parked')).length, 1, 'verdict not repeated');
    assert.equal(t.feedback.length, 0, 'the cancelled drop never sounded');
    if (how === 'vanishes') assert.ok(parked(c)); else assertOnPad(c, C, 0.46, 14); // a tile that is simply elsewhere gets a resting creature, not a hover
    // a later deal drops again with its own sound
    startIntro(c, true);
    tileAt(c, 6, 'bullshall');
    c.intro.done[6] = true;
    const s = [];
    for (let i = 0; i < 70; i++) { frame(c, 1 / 60); s.push(c.creatures[0].entity.tf.worldPosition.y - C.MENU_FLOOR_Y); }
    assert.ok(s.some((y) => y > 2), 'falls again from height');
    assert.equal(t.feedback.length, 1);
    assertOnPad(c, C, 0.46, 6);
    assert.equal(idLogs(logs, 'minotaur').filter((l) => l.endsWith('key=bullshall')).length >= 1, true);
  });
}

test('(w) while a deal is in flight (syncing) a vanished home tile does NOT cancel the drop or log a verdict', async () => {
  const t = await midDrop();
  const { c, logs } = t;
  c.syncing = true;
  c.releaseSlot(9);
  frame(c, 1 / 60);
  assert.equal(c.creatures[0].dropState, 1);
  assert.ok(parked(c));
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=9 key=bullshall'], 'no parked verdict while syncing');
  c.syncing = false;
  frame(c, 1 / 60);
  assertStateReset(c.creatures[0]);
  assert.deepEqual(creatureLogs(logs), ['[DcCreature] minotaur slot=9 key=bullshall', '[DcCreature] minotaur parked', '[DcCreature] kobold parked']);
});

test('(w) the fix is per creature: only the creature whose own tile vanished is reset; the other keeps dropping', async () => {
  const t = await matchSetupX([KOB]);
  const { c } = t;
  tileAt(c, 9, 'bullshall'); tileAt(c, 12, 'goblinpit');
  c.intro.done[9] = true; c.intro.done[12] = true;
  for (let i = 0; i < 25; i++) frame(c, 1 / 60);
  assert.deepEqual([c.creatures[0].dropState, c.creatures[1].dropState], [1, 1]);
  c.intro = null;
  c.releaseSlot(9);
  frame(c, 1 / 60);
  assertStateReset(c.creatures[0]);
  assert.equal(c.creatures[1].dropState, 1, 'kobold untouched');
  assert.ok(!parked(c, 1));
});

// ---------------------------------------------------------------- (x) assignCreatureHomes: no growth, consistent
test('(x) assignCreatureHomes: repeated calls are consistent and push to no persistent array; the method body builds no object, array or closure', () => {
  const t = make({ extra: [{ id: 'alt', homeKeys: ['bullshall', 'warroom'] }, KOB] });
  const { c, logs } = t;
  c.menuShowing = false;
  tileAt(c, 4, 'bullshall'); tileAt(c, 15, 'warroom'); tileAt(c, 2, 'goblinpit');
  c.assignCreatureHomes();
  const want = c.creatures.map((cs) => [cs.homeSlot, cs.homeKey]);
  assert.deepEqual(want, [[4, 'bullshall'], [15, 'warroom'], [2, 'goblinpit']]);
  const ids = c.creatures.slice();
  const sizes = () => [c.creatures.length, c.tiles.length, c.spaceKeys.length, c.spawnFailed.length, t.C.CREATURES.length, Object.keys(c).length, logs.length, ...c.creatures.map((cs) => Object.keys(cs).length)];
  const before = sizes();
  for (let n = 0; n < 2000; n++) {
    c.assignCreatureHomes();
    if (n % 500 === 0) assert.deepEqual(c.creatures.map((cs) => [cs.homeSlot, cs.homeKey]), want);
  }
  assert.deepEqual(sizes(), before);
  assert.ok(c.creatures.every((cs, i) => cs === ids[i]), 'state objects reused, never replaced');
  assert.deepEqual(c.creatures.map((cs) => [cs.homeSlot, cs.homeKey]), want);
  // a board change is picked up on the next call, then stays stable
  c.spaceKeys[4] = '';
  c.assignCreatureHomes();
  assert.deepEqual(c.creatures.map((cs) => cs.homeSlot), [15, -1, 2], 'minotaur falls to warroom, so alt loses it');
  const src = between(GC, '  private assignCreatureHomes(', '  /** Height (m) above the pad');
  assert.ok(!/\bnew\b|\.push\(|\.map\(|\.filter\(|\.slice\(|\.concat\(|\.\.\.|=>|`|\[\s*\]|\{\s*\w+\s*:/.test(src), 'no allocation syntax in assignCreatureHomes');
});

test('(x) matchCreature per frame: no growth in any per-board array while a board sits idle', async () => {
  const t = make({ extra: [{ id: 'alt', homeKeys: ['bullshall', 'warroom'] }, KOB] });
  const { c, logs } = t;
  c.menuShowing = false;
  await settle(c);
  tileAt(c, 4, 'bullshall'); tileAt(c, 2, 'goblinpit');
  frame(c);
  const snap = () => JSON.stringify([c.tiles.length, c.spaceKeys.length, c.spawnFailed.length, Object.keys(c).length, logs.length, t.creatureSpawns.length, t.feedback.length]);
  const before = snap();
  for (let i = 0; i < 1000; i++) frame(c);
  assert.equal(snap(), before);
});

// ================================================================ home signature cache and park-write skipping
// The stand-in lifts the real field declarations (creatures, homeSig*), so the real initial state is exercised.
const XR = [{ id: 'alt', homeKeys: ['warroom', 'bullshall', 'goblinpit'] }, { id: 'third', homeKeys: ['bullshall', 'ritualcircle', 'fightingpit'] }];
const homesOf = (c) => c.creatures.map((cs) => [cs.homeSlot, cs.homeKey]);
const countWanted = (c) => { const o = c.wantedKey.bind(c); const n = { v: 0 }; c.wantedKey = (...a) => { n.v++; return o(...a); }; return n; };
// the same inputs on a brand-new component (empty cache): the uncached answer
const freshHomes = (c) => {
  const f = make({ extra: XR }).c;
  f.boardLen = c.boardLen; f.menuShowing = c.menuShowing; f.intro = c.intro === null ? null : { keysIn: c.intro.keysIn };
  f.spaceKeys = c.spaceKeys.slice();
  f.assignCreatureHomes();
  return homesOf(f);
};
const baseBoard = () => {
  const t = make({ extra: XR });
  const { c } = t;
  c.menuShowing = false;
  c.spaceKeys = new Array(20).fill('soulvault');
  c.spaceKeys[4] = 'bullshall'; c.spaceKeys[15] = 'warroom'; c.spaceKeys[2] = 'goblinpit'; c.spaceKeys[11] = 'fightingpit';
  c.assignCreatureHomes();
  return t;
};

test('(y) the lifted stand-in carries the real signature fields: initial state never computed, no stale value before the first call', () => {
  const { c } = make();
  assert.equal(c.homeSigLen, -1);
  assert.equal(c.homeSigKeys, null);
  assert.equal(c.creatures[0].parked, true, 'parked at spawn');
  assert.deepEqual(homesOf(c), [[-1, '']]);
});

test('(y1) unchanged frames never call wantedKey, and the cached result equals a fresh computation', async () => {
  const { c } = baseBoard();
  const want = homesOf(c);
  assert.deepEqual(want, [[4, 'bullshall'], [15, 'warroom'], [11, 'fightingpit']]);
  await settle(c);
  const n = countWanted(c);
  for (let i = 0; i < 200; i++) { frame(c); c.assignCreatureHomes(); }
  assert.equal(n.v, 0);
  assert.deepEqual(homesOf(c), want);
  assert.deepEqual(freshHomes(c), want);
  c.intro = { keysIn: true }; // intro present with keys in: same signature as no intro
  c.assignCreatureHomes();
  assert.equal(n.v, 0);
  c.spaceKeys = c.spaceKeys.slice(); // a replaced array with identical content answers the same
  c.assignCreatureHomes();
  assert.deepEqual(homesOf(c), want);
});

const CHANGES = {
  boardLen: (c) => { c.boardLen = 24; },
  'menuShowing on': (c) => { c.menuShowing = true; },
  'intro appears without keys': (c) => { c.intro = { keysIn: false }; },
  'spaceKeys replaced': (c) => { c.spaceKeys = c.spaceKeys.map((k) => (k === 'bullshall' ? 'soulvault' : k)); },
  'spaceKeys edited in place': (c) => { c.spaceKeys[4] = 'soulvault'; },
  'spaceKeys shortened': (c) => { c.spaceKeys.length = 3; },
  'spaceKeys lengthened': (c) => { c.spaceKeys.push('bullshall'); },
};
for (const [name, change] of Object.entries(CHANGES)) {
  test(`(y2) invalidation: ${name} recomputes (wantedKey probed) and equals a fresh computation; the next frame is cached again`, () => {
    const { c } = baseBoard();
    const before = homesOf(c);
    const n = countWanted(c);
    change(c);
    c.assignCreatureHomes();
    assert.ok(n.v > 0, 'recomputed');
    assert.deepEqual(homesOf(c), freshHomes(c));
    const after = homesOf(c);
    if (name !== 'boardLen' && name !== 'spaceKeys lengthened') assert.notDeepEqual(after, before, 'the change moved a home');
    const k = n.v;
    c.assignCreatureHomes();
    assert.equal(n.v, k, 'cached again');
  });
}

test('(y2) intro keysIn flip and intro becoming null each invalidate when they change what wantedKey answers', () => {
  const { c } = baseBoard();
  c.intro = { keysIn: false };
  c.assignCreatureHomes();
  assert.deepEqual(homesOf(c), [[-1, ''], [-1, ''], [-1, '']], 'no keys in: no homes');
  const n = countWanted(c);
  c.intro.keysIn = true;
  c.assignCreatureHomes();
  assert.ok(n.v > 0);
  assert.deepEqual(homesOf(c), [[4, 'bullshall'], [15, 'warroom'], [11, 'fightingpit']]);
  c.intro.keysIn = false;
  c.assignCreatureHomes();
  assert.deepEqual(homesOf(c), [[-1, ''], [-1, ''], [-1, '']]);
  n.v = 0;
  c.intro = null;
  c.assignCreatureHomes();
  assert.ok(n.v > 0, 'intro null with keys: recomputed');
  assert.deepEqual(homesOf(c), freshHomes(c));
  assert.deepEqual(homesOf(c), [[4, 'bullshall'], [15, 'warroom'], [11, 'fightingpit']]);
});

test('(y3) 800 random board changes interleaved with unchanged frames: the cached homes always equal the uncached ones (and the greedy reference on plain boards)', () => {
  let seed = 12345;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const POOLK = ['bullshall', 'fightingpit', 'warroom', 'goblinpit', 'mazegate', 'ritualcircle', 'hornedthrone', 'soulvault', '', 'bogus'];
  const { c, C } = make({ extra: XR });
  c.menuShowing = false;
  let plainChecks = 0, recomputes = 0;
  const n = countWanted(c);
  for (let step = 0; step < 800; step++) {
    const r = rnd(10);
    if (r === 0) c.spaceKeys = Array.from({ length: rnd(3) === 0 ? 20 + rnd(5) : 20 }, () => POOLK[rnd(POOLK.length)]);
    else if (r <= 2 && c.spaceKeys.length) c.spaceKeys[rnd(c.spaceKeys.length)] = POOLK[rnd(POOLK.length)];
    else if (r === 3) c.boardLen = [20, 24, 28][rnd(3)];
    else if (r === 4) c.menuShowing = !c.menuShowing;
    else if (r === 5) c.intro = rnd(3) === 0 ? null : { keysIn: rnd(2) === 0 };
    // else: unchanged frame
    const calls = n.v;
    c.assignCreatureHomes();
    if (n.v > calls) recomputes++;
    assert.deepEqual(homesOf(c), freshHomes(c), `step ${step}`);
    if (!c.menuShowing && c.boardLen === 20 && (c.intro === null || c.intro.keysIn)) {
      const keyAt = Array.from({ length: 20 }, (_, s) => { const k = c.spaceKeys[s] ?? ''; return k !== '' && TEMPLATE_KEYS.includes(k) ? k : (Math.floor(s / 2) % 2 === 0 ? 'tollgate' : 'glowcapden'); });
      const taken = new Set();
      C.CREATURES.forEach((row, i) => {
        let want = [-1, ''];
        for (const k of row.homeKeys) { const s = keyAt.findIndex((kk, ss) => kk === k && !taken.has(ss)); if (s >= 0) { want = [s, k]; break; } }
        if (want[0] >= 0) taken.add(want[0]);
        assert.deepEqual([c.creatures[i].homeSlot, c.creatures[i].homeKey], want, `greedy step ${step} row ${i}`);
      });
      plainChecks++;
    }
  }
  assert.ok(plainChecks > 100, `greedy reference compared ${plainChecks} times`);
  assert.ok(recomputes > 100 && recomputes < 700, `both cached and recomputed frames occurred (${recomputes})`);
});

test('(y4) wantedKey reads nothing outside the signature: only this.menuShowing, this.intro.keysIn and this.spaceKeys, plus pure helpers and module constants', () => {
  const src = between(GC, '  private wantedKey(', '  /** Puts a slot\'s tile back');
  const members = new Set([...src.matchAll(/this\.(\w+)/g)].map((m) => m[1]));
  assert.deepEqual([...members].sort(), ['intro', 'menuShowing', 'spaceKeys']);
  assert.deepEqual([...new Set([...src.matchAll(/this\.intro\??\.(\w+)/g)].map((m) => m[1]))], ['keysIn']);
  // everything else it calls or reads is a pure function or a module constant
  for (const [name, text] of [['mockTileFor', MOCK_SRC], ['slotToSpace/boardRows', SLOT_TO_SPACE_SRC]]) assert.ok(!/\bthis\b/.test(text), `${name} reads no instance state`);
  assert.match(GC, /^const REAL_TILES_ENABLED = /m);
  assert.match(GC, /^const TEMPLATES: Record<string, TemplateAsset> = \{/m);
  assert.match(GC, /^const MENU_TILE_KEYS: string\[\] = \[/m);
  assert.ok(!/MENU_TILE_KEYS\s*(=[^=]|\.push|\.splice|\[\w+\]\s*=)/.test(GC.replace(/^const MENU_TILE_KEYS: string\[\] = \[/m, '')), 'menu keys never mutated');
  assert.match(src, /slotToSpace\(boardLen, slot\)/);
  assert.match(between(GC, '  private assignCreatureHomes(', '  /** Height (m) above the pad'), /this\.wantedKey\(this\.boardLen, s\)/);
});

// ---------------------------------------------------------------- (z) park-write skipping
const watchWrites = (tf) => {
  const w = { n: 0 };
  let pos = tf.worldPosition;
  Object.defineProperty(tf, 'worldPosition', { get: () => pos, set: (v) => { w.n++; pos = v; } });
  return w;
};
test('(z) a freshly spawned creature is parked (flag true, at PARK_X) and parkCreature writes nothing; place then park writes once, repeats write nothing', async () => {
  const t = make();
  const { c, C } = t;
  c.menuShowing = false;
  await settle(c);
  const cs = c.creatures[0];
  assert.equal(cs.parked, true);
  assert.equal(cs.entity.tf.worldPosition.x, PARK);
  const w = watchWrites(cs.entity.tf);
  c.parkCreature(0); c.parkCreature(0);
  assert.equal(w.n, 0, 'no write while already parked');
  c.placeCreature(0, 4);
  assert.equal(cs.parked, false);
  assert.equal(cs.placed, true);
  const afterPlace = w.n;
  assert.ok(afterPlace >= 1);
  c.parkCreature(0);
  assert.equal(w.n, afterPlace + 1, 'a write after place -> park');
  assert.equal(cs.parked, true);
  assert.equal(cs.placed, false);
  assert.equal(cs.entity.tf.worldPosition.x, PARK);
  c.parkCreature(0); c.parkCreature(0);
  assert.equal(w.n, afterPlace + 1, 'repeat park: no write');
  // placed, parked, placed again (other slot): lands exactly on the new pad
  c.placeCreature(0, 13);
  assert.equal(cs.parked, false);
  assertOnPad(c, C, 0.46, 13);
  c.parkCreature(0);
  c.placeCreature(0, 4);
  assertOnPad(c, C, 0.46, 4);
});

test('(z) frames: home tile appears, goes, returns: parks with one write and re-places on the right pad each time; a parked board makes no writes', async () => {
  const t = make();
  const { c, C } = t;
  c.menuShowing = false;
  await settle(c);
  const w = watchWrites(c.creatures[0].entity.tf);
  for (let i = 0; i < 20; i++) frame(c);
  assert.equal(w.n, 0);
  tileAt(c, 4, 'bullshall'); frame(c);
  assertOnPad(c, C, 0.46, 4);
  c.releaseSlot(4); c.spaceKeys[4] = ''; frame(c);
  assert.ok(parked(c));
  const k = w.n;
  for (let i = 0; i < 20; i++) frame(c);
  assert.equal(w.n, k, 'no writes while parked');
  tileAt(c, 9, 'bullshall'); frame(c);
  assertOnPad(c, C, 0.46, 9);
});

test('(z) leaveMenu and the spawn path leave every creature at the park position, whether or not it was placed', async () => {
  const t = make({ extra: [{ id: 'alt', homeKeys: ['bullshall'] }, KOB] });
  const { c, C } = t;
  await settle(c); // spawn path
  for (const cs of c.creatures) { assert.equal(cs.entity.tf.worldPosition.x, PARK); assert.equal(cs.parked, true); }
  const zSlot0 = menuSlotOf(C, 0), zSlot1 = menuSlotOf(C, 1);
  menuTile(c, C, zSlot0);
  menuTile(c, C, zSlot1);
  c.menuCamera(0.016);
  assertOnPad(c, C, 0.46, zSlot0, 0);
  assertOnPad(c, C, 0.46, zSlot1, 1);
  assert.equal(c.creatures[0].parked, false);
  c.leaveMenu(false);
  for (const cs of c.creatures) { assert.equal(cs.entity.tf.worldPosition.x, PARK); assert.equal(cs.parked, true); assert.equal(cs.placed, false); }
  // menu again, then onMenuShown: placed again at the right pad, then parked on leave once more
  c.onMenuShown();
  menuTile(c, C, zSlot0);
  c.menuCamera(0.016);
  assertOnPad(c, C, 0.46, zSlot0, 0);
  c.leaveMenu(false);
  assert.ok(parked(c, 0) && parked(c, 1) && parked(c, 2));
  // spawn finishing after the leave (mid-spawn leave) stays at PARK
  const u = make();
  const p = u.c.ensureMenuCreature();
  u.c.leaveMenu();
  await p;
  assert.equal(u.c.creatures[0].entity.tf.worldPosition.x, PARK);
});

// ---------------------------------------------------------------- (aa) spreadM: several copies of one creature in one room (skeleton: two)
const rowIdx = (C, id) => C.CREATURES.findIndex((r) => r.id === id);
const SKEL = 3; // skeleton row (after minotaur, ogre, orc)
const skelTiles = (c, slot = 16) => tileAt(c, slot, 'ossuary');
const copyTfs = (c, i) => copiesOf(c, i).map((e) => e.tf);
test('(aa) spawn count: one entity per creature plus (spread length - 1) extra copies; extras get their own idle phase; the main entity gets none', async () => {
  const t = make({ shipped: true });
  const { c, C, creatureSpawns } = t;
  await settle(c);
  const expected = C.CREATURES.reduce((n, d) => n + 1 + ((d.spreadM ?? [[0, 0]]).length - 1), 0);
  assert.equal(creatureSpawns.length, expected);
  assert.equal(C.CREATURES[SKEL].id, 'skeleton');
  assert.equal(expected, 35, 'minotaur 1 + ogre 1 + orc 1 + skeleton 2 + spider 1 + darkelf 1 + basilisk 1 + kobold 1 + goblin 1 + wyrm 1 + slime 1 + thief 1 + vampire 1 + wizard 1 + cultist 2 + shrineguardians 1 + toad 1 + lich 1 + three bosses 3 + castle 1 (24) + wraith 1 + ten extra-copy rows wraith2, slime2, orc2, orc3, cultist2, cultist3, skeleton2..5 (one entity each) = 35');
  assert.deepEqual(c.creatures.map((cs) => cs.extras.length), [0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(c.creatures[14].extras[0].phases, [2.37], 'the second cultist idles out of step');
  assert.deepEqual(c.creatures[SKEL].extras[0].loopPhases, [2.37], 'the loop animator is phased the same way');
  assert.deepEqual(c.creatures[SKEL].entity.loopPhases, []);
  assert.deepEqual(c.creatures[SKEL].entity.phases, []);
  assert.deepEqual(c.creatures[SKEL].extras[0].phases, [2.37]);
  // main (2026-12-18): each extra-copy row starts its own idle clock phaseS seconds in (main entity), so it moves out of step with its first row; its spread copies add CREATURE_COPY_PHASE_S on top
  for (const [id, phase] of [['wraith2', 1.9], ['slime2', 1.45], ['orc2', 3.3], ['orc3', 1.7], ['cultist2', 1.2], ['cultist3', 3.5], ['skeleton2', 0.8], ['skeleton3', 1.6], ['skeleton4', 3.2], ['skeleton5', 6.1]]) {
    const cs = c.creatures[rowIdx(C, id)];
    assert.deepEqual(cs.entity.phases, [phase], id + ' idle phase');
    assert.deepEqual(cs.entity.loopPhases, [phase], id + ' loop phase');
    assert.equal(cs.entity.phases[0], C.CREATURES[rowIdx(C, id)].phaseS, id + ' phase equals its row phaseS');
  }
  for (const id of ['wraith', 'slime', 'orc', 'minotaur']) assert.deepEqual(c.creatures[rowIdx(C, id)].entity.phases, [], id + ' (first row) is not phased');
  for (const cs of c.creatures) for (const e of [cs.entity, ...cs.extras]) assert.equal(e.tf.worldPosition.x, PARK, 'every copy spawns parked');
  assert.equal(c.creatures[SKEL].parked, false, 'a new copy must be moved by the next park or place');
  await settle(c);
  assert.equal(creatureSpawns.length, expected, 'never spawned twice');
});

test('(aa) every copy stands at its own offset on the same chamber with the same yaw (unflipped and flipped tiles, aspect follows)', async () => {
  const { c, C, camera } = make({ shipped: true });
  c.menuShowing = false;
  await settle(c);
  for (const slot of [16, 4]) {
    for (const aspect of [0.46, 1.4]) {
      camera.aspectRatio = aspect;
      c.spaceKeys.length = 0; c.tiles.length = 0;
      skelTiles(c, slot);
      frame(c);
      assert.equal(c.creatures[SKEL].homeSlot, slot);
      assertOnPad(c, C, aspect, slot, SKEL);
      const [a, b] = copyTfs(c, SKEL);
      assert.notEqual(a.worldPosition.x === b.worldPosition.x && a.worldPosition.z === b.worldPosition.z, true, 'copies do not overlap');
      assert.equal(a.worldRotation.angle, b.worldRotation.angle, 'same yaw');
      assert.equal(a.worldRotation.angle, (slot < 10 ? Math.PI : 0) + (C.MENU_CREATURE_YAW_DEG * Math.PI) / 180);
    }
  }
});

test('(aa) parking (tile gone, board change, leaveMenu) moves every copy; placing again brings them all back', async () => {
  const { c, C } = make({ shipped: true });
  c.menuShowing = false;
  await settle(c);
  skelTiles(c);
  frame(c);
  assertOnPad(c, C, 0.46, 16, SKEL);
  c.spaceKeys.length = 0; c.tiles.length = 0; // chamber leaves the board
  frame(c);
  for (const tf of copyTfs(c, SKEL)) assert.equal(tf.worldPosition.x, PARK);
  assert.ok(c.creatures[SKEL].parked);
  skelTiles(c, 17);
  frame(c);
  assertOnPad(c, C, 0.46, 17, SKEL);
  c.parkCreature(SKEL);
  for (const tf of copyTfs(c, SKEL)) assert.equal(tf.worldPosition.x, PARK);
  frame(c); // re-placed, then leaveMenu parks everything
  c.menuShowing = true;
  c.leaveMenu(false);
  for (const tf of copyTfs(c, SKEL)) assert.equal(tf.worldPosition.x, PARK);
});

test('(aa) the drop-in moves every copy together: same lift on every frame, offsets constant, rests on the pad', async () => {
  const t = await matchSetup(true, { shipped: true });
  const { c, C } = t;
  skelTiles(c, 3);
  c.intro.done[3] = true;
  let sawAir = false;
  for (let i = 0; i < 80; i++) {
    frame(c, 1 / 60);
    const [a, b] = copyTfs(c, SKEL);
    if (a.worldPosition.x === PARK) { assert.equal(b.worldPosition.x, PARK, 'parked together while waiting'); continue; }
    assert.equal(a.worldPosition.y, b.worldPosition.y, 'same height each frame');
    if (a.worldPosition.y - C.MENU_FLOOR_Y > 1) sawAir = true;
    const e0 = expectPad(C, 0.46, 3, SKEL, 0.1, -0.2), e1 = expectPad(C, 0.46, 3, SKEL, -0.1, 0.2);
    near(a.worldPosition.x, e0.x); near(a.worldPosition.z, e0.z);
    near(b.worldPosition.x, e1.x); near(b.worldPosition.z, e1.z);
  }
  assert.ok(sawAir, 'fell from height');
  assertOnPad(c, C, 0.46, 3, SKEL);
  assert.equal(t.feedback.filter((f) => f.name === 'introTileLanded').length, 1, 'one touchdown for the pair');
});

test('(aa) menu backdrop tours every non-skipped row: both skeleton copies stand on the menu Ossuary together; extra-copy rows (bestiarySkip) are not tour stops', async () => {
  const { c, C } = make({ shipped: true });
  await settle(c);
  const tour = c.menuTourList();
  for (const e of tour) assert.notEqual(C.CREATURES[e.i].bestiarySkip, true, C.CREATURES[e.i].id + ' is a tour stop');
  assert.equal(new Set(tour.map((e) => e.slot)).size, tour.length, 'one stop per slot');
  assert.equal(tour.length, C.CREATURES.filter((r) => r.bestiarySkip !== true && C.MENU_TILE_KEYS.some((k) => r.homeKeys.includes(k))).length, 'every non-skipped row with a menu chamber is a stop');
  const skelStop = tour.find((e) => e.i === SKEL);
  assert.equal(skelStop.slot, menuSlotOf(C, SKEL));
  assert.equal(C.MENU_TILE_KEYS[skelStop.slot], 'ossuary');
  menuTile(c, C, skelStop.slot);
  for (let i = 0; i < 20; i++) { frame(c); c.menuCamera(0.016); }
  assertOnPad(c, C, 0.46, skelStop.slot, SKEL); // both copies, each at its spread offset
  assert.equal(c.creatures[SKEL].placed, true);
  const [a, b] = copyTfs(c, SKEL);
  assert.notEqual(a.worldPosition.x === b.worldPosition.x && a.worldPosition.z === b.worldPosition.z, true, 'copies do not overlap');
});

test('(aa) creaturePad maths: offsetX adds to localX along the tile long axis, offsetZ goes across it, both rotated by the tile yaw', () => {
  const { c, C } = make();
  const lx = C.MENU_CREATURE_LOCAL_X;
  const flip = slotXform(0.46, 4), norm = slotXform(0.46, 12);
  let m = c.creaturePad(12, 0, 0.3, 0.2); // unflipped: x = p.x + localX + 0.3, z = p.z + 0.2
  near(m.x, norm.x + lx + 0.3); near(m.z, norm.z + 0.2); near(m.yaw, 0);
  m = c.creaturePad(4, 0, 0.3, 0.2); // flipped half a circle: both reverse
  near(m.x, flip.x - (lx + 0.3)); near(m.z, flip.z - 0.2); near(m.yaw, Math.PI);
  m = c.creaturePad(12, 0);
  near(m.x, norm.x + lx); near(m.z, norm.z);
  m = c.creaturePad(12, 0, 0, 0.5);
  near(m.x, norm.x + lx); near(m.z, norm.z + 0.5);
});

test('(aa) lich seat: localZ rotates with the tile yaw on a left-column (flipped) and a right-column slot; rows without localZ are unchanged', () => {
  const { c, C } = make({ shipped: true });
  const li = rowIdx(C, 'lich'), gi = rowIdx(C, 'goblin');
  const lich = C.CREATURES[li], gob = C.CREATURES[gi];
  assert.equal(lich.id, 'lich');
  assert.equal(lich.localX, 1.08); assert.equal(lich.localZ, 0.19);
  near(lich.floorY, C.MENU_FLOOR_Y + 0.16 * (1 - 1.5)); // the seat contact grows with his scale, so his origin drops
  const norm = slotXform(0.46, 12), flip = slotXform(0.46, 4);
  let m = c.creaturePad(12, li);
  near(m.x, norm.x + 1.08); near(m.z, norm.z + 0.19); near(m.yaw, 0);
  m = c.creaturePad(4, li);
  near(m.x, flip.x - 1.08); near(m.z, flip.z - 0.19); near(m.yaw, Math.PI);
  m = c.creaturePad(12, gi);
  near(m.x, norm.x + gob.localX); near(m.z, norm.z);
  m = c.creaturePad(4, gi);
  near(m.x, flip.x - gob.localX); near(m.z, flip.z);
  assert.equal(gob.localZ, undefined);
});

test('(aa) a failed extra copy leaves the creature with its main body only: placed, spawn not retried per frame', async () => {
  let calls = 0;
  const t = make({ shipped: true, spawn: (o) => {
    calls++;
    if (o.templateAsset.path.includes('Skeleton') && calls > 4) return { valid: false };
    const tf = { worldPosition: o.position, worldRotation: o.rotation };
    return { valid: true, tf, getComponent: () => tf };
  } });
  const { c, C, logs } = t;
  c.menuShowing = false;
  await settle(c);
  assert.ok(logs.some((l) => l.includes('copy 1 not valid')));
  assert.equal(c.creatures[SKEL].extras.length, 0);
  const n = calls;
  skelTiles(c);
  for (let i = 0; i < 10; i++) { frame(c); await settle(c); }
  assert.equal(calls, n, 'no respawn attempts');
  const e = expectPad(C, 0.46, 16, SKEL, 0.1, -0.2);
  near(c.creatures[SKEL].entity.tf.worldPosition.x, e.x);
});

// ---------------------------------------------------------------- (bb) boss tile and boss creature, boss board only
const BOSS_TILES = { forest: 'gorehornthrone', desert: 'ssaraktomb', mountain: 'frostbightcitadel' };
const BOSS_ROWS = { forest: 'gorehorn', desert: 'ssarak', mountain: 'frostbight' };
// DcHud.useTileKeys lifted by text and run on a stub `this` with the real run, view, slot maths and helpers.
const USE_TILE_KEYS_SRC = between(HUD, '  private useTileKeys(', "  /** Tells the 3D tiles (DcGameComponent) each space's owner");
const USE_TILE_KEYS = (() => {
  const body = stripTypeScriptTypes(`class X {\n${USE_TILE_KEYS_SRC}\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '');
  const names = ['bossTileKeyForName', 'tileTemplateKey', 'EventService', 'DcTileKeysEvent'];
  const tileTemplateKey = (n) => { const k = n.toLowerCase().replace(/[^a-z]/g, ''); return TEMPLATE_KEYS.includes(k) ? k : ''; };
  return (run, view, lesson = null) => {
    const sent = [];
    const f = new Function(...names, `const SLOT_ROWS = 10;\n${stripTypeScriptTypes(SLOT_TO_SPACE_SRC)}\nreturn function useTileKeys(view) {${body.slice(body.indexOf('{') + 1, body.lastIndexOf('}'))}};`);
    f(bossTileKeyForName, tileTemplateKey, { sendLocally: (e, p) => sent.push(p.keys) }, 'DcTileKeysEvent').call({ run, lesson, sentTileKeys: '', sentTileOwners: '' }, view);
    return sent.length === 0 ? null : sent[0].split(',');
  };
})();


test('(bb) helper: bossTileKey names a TEMPLATES key per territory and bossTileKeyForName maps the chamber name to it', () => {
  assert.ok(!HUD.includes('BOSS_TILE_SLOT'), 'the fixed-slot swap is gone');
  assert.deepEqual([...BRANCH_MAP_IDS].sort(), ['desert', 'forest', 'mountain']);
  for (const m of BRANCH_MAP_IDS) {
    assert.equal(bossTileKey(m), BOSS_TILES[m]);
    assert.equal(bossTileKeyForName(bossChamberNameFor(m)), BOSS_TILES[m]);
    assert.ok(TEMPLATE_KEYS.includes(bossTileKey(m)), `${m}: TEMPLATES has the key`);
    assert.ok(GC.includes(`@Templates/Tiles/${{ forest: 'GorehornThrone', desert: 'SsarakTomb', mountain: 'FrostbightCitadel' }[m]}.hstf`));
  }
});

test('(bb) shipped rows: the three bosses follow the lich, each homed on its own tile, scale BOSS_SCALE, floor above the tile floor', () => {
  const { C } = make({ shipped: true });
  const rows = C.CREATURES.filter((r) => ['gorehorn', 'ssarak', 'frostbight'].includes(r.id));
  const li = C.CREATURES.findIndex((r) => r.id === 'lich');
  assert.equal(C.CREATURES[li + 1].id, 'gorehorn', 'the bosses follow the lich');
  assert.deepEqual(C.CREATURES.slice(li + 1).map((r) => r.id), ['gorehorn', 'ssarak', 'castle', 'frostbight', 'wraith', 'wraith2', 'slime2', 'orc2', 'orc3', 'cultist2', 'cultist3', 'skeleton2', 'skeleton3', 'skeleton4', 'skeleton5'], 'the castle row sits between Ssarak and Frostbight; the wraith and the extra copies (main 2026-12-18) come last');
  assert.deepEqual(rows.map((r) => r.id), ['gorehorn', 'ssarak', 'frostbight']);
  assert.deepEqual(rows.map((r) => r.homeKeys), [['gorehornthrone'], ['ssaraktomb'], ['frostbightcitadel']]);
  assert.deepEqual(rows.map((r) => r.template.path), ['@Templates/Creatures/GorehornShapes.hstf', '@Templates/Creatures/SsarakShapes.hstf', '@Templates/Creatures/FrostbightShapes.hstf']);
  assert.deepEqual(rows.map((r) => r.localX), [1.25, 1.25, 1.22]);
  for (const r of rows) {
    assert.equal(r.yawDeg, C.MENU_CREATURE_YAW_DEG + 180, 'bosses stand at the vat end and face back down the room');
    assert.equal(r.scale, 0.7);
    near(r.floorY, C.MENU_FLOOR_Y + 0.3);
    assert.equal(r.localZ, undefined);
    assert.equal(r.spreadM, undefined);
  }
});

for (const mapId of BRANCH_MAP_IDS) {
  test(`(bb) ${mapId}: the boss tile and the boss ${BOSS_ROWS[mapId]} appear on the boss board only, the tile wherever the boss chamber was dealt, and no other territory's boss does`, () => {
    const boards = runBoards(seedOfMap(mapId));
    assert.ok(boards.length >= 5);
    boards.forEach((s, bi) => {
      const isBoss = bi === boards.length - 1;
      assert.equal(runNodeOf(s).boss === true, isBoss);
      const m = buildMatch(s);
      const view = buildMatchView(m.game, 0);
      const keys = USE_TILE_KEYS(s, view);
      assert.equal(keys.length, view.spaces.length);
      const plain = view.spaces.map((sp) => { const k = sp.name.toLowerCase().replace(/[^a-z]/g, ''); return TEMPLATE_KEYS.includes(k) ? k : ''; });
      const bossSpace = view.spaces.findIndex((sp) => sp.isBossChamber); // wherever the deal put the boss chamber
      const t = make({ shipped: true });
      t.c.menuShowing = false;
      t.c.boardLen = view.spaces.length;
      t.c.spaceKeys = keys;
      const homes = ['gorehorn', 'ssarak', 'frostbight'].map((id) => t.c.home(rowIdx(t.C, id)));
      if (isBoss) {
        assert.ok(bossSpace >= 0, 'the boss board has a boss chamber');
        assert.equal(view.spaces.filter((sp) => sp.isBossChamber).length, 1);
        assert.equal(keys[bossSpace], BOSS_TILES[mapId], `board ${bi + 1}: boss tile on the boss chamber's space`);
        keys.forEach((k, i) => { if (i !== bossSpace) assert.equal(k, plain[i], `board ${bi + 1} space ${i} unchanged`); });
        assert.equal(Object.values(BOSS_TILES).filter((b) => keys.includes(b)).length, 1, 'only this territory boss tile');
        const order = ['forest', 'desert', 'mountain'];
        order.forEach((o, k) => {
          if (o === mapId) assert.deepEqual(homes[k], { slot: bossSpace, key: BOSS_TILES[mapId] }, `${BOSS_ROWS[o]} stands on the boss chamber's slot`);
          else assert.deepEqual(homes[k], { slot: -1, key: '' }, `${BOSS_ROWS[o]} stays parked`);
        });
      } else {
        assert.deepEqual(keys, plain, `board ${bi + 1}: keys are exactly the chamber keys`);
        for (const h of homes) assert.deepEqual(h, { slot: -1, key: '' }, 'no boss creature off the boss board');
      }
    });
  });
}

test('(bb) outside a run (no run, or the lesson) the keys are exactly the chamber keys; the boss is named by bossNameFor', () => {
  const lesson = createLessonMatch();
  const view = buildMatchView(lesson.game, 0);
  const plain = view.spaces.map((sp) => { const k = sp.name.toLowerCase().replace(/[^a-z]/g, ''); return TEMPLATE_KEYS.includes(k) ? k : ''; });
  assert.deepEqual(USE_TILE_KEYS(null, view), plain);
  const boss = runBoards(seedOfMap('forest')).at(-1);
  assert.deepEqual(USE_TILE_KEYS(boss, view, lesson).length, plain.length);
  assert.deepEqual(USE_TILE_KEYS(boss, view, lesson), plain, 'a lesson never swaps a tile');
  assert.equal(bossNameFor('forest'), 'Gorehorn');
});

// ---------------------------------------------------------------- (cc) vat-end standers: on the vat side of the tile centre, facing the centre
test('(cc) bosses and the lich stand on the vat side of their tile (left-column flipped slot 4 and right-column slot 12) and face the tile centre', () => {
  const { c, C } = make({ shipped: true });
  for (const slot of [4, 12]) {
    const p = slotXform(0.46, slot);
    const vatDx = p.flipped ? -1.955 : 1.955; // slabs of a flipped slot sit at -VAT_OFFSET_X
    for (const id of ['lich', 'gorehorn', 'ssarak', 'frostbight']) {
      const i = rowIdx(C, id);
      const row = C.CREATURES[i];
      const m = c.creaturePad(slot, i);
      const dx = m.x - p.x;
      assert.ok(Math.sign(dx) === Math.sign(vatDx) && Math.abs(dx) > 1, `${row.id} slot ${slot}: on the vat side`);
      const a = m.yaw + (row.yawDeg * Math.PI) / 180;
      // bosses and the lich (LICH_YAW_DEG is now MENU_CREATURE_YAW_DEG + 180, like BOSS_YAW_DEG) face -X at a = 0: (-cos a, sin a)
      const f = { x: -Math.cos(a), z: Math.sin(a) };
      const toCentre = { x: p.x - m.x, z: p.z - m.z };
      assert.ok(f.x * toCentre.x + f.z * toCentre.z > 1, `${row.id} slot ${slot}: faces the tile centre`);
    }
  }
});
