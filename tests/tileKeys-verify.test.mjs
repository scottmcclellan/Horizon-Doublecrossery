import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { RAW_GAME_DATA } from '../scripts/core/gameData.ts';

// DcMenu.ts imports meta/worlds (SDK), so it cannot be loaded here: lift the key list and function source and strip type annotations.
const src = readFileSync(new URL('../scripts/DcMenu.ts', import.meta.url), 'utf8');
const km = src.match(/const TILE_TEMPLATE_KEYS: readonly string\[\] = (\[[\s\S]*?\]);/);
assert.ok(km, 'TILE_TEMPLATE_KEYS found');
const m = src.match(/export function tileTemplateKey\(name: string\): string \{([\s\S]*?)\n\}/);
assert.ok(m, 'tileTemplateKey found');
const KEYS = new Function('return ' + km[1])();
const tileTemplateKey = new Function('TILE_TEMPLATE_KEYS', 'name', m[1]).bind(null, KEYS);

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

test('real chambers map to their key, every other string maps to empty', () => {
  assert.equal(KEYS.length, 50);
  const keySet = new Set(KEYS);
  for (const s of strings) {
    const k = s.toLowerCase().replace(/[^a-z]/g, '');
    assert.equal(tileTemplateKey(s), keySet.has(k) ? k : '', JSON.stringify(s));
  }
  for (const n of ['Toll Gate', 'Glowcap Den', 'Maze Gate', 'Bull’s Hall', 'Horned Throne']) assert.ok(strings.includes(n), n + ' present in data');
  assert.equal(tileTemplateKey(''), '');
  assert.equal(tileTemplateKey('Not A Chamber'), '');
});

const gc = readFileSync(new URL('../scripts/DcGameComponent.ts', import.meta.url), 'utf8');

test('TILE_TEMPLATE_KEYS equals the TEMPLATES keys in DcGameComponent.ts', () => {
  const tm = gc.match(/const TEMPLATES: Record<string, TemplateAsset> = \{([\s\S]*?)\n\};/);
  assert.ok(tm, 'TEMPLATES found');
  const tk = [...tm[1].matchAll(/^\s*([a-z]+):/gm)].map((x) => x[1]);
  assert.equal(new Set(tk).size, tk.length, 'no duplicate TEMPLATES keys');
  const bossTiles = ['gorehornthrone', 'ssaraktomb', 'frostbightcitadel']; // boss board tiles are chosen by the HUD (bossTileKey), never by a chamber name
  assert.deepEqual(tk.filter((k) => !bossTiles.includes(k)).sort(), [...KEYS].sort());
  for (const b of bossTiles) assert.ok(tk.includes(b), b + ' in TEMPLATES');
});

test('every referenced tile template file exists under Templates/Tiles', () => {
  const names = [...gc.matchAll(/@Templates\/Tiles\/([A-Za-z0-9_]+)\.hstf/g)].map((x) => x[1]);
  assert.ok(names.length >= 42, 'found template references');
  for (const n of names) assert.ok(existsSync(new URL('../Templates/Tiles/' + n + '.hstf', import.meta.url)), n + '.hstf exists');
});

test('every dungeon-edition chamber has a real tile', () => {
  const names = Object.values(RAW_GAME_DATA.editions.dungeon.sets).flatMap((st) => st.tiles);
  const missing = names.filter((n) => !tileTemplateKey(n));
  assert.deepEqual(missing, [], 'chambers without a tile: ' + missing.join(', '));
  assert.equal(new Set(names.map(tileTemplateKey)).size, names.length, 'distinct keys');
  assert.equal(names.length, 42);
});
