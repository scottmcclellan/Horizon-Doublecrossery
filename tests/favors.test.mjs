import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, matchResult as playResult } from '../scripts/core/matchController.ts';
import { netWorth } from '../scripts/core/rules.ts';
import {
  createRun, runNext, chooseNode, leaveStop, matchSetup, matchResult, runNode, goldForWin, goldAfterWin, goldFromMatch, ownKnockouts,
  branchDifficulty, branchRewardBonus, favorsForWin, favorGems, buyPowerUp, takePowerUp, stopOffers, stopHeader, stopAfterBoard,
  encodeSave, decodeSave, saveFromRun, defaultProfile, profileAfterRun, createRunFromProfile, mulberry32,
  POWER_UPS, RUN_ECONOMY, BRANCH_SKILL_POINTS, GEM_REWARDS, LESSON_MIN_PAYOUT, SAVE_VERSION,
} from '../scripts/core/runData.ts';

// Favors: the run-only currency. Earned on won boards (rival skill points plus 1 per own knockout), spent on power-ups, each of
// which lasts for the board that follows it (second-wind until its bailout is used); leftovers become gems when the run settles.

const PRICES = {
  'free-castle': 2, 'free-ogre': 2, 'thief-card': 2, 'tribute-rights': 2, 'cheap-ogres': 1, 'cheap-sieges': 1, 'easy-stays': 1,
  'toll-collector': 3, 'second-wind': 3,
};

// Mirrors runData.ts checksumOf (FNV-1a, 8 hex chars appended) so tests can hand-edit the JSON.
const checksum = (t) => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193) >>> 0; return h.toString(16).padStart(8, '0'); };
const unpack = (text) => JSON.parse(text.slice(0, -8));
const repack = (o) => { const j = JSON.stringify(o); return j + checksum(j); };
const findRunArray = (o) => {
  if (Array.isArray(o) && o.length >= 16 && typeof o[0] === 'number' && typeof o[1] === 'string' && Array.isArray(o[2])) return o;
  if (o && typeof o === 'object') for (const k of Object.keys(o)) { const r = findRunArray(o[k]); if (r) return r; }
  return null;
};
const roundTrip = (s) => { const d = decodeSave(encodeSave(saveFromRun(defaultProfile(), s, null))); assert.equal(d.ok, true, JSON.stringify(d).slice(0, 200)); return d.data.run; };

const skillSum = (node) => node.rivals.reduce((a, r) => a + BRANCH_SKILL_POINTS[r.skill], 0);

/** Advances through map choices and stops (leaving them untouched) until a match is next. */
function toMatch(s, pick = 0) {
  for (let i = 0; i < 12 && s.status === 'playing'; i++) {
    const nx = runNext(s);
    if (nx.kind === 'match') return s;
    if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.min(pick, nx.options.length - 1)].id);
    else s = leaveStop(s);
  }
  return s;
}
/** Wins boards (no knockouts, no gold) until the n-th stop of the run is reached; returns the state standing at it. */
function toStop(seed, n, pick = 0) {
  let s = createRun(seed);
  let seen = 0;
  for (let i = 0; i < 20; i++) {
    s = toMatch(s, pick);
    s = matchResult(s, { won: true });
    if (s.position.phase === 'stop' && ++seen === n) return s;
    if (s.position.phase === 'stop') s = leaveStop(s);
  }
  throw new Error('no stop');
}
const powerupIds = (s) => stopOffers(s).entries.filter((e) => e.kind === 'powerup').map((e) => e.id);
const humanMods = (setup) => setup.config.seatMods?.[0] ?? {};

test('prices: the nine power-ups cost Favors as specified, fat-purse is gone', () => {
  assert.deepEqual(Object.fromEntries(POWER_UPS.map((p) => [p.id, p.price])), PRICES);
  assert.equal(POWER_UPS.length, 9);
  assert.ok(!POWER_UPS.some((p) => p.id === 'fat-purse'));
  assert.equal(RUN_ECONOMY.favorPerOwnKnockout, 1);
  assert.equal(RUN_ECONOMY.favorsPerGem, 2);
  assert.equal(RUN_ECONOMY.knockoutBonus, undefined);
  assert.deepEqual(BRANCH_SKILL_POINTS, { weak: 1, average: 2, sharp: 3 });
});

test('offers carry currency favors for power-ups and the header reports Favors', () => {
  for (const kind of ['shop', 'powerup']) {
    let seed = 0;
    while (stopAfterBoard(seed, 2).kind !== kind) seed++;
    const s = toStop(seed, 1);
    const o = stopOffers({ ...s, favors: 2 });
    for (const e of o.entries) {
      if (e.kind === 'powerup') {
        assert.equal(e.currency, 'favors');
        assert.equal(e.price, kind === 'powerup' ? 0 : PRICES[e.id], 'free pick at a power-up stop, Favor price in the shop');
        assert.equal(e.affordable, e.price <= 2);
      } else assert.equal(e.currency, 'gems');
    }
    assert.equal(stopHeader(s).favors, s.favors);
  }
});

test('a new run starts with 0 Favors and 0 earned', () => {
  const s = createRun(5);
  assert.equal(s.favors, 0);
  assert.equal(s.favorsEarned, 0);
  assert.equal(createRunFromProfile(5, { ...defaultProfile(), gems: 9 }).favors, 0);
});

test('a won board pays the rivals skill points at the table plus 1 per own knockout; the lesson board by the same rule', () => {
  let boards = 0, sawLesson = 0;
  for (let seed = 1; seed <= 60; seed++) for (const pick of [0, 9]) {
    let s = toMatch(createRun(seed), pick);
    while (s.status === 'playing') {
      const node = runNode(s);
      const kos = (seed + s.boardIndex) % (node.rivals.length + 1);
      const expected = skillSum(node) + kos;
      assert.equal(branchDifficulty(node.rivals), skillSum(node));
      assert.equal(favorsForWin(s, kos), expected);
      const after = matchResult(s, { won: true, ownKnockouts: kos });
      assert.equal(after.favors, s.favors + expected, `seed ${seed} board ${s.boardIndex}`);
      assert.equal(after.favorsEarned, s.favorsEarned + expected);
      assert.ok(expected >= node.rivals.length, 'every rival pays at least 1');
      if (s.boardIndex === 1) sawLesson++;
      boards++;
      s = toMatch(after, pick);
    }
  }
  assert.ok(boards > 200 && sawLesson > 0);
  // without a knockouts figure only the table pays; garbage figures pay nothing extra
  const s = toMatch(createRun(3), 0);
  const base = skillSum(runNode(s));
  assert.equal(matchResult(s, { won: true }).favors, base);
  for (const bad of [-4, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(matchResult(s, { won: true, ownKnockouts: bad }).favors, base, String(bad));
  assert.equal(matchResult(s, { won: true, ownKnockouts: 1.9 }).favors, base + 1);
});

test('a loss pays no Favors, ends the run, keeps what was earned; a knockout figure on a loss is ignored', () => {
  let s = toMatch(createRun(7), 0);
  s = toMatch(matchResult(s, { won: true, ownKnockouts: 1 }), 0);
  const before = s;
  assert.ok(before.favors > 0);
  const lost = matchResult(before, { won: false, ownKnockouts: 2, goldAfter: 99 });
  assert.equal(lost.status, 'lost');
  assert.equal(lost.favors, before.favors);
  assert.equal(lost.favorsEarned, before.favorsEarned);
  assert.deepEqual(runNext(lost), { kind: 'end', won: false });
  // a loss on board one: nothing at all
  const first = matchResult(createRun(7), { won: false, ownKnockouts: 3 });
  assert.equal(first.favors, 0);
  assert.equal(first.favorsEarned, 0);
});

test('Favors are earned once per board: a second matchResult throws; a mid-board save round trip does not pay again', () => {
  const s = toMatch(createRun(11), 0);
  const won = matchResult(s, { won: true, ownKnockouts: 1 });
  assert.throws(() => matchResult(won, { won: true, ownKnockouts: 1 }));
  assert.throws(() => matchResult(won, { won: false }));
  const frozen = Object.freeze({ ...s });
  matchResult(frozen, { won: true });
  assert.equal(s.favors, 0, 'the input state is not mutated');
  // saved while the board is being played (phase match): resuming keeps Favors and pays only when the result comes in
  const mid = roundTrip(s);
  assert.equal(mid.favors, s.favors);
  assert.equal(mid.favorsEarned, s.favorsEarned);
  assert.equal(matchResult(mid, { won: true, ownKnockouts: 1 }).favors, won.favors);
  // matchSetup, runNext and saving never change Favors
  matchSetup(s); runNext(s);
  assert.equal(s.favors, 0);
});

test('gold after a won board is exactly the net worth (no bounty, no knockout gold); the lesson keeps its payout rule and floor', () => {
  for (let seed = 1; seed <= 20; seed++) {
    let s = toMatch(createRun(seed), 0);
    s = toMatch(matchResult(s, { won: true }), 0);
    assert.ok(s.boardIndex > 1);
    for (const worth of [0, 1, 7, 33, 120, 20.9]) {
      const g = goldAfterWin({ ...s, gold: 55 }, worth, true);
      assert.equal(g, Math.floor(worth));
      const won = matchResult({ ...s, gold: 55 }, { won: true, goldAfter: g, ownKnockouts: 3 });
      assert.equal(won.gold, Math.floor(worth), 'replaces run gold; knockouts add no gold');
    }
    assert.equal(goldAfterWin(s, 40, false), 0);
  }
  // the lesson (board one): goldForWin is coin payout plus node bounty with its floor, unchanged by Favors; gems unchanged
  for (let seed = 1; seed <= 20; seed++) {
    const s = toMatch(createRun(seed), 0);
    assert.equal(s.boardIndex, 1);
    for (const coins of [0, 3, 10, 25]) {
      const base = goldFromMatch(coins, true) + branchRewardBonus(runNode(s));
      assert.equal(goldForWin(s, coins, true), Math.max(base, LESSON_MIN_PAYOUT));
      assert.equal(goldForWin(s, coins, false), 0);
    }
    assert.equal(goldAfterWin(s, 0, true), LESSON_MIN_PAYOUT, 'board-one floor');
    const won = matchResult(s, { won: true, siegeWins: 2, goldAfter: s.gold + goldForWin(s, 10, true), ownKnockouts: 1 });
    assert.equal(won.gems, GEM_REWARDS.matchWin + 2 * GEM_REWARDS.siegeWin);
    assert.equal(won.gold, s.gold + goldForWin(s, 10, true));
    assert.equal(won.favors, skillSum(runNode(s)) + 1, 'the lesson pays Favors by the same rule');
  }
});

test('spending: a purchase takes exactly the price in Favors, never gold, never earned; cannot overspend; never negative', () => {
  let seed = 0;
  while (stopAfterBoard(seed, 2).kind !== 'shop') seed++;
  const s0 = toStop(seed, 1);
  const entries = stopOffers(s0).entries.filter((e) => e.kind === 'powerup');
  assert.ok(entries.length > 0);
  for (const e of entries) {
    const price = PRICES[e.id];
    const s = { ...s0, gold: 77, favors: price };
    const b = buyPowerUp(s, e.id);
    assert.equal(b.favors, 0);
    assert.equal(b.gold, 77);
    assert.equal(b.favorsEarned, s.favorsEarned);
    assert.deepEqual(b.ownedPowerUpIds, [e.id]);
    assert.deepEqual(b.history.at(-1), { type: 'buy', boardIndex: s.boardIndex, ref: e.id });
    // one Favor short, however much gold: rejected and the state is untouched
    const poor = { ...s0, gold: 9999, favors: price - 1 };
    const snap = JSON.stringify(poor);
    assert.throws(() => buyPowerUp(poor, e.id), /costs/);
    assert.equal(JSON.stringify(poor), snap);
    assert.throws(() => buyPowerUp(b, e.id), /already owned/);
    assert.equal(stopOffers({ ...s0, favors: price - 1 }).entries.find((x) => x.id === e.id).affordable, false);
    assert.equal(stopOffers({ ...s0, favors: price }).entries.find((x) => x.id === e.id).affordable, true);
  }
  // buying several in a row cannot drive Favors below zero
  let s = { ...s0, favors: 100 };
  for (const e of entries) { s = buyPowerUp(s, e.id); assert.ok(s.favors >= 0); }
  assert.equal(s.favors, 100 - entries.reduce((a, e) => a + PRICES[e.id], 0));
  // the free pick at a power-up stop costs nothing
  let pseed = 0;
  while (stopAfterBoard(pseed, 2).kind !== 'powerup') pseed++;
  const p = toStop(pseed, 1);
  const id = powerupIds(p)[0];
  const t = takePowerUp(p, id);
  assert.equal(t.favors, p.favors);
  assert.equal(t.gold, p.gold);
  assert.deepEqual(t.ownedPowerUpIds, [id]);
});

test('every power-up is active on its board: matchSetup builds the seat mods from ownedPowerUpIds', () => {
  const s = toMatch(createRun(4), 0);
  for (const p of POWER_UPS) {
    const set = matchSetup({ ...s, ownedPowerUpIds: [p.id] });
    const mods = humanMods(set);
    if (p.seat) for (const [k, v] of Object.entries(p.seat)) assert.equal(mods[k], v, `${p.id} ${k}`);
    for (const ch of p.changes) assert.equal(set.config[ch.field], ch.value, `${p.id} ${ch.field}`);
    const m = createMatch({ seed: 5, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config });
    if (p.seat) for (const [k, v] of Object.entries(p.seat)) assert.equal(m.game.config.seatMods?.[m.humanSeat]?.[k], v, `${p.id} in the engine`);
  }
  const none = humanMods(matchSetup(s));
  for (const p of POWER_UPS) if (p.seat) for (const k of Object.keys(p.seat)) assert.equal(none[k], undefined, `${k} absent without a power-up`);
});

/** Plays to the first stop (after board 2) and picks `id` there (power-up stop: free pick; shop: bought with spare Favors). */
function takeAtFirstStop(seed, id) {
  let s = toStop(seed, 1);
  assert.ok(powerupIds(s).includes(id), `${id} is offered`);
  s = stopOffers(s).kind === 'shop' ? buyPowerUp({ ...s, favors: s.favors + 50 }, id) : takePowerUp(s, id);
  return s;
}

test('expiry: picked at the stop after board 2, active on board 3, gone after it; visiting a stop expires nothing', () => {
  for (let seed = 0; seed < 40; seed++) {
    let s = toStop(seed, 1);
    const id = powerupIds(s).find((x) => x !== 'second-wind');
    if (id === undefined) continue;
    s = takeAtFirstStop(seed, id);
    assert.deepEqual(s.ownedPowerUpIds, [id]);
    const left = leaveStop(s);
    assert.deepEqual(left.ownedPowerUpIds, [id], 'leaving the stop expires nothing');
    const b3 = toMatch(left, 0);
    assert.equal(b3.boardIndex, 3);
    assert.deepEqual(b3.ownedPowerUpIds, [id], 'choosing the route expires nothing');
    const item = POWER_UPS.find((p) => p.id === id);
    for (const [k, v] of Object.entries(item.seat)) assert.equal(humanMods(matchSetup(b3))[k], v, `${id} active on board 3`);
    const done3 = matchResult(b3, { won: true });
    assert.deepEqual(done3.ownedPowerUpIds, [], 'gone once board 3 ends');
    const b4 = toMatch(done3.position.phase === 'stop' ? leaveStop(done3) : done3, 0);
    for (const k of Object.keys(item.seat)) assert.equal(humanMods(matchSetup(b4))[k], undefined, `${id} not active on board 4`);
    // a loss ends the run and also clears it
    assert.deepEqual(matchResult(b3, { won: false }).ownedPowerUpIds, []);
  }
});

test('expiry: second-wind stays across boards until its bailout is used, then goes (win or loss)', () => {
  const s = toMatch(createRun(8), 0);
  const withSw = { ...s, ownedPowerUpIds: ['second-wind'] };
  let cur = withSw;
  for (let i = 0; i < 2; i++) {
    cur = toMatch(matchResult(cur, { won: true, bailoutUsed: false }), 0);
    assert.deepEqual(cur.ownedPowerUpIds, ['second-wind'], `still owned after unused board ${i + 1}`);
    assert.equal(cur.bailoutUsed, false);
    assert.equal(matchSetup(cur).config.bailout, true, 'the bailout is on the board');
  }
  const used = matchResult(cur, { won: true, bailoutUsed: true });
  assert.deepEqual(used.ownedPowerUpIds, []);
  assert.equal(used.bailoutUsed, true);
  const usedLoss = matchResult(cur, { won: false, bailoutUsed: true });
  assert.deepEqual(usedLoss.ownedPowerUpIds, []);
  // other power-ups held next to it expire as usual and it keeps its place
  const mixed = matchResult({ ...s, ownedPowerUpIds: ['free-ogre', 'second-wind', 'cheap-ogres'] }, { won: true });
  assert.deepEqual(mixed.ownedPowerUpIds, ['second-wind']);
  const mixedUsed = matchResult({ ...s, ownedPowerUpIds: ['free-ogre', 'second-wind'] }, { won: true, bailoutUsed: true });
  assert.deepEqual(mixedUsed.ownedPowerUpIds, []);
  // the saved run keeps a pending second-wind
  assert.deepEqual(roundTrip(cur).ownedPowerUpIds, ['second-wind']);
});

test('re-buy: an expired power-up is offered and bought (or picked) again at a later stop; history and save round trip', () => {
  let found = 0;
  for (let seed = 0; seed < 300 && found < 5; seed++) {
    const first = toStop(seed, 1);
    // the stop after board 4 on the same route, nothing picked at the first
    let s = toMatch(leaveStop(first), 0);
    s = matchResult(s, { won: true });
    s = toMatch(s.position.phase === 'stop' ? leaveStop(s) : s, 0);
    s = matchResult(s, { won: true });
    if (s.position.phase !== 'stop') continue;
    const second = s;
    const common = powerupIds(first).filter((id) => powerupIds(second).includes(id));
    if (common.length === 0) continue;
    const id = common[0];
    // the real path: take it at the first stop, play board 3 (it expires), reach the second stop
    let p = stopOffers(first).kind === 'shop' ? buyPowerUp({ ...first, favors: 50 }, id) : takePowerUp(first, id);
    assert.deepEqual(p.ownedPowerUpIds, [id]);
    p = toMatch(leaveStop(p), 0);
    p = matchResult(p, { won: true });
    assert.deepEqual(p.ownedPowerUpIds, [], 'expired after board 3');
    if (p.position.phase === 'stop') p = leaveStop(p); // not expected at board 3, kept for safety
    p = toMatch(p, 0);
    p = matchResult(p, { won: true });
    assert.equal(p.position.phase, 'stop');
    const entry = stopOffers(p).entries.find((e) => e.id === id);
    assert.ok(entry, `${id} is offered again`);
    assert.equal(entry.owned, false);
    const again = stopOffers(p).kind === 'shop' ? buyPowerUp({ ...p, favors: p.favors + 50 }, id) : takePowerUp(p, id);
    assert.deepEqual(again.ownedPowerUpIds, [id]);
    const refs = again.history.filter((h) => (h.type === 'buy' || h.type === 'take') && h.ref === id);
    assert.equal(refs.length, 2, 'both purchases are in the history');
    assert.deepEqual(roundTrip(again), again);
    found++;
  }
  assert.ok(found > 0, 'a seed offering the same power-up at both stops exists');
});

test('end of run: leftover Favors convert to gems at 2 per gem (floor), once, for won, lost and knockout-exit runs', () => {
  assert.equal(favorGems(0), 0);
  assert.equal(favorGems(1), 0);
  assert.equal(favorGems(2), 1);
  assert.equal(favorGems(5), 2);
  assert.equal(favorGems(-3), 0);
  const p0 = { ...defaultProfile(), gems: 4 };
  // won run
  let w = createRunFromProfile(21, p0);
  for (let i = 0; i < 20 && w.status === 'playing'; i++) w = toMatch(w, 0).status === 'playing' ? matchResult(toMatch(w, 0), { won: true }) : w;
  assert.equal(w.status, 'won');
  assert.ok(w.favors > 0);
  const pw = profileAfterRun(p0, w);
  assert.equal(pw.gems, w.gems + Math.floor(w.favors / 2));
  assert.equal(profileAfterRun(pw, w).gems, pw.gems, 'settling the same run again pays nothing more');
  assert.equal(profileAfterRun(profileAfterRun(pw, w), w).gems, pw.gems);
  // lost run: the knocked-out-mid-board exit calls matchResult(won false) at once; Favors from earlier boards still convert, once
  let l = createRunFromProfile(22, p0);
  l = toMatch(matchResult(toMatch(l, 0), { won: true, ownKnockouts: 1 }), 0);
  const earned = l.favors;
  assert.ok(earned >= 2);
  const out = matchResult(l, { won: false, ownKnockouts: 2 });
  assert.equal(out.favors, earned, 'the exit pays no Favors');
  const po = profileAfterRun(p0, out);
  assert.equal(po.gems, out.gems + Math.floor(earned / 2));
  assert.equal(profileAfterRun(po, out).gems, po.gems);
  // an odd leftover loses the half gem
  const odd = matchResult({ ...l, favors: 5 }, { won: false });
  assert.equal(profileAfterRun(p0, odd).gems, odd.gems + 2);
  // a second run with the same seed but another run number settles on its own
  const next = { ...out, runNo: out.runNo + 1 };
  assert.equal(profileAfterRun(po, next).gems, out.gems + Math.floor(earned / 2));
  // a run that is still playing never settles gems on its own: the converter is only reached from the end paths
  assert.equal(favorGems(l.favors), Math.floor(l.favors / 2));
});

test('save: version stays 2, the run array has 19 elements (favors at 17, favorsEarned at 18), full round trip', () => {
  assert.equal(SAVE_VERSION, 2);
  let s = toStop(3, 1);
  s = { ...s, favors: 9 };
  const text = encodeSave(saveFromRun(defaultProfile(), s, null));
  const arr = findRunArray(unpack(text));
  assert.equal(arr.length, 19);
  assert.equal(arr[17], 9);
  assert.equal(arr[18], s.favorsEarned);
  const back = roundTrip(s);
  assert.deepEqual(back, s);
  assert.equal(back.favors, 9);
  // a run that spent: earned stays above favors
  let spent = toStop((() => { let k = 0; while (stopAfterBoard(k, 2).kind !== 'shop') k++; return k; })(), 1);
  spent = buyPowerUp({ ...spent, favors: 20, favorsEarned: 20 }, powerupIds(spent)[0]);
  assert.deepEqual(roundTrip(spent), spent);
});

test('save compatibility: 16, 17 and 18 element runs load padded with zeros; 19 is current; bad or longer arrays are refused', () => {
  const s = { ...toStop(5, 1), favors: 6, gemsEarned: 5 };
  const parsed = unpack(encodeSave(saveFromRun(defaultProfile(), s, null)));
  const arr = findRunArray(parsed);
  const full = [...arr];
  for (const len of [16, 17, 18]) {
    arr.length = 0;
    arr.push(...full.slice(0, len));
    const d = decodeSave(repack(parsed));
    assert.equal(d.ok, true, `length ${len}: ${JSON.stringify(d).slice(0, 200)}`);
    const r = d.data.run;
    assert.ok(r !== null, `length ${len} keeps the run`);
    assert.equal(r.favors, len >= 18 ? s.favors : 0);
    assert.equal(r.favorsEarned, 0, 'index 18 is always padded here');
    assert.equal(r.gemsEarned, len >= 17 ? s.gemsEarned : 0);
    assert.equal(r.gold, s.gold);
    assert.equal(findRunArray(unpack(encodeSave(d.data))).length, 19, 're-encodes as 19');
  }
  // too short, too long, and garbage Favor values do not yield a run
  for (const mutate of [(a) => { a.length = 15; }, (a) => { a.push(0); }, (a) => { a[17] = -1; }, (a) => { a[18] = 'x'; }, (a) => { a[17] = 1.5; }]) {
    arr.length = 0;
    arr.push(...full);
    mutate(arr);
    const d = decodeSave(repack(parsed));
    assert.ok(!d.ok || d.data.run === null, 'a malformed run is not loaded');
  }
});

test('save compatibility: a saved fat-purse loads with the id dropped, in the owned list and in the history', () => {
  const s = toStop(5, 1);
  const parsed = unpack(encodeSave(saveFromRun(defaultProfile(), s, null)));
  const arr = findRunArray(parsed);
  arr[8] = ['fat-purse', 'free-ogre'];
  const d = decodeSave(repack(parsed));
  assert.equal(d.ok, true);
  assert.deepEqual(d.data.run.ownedPowerUpIds, ['free-ogre']);
  // history tokens naming it (a bought or taken fat-purse) still load: rename a real buy token
  let seed = 0;
  while (stopAfterBoard(seed, 2).kind !== 'shop') seed++;
  const shop = toStop(seed, 1);
  const id = powerupIds(shop)[0];
  const bought = buyPowerUp({ ...shop, favors: 50 }, id);
  const p2 = unpack(encodeSave(saveFromRun(defaultProfile(), bought, null)));
  const a2 = findRunArray(p2);
  assert.ok(a2[13].some((t) => t.endsWith(`:${id}`)), 'the buy is in the history');
  a2[13] = a2[13].map((t) => (t.endsWith(`:${id}`) ? t.slice(0, -id.length) + 'fat-purse' : t));
  a2[8] = ['fat-purse'];
  const d2 = decodeSave(repack(p2));
  assert.equal(d2.ok, true);
  assert.ok(d2.data.run !== null, 'the run with a fat-purse history token loads');
  assert.deepEqual(d2.data.run.ownedPowerUpIds, []);
  // an unknown id that never was a power-up still drops the run
  arr[8] = ['no-such-powerup'];
  const bad = decodeSave(repack(parsed));
  assert.ok(!bad.ok || bad.data.run === null);
});

test('a full simulated run through the real functions keeps the Favor invariants on every board', () => {
  let boards = 0, spentTotal = 0, bought = 0, taken = 0, losses = 0, kosSeen = 0;
  for (let seed = 1; seed <= 36; seed++) {
    const rng = mulberry32(seed * 977 + 13);
    let s = createRunFromProfile(seed, { ...defaultProfile(), runsStarted: 2 });
    let spent = 0;
    while (s.status === 'playing') {
      s = toMatch(s, seed % 2 ? 0 : 9);
      const node = runNode(s);
      const set = matchSetup(s);
      // power-ups held now are exactly the ones that last for this board
      for (const id of s.ownedPowerUpIds) {
        const it = POWER_UPS.find((p) => p.id === id);
        if (it.seat) for (const [k, v] of Object.entries(it.seat)) assert.equal(humanMods(set)[k], v, `${id} active, seed ${seed} board ${s.boardIndex}`);
      }
      const m = createMatch({ seed: 4000 + seed * 10 + s.boardIndex, players: set.players, personas: [...set.personas], skills: set.skills, config: set.config });
      for (let i = 0; i < 6000 && playResult(m) === null; i++) {
        const a = whoActs(m);
        if (a.human) {
          const o = humanOptions(m);
          const x = o[Math.floor(rng() * o.length)];
          const r = applyHuman(m, x.type === 'bribe' ? { type: 'bribe', amount: x.min } : x.type === 'siege' ? { type: 'siege', from: x.from, to: x.to } : x.type === 'thief' ? { type: 'thief', target: x.target } : x);
          assert.ok(r.ok, r.reason);
        } else stepAi(m);
      }
      const res = playResult(m);
      const humanWon = res === null ? true : seed % 3 === 0 ? res.humanWon : true;
      const worth = netWorth(m.game, m.humanSeat);
      const kos = ownKnockouts(m.game, m.humanSeat);
      kosSeen += kos;
      const bailoutUsed = (m.game.bailouts ?? []).includes(m.humanSeat);
      const goldAfter = goldAfterWin(s, worth, humanWon);
      const before = s;
      s = matchResult(s, { won: humanWon, goldAfter, ownKnockouts: kos, bailoutUsed });
      boards++;
      // invariants after every board
      assert.ok(s.favors >= 0 && Number.isInteger(s.favors));
      assert.equal(s.favors, s.favorsEarned - spent, 'Favors = earned - spent');
      assert.ok(s.favorsEarned >= before.favorsEarned);
      assert.equal(s.ownedPowerUpIds.every((id) => id === 'second-wind'), true, 'only second-wind survives a board');
      if (bailoutUsed) { assert.ok(!s.ownedPowerUpIds.includes('second-wind')); }
      if (humanWon) {
        assert.equal(s.favorsEarned - before.favorsEarned, skillSum(node) + kos);
        assert.equal(s.gold, goldAfter);
        if (before.boardIndex > 1) assert.equal(s.gold, Math.floor(worth), 'gold = net worth exactly');
      } else {
        losses++;
        assert.equal(s.status, 'lost');
        assert.equal(s.favors, before.favors);
        assert.equal(s.favorsEarned, before.favorsEarned);
        assert.deepEqual(s.ownedPowerUpIds, bailoutUsed ? [] : before.ownedPowerUpIds.filter((id) => id === 'second-wind'), 'a lost run keeps only an unused second-wind');
        break;
      }
      if (s.status === 'won') { assert.deepEqual(s.ownedPowerUpIds, bailoutUsed ? [] : before.ownedPowerUpIds.filter((id) => id === 'second-wind'), 'a won run keeps only an unused second-wind'); break; }
      assert.deepEqual(roundTrip(s), s, 'save round trip after the board');
      if (s.position.phase === 'stop') {
        const o = stopOffers(s);
        const pool = o.entries.filter((e) => e.kind === 'powerup' && !e.owned);
        if (o.kind === 'powerup') {
          const pick = pool[Math.floor(rng() * pool.length)];
          const t = takePowerUp(s, pick.id);
          assert.equal(t.favors, s.favors);
          s = t; taken++;
        } else {
          for (const e of pool) {
            if (rng() < 0.7) {
              const f = s.favors;
              if (f < e.price) { assert.throws(() => buyPowerUp(s, e.id), /costs/); continue; }
              s = buyPowerUp(s, e.id);
              spent += e.price; spentTotal += e.price; bought++;
              assert.equal(s.favors, f - e.price);
            }
          }
        }
        const held = [...s.ownedPowerUpIds];
        s = leaveStop(s);
        assert.deepEqual(s.ownedPowerUpIds, held, 'leaving a stop expires nothing');
        assert.equal(s.favors, s.favorsEarned - spent);
      }
    }
    // settle: gems = run gems + floor(leftover / 2), once
    const prof = profileAfterRun(defaultProfile(), s);
    assert.equal(prof.gems, s.gems + Math.floor(s.favors / 2));
    assert.equal(profileAfterRun(prof, s).gems, prof.gems);
  }
  assert.ok(boards > 100, `boards ${boards}`);
  assert.ok(bought > 0 && taken > 0 && spentTotal > 0, `bought ${bought} taken ${taken}`);
  assert.ok(losses > 0, 'a lost run was simulated');
  assert.ok(kosSeen > 0, 'a person knockout happened somewhere');
});
