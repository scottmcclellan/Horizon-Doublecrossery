import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  profileBuyItem, defaultProfile, createRunFromProfile, encodeSave, decodeSave, saveFromRun, PERMANENT_ITEMS, matchSetup, runConfig,
} from '../scripts/core/runData.ts';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const XAML = read('UI/DcHud.xaml');
const rich = (gems) => ({ ...defaultProfile(), gems });

test('profileBuyItem: pure, exact price, never negative', () => {
  const p = rich(40);
  const snap = JSON.stringify(p);
  const n = profileBuyItem(p, 'deep-pockets');
  assert.equal(JSON.stringify(p), snap);
  assert.notEqual(n, p);
  assert.equal(n.gems, 0);
  assert.deepEqual(n.ownedItemIds, ['deep-pockets']);
  assert.equal(profileBuyItem(n, 'ogre-discount'), null);
});

test('profileBuyItem: null for unknown, owned, too expensive', () => {
  assert.equal(profileBuyItem(rich(99), 'nope'), null);
  assert.equal(profileBuyItem(rich(39), 'deep-pockets'), null, 'one gem short of level 1');
  const n = profileBuyItem(rich(99), 'ogre-discount');
  assert.equal(profileBuyItem(n, 'ogre-discount'), null, 'a one-level item cannot be bought twice');
});

test('profileBuyItem: all eight at every level, round trip, effects reach the run', () => {
  const total = PERMANENT_ITEMS.reduce((a, i) => a + i.prices.reduce((x, y) => x + y, 0), 0);
  assert.equal(total, 1855, 'gems to buy the whole store');
  let p = rich(total + 3);
  for (const it of PERMANENT_ITEMS) for (let lv = 1; lv <= it.prices.length; lv++) { p = profileBuyItem(p, it.id); assert.ok(p, `${it.id} level ${lv}`); }
  assert.equal(p.gems, 3);
  assert.equal(PERMANENT_ITEMS.length, 8);
  assert.equal(p.ownedItemIds.length, 4 + 5 + 6, 'Deep Pockets 4 + Lasting Bailout 5 + six one-level items');
  const back = decodeSave(encodeSave(saveFromRun(p, null, null)));
  assert.ok(back.ok);
  assert.deepEqual(back.data.profile.ownedItemIds, p.ownedItemIds);
  assert.equal(back.data.profile.gems, 3);
  const plain = matchSetup(createRunFromProfile(5, rich(0)));
  const run = createRunFromProfile(5, p);
  const full = matchSetup(run);
  assert.deepEqual(run.ownedItemIds, p.ownedItemIds);
  assert.notDeepEqual(full.config.seatMods, plain.config.seatMods);
  assert.equal(full.config.seatMods[0].startCoins, 4, 'Deep Pockets at level 4');
  assert.equal(full.config.seatMods[0].housePriceDelta, -1);
  assert.equal(full.config.seatMods[0].siegeFeeDelta, -1);
  assert.equal(full.config.swingAcross, true, 'swing across is on with or without items');
  assert.equal(plain.config.swingAcross, true);
  assert.ok(!full.config.suddenDeath, 'no item turns sudden death on any more');
  assert.ok(!plain.config.suddenDeath);
});

test('each single item changes the config versus none', () => {
  // board 2: swing across is on for every board (Wide Roads is retired), so no remaining item is expected to change it
  for (const it of PERMANENT_ITEMS) {
    const a = JSON.stringify(runConfig(2, [], []).config), b = JSON.stringify(runConfig(2, [], [it.id]).config);
    assert.notEqual(a, b, it.id);
  }
});

test('store wiring: every store binding exists, no FontWeight', () => {
  const hud = read('scripts/DcHud.ts');
  // ten store rows per page: every row has its own Show flag, the tenth is hidden when the page has fewer entries
  assert.ok(hud.includes('public store9Show:'));
  assert.ok(XAML.includes('Binding store9Show'));
  assert.ok(hud.includes('vm.store9Show = rows[9] !== undefined;'));
  for (let i = 0; i < 10; i++) {
    for (const f of ['Name', 'Desc', 'Price', 'Border', 'Dim', 'Buy', 'Owned', 'Label', 'Show']) {
      assert.ok(hud.includes(`public store${i}${f}:`), `store${i}${f}`);
      assert.ok(XAML.includes(`{Binding store${i}${f}`), `xaml store${i}${f}`);
    }
    assert.ok(XAML.includes(`events.onStoreBuy${i}}`));
    assert.ok(hud.includes(`    onStoreBuy${i},`));
  }
  assert.ok(!XAML.includes('FontWeight'));
});
