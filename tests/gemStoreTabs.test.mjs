// Gem Store tabs (Upgrades / Avatars): evaluates the real DcHud.ts store methods with the switch MINIATURES_FOR_SALE forced either way.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import {
  PAWN_SKINS, PERMANENT_ITEMS, itemPrice, itemLevel, itemMaxLevel, mergeItemIds, defaultProfile, profileBuyItem, profileBuyPawnSkin, skinLocked, achievementDef,
} from '../scripts/core/runData.ts';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const XAML = read('UI/DcHud.xaml');

function liftMethod(name) {
  const m = new RegExp(`\\n  (?:private )?${name}\\(`).exec(HUD);
  assert.ok(m, `${name} not found`);
  const at = m.index + 1;
  const end = HUD.indexOf('\n  }\n', at);
  return stripTypeScriptTypes((HUD.slice(at, end) + '\n  }').replace(/^ {2}(?:private )?/, 'function '));
}
function liftFn(name) {
  const at = HUD.indexOf(`\nfunction ${name}(`) + 1;
  assert.ok(at > 0, `${name} not found`);
  return stripTypeScriptTypes(HUD.slice(at, HUD.indexOf('\n}\n', at) + 2));
}
const plain = new Function(`${liftFn('plain')}\nreturn plain;`)();

/** A fake HUD with the real store methods; `forSale` is the MINIATURES_FOR_SALE switch. */
function makeStore(forSale, profile = { ...defaultProfile(), gems: 999 }) {
  const sent = [];
  const env = {
    plain, PERMANENT_ITEMS, PAWN_SKINS, itemPrice, itemLevel, itemMaxLevel, profileBuyItem, profileBuyPawnSkin, skinLocked, achievementDef, mergeItemIds,
    STORE_ROWS: 10, MINIATURES_FOR_SALE: forSale, STORE_TAB_UPGRADES: 0, STORE_TAB_AVATARS: 1,
    STOP_CARD_BORDER: 'B', STOP_CARD_BORDER_PICKED: 'BP', STOP_DIM_ON: 'DON', STOP_DIM_OFF: 'DOFF', STORE_BORDER_OWNED: 'BO',
    EventService: { sendLocally: (e) => sent.push(e) }, DcShowMenuEvent: 'SHOWMENU', console: { log() {} },
  };
  const entries = new Function(...Object.keys(env), `${liftFn('storeTabEntries')}\nreturn storeTabEntries;`)(...Object.values(env));
  env.storeTabEntries = entries;
  const hud = { viewModel: {}, profile, storeOn: false, storeTab: 0, sessionEconomy: false, pendingRun: null, pendingMatch: null, saves: 0, sent, customUi: { isVisible: false }, match: null,
    syncPendingRun() {}, writeSave() { this.saves++; } };
  for (const n of ['applyStore', 'storeRow', 'tapStoreTab', 'tapStoreBuy', 'onOpenStore']) hud[n] = new Function(...Object.keys(env), `${liftMethod(n)}\nreturn ${n};`)(...Object.values(env));
  hud.entries = entries;
  return hud;
}
const rowOf = (vm, i) => ({ show: vm[`store${i}Show`], name: vm[`store${i}Name`], desc: vm[`store${i}Desc`], price: vm[`store${i}Price`], priceShow: vm[`store${i}PriceShow`], buy: vm[`store${i}Buy`], owned: vm[`store${i}Owned`], label: vm[`store${i}Label`], soon: vm[`store${i}Soon`] });
const shown = (vm) => Array.from({ length: 10 }, (_, i) => rowOf(vm, i)).filter((r) => r.show);

test('gem store tabs: opens on Upgrades with the eight upgrades; the Upgrades tab is selected', () => {
  const h = makeStore(false);
  h.storeTab = 1; // a previous visit left Avatars up
  h.onOpenStore();
  assert.equal(h.storeTab, 0);
  assert.equal(h.viewModel.storeShow, true);
  assert.equal(h.viewModel.storeUpSel, true);
  assert.equal(h.viewModel.storeAvSel, false);
  const rows = shown(h.viewModel);
  assert.equal(rows.length, 8);
  assert.deepEqual(rows.map((r) => r.name), PERMANENT_ITEMS.map((i) => plain(i.name)));
  assert.ok(rows.every((r) => r.soon === false && r.buy === true && r.label === 'Buy'));
  assert.equal(h.viewModel.storeGems, '999');
});

test('gem store tabs: switching tabs flips the selected-tab bindings and the rows; the balance stays', () => {
  const h = makeStore(false);
  h.onOpenStore();
  h.tapStoreTab(1);
  assert.equal(h.viewModel.storeUpSel, false);
  assert.equal(h.viewModel.storeAvSel, true);
  assert.equal(shown(h.viewModel).length, 9);
  assert.equal(h.viewModel.storeGems, '999');
  assert.equal(h.viewModel.storeShow, true);
  h.tapStoreTab(0);
  assert.equal(h.viewModel.storeUpSel, true);
  assert.equal(h.viewModel.storeAvSel, false);
  assert.equal(shown(h.viewModel).length, 8);
  const closed = makeStore(false);
  closed.tapStoreTab(1);
  assert.equal(closed.storeTab, 0, 'a tab tap while the store is closed does nothing');
});

test('gem store tabs: Avatars lists all nine skins in order with the right price and unlock text', () => {
  const h = makeStore(false);
  h.onOpenStore();
  h.tapStoreTab(1);
  const rows = shown(h.viewModel);
  assert.deepEqual(rows.map((r) => r.name), PAWN_SKINS.map((s) => plain(s.name)));
  PAWN_SKINS.forEach((s, i) => {
    if (s.id === 'basic') {
      assert.equal(rows[i].label, 'Equipped');
      assert.equal(rows[i].owned, true);
      return;
    }
    assert.equal(rows[i].price, `${s.price}`, `${s.id} price`);
    assert.equal(rows[i].priceShow, true);
    if (s.unlockedBy !== undefined) assert.equal(rows[i].desc, `Earn the ${plain(achievementDef(s.unlockedBy).name)} achievement`, `${s.id} requirement`);
    else assert.equal(rows[i].desc, plain(s.description));
  });
  assert.deepEqual(PAWN_SKINS.map((s) => s.price).slice(1, 4), [20, 25, 40]);
});

test('gem store tabs (MINIATURES_FOR_SALE false): every hero avatar shows Coming soon and nothing can be bought or equipped', () => {
  const start = { ...defaultProfile(), gems: 999 };
  const h = makeStore(false, start);
  h.onOpenStore();
  h.tapStoreTab(1);
  const rows = shown(h.viewModel);
  assert.ok(rows.slice(1).every((r) => r.soon === true && r.buy === false && r.owned === false && r.label === ''));
  assert.equal(rows[0].soon, false);
  for (let i = 0; i < 10; i++) h.tapStoreBuy(i);
  assert.equal(h.profile, start);
  assert.equal(h.saves, 0);
  assert.match(XAML, /Text="Coming soon"[^>]*Visibility="\{Binding store0Soon,/);
});

test('gem store tabs (MINIATURES_FOR_SALE true): a locked avatar cannot be bought, an unlocked affordable one can', () => {
  const h = makeStore(true, { ...defaultProfile(), gems: 100 });
  h.onOpenStore();
  h.tapStoreTab(1);
  const rows = shown(h.viewModel);
  assert.ok(rows.every((r) => r.soon === false));
  const idx = (id) => PAWN_SKINS.findIndex((s) => s.id === id);
  const hunter = rows[idx('hunter')];
  assert.equal(hunter.buy, false);
  assert.match(hunter.desc, /^Earn the .+ achievement$/);
  h.tapStoreBuy(idx('hunter'));
  assert.equal(h.profile.gems, 100);
  assert.deepEqual(h.profile.ownedPawnSkinIds, []);
  assert.equal(rows[idx('rogue')].buy, true);
  h.tapStoreBuy(idx('rogue'));
  assert.equal(h.profile.gems, 80);
  assert.deepEqual(h.profile.ownedPawnSkinIds, ['rogue']);
  assert.equal(h.profile.pawnSkinId, 'rogue');
  assert.equal(shown(h.viewModel)[idx('rogue')].label, 'Equipped');
});

test('gem store tabs: upgrade purchases still work on the Upgrades tab', () => {
  const h = makeStore(false);
  h.onOpenStore();
  h.tapStoreBuy(0);
  assert.equal(h.profile.gems, 999 - itemPrice(PERMANENT_ITEMS[0].id, 1));
  assert.equal(h.saves, 1);
  h.tapStoreTab(1);
  h.tapStoreTab(0);
  assert.equal(h.profile.gems, 999 - itemPrice(PERMANENT_ITEMS[0].id, 1), 'switching tabs spends nothing');
  assert.equal(shown(h.viewModel).length, 8);
});

test('gem store tabs: every binding and command the tabs and rows name exists in the view model and XAML', () => {
  for (const f of ['storeUpSel', 'storeAvSel']) {
    assert.ok(HUD.includes(`public ${f}: boolean`), f);
    assert.ok(XAML.includes(`{Binding ${f},`), `xaml ${f}`);
  }
  for (const ev of ['onStoreTabUp', 'onStoreTabAv']) {
    assert.ok(HUD.includes(`const ${ev} = new UiEvent('DcHud-${ev}')`) && HUD.includes(`    ${ev},`) && HUD.includes(`@subscribe(${ev},`), ev);
    assert.ok(XAML.includes(`events.${ev}}`), `xaml ${ev}`);
  }
  for (let i = 0; i < 10; i++) {
    assert.ok(HUD.includes(`public store${i}Soon: boolean`) && XAML.includes(`{Binding store${i}Soon,`), `store${i}Soon`);
    assert.ok(HUD.includes(`vm.store${i}Soon = rows[${i}]?.soon ?? false;`));
  }
  assert.ok(!XAML.includes('FontWeight'));
});
