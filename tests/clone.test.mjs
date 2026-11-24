import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneDeep } from '../scripts/core/clone.ts';
import { createGame, applyIntent, legalIntents, snapshot, restore } from '../scripts/core/rules.ts';

function midGame() {
  let s = createGame({ seed: 4, players: [0, 1, 2].map((i) => ({ id: 'p' + i, name: 'P' + i })) });
  for (let k = 0; k < 60 && s.phase !== 'over'; k++) {
    for (let seat = 0; seat < 3; seat++) {
      const l = legalIntents(s, seat);
      if (!l.length) continue;
      const r = applyIntent(s, seat, l[(k * 7 + 4) % l.length]);
      if (r.ok) s = r.state;
      break;
    }
  }
  return s;
}

function assertNoSharedRefs(a, b) {
  if (a && typeof a === 'object') {
    assert.notStrictEqual(a, b);
    for (const k of Object.keys(a)) assertNoSharedRefs(a[k], b[k]);
  }
}

test('cloneDeep deep-equals with no shared references on a real game state', () => {
  const s = midGame();
  const c = cloneDeep(s);
  assert.deepStrictEqual(c, s);
  assertNoSharedRefs(c, s);
});

test('mutating the clone leaves the original untouched', () => {
  const s = midGame();
  const before = JSON.stringify(s);
  const c = cloneDeep(s);
  c.players[0].coins += 999;
  c.spaces.length = 0;
  assert.equal(JSON.stringify(s), before);
});

test('cloneDeep keeps undefined-valued keys', () => {
  const u = cloneDeep({ a: undefined, b: [1, { c: undefined }] });
  assert.ok('a' in u && 'c' in u.b[1]);
  assert.equal(u.a, undefined);
});

test('cloneDeep copies primitives, Map and Set', () => {
  assert.equal(cloneDeep(5), 5);
  assert.equal(cloneDeep(null), null);
  const m = new Map([['k', { x: 1 }]]);
  const mc = cloneDeep(m);
  assert.deepStrictEqual(mc, m);
  assert.notStrictEqual(mc.get('k'), m.get('k'));
  const st = new Set([{ y: 2 }]);
  assert.deepStrictEqual(cloneDeep(st), st);
});

test('snapshot/restore round trip reproduces the state', () => {
  const s = midGame();
  const r = restore(snapshot(s), { allowScripted: true });
  assert.deepStrictEqual(r, s);
  assertNoSharedRefs(r, s);
});
