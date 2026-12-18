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
// The slice also holds a LocalEvent declaration (Dc-MenuBgReady); stub the SDK class and the payload class it references.
const T = new Function('LocalEvent', 'DcMenuEmptyPayload', stripTypeScriptTypes(MENU.slice(a, b).replace(/^export /gm, '')) + `\nreturn {${names.join(',')}};`)(class LocalEvent { constructor(name, payload) { this.name = name; this.payload = payload; } }, class DcMenuEmptyPayload {});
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
  // 2026-12-07 (intro-11): raised 12 -> 13 for the delayed HUD fade (input opens up to INTRO_HUD_FADE_DELAY_S after the camera lands)
  assert.equal(hudTimeout, 13);
  assert.ok(T.introTotalS(true) + T.INTRO_HUD_FADE_DELAY_S < hudTimeout);
  assert.ok(T.INTRO_MAX_S + T.SETTLE_S + T.INTRO_HUD_FADE_DELAY_S < hudTimeout, 'max-time snap, settle, delayed fade all end before the timeout');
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
  // 2026-12-09 (Studio): runContinue no longer sets the quick intro; every board of a run plays the full intro, so nothing sets it true.
  assert.match(HUD, /this\.quickIntroNext = false; \/\/ every board of a run plays the full falling-tile intro[^\n]*\n\s*this\.startMatch\(setup\.players, variant\);/);
  assert.equal((HUD.match(/quickIntroNext = true/g) ?? []).length, 0);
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
// 2026-12-09 (Studio): the thud sound moved to DcFeedback.ts (dcFeedback('introTileLanded')); only VfxComponent is still imported here.
const SDK_NAMES = ['VfxComponent'];

test('intro-fx: the SDK names are imported from meta/worlds; no module-level SoundAsset or dust TemplateAsset', () => {
  // every value import from meta/worlds (the touch-input events are a second, separate import line)
  const imp = [...GC.matchAll(/^import \{([^}]*)\} from 'meta\/worlds';/gm)].map((m) => m[1] + ',').join('\n');
  assert.ok(imp.length > 0, 'meta/worlds import found');
  for (const n of SDK_NAMES) assert.match(imp, new RegExp(`\\b${n},`), n);
  assert.ok(!/^(?:const|let|var) .*new SoundAsset\(/m.test(GC), 'no module-level SoundAsset');
  assert.ok(!/^(?:const|let|var) \w*DUST\w* = new TemplateAsset/m.test(GC), 'no module-level dust template');
  // the game component no longer builds a SoundAsset or uses AudioService: the thud goes through dcFeedback
  assert.ok(!/SoundAsset|AudioService|AudioEmitterType/.test(GC), 'no direct audio in the game component');
  assert.ok(body(GC, 'private introTileLandedHook(', '\n  }\n').includes("dcFeedback('introTileLanded', {position: worldPos, sound: false})"));
  assert.ok(body(GC, 'private introThudSound(', '\n  }\n').includes("dcFeedback('introTileLanded', {position: worldPos, haptic: false})"));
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
  // 2026-12-09 (Studio): the thud sound is now the literal asset in DcFeedback.ts; only the dust template is built here.
  assert.match(read('scripts/DcFeedback.ts'), /case 'introTileLanded':\s+s = new SoundAsset\('trashbyrdsteam\/stone-thud_ogg_75e89752@stone-thud\.ogg'\);/);
  assert.match(GC, /new TemplateAsset\('@Templates\/Intro\/DustPuff\.hstf'\)/);
  for (const [dir, f] of [['Templates/Intro', 'DustPuff.hstf']]) {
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
  assert.ok(t1.includes('dcFeedback(') && !t1.includes('playDust'));
  assert.ok(t2.includes('this.playDust(') && !t2.includes('dcFeedback('));
  assert.equal((h.match(/this\.logFxFailure\(error\)/g) ?? []).length, 2);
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
  intro = null; dust = []; dustNext = 0; fxFailLogged = false; quickLandings = 0;
${methods}
}`;
  const logs = [], thuds = [], plays = [];
  class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
  // 2026-12-09: the thud goes through dcFeedback('introTileLanded', opts); record each call (the hook passes sound: false, the haptic at contact)
  const dcFeedback = (name, opts) => { if (failAudio) throw new Error('bad sound'); thuds.push({ name, ...opts }); };
  const TransformComponent = 'tf', VfxComponent = 'vfx';
  const console = { log: (m) => logs.push(m) };
  const Fx = new Function('Vec3', 'dcFeedback', 'TransformComponent', 'VfxComponent', 'console', stripTypeScriptTypes(src) + '\nreturn Fx;')(Vec3, dcFeedback, TransformComponent, VfxComponent, console);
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
  assert.equal(thuds[0].name, 'introTileLanded');
  assert.equal(thuds[0].sound, false);
  assert.equal(thuds[0].position.x, 2);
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

test('intro-fx: a throwing feedback call still plays dust on every landing and logs exactly once', () => {
  const { fx, logs, thuds, plays, Vec3 } = makeFx({ failAudio: true });
  fx.intro = { full: true };
  for (let i = 0; i < 20; i++) fx.introTileLandedHook(i, new Vec3(0, 0, 0));
  assert.equal(plays.length, 40);
  assert.equal(thuds.length, 0);
  assert.deepEqual(logs, ['[DcTiles] intro fx failed bad sound']);
  assert.equal(fx.fxFailLogged, true);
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
  assert.equal([...CAM.matchAll(/^const liveZoom = \{s: 1, tx: 0, ty: 0, tilt: 0\};/gm)].length, 1);
  assert.doesNotMatch(CAM, /this\.zoom(S|Tx|Ty)\b/, 'no per-instance zoom left');
  assert.deepEqual([...CAM.matchAll(/^\s*liveZoom\.(s|tx|ty|tilt) = /gm)].map((m) => m[1]), ['s', 'tx', 'ty', 'tilt']);
  const writeAt = CAM.indexOf('liveZoom.s = payload.scale');
  assert.ok(writeAt > CAM.indexOf('onZoom(payload'), 'only written inside onZoom');
  const call = 'zoomedCameraFor(aspect, liveZoom.s, liveZoom.tx, liveZoom.ty, liveZoom.tilt)';
  // main (2026-12-18) removed ZOOM_TILT_DEG: the tilt ease runs toward the intro camera (CLOSEUP_PITCH = intro angle + 5 deg, CLOSEUP_DIST = intro distance * CLOSEUP_PULLBACK)
  assert.doesNotMatch(CAM, /ZOOM_TILT_DEG/, 'ZOOM_TILT_DEG is gone');
  assert.match(CAM, /^const CLOSEUP_EXTRA_PITCH_DEG = 5;/m);
  assert.match(CAM, /^const CLOSEUP_PULLBACK = 1\.2;/m);
  assert.match(CAM, /^const CLOSEUP_PITCH = Math\.atan2\(CLOSEUP_CAM_HEIGHT_M, CLOSEUP_CAM_BACK_M\) \+ \(CLOSEUP_EXTRA_PITCH_DEG \* Math\.PI\) \/ 180;/m);
  assert.match(CAM, /^const CLOSEUP_DIST = Math\.hypot\(CLOSEUP_CAM_HEIGHT_M, CLOSEUP_CAM_BACK_M\) \* CLOSEUP_PULLBACK;/m);
  assert.match(CAM, /function zoomedCameraFor\([^)]*, tilt: number = 0\)/, 'tilt parameter defaults to 0');
  const pose = fnBody(CAM, 'export function gameplayCameraPose');
  const apply = fnBody(CAM, 'private apply(');
  assert.ok(pose.includes(call) && apply.includes(call));
  // identical output while the landing swing is idle: pose uses z.cam, apply() passes z.cam through withLandSwing, which returns it unchanged at amp 0; target [x, 0, z] in both
  assert.match(pose, /pos: z\.cam, target: \[z\.target\[0\]!, 0, z\.target\[2\]!\]/);
  assert.match(apply, /new Vec3\(tgt\[0\], 0, tgt\[2\]\)/);
  assert.match(apply, /const sc = withLandSwing\(z\.cam, \[tgt\[0\]!, 0, tgt\[2\]!\]\);/);
  assert.match(apply, /new Vec3\(sc\[0\]!, sc\[1\]!, sc\[2\]!\)/);
  assert.match(fnBody(CAM, 'function withLandSwing'), /if \(a <= 0\) return cam;/);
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
  assert.equal([...XAML.matchAll(/Opacity=/g)].length, 182, '28 before the 2026-12-18 Studio merge: one hudOpacity, 20 cardOpacity (cards-1), 2 dice shades dShade0/dShade1 (2026-12-09 Studio), 4 PlateDown Opacity="0" starts (art-2), 1 rollPulseOpacity (Roll button pulse outline); plus 62 bound opacities from Studio: 1 boardLayerOpacity, 20 tileNameOpacity, 40 pieceOpacity, 1 placardOpacity; plus 80 pawnOp0..3 (20 board pawn Grids per color) from the 2026-12-17 player pawns; plus 12 ach0Fade..ach11Fade (unearned achievement rows)');
  for (const [name, count] of [['boardLayerOpacity', 1], ['tileNameOpacity', 20], ['pieceOpacity', 40], ['placardOpacity', 1], ['pawnOp0', 20], ['pawnOp1', 20], ['pawnOp2', 20], ['pawnOp3', 20]]) assert.equal([...XAML.matchAll(new RegExp(`Opacity="\\{Binding ${name}\\}"`, 'g'))].length, count, `${name} bound ${count} times`);
  assert.equal([...XAML.matchAll(/Opacity="\{Binding rollPulseOpacity\}"/g)].length, 1, 'rollPulseOpacity bound exactly once');
  assert.match(XAML, /<Grid x:Name="DcHudRoot" Opacity="\{Binding hudOpacity\}"/);
  assert.equal([...XAML.matchAll(/hudOpacity/g)].length, 1);
  assert.doesNotMatch(XAML, /FontWeight|Storyboard|DataTrigger|(?<!b:)EventTrigger|Converter=\{StaticResource (?!BoolToVis)/);
  assert.equal([...XAML.matchAll(/<b:EventTrigger /g)].length, 2, 'only the 2 behaviors ValueChanged triggers (menu Music/Sound sliders); the animation EventTrigger stays forbidden');
  assert.equal([...XAML.matchAll(/<Trigger /g)].length, 7, 'only IsPressed style triggers: 3 pre-existing + 4 DcPlate* styles');
  assert.equal([...XAML.matchAll(/<Trigger Property="IsPressed"/g)].length, 7, 'every trigger is an IsPressed one');
  assert.equal([...XAML.matchAll(/TargetName="PlateUp" Property="Opacity" Value="0"/g)].length, 4, 'plate swap setters are static, not bound');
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
test('HUD reveal (HUD side, hard cut): every exit path leaves opacity exactly 1; input opens only at Done (full) or fade end (quick)', () => {
  const fin = fnBody(HUD, 'private finishIntro(');
  assert.match(fin, /this\.introFade = -1;\s+this\.introDelay = -1;/);
  assert.match(fin, /this\.fadeThenFinish = false;/);
  assert.match(fin, /this\.viewModel\.hudOpacity = 1;/);
  const start = HUD.slice(HUD.indexOf('this.introActive = true;\n    this.manualZoom = null;\n    this.introAge = 0;'));
  assert.match(start.slice(0, 250), /introFade = -1;\s+this\.introDelay = -1;\s+this\.fadeThenFinish = false;\s+this\.viewModel\.hudOpacity = 1;/);
  const menu = fnBody(HUD, 'private goToMenu(');
  assert.match(menu, /this\.introFade = -1;\s+this\.introDelay = -1;[\s\S]*this\.viewModel\.hudOpacity = 1;/);
  const tick = fnBody(HUD, 'private onTick(');
  assert.doesNotMatch(HUD, /introFade \/ INTRO_HUD_FADE_S/, 'the opacity ramp expression is gone');
  assert.doesNotMatch(tick, /hudOpacity = Math/, 'onTick no longer ramps the opacity');
  assert.equal([...HUD.matchAll(/this\.viewModel\.hudOpacity = 1; \/\/ the HUD appears in one frame, no fade/g)].length, 2, 'hudOpacity = 1 set at both reveal sites');
  assert.ok(tick.indexOf('introDelay >= 0') < tick.indexOf('introFade >= 0'), 'delay branch before the ramp branch');
  assert.ok(tick.indexOf('introFade >= 0') < tick.indexOf('if (this.introActive)'), 'fade ramps before the intro early-return');
  assert.match(tick, /fadeThenFinish && this\.introFade >= INTRO_HUD_FADE_S\) this\.finishIntro\(\)/);
  assert.match(tick, /intro timeout'\);\s+this\.abortIntro\(\);\s+this\.finishIntro\(\);/);
  // full path: fade handler never calls finishIntro and never sets fadeThenFinish, so input (introActive) stays blocked until Done
  const fade = fnBody(HUD, 'onIntroFade()');
  assert.doesNotMatch(fade, /finishIntro|fadeThenFinish = true/);
  assert.match(fade, /if \(!this\.introActive \|\| this\.introFade >= 0 \|\| this\.introDelay >= 0\) return;/);
  assert.doesNotMatch(fade, /isVisible = true/, 'HUD stays hidden through the delay');
  const done = fnBody(HUD, 'onIntroDone()');
  assert.match(done, /this\.introActive && \(this\.introDelay >= 0 \|\| \(this\.introFade >= 0 && this\.introFade < INTRO_HUD_FADE_S\)\)/);
  assert.match(done, /this\.introActive && this\.introFade < 0 && this\.customUi !== null && this\.match !== null/);
  assert.match(done, /this\.fadeThenFinish = true;[\s\S]*return;[\s\S]*this\.fadeThenFinish = true;[\s\S]*return;[\s\S]*this\.finishIntro\(\);/);
  // the input gate is introActive
  assert.match(HUD, /if \(match === null \|\| this\.introActive \|\|/);
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
});

test('dust: DUST_SCALE removed, puffs spawn with scale null', () => {
  assert.doesNotMatch(GC, /DUST_SCALE/);
  assert.match(GC, /rotation: null,\s+scale: null,/);
});

// 2026-12-07 (intro-11): the full-intro HUD fade starts INTRO_HUD_FADE_DELAY_S after DcIntroFadeEvent (0.1 s after the camera lands).
test('HUD fade delay: constant, import, timeline relative to the camera landing', () => {
  assert.equal(T.INTRO_HUD_FADE_DELAY_S, 0.5);
  assert.match(MENU, /export const INTRO_HUD_FADE_DELAY_S = 0\.5;/);
  assert.match(HUD, /INTRO_HUD_FADE_S, INTRO_HUD_FADE_DELAY_S, /);
  // Fade event is sent SETTLE_S - INTRO_HUD_FADE_S into the settle, i.e. INTRO_HUD_FADE_S before landing
  const fadeStart = T.INTRO_HUD_FADE_DELAY_S - T.INTRO_HUD_FADE_S; // relative to landing
  near(fadeStart, 0.1);
  near(fadeStart + T.INTRO_HUD_FADE_S, 0.5);
  assert.ok(fadeStart > 0, 'fade starts after the landing, so Done (at landing) always finds the delay running');
  // the tick starts the ramp at exactly the delay constant and hides nothing early
  const tick = fnBody(HUD, 'private onTick(');
  assert.match(tick, /this\.introDelay >= INTRO_HUD_FADE_DELAY_S && this\.customUi !== null/);
  assert.match(tick, /this\.introDelay = -1;\s+this\.introFade = 0;\s+this\.viewModel\.hudOpacity = 0;\s+this\.customUi\.isVisible = true;/);
  assert.match(HUD, /private introDelay: number = -1;/);
  // startMatch and goToMenu both reset the delay (finishIntro is covered in the state-machine test)
  assert.equal([...HUD.matchAll(/this\.introDelay = -1;/g)].length, 4, 'finishIntro, startMatch, goToMenu, onTick start-of-fade');
});

// Hand transcription of onIntroFade / onIntroDone / onTick / finishIntro; the source-text checks above pin it to the real code.
function hudSim() {
  const FADE = 0.4, DELAY = 0.5, TIMEOUT = 13;
  const h = { introActive: true, introAge: 0, introFade: -1, introDelay: -1, fadeThenFinish: false, opacity: 1, visible: false, finishes: 0, log: [] };
  h.finish = () => {
    if (!h.introActive) return;
    h.finishes++; h.introActive = false; h.introFade = -1; h.introDelay = -1; h.fadeThenFinish = false; h.opacity = 1; h.visible = true;
  };
  h.onFade = () => { if (!h.introActive || h.introFade >= 0 || h.introDelay >= 0) return; h.opacity = 0; h.introDelay = 0; };
  h.onDone = () => {
    if (h.introActive && (h.introDelay >= 0 || (h.introFade >= 0 && h.introFade < FADE))) { h.fadeThenFinish = true; return; }
    if (h.introActive && h.introFade < 0) { h.fadeThenFinish = true; h.opacity = 0; h.introFade = 0; h.visible = true; return; }
    h.finish();
  };
  h.tick = (dt) => {
    if (h.introDelay >= 0) {
      h.introDelay += dt;
      if (h.introDelay >= DELAY) { h.introDelay = -1; h.introFade = 0; h.opacity = 0; h.visible = true; }
    } else if (h.introFade >= 0) {
      h.introFade += dt;
      h.opacity = Math.max(0, Math.min(1, h.introFade / FADE));
      if (h.fadeThenFinish && h.introFade >= FADE) h.finish();
    }
    if (h.introActive) { h.introAge += dt; if (h.introAge >= TIMEOUT) h.finish(); }
    h.log.push([h.visible, h.opacity]);
  };
  return h;
}
const run = (h, secs, dt = 1 / 60) => { for (let t = 0; t < secs - 1e-9; t += dt) h.tick(dt); };

test('HUD fade delay (state machine): full intro timeline, Done during the delay, input opens at fade end', () => {
  const h = hudSim();
  run(h, 5); // intro body
  h.onFade(); // landing - 0.4
  run(h, 0.4); h.onDone(); // landing
  assert.ok(h.introActive && h.fadeThenFinish && !h.visible && h.opacity === 0, 'at landing: hidden, input blocked, Done remembered');
  run(h, 0.1 - 1 / 120);
  assert.ok(!h.visible, 'still hidden just before landing + 0.1');
  run(h, 0.1);
  assert.ok(h.visible && h.opacity < 1 && h.introActive, 'fading');
  run(h, 0.5);
  assert.equal(h.finishes, 1);
  assert.ok(!h.introActive && h.visible && h.opacity === 1);
  // never visible with opacity > 0 before the ramp, and never visible while opacity is still the pre-delay value
  for (const [vis, op] of h.log) assert.ok(!vis || op <= 1);
  const firstVisible = h.log.findIndex(([v]) => v);
  assert.ok(h.log[firstVisible][1] < 0.1, 'first visible frame is at (nearly) opacity 0: no flash');
  assert.ok(h.log.slice(0, firstVisible).every(([, o]) => o === 1 || o === 0), 'hidden frames only');
});

test('HUD fade delay (state machine): Done after the fade, Done before the fade event, no fade event, timeout during the delay', () => {
  // Done late (after the ramp ended): finishes straight away, once
  let h = hudSim(); run(h, 1); h.onFade(); run(h, 1.2); assert.ok(h.introActive && h.opacity === 1 && h.visible); h.onDone();
  assert.ok(!h.introActive && h.finishes === 1); h.onDone(); assert.equal(h.finishes, 1, 'double Done does not double finish');
  // Done mid-ramp: finish exactly when the ramp ends
  h = hudSim(); run(h, 1); h.onFade(); run(h, 0.7); assert.ok(h.introFade > 0 && h.introFade < 0.4); h.onDone(); assert.ok(h.introActive);
  run(h, 0.3); assert.equal(h.finishes, 1); assert.equal(h.opacity, 1);
  // Done before any fade event: quick path, fade then input
  h = hudSim(); run(h, 1); h.onDone(); assert.ok(h.introActive && h.visible && h.opacity === 0); h.onFade(); assert.equal(h.introDelay, -1, 'late fade event ignored');
  run(h, 0.45); assert.ok(!h.introActive && h.opacity === 1);
  // fade event never arrives and Done never arrives: the timeout opens everything
  h = hudSim(); run(h, 13.1); assert.ok(!h.introActive && h.visible && h.opacity === 1 && h.finishes === 1);
  // timeout lands inside the delay
  h = hudSim(); run(h, 12.8); h.onFade(); run(h, 0.5); assert.ok(!h.introActive && h.visible && h.opacity === 1 && h.introDelay === -1 && h.introFade === -1 && !h.fadeThenFinish);
  run(h, 1); assert.equal(h.finishes, 1);
  // second fade event during the delay does not restart it
  h = hudSim(); h.onFade(); run(h, 0.3); h.onFade(); run(h, 0.25); assert.ok(h.visible, 'delay not restarted');
});

// 2026-12-07 (cards-1): 2D card art always bound; cardOpacity follows the zoom progress.
function lift(re, what) { const m = HUD.match(re); assert.ok(m, what); return m; }
const ZOOM_SCALE = Number(lift(/^const ZOOM_SCALE = ([\d.]+);/m, 'ZOOM_SCALE')[1]);
const geo = Object.fromEntries(['BOARD_W', 'BOARD_H', 'CARD_X_LEFT', 'CARD_X_RIGHT', 'CARD_W', 'CARD_H', 'ROW0_Y', 'ROW_PITCH', 'OVERVIEW_PAD', 'SLOT_ROWS']
  .map((n) => [n, Number(lift(new RegExp(`^const ${n} = (\\d+);`, 'm'), n)[1])]));
const WAIT_STRIP_BOTTOM = Number(lift(/^const WAIT_STRIP_BOTTOM = (\d+) \+ (\d+);/m, 'strip').slice(1).reduce((p, c) => p + Number(c), 0));
const overviewS = (len) => {
  const rows = Math.max(1, Math.min(geo.SLOT_ROWS, Math.floor(len / 2)));
  const waitBelow = WAIT_STRIP_BOTTOM - (geo.ROW0_Y + (geo.SLOT_ROWS - 1) * geo.ROW_PITCH + geo.CARD_H);
  const w = geo.CARD_X_RIGHT + geo.CARD_W - geo.CARD_X_LEFT;
  const hgt = (rows - 1) * geo.ROW_PITCH + geo.CARD_H + waitBelow;
  return Math.min((geo.BOARD_W - 2 * geo.OVERVIEW_PAD) / w, (geo.BOARD_H - 2 * geo.OVERVIEW_PAD) / hgt);
};
const OVERVIEW_S = overviewS(geo.SLOT_ROWS * 2);
// run the real two lines from easeCamera against a vm
const cardSrc = HUD.slice(HUD.indexOf('const zp = Math.max'), HUD.indexOf('vm.cardOpacity = card;') + 'vm.cardOpacity = card;'.length);
const cardStep = new Function('s', 'vm', 'OVERVIEW_S', 'ZOOM_SCALE', cardSrc.replace(/^(\s*)if \(card !== vm\.cardOpacity.*$/m, (l) => l));

test('cardOpacity: mapping is exactly 1 at the overview, exactly 0 zoomed in, monotonic, clamped outside', () => {
  assert.ok(ZOOM_SCALE > OVERVIEW_S, 'no division by zero, zoom is larger than overview');
  const at = (s) => { const vm = { cardOpacity: -5 }; cardStep(s, vm, OVERVIEW_S, ZOOM_SCALE); return vm.cardOpacity; };
  assert.equal(at(OVERVIEW_S), 1);
  assert.equal(at(ZOOM_SCALE), 0);
  assert.equal(at(OVERVIEW_S - 0.3), 1);
  assert.equal(at(ZOOM_SCALE + 0.5), 0);
  let prev = 1;
  for (let i = 0; i <= 1000; i++) {
    const s = OVERVIEW_S + ((ZOOM_SCALE - OVERVIEW_S) * i) / 1000;
    const vm = { cardOpacity: prev }; cardStep(s, vm, OVERVIEW_S, ZOOM_SCALE);
    assert.ok(vm.cardOpacity <= prev + 1e-12 && vm.cardOpacity >= 0 && vm.cardOpacity <= 1, `monotonic at ${i}`);
    prev = vm.cardOpacity;
  }
  near(at((OVERVIEW_S + ZOOM_SCALE) / 2), 0.5, 1e-9);
});

test('cardOpacity: write-on-change gate never strands the value short of exactly 1 or 0', () => {
  const vm = { cardOpacity: 1 };
  const steps = 90; // an ease with many tiny final steps
  for (let i = 0; i <= steps; i++) { const k = i / steps; cardStep(OVERVIEW_S + (ZOOM_SCALE - OVERVIEW_S) * k * k * (3 - 2 * k), vm, OVERVIEW_S, ZOOM_SCALE); }
  assert.equal(vm.cardOpacity, 0);
  for (let i = 0; i <= steps; i++) { const k = 1 - i / steps; cardStep(OVERVIEW_S + (ZOOM_SCALE - OVERVIEW_S) * k * k * (3 - 2 * k), vm, OVERVIEW_S, ZOOM_SCALE); }
  assert.equal(vm.cardOpacity, 1);
  // a sub-0.01 step is skipped, but the exact end value always lands
  const v2 = { cardOpacity: 1 };
  cardStep(OVERVIEW_S + 1e-4, v2, OVERVIEW_S, ZOOM_SCALE); assert.equal(v2.cardOpacity, 1);
});

test('cardOpacity: overview scale is the same for every board length (width-limited), so the rest pose is exactly opaque', () => {
  for (let len = 2; len <= 20; len += 2) assert.equal(overviewS(len), OVERVIEW_S, `boardLen ${len}`);
});

test('cardOpacity: easeCamera writes it every tick from the eased s (no early return before the write); view model default 1', () => {
  assert.match(HUD, /public cardOpacity: number = 1;/);
  const ease = fnBody(HUD, 'private easeCamera(');
  assert.doesNotMatch(ease.slice(0, ease.indexOf('vm.cardOpacity = card')), /\breturn\b/, 'no return before the cardOpacity write');
  assert.ok(ease.indexOf('if (s !== vm.zoomS) vm.zoomS = s;') < ease.indexOf('const zp = '), 'computed after zoomS');
  assert.equal([...HUD.matchAll(/vm\.zoomS = /g)].length + [...HUD.matchAll(/viewModel\.zoomS = /g)].length, 1, 'zoomS has a single writer (easeCamera)');
  assert.equal([...HUD.matchAll(/\bcardOpacity = /g)].length, 1, 'only the easeCamera write (field default is a declaration; placardOpacity is a different field)');
  const tick = fnBody(HUD, 'private onTick(');
  assert.ok(tick.indexOf('this.easeCamera(') < tick.indexOf('if (this.introActive)'), 'eases (and updates cardOpacity) even while the intro holds the match');
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
});

test('cards: all 20 s{N}Card are always the card texture (no 3D-mode null) and the XAML binds cardOpacity on exactly those Images', () => {
  assert.doesNotMatch(HUD, /Card = SHOW_3D_TILES \? null/);
  for (let n = 0; n < 20; n++) assert.equal([...HUD.matchAll(new RegExp(`vm\\.s${n}Card = cardTexture\\(sp\\.cardKey\\);`, 'g'))].length, 1, `s${n}Card`);
  assert.doesNotMatch(HUD, /s\d+Card = null/, 'no card nulling anywhere else');
  assert.equal([...XAML.matchAll(/\bcardOpacity/g)].length, 20);
  for (let n = 0; n < 20; n++) assert.equal([...XAML.matchAll(new RegExp(`<Image Width="402" HorizontalAlignment="${n < 10 ? 'Right' : 'Left'}" Source="\\{Binding s${n}Card\\}" Opacity="\\{Binding cardOpacity\\}" Stretch="UniformToFill"/>`, 'g'))].length, 1, `Image s${n}Card`);
  assert.equal([...XAML.matchAll(/Opacity="\{Binding hudOpacity\}"/g)].length, 1);
  assert.doesNotMatch(XAML, /FontWeight|Storyboard|DataTrigger|(?<!b:)EventTrigger/);
  // the dark card backing is the only 3D-mode switch and it is keyed on a flag, not on the card being null
  assert.match(HUD, /public flatBoardShow: boolean = !SHOW_3D_TILES;/);
  assert.doesNotMatch(HUD, /sd+Card (===|!==) null/);
});
