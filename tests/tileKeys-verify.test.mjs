import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { RAW_GAME_DATA } from '../scripts/core/gameData.ts';

// DcMenu.ts imports meta/worlds (SDK), so it cannot be loaded here: lift the function source and strip its type annotations.
const src = readFileSync(new URL('../scripts/DcMenu.ts', import.meta.url), 'utf8');
const m = src.match(/export function tileTemplateKey\(name: string\): string \{([\s\S]*?)\n\}/);
assert.ok(m, 'tileTemplateKey found');
const tileTemplateKey = new Function('name', m[1]);

const strings = [];
(function walk(v) {
  if (typeof v === 'string') strings.push(v);
  else if (v && typeof v === 'object') Object.values(v).forEach(walk);
})(RAW_GAME_DATA);

test('exact tile names map to keys', () => {
  assert.equal(tileTemplateKey('Toll Gate'), 'tollgate');
  assert.equal(tileTemplateKey('Glowcap Den'), 'glowcapden');
  assert.equal(tileTemplateKey('Maze Gate'), 'mazegate');
  assert.equal(tileTemplateKey('Bull’s Hall'), 'bullshall');
  assert.equal(tileTemplateKey("Bull's Hall"), 'bullshall');
  assert.equal(tileTemplateKey('Horned Throne'), 'hornedthrone');
});

test('every other string in gameData maps to empty', () => {
  const want = new Set(['Toll Gate', 'Glowcap Den', 'Maze Gate', 'Bull’s Hall', 'Horned Throne']);
  for (const s of want) assert.ok(strings.includes(s), s + ' present in data');
  for (const s of strings) if (!want.has(s)) assert.equal(tileTemplateKey(s), '', JSON.stringify(s));
  assert.equal(tileTemplateKey(''), '');
});
