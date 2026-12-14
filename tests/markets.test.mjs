import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRun, runNext, chooseNode, matchResult, matchSetup, leaveStop, buyPowerUp, stopOffers, stopAfterBoard, runNode, runMap,
  encodeSave, decodeSave, saveFromRun, defaultProfile, STOP_AFTER_BOARDS, BRANCH_MAP_IDS, POWER_UPS, SHOP_OFFER_COUNT,
} from '../scripts/core/runData.ts';
import * as runData from '../scripts/core/runData.ts';

// Every stop of a run is a market; markets come after boards 2, 4 and 5 (the last one right before the boss on the normal route).

const roundTripRun = (s) => {
  const text = encodeSave(saveFromRun(defaultProfile(), s, null));
  const d = decodeSave(text);
  assert.ok(d.ok, d.reason);
  assert.equal(encodeSave(d.data), text, 'decoded run re-encodes to the same text');
  return d.data.run;
};

/** Wins boards (routePick chooses among options) until the run sits at the stop after `board`; null if the route has none. */
function toStopAfter(s, board, gauntlet = false) {
  for (let g = 0; g < 40 && s.status === 'playing'; g++) {
    if (s.position.phase === 'stop' && s.boardIndex === board) return s;
    const nx = runNext(s);
    if (nx.kind === 'match') s = matchResult(s, { won: true });
    else if (nx.kind === 'choose') {
      const linksGauntlet = (o) => runMap(s).nodes.find((n) => n.id === o.id).links.includes('gauntlet');
      const pick = gauntlet ? (nx.options.find((o) => o.gauntlet) ?? nx.options.find(linksGauntlet) ?? nx.options[0]) : (nx.options.find((o) => !o.gauntlet) ?? nx.options[0]);
      s = chooseNode(s, pick.id);
    } else s = leaveStop(s);
  }
  return null;
}

/** All won-every-board playthroughs: the list of states reached, one per route (DFS over choices). */
function allRoutes(s, out = [], trail = []) {
  for (let g = 0; g < 40; g++) {
    if (s.status !== 'playing') { out.push({ s, trail }); return out; }
    const nx = runNext(s);
    if (nx.kind === 'match') s = matchResult(s, { won: true });
    else if (nx.kind === 'choose') {
      for (const o of nx.options) allRoutes(chooseNode(s, o.id), out, [...trail]);
      return out;
    } else { trail = [...trail, `${s.boardIndex}:${nx.kind}`]; s = leaveStop(s); }
  }
  throw new Error('route did not finish');
}

test('removed symbols are gone and the cadence constant is [2, 4, 5]', () => {
  assert.deepEqual([...STOP_AFTER_BOARDS], [2, 4, 5]);
  for (const name of ['takePowerUp', 'POWERUP_PICKS_PER_STOP', 'POWERUP_OFFER_COUNT']) assert.equal(runData[name], undefined, name);
  for (let seed = 0; seed < 40; seed++) {
    assert.equal(stopAfterBoard(seed, 1), null);
    assert.equal(stopAfterBoard(seed, 3), null);
    assert.equal(stopAfterBoard(seed, 6), null);
    for (const b of STOP_AFTER_BOARDS) assert.deepEqual(stopAfterBoard(seed, b), { id: `s${b}`, kind: 'shop', boardIndex: b });
  }
});

test('every route of every layout, with and without the gauntlet: only markets, never back to back, none after the boss, a market right before the boss', () => {
  let normal = 0, shortcut = 0;
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 5; seed++) {
    for (const { s, trail } of allRoutes(createRun(seed, { mapId }))) {
      assert.equal(s.status, 'won');
      const gauntlet = s.visited.includes('gauntlet');
      const boards = s.visited.length;
      assert.equal(boards, gauntlet ? 5 : 6);
      const stops = s.history.filter((h) => h.type === 'stop');
      assert.deepEqual(stops.map((h) => h.boardIndex), gauntlet ? [2, 4] : [2, 4, 5], `${mapId} ${seed}`);
      assert.deepEqual(stops.map((h) => h.ref), stops.map((h) => `s${h.boardIndex}`));
      assert.ok(trail.every((t) => t.endsWith(':shop')));
      // history alternates match / stop? never two stops adjacent, and the last entry is the boss match
      for (let i = 1; i < s.history.length; i++) assert.ok(!(s.history[i].type === 'stop' && s.history[i - 1].type === 'stop'));
      assert.equal(s.history.at(-1).type, 'match');
      assert.equal(s.history.at(-2).type, 'leave', 'the last stop is the one right before the boss');
      assert.equal(s.history.at(-2).boardIndex, boards - 1);
      assert.ok(runNode(s).boss);
      if (gauntlet) shortcut++; else normal++;
    }
  }
  assert.ok(normal > 0 && shortcut > 0, `normal ${normal}, shortcut ${shortcut}`);
});

test('winning board 5 on the normal route opens the market, then the boss board', () => {
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 4; seed++) {
    let s = toStopAfter(createRun(seed, { mapId }), 4);
    s = leaveStop(s);
    s = chooseNode(s, runNext(s).options.find((o) => !o.gauntlet).id);
    assert.equal(s.boardIndex, 5);
    assert.equal(runNode(s).boss, false);
    s = matchResult(s, { won: true });
    assert.deepEqual(runNext(s), { kind: 'shop', nodeId: 's5' });
    assert.equal(stopOffers(s).entries.length, SHOP_OFFER_COUNT);
    s = leaveStop(s);
    const nx = runNext(s);
    assert.equal(nx.kind, 'choose');
    assert.equal(nx.options.length, 1);
    s = chooseNode(s, nx.options[0].id);
    assert.equal(s.boardIndex, 6);
    assert.ok(runNode(s).boss);
    assert.equal(runNext(s).kind, 'match');
  }
});

test('on the shortcut the second market (after board 4) already precedes the boss; there is no market after board 5', () => {
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 4; seed++) {
    let s = toStopAfter(createRun(seed, { mapId }), 4, true);
    assert.ok(s, 'a gauntlet route reaches a stop after board 4');
    assert.ok(s.visited.includes('gauntlet'));
    s = leaveStop(s);
    const nx = runNext(s);
    assert.equal(nx.kind, 'choose');
    s = chooseNode(s, nx.options[0].id);
    assert.ok(runNode(s).boss);
    assert.equal(s.boardIndex, 5);
    s = matchResult(s, { won: true });
    assert.deepEqual(runNext(s), { kind: 'end', won: true });
  }
});

test('leaving a market without buying changes nothing but the position; a lost run never reaches a market', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const at = toStopAfter(createRun(seed), 2);
    const left = leaveStop(at);
    assert.equal(left.favors, at.favors);
    assert.equal(left.gold, at.gold);
    assert.equal(left.gems, at.gems);
    assert.deepEqual(left.ownedPowerUpIds, []);
    assert.deepEqual(left.ownedItemIds, at.ownedItemIds);
    assert.equal(runNext(left).kind, 'choose');
    const lost = matchResult(createRun(seed), { won: false });
    assert.equal(lost.status, 'lost');
    assert.throws(() => stopOffers(lost));
  }
});

test('a bought power-up lasts one board and is offered and bought again at the next market', () => {
  let found = 0;
  for (let seed = 1; seed <= 60 && found < 5; seed++) {
    let s = toStopAfter(createRun(seed), 2);
    const first = new Set(stopOffers(s).entries.filter((e) => e.kind === 'powerup').map((e) => e.id));
    let p = toStopAfter(createRun(seed), 2);
    let q = leaveStop(p);
    q = chooseNode(q, runNext(q).options[0].id);
    q = matchResult(q, { won: true });
    q = chooseNode(q, runNext(q).options[0].id); // board 4 entered? board 3 cleared -> board 4
    q = matchResult(q, { won: true });
    assert.equal(q.position.phase, 'stop');
    const second = stopOffers(q).entries.filter((e) => e.kind === 'powerup').map((e) => e.id);
    const common = second.filter((id) => first.has(id) && id !== 'second-wind');
    if (common.length === 0) continue;
    const id = common[0];
    s = buyPowerUp({ ...s, favors: s.favors + 50 }, id);
    s = leaveStop(s);
    s = chooseNode(s, runNext(s).options[0].id);
    assert.deepEqual(s.ownedPowerUpIds, [id], 'active on board 3');
    s = matchResult(s, { won: true });
    assert.deepEqual(s.ownedPowerUpIds, [], 'gone after board 3');
    s = chooseNode(s, runNext(s).options[0].id);
    s = matchResult(s, { won: true });
    const entry = stopOffers(s).entries.find((e) => e.id === id);
    assert.ok(entry && !entry.owned);
    const again = buyPowerUp({ ...s, favors: s.favors + 50 }, id);
    assert.deepEqual(again.ownedPowerUpIds, [id]);
    found++;
  }
  assert.ok(found > 0);
});

// ---------------------------------------------------------------- saves made under the old free-pick rules
// The old save text had the same shape; what differed was which stops were free-pick stops (decided by the seed) and a
// 'take' history token with picks = 1. These states are built by hand in that shape.

function oldFreePickStop(seed, board, withTake) {
  let s = toStopAfter(createRun(seed), board);
  assert.ok(s);
  if (!withTake) return s;
  const id = stopOffers(s).entries.find((e) => e.kind === 'powerup').id;
  return {
    ...s,
    position: { ...s.position, picks: 1 },
    ownedPowerUpIds: [id],
    history: [...s.history, { type: 'take', boardIndex: s.boardIndex, ref: id }],
  };
}

test('old saves at a free-pick stop (s2 and s4), with and without a take token, load as a market, play on and re-encode', () => {
  for (const board of [2, 4]) for (const withTake of [false, true]) for (let seed = 1; seed <= 10; seed++) {
    const old = oldFreePickStop(seed, board, withTake);
    const s = roundTripRun(old);
    assert.deepEqual(s, old);
    assert.equal(s.position.phase, 'stop');
    assert.equal(s.position.nodeId, `s${board}`);
    assert.equal(s.position.picks, withTake ? 1 : 0);
    assert.deepEqual(runNext(s), { kind: 'shop', nodeId: `s${board}` });
    // no Favors granted or charged by replaying the history
    assert.equal(s.favors, old.favors);
    assert.equal(s.favorsEarned, old.favorsEarned);
    const o = stopOffers(s);
    assert.equal(o.kind, 'shop');
    assert.equal(o.entries.length, SHOP_OFFER_COUNT);
    if (withTake) {
      const taken = s.ownedPowerUpIds[0];
      const e = o.entries.find((x) => x.id === taken);
      if (e) assert.equal(e.owned, true, 'the free pick stays shown as owned');
      // a different power-up can still be bought; the free one is not charged again
      const other = o.entries.find((x) => x.kind === 'powerup' && x.id !== taken && !x.owned);
      if (other) {
        const b = buyPowerUp({ ...s, favors: 100 }, other.id);
        assert.equal(b.favors, 100 - POWER_UPS.find((p) => p.id === other.id).price);
        assert.deepEqual(b.ownedPowerUpIds, [taken, other.id]);
      }
      assert.throws(() => buyPowerUp({ ...s, favors: 100 }, taken), /already owned/);
    }
    // playable to the next board: leave, choose, the free pick is active on it and expires once it ends
    let n = leaveStop(s);
    assert.deepEqual(n.ownedPowerUpIds, withTake ? s.ownedPowerUpIds : []);
    n = chooseNode(n, runNext(n).options[0].id);
    assert.equal(n.boardIndex, board + 1);
    assert.doesNotThrow(() => matchSetup(n));
    const afterMatch = matchResult(n, { won: true });
    assert.deepEqual(afterMatch.ownedPowerUpIds.filter((id) => id !== 'second-wind'), [], 'free pick expired with its board');
    roundTripRun(afterMatch);
  }
});

test('an old run with a free pick at s2 reaches the s4 market and the rest of the run with the take token still in its history', () => {
  for (let seed = 1; seed <= 10; seed++) {
    let s = roundTripRun(oldFreePickStop(seed, 2, true));
    const taken = s.ownedPowerUpIds[0];
    s = leaveStop(s);
    s = toStopAfter(s, 4);
    assert.ok(s.history.some((h) => h.type === 'take' && h.ref === taken));
    assert.deepEqual(s.ownedPowerUpIds.filter((id) => id !== 'second-wind'), [], 'expired before the next market');
    assert.equal(runNext(s).kind, 'shop');
    assert.equal(stopOffers(s).entries.some((e) => e.owned && e.id !== 'second-wind'), false);
    s = roundTripRun(s);
    s = toStopAfter(leaveStop(s), 5);
    assert.equal(runNext(s).kind, 'shop');
    s = leaveStop(s);
    s = chooseNode(s, runNext(s).options[0].id);
    s = matchResult(s, { won: true });
    assert.equal(s.status, 'won');
    roundTripRun(s);
  }
});

test('an old save past board 5 with no stop plays on without a market, to the boss and a win', () => {
  for (const mapId of BRANCH_MAP_IDS) for (let seed = 1; seed <= 4; seed++) {
    const atMarket = toStopAfter(createRun(seed, { mapId }), 5);
    assert.ok(atMarket);
    const old = {
      ...atMarket,
      position: { phase: 'choose', nodeId: '', picks: 0 },
      history: atMarket.history.slice(0, -1), // the old rules wrote no 's5' stop entry
    };
    assert.equal(old.history.at(-1).type, 'match');
    let s = roundTripRun(old);
    assert.deepEqual(s, old);
    const nx = runNext(s);
    assert.equal(nx.kind, 'choose');
    s = chooseNode(s, nx.options[0].id);
    assert.ok(runNode(s).boss);
    assert.equal(runNext(s).kind, 'match');
    s = matchResult(s, { won: true });
    assert.equal(s.status, 'won');
  }
});

test('a save claiming a stop where none is scheduled is still rejected (a stop on the boss board or after board 3)', () => {
  const at = toStopAfter(createRun(3), 2);
  const bad = { ...at, position: { ...at.position, nodeId: 's3' } };
  const text = encodeSave(saveFromRun(defaultProfile(), bad, null));
  const d = decodeSave(text);
  assert.ok(d.ok);
  assert.equal(d.data.run, null, 'run dropped');
});
