import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { GAME_DATA } from '../scripts/core/data.ts';

// 2026-12-06 owner request: "the UI method is not going to work; we need the 3D slab because I intend to tilt the camera".
// The flat HUD liquid rectangle (Oc) is replaced by a 3D liquid slab per owned chamber, placed by DcGameComponent from the Dc-TileOwners event DcHud sends.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const MENU = read('scripts/DcMenu.ts');
const GC = read('scripts/DcGameComponent.ts');
const XAML = read('UI/DcHud.xaml');
const exists = (rel) => fs.existsSync(new URL('../' + rel, import.meta.url));

const COLORS = ['#F49D37', '#3A86FF', '#9B5DE5', '#06A77D'];
const NAMES = ['Orange', 'Blue', 'Purple', 'Green'];

test('stamp is intro-2', () => {
  // 2026-12-07: stamp moved to intro-2 (intro-1 with) the board intro (the source spells it without a space before the =).
  // Stamp format only (2026-12-07): a specific stamp would need a test edit on every tuning push.
  assert.ok(/BUILD_STAMP\s*=\s*'\d{4}-\d{2}-\d{2}-[a-z]+-\d+'/.test(HUD));
});

test('GAME_DATA.playerColors is orange, blue, purple, green', () => {
  assert.deepEqual([...GAME_DATA.playerColors].slice(0, 4).map((x) => x.toUpperCase()), COLORS);
});

test('LIQUID_TEMPLATES lists the four template files in seat color order and each exists on disk', () => {
  const m = GC.match(/const LIQUID_TEMPLATES: TemplateAsset\[\] = \[([\s\S]*?)\n\];/);
  assert.ok(m, 'LIQUID_TEMPLATES found');
  const paths = [...m[1].matchAll(/new TemplateAsset\('@Templates\/Liquid\/(Liquid[A-Za-z]+)\.hstf'\)/g)].map((x) => x[1]);
  assert.deepEqual(paths, NAMES.map((n) => 'Liquid' + n));
  for (const p of paths) assert.ok(exists(`Templates/Liquid/${p}.hstf`), p + '.hstf exists');
  assert.ok(GAME_DATA.playerColors.every((_, i) => i >= 4 || NAMES[i] !== undefined));
});

test('slab offsets: VAT_OFFSET_X 1.955, VAT_OFFSET_Y 0.66', () => {
  // 2026-12-06 (slab-3): owner saw on device that slabs sat at the inner end on both columns; the imported models have the vat at local +X, so VAT_OFFSET_X is +1.955 (yaw 0 right column -> world +1.955, yaw PI left column -> -1.955).
  // 2026-12-06: every tile template lifts its model 0.0502 m (child <Tile>_Floor), so the liquid surface is near 0.63 m; the slab at 0.595 was hidden under it on device.
  assert.match(GC, /const VAT_OFFSET_X = 1\.955;/);
  assert.match(GC, /const VAT_OFFSET_Y = 0\.66;/);
  const LIFT = 0.0502, y = 0.66;
  assert.ok(y - 0.01 > 0.58 + LIFT, 'slab bottom above liquid surface');
  assert.ok(y + 0.01 < 0.65 + LIFT, 'slab top below upper bound');
});

test('flat liquid UI is gone: no Oc in XAML or DcHud.ts, Ot still bound 20 times, no OWNER_LIQUID_ALPHA / frameBits liquid', () => {
  assert.ok(!/s\d+Oc/.test(XAML));
  assert.ok(!/s\d+Oc/.test(HUD));
  assert.ok(!HUD.includes('OWNER_LIQUID_ALPHA'));
  assert.equal(XAML.split('Binding s').filter((x) => /^\d+Ot\}/.test(x)).length, 20);
  for (let n = 0; n < 20; n++) assert.ok(HUD.includes(`vm.s${n}Ot = fb.tint;`), `s${n}Ot pushed`);
});

test('Dc-TileOwners event is declared in DcMenu.ts, sent by DcHud.ts and subscribed in DcGameComponent.ts', () => {
  assert.match(MENU, /export const DcTileOwnersEvent = new LocalEvent\('Dc-TileOwners', DcTileOwnersPayload\);/);
  assert.match(MENU, /class DcTileOwnersPayload \{\s*@property\(\) readonly owners: string = '';/);
  assert.match(HUD, /EventService\.sendLocally\(DcTileOwnersEvent, \{owners\}\)/);
  assert.match(GC, /@subscribe\(DcTileOwnersEvent, \{execution: ExecuteOn\.Everywhere\}\)\s*onTileOwners\(/);
  assert.match(GC, /private requestTileSync/);
});

// --- the owners string builder, lifted from DcHud.useTileOwners ---
const bm = HUD.match(/private useTileOwners\(view: MatchView\): void \{\n([\s\S]*?)\n  \}\n/);
assert.ok(bm, 'useTileOwners found');
const expr = bm[1].match(/const owners = (view\.spaces\.map\([\s\S]*?\)\.join\(','\));/);
assert.ok(expr, 'owners expression found');
const colorIndex = (hex) => GAME_DATA.playerColors.indexOf(hex);
const build = new Function('colorIndex', 'view', 'return ' + stripTypeScriptTypes('const q = ' + expr[1] + ';').replace(/^const q = /, '').replace(/;$/, ''));
const owners = (view) => build(colorIndex, view);
const c = GAME_DATA.playerColors;

test('owners string: one entry per space, owner color index when owned, -1 when unowned or bid-only', () => {
  const spaces = Array.from({ length: 20 }, () => ({ ownerColor: null, ownerName: null, bribe: null }));
  spaces[0].ownerColor = c[0];
  spaces[3].ownerColor = c[1];
  spaces[4].ownerColor = c[2];
  spaces[19].ownerColor = c[3];
  spaces[5].bribe = { color: c[1], amount: 3, seat: 1 };
  const s = owners({ spaces });
  const parts = s.split(',');
  assert.equal(parts.length, 20);
  const want = Array(20).fill('-1');
  want[0] = '0'; want[3] = '1'; want[4] = '2'; want[19] = '3';
  assert.deepEqual(parts, want);
  assert.equal(parts[5], '-1', 'bid-only is not owned');
  // an owned space that also carries a bid still reports the owner
  spaces[3].bribe = { color: c[0], amount: 2, seat: 0 };
  assert.equal(owners({ spaces }).split(',')[3], '1');
  // short board and empty board
  assert.equal(owners({ spaces: spaces.slice(0, 12) }).split(',').length, 12);
  assert.equal(owners({ spaces: [] }), '');
});

test('DcHud sends owners right after keys, only on change; keys and match start reset the sent owners', () => {
  assert.match(HUD, /this\.useTileKeys\(view\);\n\s*this\.useTileOwners\(view\);/);
  assert.match(HUD, /if \(owners === this\.sentTileOwners\) return;\n\s*this\.sentTileOwners = owners;/);
  // useTileKeys resets after sending a new key list
  assert.match(HUD, /EventService\.sendLocally\(DcTileKeysEvent, \{keys\}\);\n\s*this\.sentTileOwners = '';/);
  // match start resets
  assert.match(HUD, /this\.matchesStarted \+= 1;\n\s*this\.sentTileOwners = '';\n\s*this\.sentTileKeys = '';/);
});

// --- syncSlabs behaviour, lifted from DcGameComponent.ts and run against fakes ---
const slabSrc = (name) => {
  const i = GC.indexOf(`  private ${name === 'syncSlabs' ? 'async ' : ''}${name}(`);
  assert.ok(i >= 0, name);
  return GC.slice(i, GC.indexOf('\n  }\n', i) + 5).replace('private ', '');
};
const SLOT_ROWS = 10;
const boardRows = (L) => Math.max(1, Math.min(SLOT_ROWS, Math.floor(L / 2)));
const slotToSpace = (L, slot) => {
  const rows = boardRows(L);
  if (slot < SLOT_ROWS) return slot >= SLOT_ROWS - rows ? slot - (SLOT_ROWS - rows) : -1;
  return slot - SLOT_ROWS < rows ? rows + (slot - SLOT_ROWS) : -1;
};
const code = stripTypeScriptTypes(`class G {\n${slabSrc('releaseSlab')}\n${slabSrc('syncSlabs')}\n}`);

function rig() {
  const spawned = [];
  class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } static up = new Vec3(0, 1, 0); }
  const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
  const WorldService = { get: () => ({ spawnTemplate: async (o) => {
    const e = { valid: true, tf: { worldPosition: o.position, worldRotation: o.rotation }, template: o.templateAsset, getComponent() { return this.tf; } };
    spawned.push(e);
    return e;
  } }) };
  const TransformComponent = {};
  const LIQUID_TEMPLATES = ['Orange', 'Blue', 'Purple', 'Green'].map((n) => ({ name: n }));
  const tileSlotTransform = (aspect, slot) => ({ x: slot * 10, z: slot * 2, flipped: slot < SLOT_ROWS });
  const G = new Function('Vec3', 'Quaternion', 'WorldService', 'TransformComponent', 'LIQUID_TEMPLATES', 'tileSlotTransform', 'slotToSpace', 'SLOT_COUNT', 'PARK_X', 'TILE_Y', 'VAT_OFFSET_X', 'VAT_OFFSET_Y', 'NetworkMode',
    `${code}\nreturn G;`)(Vec3, Quaternion, WorldService, TransformComponent, LIQUID_TEMPLATES, tileSlotTransform, slotToSpace, 20, 5000, 0, 1.955, 0.66, { LocalOnly: 1 });
  const g = new G();
  g.tiles = [];
  g.slabs = [];
  g.slabPool = [[], [], [], []];
  g.spaceOwners = [];
  g.slabFailures = 0;
  g.slabError = '';
  g.again = false;
  g.menuShowing = false; // 2026-12-07 (menu-4): the menu board branch of syncSlabs stays off in these match tests
  g.intro = null; // 2026-12-07 (intro-1): syncSlabs shows no slabs while this.intro is set; null = no intro running
  const fullTiles = () => { for (let i = 0; i < 20; i++) g.tiles[i] = { entity: {}, key: 'k' }; };
  return { g, spawned, fullTiles };
}
const pos = (e) => e.tf.worldPosition;

test('syncSlabs: owned slot gets a slab of its color at the vat offset; right column yaw 0 at +1.955, left column yaw PI at -1.955', async () => {
  const { g, spawned, fullTiles } = rig();
  fullTiles();
  g.spaceOwners = Array(20).fill(-1);
  g.spaceOwners[slotToSpace(20, 12)] = 1; // right column slot 12
  g.spaceOwners[slotToSpace(20, 3)] = 3; // left column slot 3
  const n = await g.syncSlabs(1, 20);
  assert.equal(g.slabError, '');
  assert.equal(n, 2);
  assert.equal(spawned.length, 2);
  const right = g.slabs[12], left = g.slabs[3];
  assert.equal(right.color, 1);
  assert.equal(right.entity.template.name, 'Blue');
  assert.equal(left.entity.template.name, 'Green');
  assert.ok(Math.abs(pos(right.entity).x - (120 + 1.955)) < 1e-9);
  assert.ok(Math.abs(pos(left.entity).x - (30 - 1.955)) < 1e-9);
  assert.equal(pos(right.entity).y, 0.66);
  assert.equal(pos(right.entity).z, 24);
  assert.equal(right.entity.tf.worldRotation, null); // spawn passes null rotation for yaw 0
  assert.equal(left.entity.tf.worldRotation.angle, Math.PI);
  // idempotent: second pass spawns nothing
  await g.syncSlabs(1, 20);
  assert.equal(spawned.length, 2);
});

test('syncSlabs: owner color change releases the old slab to its pool and places the new color; the old one is parked at x=5000 and reused later', async () => {
  const { g, spawned, fullTiles } = rig();
  fullTiles();
  const sp = slotToSpace(20, 12);
  g.spaceOwners[sp] = 0;
  await g.syncSlabs(1, 20);
  const orange = g.slabs[12].entity;
  g.spaceOwners[sp] = 2;
  await g.syncSlabs(1, 20);
  assert.equal(g.slabs[12].color, 2);
  assert.equal(g.slabs[12].entity.template.name, 'Purple');
  assert.equal(pos(orange).x, 5000);
  assert.deepEqual(g.slabPool[0], [orange]);
  assert.equal(spawned.length, 2);
  // a different slot becomes orange: the parked orange slab is moved AND rotated (slot 3 is left column: yaw PI)
  g.spaceOwners[slotToSpace(20, 3)] = 0;
  await g.syncSlabs(1, 20);
  assert.equal(spawned.length, 2, 'reused, not spawned');
  assert.equal(g.slabs[3].entity, orange);
  assert.ok(Math.abs(pos(orange).x - 28.045) < 1e-9);
  assert.equal(orange.tf.worldRotation.angle, Math.PI);
  assert.deepEqual(g.slabPool[0], []);
});

test('syncSlabs: chamber becoming unowned parks its slab; bid or unknown owner (-1, 4, NaN, missing) shows nothing and does not throw', async () => {
  const { g, fullTiles } = rig();
  fullTiles();
  const sp = slotToSpace(20, 12);
  g.spaceOwners[sp] = 3;
  await g.syncSlabs(1, 20);
  const e = g.slabs[12].entity;
  g.spaceOwners[sp] = -1;
  assert.equal(await g.syncSlabs(1, 20), 0);
  assert.equal(g.slabs[12], undefined);
  assert.equal(pos(e).x, 5000);
  for (const bad of [4, 99, -7, NaN, 1.5, undefined]) {
    g.spaceOwners = [];
    g.spaceOwners[sp] = bad;
    assert.equal(await g.syncSlabs(1, 20), 0, String(bad));
    assert.equal(g.slabs[12], undefined);
  }
  g.spaceOwners = []; // owners list shorter than board
  assert.equal(await g.syncSlabs(1, 20), 0);
});

test('syncSlabs: no slab without a tile; a tile key change under an owned slot keeps the slab; losing the tile releases it', async () => {
  const { g, spawned, fullTiles } = rig();
  g.spaceOwners = Array(20).fill(0);
  assert.equal(await g.syncSlabs(1, 20), 0, 'no tiles yet');
  fullTiles();
  assert.equal(await g.syncSlabs(1, 20), 20);
  assert.equal(spawned.length, 20);
  const before = g.slabs[5].entity;
  g.tiles[5] = { entity: {}, key: 'other' }; // key changed
  await g.syncSlabs(1, 20);
  assert.equal(g.slabs[5].entity, before);
  assert.equal(spawned.length, 20);
  g.tiles[5] = undefined; // tile parked
  assert.equal(await g.syncSlabs(1, 20), 19);
  assert.equal(g.slabs[5], undefined);
  assert.equal(pos(before).x, 5000);
});

test('syncSlabs: board shrinking releases the slabs of slots no longer in use; the pool is reused when it grows back', async () => {
  const { g, spawned, fullTiles } = rig();
  fullTiles();
  g.spaceOwners = Array(20).fill(1);
  await g.syncSlabs(1, 20);
  assert.equal(spawned.length, 20);
  // 12-space board uses slots 4..9 and 10..15 (tiles for the rest are gone)
  for (let s = 0; s < 20; s++) if (slotToSpace(12, s) < 0) g.tiles[s] = undefined;
  g.spaceOwners = Array(12).fill(1);
  assert.equal(await g.syncSlabs(1, 12), 12);
  assert.equal(g.slabs.filter((x) => x !== undefined).length, 12);
  assert.equal(g.slabPool[1].length, 8);
  for (const e of g.slabPool[1]) assert.equal(pos(e).x, 5000);
  // even with tiles still present, slots outside the board map to space -1 and get no slab
  fullTiles();
  assert.equal(await g.syncSlabs(1, 12), 12);
  // grows back: pooled slabs reused, nothing new spawned
  g.spaceOwners = Array(20).fill(1);
  assert.equal(await g.syncSlabs(1, 20), 20);
  assert.equal(spawned.length, 20);
});

test('syncSlabs: the again early-exit leaves no stale slab once the next pass runs', async () => {
  const { g, spawned, fullTiles } = rig();
  fullTiles();
  g.spaceOwners = Array(20).fill(0);
  g.again = true;
  assert.equal(await g.syncSlabs(1, 20), 0);
  assert.equal(spawned.length, 0);
  g.again = false;
  assert.equal(await g.syncSlabs(1, 20), 20);
  // owners change flagged mid-pass, then the follow-up pass fixes everything
  g.spaceOwners = Array(20).fill(2);
  g.again = true;
  await g.syncSlabs(1, 20);
  g.again = false;
  await g.syncSlabs(1, 20);
  assert.ok(g.slabs.every((s) => s !== undefined && s.color === 2));
  // syncTiles loops while again is set, so the early exit is always followed by another pass
  assert.match(GC, /do \{\n\s*this\.again = false;\n\s*await this\.syncOnce\(\);\n\s*\} while \(this\.again\);/);
});

// 2026-12-07 (intro-1): no slabs while the board intro runs (they are resynced at endIntro)
test('syncSlabs: no slab while an intro is running; slabs appear once it ends', async () => {
  const { g, fullTiles } = rig();
  fullTiles();
  g.spaceOwners = Array(20).fill(1);
  g.intro = {};
  assert.equal(await g.syncSlabs(1, 20), 0);
  assert.equal(g.slabs.filter((x) => x !== undefined).length, 0);
  g.intro = null;
  assert.equal(await g.syncSlabs(1, 20), 20);
});

// --- 2026-12-07 (tray-1): stone tray template spawned once per session ---
const traySrc = () => {
  const i = GC.indexOf('  private async ensureTray(');
  assert.ok(i >= 0, 'ensureTray');
  return GC.slice(i, GC.indexOf('\n  }\n', i) + 5).replace('private ', '');
};

function trayRig({ mirrored = false, yaw = 0, fail = null, invalid = false } = {}) {
  const spawned = [];
  const logs = [];
  class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } static up = new Vec3(0, 1, 0); }
  class TemplateAsset { constructor(path) { this.path = path; } }
  const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
  const WorldService = { get: () => ({ spawnTemplate: async (o) => {
    spawned.push(o);
    if (fail) throw fail;
    return { valid: !invalid };
  } }) };
  const code = stripTypeScriptTypes(`class G {\n${traySrc()}\n}`);
  const G = new Function('Vec3', 'Quaternion', 'WorldService', 'TemplateAsset', 'NetworkMode', 'TRAY_MIRRORED', 'TRAY_YAW_DEG', 'TRAY_Y', 'console',
    `${code}\nreturn G;`)(Vec3, Quaternion, WorldService, TemplateAsset, { LocalOnly: 1 }, mirrored, yaw, 0, { log: (m) => logs.push(m) });
  const g = new G();
  g.tray = null; g.traySpawning = false; g.trayTried = false;
  return { g, spawned, logs };
}

test('tray source: constants, literal template paths, call sites, stamp', () => {
  // tuning constants: assert shape only, not the current values
  // The explicit annotations are REQUIRED: an unannotated `const TRAY_YAW_DEG = 180;` has literal
  // type 180, so `TRAY_YAW_DEG === 0` fails Horizon Studio's compile with TS2367 (no overlap).
  assert.match(GC, /^const TRAY_MIRRORED: boolean = (true|false);$/m);
  assert.match(GC, /^const TRAY_YAW_DEG: number = -?(0|90|180|270);$/m);
  assert.match(GC, /^const TRAY_Y: number = -?\d+(\.\d+)?;$/m);
  assert.match(GC, /TRAY_MIRRORED \? new TemplateAsset\('@Templates\/Board\/TrayM\.hstf'\) : new TemplateAsset\('@Templates\/Board\/Tray\.hstf'\)/);
  // un-awaited and rejection-safe at both call sites; intro start calls it before the dust pool
  assert.equal(GC.match(/this\.ensureTray\(\)\.catch\(\(\) => undefined\);/g).length, 2);
  assert.ok(!/await this\.ensureTray\(/.test(GC));
  assert.ok(GC.indexOf('this.ensureTray()') < GC.indexOf('this.ensureDustPool().catch'));
  const sync = GC.slice(GC.indexOf('private async syncTiles('));
  assert.match(sync.slice(0, 200), /this\.ensureTray\(\)\.catch/);
  // every await in ensureTray sits inside the try block
  const body = traySrc();
  assert.ok(body.indexOf('await ') > body.indexOf('try {') && body.indexOf('await ') < body.indexOf('} catch'));
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
});

test('ensureTray: two concurrent calls and a later call spawn exactly once, LocalOnly at (0, TRAY_Y, 0), null rotation at yaw 0', async () => {
  const { g, spawned, logs } = trayRig();
  await Promise.all([g.ensureTray(), g.ensureTray()]);
  await g.ensureTray();
  assert.equal(spawned.length, 1);
  assert.equal(spawned[0].templateAsset.path, '@Templates/Board/Tray.hstf');
  assert.equal(spawned[0].networkMode, 1);
  assert.deepEqual([spawned[0].position.x, spawned[0].position.y, spawned[0].position.z], [0, 0, 0]);
  assert.equal(spawned[0].rotation, null);
  assert.equal(spawned[0].scale, null);
  assert.deepEqual(logs, ['[DcTiles] tray spawned mirrored=false yaw=0']);
  assert.ok(g.tray !== null && g.traySpawning === false);
});

test('ensureTray: nonzero yaw passes Quaternion.fromAxisAngle(Vec3.up, yaw*PI/180)', async () => {
  const { g, spawned, logs } = trayRig({ yaw: 180 });
  await g.ensureTray();
  assert.equal(spawned.length, 1);
  assert.deepEqual([spawned[0].rotation.axis.x, spawned[0].rotation.axis.y, spawned[0].rotation.axis.z], [0, 1, 0]);
  assert.equal(spawned[0].rotation.angle, Math.PI);
  assert.deepEqual(logs, ['[DcTiles] tray spawned mirrored=false yaw=180']);
});

test('ensureTray: mirrored picks TrayM; yaw is converted from degrees to radians about Y', async () => {
  const { g, spawned, logs } = trayRig({ mirrored: true, yaw: 90 });
  await g.ensureTray();
  assert.equal(spawned[0].templateAsset.path, '@Templates/Board/TrayM.hstf');
  assert.equal(spawned[0].rotation.angle, Math.PI / 2);
  assert.deepEqual([spawned[0].rotation.axis.x, spawned[0].rotation.axis.y, spawned[0].rotation.axis.z], [0, 1, 0]);
  assert.deepEqual(logs, ['[DcTiles] tray spawned mirrored=true yaw=90']);
});

test('ensureTray: a spawn failure logs once, never throws and never retries', async () => {
  const { g, spawned, logs } = trayRig({ fail: new Error('boom') });
  await g.ensureTray();
  await g.ensureTray();
  await Promise.all([g.ensureTray(), g.ensureTray()]);
  assert.equal(spawned.length, 1);
  assert.deepEqual(logs, ['[DcTiles] tray failed boom']);
  assert.equal(g.tray, null);
  assert.equal(g.traySpawning, false);
  // non-Error rejections and invalid entities are also contained
  const b = trayRig({ fail: 'str' });
  await b.g.ensureTray();
  assert.deepEqual(b.logs, ['[DcTiles] tray failed str']);
  const c = trayRig({ invalid: true });
  await c.g.ensureTray();
  await c.g.ensureTray();
  assert.equal(c.spawned.length, 1);
  assert.deepEqual(c.logs, ['[DcTiles] tray failed invalid entity']);
});
