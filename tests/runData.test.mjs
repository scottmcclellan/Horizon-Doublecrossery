import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../scripts/core/rules.ts';
import { DEFAULTS, GAME_DATA } from '../scripts/core/data.ts';
import { LADDER, ladderConfig, POWER_UPS, PERMANENT_ITEMS, PAWN_SKINS, RETIRED_PAWN_SKIN_IDS, BOSS_RESTRICTIONS, STOP_AFTER_BOARDS, stopAfterBoard, RUN_BOARD_COUNT, GEM_REWARDS } from '../scripts/core/runData.ts';

const OPTIONAL_FIELDS = ['castles', 'swingAcross', 'suddenDeath', 'sideCards', 'bailout', 'bailoutCoins', 'bailoutSeat'];
const SIDE = ['lucky', 'tough', 'thief', 'tribute', 'swing', 'move'];

function build(i, restrictions = []) {
  const { players, personas, config } = ladderConfig(i, restrictions);
  const ps = Array.from({ length: players }, (_, k) => ({ id: 'p' + k, name: 'P' + k, isAi: k > 0, ...(personas[k] ? { persona: personas[k] } : {}) }));
  return { players, personas, config, state: createGame({ seed: 11, players: ps, config }) };
}

test('each ladder board builds a game with the declared shape and flags', () => {
  assert.equal(LADDER.length, 8);
  for (let i = 1; i <= 8; i++) {
    const b = LADDER[i - 1];
    const { players, personas, config, state } = build(i);
    assert.equal(players, b.players);
    assert.equal(personas.length, players);
    for (const p of personas.slice(1)) assert.ok(GAME_DATA.personas[p], `persona ${p}`);
    assert.equal(state.spaces.length, config.boardLen, `board ${i} length`);
    assert.equal(config.boardLen, 20, `board ${i} is a full 20-space board`);
    assert.equal(state.players.length, b.players);
    assert.equal(state.config.siege, config.siege);
    assert.equal(state.config.maxRounds, config.maxRounds);
    assert.equal(!!state.config.castles, !!config.castles);
    assert.equal(!!state.config.suddenDeath, !!config.suddenDeath);
    const kinds = new Set(state.spaces.filter((c) => SIDE.includes(c.t)).map((c) => c.t));
    if (config.sideCards === 'none') assert.equal(kinds.size, 0, `board ${i} no side cards`);
    else if (Array.isArray(config.sideCards)) for (const k of kinds) assert.ok(config.sideCards.includes(k), `${k} allowed on ${i}`);
  }
  assert.equal(build(1).state.config.siege, true);
  assert.equal(build(1).state.spaces.length, 20);
  assert.equal(build(1).players, 2);
  assert.equal(build(1).state.config.castles, true);
  assert.equal(build(1).state.config.swingAcross, true);
  assert.equal(build(1).state.config.maxRounds, 8);
  assert.deepEqual(build(1).personas.slice(1), ['cautious']);
  assert.equal(build(1).state.config.bailout, true);
  assert.equal(build(5).state.config.siege, true);
  assert.equal(LADDER.filter((b) => b.lesson).length, 1);
  assert.equal(LADDER[0].lesson, true);
});

test('boss restrictions change the named fields from the defaults', () => {
  const s = build(8, ['heavy-tolls', 'sealed-bribes', 'lean-purses', 'no-mercy']).state;
  assert.equal(s.config.rent2, DEFAULTS.rent2 + 1);
  assert.equal(s.config.rent1, DEFAULTS.rent1 + 1);
  assert.equal(s.config.layaway, false);
  assert.equal(s.config.start, DEFAULTS.start - 3);
  assert.equal(s.config.refund, false);
  assert.equal(DEFAULTS.favor, true);
  assert.equal(s.config.favor, DEFAULTS.favor, 'no-mercy only stops refunds; the Doublecrossery stays on');
  assert.equal(BOSS_RESTRICTIONS.length >= 3 && BOSS_RESTRICTIONS.length <= 4, true);
});

test('every item without needsRules changes only fields that exist in the config', () => {
  for (const it of [...POWER_UPS, ...PERMANENT_ITEMS]) {
    const prices = it.prices ?? [it.price];
    assert.ok((it.changes.length > 0 || it.seat) && prices.length >= 1 && prices.every((x) => x > 0), it.id);
    assert.equal(it.name.split(' ').length <= 3, true, it.id);
    if (it.needsRules) { assert.ok(it.missing, `${it.id} explains what is missing`); continue; }
    for (const c of it.changes) assert.ok(c.field in DEFAULTS || OPTIONAL_FIELDS.includes(c.field), `${it.id}: ${c.field}`);
  }
  for (const r of BOSS_RESTRICTIONS) for (const c of r.changes) assert.ok(c.field in DEFAULTS, `${r.id}: ${c.field}`);
  assert.ok(POWER_UPS.length <= 10 && PERMANENT_ITEMS.length <= 10);
  const ids = [...POWER_UPS, ...PERMANENT_ITEMS].map((x) => x.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('pawn skin ids are unique and the default is free', () => {
  const ids = PAWN_SKINS.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(PAWN_SKINS[0].id, 'basic');
  assert.equal(PAWN_SKINS[0].price, 0);
  // wyrm, goblin, ogre and tower were retired 2026-12-17; the custom hero avatars replaced them (design-docs/ACHIEVEMENTS.md section D)
  assert.deepEqual(ids, ['basic', 'rogue', 'knight', 'monk', 'merchant', 'brute', 'scout', 'warlord', 'hunter']);
  for (const id of ['wyrm', 'goblin', 'ogre', 'tower']) assert.ok(RETIRED_PAWN_SKIN_IDS.includes(id) && !ids.includes(id), `${id} is retired`);
});

test('stop cadence (provisional): markets after boards 2, 4 and 5 only, always a market, gems named', () => {
  assert.deepEqual([...STOP_AFTER_BOARDS], [2, 4, 5]);
  assert.equal(RUN_BOARD_COUNT, 6);
  for (let seed = 0; seed < 50; seed++) {
    for (let b = 1; b <= RUN_BOARD_COUNT; b++) assert.equal(stopAfterBoard(seed, b) === null, !STOP_AFTER_BOARDS.includes(b));
    for (const b of STOP_AFTER_BOARDS) assert.deepEqual(stopAfterBoard(seed, b), { id: `s${b}`, kind: 'shop', boardIndex: b });
  }
  assert.ok(GEM_REWARDS.matchWin > 0 && GEM_REWARDS.boss > GEM_REWARDS.matchWin);
});
