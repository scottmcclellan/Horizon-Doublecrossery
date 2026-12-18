import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// 2026-12-07 (zoom-1): (A) card art narrowed to 402 so the 3D vat strip stays visible; (B) double-tap zoom through ten invisible zone Buttons.
// DcHud.ts imports the SDK so it cannot be loaded: tapZone / focusPose / aimCamera are extracted from the source text, type-stripped and run against a fake `this`.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const XAML = read('UI/DcHud.xaml');

const num = (name) => {
  const m = new RegExp(`^const ${name} = (-?[\\d.]+);`, 'm').exec(HUD);
  assert.ok(m, `constant ${name}`);
  return Number(m[1]);
};
const method = (sig) => {
  const i = HUD.indexOf(sig);
  assert.ok(i >= 0, `found ${sig}`);
  let d = 0, j = HUD.indexOf('{\n', i);
  const start = i;
  for (; j < HUD.length; j++) { if (HUD[j] === '{') d++; else if (HUD[j] === '}' && --d === 0) break; }
  return HUD.slice(start, j + 1).replace(/^\s*private /, '');
};
const C = {
  BOARD_X: num('BOARD_X'), BOARD_Y: num('BOARD_Y'), BOARD_W: num('BOARD_W'), BOARD_H: num('BOARD_H'),
  ZOOM_SCALE: num('ZOOM_SCALE'), DOUBLE_TAP_S: num('DOUBLE_TAP_S'),
  CARD_X_LEFT: num('CARD_X_LEFT'), CARD_X_RIGHT: num('CARD_X_RIGHT'), CARD_W: num('CARD_W'), CARD_H: num('CARD_H'),
  ROW0_Y: num('ROW0_Y'), ROW_PITCH: num('ROW_PITCH'),
};
const SRC = ['focusPose(px: number, py: number)', 'tapZone(n: number)', 'aimCamera(view: MatchView, humanSeat: Seat, zoomIn: boolean)'].map(method).join('\n');
const logs = [];
const Cls = new Function('C', 'logs', 'ZOOM_ENABLED', 'slotCell', 'spaceToSlot', 'landSwing', 'SNAP_DONE_AMP', `
  const {BOARD_X, BOARD_Y, BOARD_W, BOARD_H, ZOOM_SCALE, DOUBLE_TAP_S, CARD_X_LEFT, CARD_X_RIGHT, CARD_W, CARD_H, ROW0_Y, ROW_PITCH} = C;
  const console = {log: (m) => logs.push(m)};
  ${stripTypeScriptTypes(`class K {\n${SRC}\n}`)}
  return K;`);
// main (2026-12-18): aimCamera reads the landing swing; the harness has it idle (amp 0) unless a test raises it
const landSwing = { amp: 0 };
const SNAP_DONE_AMP = num('SNAP_DONE_AMP');
const OVERVIEW = { s: 1.2, x: 10, y: 20 };
const make = (enabled = true, cell = { left: true, row: 0 }) => {
  const K = Cls(C, logs, enabled, () => cell, () => 0, landSwing, SNAP_DONE_AMP);
  const o = new K();
  Object.assign(o, {
    tapClock: 0, lastZoneTap: -Infinity, manualZoom: null, zoomAuto: false, zoomLogged: false, introActive: false, match: {},
    overview: { ...OVERVIEW }, zoomTarget: { ...OVERVIEW }, viewModel: { hudOpacity: 1, showEnd: false },
  });
  return o;
};
const aim = (o, zoomIn) => o.aimCamera({ spaces: new Array(20).fill({ index: 0, pawns: [] }), players: [] }, 0, zoomIn);
// the old inline aimCamera formula (HEAD) for a card centre
const oldPose = (cx, cy) => {
  const s = C.ZOOM_SCALE, px = C.BOARD_X + cx, py = C.BOARD_Y + cy;
  const x = Math.min(C.BOARD_X * (1 - s), Math.max((C.BOARD_X + C.BOARD_W) * (1 - s), C.BOARD_X + C.BOARD_W / 2 - px * s));
  const y = Math.min(C.BOARD_Y * (1 - s), Math.max((C.BOARD_Y + C.BOARD_H) * (1 - s), C.BOARD_Y + C.BOARD_H / 2 - py * s));
  return { s, x, y };
};

// ---------------------------------------------------------------- A: card art

test('A: exactly 20 cardOpacity bindings; slots 0-9 Right, 10-19 Left, each Image Width 402 inside its 446-wide slot', () => {
  assert.equal([...XAML.matchAll(/Binding cardOpacity\}/g)].length, 20);
  for (let n = 0; n < 20; n++) {
    const a = XAML.indexOf(`<!-- Space ${n} -->`);
    // main board only: slot 19's block must stop before the siege picker, whose mini-map strips also bind s{N}Card
    const nextSpace = XAML.indexOf('<!-- Space ', a + 5);
    const b = nextSpace >= 0 ? nextSpace : XAML.indexOf('<!-- Siege picker', a);
    const blk = XAML.slice(a, b < 0 ? undefined : b);
    assert.match(blk, /^<!-- Space \d+ -->\s*<Grid Margin="[^"]*" Width="446" Height="102"/, `slot ${n} is 446 wide`);
    const imgs = [...blk.matchAll(/<Image [^>]*>/g)].map((m) => m[0]).filter((t) => t.includes(`s${n}Card`));
    assert.equal(imgs.length, 1, `slot ${n} has one card Image`);
    assert.equal(imgs[0], `<Image Width="402" HorizontalAlignment="${n < 10 ? 'Right' : 'Left'}" Source="{Binding s${n}Card}" Opacity="{Binding cardOpacity}" Stretch="UniformToFill"/>`);
  }
  // the vat strip (outer 44) is left clear: left column art spans 44..446, right column 0..402
  assert.equal(446 - 402, 44);
});

// ---------------------------------------------------------------- B: zones in XAML

const zones = [...XAML.matchAll(/<Button Style="\{StaticResource DcZone\}" Margin="(\d+),(\d+),0,0" Width="(\d+)" Height="(\d+)" HorizontalAlignment="Left" VerticalAlignment="Top"[^>]*Command="\{Binding events\.onZone(\d)\}"\/>/g)]
  .map((m) => ({ x: +m[1], y: +m[2], w: +m[3], h: +m[4], n: +m[5], at: m.index }));

test('zones: ten buttons, onZone0..9 once each, 2 columns x 5 rows, zone n = row * 2 + column', () => {
  assert.equal(zones.length, 10);
  assert.equal([...XAML.matchAll(/events\.onZone\d/g)].length, 10);
  zones.forEach((z, i) => {
    assert.equal(z.n, i, 'document order is zone order');
    assert.equal(z.x, (i % 2) * 540, `zone ${i} column`);
    assert.ok(z.y === (i >> 1 === 0 ? 0 : z.y), 'row 0 starts at y 0');
  });
  const ys = [0, 838, 1112, 1386, 1660];
  zones.forEach((z) => assert.equal(z.y, ys[z.n >> 1], `zone ${z.n} row y`));
});

test('zones: rectangles tile the 1080 x 2340 screen exactly (no gap, no overlap)', () => {
  const grid = new Uint8Array(1080 * 2340);
  for (const z of zones) {
    assert.ok(z.x >= 0 && z.y >= 0 && z.x + z.w <= 1080 && z.y + z.h <= 2340, `zone ${z.n} inside the screen`);
    for (let y = z.y; y < z.y + z.h; y++) for (let x = z.x; x < z.x + z.w; x++) grid[y * 1080 + x]++;
  }
  let bad = 0;
  for (let i = 0; i < grid.length; i++) if (grid[i] !== 1) bad++;
  assert.equal(bad, 0, 'every pixel covered exactly once');
  assert.equal(zones.reduce((t, z) => t + z.w * z.h, 0), 1080 * 2340);
});

test('zones: row bands are the five equal bands of the board rectangle, first extended to 0, last to 2340', () => {
  const band = C.BOARD_H / 5;
  assert.equal(band, 274);
  const ys = zones.filter((z) => z.n % 2 === 0).map((z) => [z.y, z.y + z.h]);
  const want = [0, 1, 2, 3, 4].map((r) => [r === 0 ? 0 : C.BOARD_Y + band * r, r === 4 ? 2340 : C.BOARD_Y + band * (r + 1)]);
  assert.deepEqual(ys, want);
  assert.equal(C.BOARD_Y + C.BOARD_H, 1934);
});

test('zones: zone centre used by tapZone is the centre of that zone\'s board band and column half (left col -> left half)', () => {
  const o = make();
  for (let n = 0; n < 10; n++) {
    const o2 = make();
    o2.tapZone(n);
    o2.tapClock = 0.1;
    o2.tapZone(n);
    const col = n % 2, row = n >> 1;
    const px = C.BOARD_X + C.BOARD_W * (col === 0 ? 0.25 : 0.75);
    const py = C.BOARD_Y + band(row);
    const want = o.focusPose(px, py);
    assert.deepEqual(o2.zoomTarget, want, `zone ${n}`);
    // the board point focused lies in the screen zone that was tapped
    const z = zones[n];
    assert.ok(px >= z.x && px < z.x + z.w, `zone ${n} focus x inside its own column`);
    assert.ok(py >= z.y && py < z.y + z.h, `zone ${n} focus y inside its own band`);
  }
  function band(r) { return (C.BOARD_H * (r + 0.5)) / 5; }
});

test('zones: first children of the root after </Grid.Resources>, DcZone template is a bare #01000000 Grid, nothing else before them', () => {
  const res = XAML.indexOf('</Grid.Resources>');
  assert.ok(res > 0);
  const firstBtn = XAML.indexOf('<Button', res);
  assert.equal(firstBtn, zones[0].at);
  const between = XAML.slice(res, zones[9].at + 1).replace(/<!--[\s\S]*?-->/g, '');
  assert.equal([...between.matchAll(/<(?!\/)(\w+)/g)].map((m) => m[1]).filter((t) => t !== 'Button').length, 0, 'only Buttons between </Grid.Resources> and the last zone');
  assert.match(XAML, /<Style x:Key="DcZone" TargetType="Button">[\s\S]*?<Grid Background="#01000000"\/>[\s\S]*?<\/Style>/);
  // every other Button in the file comes after the last zone, so each is above all zones in z-order
  for (const m of XAML.matchAll(/<Button /g)) if (!zones.some((z) => z.at === m.index)) assert.ok(m.index > zones[9].at, `button at ${m.index} is above the zones`);
  // the zoom layer (below existing buttons) is after the zones too, and is not hit-testable
  assert.ok(XAML.indexOf('<!-- TURN ZOOM') > zones[9].at);
});

test('zones: UiEvents onZone0..9 declared, exposed in events and subscribed through guard -> tapZone(n)', () => {
  for (let n = 0; n < 10; n++) {
    assert.match(HUD, new RegExp(`const onZone${n} = new UiEvent\\('DcHud-onZone${n}'\\);`));
    assert.match(HUD, new RegExp(`override readonly events = \\{[\\s\\S]*?\\bonZone${n},`));
    assert.match(HUD, new RegExp(`@subscribe\\(onZone${n}, \\{execution: ExecuteOn\\.Everywhere\\}\\)\\s+handleZone${n}\\(\\): void \\{\\s+(?:dcFeedback\\('\\w+'\\);\\s+)?this\\.guard\\(\\(\\) => this\\.tapZone\\(${n}\\)\\);`));
  }
  assert.match(HUD, /const BUILD_STAMP = '\d{4}-\d{2}-\d{2}-[a-z]+-\d+';/);
});

test('zones: tapZone never touches game state (no match/intent/render calls)', () => {
  const body = method('tapZone(n: number)');
  assert.doesNotMatch(body, /applyIntent|this\.render\(|this\.match\s*=(?!=)|this\.run\b|startMatch/);
});

// ---------------------------------------------------------------- B: focusPose

test('focusPose: identical to the old inline aimCamera formula for every card centre of both columns and all rows', () => {
  const o = make();
  for (const left of [true, false]) for (let row = 0; row < 10; row++) {
    const cx = (left ? C.CARD_X_LEFT : C.CARD_X_RIGHT) + C.CARD_W / 2;
    const cy = C.ROW0_Y + row * C.ROW_PITCH + C.CARD_H / 2;
    assert.deepEqual(o.focusPose(C.BOARD_X + cx, C.BOARD_Y + cy), oldPose(cx, cy), `left=${left} row=${row}`);
    const o2 = make(true, { left, row });
    aim(o2, true);
    assert.deepEqual(o2.zoomTarget, oldPose(cx, cy), `aimCamera left=${left} row=${row}`);
  }
});

test('focusPose: s = ZOOM_SCALE; clamped so the zoomed board never shows beyond its rectangle, for any focus point incl. far outside', () => {
  const o = make();
  const s = C.ZOOM_SCALE;
  for (const px of [-5000, 0, C.BOARD_X, 300, 540, 800, C.BOARD_X + C.BOARD_W, 9000]) for (const py of [-5000, 0, C.BOARD_Y, 900, 1249, 1600, C.BOARD_Y + C.BOARD_H, 9000]) {
    const p = o.focusPose(px, py);
    assert.equal(p.s, s);
    // board edges map to s*edge + t; they must stay outside (or on) the board rectangle
    assert.ok(s * C.BOARD_X + p.x <= C.BOARD_X + 1e-9 && s * (C.BOARD_X + C.BOARD_W) + p.x >= C.BOARD_X + C.BOARD_W - 1e-9, `x edges ${px},${py}`);
    assert.ok(s * C.BOARD_Y + p.y <= C.BOARD_Y + 1e-9 && s * (C.BOARD_Y + C.BOARD_H) + p.y >= C.BOARD_Y + C.BOARD_H - 1e-9, `y edges ${px},${py}`);
  }
  // board centre focus is the unclamped centred pose
  const c = o.focusPose(C.BOARD_X + C.BOARD_W / 2, C.BOARD_Y + C.BOARD_H / 2);
  assert.ok(Math.abs(c.x - (C.BOARD_X + C.BOARD_W / 2) * (1 - s)) < 1e-9);
});

// ---------------------------------------------------------------- B: double-tap state machine

const tap = (o, n, at) => { o.tapClock = at; o.tapZone(n); };

test('double tap: first tap ever (tapClock 0) only records; second within 0.35 s zooms in at that zone; logs the zone', () => {
  const o = make();
  logs.length = 0;
  tap(o, 0, 0);
  assert.equal(o.manualZoom, null);
  assert.deepEqual(o.zoomTarget, OVERVIEW);
  tap(o, 7, 0.2);
  assert.equal(o.zoomTarget.s, C.ZOOM_SCALE);
  assert.deepEqual(o.manualZoom.pose, o.zoomTarget);
  assert.deepEqual(logs, ['[DcHud] manual zoom in zone=7']);
});

test('double tap: gap exactly DOUBLE_TAP_S pairs, just over does not (the late tap becomes the new first tap)', () => {
  const o = make();
  tap(o, 2, 0);
  tap(o, 2, C.DOUBLE_TAP_S);
  assert.equal(o.zoomTarget.s, C.ZOOM_SCALE);
  const p = make();
  tap(p, 2, 1);
  tap(p, 2, 1 + C.DOUBLE_TAP_S + 1e-6);
  assert.equal(p.manualZoom, null);
  tap(p, 2, 1 + C.DOUBLE_TAP_S + 0.1);
  assert.equal(p.zoomTarget.s, C.ZOOM_SCALE, 'the late tap started a new pair');
});

test('double tap: stale first tap after a long pause never pairs; very large tapClock keeps millisecond resolution', () => {
  const o = make();
  tap(o, 3, 10);
  tap(o, 3, 5000);
  assert.equal(o.manualZoom, null);
  tap(o, 3, 5000.2);
  assert.notEqual(o.manualZoom, null);
  const big = 86400 * 30; // a month of ticks
  const p = make();
  tap(p, 1, big);
  tap(p, 1, big + 0.3);
  assert.notEqual(p.manualZoom, null);
  const q = make();
  tap(q, 1, big);
  tap(q, 1, big + 0.4);
  assert.equal(q.manualZoom, null);
});

test('double tap: the pair is consumed, so a triple tap zooms once and the third tap only starts a new pair; four taps toggle in then out', () => {
  const o = make();
  logs.length = 0;
  tap(o, 4, 0); tap(o, 4, 0.1); tap(o, 4, 0.2);
  assert.deepEqual(logs, ['[DcHud] manual zoom in zone=4'], 'third tap did not fire');
  tap(o, 4, 0.3);
  assert.deepEqual(logs, ['[DcHud] manual zoom in zone=4', '[DcHud] manual zoom out']);
  assert.deepEqual(o.zoomTarget, OVERVIEW);
  assert.equal(o.manualZoom.pose, null);
});

test('double tap: taps in different zones still pair; zoom in uses the SECOND tap zone', () => {
  const o = make();
  tap(o, 0, 0); tap(o, 9, 0.1);
  assert.deepEqual(o.zoomTarget, make().focusPose(C.BOARD_X + C.BOARD_W * 0.75, C.BOARD_Y + (C.BOARD_H * 4.5) / 5));
});

test('double tap: zooms out when the current target is zoomed in (automatic zoom included), recording the automatic value', () => {
  const o = make();
  aim(o, true);
  assert.ok(o.zoomTarget.s > OVERVIEW.s);
  tap(o, 5, 0); tap(o, 5, 0.1);
  assert.deepEqual(o.zoomTarget, OVERVIEW);
  assert.deepEqual(o.manualZoom, { pose: null, auto: true });
});

test('double tap: ignored (and not recorded) with zoom disabled, no match, intro active, HUD not fully opaque, or match-end panel', () => {
  const cases = [
    (o) => { Object.assign(o, make(false)); },
    (o) => { o.match = null; },
    (o) => { o.introActive = true; },
    (o) => { o.viewModel.hudOpacity = 0.99; },
    (o) => { o.viewModel.showEnd = true; },
  ];
  cases.forEach((c, i) => {
    const o = make();
    c(o);
    if (i === 0) { const z = make(false); tap(z, 1, 0); tap(z, 1, 0.1); assert.equal(z.manualZoom, null); assert.equal(z.lastZoneTap, -Infinity); return; }
    tap(o, 1, 0); tap(o, 1, 0.1);
    assert.equal(o.manualZoom, null, `case ${i}`);
    assert.equal(o.lastZoneTap, -Infinity, `case ${i} recorded nothing`);
  });
  // a tap while ignored does not pair with one right after the state clears
  const o = make();
  o.introActive = true;
  tap(o, 1, 0);
  o.introActive = false;
  tap(o, 1, 0.1);
  assert.equal(o.manualZoom, null, 'second tap is only a first tap');
});

// ---------------------------------------------------------------- B: override lifetime

test('override: holds while the automatic value is unchanged, clears the moment it flips (zoomed-in manual under auto false, then auto true)', () => {
  const o = make();
  aim(o, false);
  tap(o, 2, 0); tap(o, 2, 0.1); // manual zoom in while automatic = overview
  const held = { ...o.zoomTarget };
  assert.equal(o.manualZoom.auto, false);
  for (let i = 0; i < 5; i++) { aim(o, false); assert.deepEqual(o.zoomTarget, held, 'held across re-aims'); }
  aim(o, true); // human turn: automatic flips -> override cleared, automatic focus applies
  assert.equal(o.manualZoom, null);
  assert.deepEqual(o.zoomTarget, oldPose(C.CARD_X_LEFT + C.CARD_W / 2, C.ROW0_Y + C.CARD_H / 2));
});

test('override: manual zoom-out under automatic zoom-in holds until the automatic value flips off, and then stays automatic (overview)', () => {
  const o = make();
  aim(o, true);
  tap(o, 0, 0); tap(o, 0, 0.1);
  assert.deepEqual(o.zoomTarget, OVERVIEW);
  aim(o, true);
  assert.deepEqual(o.zoomTarget, OVERVIEW, 'still out while the automatic target would zoom in');
  aim(o, false);
  assert.equal(o.manualZoom, null);
  assert.deepEqual(o.zoomTarget, OVERVIEW);
  aim(o, true); // next human turn zooms in again automatically
  assert.ok(o.zoomTarget.s > OVERVIEW.s);
});

test('override: a stuck override (automatic never flips) is cleared by the next double tap, which toggles from the held pose', () => {
  const o = make();
  aim(o, false);
  tap(o, 6, 0); tap(o, 6, 0.1);
  for (let i = 0; i < 50; i++) aim(o, false);
  assert.ok(o.zoomTarget.s > OVERVIEW.s, 'still zoomed in');
  tap(o, 6, 5); tap(o, 6, 5.1); // next double tap: out
  assert.deepEqual(o.zoomTarget, OVERVIEW);
  for (let i = 0; i < 50; i++) aim(o, false);
  assert.deepEqual(o.zoomTarget, OVERVIEW);
});

test('landing swing: zooming out while the swing is still out keeps the close-up (snapHold) until it has snapped back', () => {
  const o = make();
  o.snapHold = false;
  aim(o, true);
  const closeUp = { ...o.zoomTarget };
  assert.ok(closeUp.s > OVERVIEW.s);
  landSwing.amp = SNAP_DONE_AMP * 2;
  try {
    aim(o, false);
    assert.equal(o.snapHold, true);
    assert.deepEqual(o.zoomTarget, closeUp, 'target held while the swing is out');
    landSwing.amp = SNAP_DONE_AMP / 2;
    aim(o, false);
    assert.equal(o.snapHold, false);
    assert.deepEqual(o.zoomTarget, OVERVIEW, 'zooms out once the swing has snapped back');
  } finally { landSwing.amp = 0; }
});

test('override: cleared at intro start (new board, play again, next board) and goToMenu; nowhere else sets it', () => {
  const intro = HUD.slice(HUD.indexOf('this.introActive = true;'), HUD.indexOf('this.introActive = true;') + 80);
  assert.match(intro, /this\.introActive = true;\s+this\.manualZoom = null;/);
  assert.match(method('goToMenu(): void'), /this\.manualZoom = null;/);
  // startMatch (every new board path: play again, runContinue, tutorial, menu start) is what reaches the intro start
  const sm = method('startMatch(players: number');
  assert.ok(HUD.indexOf('this.introActive = true;') > HUD.indexOf('private startMatch('));
  assert.ok(HUD.indexOf('this.introActive = true;') < HUD.indexOf('private startMatch(') + sm.length, 'intro start is inside startMatch');
  const writers = [...HUD.matchAll(/this\.manualZoom = (?!null)/g)].length + [...HUD.matchAll(/manualZoom = \{/g)].length;
  assert.equal([...HUD.matchAll(/this\.manualZoom = \{/g)].length, 2, 'set only in tapZone (in and out)');
  assert.ok(writers >= 2);
});

test('override: while an override is set aimCamera never logs the automatic zoom and keeps zoomAuto current', () => {
  const o = make();
  aim(o, true);
  tap(o, 0, 0); tap(o, 0, 0.1);
  logs.length = 0;
  aim(o, true);
  assert.equal(o.zoomAuto, true);
  assert.deepEqual(logs, []);
});

test('cardOpacity: a manual zoom target is exactly ZOOM_SCALE (opacity 0) or the overview scale (opacity 1) so easeCamera reaches 0/1', () => {
  const o = make();
  tap(o, 3, 0); tap(o, 3, 0.1);
  assert.equal(o.zoomTarget.s, C.ZOOM_SCALE);
  tap(o, 3, 1); tap(o, 3, 1.1);
  assert.equal(o.zoomTarget.s, o.overview.s);
  const ease = method('easeCamera(dt: number)');
  assert.match(ease, /const zp = Math\.max\(0, Math\.min\(1, \(s - OVERVIEW_S\) \/ \(ZOOM_SCALE - OVERVIEW_S\)\)\);/);
});

test('tapClock advances once per tick by deltaTime and nowhere else', () => {
  assert.equal([...HUD.matchAll(/this\.tapClock \+= ev\.deltaTime;/g)].length, 1);
  assert.equal([...HUD.matchAll(/this\.tapClock \+= /g)].length, 1, 'the one increment (the declaration is a field initialiser)');
  assert.ok(HUD.indexOf('this.tapClock += ev.deltaTime;') < HUD.indexOf('this.easeCamera(ev.deltaTime)'));
});
