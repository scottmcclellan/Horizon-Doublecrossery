import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGame, siegeOptions, applyIntent, legalIntents, isBossChamber } from '../scripts/core/rules.ts';
import { adjacentSets } from '../scripts/core/deal.ts';
import { GAME_DATA, DEFAULTS } from '../scripts/core/data.ts';
import { buildMatchView, bossCardKey, BOSS_CARD_FALLBACK_KEY } from '../scripts/core/matchView.ts';
import {
  BOSS_CHAMBER_NAMES, bossChamberNameFor, bossTileKey, bossTileKeyForName, boardStarts, createRun, runNode, RUN_ECONOMY,
  GAUNTLET_TYPICAL_CARRY, GAUNTLET_RICH_MULTIPLE, bossNameFor,
} from '../scripts/core/runData.ts';
import { MAPS, bossMatch, buildMatch, runBoards, seedOfMap, prep, roll, clone, tilesOf, playOut } from './bossHelpers.mjs';

const SEEDS = [0, 1, 2, 3, 4, 5, 6, 7];
const bossOf = (m, mapId) => m.game.players.find((p) => p.name === bossNameFor(mapId)).seat;
const NAMES = { forest: 'Gorehorn’s Throne', desert: 'Ssarak’s Tomb', mountain: 'Frostbight’s Citadel' };
const KEYS = { forest: 'gorehornthrone', desert: 'ssaraktomb', mountain: 'frostbightcitadel' };

test('names and tile keys per map; the tile key comes from the name', () => {
  for (const m of MAPS) {
    assert.equal(bossChamberNameFor(m), NAMES[m]);
    assert.equal(BOSS_CHAMBER_NAMES[m], NAMES[m]);
    assert.equal(bossTileKey(m), KEYS[m]);
    assert.equal(bossTileKeyForName(NAMES[m]), KEYS[m]);
  }
  assert.equal(bossTileKeyForName('Wizard’s Tower'), '');
  assert.equal(GAME_DATA.sets.s1.size, 1);
  assert.equal(GAME_DATA.sets.s2.size, 1);
});

test('rule 1: the boss board has exactly one boss chamber among 20 chambers, a single toll 4 and the map name; no other board has one', () => {
  for (const mapId of MAPS) for (const k of SEEDS) {
    const seed = seedOfMap(mapId, 1 + k * 30);
    const boards = runBoards(seed);
    boards.forEach((s, bi) => {
      const m = buildMatch(s);
      const g = m.game;
      const isBoss = bi === boards.length - 1;
      assert.equal(g.spaces.length, 20);
      assert.equal(runNode(s).boss === true, isBoss);
      if (!isBoss) {
        assert.equal(g.bossChamber, undefined, `board ${bi + 1}: no boss chamber`);
        assert.ok(!Object.values(g.config.seatMods ?? {}).some((x) => x.bossChamber !== undefined));
        const v = buildMatchView(g, m.humanSeat);
        assert.ok(v.spaces.every((sp) => !sp.isBossChamber));
        return;
      }
      assert.equal(g.bossChamber.name, NAMES[mapId]);
      assert.equal(GAME_DATA.sets[g.bossChamber.set].size, 1, 'a single');
      assert.equal(g.spaces.filter((sp) => sp.g === g.bossChamber.set).length, 1, 'exactly one tile');
      assert.equal(g.dealFallback, undefined);
      // every other set is whole: no set was broken to make room
      const counts = {};
      for (const sp of g.spaces) if (sp.g !== undefined) counts[sp.g] = (counts[sp.g] ?? 0) + 1;
      for (const [set, n] of Object.entries(counts)) assert.equal(n, GAME_DATA.sets[set].size, `${set} whole`);
      const v = buildMatchView(g, m.humanSeat);
      const chambers = v.spaces.filter((sp) => sp.isBossChamber);
      assert.equal(chambers.length, 1);
      assert.equal(chambers[0].name, NAMES[mapId]);
      assert.equal(v.spaces.filter((sp) => sp.name === NAMES[mapId]).length, 1);
      assert.equal(chambers[0].tollText, `Toll ${g.config.rent1}g`);
      assert.equal(DEFAULTS.rent1, 4, 'a single charges 4 (a boss restriction may raise it for every single)');
    });
  }
});

test('rule 1: with no single and no side card dealt the deal is redone; with a side card but no single the last side card is replaced', () => {
  const players = [{ id: 'p0', name: 'You' }, { id: 'ai1', name: 'Boss', isAi: true }, { id: 'ai2', name: 'R', isAi: true }];
  let replaced = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const plain = createGame({ seed, players, config: { boardLen: 20, sideCards: 'all' } });
    const boss = createGame({ seed, players, config: { boardLen: 20, sideCards: 'all', seatMods: { 1: { bossChamber: 'X' } } } });
    assert.equal(boss.spaces.length, 20);
    assert.equal(boss.spaces.filter((sp) => sp.g === boss.bossChamber.set).length, 1);
    const hadSingle = plain.spaces.some((sp) => sp.g === 's1' || sp.g === 's2');
    if (hadSingle) assert.deepEqual(boss.spaces, plain.spaces, 'a dealt single simply becomes the boss chamber: the deal is untouched');
    else {
      replaced++;
      const side = plain.spaces.map((sp, i) => (sp.t !== 'prop' ? i : -1)).filter((i) => i >= 0);
      if (side.length > 0 && boss.spaces.length === plain.spaces.length && JSON.stringify(boss.spaces) !== JSON.stringify(plain.spaces)) {
        const at = side[side.length - 1];
        assert.equal(boss.spaces[at].g, boss.bossChamber.set, 'the last side card is replaced');
        boss.spaces.forEach((sp, i) => { if (i !== at) assert.deepEqual(sp, plain.spaces[i]); });
      }
    }
    // no boss flag: byte-identical to the normal deal (non-boss boards keep parity)
    assert.equal(plain.bossChamber, undefined);
  }
  assert.ok(replaced > 0, 'some seeds dealt no single');
});

test('rule 2: the boss seat owns the chamber from turn one and nobody else ever does, through whole matches', () => {
  for (const mapId of MAPS) for (let i = 0; i < 4; i++) {
    const { m, boss } = bossMatch(mapId, { seed: seedOfMap(mapId, 1 + i * 30), humanSeat: i % 2 });
    const set = m.game.bossChamber.set;
    assert.equal(m.game.bossChamber.seat, boss);
    assert.equal(m.game.owners[set], boss, 'owned before the first move');
    let steps = 0;
    playOut(m, 100 + i, () => {
      steps++;
      const o = m.game.owners[set];
      assert.ok(o === boss || (o === null && m.game.players[boss].out), `owner ${o}`);
      assert.ok(m.game.bribes[set] === undefined, 'no bribe on it');
      const pr = m.game.prompt;
      if (pr !== null && (pr.kind === 'buy' || pr.kind === 'bribe')) assert.notEqual(pr.set, set, 'never for sale');
    }, 6000, true);
    assert.ok(steps > 20);
  }
});

test('rule 2: not purchasable by anyone: landing on it never opens a buy or bribe prompt, in either phase', () => {
  const { m, boss, human } = bossMatch('forest');
  const g0 = m.game;
  const tile = tilesOf(g0, g0.bossChamber.set)[0];
  for (const phase of ['bribe', 'main']) {
    const g = clone(g0);
    prep(g, human, tile, [1, 2]);
    g.phase = phase;
    g.players[human].coins = 40;
    g.players[human].laps = 1;
    const r = roll(g, human);
    assert.ok(r.state.prompt === null || (r.state.prompt.kind !== 'buy' && r.state.prompt.kind !== 'bribe'), phase);
    assert.equal(r.state.owners[g.bossChamber.set], boss);
  }
});

test('rule 2: a bankrupt boss leaves the chamber unowned and inert; nobody can take it', () => {
  const { m, boss, human } = bossMatch('desert');
  const g = clone(m.game);
  g.phase = 'main';
  g.bribes = {};
  const tile = tilesOf(g, g.bossChamber.set)[0];
  // the human owns an ordinary set; the boss (bailout already used) lands on it with 1 coin and goes bankrupt
  const other = g.spaces.find((sp) => sp.g !== undefined && sp.g !== g.bossChamber.set && GAME_DATA.sets[sp.g].size >= 2).g;
  g.owners[other] = human;
  g.bailouts = [boss];
  g.players[boss].coins = 1;
  prep(g, boss, tilesOf(g, other)[0], [1, 2]);
  const r = roll(g, boss);
  assert.ok(r.state.players[boss].out, 'the boss is out');
  assert.equal(r.state.owners[g.bossChamber.set], null, 'the chamber is unowned');
  const s2 = clone(r.state);
  s2.players[boss].pos = tile; // the boss pawn is gone; the human walks in
  prep(s2, human, tile, [1, 2]);
  s2.players[human].coins = 40;
  s2.players[boss].out = true;
  const r2 = roll(s2, human);
  assert.equal(r2.state.prompt, null, 'no buy prompt on an unowned boss chamber');
  assert.equal(r2.state.owners[g.bossChamber.set], null);
  assert.equal(r2.state.players[human].coins, 40, 'inert: charges nothing');
});

test('rule 3: the boss chamber is never offered for siege and a siege on it is rejected', () => {
  for (const mapId of MAPS) {
    const { m, boss, human } = bossMatch(mapId);
    const g = clone(m.game);
    g.phase = 'main';
    g.bribes = {};
    const set = g.bossChamber.set;
    const neighbours = adjacentSets(g.spaces, set).filter((h) => h !== set);
    assert.ok(neighbours.length > 0);
    const from = neighbours[0];
    g.owners[from] = human;
    g.reinforced = [tilesOf(g, from)[0]];
    g.turn = human; g.step = 'await_action'; g.attacked = false; g.prompt = null;
    g.players[human].coins = 30;
    assert.ok(!siegeOptions(g, human).some((o) => o.to === set), 'not offered');
    assert.ok(!legalIntents(g, human).some((o) => o.type === 'siege' && o.to === set));
    const r = applyIntent(g, human, { type: 'siege', from, to: set });
    assert.equal(r.ok, false);
    assert.equal(r.state.owners[set], boss);
    // control: the same offer on an ordinary set owned by the boss exists
    const g2 = clone(g);
    g2.owners[set] = null;
    delete g2.bossChamber;
    g2.owners[set] = boss;
    assert.ok(siegeOptions(g2, human).some((o) => o.to === set), 'without the rule the same chamber is attackable');
  }
});

test('rule 4: doublecross has no effect on the boss chamber, while the same effect elsewhere still works', () => {
  for (const mapId of MAPS) {
    const { m, boss } = bossMatch(mapId);
    const base = clone(m.game);
    base.phase = 'main';
    base.bribes = {};
    base.config.favor = true;
    const set = base.bossChamber.set;
    const tile = tilesOf(base, set)[0];
    // on the chamber: the boss lands on it with doubles and an ogre standing there
    const a = clone(base);
    a.reinforced = [tile];
    a.players[boss].coins = 3; // too poor to build, so any change would be a doublecross
    prep(a, boss, tile, [3, 3]);
    const ra = roll(a, boss);
    assert.ok(!ra.events.some((e) => e.type === 'doublecross'), 'no doublecross event');
    assert.deepEqual(ra.state.reinforced, [tile], 'the ogre stays');
    assert.equal(ra.state.owners[set], boss);
    // on an ordinary set the boss owns: the same doubles take the ogre
    const other = base.spaces.find((sp) => sp.g !== undefined && sp.g !== set && GAME_DATA.sets[sp.g].size >= 2).g;
    const ot = tilesOf(base, other)[0];
    const b = clone(base);
    b.owners[other] = boss;
    b.reinforced = [ot];
    prep(b, boss, ot, [3, 3]);
    const rb = roll(b, boss);
    assert.ok(rb.events.some((e) => e.type === 'doublecross' && e.outcome === 'reinforcement_lost'), 'still works elsewhere');
    assert.deepEqual(rb.state.reinforced, []);
    // the chamber with no piece on it: doubles do not even cost the boss the chamber
    const c = clone(base);
    prep(c, boss, tile, [2, 2]);
    const rc = roll(c, boss);
    assert.equal(rc.state.owners[set], boss);
    assert.ok(!rc.events.some((e) => e.type === 'doublecross'));
    // not immune elsewhere: with no piece the ordinary set is lost
    const d = clone(base);
    d.owners[other] = boss;
    prep(d, boss, ot, [2, 2]);
    const rd = roll(d, boss);
    assert.equal(rd.state.owners[other], null);
    assert.ok(isBossChamber(base, set) && !isBossChamber(base, other));
  }
});

test('rule 5: the boss builds ogres and castles on its chamber by the normal rules, and its AI does so in real matches', () => {
  for (const mapId of MAPS) {
    const { m, boss } = bossMatch(mapId);
    const g = clone(m.game);
    g.phase = 'main';
    g.bribes = {};
    const tile = tilesOf(g, g.bossChamber.set)[0];
    g.players[boss].coins = 30;
    prep(g, boss, tile, [1, 2]);
    const r = roll(g, boss);
    assert.equal(r.state.prompt.kind, 'reinforce');
    assert.equal(r.state.prompt.set, g.bossChamber.set);
    assert.ok(r.state.prompt.castlePrice !== undefined, 'castle offered');
    const ogre = applyIntent(r.state, boss, { type: 'reinforce' });
    assert.ok(ogre.ok && ogre.state.reinforced.includes(tile));
    const castle = applyIntent(r.state, boss, { type: 'reinforce', castle: true });
    assert.ok(castle.ok && castle.state.castles.includes(tile));
  }
  let built = 0;
  let matches = 0;
  for (const mapId of MAPS) for (let i = 0; i < 6; i++) {
    const { m, boss } = bossMatch(mapId, { seed: seedOfMap(mapId, 1 + i * 30) });
    const tile = tilesOf(m.game, m.game.bossChamber.set)[0];
    let did = false;
    playOut(m, 500 + i, () => {
      if (m.game.reinforced.includes(tile) || (m.game.castles ?? []).includes(tile)) did = true;
      assert.equal(m.game.owners[m.game.bossChamber.set] === boss || m.game.players[boss].out, true);
    }, 6000, true);
    matches++;
    if (did) built++;
  }
  assert.ok(built > 0, `the boss AI built on its chamber in ${built} of ${matches} matches`);
});

test('rule 6: the round cap on the boss board is the ladder default 30', () => {
  for (const mapId of MAPS) {
    const { m } = bossMatch(mapId);
    assert.equal(m.game.config.maxRounds, 30);
  }
});

test('rule 7: the HUD view carries the chamber name, toll and owner; the far card key is its own and the fallback is a registered single card', () => {
  for (const mapId of MAPS) {
    const { m, boss } = bossMatch(mapId);
    const v = buildMatchView(m.game, m.humanSeat);
    const sp = v.spaces.find((x) => x.isBossChamber);
    assert.equal(sp.name, NAMES[mapId]);
    assert.equal(sp.ownerSeat, boss);
    assert.equal(sp.ownerName, bossNameFor(mapId));
    assert.equal(sp.tollText, `Toll ${m.game.config.rent1}g`);
    assert.equal(sp.cardKey, bossCardKey(NAMES[mapId]));
    assert.match(sp.cardKey, /^cards_boss_[a-z]+_640$/);
    assert.equal(bossTileKeyForName(sp.name), KEYS[mapId]);
  }
  const assets = fs.readFileSync(new URL('../scripts/DcAssets.ts', import.meta.url), 'utf8');
  assert.ok(assets.includes(`${BOSS_CARD_FALLBACK_KEY}:`), 'the fallback card image is registered');
  const hud = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8');
  assert.ok(!hud.includes('BOSS_TILE_SLOT'));
  assert.ok(hud.includes('bossTileKeyForName(sp.name)'));
});

test('rule 8: the gauntlet rich rival starts with a fixed double of the typical carry, whatever gold the person has; the other rivals are unchanged', () => {
  assert.equal(RUN_ECONOMY.gauntletRich, GAUNTLET_TYPICAL_CARRY * GAUNTLET_RICH_MULTIPLE);
  assert.equal(RUN_ECONOMY.gauntletRich, 24);
  let seen = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const boards = runBoards(seed, 9);
    const gb = boards.find((s) => runNode(s).gauntlet);
    if (gb === undefined) continue;
    seen++;
    const node = runNode(gb);
    const rival = RUN_ECONOMY.rivalStartByBoard[Math.min(gb.boardIndex - 1, RUN_ECONOMY.rivalStartByBoard.length - 1)];
    for (const gold of [0, 5, 12, 40, 200]) {
      const starts = boardStarts({ ...gb, gold }, node, 0);
      assert.equal(starts.length, 4);
      const rivals = starts.slice(1);
      assert.equal(rivals.filter((c) => c === 24).length, 1, 'exactly one rich rival');
      assert.deepEqual(rivals.filter((c) => c !== 24), [rival, rival], 'the others stay at the board rate');
      assert.equal(starts[0], gold, 'the person brings their own gold');
    }
  }
  assert.ok(seen >= 3);
  assert.ok(createRun(1) !== undefined);
});
