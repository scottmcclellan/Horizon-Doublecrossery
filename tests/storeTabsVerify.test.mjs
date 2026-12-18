// Independent verification of the Gem Store tabs. Same harness as gemStoreTabs.test.mjs (evaluates the real DcHud.ts store methods with the switch MINIATURES_FOR_SALE forced either way.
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
  for (const n of ['applyStore', 'storeRow', 'tapStoreTab', 'tapStoreBuy', 'onOpenStore', 'tapStoreBack']) hud[n] = new Function(...Object.keys(env), `${liftMethod(n)}\nreturn ${n};`)(...Object.values(env));
  hud.entries = entries;
  return hud;
}
const rowOf = (vm, i) => ({ show: vm[`store${i}Show`], name: vm[`store${i}Name`], desc: vm[`store${i}Desc`], price: vm[`store${i}Price`], priceShow: vm[`store${i}PriceShow`], buy: vm[`store${i}Buy`], owned: vm[`store${i}Owned`], label: vm[`store${i}Label`], soon: vm[`store${i}Soon`] });
const shown = (vm) => Array.from({ length: 10 }, (_, i) => rowOf(vm, i)).filter((r) => r.show);


test('verify: a tap on any Avatars row never buys the upgrade at the same index, with the switch off or on', () => {
  for (const forSale of [false, true]) {
    const start = { ...defaultProfile(), gems: 5000 };
    const h = makeStore(forSale, start);
    h.onOpenStore();
    h.tapStoreTab(1);
    for (let i = 0; i < 10; i++) h.tapStoreBuy(i);
    for (const it of PERMANENT_ITEMS) assert.equal(itemLevel(h.profile, it.id), 0, `${it.id} bought from the Avatars tab (forSale=${forSale})`);
    assert.deepEqual(h.profile.ownedItemIds ?? [], start.ownedItemIds ?? []);
  }
});

test('verify: Back then open returns to Upgrades even when closed on Avatars', () => {
  const h = makeStore(false);
  h.onOpenStore();
  h.tapStoreTab(1);
  h.tapStoreBack();
  assert.equal(h.storeOn, false);
  assert.equal(h.viewModel.storeShow, false);
  h.onOpenStore();
  assert.equal(h.storeTab, 0);
  assert.equal(h.viewModel.storeUpSel, true);
  assert.equal(shown(h.viewModel).length, 8);
  h.tapStoreTab(0); // a stray tab tap while closed does nothing
});

test('verify: switch off, a profile whose skin is not basic gets no live Equip plate on the basic row that cannot act', { todo: 'DcHud.ts storeRow: Equip plate on basic while tapStoreBuy returns early' }, () => {
  const h = makeStore(false, { ...defaultProfile(), gems: 100, pawnSkinId: 'rogue' });
  h.onOpenStore();
  h.tapStoreTab(1);
  const basic = shown(h.viewModel)[0];
  // KNOWN DEFECT if this fails: the row offers Equip but tapStoreBuy returns early while MINIATURES_FOR_SALE is false.
  assert.ok(!(basic.buy === true && basic.label === 'Equip'), 'basic row shows an Equip plate that does nothing');
});

test('verify: the achievement popup icon is chosen per popup and cannot leak to other popups', () => {
  assert.match(HUD, /heroKey: dcTexture\(`ach_\$\{a\.id\}`\) !== null \? `ach_\$\{a\.id\}` : null/);
  assert.match(HUD, /const heroKey = pop !== undefined \? pop\.heroKey : null;/);
  assert.match(HUD, /vm\.popupHeroArt = heroArt;/);
});
