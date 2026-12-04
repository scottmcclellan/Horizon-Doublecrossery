import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRun, runNext, chooseNode, matchResult, matchSetup, takePowerUp, leaveStop, stopOffers, runMap, runNode,
  generateBranchMap, branchNextNodes, branchRewardBonus, BRANCH_MAP_IDS, BRANCH_LAYOUTS, RUN_BOARD_COUNT,
} from '../scripts/core/runData.ts';

// Mirrors DcHud.ts (applyMap geometry and node states, tapMapPrimary, tapMapStop, openStop/stopLeave, runContinue) for the branch map.
// DcHud.ts imports the Horizon SDK and cannot load in node.
const MAP_Y_BOTTOM = 1790, MAP_Y_TOP = 420, MAP_NODE_H = 96, MAP_STOP_SLOTS = 4, MAP_X_CENTER = 360, MAP_X_A = 150, MAP_X_B = 570, MAP_PARK_Y = -400;
const NODE_W = 360;

const nodeName = (n) => (n.boss ? 'Boss' : n.gauntlet ? 'Gauntlet' : n.icon.charAt(0).toUpperCase() + n.icon.slice(1));
const nodeText = (n) => `${nodeName(n)}: ${n.rivals.length} ${n.rivals.length === 1 ? 'rival' : 'rivals'}, ${n.boardSize} board, +${branchRewardBonus(n)}g${n.gauntlet ? ', shortcut' : ''}`;

function applyMap(hud) {
  const run = hud.run;
  const nx = runNext(run);
  if (nx.kind !== 'choose') throw new Error('no choice pending');
  const options = nx.options;
  if (options.length < 1 || options.length > 3) throw new Error('choices');
  const map = runMap(run);
  if (options.length === 1 && hud.mapPick === null) hud.mapPick = options[0].id;
  if (hud.mapPick !== null && !options.some((o) => o.id === hud.mapPick)) hud.mapPick = null;
  const picked = hud.mapPick;
  const cleared = run.visited.length;
  const bossAhead = !options.some((o) => o.boss);
  const choiceRows = options.length === 3 ? 2 : 1;
  const rows = cleared + choiceRows + (bossAhead ? 1 : 0);
  const pitch = (MAP_Y_BOTTOM - MAP_Y_TOP) / (rows - 1);
  const rowTop = (r) => Math.round(MAP_Y_BOTTOM - r * pitch - MAP_NODE_H / 2);
  const parked = { show: false, label: '', y: MAP_PARK_Y, x: MAP_X_CENTER };
  const boards = Array.from({ length: RUN_BOARD_COUNT + 2 }, () => ({ ...parked }));
  const stops = Array.from({ length: MAP_STOP_SLOTS * 2 }, () => ({ ...parked }));
  for (let i = 0; i < cleared; i++) boards[i] = { show: true, label: nodeName(map.nodes.find((n) => n.id === run.visited[i])), st: 'done', x: MAP_X_CENTER, y: rowTop(i) };
  if (bossAhead) boards[cleared] = { show: true, label: 'Boss', st: 'locked', x: MAP_X_CENTER, y: rowTop(cleared + choiceRows) };
  const xs = options.length === 1 ? [MAP_X_CENTER] : [MAP_X_A, MAP_X_B, MAP_X_CENTER];
  options.forEach((node, i) => { stops[i] = { show: true, label: nodeName(node), st: 'current', picked: picked === node.id, x: xs[i], y: rowTop(cleared + (i === 2 ? 1 : 0)) }; });
  const shown = options.filter((o) => picked === null || o.id === picked);
  const text = shown.map(nodeText);
  const chosen = options.find((o) => o.id === picked);
  return { boards, stops, rows, cleared, options, text, canGo: chosen !== undefined, primary: chosen === undefined ? 'Choose a path' : chosen.boss ? 'Face the boss' : `Enter ${nodeName(chosen)}`, board: `Board ${Math.min(RUN_BOARD_COUNT, run.boardIndex + 1)} of ${RUN_BOARD_COUNT}` };
}

class Hud {
  constructor(run) { this.run = run; this.mapOn = false; this.mapPick = null; this.stopOn = false; this.stopKind = null; this.boards = 0; this.opened = 0; }
  startMatch() { this.mapOn = false; this.mapPick = null; this.stopOn = false; matchSetup(this.run, 0); this.boards++; }
  winBoard() { this.run = matchResult(this.run, { won: true, siegeWins: 0, goldEarned: 5 }); if (this.run.status === 'playing') this.advance(); }
  // runContinue(true): a stop opens its screen, a choice opens the map
  advance() {
    const nx = runNext(this.run);
    if (nx.kind === 'shop' || nx.kind === 'powerup') { stopOffers(this.run); this.stopOn = true; this.stopKind = nx.kind; }
    else if (nx.kind === 'choose') this.openMap();
    else throw new Error('advance: ' + nx.kind);
  }
  openMap() { this.mapOn = true; this.mapPick = null; this.stopOn = false; this.opened++; applyMap(this); }
  hideMap() { this.mapOn = false; this.mapPick = null; }
  primary() {
    if (!this.mapOn) return 'ignored';
    const nx = runNext(this.run);
    if (nx.kind !== 'choose') throw new Error('no choice pending');
    const node = this.mapPick === null ? undefined : nx.options.find((o) => o.id === this.mapPick);
    if (node === undefined) return 'inert';
    this.run = chooseNode(this.run, node.id); this.hideMap(); this.startMatch(); return 'board';
  }
  board() { /* trail nodes do nothing */ }
  stop(slot, side) {
    if (!this.mapOn) return;
    const nx = runNext(this.run);
    if (nx.kind !== 'choose') return;
    const node = nx.options[slot * 2 + side];
    if (node === undefined) return;
    this.mapPick = node.id; applyMap(this);
  }
  stopLeaveOrTake(take) {
    if (!this.stopOn) return;
    if (take && this.stopKind === 'powerup') { const o = stopOffers(this.run); const f = o.entries.find((e) => !e.owned); if (f && o.picksLeft > 0) this.run = takePowerUp(this.run, f.id); }
    this.run = leaveStop(this.run); this.stopOn = false; this.advance();
  }
}

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function layoutChecks(view, tag) {
  const all = [];
  view.boards.forEach((n, i) => { if (n.show) all.push({ id: 'B' + i, l: 360, t: n.y, r: 720, b: n.y + 96 }); else assert.ok(n.y < 0, `${tag} parked board ${i} is off screen`); });
  view.stops.forEach((n, i) => { if (n.show) all.push({ id: 'S' + i, l: n.x, t: n.y, r: n.x + NODE_W, b: n.y + 96 }); else assert.ok(n.y < 0, `${tag} parked stop ${i} is off screen`); });
  for (const a of all) {
    assert.ok(a.l >= 40 && a.r <= 1040, `${tag} ${a.id} x ${a.l}..${a.r}`);
    assert.ok(a.b - a.t >= 90 && a.r - a.l >= 90, `${tag} ${a.id} target`);
  }
  for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
    const p = all[i], q = all[j];
    assert.ok(!(p.l < q.r && q.l < p.r && p.t < q.b && q.t < p.b), `${tag} overlap ${p.id} ${q.id}`);
  }
  const minTop = Math.min(...all.map((a) => a.t)), maxBot = Math.max(...all.map((a) => a.b));
  assert.ok(minTop >= 340, `${tag} top ${minTop} vs title bottom 338`);
  assert.ok(maxBot <= 1856, `${tag} bottom ${maxBot} vs boss line 1856`);
  return { minTop, maxBot };
}

function drive(seed, rnd, winAll) {
  const hud = new Hud(createRun(seed));
  hud.startMatch();
  const picks = new Set();
  let maxChoices = 0;
  let guard = 0;
  while (hud.run.status === 'playing' && guard++ < 400) {
    if (hud.stopOn) {
      assert.ok(!hud.mapOn, 'stop and map together');
      hud.board(rnd() * 8 | 0); hud.stop(rnd() * 4 | 0, rnd() * 2 | 0); assert.equal(hud.primary(), 'ignored');
      hud.stopLeaveOrTake(rnd() < 0.5);
      continue;
    }
    if (hud.mapOn) {
      const view = applyMap(hud);
      maxChoices = Math.max(maxChoices, view.options.length);
      layoutChecks(view, `seed${seed}`);
      assert.equal(view.board, `Board ${hud.run.boardIndex + 1} of 6`);
      for (let k = 0; k < 6 && hud.mapOn; k++) {
        const r = rnd();
        const before = hud.run;
        if (r < 0.25) hud.board(rnd() * 8 | 0);
        else if (r < 0.7) hud.stop(rnd() * 4 | 0, rnd() * 2 | 0);
        else { const pk = hud.mapPick; const nx = runNext(hud.run); const out = hud.primary(); if (nx.options.length > 1 && pk === null) assert.equal(out, 'inert'); }
        if (!hud.mapOn) break;
        assert.equal(before, hud.run, 'a map tap that left the map on changed the run');
        const v = applyMap(hud);
        assert.equal(v.canGo, hud.mapPick !== null);
        if (hud.mapPick !== null) picks.add(hud.mapPick);
      }
      if (hud.mapOn) {
        const nx = runNext(hud.run);
        // always a usable control: any choice can be tapped, then the primary button goes
        hud.stop(0, 0);
        const slot = (rnd() * nx.options.length) | 0;
        hud.stop(slot >> 1, slot & 1);
        assert.notEqual(hud.primary(), 'inert');
      }
      continue;
    }
    const won = winAll || rnd() < 0.8;
    if (!won) { hud.run = matchResult(hud.run, { won: false }); break; }
    hud.winBoard();
  }
  return { hud, picks, maxChoices };
}

test('100 seeds: random legal and illegal taps never throw; all-win runs end won on 5 or 6 boards', () => {
  const picked = new Set();
  let maxChoices = 0, five = 0, six = 0;
  for (let seed = 1; seed <= 100; seed++) {
    const { hud, picks, maxChoices: mc } = drive(seed, rng(seed * 31 + 7), true);
    assert.equal(hud.run.status, 'won', `seed ${seed}`);
    assert.ok(hud.boards === 5 || hud.boards === 6, `seed ${seed} boards ${hud.boards}`);
    if (hud.boards === 5) five++; else six++;
    maxChoices = Math.max(maxChoices, mc);
    picks.forEach((id) => picked.add(id));
  }
  assert.equal(maxChoices, 3);
  assert.ok(five > 0 && six > 0, `routes: ${five} short, ${six} normal`);
});

test('mixed win/loss never throws', () => {
  for (let seed = 1; seed <= 100; seed++) {
    const { hud } = drive(seed, rng(seed + 5), false);
    assert.ok(hud.run.status === 'won' || hud.run.status === 'lost');
  }
});

test('no node on any layout has more than 3 choices; a 3-choice map still fits (rows, margins, no overlap)', () => {
  let max = 0;
  for (const id of BRANCH_MAP_IDS) for (const n of BRANCH_LAYOUTS[id].nodes) max = Math.max(max, n.links.length);
  assert.equal(max, 3);
  for (const id of BRANCH_MAP_IDS) {
    const map = generateBranchMap(id, 1);
    for (const n of map.nodes) {
      if (n.links.length === 0) continue;
      // a run standing on node n after clearing a path that reaches it
      const path = [];
      const find = (cur, acc) => { if (cur === n.id) return acc.concat(cur); for (const l of branchNextNodes(map, cur)) { const r = find(l, acc.concat(cur)); if (r) return r; } return null; };
      const p = find(map.startId, []);
      const seed = [...Array(60).keys()].find((sd) => runMap(createRun(sd)).mapId === id) ?? 0;
      const hud = new Hud({ ...createRun(seed, { mapId: id }), visited: p, boardIndex: p.length, position: { phase: 'choose', nodeId: '', picks: 0 } });
      const run = hud.run;
      void path;
      if (runMap(run).nodes.find((x) => x.id === n.id) === undefined) continue;
      hud.openMap();
      const v = applyMap(hud);
      assert.equal(v.options.length, n.links.length);
      layoutChecks(v, `${id}:${n.id}`);
    }
  }
});

test('map is never shown before board one of a fresh run; after a loss or the boss runNext is end', () => {
  const hud = new Hud(createRun(1));
  assert.equal(hud.mapOn, false);
  hud.startMatch();
  assert.equal(hud.mapOn, false);
  const lost = matchResult(hud.run, { won: false });
  assert.equal(runNext(lost).kind, 'end');
});

test('choice text is plain American English with rivals, board size and gold bonus', () => {
  const run = matchResult(createRun(1), { won: true });
  const hud = new Hud(run);
  hud.openMap();
  const v = applyMap(hud);
  for (const line of v.text) assert.match(line, /^[A-Z][a-z]+: \d rivals?, (short|full) board, \+\d+g(, shortcut)?$/);
});
