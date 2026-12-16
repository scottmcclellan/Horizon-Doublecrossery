import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGame, applyIntent, netWorth, carryWorth } from '../scripts/core/rules.ts';
import { GAME_DATA, DEFAULTS } from '../scripts/core/data.ts';
import {
  createRun, matchResult, matchSetup, goldAfterWin, runConfig, itemLevel, POWER_UPS, PERMANENT_ITEMS, bossRestrictionIdsFor, runNode, leanPursesCut, buyCoinPurse, leaveStop,
} from '../scripts/core/runData.ts';
import { toMatch, buildMatch, runBoards, MAPS, seedOfMap } from './bossHelpers.mjs';

const read = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8').split('\r\n').join('\n');
const mk = (n) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: i >= 1 }));
const HOUSE = () => createGame({ seed: 3, players: mk(2), config: { castles: true } }).config.housePrice;
const CASTLE = GAME_DATA.castle.price;

function game(extra = {}, n = 2) {
  return createGame({ seed: 3, players: mk(n), config: { layaway: false, castles: true, siege: true, sideCards: 'none', ...extra } });
}
const setOfSize = (size) => Object.keys(GAME_DATA.sets).find((k) => GAME_DATA.sets[k].size === size && game().spaces.filter((c) => c.g === k).length === size);
const priceOf = (s, g) => s.config[`price${GAME_DATA.sets[g].size}`];
const tilesOf = (s, g) => s.spaces.map((c, i) => (c.g === g ? i : -1)).filter((i) => i >= 0);
function prep(s, seat, tile, dice = [1, 2]) {
  const L = s.spaces.length;
  s.turn = seat; s.step = 'await_action'; s.prompt = null; s.attacked = false;
  s.config.scripted = true; s.diceQueue = [...dice];
  s.players[seat].pos = (((tile - dice[0] - dice[1]) % L) + L) % L;
  return s;
}
const roll = (s, seat) => { const r = applyIntent(s, seat, { type: 'roll' }); assert.ok(r.ok, r.reason); return r; };

test('carryWorth = coins + own bribes + printed set prices, with and without ogres and castles', () => {
  const s = game();
  const triple = Object.keys(GAME_DATA.sets).find((k) => GAME_DATA.sets[k].size === 3 && tilesOf(s, k).length === 3);
  const pair = Object.keys(GAME_DATA.sets).find((k) => GAME_DATA.sets[k].size === 2 && tilesOf(s, k).length === 2);
  const single = Object.keys(GAME_DATA.sets).find((k) => GAME_DATA.sets[k].size === 1 && tilesOf(s, k).length === 1);
  assert.ok(triple && pair && single);
  s.players[0].coins = 17;
  assert.equal(carryWorth(s, 0), 17, 'no holdings: the coins');
  s.owners[triple] = 0; s.owners[pair] = 0; s.owners[single] = 0;
  const want = 17 + priceOf(s, triple) + priceOf(s, pair) + priceOf(s, single);
  assert.equal(carryWorth(s, 0), want, 'sets at their printed price');
  s.bribes[GAME_DATA.sets ? Object.keys(GAME_DATA.sets).find((k) => !(k in s.owners)) : ''] = { who: 0, amount: 6 };
  assert.equal(carryWorth(s, 0), want + 6, 'a bribe held counts');
  // ogres and castles on the owned sets change nothing for carryWorth
  const ts = tilesOf(s, triple);
  s.reinforced = [ts[0]]; s.castles = [ts[1]];
  assert.equal(carryWorth(s, 0), want + 6, 'with an ogre and a castle: still the same');
  assert.equal(netWorth(s, 0), want + 6 + HOUSE() + CASTLE, 'netWorth counts both pieces');
  assert.equal(carryWorth(s, 1), s.players[1].coins, 'the other seat holds nothing');
});

test('adding an ogre or a castle to an owned set moves netWorth by the piece price and carryWorth by 0', () => {
  for (const piece of ['ogre', 'castle']) {
    const s = game();
    const g = setOfSize(3);
    s.owners[g] = 0;
    const c0 = carryWorth(s, 0), n0 = netWorth(s, 0);
    const t = tilesOf(s, g)[0];
    if (piece === 'ogre') s.reinforced = [t]; else s.castles = [t];
    assert.equal(carryWorth(s, 0), c0);
    assert.equal(netWorth(s, 0) - n0, piece === 'ogre' ? HOUSE() : CASTLE);
    assert.equal(netWorth(s, 1), s.players[1].coins, 'a rival is unaffected');
  }
});

test('buying an ogre or a castle through the real reinforce intent lowers carryWorth by the price paid and leaves netWorth unchanged', () => {
  for (const castle of [false, true]) {
    const s = game();
    const g = setOfSize(3);
    s.owners[g] = 0;
    const t = tilesOf(s, g);
    prep(s, 0, t[0]);
    const r = roll(s, 0);
    assert.equal(r.state.prompt.kind, 'reinforce');
    const price = castle ? r.state.prompt.castlePrice : r.state.prompt.price;
    assert.ok(price > 0);
    const c0 = carryWorth(r.state, 0), n0 = netWorth(r.state, 0);
    const r2 = applyIntent(r.state, 0, castle ? { type: 'reinforce', castle: true } : { type: 'reinforce' });
    assert.ok(r2.ok, r2.reason);
    assert.equal(c0 - carryWorth(r2.state, 0), price, `${castle ? 'castle' : 'ogre'}: carryWorth drops by the price paid`);
    assert.equal(netWorth(r2.state, 0), n0, 'netWorth unchanged (piece valued at its price)');
  }
});

test('bribes held count for the holder only; other seats\' holdings and bribes never count', () => {
  const s = game({}, 3);
  const [a, b] = Object.keys(GAME_DATA.sets);
  s.bribes[a] = { who: 1, amount: 5 };
  s.bribes[b] = { who: 0, amount: 3 };
  s.owners[setOfSize(3)] = 2;
  assert.equal(carryWorth(s, 0), s.players[0].coins + 3);
  assert.equal(carryWorth(s, 1), s.players[1].coins + 5);
  assert.equal(carryWorth(s, 2), s.players[2].coins + priceOf(s, setOfSize(3)));
});

test('carryWorth is an integer >= 0 over many real positions', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const s = createGame({ seed, players: mk(3), config: { castles: true } });
    const gs = Object.keys(GAME_DATA.sets);
    gs.forEach((g, i) => { if (i % 3 === 0) s.owners[g] = i % 3; else if (i % 3 === 1) s.bribes[g] = { who: seed % 3, amount: i }; });
    for (const p of s.players) { const w = carryWorth(s, p.seat); assert.ok(Number.isInteger(w) && w >= 0, `seed ${seed} seat ${p.seat}: ${w}`); }
    s.players[0].coins = 0;
    assert.ok(carryWorth(s, 0) >= 0);
  }
});

test('round-cap winner still follows netWorth, in a case where carryWorth would pick the other seat', () => {
  const s = game({ maxRounds: 1 });
  const g = setOfSize(3);
  const ts = tilesOf(s, g);
  s.owners[g] = 1;
  s.reinforced = [ts[0], ts[1]]; s.castles = [ts[2]];
  s.players[1].coins = 5;
  const carryB = carryWorth(s, 1);
  s.players[0].coins = carryB + 4; // seat 0 beats seat 1 on carryWorth ...
  assert.ok(carryWorth(s, 0) > carryWorth(s, 1));
  assert.ok(netWorth(s, 1) > netWorth(s, 0), '... but loses on netWorth (two ogres and a castle)');
  // seat 1 ends the last turn of round 1 (a stay on a move chamber costs 2, well inside the margin)
  s.spaces[6] = { t: 'move', dir: 1, k: 0 };
  s.round = 1;
  prep(s, 1, 6);
  const r = roll(s, 1);
  assert.equal(r.state.prompt.kind, 'move_choice');
  const r2 = applyIntent(r.state, 1, { type: 'move_choice', move: false });
  assert.ok(r2.ok, r2.reason);
  assert.equal(r2.state.step, 'over');
  assert.equal(r2.state.endReason, 'rounds');
  const f = r2.state;
  assert.ok(carryWorth(f, 0) > carryWorth(f, 1), 'still opposite orderings at the end');
  assert.equal(f.winner, 1, 'the winner is the higher netWorth seat');
  assert.ok(netWorth(f, f.winner) >= netWorth(f, 0));
});

test('source shape: the run-advance site carries carryWorth; Worth display and last-rounds popup keep netWorth', () => {
  const hud = read('scripts/DcHud.ts');
  assert.match(hud, /import \{carryWorth, netWorth, seatMod, unitBonus\} from '\.\/core\/rules';/);
  const calls = hud.match(/goldAfterWin\(/g) ?? [];
  assert.equal(calls.length, 1, 'one call site');
  assert.match(hud, /goldAfterWin\(run, match !== null \? carryWorth\(match\.game, match\.humanSeat\) : humanCoins, humanWon\)/);
  assert.equal((hud.match(/carryWorth\(/g) ?? []).length, 1, 'carryWorth is used at exactly one place');
  assert.ok(!/goldAfterWin\([^)]*netWorth/.test(hud), 'the carry no longer reads netWorth');
  assert.ok(hud.includes('`Worth ${netWorth(g, s.seat)}`'), "the seat plates' Worth display uses netWorth");
  assert.equal((hud.match(/netWorth\(/g) ?? []).length, 1, 'netWorth is called only by the Worth display');
  assert.ok(hud.includes('Worth is your gold plus the value of your bribes, sets, ogres and castles.'), 'the last-rounds popup still describes netWorth');
});

test('source shape: the end text on a won run board says how much gold is carried', () => {
  const hud = read('scripts/DcHud.ts');
  const line = hud.split('\n').find((l) => l.includes('vm.endReason ='));
  assert.ok(line);
  assert.ok(line.includes("this.runCanAdvance && this.run !== null ? ` Board ${"), 'only when the run advances');
  const want = ` You carry \${Math.max(1, this.run.gold) + itemLevel(this.run, 'deep-pockets') - leanPursesCut(this.run)} gold to the next board\${leanPursesCut(this.run) > 0 ? \`, after Lean Purses takes \${leanPursesCut(this.run)}\` : ''}.\``;
  assert.ok(line.includes(want));
  assert.equal((hud.match(/gold to the next board/g) ?? []).length, 1);
  assert.ok(hud.includes("this.runCanAdvance = humanWon && this.run.status === 'playing';"), 'runCanAdvance is only set by a won board');
});

/** The stated N of the end text for a settled run, written exactly as DcHud builds it. */
const statedN = (run) => Math.max(1, run.gold) + itemLevel(run, 'deep-pockets');

test('end text N equals the next board start of the human for several seeds (ordinary boards), with 0 carried giving 1', () => {
  let checked = 0;
  for (const seed of [1, 2, 3, 5, 8, 13, 21, 34]) {
    for (const dp of [0, 1, 3]) {
      for (const carried of [0, 1, 2, 9, 23]) {
        let s = toMatch(createRun(seed));
        s = { ...s, ownedItemIds: Array(dp).fill('deep-pockets') };
        const next = toMatch(matchResult(s, { won: true, goldAfter: carried }));
        if (next.status !== 'playing' || runNode(next).boss) continue;
        const n = statedN(next);
        const m = buildMatch(next);
        assert.equal(m.game.players[m.humanSeat].coins, n, `seed ${seed} deep-pockets ${dp} carried ${carried}`);
        if (carried === 0) assert.equal(n, 1 + dp, '0 carried -> 1 (plus Deep Pockets)');
        checked++;
      }
    }
  }
  assert.ok(checked >= 100, `checked ${checked}`);
});

/** Every settled board of one route (the run as the HUD sees it right after a win: phase choose or stop, the cleared node last in visited). */
function settledBoards(seed, pick, carried, dp) {
  const out = [];
  let s = toMatch(createRun(seed), pick);
  while (s.status === 'playing') {
    const settled = { ...matchResult({ ...s, ownedItemIds: Array(dp).fill('deep-pockets') }, { won: true, goldAfter: carried }) };
    if (settled.status !== 'playing') break;
    out.push(settled);
    s = toMatch(settled, pick);
  }
  return out;
}

test('Lean Purses: end text N and K agree with the real start of the next board (boss with and without the restriction)', () => {
  let bossLean = 0, bossPlain = 0, nonBoss = 0, cutPositive = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const lean = bossRestrictionIdsFor(seed).includes('lean-purses');
    for (const pick of [0, 1]) {
      for (const dp of [0, 1, 3]) {
        for (const carried of [0, 1, 2, 3, 4, 9, 23]) {
          for (const settled of settledBoards(seed, pick, carried, dp)) {
            const plain = Math.max(1, settled.gold) + itemLevel(settled, 'deep-pockets');
            const k = leanPursesCut(settled);
            const next = toMatch(settled, pick);
            const nextIsBoss = runNode(next).boss === true;
            const stated = plain - k;
            const m = buildMatch(next);
            const label = `seed ${seed} pick ${pick} dp ${dp} carried ${carried} board ${settled.boardIndex}`;
            assert.equal(m.game.players[m.humanSeat].coins, stated, `${label}: stated N is the real start`);
            if (nextIsBoss && lean) {
              assert.equal(k, Math.max(1, carried) - Math.max(1, Math.max(1, carried) - 3), label);
              assert.equal(plain - stated, k, label);
              bossLean++; if (k > 0) cutPositive++;
            } else {
              assert.equal(k, 0, `${label}: no cut off the boss board or without the restriction`);
              if (nextIsBoss) bossPlain++; else nonBoss++;
            }
          }
        }
      }
    }
  }
  assert.ok(bossLean > 20 && bossPlain > 20 && nonBoss > 100 && cutPositive > 10, `${bossLean} ${bossPlain} ${nonBoss} ${cutPositive}`);
});

test('Lean Purses: the cut is min(3, N - 1) of the carried purse', () => {
  for (const [carried, cut] of [[0, 0], [1, 0], [2, 1], [3, 2], [4, 3], [9, 3], [23, 3]]) {
    let found = false;
    for (let seed = 1; seed <= 40 && !found; seed++) {
      if (!bossRestrictionIdsFor(seed).includes('lean-purses')) continue;
      const boards = settledBoards(seed, 0, carried, 0);
      const last = boards[boards.length - 1];
      assert.equal(leanPursesCut(last), cut, `carried ${carried}`);
      found = true;
    }
    assert.ok(found);
  }
});

test('Lean Purses: a shop purchase after the end text can move the real start away from the stated N (known; the text is read before the shop)', () => {
  // The Coin Purse adds gold at a shop between boards; leanPursesCut/N were computed from the pre-shop purse.
  let checked = 0;
  for (let seed = 1; seed <= 40; seed++) {
    for (const settled of settledBoards(seed, 0, 9, 0)) {
      if (settled.position.phase !== 'stop') continue;
      const before = Math.max(1, settled.gold) + itemLevel(settled, 'deep-pockets') - leanPursesCut(settled);
      const bought = buyCoinPurse({ ...settled, favors: 999 });
      const next = toMatch(leaveStop(bought), 0);
      const m = buildMatch(next);
      const real = m.game.players[m.humanSeat].coins;
      assert.ok(real > before, `seed ${seed}: the purse raised the real start (${before} -> ${real})`);
      checked++;
    }
  }
  assert.ok(checked > 0);
});

import { mapIdForSeed as mapIdOf } from '../scripts/core/runData.ts';

test('item text: Easy Stays and Sure Footing say 1 gold, not 2', () => {
  assert.equal(POWER_UPS.find((x) => x.id === 'easy-stays').effect, 'Next board: staying on a Rope Bridge or Cave-in costs 1 gold, not 2.');
  assert.equal(PERMANENT_ITEMS.find((x) => x.id === 'sure-footing').effect, 'Staying put on a Rope Bridge or Cave-in costs 1 gold, not 2.');
});

/** The stay cost offered in the move prompt for seat 0 under the given owned power-ups and gems. */
function stayCost(power, items) {
  const cfg = runConfig(2, power, items, 0).config;
  const s = createGame({ seed: 3, players: mk(2), config: { ...cfg, sideCards: 'none', layaway: false } });
  const seat = s.players.find((p) => p.id === 'p0').seat; // seat mods are keyed by input index; createGame shuffles the seats
  s.spaces[6] = { t: 'move', dir: 1, k: 0 };
  prep(s, seat, 6);
  const r = roll(s, seat);
  assert.equal(r.state.prompt.kind, 'move_choice');
  const before = r.state.players[seat].coins;
  const r2 = applyIntent(r.state, seat, { type: 'move_choice', move: false });
  assert.equal(before - r2.state.players[seat].coins, r.state.prompt.cost, 'the coins paid equal the offered cost');
  return r.state.prompt.cost;
}

test('stay cost in the move prompt: 2 with neither item, 1 with either, and (known) 0 with both, which makes the text inaccurate', () => {
  assert.equal(DEFAULTS.moveCost, 2);
  assert.equal(GAME_DATA.defaults.moveCost, 2);
  assert.equal(stayCost([], []), 2);
  assert.equal(stayCost(['easy-stays'], []), 1);
  assert.equal(stayCost([], ['sure-footing']), 1);
  assert.equal(stayCost(['easy-stays'], ['sure-footing']), 0, 'known: both owned stack to 0, the text says 1');
});
