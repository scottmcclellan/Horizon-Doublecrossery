import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createRun, runNext, chooseNode, matchResult, matchSetup, takePowerUp, leaveStop, stopOffers, runMap,
  branchRewardBonus, BRANCH_MAP_IDS, BRANCH_LAYOUTS, RUN_BOARD_COUNT,
} from '../scripts/core/runData.ts';

// MIRRORS the painted run map in scripts/DcHud.ts (applyMap, tapMapNode, tapMapPrimary, openMap/hideMap, branchNodeName/Terms); it does NOT execute
// DcHud, which imports the Horizon SDK and cannot load in node. What is read from the real source: MAP_SLOT_IDS, MAP_POS, MAP_BOSS_SLOT and the
// node-box constants (parsed from DcHud.ts text below), so a position or slot edit is caught here. The state logic is a copy: keep it in step by hand.
const SRC = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8');
const num = (name) => Number(new RegExp(`const ${name} = (-?\\d+);`).exec(SRC)[1]);
const SLOT_IDS = [...new RegExp('MAP_SLOT_IDS[^=]*= \\[([^\\]]*)\\]').exec(SRC)[1].matchAll(/'(\w+)'/g)].map((m) => m[1]);
const BOSS_SLOT = num('MAP_BOSS_SLOT');
const NODE_DX = num('MAP_NODE_DX'), NODE_DY = num('MAP_NODE_DY'), BOSS_DX = num('MAP_BOSS_DX'), BOSS_DY = num('MAP_BOSS_DY');
const POS = {};
{
  const table = SRC.slice(SRC.indexOf('const MAP_POS'));
  for (const m of BRANCH_MAP_IDS) {
    const body = table.split(`${m}: {`)[1].split('}')[0];
    POS[m] = {};
    for (const [, id, x, y] of body.matchAll(/(\w+): \[(\d+), (\d+)\]/g)) POS[m][id] = [Number(x), Number(y)];
  }
}
const PIP = { weak: '#FFC8803A', average: '#FFD9DEE6', sharp: '#FFFFD23F' };
const PIP_NONE = '#00000000';

const nodeName = (n) => (n.boss ? 'Boss' : n.gauntlet ? 'Gauntlet' : n.icon.charAt(0).toUpperCase() + n.icon.slice(1));
const nodeTerms = (n) => {
  const r = n.rivals.length;
  const parts = [];
  for (const skill of ['sharp', 'average', 'weak']) { const c = n.rivals.filter((x) => x.skill === skill).length; if (c > 0) parts.push(`${c} ${skill}`); }
  return `${r} ${r === 1 ? 'rival' : 'rivals'} (${parts.join(', ')}), ${n.boardSize} board, +${branchRewardBonus(n)}g`;
};

/** Mirror of applyMap's per-slot derivation (no textures: dcTexture only picks the icon key, shown here as iconKey). */
function mapView(run, pick) {
  const nx = runNext(run);
  if (nx.kind !== 'choose') throw new Error('map: no choice is pending');
  const options = nx.options;
  if (options.length < 1) throw new Error('map: no choices');
  const map = runMap(run);
  const pos = POS[run.mapId];
  if (pos === undefined) throw new Error('map: no positions');
  if (pick !== null && !options.some((o) => o.id === pick)) pick = null;
  const reach = new Set(options.map((o) => o.id));
  const ahead = new Set();
  const stack = options.map((o) => o.id);
  while (stack.length > 0) {
    const cur = stack.pop(); // INTENDED walk. DcHud.ts as written pops inside the find callback (see the todo test below).
    const n = map.nodes.find((m) => m.id === cur);
    if (n === undefined) continue;
    for (const l of n.links) if (!ahead.has(l)) { ahead.add(l); stack.push(l); }
  }
  const slots = SLOT_IDS.map((id, slot) => {
    const node = map.nodes.find((n) => n.id === id);
    const at = pos[id];
    if (node === undefined || at === undefined) throw new Error(`map: node ${id} has no place`);
    const boss = slot === BOSS_SLOT;
    const done = run.visited.includes(id);
    const open = !done && reach.has(id);
    const lock = !done && !open && ahead.has(id);
    const pip = (k) => (node.rivals[k] === undefined ? PIP_NONE : PIP[node.rivals[k].skill] ?? PIP_NONE);
    return {
      id, node, x: at[0] - (boss ? BOSS_DX : NODE_DX), y: at[1] - (boss ? BOSS_DY : NODE_DY),
      iconKey: `runmap_icon_${node.icon}${open ? '' : '_dim'}`,
      tap: open, sel: open && pick === id, dim: !open, done, lock,
      pips: [pip(0), pip(1), pip(2)], full: node.boardSize === 'full', c2: node.rewardTier >= 2, c3: node.rewardTier >= 3,
    };
  });
  const chosen = options.find((o) => o.id === pick);
  const info = chosen === undefined ? 'Choose a dungeon to enter' : `${nodeName(chosen)}: ${nodeTerms(chosen)}`;
  return { slots, options, pick, chosen, info, board: `Board ${Math.min(run.visited.includes('gauntlet') ? RUN_BOARD_COUNT - 1 : RUN_BOARD_COUNT, run.boardIndex + 1)} of ${run.visited.includes('gauntlet') ? RUN_BOARD_COUNT - 1 : RUN_BOARD_COUNT}`, primaryOn: chosen !== undefined };
}

class Hud {
  constructor(run) { this.run = run; this.mapOn = false; this.mapPick = null; this.stopOn = false; this.stopKind = null; this.boards = 0; this.view = null; }
  startMatch() { this.hideMap(); this.stopOn = false; matchSetup(this.run, 0); this.boards++; }
  winBoard() { this.run = matchResult(this.run, { won: true, siegeWins: 0, goldEarned: 5 }); if (this.run.status === 'playing') this.advance(); }
  advance() {
    const nx = runNext(this.run);
    if (nx.kind === 'shop' || nx.kind === 'powerup') { stopOffers(this.run); this.stopOn = true; this.stopKind = nx.kind; }
    else if (nx.kind === 'choose') this.openMap();
    else throw new Error('advance: ' + nx.kind);
  }
  openMap() { this.mapOn = true; this.mapPick = null; this.stopOn = false; this.render(); }
  hideMap() { this.mapOn = false; this.mapPick = null; this.view = null; }
  render() { this.view = mapView(this.run, this.mapPick); this.mapPick = this.view.pick; }
  tapNode(slot) {
    if (!this.mapOn) return;
    const nx = runNext(this.run);
    if (nx.kind !== 'choose') return;
    const id = SLOT_IDS[slot];
    const node = id === undefined ? undefined : nx.options.find((o) => o.id === id);
    if (node === undefined) return;
    this.mapPick = node.id;
    this.render();
  }
  primary() {
    if (!this.mapOn) return 'ignored';
    const nx = runNext(this.run);
    if (nx.kind !== 'choose') throw new Error('map: no choice is pending');
    const node = this.mapPick === null ? undefined : nx.options.find((o) => o.id === this.mapPick);
    if (node === undefined) return 'inert';
    this.run = chooseNode(this.run, node.id); this.hideMap(); this.startMatch(); return 'board';
  }
  stopLeaveOrTake(take) {
    if (!this.stopOn) return;
    if (take && this.stopKind === 'powerup') { const o = stopOffers(this.run); const f = o.entries.find((e) => !e.owned); if (f && o.picksLeft > 0) this.run = takePowerUp(this.run, f.id); }
    this.run = leaveStop(this.run); this.stopOn = false; this.advance();
  }
}

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

/** Checks every invariant of one rendered map. */
function checkView(hud, tag) {
  const v = hud.view;
  const run = hud.run;
  const map = runMap(run);
  const optIds = new Set(v.options.map((o) => o.id));
  assert.equal(v.slots.length, 12, tag);
  for (const s of v.slots) {
    const states = [s.done, s.tap, s.lock].filter(Boolean).length;
    assert.ok(states <= 1, `${tag} ${s.id}: cleared, reachable and locked overlap`);
    assert.equal(s.done, run.visited.includes(s.id), `${tag} ${s.id} done`);
    assert.equal(s.tap, !run.visited.includes(s.id) && optIds.has(s.id), `${tag} ${s.id} reachable = branchNextNodes(last visited)`);
    assert.equal(s.dim, !s.tap, `${tag} ${s.id} dim`);
    assert.equal(s.sel, s.tap && v.pick === s.id, `${tag} ${s.id} selected only if reachable and picked`);
    assert.ok(!s.lock || !s.tap, `${tag} ${s.id}`);
    assert.equal(s.iconKey.endsWith('_dim'), !s.tap, `${tag} ${s.id} icon key`);
    // traits
    const n = s.node;
    assert.deepEqual(s.pips.map((p) => p !== PIP_NONE), [0, 1, 2].map((k) => k < n.rivals.length), `${tag} ${s.id} pip count`);
    n.rivals.forEach((r, k) => assert.equal(s.pips[k], PIP[r.skill], `${tag} ${s.id} pip color`));
    assert.equal(s.full, n.boardSize === 'full');
    assert.equal(s.c2, n.rewardTier >= 2);
    assert.equal(s.c3, n.rewardTier >= 3);
  }
  assert.equal(v.slots.filter((s) => s.sel).length, v.chosen === undefined ? 0 : 1, `${tag} one selection at most`);
  // locked = reachable later from a choice, not a choice itself and not cleared
  const ahead = new Set();
  const st = [...optIds];
  while (st.length) { const cur = st.pop(); const n = map.nodes.find((m) => m.id === cur); for (const l of n.links) if (!ahead.has(l)) { ahead.add(l); st.push(l); } }
  for (const s of v.slots) assert.equal(s.lock, ahead.has(s.id) && !optIds.has(s.id) && !run.visited.includes(s.id), `${tag} ${s.id} lock`);
  // the pawn stands on the last cleared node, which always has a position
  assert.ok(POS[run.mapId][run.visited[run.visited.length - 1]] !== undefined, `${tag} pawn position`);
  // info line
  if (v.chosen === undefined) assert.equal(v.info, 'Choose a dungeon to enter');
  else {
    assert.match(v.info, /^[A-Z][a-z]+: \d rivals? \((\d (sharp|average|weak)(, )?)+\), (short|full) board, \+\d+g$/);
    assert.ok(v.info.endsWith(`, ${v.chosen.boardSize} board, +${branchRewardBonus(v.chosen)}g`));
    assert.ok(v.info.includes(`${v.chosen.rivals.length} ${v.chosen.rivals.length === 1 ? 'rival' : 'rivals'}`));
    for (const skill of ['sharp', 'average', 'weak']) { const c = v.chosen.rivals.filter((r) => r.skill === skill).length; assert.equal(v.info.includes(`${c} ${skill}`), c > 0); }
  }
  assert.equal(v.primaryOn, v.chosen !== undefined);
}

test('MAP_POS and MAP_SLOT_IDS cover every layout node: distinct slots, no overlap, clear of the header and the info/button area, inside 1080 x 2340', () => {
  assert.equal(SLOT_IDS.length, 12);
  assert.equal(new Set(SLOT_IDS).size, 12);
  assert.equal(SLOT_IDS[BOSS_SLOT], 'n6');
  const header = { l: 0, t: 0, r: 1080, b: 220 }, footer = { l: 60, t: 2052, r: 1020, b: 2320 };
  const hit = (a, b) => a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b;
  for (const m of BRANCH_MAP_IDS) {
    const ids = BRANCH_LAYOUTS[m].nodes.map((n) => n.id).sort();
    assert.deepEqual(Object.keys(POS[m]).sort(), ids, `${m} ids`);
    assert.deepEqual([...SLOT_IDS].sort(), ids, `${m} slots`);
    const boxes = SLOT_IDS.map((id) => {
      const boss = id === 'n6';
      const [x, y] = POS[m][id];
      const l = x - (boss ? BOSS_DX : NODE_DX), t = y - (boss ? BOSS_DY : NODE_DY);
      // visible icon core (the 240 / boss 380 square less 10 transparent edge px each side) plus the plaque (236 wide, overlapping the icon base) that is centred under it
      const w = boss ? 380 : 240, ox = boss ? 30 : 25;
      return { id, l: l + ox + 10, t: t + 10, r: l + ox + w - 10, b: t + w - 10, plaque: { l: x - 118, t: t + (boss ? 345 : 202), r: x + 118, b: t + (boss ? 345 : 202) + 56 } };
    });
    for (const a of boxes) {
      assert.ok(a.l >= 0 && a.r <= 1080 && a.t >= 0 && a.b <= 2340, `${m} ${a.id} on screen`);
      assert.ok(a.plaque.l >= 0 && a.plaque.r <= 1080 && a.plaque.b <= footer.t, `${m} ${a.id} plaque on screen and above the info panel`);
      assert.ok(!hit(a, header) && !hit(a, footer), `${m} ${a.id} clear of header and footer`);
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      assert.ok(!hit(boxes[i], boxes[j]), `${m} ${boxes[i].id} overlaps ${boxes[j].id}`);
      assert.ok(!hit(boxes[i].plaque, boxes[j].plaque), `${m} ${boxes[i].id} plaque overlaps ${boxes[j].id} plaque`);
    }
  }
});

test('every map, many seeds, every reachable position: states are exclusive and derived from visited and the links; taps and the button follow the rules', () => {
  let maps = new Set(), forks = 0, gauntletSeen = false, bossSeen = false;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 30; seed++) {
    const rnd = rng(seed * 131 + 7);
    const hud = new Hud(createRun(seed, { mapId }));
    maps.add(hud.run.mapId);
    hud.startMatch();
    let guard = 0;
    while (hud.run.status === 'playing' && guard++ < 50) {
      if (hud.stopOn) {
        assert.ok(!hud.mapOn, 'stop and map together');
        assert.equal(hud.primary(), 'ignored');
        hud.tapNode(rnd() * 12 | 0); assert.equal(hud.mapOn, false);
        hud.stopLeaveOrTake(rnd() < 0.5);
        continue;
      }
      if (hud.mapOn) {
        const tag = `${mapId}#${seed} board ${hud.run.boardIndex}`;
        checkView(hud, tag);
        assert.equal(hud.mapPick, null, `${tag} selection starts empty on a new map`);
        assert.equal(hud.primary(), 'inert', `${tag} Enter dungeon with no selection does nothing`);
        const before = hud.run;
        const opts = hud.view.options.map((o) => o.id);
        if (opts.length > 1) forks++;
        // every non-reachable slot is not tappable
        SLOT_IDS.forEach((id, slot) => { if (!opts.includes(id)) { hud.tapNode(slot); assert.equal(hud.mapPick, null, `${tag} ${id} must not be tappable`); } });
        assert.equal(hud.run, before);
        // tap each choice in turn: exactly that one is selected
        opts.forEach((id) => { hud.tapNode(SLOT_IDS.indexOf(id)); checkView(hud, tag + ' tap ' + id); assert.equal(hud.view.slots.find((s) => s.sel).id, id); assert.equal(hud.run, before, 'selecting changes nothing'); });
        const goId = opts[rnd() * opts.length | 0];
        hud.tapNode(SLOT_IDS.indexOf(goId));
        if (goId === 'gauntlet') gauntletSeen = true;
        if (goId === 'n6') bossSeen = true;
        assert.equal(hud.primary(), 'board');
        assert.equal(hud.mapPick, null, 'selection resets once the run advances');
        assert.ok(hud.run.visited.includes(goId));
        continue;
      }
      hud.winBoard();
    }
    assert.equal(hud.run.status, 'won', `${mapId}#${seed}`);
    assert.ok(hud.boards === 5 || hud.boards === 6);
  }
  assert.equal(maps.size, 3);
  assert.ok(forks > 0 && gauntletSeen && bossSeen);
});

/** Wins the current board and passes any stops, leaving the hud on the next map. */
function nextMap(hud) {
  hud.winBoard();
  for (let g = 0; g < 6 && hud.stopOn; g++) hud.stopLeaveOrTake(false);
  assert.ok(hud.mapOn && hud.view !== null);
}

test('a pick never survives into a different set of choices; a new run starts with no selection', () => {
  const hud = new Hud(createRun(3));
  hud.startMatch();
  nextMap(hud);
  const first = hud.view.options[0].id;
  hud.tapNode(SLOT_IDS.indexOf(first));
  assert.equal(hud.mapPick, first);
  // the run moves on without the map's own reset (as a loaded or re-entered run could): the render drops a pick that is no longer a choice
  hud.run = chooseNode(hud.run, first);
  hud.winBoard();
  for (let g = 0; g < 6 && hud.stopOn; g++) hud.stopLeaveOrTake(false);
  hud.render();
  assert.ok(hud.mapPick === null || hud.view.options.some((o) => o.id === hud.mapPick));
  assert.equal(hud.mapPick, null);
  const fresh = new Hud(createRun(4));
  assert.equal(fresh.mapOn, false);
  assert.equal(fresh.mapPick, null);
  fresh.startMatch();
  assert.equal(fresh.mapOn, false);
  const lost = matchResult(fresh.run, { won: false });
  assert.equal(runNext(lost).kind, 'end');
});

test('boss and gauntlet: the gauntlet is offered only from its row-2 node with the long terms; the boss slot uses the boss box and its pick shows the boss rule line source', () => {
  let gauntletRuns = 0, bossMaps = 0;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 12; seed++) {
    const fork = BRANCH_LAYOUTS[mapId].nodes.find((n) => n.links.includes('gauntlet')).id;
    const hud = new Hud(createRun(seed, { mapId }));
    hud.startMatch();
    for (let g = 0; g < 8 && hud.run.status === 'playing'; g++) {
      nextMap(hud);
      const ids = hud.view.options.map((o) => o.id);
      assert.equal(ids.includes('gauntlet'), hud.run.visited[hud.run.visited.length - 1] === fork, `${mapId}#${seed}`);
      if (ids.includes('gauntlet')) {
        gauntletRuns++;
        const gv = hud.view.slots[11];
        assert.equal(gv.id, 'gauntlet');
        assert.deepEqual(gv.pips, [PIP.sharp, PIP.sharp, PIP.sharp]);
        assert.ok(gv.full && gv.c2 && gv.c3);
        hud.tapNode(11);
        assert.match(hud.view.info, /^Gauntlet: 3 rivals \(3 sharp\), full board, \+\d+g$/);
        assert.equal(hud.view.slots[11].x, POS[mapId].gauntlet[0] - NODE_DX);
        assert.equal(hud.primary(), 'board');
        nextMap(hud);
        assert.ok(hud.view.board.endsWith('of 5'), 'the shortcut route reads five boards');
        break;
      }
      if (ids.includes('n6')) {
        bossMaps++;
        const bv = hud.view.slots[BOSS_SLOT];
        assert.equal(bv.x, POS[mapId].n6[0] - BOSS_DX);
        assert.equal(bv.y, POS[mapId].n6[1] - BOSS_DY);
        assert.ok(bv.full);
        assert.deepEqual(bv.pips, [PIP.sharp, PIP.sharp, PIP_NONE]);
        hud.tapNode(BOSS_SLOT);
        assert.match(hud.view.info, /^Boss: 2 rivals \(2 sharp\), full board, \+\d+g$/);
        assert.equal(hud.primary(), 'board');
        break;
      }
      hud.tapNode(SLOT_IDS.indexOf(ids[0]));
      assert.equal(hud.primary(), 'board');
    }
  }
  assert.ok(gauntletRuns > 0 && bossMaps > 0);
});

// DcHud.ts applyMap pops the locked-ahead stack once per iteration (it once popped inside a find callback and dropped nodes).
test('applyMap locked-ahead walk pops once per iteration, and its sets match an independent per-choice reachability oracle at every run position', () => {
  const body = SRC.slice(SRC.indexOf('const ahead = new Set<string>();'), SRC.indexOf('const views: MapNodeView[]'));
  assert.equal((body.match(/stack\.pop\(\)/g) ?? []).length, 1);
  assert.ok(/const cur = stack\.pop\(\);/.test(body));
  assert.ok(!/\.find\([^)]*stack\.pop\(\)/.test(SRC));
  let positions = 0, wrong = 0, lockedTotal = 0, passedTotal = 0;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 40; seed++) {
    const rnd = rng(seed * 977 + 3);
    const hud = new Hud(createRun(seed, { mapId }));
    hud.startMatch();
    let guard = 0;
    while (hud.run.status === 'playing' && guard++ < 50) {
      if (hud.stopOn) { hud.stopLeaveOrTake(rnd() < 0.5); continue; }
      if (!hud.mapOn) { hud.winBoard(); continue; }
      const run = hud.run, map = runMap(run);
      const opts = runNext(run).options.map((o) => o.id);
      const links = (id) => map.nodes.find((n) => n.id === id).links;
      // oracle: per choice, breadth-first reachability through links (excludes the start itself unless a cycle returns to it)
      const expectLocked = new Set();
      for (const c of opts) {
        const seen = new Set(), q = [...links(c)];
        while (q.length) { const x = q.shift(); if (seen.has(x)) continue; seen.add(x); q.push(...links(x)); }
        for (const x of seen) if (!opts.includes(x) && !run.visited.includes(x)) expectLocked.add(x);
      }
      positions++;
      const got = new Set(hud.view.slots.filter((s) => s.lock).map((s) => s.id));
      const passed = hud.view.slots.filter((s) => !s.lock && !s.tap && !s.done).map((s) => s.id);
      if (got.size !== expectLocked.size || [...got].some((x) => !expectLocked.has(x))) wrong++;
      for (const id of passed) if (expectLocked.has(id)) wrong++;
      lockedTotal += got.size; passedTotal += passed.length;
      hud.tapNode(SLOT_IDS.indexOf(opts[(rnd() * opts.length) | 0]));
      hud.primary();
    }
  }
  console.log(`locked-ahead oracle: positions=${positions} wrong=${wrong} locked=${lockedTotal} passed=${passedTotal}`);
  assert.ok(positions >= 3 * 30 * 4);
  assert.equal(wrong, 0);
});

test('a missing texture changes nothing in the view derivation; copy strings are the ones DcHud.ts carries', () => {
  // dcTexture returns null for keys not in DcAssets.ts: the icon key is the only texture-dependent field here, state logic never reads it.
  assert.ok(SRC.includes("BUILD_STAMP = '2026-12-05-lesson3p-2'"));
  assert.ok(SRC.includes("vm.mapInfo = 'Choose a dungeon to enter'"));
  assert.ok(SRC.includes("vm.mapPrimaryText = 'Enter dungeon'"));
  const hud = new Hud(matchResult(createRun(1), { won: true }));
  hud.openMap();
  assert.equal(hud.view.info, 'Choose a dungeon to enter');
  assert.equal(hud.view.primaryOn, false);
  assert.equal(hud.view.board, 'Board 2 of 6');
});
