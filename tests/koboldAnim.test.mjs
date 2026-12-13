import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// Data-fidelity check of the animation tables embedded in KoboldShapeAnimator.ts against the Blender export
// (design-docs is not in git, so the whole file skips when anim.json / joints.json are absent).

const SRC = new URL('../scripts/Creatures/KoboldShapeAnimator.ts', import.meta.url);
const DIR = new URL('../design-docs/tiles/models/kobold-v2/exports/parts/', import.meta.url);
const ANIM = new URL('anim.json', DIR);
const JOINTS = new URL('joints.json', DIR);
const have = fs.existsSync(ANIM) && fs.existsSync(JOINTS);
const opts = have ? {} : { skip: 'design-docs kobold-v2 export not present (design-docs is not in git)' };

const src = fs.readFileSync(SRC, 'utf8');

function literal(name) {
  const m = src.match(new RegExp('const ' + name + ': Loop = (\\{[\\s\\S]*?\\n\\});'));
  assert.ok(m, name + ' literal found');
  return new Function('return (' + m[1] + ');')();
}
function list(name) {
  const m = src.match(new RegExp('const ' + name + ' = (\\[[\\s\\S]*?\\]);'));
  assert.ok(m, name + ' list found');
  return new Function('return (' + m[1] + ');')();
}

const PIVOTS = list('PIVOTS');
const POS_PIVOTS = list('POS_PIVOTS');
const LOOPS = { Idle_subtle: literal('IDLE_LOOP'), Work_subtle: literal('WORK_LOOP') };
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, msg + ': ' + a + ' vs ' + b);

/** Expand a table entry (empty = rest, constant, or per key) to one tuple per key. */
function expand(arr, n, size, rest) {
  if (arr.length === 0) return Array.from({ length: n }, () => rest);
  if (arr.length === size) return Array.from({ length: n }, () => arr);
  assert.equal(arr.length, size * n, 'track length is size * keys');
  return Array.from({ length: n }, (_, k) => arr.slice(size * k, size * k + size));
}

test('kobold pivot list equals joints.json', opts, () => {
  const j = JSON.parse(fs.readFileSync(JOINTS, 'utf8'));
  assert.equal(PIVOTS.length, 14);
  assert.deepEqual([...PIVOTS].sort(), Object.keys(j.pieces).sort());
  assert.deepEqual([...POS_PIVOTS].sort(), [...j.pivots_with_animated_position].sort());
});

for (const [name, loop] of Object.entries(LOOPS)) {
  test('kobold ' + name + ' tables equal anim.json to 4 decimals', opts, () => {
    const a = JSON.parse(fs.readFileSync(ANIM, 'utf8')).loops[name];
    const n = a.keys.length;
    assert.equal(loop.times.length, n, 'key count');
    assert.equal(loop.seconds, a.seconds);
    assert.equal(loop.rot.length, PIVOTS.length);
    assert.equal(loop.pos.length, POS_PIVOTS.length);
    a.keys.forEach((key, k) => near(loop.times[k], key.t, 0.00006, 'time ' + k));
    PIVOTS.forEach((p, i) => {
      const rows = expand(loop.rot[i], n, 4, [0, 0, 0, 1]);
      a.keys.forEach((key, k) => {
        key.quat[p].forEach((v, c) => near(rows[k][c], v, 0.00006, name + ' quat ' + p + ' key ' + k + ' comp ' + c));
      });
    });
    POS_PIVOTS.forEach((p, i) => {
      const rows = expand(loop.pos[i], n, 3, [0, 0, 0]);
      a.keys.forEach((key, k) => {
        key.pos[p].forEach((v, c) => near(rows[k][c], v, 0.00006, name + ' pos ' + p + ' key ' + k + ' comp ' + c));
      });
    });
  });
}

for (const [name, loop] of Object.entries(LOOPS)) {
  test('kobold ' + name + ' loop shape: times, closure, unit quaternions', opts, () => {
    const n = loop.times.length;
    assert.equal(loop.times[0], 0);
    assert.equal(loop.times[n - 1], loop.seconds);
    for (let k = 1; k < n; k++) assert.ok(loop.times[k] > loop.times[k - 1], 'times increase at ' + k);
    PIVOTS.forEach((p, i) => {
      const rows = expand(loop.rot[i], n, 4, [0, 0, 0, 1]);
      rows.forEach((q, k) => near(Math.hypot(...q), 1, 0.001, name + ' ' + p + ' key ' + k + ' unit length'));
      rows[0].forEach((v, c) => assert.equal(rows[n - 1][c], v, name + ' ' + p + ' loop closes'));
    });
    POS_PIVOTS.forEach((p, i) => {
      const rows = expand(loop.pos[i], n, 3, [0, 0, 0]);
      rows[0].forEach((v, c) => assert.equal(rows[n - 1][c], v, name + ' ' + p + ' pos loop closes'));
    });
  });
}

test('kobold loop lengths are 4 s idle and 5 s work', () => {
  assert.equal(LOOPS.Idle_subtle.seconds, 4);
  assert.equal(LOOPS.Work_subtle.seconds, 5);
});
