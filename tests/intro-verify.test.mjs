import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// 2026-12-07 (intro-1): board intro cinematic. DcMenu.ts imports meta/worlds (SDK) so it cannot be loaded; the pure timeline section is lifted and run.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const MENU = read('scripts/DcMenu.ts');
const HUD = read('scripts/DcHud.ts');
const GC = read('scripts/DcGameComponent.ts');
const CAM = read('scripts/Board/BoardCamera.ts');

const a = MENU.indexOf('// Intro timeline tuning');
const b = MENU.indexOf('/** DcHud -> DcMenu: show the menu');
assert.ok(a > 0 && b > a, 'timeline section found');
const names = [...MENU.slice(a, b).matchAll(/^export (?:const|function) (\w+)/gm)].map((m) => m[1]);
const T = new Function(stripTypeScriptTypes(MENU.slice(a, b).replace(/^export /gm, '')) + `\nreturn {${names.join(',')}};`)();
const near = (x, y, e = 1e-9) => assert.ok(Math.abs(x - y) < e, `${x} vs ${y}`);

test('INTRO_ORDER is exactly 0..19', () => {
  assert.deepEqual([...T.INTRO_ORDER], Array.from({ length: 20 }, (_, i) => i));
});

test('drop start times: strictly increasing, stagger within a column, slide gap between columns, lead-in only for full', () => {
  for (const full of [true, false]) {
    const st = full ? T.STAGGER_S : T.QUICK_STAGGER_S;
    let prev = -Infinity;
    for (let o = 0; o < 20; o++) {
      const t = T.introDropStartS(o, full);
      assert.ok(t > prev, `order ${o} full=${full}`);
      if (o > 0 && o !== 10) near(t - prev, st);
      prev = t;
    }
    if (full) near(T.introDropStartS(10, true) - T.introDropStartS(9, true), T.SLIDE_S);
  }
  near(T.introDropStartS(0, true), T.LEAD_IN_S);
  near(T.introDropStartS(0, false), 0);
});

test('tileDropHeight: starts at DROP_HEIGHT, falls monotonically to 0 at DROP_TIME_S, one bounce no higher than BOUNCE_HEIGHT, then exactly 0 forever, never negative', () => {
  assert.equal(T.tileDropHeight(0), T.DROP_HEIGHT_M);
  assert.equal(T.tileDropHeight(-1), T.DROP_HEIGHT_M);
  let prev = T.DROP_HEIGHT_M;
  for (let t = 0; t < T.DROP_TIME_S; t += 0.001) {
    const h = T.tileDropHeight(t);
    assert.ok(h <= prev + 1e-12 && h >= 0, `fall at ${t}`);
    prev = h;
  }
  near(T.tileDropHeight(T.DROP_TIME_S), 0);
  let max = 0, rose = false, peaked = false, last = 0;
  const end = T.DROP_TIME_S + T.BOUNCE_TIME_S;
  for (let t = T.DROP_TIME_S; t < end; t += 0.001) {
    const h = T.tileDropHeight(t);
    assert.ok(h >= 0 && h <= T.BOUNCE_HEIGHT_M + 1e-12, `bounce at ${t}`);
    if (h > last + 1e-12) { assert.ok(!peaked, 'rises again after the peak: more than one bounce'); rose = true; }
    if (h < last - 1e-12) peaked = true;
    last = h; max = Math.max(max, h);
  }
  assert.ok(rose && peaked);
  assert.ok(max > T.BOUNCE_HEIGHT_M * 0.99);
  for (const t of [end, end + 1e-9, end + 0.5, 100]) assert.equal(T.tileDropHeight(t), 0);
});

test('durations: full 7.62 s, quick 1.87 s; under INTRO_MAX_S plus settle and under the HUD timeout', () => {
  near(T.introTotalS(true), 7.62, 1e-9);
  near(T.introTotalS(false), 1.87, 1e-9);
  near(T.introTilesEndS(true) + T.SETTLE_S, T.introTotalS(true));
  near(T.introTilesEndS(false), T.introTotalS(false));
  assert.ok(T.introTilesEndS(true) < T.INTRO_MAX_S && T.introTilesEndS(false) < T.INTRO_MAX_S);
  const hudTimeout = Number(HUD.match(/const INTRO_HUD_TIMEOUT_S = (\d+(?:\.\d+)?);/)[1]);
  assert.equal(hudTimeout, 12);
  assert.ok(T.introTotalS(true) < hudTimeout);
  // worst case the game ends: max-time snap, then no settle (endIntro runs at once), so the HUD timeout is also past INTRO_MAX_S
  assert.ok(T.INTRO_MAX_S < hudTimeout);
});

test('events: declared in DcMenu.ts, sent from the right file, subscribed in the right file', () => {
  assert.match(MENU, /export const DcIntroStartEvent = new LocalEvent\('Dc-IntroStart', DcIntroStartPayload\);/);
  assert.match(MENU, /class DcIntroStartPayload \{\s*@property\(\) readonly full: boolean = true;/);
  assert.match(MENU, /export const DcBoardCamPoseEvent = new LocalEvent\('Dc-BoardCamPose', DcBoardCamPosePayload\);/);
  for (const k of ['px', 'py', 'pz', 'tx', 'ty', 'tz']) assert.match(MENU, new RegExp(`@property\\(\\) readonly ${k}: number = 0;`));
  assert.match(MENU, /@property\(\) readonly active: boolean = false;/);
  assert.match(MENU, /export const DcIntroDoneEvent = new LocalEvent\('Dc-IntroDone', DcMenuEmptyPayload\);/);
  // HUD sends start and subscribes done; game subscribes start, sends pose and done; camera subscribes pose
  assert.match(HUD, /EventService\.sendLocally\(DcIntroStartEvent, \{full\}\)/);
  assert.match(HUD, /@subscribe\(DcIntroDoneEvent, \{execution: ExecuteOn\.Everywhere\}\)\s*onIntroDone\(/);
  assert.match(GC, /@subscribe\(DcIntroStartEvent, \{execution: ExecuteOn\.Everywhere\}\)\s*onIntroStart\(/);
  assert.match(GC, /EventService\.sendLocally\(DcBoardCamPoseEvent, \{/);
  assert.match(GC, /EventService\.sendLocally\(DcIntroDoneEvent, \{\}\)/);
  assert.match(CAM, /@subscribe\(DcBoardCamPoseEvent, \{execution: ExecuteOn\.Everywhere\}\)\s*onCamPose\(/);
  assert.ok(!/sendLocally\(DcIntroDoneEvent/.test(HUD) && !/sendLocally\(DcIntroStartEvent/.test(GC));
});

test('HUD sends the intro start before the tile keys (startMatch before render), consumes quickIntroNext, runContinue sets it', () => {
  const sm = HUD.slice(HUD.indexOf('private startMatch('), HUD.indexOf('private deciding('));
  assert.ok(sm.indexOf('sendLocally(DcIntroStartEvent') > 0 && sm.indexOf('sendLocally(DcIntroStartEvent') < sm.indexOf('this.render()'));
  assert.ok(sm.includes('this.introActive = true;') && sm.includes('this.customUi.isVisible = false;'));
  assert.ok(sm.includes('const full = !this.quickIntroNext;') && sm.includes('this.quickIntroNext = false;'));
  assert.match(HUD, /this\.quickIntroNext = true;[^\n]*\n\s*this\.startMatch\(setup\.players, variant\);/);
  assert.equal((HUD.match(/quickIntroNext = true/g) ?? []).length, 1);
  // tutorial never starts an intro
  const tut = HUD.slice(HUD.indexOf('private startTutorial('), HUD.indexOf('private tutorialAfter('));
  assert.ok(!tut.includes('introActive') && !tut.includes('DcIntroStartEvent') && !tut.includes('startMatch'));
});

test('HUD gate: deciding() false and onTick returns before any step while introActive; timeout logs and finishes; goToMenu clears it', () => {
  const dec = HUD.slice(HUD.indexOf('private deciding('), HUD.indexOf('private startTutorial('));
  assert.ok(dec.includes('this.introActive'));
  const tick = HUD.slice(HUD.indexOf('private onTick('), HUD.indexOf('private humanAct('));
  const gate = tick.indexOf('if (this.introActive) {');
  assert.ok(gate > 0);
  assert.ok(gate < tick.indexOf('this.tickMove('), 'gate before tickMove');
  assert.ok(gate < tick.indexOf('this.elapsed += ev.deltaTime'), 'gate before the AI timer');
  assert.ok(gate < tick.indexOf('this.popupAge += '), 'gate before popups');
  assert.ok(gate < tick.indexOf('this.lessonLineLeft -= '), 'gate before lesson prompt');
  assert.ok(tick.indexOf('this.easeCamera(') < gate, 'camera still eases while held');
  assert.ok(tick.includes("console.log('[DcHud] intro timeout');") && tick.includes('this.introAge >= INTRO_HUD_TIMEOUT_S'));
  const gt = HUD.slice(HUD.indexOf('private goToMenu('), HUD.indexOf('private tapEndMenu('));
  assert.ok(gt.includes('this.introActive = false;'));
  const fin = HUD.slice(HUD.indexOf('private finishIntro('), HUD.indexOf('onIntroDone('));
  assert.ok(fin.includes('this.introActive = false;') && fin.includes('isVisible = true'));
  // every HUD show after a match start respects the intro
  assert.equal((HUD.match(/this\.customUi\.isVisible = !this\.introActive;/g) ?? []).length, 2);
});

test('game: both hooks exist (creature hook still empty); the stale-tile and camera hand-back paths exist', () => {
  assert.match(GC, /private introTileLandedHook\(slot: number, worldPos: Vec3\): void \{/); // thud and dust now live here; see the intro-fx tests
  assert.match(GC, /private introCreatureDropHook\(slot: number, worldPos: Vec3\): void \{\s*void slot;\s*void worldPos;\s*\}/);
  assert.match(GC, /this\.introTileLandedHook\(slot, /);
  assert.match(GC, /this\.introCreatureDropHook\(slot, /);
  // 2026-12-07 (intro-2): the end logic moved into stopIntro (snap, release pose, Done, resync); see the intro-2 tests
  const end = GC.slice(GC.indexOf('private snapTiles('), GC.indexOf('@subscribe(OnWorldUpdateEvent'));
  assert.ok(end.includes('tf.worldPosition = new Vec3(p.x, TILE_Y, p.z);'));
  assert.ok(end.includes('sendLocally(DcIntroDoneEvent') && end.includes('this.requestTileSync();') && end.includes('this.releasePose();'));
  // camera: zoom ignored while active, re-applied on active=false
  assert.match(CAM, /if \(this\.introActive\) return;[^\n]*\n\s*const v = this\.apply\(true\);/);
  assert.match(CAM, /if \(!p\.active\) \{\s*if \(!this\.introActive\) return;\s*this\.introActive = false;\s*this\.apply\(\);/);
  assert.match(GC, /export function gameplayCameraPose|gameplayCameraPose/);
  assert.match(CAM, /export function gameplayCameraPose\(aspect: number\)/);
});

test('game: placeholder tiles are suppressed only while an intro waits for real keys; no slabs during intro', () => {
  assert.match(GC, /if \(this\.intro !== null && !this\.intro\.keysIn\) return undefined;/);
  assert.match(GC, /this\.tiles\[slot\] === undefined \|\| this\.intro !== null \? -1/);
});

// 2026-12-07 (intro-2): fixes after review: pose release regardless of full, abort event, re-park after await, failed spawns, max-time settle.
const body = (src, start, end) => { const i = src.indexOf(start); assert.ok(i >= 0, start); const j = src.indexOf(end, i + start.length); assert.ok(j > i, end); return src.slice(i, j); };

test('intro-2: stamp; DcIntroAbortEvent declared in DcMenu, sent only by DcHud, subscribed only by the game', () => {
  // Stamp format only (2026-12-07): a specific stamp would need a test edit on every tuning push.
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
  assert.match(MENU, /export const DcIntroAbortEvent = new LocalEvent\('Dc-IntroAbort', DcMenuEmptyPayload\);/);
  assert.match(HUD, /EventService\.sendLocally\(DcIntroAbortEvent, \{\}\)/);
  assert.ok(!/sendLocally\(DcIntroAbortEvent/.test(GC));
  assert.match(GC, /@subscribe\(DcIntroAbortEvent, \{execution: ExecuteOn\.Everywhere\}\)\s*onIntroAbort\(/);
});

test('intro-2 (1): poseActive tracks the outstanding active pose; releasePose ignores full; every end goes through stopIntro; a replaced intro sends no Done', () => {
  assert.match(GC, /private poseActive = false;/);
  assert.match(body(GC, 'private sendPose(', '\n  }\n'), /this\.poseActive = active;/);
  const rel = body(GC, 'private releasePose(', '\n  }\n');
  assert.ok(rel.includes('if (this.poseActive) this.sendPose([0, 0, 0], [0, 0, 1], false);') && !rel.includes('full'));
  const stop = body(GC, 'private stopIntro(', '\n  }\n');
  assert.ok(stop.includes('this.intro = null;') && stop.includes('this.releasePose();') && stop.includes('this.snapTiles(aspect);'));
  assert.ok(stop.includes('if (done) EventService.sendLocally(DcIntroDoneEvent, {});'));
  assert.ok(stop.indexOf('this.intro = null;') < stop.indexOf('sendLocally(DcIntroDoneEvent'), 'intro cleared before Done: exactly once');
  assert.ok(!stop.includes('intro.full'));
  assert.match(body(GC, 'private endIntro(', '\n  }\n'), /this\.stopIntro\(aspect, why, true\)/);
  assert.equal((GC.match(/sendLocally\(DcIntroDoneEvent/g) ?? []).length, 1, 'one Done send site');
  const start = body(GC, 'onIntroStart(payload', '\n  }\n');
  assert.ok(start.includes("if (this.intro !== null) this.stopIntro(aspect0, ' (replaced)', false);"));
  assert.ok(start.indexOf('stopIntro(') < start.indexOf('this.intro = {'));
  assert.equal((GC.match(/this\.endIntro\(/g) ?? []).length, 2, 'normal ends: quick finish and end of settle only');
});

test('intro-2 (2): HUD abortIntro sends the camera release and the abort; used by the timeout and goToMenu; game abort snaps, releases, sends no Done and is safe with no intro', () => {
  const ab = body(HUD, 'private abortIntro(', '\n  }\n');
  assert.match(ab, /sendLocally\(DcBoardCamPoseEvent, \{[^}]*active: false\}\)/);
  assert.ok(ab.includes('sendLocally(DcIntroAbortEvent, {})'));
  assert.ok(body(HUD, 'private onTick(', 'this.tickMove(').match(/intro timeout'\);\s*this\.abortIntro\(\);\s*this\.finishIntro\(\);/));
  assert.ok(body(HUD, 'private goToMenu(', 'DcShowMenuEvent').match(/this\.introActive = false;\s*this\.abortIntro\(\);/));
  assert.equal((HUD.match(/this\.abortIntro\(\)/g) ?? []).length, 2);
  const g = body(GC, 'onIntroAbort(', '\n  }\n');
  assert.ok(g.includes("if (this.intro !== null) this.stopIntro(aspect, ' (aborted)', false);") && g.includes('this.releasePose();'));
  assert.ok(!g.includes('DcIntroDoneEvent'));
  // camera ignores a release when no intro pose is active
  assert.match(CAM, /if \(!p\.active\) \{\s*if \(!this\.introActive\) return;/);
});

test('intro-2 (3): onIntroStart requests a fresh sync; syncOnce re-parks a spawn that finished during an intro; the drop loop still drops a tile whose time has passed', () => {
  assert.ok(body(GC, 'onIntroStart(payload', '\n  }\n').includes('this.requestTileSync();'));
  assert.match(GC, /if \(this\.intro !== null\) \{[^}]*const tfNew = entity\.getComponent\(TransformComponent\);\s*if \(tfNew\) tfNew\.worldPosition = new Vec3\(PARK_X, TILE_Y, 0\);/);
  // a parked tile with no dropAt starts when ready: condition is only "its time has come", dropAt set on first sight
  const up = body(GC, 'onUpdate(ev', '\n  @subscribe(OnEntityStartEvent');
  assert.ok(up.includes('if (tile === undefined || t < introDropStartS(order, intro.full)) continue;'));
  assert.ok(up.includes('if (intro.dropAt[slot]! < 0) intro.dropAt[slot] = t;'));
});

test('intro-2 (4): failed spawns are flagged, cleared on success, reset per intro, and count as landed; max time snaps and still settles', () => {
  const sync = body(GC, 'private async syncOnce(', '\n  }\n');
  assert.ok(sync.includes('this.spawnFailed[slot] = false;'));
  assert.equal((sync.match(/this\.spawnFailed\[slot\] = true;/g) ?? []).length, 2, 'not-valid entity and thrown spawn');
  assert.ok(body(GC, 'onIntroStart(payload', '\n  }\n').includes('this.spawnFailed = [];'));
  const up = body(GC, 'onUpdate(ev', '\n  @subscribe(OnEntityStartEvent');
  assert.match(up, /tile === undefined && this\.spawnFailed\[slot\] === true\) \{\s*intro\.done\[slot\] = true;[^}]*intro\.landed\+\+;\s*continue;/);
  assert.match(up, /else if \(t >= INTRO_MAX_S\) \{[^}]*intro\.snapped = true;\s*intro\.doneAt = t;\s*this\.snapTiles\(aspect\);\s*\}/);
  assert.ok(!/else if \(t >= INTRO_MAX_S\) \{[^}]*return;/.test(up), 'max time no longer returns before the settle');
  // worst case: tiles snap at INTRO_MAX_S, settle follows; still inside the HUD timeout
  assert.ok(T.INTRO_MAX_S + T.SETTLE_S < Number(HUD.match(/const INTRO_HUD_TIMEOUT_S = (\d+)/)[1]));
});

// 2026-12-07: owner found 3.4 too close (only the dark outer wall faces showed); assert shape, not a fixed value.
test('intro camera: CAM_HEIGHT_M equals CAM_BACK_M (45 degrees) and is at least 6', () => {
  const h = Number(/const CAM_HEIGHT_M = ([\d.]+);/.exec(GC)?.[1]);
  const bk = Number(/const CAM_BACK_M = ([\d.]+);/.exec(GC)?.[1]);
  assert.equal(h, bk);
  assert.ok(h >= 6, `CAM_HEIGHT_M ${h}`);
});

// 2026-12-07 (intro-fx): thud and dust wired into the landing hook. Source-level checks plus the hook logic lifted and run against fakes.
const SDK_NAMES = ['AudioEmitterType', 'AudioService', 'SoundAsset', 'VfxComponent'];

test('intro-fx: the four SDK names are imported from meta/worlds; no module-level SoundAsset or dust TemplateAsset', () => {
  const imp = GC.slice(GC.indexOf('import {', GC.indexOf("from './Board/BoardCamera'")), GC.indexOf("from 'meta/worlds'"));
  for (const n of SDK_NAMES) assert.match(imp, new RegExp(`\\b${n},`), n);
  assert.ok(!/^(?:const|let|var) .*new SoundAsset\(/m.test(GC), 'no module-level SoundAsset');
  assert.ok(!/^(?:const|let|var) \w*DUST\w* = new TemplateAsset/m.test(GC), 'no module-level dust template');
  // every `new SoundAsset(` sits inside a function body (indented), and only in the landing hook
  const uses = [...GC.matchAll(/^(.*)new SoundAsset\(/gm)];
  assert.equal(uses.length, 1);
  assert.match(uses[0][1], /^\s{4,}/);
  assert.ok(body(GC, 'private introTileLandedHook(', '\n  }\n').includes("new SoundAsset('@Audio/Intro/StoneThud.wav')"));
  assert.ok(body(GC, 'private async ensureDustPool(', '\n  }\n').match(/try \{\s*const dustTemplate = new TemplateAsset\('@Templates\/Intro\/DustPuff\.hstf'\);/));
});

test('intro-fx: constants and asset paths; asset files exist on disk with exact-case names', () => {
  const num = (n) => Number(new RegExp(`const ${n} = ([\\d.]+);`).exec(GC)?.[1]);
  assert.equal(num('DUST_POOL_SIZE'), 12);
  assert.equal(num('DUST_Y_M'), 0.08);
  assert.equal(num('DUST_SPREAD_M'), 1.3);
  assert.equal(num('QUICK_THUD_EVERY'), 3);
  // 2026-12-07: the Horizon Studio Assistant removed the THUD_SOUND_PATH / DUST_TEMPLATE_PATH constants to make the
  // game build: asset constructors must receive a string LITERAL, not a constant or variable. Pin the literal form.
  assert.ok(!/THUD_SOUND_PATH|DUST_TEMPLATE_PATH/.test(GC), 'no path constants');
  assert.match(GC, /new SoundAsset\('@Audio\/Intro\/StoneThud\.wav'\)/);
  assert.match(GC, /new TemplateAsset\('@Templates\/Intro\/DustPuff\.hstf'\)/);
  for (const [dir, f] of [['Audio/Intro', 'StoneThud.wav'], ['Templates/Intro', 'DustPuff.hstf']]) {
    assert.ok(fs.readdirSync(new URL('../' + dir, import.meta.url)).includes(f), `${dir}/${f} (case-exact)`);
  }
});

test('intro-fx: pool spawned once from onIntroStart (guarded, .catch), shaped like tile spawns; stopIntro parks dust; creature hook still empty', () => {
  const ens = body(GC, 'private async ensureDustPool(', '\n  }\n');
  assert.ok(ens.includes('if (this.dustSpawning || this.dust.length >= DUST_POOL_SIZE) return;'));
  assert.ok(ens.includes('networkMode: NetworkMode.LocalOnly') && ens.includes('new Vec3(PARK_X, TILE_Y, 0)'));
  assert.ok(ens.includes('this.dustSpawning = false;'));
  assert.ok(body(GC, 'onIntroStart(payload', '\n  }\n').includes('this.ensureDustPool().catch('));
  assert.equal((GC.match(/this\.ensureDustPool\(/g) ?? []).length, 1, 'single call site');
  assert.ok(body(GC, 'private stopIntro(', '\n  }\n').includes('this.parkDust();'));
  assert.match(GC, /private introCreatureDropHook\(slot: number, worldPos: Vec3\): void \{\s*void slot;\s*void worldPos;\s*\}/);
});

test('intro-fx: audio and dust are in separate try blocks; failures funnel through logFxFailure', () => {
  const h = body(GC, 'private introTileLandedHook(', '\n  }\n');
  assert.equal((h.match(/\n    try \{/g) ?? []).length, 2, 'two top-level try blocks');
  const [t1, t2] = h.split(/\n    try \{/).slice(1);
  assert.ok(t1.includes('playOneShotAsset') && !t1.includes('playDust'));
  assert.ok(t2.includes('this.playDust(') && !t2.includes('playOneShotAsset'));
  assert.equal((h.match(/this\.logFxFailure\(error\)/g) ?? []).length, 3);
  assert.ok(!/console\./.test(h));
  assert.equal((GC.match(/intro fx failed/g) ?? []).length, 1, 'one log site');
});

// Lift the hook logic and run it against fakes.
function makeFx({ failAudio = false } = {}) {
  const methods = ['private logFxFailure(', 'private playDust(', 'private introTileLandedHook('].map((m) => {
    const i = GC.indexOf(m); assert.ok(i >= 0, m);
    return GC.slice(i, GC.indexOf('\n  }\n', i) + 4);
  }).join('\n');
  const src = `${['DUST_POOL_SIZE', 'DUST_Y_M', 'DUST_SPREAD_M', 'QUICK_THUD_EVERY'].map((n) => GC.match(new RegExp(`^const ${n} = .*$`, 'm'))[0]).join('\n')}
class Fx {
  intro = null; dust = []; dustNext = 0; fxFailLogged = false; quickLandings = 0; thudSound = null; thudFailed = false;
${methods}
}`;
  const logs = [], thuds = [], plays = [];
  class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
  class SoundAsset { constructor(p) { this.p = p; } }
  const AudioEmitterType = { Spatial: 'S' };
  const AudioService = { get: () => ({ playOneShotAsset: (o) => { if (failAudio) throw new Error('bad sound'); thuds.push(o); } }) };
  const TransformComponent = 'tf', VfxComponent = 'vfx';
  const console = { log: (m) => logs.push(m) };
  const Fx = new Function('Vec3', 'SoundAsset', 'AudioEmitterType', 'AudioService', 'TransformComponent', 'VfxComponent', 'console', stripTypeScriptTypes(src) + '\nreturn Fx;')(Vec3, SoundAsset, AudioEmitterType, AudioService, TransformComponent, VfxComponent, console);
  const fx = new Fx();
  for (let i = 0; i < 12; i++) {
    const puff = { id: i, tf: { worldPosition: null }, vfx: { n: 0, play() { this.n++; plays.push(i); } }, getComponent(c) { return c === 'tf' ? this.tf : this.vfx; } };
    fx.dust.push(puff);
  }
  return { fx, logs, thuds, plays, Vec3 };
}

test('intro-fx: full intro = one thud and two puffs at +-1.3 m on X, y + 0.08', () => {
  const { fx, logs, thuds, Vec3 } = makeFx();
  fx.intro = { full: true };
  fx.introTileLandedHook(3, new Vec3(2, 0.5, -1));
  assert.equal(thuds.length, 1);
  assert.equal(thuds[0].emitterType, 'S');
  assert.equal(thuds[0].soundAsset.p, '@Audio/Intro/StoneThud.wav');
  const [p0, p1] = [fx.dust[0].tf.worldPosition, fx.dust[1].tf.worldPosition];
  near(p0.x, 0.7); near(p1.x, 3.3); near(p0.y, 0.58); near(p1.y, 0.58); near(p0.z, -1); near(p1.z, -1);
  assert.equal(fx.dust[0].vfx.n + fx.dust[1].vfx.n, 2);
  assert.deepEqual(logs, []);
});

test('intro-fx: quick intro = one puff per landing, thud on landings 0, 3, 6, ...', () => {
  const { fx, thuds, plays, Vec3 } = makeFx();
  fx.intro = { full: false };
  const thudAt = [];
  for (let i = 0; i < 10; i++) {
    const before = thuds.length;
    fx.introTileLandedHook(i, new Vec3(i, 0, 0));
    if (thuds.length > before) thudAt.push(i);
  }
  assert.deepEqual(thudAt, [0, 3, 6, 9]);
  assert.equal(plays.length, 10);
  near(fx.dust[0].tf.worldPosition.x, 0);
  near(fx.dust[0].tf.worldPosition.y, 0.08);
});

test('intro-fx: round-robin reuse interval: full 12 puffs / 2 per landing at 0.26 s >= 0.6 s; quick 12 / 1 at 0.07 s', () => {
  const { fx, plays, Vec3 } = makeFx();
  fx.intro = { full: true };
  const when = new Map();
  let minGap = Infinity;
  for (let i = 0; i < 20; i++) {
    const t = i * T.STAGGER_S, n = plays.length;
    fx.introTileLandedHook(i, new Vec3(0, 0, 0));
    for (const id of plays.slice(n)) { if (when.has(id)) minGap = Math.min(minGap, t - when.get(id)); when.set(id, t); }
  }
  assert.ok(minGap >= 0.6, `full min gap ${minGap}`);
  // quick: gap is 12 landings at the quick stagger (slide gaps only add to it)
  assert.ok(12 * T.QUICK_STAGGER_S >= 0.6, `quick gap ${12 * T.QUICK_STAGGER_S}`);
});

test('intro-fx: a throwing sound still plays dust on every landing, logs exactly once, and stops retrying the sound', () => {
  const { fx, logs, thuds, plays, Vec3 } = makeFx({ failAudio: true });
  fx.intro = { full: true };
  for (let i = 0; i < 20; i++) fx.introTileLandedHook(i, new Vec3(0, 0, 0));
  assert.equal(plays.length, 40);
  assert.equal(thuds.length, 0);
  assert.deepEqual(logs, ['[DcTiles] intro fx failed bad sound']);
  assert.equal(fx.thudFailed, true);
});

test('intro-fx: empty pool and no active intro are silent no-ops', () => {
  const { fx, logs, thuds, Vec3 } = makeFx();
  fx.intro = null;
  fx.introTileLandedHook(0, new Vec3(0, 0, 0));
  assert.equal(thuds.length, 0);
  fx.intro = { full: true }; fx.dust = [];
  fx.introTileLandedHook(0, new Vec3(0, 0, 0));
  assert.deepEqual(logs, []);
});

// 2026-12-07: Horizon Studio requires asset constructors to receive a string LITERAL (the Studio Assistant inlined
// the intro paths for that reason). Guard every script under scripts/.
test('asset constructors: every new TemplateAsset( / new SoundAsset( in scripts/ takes a quoted string literal', () => {
  const ALLOWLIST = []; // 'relative/path.ts:line' entries for legitimate non-literal uses (none today)
  const root = new URL('../scripts/', import.meta.url);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(new URL(e.name + '/', dir)) : e.name.endsWith('.ts') ? [new URL(e.name, dir)] : []);
  const bad = [];
  for (const f of walk(root)) {
    fs.readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(\/\/|\*)/.test(line)) return;
      for (const m of line.matchAll(/new (?:TemplateAsset|SoundAsset)\(\s*(.?)/g)) {
        const id = `${f.pathname.split('/scripts/')[1]}:${i + 1}`;
        if (!/['"`]/.test(m[1]) && !ALLOWLIST.includes(id)) bad.push(id);
      }
    });
  }
  assert.deepEqual(bad, []);
});

// 2026-12-07 (intro-10): camera zoom shared by apply() and gameplayCameraPose(); HUD fade-in at the end of the intro.
const XAML = read('UI/DcHud.xaml');
const fnBody = (src, sig) => {
  const i = src.indexOf(sig);
  assert.ok(i >= 0, `found ${sig}`);
  let d = 0, j = src.indexOf('{\n', i);
  const start = j;
  for (; j < src.length; j++) { if (src[j] === '{') d++; else if (src[j] === '}' && --d === 0) break; }
  return src.slice(start, j + 1);
};

test('camera: liveZoom is module-level, written only by onZoom, read by apply() and gameplayCameraPose() through zoomedCameraFor with the same arguments', () => {
  assert.equal([...CAM.matchAll(/^const liveZoom = \{s: 1, tx: 0, ty: 0\};/gm)].length, 1);
  assert.doesNotMatch(CAM, /this\.zoom(S|Tx|Ty)\b/, 'no per-instance zoom left');
  assert.deepEqual([...CAM.matchAll(/^\s*liveZoom\.(s|tx|ty) = /gm)].map((m) => m[1]), ['s', 'tx', 'ty']);
  const writeAt = CAM.indexOf('liveZoom.s = payload.scale');
  assert.ok(writeAt > CAM.indexOf('onZoom(payload'), 'only written inside onZoom');
  const call = 'zoomedCameraFor(aspect, liveZoom.s, liveZoom.tx, liveZoom.ty)';
  const pose = fnBody(CAM, 'export function gameplayCameraPose');
  const apply = fnBody(CAM, 'private apply(');
  assert.ok(pose.includes(call) && apply.includes(call));
  // identical output: cam straight from z.cam, target [x, 0, z] in both
  assert.match(pose, /pos: z\.cam, target: \[z\.target\[0\]!, 0, z\.target\[2\]!\]/);
  assert.match(apply, /new Vec3\(tgt\[0\], 0, tgt\[2\]\)/);
  assert.match(apply, /new Vec3\(z\.cam\[0\], z\.cam\[1\], z\.cam\[2\]\)/);
  // the aspect clamp the game component feeds the pose equals apply()'s
  const clamp = 'Math.max(0.3, Math.min(2.5, CameraService.get().aspectRatio || 0.46))';
  assert.ok(apply.includes(clamp) && GC.includes(clamp));
  assert.doesNotMatch(pose, /cameraFor\(/, 'no identity-zoom shortcut');
});

test('HUD fade: constants, event wiring and the single XAML binding', () => {
  assert.equal(T.INTRO_HUD_FADE_S, 0.4);
  assert.ok(T.INTRO_HUD_FADE_S < T.SETTLE_S, 'fade starts after the settle starts, so the event is always sent before Done');
  assert.match(MENU, /export const DcIntroFadeEvent = new LocalEvent\('Dc-IntroFade', DcMenuEmptyPayload\);/);
  assert.match(MENU, /export const INTRO_HUD_FADE_S = 0\.4;/);
  assert.equal([...GC.matchAll(/sendLocally\(DcIntroFadeEvent/g)].length, 1);
  assert.match(HUD, /@subscribe\(DcIntroFadeEvent, \{execution: ExecuteOn\.Everywhere\}\)\s+onIntroFade\(\)/);
  assert.match(HUD, /public hudOpacity: number = 1;/);
  assert.equal([...XAML.matchAll(/Opacity=/g)].length, 1);
  assert.match(XAML, /<Grid x:Name="DcHudRoot" Opacity="\{Binding hudOpacity\}"/);
  assert.equal([...XAML.matchAll(/hudOpacity/g)].length, 1);
  assert.doesNotMatch(XAML, /FontWeight|Storyboard|DataTrigger|EventTrigger|Converter=\{StaticResource (?!BoolToVis)/);
  assert.equal([...XAML.matchAll(/<Trigger /g)].length, 3, 'only the three pre-existing IsPressed style triggers');
});

test('HUD fade (game side): sent once per intro in the settle only, never in the quick intro, flag reset per intro', () => {
  const upd = fnBody(GC, 'onUpdate(ev');
  const settle = upd.slice(upd.indexOf('const from = intro.lastPose'));
  assert.ok(settle.includes('!intro.fadeSent && t - intro.doneAt >= SETTLE_S - INTRO_HUD_FADE_S'));
  assert.ok(settle.indexOf('intro.fadeSent = true') < settle.indexOf('sendLocally(DcIntroFadeEvent'));
  assert.ok(settle.indexOf('DcIntroFadeEvent') < settle.indexOf('this.endIntro(aspect'), 'fade before Done in the same frame');
  assert.ok(upd.indexOf('if (!intro.full)') < upd.indexOf('DcIntroFadeEvent'), 'quick intro returns before the fade');
  assert.match(GC, /fadeSent: false,/);
  // max-time snap and failed spawns still reach the settle: doneAt is set, so the fade code runs
  assert.match(upd, /intro\.snapped = true;\s+intro\.doneAt = t;/);
});

// Mirror of the DcHud fade state machine as written in the source; the source-text checks below pin it to the real code.
test('HUD fade (HUD side): every exit path leaves opacity exactly 1; input opens only at Done (full) or fade end (quick)', () => {
  const fin = fnBody(HUD, 'private finishIntro(');
  assert.match(fin, /this\.introFade = -1;/);
  assert.match(fin, /this\.fadeThenFinish = false;/);
  assert.match(fin, /this\.viewModel\.hudOpacity = 1;/);
  const start = HUD.slice(HUD.indexOf('this.introActive = true;\n    this.introAge = 0;'));
  assert.match(start.slice(0, 250), /introFade = -1;\s+this\.fadeThenFinish = false;\s+this\.viewModel\.hudOpacity = 1;/);
  const menu = fnBody(HUD, 'private goToMenu(');
  assert.match(menu, /this\.introFade = -1;[\s\S]*this\.viewModel\.hudOpacity = 1;/);
  const tick = fnBody(HUD, 'private onTick(');
  assert.match(tick, /Math\.min\(1, this\.introFade \/ INTRO_HUD_FADE_S\)/);
  assert.ok(tick.indexOf('introFade >= 0') < tick.indexOf('if (this.introActive)'), 'fade ramps before the intro early-return');
  assert.match(tick, /fadeThenFinish && this\.introFade >= INTRO_HUD_FADE_S\) this\.finishIntro\(\)/);
  assert.match(tick, /intro timeout'\);\s+this\.abortIntro\(\);\s+this\.finishIntro\(\);/);
  // full path: fade handler never calls finishIntro and never sets fadeThenFinish, so input (introActive) stays blocked until Done
  const fade = fnBody(HUD, 'onIntroFade()');
  assert.doesNotMatch(fade, /finishIntro|fadeThenFinish = true/);
  assert.match(fade, /if \(!this\.introActive \|\| this\.introFade >= 0\) return;/);
  const done = fnBody(HUD, 'onIntroDone()');
  assert.match(done, /this\.introActive && this\.introFade < 0 && this\.customUi !== null && this\.match !== null/);
  assert.match(done, /this\.fadeThenFinish = true;[\s\S]*return;[\s\S]*this\.finishIntro\(\);/);
  // the input gate is introActive
  assert.match(HUD, /if \(match === null \|\| this\.introActive \|\|/);
  assert.match(HUD, /const BUILD_STAMP = '2026-12-07-intro-10';/);
});

test('dust: DUST_SCALE removed, puffs spawn with scale null', () => {
  assert.doesNotMatch(GC, /DUST_SCALE/);
  assert.match(GC, /rotation: null,\s+scale: null,/);
});
