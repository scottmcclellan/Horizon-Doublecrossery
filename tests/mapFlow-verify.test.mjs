import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRun, runNext, chooseStop, matchResult, matchSetup, takePowerUp, leaveStop, stopOffers, RUN_BOARD_COUNT,
} from '../scripts/core/runData.ts';

// Mirrors DcHud.ts at 95b2438 (mapStopLayers, applyMap geometry and node states, tapMapPrimary, tapMapBoard, tapMapStop,
// openStop/stopLeave, runContinue). DcHud.ts imports the Horizon SDK and cannot load in node.
const MAP_Y_BOTTOM = 1790, MAP_Y_TOP = 420, MAP_NODE_H = 96, MAP_STOP_SLOTS = 4, MAP_X_CENTER = 360, MAP_X_A = 150, MAP_X_B = 570;
const NODE_W = 360;

const mapStopLayers = (run) => { const out = []; const L = run.map.layers; for (let i = 0; i < L.length - 1; i++) if (L[i].stops.length > 0) out.push(i); return out; };

function applyMap(hud) {
  const run = hud.run;
  const layers = run.map.layers;
  const stopLayers = mapStopLayers(run);
  if (layers.length !== RUN_BOARD_COUNT || stopLayers.length > MAP_STOP_SLOTS) throw new Error('shape');
  const pos = run.position;
  const nx = runNext(run);
  if (nx.kind === 'end') throw new Error('over');
  const forkOptions = nx.kind === 'fork' ? nx.options : [];
  if (hud.mapPick !== null && !forkOptions.some((o) => o.id === hud.mapPick)) hud.mapPick = null;
  const picked = hud.mapPick;
  const rows = RUN_BOARD_COUNT + stopLayers.length;
  const pitch = (MAP_Y_BOTTOM - MAP_Y_TOP) / (rows - 1);
  const rowTop = (r) => Math.round(MAP_Y_BOTTOM - r * pitch - MAP_NODE_H / 2);
  const boards = [], stops = Array.from({ length: 8 }, () => ({ show: false, x: MAP_X_CENTER, y: 0, st: 'locked' }));
  let row = 0, nextRow = 0;
  for (let b = 0; b < RUN_BOARD_COUNT; b++) {
    const state = b + 1 < pos.layer || (b + 1 === pos.layer && pos.phase !== 'match') ? 'done' : b + 1 === pos.layer ? 'current' : 'locked';
    boards.push({ st: state, x: MAP_X_CENTER, y: rowTop(row) });
    if (state === 'current') nextRow = row;
    row++;
    const slot = stopLayers.indexOf(b);
    if (slot < 0) continue;
    const opts = layers[b].stops;
    for (let side = 0; side < 2; side++) {
      const node = opts[side];
      if (node === undefined) continue;
      const here = pos.layer === b + 1;
      const visited = run.history.some((h) => h.type === 'stop' && h.ref === node.id);
      let st = 'locked';
      if (visited && !(here && pos.phase === 'stop')) st = 'done';
      else if (here && pos.phase === 'stop' && pos.nodeId === node.id) st = 'current';
      else if (here && pos.phase === 'fork') st = 'current';
      stops[slot * 2 + side] = { show: true, st, picked: st === 'current' && picked === node.id, x: opts.length === 1 ? MAP_X_CENTER : side === 0 ? MAP_X_A : MAP_X_B, y: rowTop(row) };
      if (st === 'current') nextRow = row;
    }
    row++;
  }
  let canGo = true;
  if (nx.kind === 'fork') canGo = nx.options.some((o) => o.id === picked);
  return { boards, stops, rows, canGo, nextRow, progress: Math.max(0.001, Math.min(1, nextRow / (rows - 1))), nx };
}

class Hud {
  constructor(run) { this.run = run; this.mapOn = false; this.mapPick = null; this.stopOn = false; this.stopKind = null; this.boards = 0; this.opened = 0; }
  startMatch() { this.mapOn = false; this.mapPick = null; this.stopOn = false; matchSetup(this.run, 0); this.boards++; }
  winBoard() { this.run = matchResult(this.run, { won: true, siegeWins: 0, goldEarned: 5 }); if (this.run.status === 'playing') this.advance(); }
  advance() { this.openMap(); }
  openMap() { this.mapOn = true; this.mapPick = null; this.stopOn = false; this.opened++; applyMap(this); }
  hideMap() { this.mapOn = false; this.mapPick = null; }
  openStop(kind) { stopOffers(this.run); this.stopOn = true; this.stopKind = kind; }
  primary() {
    if (!this.mapOn) return 'ignored';
    const nx = runNext(this.run);
    if (nx.kind === 'fork') {
      const node = this.mapPick === null ? undefined : nx.options.find((o) => o.id === this.mapPick);
      if (node === undefined) return 'inert';
      this.run = chooseStop(this.run, node.id); this.hideMap(); this.openStop(node.kind); return 'stop';
    } else if (nx.kind === 'shop' || nx.kind === 'powerup') { this.hideMap(); this.openStop(nx.kind); return 'stop'; }
    else if (nx.kind === 'match') { this.hideMap(); this.startMatch(); return 'board'; }
    throw new Error('over');
  }
  board(i) { if (!this.mapOn) return; const nx = runNext(this.run); if (nx.kind === 'match' && nx.boardIndex === i + 1) this.primary(); }
  stop(slot, side) {
    if (!this.mapOn) return;
    const layer = mapStopLayers(this.run)[slot];
    if (layer === undefined || layer + 1 !== this.run.position.layer) return;
    const node = this.run.map.layers[layer].stops[side];
    if (node === undefined) return;
    const nx = runNext(this.run);
    if (nx.kind === 'fork') { this.mapPick = node.id; applyMap(this); }
    else if ((nx.kind === 'shop' || nx.kind === 'powerup') && nx.nodeId === node.id) this.primary();
  }
  stopLeaveOrTake(take) {
    if (!this.stopOn) return;
    if (take && this.stopKind === 'powerup') { const o = stopOffers(this.run); const f = o.entries.find((e) => !e.owned); if (f && o.picksLeft > 0) this.run = takePowerUp(this.run, f.id); }
    this.run = leaveStop(this.run); this.stopOn = false; this.openMap();
  }
}

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function layoutChecks(view, tag) {
  const rects = [];
  view.boards.forEach((n, i) => rects.push({ id: 'B' + i, x: n.x, y: n.y, w: NODE_W, h: MAP_NODE_H, tx: 360 }));
  // board nodes: Margin x 360, Y translate
  const all = [];
  view.boards.forEach((n, i) => all.push({ id: 'B' + i, l: 360, t: n.y, r: 720, b: n.y + 96 }));
  view.stops.forEach((n, i) => { if (n.show) all.push({ id: 'S' + i, l: n.x, t: n.y, r: n.x + NODE_W, b: n.y + 96 }); });
  for (const a of all) {
    assert.ok(a.l >= 40 && a.r <= 1040, `${tag} ${a.id} x ${a.l}..${a.r}`);
    assert.ok(a.t >= 150 + 100 + 0 && a.b <= 1990, `${tag} ${a.id} y ${a.t}..${a.b}`);
    assert.ok(a.b - a.t >= 90 && a.r - a.l >= 90, `${tag} ${a.id} target`);
  }
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const p = all[i], q = all[j];
    const ov = p.l < q.r && q.l < p.r && p.t < q.b && q.t < p.b;
    assert.ok(!ov, `${tag} overlap ${p.id} ${q.id}`);
  }
  // title text 262..338, boss line 1856..1966, primary 2010..2150, header 150..250
  const minTop = Math.min(...all.map((a) => a.t)), maxBot = Math.max(...all.map((a) => a.b));
  assert.ok(minTop >= 340, `${tag} top ${minTop} vs title bottom 338`);
  assert.ok(maxBot <= 1856, `${tag} bottom ${maxBot} vs boss line 1856`);
  return { minTop, maxBot };
}

function drive(seed, firstRun, rnd, winAll) {
  const hud = new Hud(createRun(seed, { firstRun }));
  hud.startMatch();
  const forkPicks = new Set();
  let guard = 0;
  while (hud.run.status === 'playing' && guard++ < 400) {
    if (hud.stopOn) {
      assert.ok(!hud.mapOn, 'stop and map together');
      // stray taps at the stop panel go nowhere on the map
      hud.board(rnd() * 8 | 0); hud.stop(rnd() * 4 | 0, rnd() * 2 | 0); assert.equal(hud.primary(), 'ignored');
      hud.stopLeaveOrTake(rnd() < 0.5);
      continue;
    }
    if (hud.mapOn) {
      const view = applyMap(hud);
      layoutChecks(view, `seed${seed}${firstRun ? 'F' : ''}`);
      // random taps incl. illegal ones
      for (let k = 0; k < 6 && hud.mapOn; k++) {
        const r = rnd();
        const before = hud.run;
        if (r < 0.3) hud.board(rnd() * 8 | 0);
        else if (r < 0.7) hud.stop(rnd() * 4 | 0, rnd() * 2 | 0);
        else if (r < 0.85) { const pre = runNext(hud.run); const pk = hud.mapPick; const out = hud.primary(); if (pre.kind === 'fork' && pk === null) assert.equal(out, 'inert'); }
        else { hud.primary(); }
        if (!hud.mapOn) break;
        assert.equal(before, hud.run, 'a map tap that left the map on changed the run');
        applyMap(hud);
        if (hud.mapPick !== null) forkPicks.add(hud.mapPick);
      }
      if (hud.mapOn) {
        // always a usable control: primary legal, or at a fork a stop node can be picked
        const nx = runNext(hud.run);
        if (nx.kind === 'fork') { const v = applyMap(hud); assert.ok(v.stops.filter((s) => s.show && s.st === 'current').length === 2); hud.stop(mapStopLayers(hud.run).indexOf(hud.run.position.layer - 1), (rnd() * 2) | 0); forkPicks.add(hud.mapPick); assert.equal(hud.primary() !== 'inert', true); }
        else hud.primary();
      }
      continue;
    }
    // a board is being played
    const won = winAll || rnd() < 0.8;
    if (!won) { hud.run = matchResult(hud.run, { won: false }); break; }
    hud.run = matchResult(hud.run, { won: true, siegeWins: 0, goldEarned: 5 });
    if (hud.run.status === 'playing') hud.advance();
  }
  return { hud, forkPicks };
}

test('100 seeded maps: random legal and illegal taps never throw; all-win runs end won after 8 boards', () => {
  const picked = new Set();
  for (let seed = 1; seed <= 100; seed++) {
    const rnd = rng(seed * 31 + 7);
    const { hud, forkPicks } = drive(seed, false, rnd, true);
    assert.equal(hud.run.status, 'won', `seed ${seed}`);
    assert.equal(hud.boards, 8, `seed ${seed} boards`);
    forkPicks.forEach((id) => picked.add(id));
  }
  const kinds = new Set([...picked].map((id) => id.slice(-1)));
  assert.ok(kinds.has('a') && kinds.has('b'), 'forks pick both options across seeds: ' + [...picked].slice(0, 6));
});

test('first-run map: random taps, all-win ends won after 8 boards; mixed win/loss never throws', () => {
  for (let s = 1; s <= 30; s++) {
    const { hud } = drive(0, true, rng(s), true);
    assert.equal(hud.run.status, 'won');
    assert.equal(hud.boards, 8);
  }
  for (let seed = 1; seed <= 100; seed++) {
    const { hud } = drive(seed, seed % 2 === 0, rng(seed + 5), false);
    assert.ok(hud.run.status === 'won' || hud.run.status === 'lost');
  }
});

test('map is never shown before board one of a fresh run; after a loss or the boss runNext is end', () => {
  const hud = new Hud(createRun(1, { firstRun: true }));
  assert.equal(hud.mapOn, false);
  hud.startMatch();
  assert.equal(hud.mapOn, false);
  const lost = matchResult(hud.run, { won: false });
  assert.equal(runNext(lost).kind, 'end');
});

test('layout at 1080x2340: 12 rows fit with the tallest node stack below the title and above the boss line', () => {
  for (const [seed, fr] of [[0, true], [1, false], [2, false], [3, false]]) {
    const hud = new Hud(createRun(seed, { firstRun: fr }));
    const run = hud.run;
    assert.equal(mapStopLayers(run).length, 4);
    const v = applyMap(hud);
    assert.equal(v.rows, 12);
    const r = layoutChecks(v, 'start');
    // first board row: bottom of the lowest node
    assert.ok(r.maxBot <= 1856);
  }
});
