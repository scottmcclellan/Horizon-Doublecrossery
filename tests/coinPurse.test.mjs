import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRun, runNext, chooseNode, matchResult, leaveStop, buyPowerUp, buyCoinPurse, stopOffers, encodeSave, decodeSave, saveFromRun, defaultProfile,
  PERMANENT_ITEMS, PAWN_SKINS, COIN_PURSE, SHOP_OFFER_COUNT,
} from '../scripts/core/runData.ts';

// The Goblin Market always sells 3 Favor power-ups plus the Coin Purse in the fourth slot; no gem items, no pawn skins.

const permanentIds = new Set(PERMANENT_ITEMS.map((i) => i.id));
const skinIds = new Set(PAWN_SKINS.map((i) => i.id));
const seal = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, '0'); };
const unseal = (t) => JSON.parse(t.slice(0, -8));

/** Walks a won run and returns the state at each market, in order. */
function markets(seed, opts = {}) {
  const out = [];
  let s = createRun(seed, opts);
  for (let g = 0; g < 40 && s.status === 'playing'; g++) {
    const nx = runNext(s);
    if (nx.kind === 'match') s = matchResult(s, { won: true, goldAfter: 5 });
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else { out.push(s); s = leaveStop(s); }
  }
  return out;
}

test('every market of 120 seeds (all three stops) has 4 entries, the purse in slot 4, no gem entry, no pawn or permanent item', () => {
  let seen = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const opts = seed % 2 === 0 ? { ownedItemIds: PERMANENT_ITEMS.map((i) => i.id) } : {};
    const list = markets(seed, opts);
    assert.equal(list.length, 3, `seed ${seed}: stops after boards 2, 4, 5`);
    for (const s of list) {
      seen++;
      const o = stopOffers({ ...s, gems: 999 });
      assert.equal(o.entries.length, SHOP_OFFER_COUNT);
      assert.equal(o.entries.length, 4);
      assert.equal(o.entries[3].kind, 'purse');
      assert.equal(o.entries[3].id, COIN_PURSE.id);
      assert.deepEqual(o.entries.slice(0, 3).map((e) => e.kind), ['powerup', 'powerup', 'powerup']);
      for (const e of o.entries) {
        assert.notEqual(e.currency, 'gems');
        assert.ok(!permanentIds.has(e.id) && !skinIds.has(e.id), `${e.id} is not a gem item or skin`);
        assert.ok(e.kind !== 'item' && e.kind !== 'pawn');
      }
    }
  }
  assert.equal(seen, 360);
});

test('buyCoinPurse: costs COIN_PURSE.price Favors, adds COIN_PURSE.gold at once, records history, leaves gems and other state alone', () => {
  const s0 = markets(4)[0];
  const s = { ...s0, favors: COIN_PURSE.price + 3, gold: 5 };
  assert.equal(stopOffers(s).entries[3].affordable, true);
  const b = buyCoinPurse(s);
  assert.equal(b.favors, 3);
  assert.equal(b.gold, 5 + COIN_PURSE.gold);
  assert.equal(b.gems, s.gems);
  assert.equal(b.favorsEarned, s.favorsEarned);
  assert.deepEqual(b.ownedPowerUpIds, s.ownedPowerUpIds, 'the purse is not an owned power-up');
  assert.deepEqual(b.history.at(-1), { type: 'buy', boardIndex: s.boardIndex, ref: 'coin-purse' });
  assert.equal(COIN_PURSE.id, 'coin-purse');
  assert.equal(s.gold, 5, 'input not mutated');
  const e = stopOffers(b).entries[3];
  assert.equal(e.owned, true);
  assert.equal(e.affordable, false);
  assert.equal(stopOffers(b).entries.length, 4);
  assert.deepEqual(stopOffers(b).entries.map((x) => x.id), stopOffers(s).entries.map((x) => x.id), 'no reshuffle after buying');
  // buying a power-up first does not hide the purse or change the gold
  const p = buyPowerUp(s, stopOffers(s).entries[0].id);
  assert.equal(p.gold, 5);
});

test('buyCoinPurse refuses without enough Favors (one short, state untouched), outside a market, and a second time', () => {
  const s0 = markets(4)[0];
  const poor = { ...s0, favors: COIN_PURSE.price - 1, gold: 100 };
  const snap = JSON.stringify(poor);
  assert.throws(() => buyCoinPurse(poor), /costs/);
  assert.equal(JSON.stringify(poor), snap);
  const rich = { ...s0, favors: COIN_PURSE.price * 3 };
  const b = buyCoinPurse(rich);
  assert.throws(() => buyCoinPurse(b), /already bought/);
  assert.equal(b.favors, COIN_PURSE.price * 2);
  assert.throws(() => buyCoinPurse(createRun(4)), /not at a shop/);
});

test('the purse is available again at every later market of the same run, never read as owned from an earlier one', () => {
  for (let seed = 1; seed <= 40; seed++) {
    let s = createRun(seed);
    let bought = 0;
    for (let g = 0; g < 40 && s.status === 'playing'; g++) {
      const nx = runNext(s);
      if (nx.kind === 'match') s = matchResult(s, { won: true, goldAfter: 7 });
      else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
      else {
        const before = stopOffers(s).entries[3];
        assert.equal(before.owned, false, `seed ${seed}: market ${bought + 1} starts with the purse unowned`);
        s = { ...s, favors: 50, gold: 7 };
        s = buyCoinPurse(s);
        bought++;
        assert.equal(s.gold, 7 + COIN_PURSE.gold);
        assert.equal(stopOffers(s).entries[3].owned, true);
        s = leaveStop(s);
      }
    }
    assert.equal(bought, 3);
    assert.equal(s.history.filter((h) => h.type === 'buy' && h.ref === 'coin-purse').length, 3);
  }
});

test('save round trip mid-market after buying the purse: gold, history and the owned flag survive; a second buy is still refused', () => {
  for (const seed of [1, 2, 3]) {
    for (const s0 of markets(seed)) {
      const bought = buyCoinPurse({ ...s0, favors: 40 });
      const r = decodeSave(encodeSave(saveFromRun(defaultProfile(), bought, null)));
      assert.equal(r.ok, true);
      const back = r.data.run;
      assert.deepEqual(back, bought);
      assert.equal(back.gold, bought.gold);
      assert.equal(stopOffers(back).entries[3].owned, true);
      assert.throws(() => buyCoinPurse(back), /already bought/);
      // leaving and arriving at the next market after a resume: unowned again
      const left = leaveStop(back);
      assert.equal(left.history.filter((h) => h.ref === 'coin-purse').length, 1);
    }
  }
});

test('an old-format save (gem-item buy in history and owned items, written before the purse existed) still decodes and shows the new market', () => {
  const s = markets(6)[0];
  const text = encodeSave(saveFromRun(defaultProfile(), s, null));
  const o = unseal(text);
  const item = PERMANENT_ITEMS[0].id;
  o.r[9] = [item];
  o.r[13] = [...o.r[13], `b${s.boardIndex}:${item}`];
  const r = decodeSave(seal(o));
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.data.run.ownedItemIds, [item]);
  assert.ok(r.data.run.history.some((h) => h.type === 'buy' && h.ref === item));
  const offer = stopOffers(r.data.run);
  assert.equal(offer.entries.length, 4);
  assert.equal(offer.entries[3].kind, 'purse');
  assert.equal(offer.entries[3].owned, false, 'an old gem-item buy does not mark the purse');
  assert.ok(offer.entries.every((e) => e.currency === 'favors'));
});
