import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame } from '../scripts/core/rules.ts';
import { adjacentSets } from '../scripts/core/deal.ts';
import { chooseIntent, RICH_BID } from '../scripts/core/ai.ts';
import { createMatch } from '../scripts/core/matchController.ts';
import {
  createRun, createRunFromProfile, defaultProfile, matchSetup, matchResult, runNext, chooseNode, leaveStop, runNode, createLessonMatch, RUN_ECONOMY,
  saveFromRun, encodeSave, decodeSave, snapshotMatch, restoreMatch,
} from '../scripts/core/runData.ts';

// Rich bidding: SeatMods.richBids (AI seats). Spare gold above 10 raises the bribe ceiling by min(8, floor(spare * share)), share weak 0 /
// average 0.15 / sharp 0.25, plus 2 when one player holds every set touching the set (completing or blocking). Off = the old rule, same rng draws.

const PLAYERS = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
const PERSONA = 'balanced'; // maxBribeOverPrice 2
const OVER = 2;
const PRICE = 3;

/** A rng that returns the queued numbers (cycling the last) and counts draws. */
function fakeRng(values) {
  let i = 0;
  const r = { draws: 0, next() { r.draws++; return values[Math.min(i++, values.length - 1)]; } };
  return r;
}

/** Seat 0 faces a bribe prompt on a set with nobody holding anything around it. */
function bribeState({ coins, min, rich, price = PRICE }) {
  const s = createGame({ seed: 3, players: PLAYERS, config: { layaway: true, boardLen: 20, sideCards: 'none' } });
  s.turn = 0; s.step = 'prompt'; s.phase = 'bribe';
  const tile = s.spaces.findIndex((c) => c.t === 'prop');
  const g = s.spaces[tile].g;
  s.players[0].coins = coins;
  s.prompt = { kind: 'bribe', seat: 0, set: g, tile, price, top: null, surcharge: 0, min, max: coins };
  if (rich !== undefined) s.config.seatMods = { 0: { richBids: rich } };
  return { s, g };
}
/** The highest `min` the seat still bids on, with a rng that never soft-passes. */
function ceilingOf(coins, skill, rich = true, setup) {
  let best = -1;
  for (let min = 1; min <= 60; min++) {
    const { s } = bribeState({ coins, min, rich });
    if (setup) setup(s);
    const i = chooseIntent(s, 0, PERSONA, fakeRng([0.9999]), skill);
    if (i.type === 'bribe') { assert.equal(i.amount, min); best = min; }
  }
  return best;
}

test('constants: reserve 10, extra capped at 8, shares weak 0 / average 0.15 / sharp 0.25, set bonus 2', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(RICH_BID)), { reserve: 10, maxExtra: 8, share: { weak: 0, average: 0.15, sharp: 0.25 }, setBonus: 2 });
});

test('sharp ceilings on a price-3 set with persona over 2: 12 gold 5, 24 gold 8, 38 gold 12, 50 gold 13', () => {
  assert.equal(ceilingOf(12, 'sharp'), 5);
  assert.equal(ceilingOf(24, 'sharp'), 8);
  assert.equal(ceilingOf(38, 'sharp'), 12);
  assert.equal(ceilingOf(50, 'sharp'), 13);
  assert.equal(PRICE + OVER, 5);
});

test('average uses share 0.15 and weak gets nothing extra, however rich', () => {
  // average at 50: floor(40 * .15) = 6 -> 3 + 2 + 6
  assert.equal(ceilingOf(50, 'average'), 11);
  assert.equal(ceilingOf(24, 'average'), 5 + Math.floor(14 * 0.15));
  for (const coins of [12, 24, 38, 50, 200]) assert.equal(ceilingOf(coins, 'weak'), 5, `weak at ${coins}`);
  // and weak with the flag is exactly weak without it
  for (const coins of [12, 50]) assert.equal(ceilingOf(coins, 'weak', true), ceilingOf(coins, 'weak', false));
});

test('the set bonus: +2 when one player holds every touching set and the extra is above 0, none when the neighbours are split or extra is 0', () => {
  const hold = (owners) => (s) => {
    const near = adjacentSets(s.spaces, s.prompt.set);
    assert.ok(near.length >= 2, 'the set has at least two neighbours');
    near.forEach((h, k) => { s.owners[h] = owners(k); });
  };
  assert.equal(ceilingOf(24, 'sharp', true, hold(() => 1)), 10, 'a rival holds every neighbour: 8 + 2');
  assert.equal(ceilingOf(24, 'sharp', true, hold(() => 0)), 10, 'the bidder holds every neighbour: 8 + 2');
  assert.equal(ceilingOf(24, 'sharp', true, hold((k) => k % 2)), 8, 'split neighbours: no bonus');
  assert.equal(ceilingOf(12, 'sharp', true, hold(() => 1)), 5, 'no extra, no bonus');
  assert.equal(ceilingOf(50, 'sharp', true, hold(() => 1)), 15);
  assert.equal(ceilingOf(24, 'sharp', false, hold(() => 1)), 5, 'off: nothing');
});

test('pass chance: 0 up to price+over+floor(extra/2), then linear to 1 just past the ceiling', () => {
  // sharp at 50 gold: extra 8, ceiling 13, soft = 5 + 4 = 9
  const at = (min, r) => { const { s } = bribeState({ coins: 50, min, rich: true }); return chooseIntent(s, 0, PERSONA, fakeRng([r]), 'sharp').type; };
  for (const min of [4, 5, 9]) assert.equal(at(min, 0), 'bribe', `min ${min}: never a soft pass`);
  assert.equal(at(9, 0.0001), 'bribe');
  assert.equal(at(10, 0.19), 'pass'); assert.equal(at(10, 0.21), 'bribe'); // 1/5
  assert.equal(at(11, 0.39), 'pass'); assert.equal(at(11, 0.41), 'bribe'); // 2/5
  assert.equal(at(13, 0.79), 'pass'); assert.equal(at(13, 0.81), 'bribe'); // 4/5
  assert.equal(at(14, 0), 'pass');
  // at the price itself there is no draw at all
  const { s } = bribeState({ coins: 50, min: PRICE, rich: true });
  const rng = fakeRng([0]);
  assert.equal(chooseIntent(s, 0, PERSONA, rng, 'sharp').type, 'bribe');
  assert.equal(rng.draws, 0);
});

/** The decision before rich bidding existed (ai.ts at a08a10f), for a sharp seat with no front-line persona. */
function oldDecision({ coins, min, max, price, over, left }, r) {
  if (min > price + over) return { type: 'pass', draws: 0 };
  let draws = 0;
  if (min > price) { draws = 1; if (r < (min - price) / (over + 1)) return { type: 'pass', draws }; }
  return { ...(coins - min >= left && min <= max ? { type: 'bribe', amount: min } : { type: 'pass' }), draws };
}

test('off (flag absent or false): the same decision and the same number of rng draws as before, over 600 random states', () => {
  let seed = 12345;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  let bribes = 0, passes = 0;
  for (let n = 0; n < 600; n++) {
    const coins = 1 + Math.floor(rnd() * 60);
    const price = 1 + Math.floor(rnd() * 8);
    const min = price + Math.floor(rnd() * 10);
    const max = Math.min(coins, min + Math.floor(rnd() * 5));
    const persona = ['balanced', 'cautious', 'bold', 'careful'][Math.floor(rnd() * 4)];
    const over = { balanced: 2, cautious: 2, bold: 3, careful: 2 }[persona];
    const left = persona === 'cautious' ? 2 : 1;
    const r = rnd();
    const want = oldDecision({ coins, min, max, price, over, left }, r);
    for (const rich of [undefined, false]) {
      const { s } = bribeState({ coins, min, rich, price });
      s.prompt.max = max;
      const rng = fakeRng([r]);
      const got = chooseIntent(s, 0, persona, rng, 'sharp');
      assert.equal(got.type, want.type, `n=${n} rich=${rich}`);
      if (want.type === 'bribe') assert.equal(got.amount, want.amount);
      assert.equal(rng.draws, want.draws, `n=${n} draws`);
    }
    if (want.type === 'bribe') bribes++; else passes++;
  }
  assert.ok(bribes > 50 && passes > 50, `mix ${bribes}/${passes}`);
});

test('on: a bid above price+over never leaves the seat under 10 gold; bids up to price+over keep the old floor', () => {
  let seed = 99;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296; };
  let above = 0;
  for (let n = 0; n < 1500; n++) {
    const coins = 1 + Math.floor(rnd() * 70);
    const price = 1 + Math.floor(rnd() * 6);
    const min = price + Math.floor(rnd() * 14);
    const skill = ['weak', 'average', 'sharp'][Math.floor(rnd() * 3)];
    const persona = ['balanced', 'cautious', 'bold', 'careful'][Math.floor(rnd() * 4)];
    const { s } = bribeState({ coins, min, rich: true, price });
    s.prompt.max = Math.min(coins, min + 3);
    const i = chooseIntent(s, 0, persona, fakeRng([0.9999]), skill);
    if (i.type !== 'bribe') continue;
    const over = { balanced: 2, cautious: 2, bold: 3, careful: 2 }[persona];
    if (i.amount > price + over) { above++; assert.ok(coins - i.amount >= 10, `coins ${coins} bid ${i.amount} price ${price} ${skill}`); }
    else assert.ok(coins - i.amount >= (persona === 'cautious' ? 2 : 1));
  }
  assert.ok(above > 20, `bids above the old ceiling were exercised: ${above}`);
});

test('matchSetup sets richBids on every rival seat of a run board and never on the person', () => {
  assert.equal(RUN_ECONOMY.richBids, true);
  for (let seed = 1; seed <= 8; seed++) for (const pick of [0, 9]) {
    let s = createRun(seed);
    for (let i = 0; i < 20 && s.status === 'playing'; i++) {
      const nx = runNext(s);
      if (nx.kind === 'choose') { s = chooseNode(s, nx.options[Math.min(pick, nx.options.length - 1)].id); continue; }
      if (nx.kind !== 'match') { s = leaveStop(s); continue; }
      for (const human of [0, 1]) {
        const setup = matchSetup(s, human);
        const mods = setup.config.seatMods;
        for (let k = 0; k < setup.players; k++) {
          if (k === human) assert.equal(mods[k].richBids, undefined, `board ${s.boardIndex}: the person is never rich-bidding`);
          else assert.equal(mods[k].richBids, true, `board ${s.boardIndex}: rival ${k}`);
        }
        if (human !== 0) continue; // createMatch always seats the person at input index 0
        const m = createMatch({ seed: 7, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: setup.config });
        const rich = m.game.players.filter((p) => m.game.config.seatMods?.[p.seat]?.richBids === true).map((p) => p.seat);
        assert.equal(rich.length, setup.players - 1, 'after the engine re-keys the seats');
        assert.ok(!rich.includes(m.humanSeat));
      }
      s = matchResult(s, { won: true });
    }
  }
});

test('the guided lesson board never has richBids, and a saved mid-board match keeps its rivals rich', () => {
  const lesson = createLessonMatch();
  assert.ok(!JSON.stringify(lesson.game.config).includes('richBids'));
  const run = createRunFromProfile(3, defaultProfile());
  // the start node's setup (board one) is what a run board would use; the lesson match is built apart from it
  assert.equal(matchSetup(run, 0).config.seatMods[1].richBids, true);
  const second = matchResult(run, { won: true });
  let s = second;
  for (let i = 0; i < 6 && runNext(s).kind !== 'match'; i++) s = runNext(s).kind === 'choose' ? chooseNode(s, runNext(s).options[0].id) : leaveStop(s);
  const setup = matchSetup(s, 0);
  const m = createMatch({ seed: 11, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: setup.config });
  const dec = decodeSave(encodeSave(saveFromRun(defaultProfile(), s, snapshotMatch(m))));
  assert.equal(dec.ok, true);
  const back = restoreMatch(dec.data.match);
  assert.ok(back !== null);
  const richOf = (x) => x.game.players.filter((p) => x.game.config.seatMods?.[p.seat]?.richBids === true).length;
  assert.equal(richOf(back), richOf(m));
  assert.equal(richOf(back), setup.players - 1);
});
