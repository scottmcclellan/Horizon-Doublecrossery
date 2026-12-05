import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RAW_GAME_DATA } from '../scripts/core/gameData.ts';
import {
  BRANCH_MAP_IDS, BRANCH_ICON_POOL, BRANCH_BOSS_ICONS, BRANCH_BOARD_LEN, BRANCH_BONUS_BASE, BRANCH_BONUS_PER_POINT, BRANCH_LAYOUTS,
  generateBranchMap, branchNextNodes, branchRewardBonus, branchDifficulty, branchRewardTier, branchBoardLen,
} from '../scripts/core/runData.ts';

const SEEDS = 300;
const ROW_SIZES = [1, 2, 2, 3, 2, 1];
const personas = Object.keys(RAW_GAME_DATA.personas);
const skills = new Set(['weak', 'average', 'sharp']);
const tuple = (n) => JSON.stringify([n.rivals.map((r) => r.skill), n.boardSize, n.rewardTier]);
const byId = (m) => new Map(m.nodes.map((n) => [n.id, n]));
function routes(m) {
  const out = [];
  const walk = (id, path) => {
    const p = [...path, id];
    const nx = branchNextNodes(m, id);
    if (nx.length === 0) out.push(p); else nx.forEach((n) => walk(n, p));
  };
  branchNextNodes(m, null).forEach((s) => walk(s, []));
  return out;
}
function each(fn) {
  for (const id of BRANCH_MAP_IDS) for (let seed = 1; seed <= SEEDS; seed++) fn(id, seed, generateBranchMap(id, seed));
}

test('one skill type: runData declares no BranchRivalSkill (RivalSkill comes from data.ts)', async () => {
  const { readFileSync } = await import('node:fs');
  assert.ok(!/BranchRivalSkill/.test(readFileSync('scripts/core/runData.ts', 'utf8')));
});

test('shape: 12 nodes, rows 1,2,2,3,2,1 plus one gauntlet, upward links, shortcut', () => {
  each((id, seed, m) => {
    assert.equal(m.nodes.length, 12);
    const g = m.nodes.filter((n) => n.gauntlet);
    assert.equal(g.length, 1);
    const main = m.nodes.filter((n) => !n.gauntlet);
    for (let r = 1; r <= 6; r++) assert.equal(main.filter((n) => n.row === r).length, ROW_SIZES[r - 1]);
    const map = byId(m);
    let toGauntlet = 0;
    for (const n of main) {
      for (const l of n.links) {
        const t = map.get(l);
        assert.ok(t, `${id} link ${l}`);
        if (t.gauntlet) { toGauntlet++; assert.equal(n.row, 2); continue; }
        assert.equal(t.row, n.row + 1);
      }
      if (n.boss) assert.equal(n.links.length, 0);
      else if (!n.links.some((l) => map.get(l).gauntlet)) assert.ok(n.links.length >= 1 && n.links.length <= 2, `${id} ${n.id}`);
      else assert.ok(n.links.length >= 1 && n.links.length <= 3);
    }
    assert.equal(toGauntlet, 1);
    assert.equal(g[0].links.length, 1);
    assert.equal(map.get(g[0].links[0]).row, 5);
    // reachability
    const seen = new Set();
    const st = [m.startId];
    while (st.length) { const x = st.pop(); if (seen.has(x)) continue; seen.add(x); st.push(...map.get(x).links); }
    assert.equal(seen.size, 12);
    for (const n of m.nodes) {
      const s2 = new Set(); const k = [n.id];
      while (k.length) { const x = k.pop(); if (s2.has(x)) continue; s2.add(x); k.push(...map.get(x).links); }
      assert.ok(s2.has(m.bossId), `${id} ${n.id} reaches boss`);
    }
  });
});

test('shape: three layouts differ from each other', () => {
  const sig = (id) => JSON.stringify(BRANCH_LAYOUTS[id].nodes.map((n) => [n.id, n.links]));
  assert.equal(new Set(BRANCH_MAP_IDS.map(sig)).size, 3);
});

test('routes: 6 nodes without gauntlet, 5 through it, several routes, edge cases', () => {
  for (const id of BRANCH_MAP_IDS) {
    for (let seed = 1; seed <= 20; seed++) {
      const m = generateBranchMap(id, seed);
      const rs = routes(m);
      assert.ok(rs.length > 1);
      let viaG = 0;
      for (const r of rs) {
        assert.equal(r[0], m.startId);
        assert.equal(r[r.length - 1], m.bossId);
        if (r.includes('gauntlet')) { viaG++; assert.equal(r.length, 5); } else assert.equal(r.length, 6);
      }
      assert.ok(viaG >= 1);
      assert.deepEqual(branchNextNodes(m, null), [m.startId]);
      assert.deepEqual(branchNextNodes(m, m.bossId), []);
    }
  }
});

test('unknown node id: report behaviour (documented: throws)', () => {
  const m = generateBranchMap('forest', 1);
  assert.throws(() => branchNextNodes(m, 'nope'), /no node/);
});

test('fixed nodes: start, boss, gauntlet', () => {
  each((id, seed, m) => {
    const map = byId(m);
    const s = map.get(m.startId), b = map.get(m.bossId), g = map.get('gauntlet');
    assert.deepEqual(s.rivals.map((r) => r.skill), ['weak', 'weak']);
    assert.equal(s.boardSize, 'full'); assert.equal(s.rewardTier, 1);
    assert.deepEqual(b.rivals.map((r) => r.skill), ['sharp', 'sharp', 'average'], 'boss: 3 rivals (4 players)');
    assert.equal(b.boardSize, 'full'); assert.equal(b.rewardTier, 3);
    assert.equal(b.icon, BRANCH_BOSS_ICONS[id]);
    assert.ok(g.rivals.every((r) => r.skill === 'sharp'));
    assert.equal(g.rewardTier, 3);
  });
  assert.deepEqual(BRANCH_BOSS_ICONS, { forest: 'boss_horned_throne', desert: 'boss_serpent_tomb', mountain: 'boss_ice_citadel' });
});

test('boss is 3 rivals (8 points, bonus 10) and strictly harder than every node but the gauntlet', () => {
  each((id, seed, m) => {
    const b = byId(m).get(m.bossId);
    assert.equal(b.rivals.length, 3);
    assert.equal(branchDifficulty(b.rivals), 8);
    assert.equal(branchRewardBonus(b), 10);
    for (const n of m.nodes) {
      if (n === b) continue;
      if (n.gauntlet) { assert.equal(branchDifficulty(n.rivals), 9); assert.equal(branchRewardBonus(n), 11); assert.ok(branchDifficulty(n.rivals) > branchDifficulty(b.rivals)); }
      else { assert.ok(branchDifficulty(b.rivals) > branchDifficulty(n.rivals), `${id} ${seed} ${n.id}`); assert.ok(branchRewardBonus(b) > branchRewardBonus(n)); }
    }
  });
});

test('traits: rivals, personas, board, tier, bonus', () => {
  each((id, seed, m) => {
    for (const n of m.nodes) {
      assert.ok(n.rivals.length >= 1 && n.rivals.length <= 3);
      for (const r of n.rivals) { assert.ok(skills.has(r.skill)); assert.ok(personas.includes(r.persona), r.persona); }
      assert.equal(n.boardSize, 'full', 'no short boards');
      assert.equal(branchBoardLen(n), 20, 'every dungeon is 20 spaces');
      assert.equal(branchBoardLen(n), BRANCH_BOARD_LEN[n.boardSize]);
      assert.ok([1, 2, 3].includes(n.rewardTier));
      assert.equal(n.rewardTier, branchRewardTier(branchDifficulty(n.rivals)));
      assert.equal(branchRewardBonus(n), BRANCH_BONUS_BASE + BRANCH_BONUS_PER_POINT * branchDifficulty(n.rivals));
    }
  });
  assert.equal(BRANCH_BONUS_BASE, 2); assert.equal(BRANCH_BONUS_PER_POINT, 1);
  const byDiff = new Map();
  each((id, seed, m) => { for (const n of m.nodes) byDiff.set(branchDifficulty(n.rivals), branchRewardBonus(n)); });
  const ds = [...byDiff.keys()].sort((a, b) => a - b);
  for (let i = 1; i < ds.length; i++) assert.ok(byDiff.get(ds[i]) > byDiff.get(ds[i - 1]), 'bonus strictly increases with difficulty');
  let prev = 0;
  for (let d = 0; d <= 20; d++) { const t = branchRewardTier(d); assert.ok(t >= prev); prev = t; }
});

test('difficulty counts rivals only; tier shares and sibling bonuses (300 seeds x 3 maps)', () => {
  const tiers = { 1: 0, 2: 0, 3: 0 }; let nonStart = 0, choices = 0, identical = 0, sameBonusAndTier = 0;
  each((id, seed, m) => {
    const map = byId(m);
    for (const n of m.nodes) {
      assert.equal(n.boardSize, 'full');
      assert.equal(branchBoardLen(n), 20);
      assert.equal(branchDifficulty(n.rivals), n.rivals.reduce((a, r) => a + { weak: 1, average: 2, sharp: 3 }[r.skill], 0));
      if (n.row > 1) { tiers[n.rewardTier]++; nonStart++; }
      if (n.links.length > 1) {
        choices++;
        const kids = n.links.map((l) => map.get(l));
        const sig = (k) => JSON.stringify([k.rivals.map((r) => r.skill), branchRewardBonus(k)]);
        if (new Set(kids.map(sig)).size < kids.length) identical++;
        if (new Set(kids.map((k) => `${k.rewardTier}:${branchRewardBonus(k)}`)).size < kids.length) sameBonusAndTier++;
      }
    }
  });
  for (const t of [1, 2, 3]) assert.ok(tiers[t] / nonStart >= 0.2, `tier ${t} share ${tiers[t] / nonStart}`);
  assert.equal(identical, 0, 'no choice offers identical rivals+bonus');
  assert.equal(sameBonusAndTier, 0, 'siblings at a choice always differ in bonus');
  console.log(`# tier shares ${[1, 2, 3].map((t) => (100 * tiers[t] / nonStart).toFixed(1) + '%').join(' / ')}; choices ${choices}; identical rivals+bonus ${identical}`);
  // monotonic: strictly harder rival lineup never pays less
  const ladder = ['weak', 'average', 'sharp'];
  for (let i = 0; i < ladder.length - 1; i++) {
    const lo = [{ persona: 'x', skill: ladder[i] }, { persona: 'x', skill: 'weak' }], hi = [{ persona: 'x', skill: ladder[i + 1] }, { persona: 'x', skill: 'weak' }];
    assert.ok(branchRewardBonus({ rivals: hi }) > branchRewardBonus({ rivals: lo }));
    assert.ok(branchRewardTier(branchDifficulty(hi)) >= branchRewardTier(branchDifficulty(lo)));
  }
});

test('real choices: rows with several nodes never uniform; report same-parent identical alternatives', () => {
  let identicalPairs = 0, pairs = 0;
  each((id, seed, m) => {
    const map = byId(m);
    for (let r = 2; r <= 5; r++) {
      const row = m.nodes.filter((n) => n.row === r && !n.gauntlet);
      if (row.length > 1) assert.ok(new Set(row.map(tuple)).size > 1, `${id} seed ${seed} row ${r}`);
    }
    for (const n of m.nodes) {
      const kids = n.links.map((l) => map.get(l));
      for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
        pairs++; if (tuple(kids[i]) === tuple(kids[j])) identicalPairs++;
      }
    }
  });
  console.log(`# same-parent alternative pairs: ${pairs}, identical in all three traits: ${identicalPairs} (${3 * SEEDS} maps)`);
});

test('balance facts (reported, not asserted)', () => {
  const tiers = { 1: 0, 2: 0, 3: 0 }; const diffSum = {}; const diffN = {};
  each((id, seed, m) => {
    for (const n of m.nodes) {
      const d = branchDifficulty(n.rivals);
      diffSum[n.row] = (diffSum[n.row] ?? 0) + d; diffN[n.row] = (diffN[n.row] ?? 0) + 1;
      if (n.row > 1 && n.row < 6 && !n.gauntlet) tiers[n.rewardTier]++;
    }
  });
  const means = Object.keys(diffSum).map((r) => `row${r}=${(diffSum[r] / diffN[r]).toFixed(2)}`).join(' ');
  console.log(`# tiers over non-fixed nodes: ${JSON.stringify(tiers)}; mean difficulty ${means}`);
});

test('icons: unique per map, no boss icon on non-boss nodes', () => {
  each((id, seed, m) => {
    const icons = m.nodes.map((n) => n.icon);
    assert.equal(new Set(icons).size, icons.length, `${id} ${seed}`);
    const bossIcons = new Set(Object.values(BRANCH_BOSS_ICONS));
    for (const n of m.nodes) {
      if (!n.boss) { assert.ok(!bossIcons.has(n.icon)); assert.ok(n.gauntlet || BRANCH_ICON_POOL.includes(n.icon)); }
      if (n.gauntlet) assert.equal(n.icon, 'gauntlet');
      else if (n.id === m.startId) assert.equal(n.icon, 'cave');
      else if (!n.boss) assert.notEqual(n.icon, 'cave');
    }
    assert.ok(!BRANCH_ICON_POOL.includes('gauntlet'));
  });
});

test('determinism: same input deep-equal, different seeds differ, no Math.random/Date in block', () => {
  for (const id of BRANCH_MAP_IDS) {
    assert.deepEqual(generateBranchMap(id, 42), generateBranchMap(id, 42));
    const set = new Set(); for (let s = 1; s <= 30; s++) set.add(JSON.stringify(generateBranchMap(id, s)));
    assert.ok(set.size > 20);
    assert.notDeepEqual(generateBranchMap(id, 1), generateBranchMap(id, 2));
  }
  const src = readFileSync(new URL('../scripts/core/runData.ts', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('Branching run map'));
  assert.ok(block.length > 1000);
  assert.ok(!/Math\.random|Date\b/.test(block.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')));
});
