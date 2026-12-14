import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createRun, runNext, chooseNode, matchResult, buyPowerUp, leaveStop, buyItem, buyPawnSkin,
  stopOffers, stopHeader, goldFromMatch, SHOP_OFFER_COUNT, POWER_UPS, PERMANENT_ITEMS, PAWN_SKINS, RUN_BOARD_COUNT,
} from '../scripts/core/runData.ts';

// Plays wins until the run sits at a stop of the wanted kind; returns that state (or null).
function toStop(seed, kind, opts = {}) {
  let s = createRun(seed, opts);
  for (let g = 0; g < 40 && s.status === 'playing'; g++) {
    const nx = runNext(s);
    if (nx.kind === 'match') s = matchResult(s, { won: true });
    else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else if (nx.kind === kind) return s;
    else s = leaveStop(s);
  }
  return null;
}
const find = (kind, from = 1) => { for (let seed = from; seed < from + 200; seed++) { const s = toStop(seed, kind); if (s) return s; } throw new Error('no stop'); };
const rt = (s) => JSON.parse(JSON.stringify(s));
const plain = (o) => JSON.parse(JSON.stringify(o));

test('offers are deterministic and JSON round-trip stable', () => {
  for (const kind of ['shop']) for (let seed = 1; seed <= 20; seed++) {
    const s = toStop(seed, kind);
    assert.ok(s);
    assert.deepEqual(stopOffers(s), stopOffers(s));
    assert.deepEqual(stopOffers(rt(s)), stopOffers(s));
  }
});

test('a market offers 3 unique power-ups plus 1 gem item; 4 power-ups when every item is owned; fewer if fewer remain', () => {
  const s = find('shop');
  const o = stopOffers(s);
  assert.equal(o.kind, 'shop');
  assert.equal(o.entries.length, SHOP_OFFER_COUNT);
  assert.equal(o.entries.filter((e) => e.kind === 'powerup').length, 3);
  assert.equal(o.entries.filter((e) => e.kind === 'item').length, 1);
  assert.equal(new Set(o.entries.map((e) => e.id)).size, SHOP_OFFER_COUNT);
  for (const e of o.entries.filter((x) => x.kind === 'powerup')) { assert.ok(e.price > 0); assert.equal(e.owned, false); assert.ok(e.name && e.description); }
  const allItems = { ...s, ownedItemIds: PERMANENT_ITEMS.map((x) => x.id) };
  const four = stopOffers(allItems);
  assert.equal(four.entries.length, 4);
  assert.ok(four.entries.every((e) => e.kind === 'powerup'));
  const owned = POWER_UPS.slice(0, POWER_UPS.length - 2).map((x) => x.id);
  const few = stopOffers({ ...allItems, ownedPowerUpIds: owned });
  assert.equal(few.entries.length, 2);
  for (const e of few.entries) assert.ok(!owned.includes(e.id));
});

test('each stop of a run uses its own salt: the markets after boards 2, 4 and 5 are separate draws', () => {
  let differing = 0;
  for (let seed = 1; seed <= 30; seed++) {
    const ids = [];
    let s = createRun(seed);
    for (let g = 0; g < 40 && s.status === 'playing'; g++) {
      const nx = runNext(s);
      if (nx.kind === 'match') s = matchResult(s, { won: true });
      else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
      else { ids.push(stopOffers(s).entries.map((e) => e.id).join()); s = leaveStop(s); }
    }
    assert.equal(ids.length, 3, `seed ${seed}`);
    if (new Set(ids).size > 1) differing++;
  }
  assert.ok(differing >= 25, `stops draw their own offers (${differing}/30 differ)`);
});

test('nothing owned is offered at a market except what was bought there; the offer is stable after a purchase', () => {
  for (let seed = 1; seed <= 30; seed++) {
    let s = toStop(seed, 'shop');
    s = { ...s, ownedPowerUpIds: ['cheap-ogres', 'free-ogre'], favors: 100 };
    const o = stopOffers(s);
    for (const e of o.entries.filter((x) => x.kind === 'powerup')) assert.ok(!s.ownedPowerUpIds.includes(e.id));
    const pick = o.entries.find((e) => e.kind === 'powerup').id;
    const after = buyPowerUp(s, pick);
    const o2 = stopOffers(after);
    assert.deepEqual(o2.entries.map((e) => e.id), o.entries.map((e) => e.id));
    assert.equal(o2.entries.find((e) => e.id === pick).owned, true);
  }
});

test('offers never throw across 300 seeds and every stop, with 0 Favors and with every gem item owned; leaving without buying works', () => {
  for (let seed = 1; seed <= 300; seed++) {
    const items = seed % 2 === 0 ? PERMANENT_ITEMS.map((x) => x.id) : [];
    let s = createRun(seed, { ownedItemIds: items });
    let stops = 0;
    for (let g = 0; g < 40 && s.status === 'playing'; g++) {
      const nx = runNext(s);
      if (nx.kind === 'match') s = matchResult(s, { won: true });
      else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
      else {
        stops++;
        assert.equal(nx.kind, 'shop');
        const poor = { ...s, favors: 0 };
        const o = stopOffers(poor);
        assert.ok(o.entries.length >= 3);
        assert.ok(o.entries.filter((e) => e.kind === 'powerup').every((e) => !e.affordable));
        if (items.length) assert.equal(o.entries.length, 4);
        s = leaveStop(s);
      }
    }
    assert.equal(stops, 3, `seed ${seed}: boards 2, 4, 5 on a normal route`);
    assert.equal(s.status, 'won');
  }
});

test('shop has 4 entries with flags, at most one gem entry, complete fields', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const s = toStop(seed, 'shop');
    const o = stopOffers({ ...s, favors: 2 });
    assert.equal(o.kind, 'shop');
    assert.equal(o.entries.length, SHOP_OFFER_COUNT);
    assert.equal(new Set(o.entries.map((e) => e.id)).size, SHOP_OFFER_COUNT);
    assert.ok(o.entries.filter((e) => e.currency === 'gems').length <= 1);
    for (const e of o.entries) {
      assert.ok(['powerup', 'item', 'pawn'].includes(e.kind));
      assert.equal(e.currency, e.kind === 'powerup' ? 'favors' : 'gems');
      assert.ok(e.name && e.description && e.price > 0);
      assert.equal(e.owned, false);
      assert.equal(e.affordable, e.price <= (e.currency === 'favors' ? 2 : s.gems));
    }
  }
});

test('buyPowerUp deducts Favors (not gold) and marks owned; rejects outside-offer, unaffordable, owned', () => {
  const s0 = find('shop');
  const s = { ...s0, favors: 100, gold: 100 };
  const o = stopOffers(s);
  const pu = o.entries.find((e) => e.kind === 'powerup');
  const outside = POWER_UPS.find((x) => !o.entries.some((e) => e.id === x.id));
  assert.throws(() => buyPowerUp(s, outside.id), /not in this shop's offer/);
  assert.throws(() => buyPowerUp({ ...s, favors: pu.price - 1 }, pu.id), /costs/);
  const b = buyPowerUp(s, pu.id);
  assert.equal(b.favors, 100 - pu.price);
  assert.equal(b.gold, 100, 'gold is untouched');
  assert.ok(b.ownedPowerUpIds.includes(pu.id));
  assert.equal(stopOffers(b).entries.find((e) => e.id === pu.id).owned, true);
  assert.deepEqual(stopOffers(b).entries.map((e) => e.id), o.entries.map((e) => e.id));
  assert.throws(() => buyPowerUp(b, pu.id), /already owned/);
  assert.throws(() => buyPowerUp(createRun(1), pu.id), /not at a shop/);
});

test('gem entries: buyItem deducts gems and marks owned; buyPawnSkin has nothing to buy in the market', () => {
  let item = null;
  for (let seed = 1; seed <= 200 && !item; seed++) {
    const s = toStop(seed, 'shop');
    if (!s) continue;
    const e = stopOffers(s).entries.find((x) => x.currency === 'gems');
    if (e?.kind === 'item') item = { s, e };
  }
  assert.ok(item, 'an item gem entry appears across seeds');
  {
    const s = { ...item.s, gems: 50 };
    assert.throws(() => buyItem({ ...s, gems: item.e.price - 1 }, item.e.id), /costs/);
    assert.throws(() => buyPawnSkin(s, item.e.id), /not in this shop's offer/);
    const b = buyItem(s, item.e.id);
    assert.equal(b.gems, 50 - item.e.price);
    assert.ok(b.ownedItemIds.includes(item.e.id));
    assert.equal(stopOffers(b).entries.find((x) => x.id === item.e.id).owned, true);
    assert.throws(() => buyItem(b, item.e.id), /already owned/);
    const other = PERMANENT_ITEMS.find((x) => x.id !== item.e.id);
    assert.throws(() => buyItem(s, other.id), /not in this shop's offer/);
  }
  {
    // pawn figurines are not sold in the market: every skin id is refused as not offered
    const s = { ...item.s, gems: 50 };
    for (const sk of PAWN_SKINS) assert.throws(() => buyPawnSkin(s, sk.id), /not in this shop's offer/);
  }
});

test('stopOffers throws outside a stop; stopHeader reports gold, Favors, gems and the next board', () => {
  const s = createRun(3);
  assert.throws(() => stopOffers(s), /not at a stop/);
  const won = matchResult(s, { won: true, goldEarned: 5 });
  if (runNext(won).kind === 'choose') assert.throws(() => stopOffers(won), /not at a stop/);
  const at = find('shop');
  const h = stopHeader(at);
  assert.deepEqual(h, { gold: at.gold, favors: at.favors, gems: at.gems, boardIndexNext: at.boardIndex + 1, boardCount: RUN_BOARD_COUNT });
  assert.throws(() => stopOffers(matchResult(createRun(1), { won: false })), /run is over/);
});

test('goldFromMatch pays held coins on a win, nothing on a loss', () => {
  assert.equal(goldFromMatch(12, true), 12);
  assert.equal(goldFromMatch(12, false), 0);
  assert.equal(goldFromMatch(-3, true), 0);
  assert.equal(goldFromMatch(NaN, true), 0);
});

test('200 seeds: a won run with random legal picks at every stop ends won', () => {
  for (let seed = 1; seed <= 200; seed++) {
    let r = seed * 2654435761 >>> 0;
    const rnd = () => { r = (Math.imul(r, 1664525) + 1013904223) >>> 0; return r / 4294967296; };
    let s = createRun(seed);
    for (let g = 0; g < 60 && s.status === 'playing'; g++) {
      const nx = runNext(s);
      if (nx.kind === 'match') s = matchResult(s, { won: true, goldEarned: Math.floor(rnd() * 15) });
      else if (nx.kind === 'choose') s = chooseNode(s, nx.options[Math.floor(rnd() * nx.options.length)].id);
      else {
        const o = stopOffers(s);
        const legal = o.entries.filter((e) => e.affordable && !e.owned);
        if (legal.length && rnd() < 0.8) {
          const e = legal[Math.floor(rnd() * legal.length)];
          if (e.kind === 'powerup') s = buyPowerUp(s, e.id);
          else if (e.kind === 'item') s = buyItem(s, e.id);
          else s = buyPawnSkin(s, e.id);
        }
        s = rt(leaveStop(s));
      }
    }
    assert.equal(s.status, 'won', `seed ${seed}`);
    assert.equal(new Set(s.ownedPowerUpIds).size, s.ownedPowerUpIds.length);
  }
});

test('the market never offers a pawn figurine; no minotaur figurine exists', () => {
  let shops = 0;
  for (let seed = 1; seed <= 150; seed++) {
    let s = createRun(seed, { ownedItemIds: seed % 3 === 0 ? PERMANENT_ITEMS.map((i) => i.id) : [] });
    for (let g = 0; g < 40 && s.status === 'playing'; g++) {
      const nx = runNext(s);
      if (nx.kind === 'match') s = matchResult(s, { won: true });
      else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
      else {
        if (nx.kind === 'shop') {
          shops++;
          const o = stopOffers(s);
          assert.equal(o.entries.some((e) => e.kind === 'pawn'), false, `seed ${seed}`);
          assert.ok(o.entries.length > 0);
        }
        s = leaveStop(s);
      }
    }
  }
  assert.ok(shops >= 100, `shops visited: ${shops}`);
  for (const sk of PAWN_SKINS) {
    assert.doesNotMatch(sk.id, /minotaur/i);
    assert.doesNotMatch(sk.name, /minotaur/i);
    assert.doesNotMatch(sk.model, /minotaur/i);
  }
});
