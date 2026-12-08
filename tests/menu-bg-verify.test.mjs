import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// 2026-12-07 (menu-2): 3D showcase chamber (bullshall) with a minotaur, static camera beyond the vat end, title logo image. (menu-1 had a drifting camera, removed.)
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
const CONST_SRC = between(GC, '// Main-menu backdrop:', '// Intro camera tuning');
const METHODS_SRC = between(GC, '/** Menu entered', '/** HUD: a new board is starting');
const POSE_SRC = between(GC, 'private sendPose(', 'private snapTiles(');
const NAMES = ['MENU_TILE_KEY', 'MENU_TILE_POS', 'MENU_CAM_DIST_M', 'MENU_CAM_PITCH_DEG', 'MENU_CAM_YAW_DEG', 'MENU_CAM_TARGET_LOCAL_X', 'MENU_CAM_TARGET_Y', 'MENU_LIQUID_COLOR', 'MENU_CREATURE_LOCAL_X', 'MENU_CREATURE_YAW_DEG', 'MENU_CREATURE_SCALE', 'MENU_FLOOR_Y', 'MENU_CREATURE_TEMPLATE'];
const ANNOTATED = NAMES.filter((n) => n !== 'MENU_CREATURE_TEMPLATE');

class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
const Quaternion = { fromAxisAngle: (axis, angle) => ({ axis, angle }) };
class TemplateAsset { constructor(path) { this.path = path; } }

/** Builds a fake component: the lifted menu methods + real sendPose/releasePose, with SDK stubs. */
function make({ server = false, spawn } = {}) {
  const sent = [];
  const logs = [];
  const spawned = [];
  const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
  const src = `class H {
    poseActive = false; menuShowing = true; menuTile = null; menuLiquid = null; menuCreature = null; menuSpawning = false; menuTried = false; menuLogPending = true;
    ${stripTypeScriptTypes(`class X {\n${stripDecorators(METHODS_SRC)}\n${POSE_SRC}\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '')}
  }
  return H;`;
  const consts = stripTypeScriptTypes(CONST_SRC);
  const factory = new Function('Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'EventService', 'TransformComponent', 'NetworkMode', 'DcBoardCamPoseEvent', 'TEMPLATES', 'LIQUID_TEMPLATES', 'PARK_X', 'TILE_Y', 'VAT_OFFSET_X', 'VAT_OFFSET_Y', 'console',
    `${consts}\n${src.replace('return H;', '')}\nreturn {H, C: {${NAMES.join(',')}}};`);
  const world = {
    spawnTemplate: async (opts) => {
      if (spawn) return spawn(opts);
      const tf = { worldPosition: opts.position };
      const e = { valid: true, tf, getComponent: () => tf };
      spawned.push(e);
      return e;
    },
  };
  const { H, C } = factory(
    Vec3,
    Quaternion,
    TemplateAsset,
    { get: () => ({ isServerContext: () => server }) },
    { get: () => world },
    { sendLocally: (ev, p) => sent.push({ ev, p }) },
    class TransformComponent {},
    { LocalOnly: 'LocalOnly' },
    'POSE',
    { bullshall: 'T_BULL', tollgate: 'T_TOLL' },
    ['L_ORANGE'],
    5000, 0, 1.955, 0.66,
    { log: (m) => logs.push(m) },
  );
  return { c: new H(), C, sent, logs, spawned };
}

test('constants: all menu constants exist with explicit wide annotations (string/number/Vec3), sane ranges', () => {
  for (const n of ANNOTATED) assert.ok(new RegExp(`^const ${n}: (string|number|Vec3) = `, 'm').test(CONST_SRC), n + ' annotated');
  const { C } = make();
  assert.equal(typeof C.MENU_TILE_KEY, 'string');
  assert.ok(C.MENU_CAM_DIST_M > 3 && C.MENU_CAM_DIST_M < 40);
  assert.ok(C.MENU_CAM_PITCH_DEG > 5 && C.MENU_CAM_PITCH_DEG < 60);
  assert.ok(Math.abs(C.MENU_CAM_YAW_DEG) < 60);
  assert.ok(Math.abs(C.MENU_CAM_TARGET_LOCAL_X) < 3, 'target inside the 4.4 m chamber');
  assert.ok(Math.abs(C.MENU_CREATURE_LOCAL_X) < 2.2, 'creature inside the chamber');
  assert.ok(C.MENU_CREATURE_YAW_DEG >= -360 && C.MENU_CREATURE_YAW_DEG <= 360);
  assert.ok(C.MENU_CREATURE_SCALE > 0.1 && C.MENU_CREATURE_SCALE < 10);
  assert.ok(C.MENU_FLOOR_Y >= 0 && C.MENU_FLOOR_Y < 0.2);
  assert.equal(C.MENU_CREATURE_TEMPLATE.path, '@Templates/Creatures/MinotaurShapes.hstf');
  assert.ok(fs.existsSync(new URL('../Templates/Creatures/MinotaurShapes.hstf', import.meta.url)), 'creature template exists');
  assert.ok(!/MENU_CAM_DRIFT/.test(GC), 'drift constants removed everywhere');
  assert.ok(Number.isInteger(C.MENU_LIQUID_COLOR) && C.MENU_LIQUID_COLOR >= 0 && C.MENU_LIQUID_COLOR <= 3);
});

test('constants: the tile key has a template, the showcase sits well off the board, away from the park spot', () => {
  const { C } = make();
  assert.match(GC, new RegExp(`const TEMPLATES: Record<string, TemplateAsset> = \\{[\\s\\S]*?\\b${C.MENU_TILE_KEY}: `));
  assert.ok(Math.hypot(C.MENU_TILE_POS.x, C.MENU_TILE_POS.z) >= 30, 'far from the table');
  assert.ok(Math.abs(C.MENU_TILE_POS.x - 5000) > 100, 'not at the parking spot');
});

test('strict TS: new imports are all used; no literal-vs-literal comparison on the menu constants; asset constructors untouched', () => {
  for (const n of ['DcShowMenuEvent', 'DcStartDungeonRunEvent', 'DcStartScrimmageEvent', 'DcStartTutorialEvent']) {
    assert.equal([...GC.matchAll(new RegExp(`^  ${n},$|@subscribe\\(${n},`, 'gm'))].length, 2, `${n}: import + one @subscribe`);
  }
  const uses = [...(CONST_SRC + METHODS_SRC).matchAll(/MENU_\w+\s*(===|!==|==|!=)/g)];
  assert.equal(uses.length, 0, 'menu constants are never compared');
  assert.ok(!/new TemplateAsset\(/.test(METHODS_SRC));
});

test('menuCamera: static pose, MENU_CAM_DIST_M from the target, fixed pitch and yaw, camera beyond the +X (vat) end looking toward -X', () => {
  const { c, C, sent } = make();
  const first = [];
  for (let i = 0; i < 300; i++) {
    c.menuCamera(0.1);
    const { p } = sent[sent.length - 1];
    assert.equal(p.active, true);
    const d = [p.px - p.tx, p.py - p.ty, p.pz - p.tz];
    near(Math.hypot(...d), C.MENU_CAM_DIST_M, 1e-9);
    near(Math.asin(d[1] / C.MENU_CAM_DIST_M), (C.MENU_CAM_PITCH_DEG * Math.PI) / 180, 1e-9);
    near((Math.atan2(d[2], d[0]) * 180) / Math.PI, C.MENU_CAM_YAW_DEG, 1e-9);
    near(p.tx, C.MENU_TILE_POS.x + C.MENU_CAM_TARGET_LOCAL_X); near(p.tz, C.MENU_TILE_POS.z);
    near(p.ty, C.MENU_TILE_POS.y + C.MENU_CAM_TARGET_Y);
    assert.ok(p.py > 0.5, 'camera above floor');
    assert.ok(p.px > p.tx, 'camera on the +X (vat) side');
    if (i === 0) first.push(p.px, p.py, p.pz); else { near(p.px, first[0]); near(p.py, first[1]); near(p.pz, first[2]); }
  }
});

test('menuCamera: no time-dependent motion left (no sin of the clock)', () => {
  assert.ok(!/\bmenuT\b/.test(METHODS_SRC));
});

test('menuCamera: minotaur is in frame (22 deg vertical FOV, portrait 0.46) and the pose looks at the chamber', () => {
  const { c, C, sent } = make();
  c.menuCamera(0.016);
  const { p } = sent[0];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const nrm = (a) => { const l = Math.hypot(...a); return a.map((x) => x / l); };
  const cam = [p.px, p.py, p.pz];
  const f = nrm(sub([p.tx, p.ty, p.tz], cam));
  const u0 = [0, 1, 0];
  const k = dot(u0, f);
  const up = nrm([u0[0] - k * f[0], u0[1] - k * f[1], u0[2] - k * f[2]]);
  const right = nrm([f[1] * up[2] - f[2] * up[1], f[2] * up[0] - f[0] * up[2], f[0] * up[1] - f[1] * up[0]]);
  const tanV = Math.tan((22 / 2) * Math.PI / 180);
  const proj = (pt) => { const v = sub(pt, cam); const z = dot(v, f); return { x: dot(v, right) / (z * tanV * 0.46), y: dot(v, up) / (z * tanV) }; };
  const feet = proj([C.MENU_TILE_POS.x + C.MENU_CREATURE_LOCAL_X, C.MENU_TILE_POS.y + C.MENU_FLOOR_Y, C.MENU_TILE_POS.z]);
  const head = proj([C.MENU_TILE_POS.x + C.MENU_CREATURE_LOCAL_X, C.MENU_TILE_POS.y + C.MENU_FLOOR_Y + 0.5 * C.MENU_CREATURE_SCALE, C.MENU_TILE_POS.z]);
  for (const q of [feet, head]) assert.ok(Math.abs(q.x) < 1 && Math.abs(q.y) < 1, `in frame ${q.x},${q.y}`);
  const fromTop = (1 - (feet.y + head.y) / 2) / 2;
  assert.ok(fromTop > 0.15 && fromTop < 0.6, 'minotaur vertical placement ' + fromTop);
});

test('menuShowing transitions: starts true; leave events and intro start clear it; DcShowMenuEvent sets it; no menuT clock remains', () => {
  assert.match(GC, /private menuShowing = true;/);
  assert.ok(!/\bmenuT\b/.test(GC), 'no menuT identifier in DcGameComponent.ts');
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
  assert.match(between(GC, 'onIntroStart(', 'this.releasePose();'), /this\.leaveMenu\(\);/);
  for (const [ev, m] of [['DcShowMenuEvent', 'onMenuShown'], ['DcStartDungeonRunEvent', 'onMenuLeaveRun'], ['DcStartScrimmageEvent', 'onMenuLeaveScrimmage'], ['DcStartTutorialEvent', 'onMenuLeaveTutorial']]) {
    assert.match(GC, new RegExp(`@subscribe\\(${ev}, \\{execution: ExecuteOn\\.Everywhere\\}\\)\\s+${m}\\(`));
  }
});

test('server context: menu handlers do nothing', () => {
  const { c, sent } = make({ server: true });
  c.onMenuShown(); c.leaveMenu();
  assert.equal(c.menuShowing, true, 'unchanged');
  assert.equal(sent.length, 0);
});

test('leaveMenu: releases an outstanding pose exactly once, parks tile, liquid and creature; a second leave is a no-op', async () => {
  const { c, C, sent, spawned } = make();
  await c.ensureMenuTile();
  assert.equal(spawned.length, 3, 'tile + liquid + creature');
  c.placeMenuTile(true);
  assert.equal(c.menuTile.tf.worldPosition.z, 60);
  c.menuCamera(0.016);
  assert.equal(c.poseActive, true);
  c.leaveMenu();
  const last = sent[sent.length - 1].p;
  assert.equal(last.active, false);
  assert.equal(c.poseActive, false);
  assert.equal(c.menuTile.tf.worldPosition.x, 5000);
  assert.equal(c.menuLiquid.tf.worldPosition.x, 5000 + 1.955);
  assert.equal(c.menuCreature.tf.worldPosition.x, 5000 + C.MENU_CREATURE_LOCAL_X);
  assert.equal(c.menuCreature.tf.worldPosition.z, 0);
  const n = sent.length;
  c.leaveMenu();
  assert.equal(sent.length, n);
});

test('leaving mid-spawn: the tile that lands afterwards is parked, not left on stage; re-entering stages it', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const mk = (opts) => { const tf = { worldPosition: opts.position }; return { valid: true, tf, getComponent: () => tf }; };
  const { c, C } = make({ spawn: async (opts) => { await gate; return mk(opts); } });
  const p = c.ensureMenuTile();
  c.leaveMenu();
  release();
  await p;
  assert.equal(c.menuTile.tf.worldPosition.x, 5000);
  assert.ok(c.menuCreature.tf.worldPosition.x > 4990 && c.menuCreature.tf.worldPosition.x < 5010, 'creature parked too');
  c.onMenuShown();
  assert.equal(c.menuTile.tf.worldPosition.z, 60);
  assert.equal(c.menuCreature.tf.worldPosition.z, 60);
  near(c.menuCreature.tf.worldPosition.x, C.MENU_TILE_POS.x + C.MENU_CREATURE_LOCAL_X);
  near(c.menuCreature.tf.worldPosition.y, C.MENU_TILE_POS.y + C.MENU_FLOOR_Y);
});

test('creature: spawned once after the liquid, LocalOnly, yaw about Vec3.up in radians, uniform scale, logs "creature spawned"; not double-spawned', async () => {
  const calls = [];
  const { c, C, logs, spawned } = make({ spawn: async (opts) => { calls.push(opts); const tf = { worldPosition: opts.position }; const e = { valid: true, tf, getComponent: () => tf }; spawned.push(e); return e; } });
  await c.ensureMenuTile();
  await c.ensureMenuTile();
  await Promise.all([c.ensureMenuTile(), c.ensureMenuTile()]);
  assert.equal(calls.length, 3, 'tile, liquid, creature once each');
  const cr = calls[2];
  assert.equal(cr.templateAsset, C.MENU_CREATURE_TEMPLATE);
  assert.equal(cr.networkMode, 'LocalOnly');
  assert.equal(cr.rotation.axis, Vec3.up);
  near(cr.rotation.angle, (C.MENU_CREATURE_YAW_DEG * Math.PI) / 180);
  assert.deepEqual([cr.scale.x, cr.scale.y, cr.scale.z], [C.MENU_CREATURE_SCALE, C.MENU_CREATURE_SCALE, C.MENU_CREATURE_SCALE]);
  assert.ok(logs.includes('[DcMenuBg] creature spawned'));
  assert.equal(c.menuCreature, spawned[2]);
});

test('creature failure (throw or invalid): logs "creature failed", tile and liquid stay staged, camera keeps working', async () => {
  for (const mode of ['throw', 'invalid']) {
    let n = 0;
    const { c, logs, sent } = make({ spawn: async (opts) => {
      if (++n === 3) { if (mode === 'throw') throw new Error('nope'); return { valid: false }; }
      const tf = { worldPosition: opts.position }; return { valid: true, tf, getComponent: () => tf };
    } });
    await c.ensureMenuTile();
    assert.ok(logs.includes(mode === 'throw' ? '[DcMenuBg] creature failed nope' : '[DcMenuBg] creature failed entity not valid'), mode);
    assert.ok(!logs.some((l) => l.includes('tile failed')), 'tile failure not logged');
    assert.equal(c.menuCreature, null);
    assert.notEqual(c.menuTile, null);
    assert.notEqual(c.menuLiquid, null);
    assert.equal(c.menuSpawning, false);
    assert.equal(c.menuTile.tf.worldPosition.z, 60, 'tile staged');
    c.placeMenuTile(false); c.placeMenuTile(true);
    c.menuCamera(0.1);
    assert.equal(sent[sent.length - 1].p.active, true);
  }
});

test('creature: spawned after the liquid and in its own try/catch (source order)', () => {
  const m = METHODS_SRC;
  assert.ok(m.indexOf('creature spawned') > m.indexOf('liquid failed'));
  assert.match(m, /creature failed/);
  assert.match(m, /this\.menuCreature = creature;/);
});

test('spawn failure: only logs "[DcMenuBg] tile failed", never throws, is not retried; the camera keeps working', async () => {
  const { c, logs, sent } = make({ spawn: async () => { throw new Error('boom'); } });
  await c.ensureMenuTile();
  assert.deepEqual(logs, ['[DcMenuBg] tile failed boom']);
  assert.equal(c.menuTile, null);
  assert.equal(c.menuSpawning, false);
  await c.ensureMenuTile();
  assert.equal(logs.length, 1, 'no retry');
  c.menuCamera(0.1);
  assert.equal(sent[sent.length - 1].p.active, true);
  // invalid entity and missing template are failures too
  const bad = make({ spawn: async () => ({ valid: false }) });
  await bad.c.ensureMenuTile();
  assert.deepEqual(bad.logs, ['[DcMenuBg] tile failed entity not valid']);
});

test('onUpdate: menu branch is gated by menuShowing and not server, clamps dt, logs once; the intro code below still runs', () => {
  const body = between(GC, 'onUpdate(ev: OnWorldUpdateEventPayload): void {', 'const t = intro.t;');
  assert.match(body, /if \(this\.menuShowing && !NetworkingService\.get\(\)\.isServerContext\(\)\) \{/);
  assert.match(body, /this\.menuCamera\(Math\.min\(ev\.deltaTime, 0\.1\)\);/);
  assert.match(body, /\.ensureMenuTile\(\)\.catch\(/);
  assert.ok(!/return;[^}]*\}\s*const intro/.test(body.split('const intro')[0].slice(-60)), 'menu branch does not return before the intro handling');
  assert.match(body, /const intro = this\.intro;\s+if \(intro === null\) return;/);
});

test('syncTiles bookkeeping: the showcase entity is kept out of tiles/pool/slabPool/dust', () => {
  const m = METHODS_SRC;
  assert.ok(!/this\.(tiles|pool|slabPool|dust)\b/.test(m));
  assert.ok(!/despawn|destroy/i.test(m));
});

test('build stamp: format kept', () => {
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
});

test('XAML: main backdrop is see-through (alpha < 0x80), well-formed attribute spacing', () => {
  const m = XAML.match(/<!-- See-through[^>]*-->\s*<Rectangle Fill="#([0-9A-F]{2})0B1020"(\s?)/);
  assert.ok(m, 'backdrop rectangle found');
  const a = parseInt(m[1], 16);
  assert.ok(a > 0 && a < 0x80, 'alpha ' + m[1]);
  assert.equal(m[2], ' ', 'whitespace between Fill and the next attribute (XML well-formedness)');
});

test('XAML: every attribute is separated from the previous one by whitespace (whole file)', () => {
  const bad = [...XAML.matchAll(/="[^"]*"[A-Za-z:]/g)];
  assert.deepEqual(bad.map((x) => x[0]), []);
});

test('XAML: scrimmage and options dim rectangles are darker than the backdrop, first child of the Grid with the same visibility binding', () => {
  const back = parseInt(XAML.match(/<!-- See-through[^>]*-->\s*<Rectangle Fill="#([0-9A-F]{2})/)[1], 16);
  for (const name of ['showScrimmage', 'showOptions']) {
    const m = XAML.match(new RegExp(`<Grid Visibility="\\{Binding ${name}, Converter=\\{StaticResource BoolToVis\\}\\}">\\s*<Rectangle Fill="#([0-9A-F]{2})0B1020" HorizontalAlignment="Stretch" VerticalAlignment="Stretch" IsHitTestVisible="False"/>`));
    assert.ok(m, name + ' dim rectangle is the first child of its Grid');
    const a = parseInt(m[1], 16);
    assert.ok(a > back && a <= 0xff, `${name} alpha ${m[1]} > backdrop`);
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

test('DcMenu.ts: titleLogo view-model field typed Maybe<TextureAsset>, assigned dcTexture("title_logo") in onStart, imports used and consistent with DcHud', () => {
  assert.match(MENU_TS, /public titleLogo: Maybe<TextureAsset> = null;/);
  assert.match(MENU_TS, /this\.viewModel\.titleLogo = dcTexture\('title_logo'\);/);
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
  const play = main.match(/DcPlayBtn\}" Margin="(\d+),(\d+),0,0" Width="(\d+)" Height="(\d+)"/);
  assert.ok(play, 'play button found');
  assert.ok(bottom <= +play[2], `logo bottom ${bottom} above play top ${play[2]}`);
  assert.ok(+m[1] + +m[3] <= 1080, 'logo within the 1080 wide canvas');
});
