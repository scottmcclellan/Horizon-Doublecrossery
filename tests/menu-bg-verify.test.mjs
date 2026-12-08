import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// 2026-12-07 (menu-1): 3D showcase chamber behind the main menu with a slowly drifting low camera.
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
const NAMES = ['MENU_TILE_KEY', 'MENU_TILE_POS', 'MENU_CAM_DIST_M', 'MENU_CAM_PITCH_DEG', 'MENU_CAM_YAW_DEG', 'MENU_CAM_DRIFT_DEG', 'MENU_CAM_DRIFT_PERIOD_S', 'MENU_CAM_TARGET_Y', 'MENU_LIQUID_COLOR'];

class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }

/** Builds a fake component: the lifted menu methods + real sendPose/releasePose, with SDK stubs. */
function make({ server = false, spawn } = {}) {
  const sent = [];
  const logs = [];
  const spawned = [];
  const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
  const src = `class H {
    poseActive = false; menuShowing = true; menuT = 0; menuTile = null; menuLiquid = null; menuSpawning = false; menuTried = false; menuLogPending = true;
    ${stripTypeScriptTypes(`class X {\n${stripDecorators(METHODS_SRC)}\n${POSE_SRC}\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '')}
  }
  return H;`;
  const consts = stripTypeScriptTypes(CONST_SRC);
  const factory = new Function('Vec3', 'NetworkingService', 'WorldService', 'EventService', 'TransformComponent', 'NetworkMode', 'DcBoardCamPoseEvent', 'TEMPLATES', 'LIQUID_TEMPLATES', 'PARK_X', 'TILE_Y', 'VAT_OFFSET_X', 'VAT_OFFSET_Y', 'console',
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
    { get: () => ({ isServerContext: () => server }) },
    { get: () => world },
    { sendLocally: (ev, p) => sent.push({ ev, p }) },
    class TransformComponent {},
    { LocalOnly: 'LocalOnly' },
    'POSE',
    { tollgate: 'T_TOLL' },
    ['L_ORANGE'],
    5000, 0, 1.955, 0.66,
    { log: (m) => logs.push(m) },
  );
  return { c: new H(), C, sent, logs, spawned };
}

test('constants: all menu constants exist with explicit wide annotations (string/number/Vec3), sane ranges', () => {
  for (const n of NAMES) assert.ok(new RegExp(`^const ${n}: (string|number|Vec3) = `, 'm').test(CONST_SRC), n + ' annotated');
  const { C } = make();
  assert.equal(typeof C.MENU_TILE_KEY, 'string');
  assert.ok(C.MENU_CAM_DIST_M > 3 && C.MENU_CAM_DIST_M < 40);
  assert.ok(C.MENU_CAM_PITCH_DEG > 5 && C.MENU_CAM_PITCH_DEG < 60);
  assert.ok(Math.abs(C.MENU_CAM_YAW_DEG) < 60);
  assert.ok(C.MENU_CAM_DRIFT_DEG >= 0 && C.MENU_CAM_DRIFT_DEG < 30);
  assert.ok(C.MENU_CAM_DRIFT_PERIOD_S > 2);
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

test('menuCamera: camera is MENU_CAM_DIST_M from the target, pitch fixed, target above the tile centre, camera above the floor', () => {
  const { c, C, sent } = make();
  for (let i = 0; i < 300; i++) {
    c.menuCamera(0.1);
    const { p } = sent[sent.length - 1];
    assert.equal(p.active, true);
    const d = [p.px - p.tx, p.py - p.ty, p.pz - p.tz];
    near(Math.hypot(...d), C.MENU_CAM_DIST_M, 1e-9);
    near(Math.asin(d[1] / C.MENU_CAM_DIST_M), (C.MENU_CAM_PITCH_DEG * Math.PI) / 180, 1e-9);
    near(p.tx, C.MENU_TILE_POS.x); near(p.tz, C.MENU_TILE_POS.z);
    near(p.ty, C.MENU_TILE_POS.y + C.MENU_CAM_TARGET_Y);
    assert.ok(p.py > 0.5, 'camera above floor');
    assert.ok(p.px < p.tx, 'camera on the -X side');
  }
});

test('menuCamera: yaw stays within YAW +/- DRIFT, reaches both extremes, period is MENU_CAM_DRIFT_PERIOD_S, starts at base yaw', () => {
  const { c, C, sent } = make();
  const yawOf = (p) => (Math.atan2(p.pz - p.tz, p.tx - p.px) * 180) / Math.PI;
  c.menuCamera(0);
  near(yawOf(sent[0].p), C.MENU_CAM_YAW_DEG, 1e-9);
  let lo = 1e9, hi = -1e9;
  const step = C.MENU_CAM_DRIFT_PERIOD_S / 240;
  const yaws = [];
  for (let i = 0; i < 240; i++) { c.menuCamera(step); const y = yawOf(sent[sent.length - 1].p); yaws.push(y); lo = Math.min(lo, y); hi = Math.max(hi, y); }
  assert.ok(lo >= C.MENU_CAM_YAW_DEG - C.MENU_CAM_DRIFT_DEG - 1e-9 && hi <= C.MENU_CAM_YAW_DEG + C.MENU_CAM_DRIFT_DEG + 1e-9);
  near(lo, C.MENU_CAM_YAW_DEG - C.MENU_CAM_DRIFT_DEG, 1e-3);
  near(hi, C.MENU_CAM_YAW_DEG + C.MENU_CAM_DRIFT_DEG, 1e-3);
  near(yaws[239], C.MENU_CAM_YAW_DEG, 1e-9); // one full period later
});

test('menuShowing transitions: starts true; leave events and intro start clear it; DcShowMenuEvent sets it and resets the clock', () => {
  assert.match(GC, /private menuShowing = true;/);
  const { c } = make();
  assert.equal(c.menuShowing, true);
  c.menuT = 5;
  c.leaveMenu();
  assert.equal(c.menuShowing, false);
  c.onMenuShown();
  assert.equal(c.menuShowing, true);
  assert.equal(c.menuT, 0);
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

test('leaveMenu: releases an outstanding pose exactly once, parks tile and liquid; a second leave is a no-op', async () => {
  const { c, sent, spawned } = make();
  await c.ensureMenuTile();
  assert.equal(spawned.length, 2, 'tile + liquid');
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
  const n = sent.length;
  c.leaveMenu();
  assert.equal(sent.length, n);
});

test('leaving mid-spawn: the tile that lands afterwards is parked, not left on stage; re-entering stages it', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const mk = (opts) => { const tf = { worldPosition: opts.position }; return { valid: true, tf, getComponent: () => tf }; };
  const { c } = make({ spawn: async (opts) => { await gate; return mk(opts); } });
  const p = c.ensureMenuTile();
  c.leaveMenu();
  release();
  await p;
  assert.equal(c.menuTile.tf.worldPosition.x, 5000);
  c.onMenuShown();
  assert.equal(c.menuTile.tf.worldPosition.z, 60);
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

test('build stamp: menu-1, format kept', () => {
  assert.match(HUD, /const BUILD_STAMP = '2026-12-07-menu-1';/);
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
