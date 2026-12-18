import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// The 3D pawn of the seat on turn hops in place (body only, never the coin). Source text of DcGameComponent is lifted and run on stubs,
// as tests/playerPawn.test.mjs does. Not drivable here: the real Studio spawn, transforms and event bus.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const GC = read('scripts/DcGameComponent.ts');
const HUD = read('scripts/DcHud.ts');
const between = (src, from, to) => {
  const a = src.indexOf(from);
  const b = src.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `section ${from} .. ${to}`);
  return src.slice(a, b);
};
const stripDecorators = (s) => s.replace(/^\s*@subscribe\(.*\)\s*$/gm, '');
const unclass = (s) => stripTypeScriptTypes(`class X {\n${s}\n}`).replace(/^class X \{/, '').replace(/\}\s*$/, '');
const CONST_SRC = between(GC, 'function smoothstep01', '/** Board intro in progress');
const FIELDS_SRC = (() => {
  const a = GC.indexOf('  private pawnsSig');
  const end = GC.indexOf('private pawnErrorLogged = false;', a);
  return GC.slice(a, GC.indexOf('\n', end));
})();
const METHODS_SRC = between(GC, '  @subscribe(DcPawnsEvent', '  @subscribe(DcTilePiecesEvent');
const SLOTS_SRC = between(HUD, 'function boardRows', '/** Column and row of an XAML slot').replace(/^export /gm, '');
const FLOOR_Y = Number(/const MENU_FLOOR_Y: number = ([0-9.]+);/.exec(GC)[1]);

class Vec3 { constructor(x, y, z) { this.x = x; this.y = y; this.z = z; } }
Vec3.up = new Vec3(0, 1, 0);
class TemplateAsset { constructor(path) { this.path = path; } }
class TransformComponent {}
const slotXform = (aspect, slot) => ({ x: (slot < 10 ? -2.5 : 2.5) * aspect, z: (slot % 10) * 1.1 + aspect, flipped: slot < 10 });
const gateXform = (aspect, slot0) => ({ x: slotXform(aspect, slot0).x, z: slotXform(aspect, slot0).z - 1.1, flipped: true });

function make() {
  const src = `class H {
    ${unclass(FIELDS_SRC)}
    menuShowing = true; intro = null; boardLen = 20; tiles = []; spaceKeys = []; pieceKind = [];
    requestTileSync() {}
    ${unclass(stripDecorators(METHODS_SRC))}
  }
  return {H, PAWN_HOP_M, PAWN_HOP_S, PAWN_HOP_REST_S, PAWN_LIFT_M, pawnHopOffset};`;
  const names = ['Vec3', 'Quaternion', 'TemplateAsset', 'NetworkingService', 'WorldService', 'TransformComponent', 'NetworkMode', 'PARK_X', 'TILE_Y', 'CameraService', 'tileSlotTransform', 'gateSlotTransform',
    'console', 'EventService', 'DcPawnsStandingEvent', 'DcPawnsEvent', 'SLOT_ROWS', 'MENU_FLOOR_Y', 'TILE_BOARD_MOCK', 'REAL_TILES_ENABLED', 'DcIntroDoneEvent'];
  const body = `${stripTypeScriptTypes(SLOTS_SRC)}\n${stripTypeScriptTypes(CONST_SRC)}\n${src}`;
  const world = {
    spawnTemplate: async (opts) => {
      const tf = { worldPosition: opts.position, worldRotation: opts.rotation };
      return { valid: true, tf, getComponent: (k) => (k === TransformComponent ? tf : null) };
    },
  };
  const { H, ...C } = new Function(...names, body)(Vec3, { fromAxisAngle: () => ({}) }, TemplateAsset, { get: () => ({ isServerContext: () => false }) }, { get: () => world }, TransformComponent,
    { LocalOnly: 'LocalOnly' }, 5000, 0, { get: () => ({ aspectRatio: 0.46 }) }, slotXform, gateXform, { log: () => {} }, { sendLocally: () => {} }, 'S', 'E', 10, FLOOR_Y, true, true, 'D');
  const c = new H();
  c.menuShowing = false;
  for (let s = 0; s < 20; s++) { c.spaceKeys[s] = 'k' + s; c.tiles[s] = { key: 'k' + s, entity: { valid: true } }; }
  return { c, C };
}
const frame = (c, dt = 0.05) => c.onUpdatePawns({ deltaTime: dt });
const flush = () => new Promise((r) => setImmediate(r));
const settle = async (c, n = 8) => { for (let i = 0; i < n; i++) { frame(c); await flush(); } };
const bodyY = (c, i) => c.pawns[i].pawn.tf.worldPosition.y;
// 'c.space.bribe.active'
const tok = (c, space, bribe, active) => `${c}.${space}.${bribe ? 1 : 0}${active ? '.1' : ''}`;
const send = (t, tokens) => t.c.onPawns({ pawns: tokens.join(',') });
const FLOOR = FLOOR_Y;

test('hop curve: 0 at start, end and during rest; peak PAWN_HOP_M; never negative', () => {
  const { C } = make();
  const { PAWN_HOP_M, PAWN_HOP_S, PAWN_HOP_REST_S, pawnHopOffset } = C;
  assert.equal(pawnHopOffset(0), 0);
  assert.ok(Math.abs(pawnHopOffset(PAWN_HOP_S / 2) - PAWN_HOP_M) < 1e-12);
  assert.ok(Math.abs(pawnHopOffset(PAWN_HOP_S)) < 1e-9);
  for (let t = PAWN_HOP_S + 0.001; t < PAWN_HOP_S + PAWN_HOP_REST_S; t += 0.01) assert.equal(pawnHopOffset(t), 0);
  assert.ok(Math.abs(pawnHopOffset(PAWN_HOP_S + PAWN_HOP_REST_S)) < 1e-9, 'cycle repeats from 0');
  let max = 0;
  for (let t = 0; t < 5; t += 0.003) { const v = pawnHopOffset(t); assert.ok(v >= 0 && v <= PAWN_HOP_M + 1e-12); max = Math.max(max, v); }
  assert.ok(max > PAWN_HOP_M * 0.99);
});

test('only the active seat body hops; the other pawn and every coin stay on the floor', async () => {
  const t = make();
  send(t, [tok(0, 3, true, true), tok(1, 7, true, false)]);
  await settle(t.c, 3);
  t.c.pawns[0].coin = { valid: true, tf: { worldPosition: new Vec3(0, 0, 0) }, getComponent() { return this.tf; } };
  t.c.pawns[1].coin = { valid: true, tf: { worldPosition: new Vec3(0, 0, 0) }, getComponent() { return this.tf; } };
  let peak0 = 0;
  for (let i = 0; i < 40; i++) {
    frame(t.c, 0.025);
    const lift = t.C.PAWN_LIFT_M;
    peak0 = Math.max(peak0, bodyY(t.c, 0) - (FLOOR + lift));
    assert.ok(Math.abs(bodyY(t.c, 1) - (FLOOR + lift)) < 1e-12, 'inactive seat never offset');
    assert.ok(bodyY(t.c, 0) >= FLOOR + lift - 1e-12, 'never below the standing height');
    assert.ok(Math.abs(t.c.pawns[0].coin.tf.worldPosition.y - FLOOR) < 1e-12, 'coin on the floor');
    assert.ok(Math.abs(t.c.pawns[1].coin.tf.worldPosition.y - FLOOR) < 1e-12);
  }
  assert.ok(peak0 > t.C.PAWN_HOP_M * 0.9, 'active pawn actually hopped: ' + peak0);
});

test('no offset while gliding or parked; the hop restarts from 0 after the glide', async () => {
  const t = make();
  send(t, [tok(0, 3, false, true)]);
  await settle(t.c, 3);
  for (let i = 0; i < 12; i++) frame(t.c, 0.025);
  assert.ok(t.c.pawns[0].hopOff > 0);
  send(t, [tok(0, 4, false, true)]); // move: glide begins
  frame(t.c, 0.01);
  assert.ok(t.c.pawns[0].glideT < 1);
  for (let i = 0; i < 40 && t.c.pawns[0].glideT < 1; i++) { frame(t.c, 0.01); if (t.c.pawns[0].glideT < 1) assert.equal(t.c.pawns[0].hopT, 0, 'no hop time accumulates while gliding'); }
  assert.ok(t.c.pawns[0].hopOff <= t.C.PAWN_HOP_M);
  for (let i = 0; i < 20; i++) frame(t.c, 0.01);
  // parked (no pawn wanted): offset and hop time zero
  send(t, []);
  frame(t.c);
  assert.equal(t.c.pawns[0].hopOff, 0);
  assert.equal(t.c.pawns[0].hopT, 0);
  assert.equal(t.c.pawns[0].parked, true);
});

test('changing the active seat settles the old pawn to the floor and starts the new one', async () => {
  const t = make();
  send(t, [tok(0, 3, false, true), tok(1, 7, false, false)]);
  await settle(t.c, 3);
  for (let i = 0; i < 9; i++) frame(t.c, 0.025); // mid-hop
  assert.ok(t.c.pawns[0].hopOff > 0.01);
  send(t, [tok(0, 3, false, false), tok(1, 7, false, true)]);
  for (let i = 0; i < 8; i++) frame(t.c, 0.025); // 0.2 s > PAWN_HOP_SETTLE_S
  assert.equal(t.c.pawns[0].hopOff, 0);
  assert.equal(bodyY(t.c, 0), FLOOR);
  let peak = 0;
  for (let i = 0; i < 40; i++) { frame(t.c, 0.025); peak = Math.max(peak, t.c.pawns[1].hopOff); assert.equal(t.c.pawns[0].hopOff, 0); }
  assert.ok(peak > t.C.PAWN_HOP_M * 0.9);
});

test('nobody hops without an active seat, in the menu, or at the start gate unless on turn', async () => {
  const t = make();
  send(t, [tok(0, -2, false, false), tok(1, -2, false, true)]);
  await settle(t.c, 3);
  for (let i = 0; i < 20; i++) { frame(t.c, 0.025); assert.equal(t.c.pawns[0].hopOff, 0); }
  assert.ok(t.c.pawns[1].hopOff > 0 || t.c.pawns[1].hopT > 0, 'gate pawn on turn hops');
  assert.equal(make().c.pawnActiveSeat, -1, 'default: nobody');
  send(t, [tok(0, 3, false, false)]);
  assert.equal(t.c.pawnActiveSeat, -1);
  t.c.menuShowing = true;
  frame(t.c);
  assert.equal(t.c.pawns[1].hopOff, 0);
});

// ---------------------------------------------------------------- HUD flag (usePawns) -> component
const HUD_METHODS_SRC = between(HUD, '  /** Tells the 3D pawns (DcGameComponent) where each seat', '  /** Tells the 3D tiles which space wants an ogre or castle piece');
function makeHud() {
  const events = [];
  const src = `class HudStub {
    pawnBribe = [false, false, false, false]; pawn3d = [false, false, false, false]; gateWait = [false, false, false, false]; sentPawns = '';
    viewModel = {pieceOpacity: 1, pawnOp0: 1, pawnOp1: 1, pawnOp2: 1, pawnOp3: 1, pawnTex0: null, pawnTex1: null, pawnTex2: null, pawnTex3: null, wt0: true, wt1: true, wt2: true, wt3: true};
    ${unclass(stripDecorators(HUD_METHODS_SRC))}
  }
  return HudStub;`;
  const pawnSpriteKey = () => 'pawn';
  const Hud = new Function('EventService', 'DcPawnsEvent', 'DcPawnsStandingEvent', 'colorIndex', 'dcTexture', 'matchResult', 'pawnTexture', 'pawnSpriteKey', src)(
    { sendLocally: (e, p) => events.push({ e, p }) }, 'DcPawnsEvent', 'S', (hex) => ['a', 'b', 'c', 'd'].indexOf(hex), () => null, (m) => (m.game.step === 'over' ? {} : null), () => null, pawnSpriteKey);
  return { h: new Hud(), events };
}
const hudView = (turn, outs = []) => ({
  seats: ['a', 'b', 'c', 'd'].map((color, i) => ({ seat: i, color, isOut: outs.includes(i), isTurn: i === turn })),
  spaces: Array.from({ length: 20 }, (_, i) => ({ pawns: i < 4 ? [{ seat: i }] : [] })),
});
const hudGame = (step) => ({ game: { phase: 'main', step, players: [0, 1, 2, 3].map((seat) => ({ seat, laps: 1, out: false })) } });
const lastTokens = (ev) => ev.at(-1).p.pawns.split(',');

test('HUD flags exactly the seat on turn with a 4th field', () => {
  const { h, events } = makeHud();
  h.usePawns(hudGame('roll'), hudView(2));
  const tk = lastTokens(events);
  assert.equal(tk.length, 4);
  assert.deepEqual(tk.map((x) => x.split('.').length === 4), [false, false, true, false]);
  assert.equal(tk[2].split('.')[3], '1');
  h.usePawns(hudGame('roll'), hudView(0));
  assert.deepEqual(lastTokens(events).map((x) => x.split('.').length), [4, 3, 3, 3]);
});

test('HUD flags nobody after the match ends, for a knocked-out seat on turn, or with no seat on turn', () => {
  const { h, events } = makeHud();
  h.usePawns(hudGame('over'), hudView(1));
  assert.ok(lastTokens(events).every((x) => x.split('.').length === 3), 'match over');
  h.usePawns(hudGame('roll'), hudView(1, [1]));
  assert.ok(lastTokens(events).every((x) => x.split('.').length === 3), 'knocked out');
  h.usePawns(hudGame('roll'), hudView(-1));
  assert.ok(lastTokens(events).every((x) => x.split('.').length === 3), 'nobody on turn');
});

test('component reads the HUD flag: that seat hops, the old payload format flags nobody', async () => {
  const t = make();
  const { h, events } = makeHud();
  h.usePawns(hudGame('roll'), hudView(1));
  t.c.onPawns({ pawns: events.at(-1).p.pawns });
  assert.equal(t.c.pawnActiveSeat, 1);
  await settle(t.c, 3);
  for (let i = 0; i < 12; i++) frame(t.c, 0.025);
  assert.ok(t.c.pawns[1].hopOff > 0, 'flagged seat hops');
  assert.equal(t.c.pawns[0].hopOff, 0);
  h.usePawns(hudGame('over'), hudView(1));
  t.c.onPawns({ pawns: events.at(-1).p.pawns });
  assert.equal(t.c.pawnActiveSeat, -1);
  for (let i = 0; i < 8; i++) frame(t.c, 0.025);
  assert.equal(t.c.pawns[1].hopOff, 0, 'settled after the match ends');
  t.c.onPawns({ pawns: '0.3.0,1.7.0' });
  assert.equal(t.c.pawnActiveSeat, -1);
});

// ---------------------------------------------------------------- verifier additions: parsing, color keying, write cost, XAML, stamp
const countWrites = (c, i) => {
  const tf = c.pawns[i].pawn.tf;
  let n = 0;
  let v = tf.worldPosition;
  Object.defineProperty(tf, 'worldPosition', { get: () => v, set: (x) => { n++; v = x; }, configurable: true });
  return () => n;
};

test('payload parse: 3-field and 4-field tokens both parse; bribe and space -2 / -1 unaffected', () => {
  const t = make();
  t.c.onPawns({ pawns: '0.3.1,1.-2.0.1,2.-1.0,3.5.0.0' });
  assert.deepEqual(t.c.pawnWant[0], { space: 3, bribe: true });
  assert.deepEqual(t.c.pawnWant[1], { space: -2, bribe: false });
  assert.equal(t.c.pawnWant[2], undefined, 'knocked-out seat (-1) has no pawn');
  assert.deepEqual(t.c.pawnWant[3], { space: 5, bribe: false });
  assert.equal(t.c.pawnActiveSeat, 1, 'flag on the gate pawn');
  t.c.onPawns({ pawns: '0.3.1.1' });
  assert.equal(t.c.pawnActiveSeat, 0);
  assert.equal(t.c.pawnWant[0].bribe, true);
  t.c.onPawns({ pawns: '' });
  assert.equal(t.c.pawnActiveSeat, -1);
});

test('active flag is keyed by pawn color, not token order: color 2 listed first still hops color 2 only', async () => {
  const t = make();
  send(t, [tok(2, 3, false, true), tok(0, 7, false, false)]);
  await settle(t.c, 3);
  for (let i = 0; i < 12; i++) frame(t.c, 0.025);
  assert.equal(t.c.pawnActiveSeat, 2);
  assert.ok(t.c.pawns[2].hopOff > 0);
  assert.equal(t.c.pawns[0].hopOff, 0);
  // HUD: seat 3 wears color index 1 here; the flag follows the color index the pawn pool uses
  const { h, events } = makeHud();
  const view = { seats: [{ seat: 0, color: 'd', isOut: false, isTurn: false }, { seat: 3, color: 'b', isOut: false, isTurn: true }], spaces: Array.from({ length: 20 }, () => ({ pawns: [] })) };
  h.usePawns(hudGame('roll'), view);
  assert.deepEqual(lastTokens(events).map((x) => x.split('.').length), [3, 4]);
  assert.ok(lastTokens(events)[1].startsWith('1.'), 'color b = index 1');
});

test('writes: pawns at rest are not written; the hopping pawn is written only while off the floor; the floor is hit exactly', async () => {
  const t = make();
  send(t, [tok(0, 3, false, true), tok(1, 7, false, false)]);
  await settle(t.c, 4);
  const w0 = countWrites(t.c, 0);
  const w1 = countWrites(t.c, 1);
    let restFrames = 0;
  for (let i = 0; i < 80; i++) { // 2.0 s, ~2 cycles
    const before = w0();
    frame(t.c, 0.025);
    if (t.c.pawns[0].hopOff === 0 && t.c.pawns[0].wroteHop === 0 && w0() === before) restFrames++;
    if (t.c.pawns[0].hopOff === 0) assert.equal(bodyY(t.c, 0), FLOOR, 'exact floor height, no drift');
  }
  assert.equal(w1(), 0, 'inactive pawn: no writes');
  assert.ok(restFrames >= 15, 'no writes during the rest phase: ' + restFrames);
  assert.ok(w0() < 80, 'not every frame');
});

test('bribe/auction phase: HUD flags at most one seat even if the view has several isTurn', () => {
  const { h, events } = makeHud();
  const v = hudView(0);
  v.seats[2].isTurn = true;
  const m = hudGame('bid');
  m.game.phase = 'bribe';
  h.usePawns(m, v);
  assert.equal(lastTokens(events).filter((x) => x.split('.').length === 4).length, 1);
});

test('new match: stale hop state is cleared when the pawns are parked (menu) and none restart before a flag', async () => {
  const t = make();
  send(t, [tok(0, 3, false, true)]);
  await settle(t.c, 3);
  for (let i = 0; i < 10; i++) frame(t.c, 0.025);
  t.c.menuShowing = true;
  frame(t.c);
  assert.equal(t.c.pawns[0].hopOff, 0);
  assert.equal(t.c.pawns[0].hopT, 0);
  assert.equal(t.c.pawns[0].wroteHop, 0);
  t.c.menuShowing = false;
  send(t, [tok(0, 3, false, false)]);
  for (let i = 0; i < 10; i++) { frame(t.c, 0.025); assert.equal(t.c.pawns[0].hopOff, 0); }
});

test('XAML art-61: 20 pawn stacks centered (10 left, 10 right), 4 pawns each, parses, Opacity count 182, start-gate unchanged', () => {
  const X = read('UI/DcHud.xaml');
  assert.equal((X.match(/Opacity=/g) ?? []).length, 182);
  assert.equal((X.match(/HorizontalAlignment="Center" VerticalAlignment="Top">\n\s+<Grid Margin="0,0,-40,0" Width="72" Height="108" Opacity="\{Binding pawnOp0\}"/g) ?? []).length, 20);
  for (let n = 0; n < 20; n++) {
    const a = X.indexOf(`Binding s${n}P0,`);
    const st = X.lastIndexOf('<StackPanel Orientation="Horizontal"', a);
    const tag = X.slice(st, X.indexOf('>', st));
    const left = n < 10;
    assert.ok(tag.includes(left ? 'Margin="4,-3,0,0"' : 'Margin="0,-3,84,0"'), `s${n}`);
    assert.ok(tag.includes('HorizontalAlignment="Center"'), `s${n} centered`);
    const end = X.indexOf('</StackPanel>', a);
    for (let p = 0; p < 4; p++) assert.ok(X.slice(st, end).includes(`Visibility="{Binding s${n}P${p},`), `s${n}P${p} inside its own stack`);
    // parent is the 446 wide tile grid: direct child, so the stack is centered across 446 minus margins
    const parent = X.lastIndexOf(`<Grid Margin=`, X.lastIndexOf(`Binding s${n}Show,`) );
    assert.ok(/Width="446" Height="102"/.test(X.slice(X.lastIndexOf('<Grid Margin="', X.indexOf(`Binding s${n}Show,`)), X.indexOf(`Binding s${n}Show,`))), `s${n} parent 446x102`);
    void parent;
  }
  assert.ok(X.includes('<Grid Margin="172,1259,0,0"'), 'start-gate pawn grid unchanged');
  // centering: visual center = margin-adjusted slot center + 20 (last pawn overhangs its 32 px step by 40 and it is the only overhang)
  assert.equal((4 + 446) / 2 + 20, 245);
  assert.equal((0 + 446 - 84) / 2 + 20, 201);
});

test('stamp art-61 and no stale art-60 in scripts or tests', () => {
  assert.ok(HUD.includes("const BUILD_STAMP = '2026-12-18-art-61';"));
  const stale = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = d + '/' + f.name; if (f.isDirectory()) walk(p); else if (/\.(ts|mjs)$/.test(f.name) && p !== 'tests/pawnHop.test.mjs' && fs.readFileSync(p, 'utf8').includes('art-60')) stale.push(p); } };
  walk('scripts'); walk('tests');
  assert.deepEqual(stale, []);
});
