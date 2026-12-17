import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CREATURE_LOOPS } from '../scripts/Creatures/data/creatureLoops.ts';

// Shape checks for every CREATURE_LOOPS entry, a data-fidelity check of the spider against the Blender export
// (design-docs is not in git, so that part skips when the JSON is absent), and the animator's interpolation
// maths lifted from the source text (the component itself needs the Horizon runtime).

const JSON_URL = new URL('../design-docs/tiles/models/spider-parts/spider_keyframes.json', import.meta.url);
const haveJson = fs.existsSync(JSON_URL);
const ELF_URL = new URL('../design-docs/tiles/models/dark-elf-parts/darkelf_keyframes.json', import.meta.url);
const haveElf = fs.existsSync(ELF_URL);
const BASI_URL = new URL('../design-docs/tiles/models/basilisk-parts/basilisk_keyframes.json', import.meta.url);
const haveBasi = fs.existsSync(BASI_URL);
const GOB_URL = new URL('../design-docs/tiles/models/goblin-parts/goblin_keyframes.json', import.meta.url);
const haveGob = fs.existsSync(GOB_URL);
const WYRM_URL = new URL('../design-docs/tiles/models/wyrm-parts/wyrm_keyframes.json', import.meta.url);
const haveWyrm = fs.existsSync(WYRM_URL);
const LICH_URL = new URL('../design-docs/tiles/models/lich-parts/lich_keyframes.json', import.meta.url);
const haveLich = fs.existsSync(LICH_URL);
const SLIME_URL = new URL('../design-docs/tiles/models/slime-parts/slime_keyframes.json', import.meta.url);
const haveSlime = fs.existsSync(SLIME_URL);
const SHRINE_URL = new URL('../design-docs/tiles/models/shrine-guardians-parts/shrineguardians_keyframes.json', import.meta.url);
const haveShrine = fs.existsSync(SHRINE_URL);
const THIEF_URL = new URL('../design-docs/tiles/models/thief-parts/thief_keyframes.json', import.meta.url);
const haveThief = fs.existsSync(THIEF_URL);
const VAMP_URL = new URL('../design-docs/tiles/models/vampire-parts/vampire_keyframes.json', import.meta.url);
const haveVamp = fs.existsSync(VAMP_URL);
const WIZ_URL = new URL('../design-docs/tiles/models/wizard-parts/wizard_keyframes.json', import.meta.url);
const haveWiz = fs.existsSync(WIZ_URL);
const src = fs.readFileSync(new URL('../scripts/Creatures/CreatureLoopAnimator.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const finite = (a) => a.every((n) => typeof n === 'number' && Number.isFinite(n));
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, msg + ': ' + a + ' vs ' + b);

test('CREATURE_LOOPS has the spider and darkelf entries', () => {
  assert.ok(CREATURE_LOOPS.spider);
  assert.ok(CREATURE_LOOPS.darkelf);
  assert.ok(Object.keys(CREATURE_LOOPS).length >= 1);
});

for (const [name, loop] of Object.entries(CREATURE_LOOPS)) {
  test(name + ': table is well formed', () => {
    const n = loop.times.length;
    assert.ok(n >= 2, 'at least two keys');
    assert.ok(Number.isFinite(loop.seconds) && loop.seconds > 0);
    assert.ok(finite(loop.times));
    assert.equal(loop.times[0], 0);
    assert.equal(loop.times[n - 1], loop.seconds);
    for (let i = 1; i < n; i++) assert.ok(loop.times[i] > loop.times[i - 1], 'times strictly increasing at ' + i);

    assert.equal(new Set(loop.pivots).size, loop.pivots.length, 'no duplicate pivots');
    assert.equal(new Set(loop.posPivots).size, loop.posPivots.length, 'no duplicate posPivots');
    for (const p of loop.posPivots) assert.ok(loop.pivots.includes(p), p + ' in pivots');

    assert.equal(loop.rot.length, loop.pivots.length, 'one rot track per pivot');
    assert.equal(loop.pos.length, loop.posPivots.length, 'one pos track per posPivot');
    loop.rot.forEach((a, i) => {
      if (a.length === 0) return; // static pivot: holds rest
      assert.ok(finite(a), 'rot finite ' + loop.pivots[i]);
      assert.equal(a.length, 4 * n, 'rot length ' + loop.pivots[i]);
      for (let k = 0; k < n; k++) {
        const len = Math.hypot(a[4 * k], a[4 * k + 1], a[4 * k + 2], a[4 * k + 3]);
        near(len, 1, 1e-3, 'unit quat ' + loop.pivots[i] + ' key ' + k);
      }
      for (let c = 0; c < 4; c++) near(a[c], a[4 * (n - 1) + c], 1e-3, 'rot loop closes ' + loop.pivots[i]);
    });
    loop.pos.forEach((a, i) => {
      assert.ok(finite(a), 'pos finite ' + loop.posPivots[i]);
      assert.equal(a.length, 3 * n, 'pos length ' + loop.posPivots[i]);
      for (let c = 0; c < 3; c++) near(a[c], a[3 * (n - 1) + c], 1e-3, 'pos loop closes ' + loop.posPivots[i]);
    });
  });
}

test('spider matches spider_keyframes.json', { skip: haveJson ? false : 'design-docs spider export not present (design-docs is not in git)' }, () => {
  const L = JSON.parse(fs.readFileSync(JSON_URL, 'utf8')).loops.Idle_subtle;
  const s = CREATURE_LOOPS.spider;
  assert.equal(s.seconds, L.seconds);
  assert.equal(s.times.length, L.keys.length);
  assert.equal(s.times.length, 31);
  const names = Object.keys(L.keys[0].quat);
  assert.deepEqual(s.pivots, names);
  assert.equal(names.length, 13);
  assert.deepEqual(s.posPivots, Object.keys(L.keys[0].pos));
  assert.deepEqual(s.posPivots, ['thorax']);
  L.keys.forEach((key, k) => {
    near(s.times[k], key.t, 1e-4, 'time ' + k);
    names.forEach((p, i) => {
      for (let c = 0; c < 4; c++) near(s.rot[i][4 * k + c], key.quat[p][c], 1e-4, 'rot ' + p + ' key ' + k + ' comp ' + c);
    });
    s.posPivots.forEach((p, i) => {
      for (let c = 0; c < 3; c++) near(s.pos[i][3 * k + c], key.pos[p][c], 1e-4, 'pos ' + p + ' key ' + k + ' comp ' + c);
    });
  });
});

test('darkelf matches darkelf_keyframes.json', { skip: haveElf ? false : 'design-docs dark elf export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(ELF_URL, 'utf8'));
  const e = CREATURE_LOOPS.darkelf;
  assert.equal(e.seconds, J.loop.seconds);
  assert.equal(e.times.length, J.loop.times.length);
  assert.equal(e.times.length, 47);
  assert.deepEqual(e.pivots, J.pivots);
  assert.equal(e.pivots.length, 11);
  assert.deepEqual(e.pivots.filter((_, i) => e.rot[i].length === 0), ['throne', 'pelvis', 'arm_L', 'arm_R', 'leg_R']);
  assert.deepEqual(e.pivots.filter((_, i) => e.rot[i].length === 4 * 47), ['torso', 'head', 'fingers_L', 'fingers_R', 'thigh_L', 'shin_L']);
  e.pos.forEach((a, i) => assert.equal(a.length, 3 * 47, 'pos length ' + e.posPivots[i]));
  assert.deepEqual(e.posPivots, J.pos_pivots);
  assert.deepEqual(e.posPivots, ['torso', 'head']);
  e.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  e.pivots.forEach((p, i) => {
    assert.equal(e.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    e.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
  e.posPivots.forEach((p, i) => {
    assert.equal(e.pos[i].length, J.loop.pos[i].length, 'pos length ' + p);
    e.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});

test('basilisk matches basilisk_keyframes.json', { skip: haveBasi ? false : 'design-docs basilisk export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(BASI_URL, 'utf8'));
  const b = CREATURE_LOOPS.basilisk;
  assert.equal(b.seconds, J.loop.seconds);
  assert.equal(b.seconds, 6);
  assert.equal(b.times.length, J.loop.times.length);
  assert.equal(b.times.length, 37);
  assert.deepEqual(b.pivots, J.pivots);
  assert.deepEqual(b.pivots, ['body', 'neck', 'head', 'jaw', 'foreleg_R', 'tail2', 'tail3', 'tail4', 'tail5']);
  assert.deepEqual(b.posPivots, []);
  assert.deepEqual(b.pos, []);
  assert.deepEqual(b.pivots.filter((_, i) => b.rot[i].length === 0), ['body', 'jaw', 'tail2', 'tail3']);
  assert.deepEqual(b.pivots.filter((_, i) => b.rot[i].length === 4 * 37), ['neck', 'head', 'foreleg_R', 'tail4', 'tail5']);
  b.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  b.pivots.forEach((p, i) => {
    assert.equal(b.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    b.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
});

test('goblin matches goblin_keyframes.json', { skip: haveGob ? false : 'design-docs goblin export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(GOB_URL, 'utf8'));
  const g = CREATURE_LOOPS.goblin;
  assert.equal(g.seconds, J.loop.seconds);
  assert.equal(g.seconds, 5);
  assert.equal(g.times.length, J.loop.times.length);
  assert.equal(g.times.length, 58);
  assert.deepEqual(g.pivots, J.pivots);
  assert.equal(g.pivots.length, 16);
  assert.deepEqual(g.posPivots, J.pos_pivots);
  assert.deepEqual(g.posPivots, ['pelvis', 'torso']);
  assert.deepEqual(g.pivots.filter((_, i) => g.rot[i].length === 0), ['feet']);
  assert.equal(g.pivots.filter((_, i) => g.rot[i].length === 4 * 58).length, 15);
  g.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  g.pivots.forEach((p, i) => {
    assert.equal(g.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    g.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
  g.posPivots.forEach((p, i) => {
    assert.equal(g.pos[i].length, 3 * 58, 'pos length ' + p);
    g.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});

test('wyrm matches wyrm_keyframes.json', { skip: haveWyrm ? false : 'design-docs wyrm export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(WYRM_URL, 'utf8'));
  const w = CREATURE_LOOPS.wyrm;
  assert.equal(w.seconds, J.loop.seconds);
  assert.equal(w.seconds, 6);
  assert.equal(w.times.length, J.loop.times.length);
  assert.equal(w.times.length, 82);
  assert.deepEqual(w.pivots, J.pivots);
  assert.deepEqual(w.pivots, ['body', 'neck1', 'neck2', 'head', 'jaw', 'tail5', 'tail6']);
  assert.deepEqual(w.posPivots, []);
  assert.deepEqual(w.pos, []);
  assert.deepEqual(w.pivots.filter((_, i) => w.rot[i].length === 0), ['body', 'jaw']);
  assert.deepEqual(w.pivots.filter((_, i) => w.rot[i].length === 4 * 82), ['neck1', 'neck2', 'head', 'tail5', 'tail6']);
  const steps = new Set(w.times.slice(1).map((t, k) => Math.round((t - w.times[k]) * 1e3)));
  assert.ok(steps.size > 1, 'key times are non-uniform');
  w.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  w.pivots.forEach((p, i) => {
    assert.equal(w.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    w.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
});

test('lich matches lich_keyframes.json', { skip: haveLich ? false : 'design-docs lich export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(LICH_URL, 'utf8'));
  const l = CREATURE_LOOPS.lich;
  assert.equal(l.seconds, J.loop.seconds);
  assert.equal(l.seconds, 6);
  assert.equal(l.times.length, J.loop.times.length);
  assert.equal(l.times.length, 65);
  assert.deepEqual(l.pivots, J.pivots);
  assert.deepEqual(l.pivots, ['pelvis', 'leg_L', 'leg_R', 'torso', 'head', 'upperarm_L', 'forearm_L', 'hand_L', 'fingers1_L', 'fingers2_L', 'upperarm_R', 'forearm_R', 'hand_R']);
  assert.deepEqual(l.posPivots, J.pos_pivots);
  assert.deepEqual(l.posPivots, ['pelvis', 'torso', 'head']);
  assert.equal(l.pivots.filter((_, i) => l.rot[i].length === 0).length, 0, 'no empty rot tracks');
  assert.equal(l.pivots.filter((_, i) => l.rot[i].length === 4 * 65).length, 13);
  l.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  l.pivots.forEach((p, i) => {
    assert.equal(l.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    l.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
  l.posPivots.forEach((p, i) => {
    assert.equal(l.pos[i].length, 3 * 65, 'pos length ' + p);
    l.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});

test('slime matches slime_keyframes.json', { skip: haveSlime ? false : 'design-docs slime export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(SLIME_URL, 'utf8'));
  const l = CREATURE_LOOPS.slime;
  assert.equal(l.seconds, J.loop.seconds);
  assert.equal(l.seconds, 4);
  assert.equal(l.times.length, J.loop.times.length);
  assert.equal(l.times.length, 25);
  assert.deepEqual(l.pivots, J.pivots);
  assert.deepEqual(l.pivots, ['base', 'lower_a', 'lower_b', 'middle_a', 'middle_b', 'upper_a', 'upper_b', 'crown_a', 'crown_b', 'dome']);
  assert.deepEqual(l.posPivots, J.pos_pivots);
  assert.deepEqual(l.posPivots, ['lower_a', 'lower_b', 'middle_a', 'middle_b', 'upper_a', 'upper_b', 'crown_a', 'crown_b', 'dome']);
  assert.deepEqual(l.pivots.filter((_, i) => l.rot[i].length === 0), ['base']);
  assert.equal(l.pivots.filter((_, i) => l.rot[i].length === 4 * 25).length, 9);
  l.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  l.pivots.forEach((p, i) => {
    assert.equal(l.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    l.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
  l.posPivots.forEach((p, i) => {
    assert.equal(l.pos[i].length, 3 * 25, 'pos length ' + p);
    l.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});

test('shrineguardians matches shrineguardians_keyframes.json', { skip: haveShrine ? false : 'design-docs shrine guardians export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(SHRINE_URL, 'utf8'));
  const l = CREATURE_LOOPS.shrineguardians;
  assert.equal(l.seconds, J.loop.seconds);
  assert.equal(l.seconds, 4);
  assert.equal(l.times.length, J.loop.times.length);
  assert.equal(l.times.length, 31);
  assert.deepEqual(l.pivots, J.pivots);
  assert.deepEqual(l.pivots, ['base', 'orb']);
  assert.deepEqual(l.posPivots, J.pos_pivots);
  assert.deepEqual(l.posPivots, ['orb']);
  assert.deepEqual(l.rot, [[], []]);
  l.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  l.posPivots.forEach((p, i) => {
    assert.equal(l.pos[i].length, 3 * 31, 'pos length ' + p);
    l.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});

// ---- interpolation lifted from the animator source ----
function method(name) {
  const m = src.match(new RegExp('private ' + name + '\\(([^)]*)\\): void \\{([\\s\\S]*?)\\n  \\}\\n'));
  assert.ok(m, name + ' found');
  return { params: m[1].split(',').map((p) => p.split(':')[0].trim()), body: m[2] };
}
const sr = method('sampleRot');
const sampleRotFn = new Function(...sr.params, sr.body);
const seg = src.match(/(let k = 0;[\s\S]*?const f = [^\n]*;)/);
assert.ok(seg, 'segment search found');
const segFn = new Function('t', 'times', seg[1] + '\nreturn {k, f};');
const posSeg = src.match(/(const o0 = a\.length === 3[\s\S]*?let pz = [^\n]*;)/);
assert.ok(posSeg, 'pos sampling found');
const posFn = new Function('a', 'k', 'f', posSeg[1] + '\nreturn [px, py, pz];');
const wrapLines = src.match(/this\.time %= loop\.seconds;\n\s*if \(this\.time < 0\) this\.time \+= loop\.seconds;/);
assert.ok(wrapLines, 'wrap lines present');

function rotAt(loop, i, t) {
  const { k, f } = segFn(t, loop.times);
  let out;
  sampleRotFn.call({ setRot: (_n, x, y, z, w) => { out = [x, y, z, w]; } }, loop.pivots[i], loop.rot[i], k, f);
  return out;
}

test('interpolation hits the keys, blends mid-way, and closes at the wrap', () => {
  const loop = CREATURE_LOOPS.spider;
  const n = loop.times.length;
  for (let i = 0; i < loop.pivots.length; i++) {
    const a = loop.rot[i];
    for (let k = 0; k < n - 1; k++) {
      const at = rotAt(loop, i, loop.times[k]);
      for (let c = 0; c < 4; c++) near(at[c], a[4 * k + c], 1e-9 + 1e-3, 'key ' + k);
      const mid = rotAt(loop, i, (loop.times[k] + loop.times[k + 1]) / 2);
      const len = Math.hypot(...mid);
      near(len, 1, 1e-9, 'mid unit');
      // mid-way lies between the neighbours: dot with each is at least their mutual dot
      const q0 = a.slice(4 * k, 4 * k + 4), q1 = a.slice(4 * k + 4, 4 * k + 8);
      const d = (u, v) => Math.abs(u.reduce((s, x, j) => s + x * v[j], 0));
      assert.ok(d(mid, q0) >= d(q0, q1) - 2e-3 && d(mid, q1) >= d(q0, q1) - 2e-3, 'mid between keys ' + k);
    }
    // time just under the loop length approaches the last key (== first key)
    const end = rotAt(loop, i, loop.seconds - 1e-9);
    for (let c = 0; c < 4; c++) near(end[c], a[c], 1e-3, 'wrap ' + loop.pivots[i]);
    // exactly t == seconds is clamped to the last key
    const atEnd = rotAt(loop, i, loop.seconds);
    for (let c = 0; c < 4; c++) near(atEnd[c], a[4 * (n - 1) + c], 1e-3, 'end ' + loop.pivots[i]);
  }
  // position: key, midpoint, wrap
  const p = loop.pos[0];
  const key3 = segFn(loop.times[3], loop.times);
  const p3 = posFn(p, key3.k, key3.f);
  for (let c = 0; c < 3; c++) near(p3[c], p[9 + c], 1e-9, 'pos key 3');
  const m = segFn((loop.times[3] + loop.times[4]) / 2, loop.times);
  const pm = posFn(p, m.k, m.f);
  for (let c = 0; c < 3; c++) near(pm[c], (p[9 + c] + p[12 + c]) / 2, 1e-9, 'pos mid');
});

test('shortest-path flip: opposite-sign neighbours blend without passing through zero', () => {
  let out;
  sampleRotFn.call({ setRot: (_n, x, y, z, w) => { out = [x, y, z, w]; } }, 'p', [0, 0, 0, 1, 0, 0, 0, -1], 0, 0.5);
  near(Math.hypot(...out), 1, 1e-9, 'unit');
  near(Math.abs(out[3]), 1, 1e-9, 'stays at identity');
});

test('constant (single-key) track and zero-length guard', () => {
  let out;
  sampleRotFn.call({ setRot: (_n, x, y, z, w) => { out = [x, y, z, w]; } }, 'p', [0, 0.6, 0, 0.8], 7, 0.3);
  near(out[1], 0.6, 1e-9, 'y'); near(out[3], 0.8, 1e-9, 'w');
});

test('thief matches thief_keyframes.json', { skip: haveThief ? false : 'design-docs thief export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(THIEF_URL, 'utf8'));
  const l = CREATURE_LOOPS.thief;
  assert.equal(l.seconds, J.loop.seconds);
  assert.equal(l.seconds, 5);
  assert.equal(l.times.length, J.loop.times.length);
  assert.equal(l.times.length, 51);
  assert.deepEqual(l.pivots, J.pivots);
  assert.deepEqual(l.pivots, ['sack', 'legs', 'pelvis', 'torso', 'head', 'cloak', 'upperarm_L', 'forearm_L', 'hand_L', 'upperarm_R', 'forearm_R', 'hand_R', 'coin']);
  assert.deepEqual(l.posPivots, J.pos_pivots);
  assert.deepEqual(l.posPivots, ['pelvis', 'torso', 'coin']);
  assert.deepEqual(l.pivots.filter((_, i) => l.rot[i].length === 0), ['sack', 'legs', 'pelvis']);
  assert.equal(l.pivots.filter((_, i) => l.rot[i].length === 4 * 51).length, 10);
  l.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  l.pivots.forEach((p, i) => {
    assert.equal(l.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    l.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
  l.posPivots.forEach((p, i) => {
    assert.equal(l.pos[i].length, 3 * 51, 'pos length ' + p);
    l.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});

test('vampire matches vampire_keyframes.json', { skip: haveVamp ? false : 'design-docs vampire export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(VAMP_URL, 'utf8'));
  const l = CREATURE_LOOPS.vampire;
  assert.equal(l.seconds, J.loop.seconds);
  assert.equal(l.seconds, 5);
  assert.equal(l.times.length, J.loop.times.length);
  assert.equal(l.times.length, 31);
  assert.deepEqual(l.pivots, J.pivots);
  assert.deepEqual(l.pivots, ['coffin', 'lid', 'torso', 'head', 'jaw', 'collar_L', 'collar_R', 'upperarm_L', 'forearm_L', 'fingers_L', 'upperarm_R', 'forearm_R', 'hand_R', 'fingers_R']);
  assert.deepEqual(l.posPivots, J.pos_pivots);
  assert.deepEqual(l.posPivots, ['torso', 'head']);
  assert.deepEqual(l.pivots.filter((_, i) => l.rot[i].length === 0), ['coffin']);
  assert.equal(l.pivots.filter((_, i) => l.rot[i].length === 4 * 31).length, 13);
  l.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  l.pivots.forEach((p, i) => {
    assert.equal(l.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    l.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
  l.posPivots.forEach((p, i) => {
    assert.equal(l.pos[i].length, 3 * 31, 'pos length ' + p);
    l.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});

test('wizard matches wizard_keyframes.json', { skip: haveWiz ? false : 'design-docs wizard export not present (design-docs is not in git)' }, () => {
  const J = JSON.parse(fs.readFileSync(WIZ_URL, 'utf8'));
  const l = CREATURE_LOOPS.wizard;
  assert.equal(l.seconds, J.loop.seconds);
  assert.equal(l.seconds, 4);
  assert.equal(l.times.length, J.loop.times.length);
  assert.equal(l.times.length, 59);
  assert.deepEqual(l.pivots, J.pivots);
  assert.deepEqual(l.pivots, ['base', 'torso', 'head', 'beard', 'hat_tip', 'arm_L', 'forearm_L', 'imp', 'imp_wing_L', 'imp_wing_R', 'arm_R', 'forearm_R', 'hand_R', 'fingers_R']);
  assert.deepEqual(l.posPivots, J.pos_pivots);
  assert.deepEqual(l.posPivots, ['torso', 'head', 'imp']);
  assert.deepEqual(l.pivots.filter((_, i) => l.rot[i].length === 0), ['base']);
  assert.equal(l.pivots.filter((_, i) => l.rot[i].length === 4 * 59).length, 13);
  l.times.forEach((t, k) => near(t, J.loop.times[k], 1e-4, 'time ' + k));
  l.pivots.forEach((p, i) => {
    assert.equal(l.rot[i].length, J.loop.rot[i].length, 'rot length ' + p);
    l.rot[i].forEach((v, n) => near(v, J.loop.rot[i][n], 1e-4, 'rot ' + p + ' ' + n));
  });
  l.posPivots.forEach((p, i) => {
    assert.equal(l.pos[i].length, 3 * 59, 'pos length ' + p);
    l.pos[i].forEach((v, n) => near(v, J.loop.pos[i][n], 1e-4, 'pos ' + p + ' ' + n));
  });
});
