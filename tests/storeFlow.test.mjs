import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createGame, netWorth } from '../scripts/core/rules.ts';
import { GAME_DATA } from '../scripts/core/data.ts';
import {
  PAWN_SKINS, RETIRED_PAWN_SKIN_IDS, PERMANENT_ITEMS, LADDER, itemPrice, itemLevel, itemMaxLevel, mergeItemIds, defaultProfile, profileBuyItem, profileBuyPawnSkin, skinLocked, achievementDef, profileAfterRun, createRunFromProfile, matchResult, saveFromRun, encodeSave, decodeSave,
} from '../scripts/core/runData.ts';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const MENU = read('scripts/DcMenu.ts');
const HUD_XAML = read('UI/DcHud.xaml');
const MENU_XAML = read('UI/DcMenu.xaml');
/** Source of one method/function: from its signature line to the next line that closes at the same indent. */
function body(src, signature) {
  const at = src.indexOf(signature);
  assert.ok(at >= 0, `not found: ${signature}`);
  const lineStart = src.lastIndexOf('\n', at) + 1;
  const indent = /^ */.exec(src.slice(lineStart))[0];
  const end = src.indexOf(`\n${indent}}\n`, at);
  assert.ok(end > at);
  return src.slice(at, end);
}

// ---- Gem Store: title screen only ----

test('store (source): tapStoreOpen / onStoreOpen / handleStoreOpen and the run-end "Gem store" button are gone', () => {
  for (const dead of ['tapStoreOpen', 'onStoreOpen', 'handleStoreOpen']) {
    assert.ok(!HUD.includes(dead), `DcHud.ts still has ${dead}`);
    assert.ok(!HUD_XAML.includes(dead), `DcHud.xaml still has ${dead}`);
  }
  assert.ok(!/Gem store/.test(HUD_XAML), 'no "Gem store" button text in the HUD xaml (the run-end panel)');
  assert.ok(!/Gem store/.test(HUD), 'no "Gem store" run-end label in DcHud.ts');
  // the store panel keeps its own title, in the capitalised form
  assert.ok(/Text="Gem Store"/.test(HUD_XAML));
});

test('store (source): DcMenu.xaml has a Gem Store button bound to onGemStore, DcMenu.ts raises DcOpenStoreEvent from it and nowhere else', () => {
  assert.ok(/<Button Style="\{StaticResource DcPaintGemStore\}"[^>]*Command="\{Binding events\.onGemStore\}"\/>/.test(MENU_XAML));
  assert.ok(/<Style x:Key="DcPaintGemStore"[\s\S]*?Source="\{Binding gemStoreBtnPressedImg\}"[\s\S]*?Source="\{Binding gemStoreBtnImg\}"/.test(MENU_XAML));
  assert.ok(!/Text="Gem Store"/.test(MENU_XAML), 'the menu button is image-based, no text label');
  assert.ok(MENU.includes("dcTexture('uia_btn_gemstore')") && MENU.includes("dcTexture('uia_btn_gemstore_pressed')"));
  assert.ok(MENU.includes("const onGemStore = new UiEvent('DcMenu-onGemStore');"));
  assert.ok(/^\s+onGemStore,$/m.test(MENU));
  assert.ok(/@subscribe\(onGemStore, \{execution: ExecuteOn\.Everywhere\}\)\s+handleGemStore\(\): void/.test(MENU));
  // the only sender of the open event is the menu's Gem Store handler; DcHud only subscribes
  const senders = [...MENU.matchAll(/sendLocally\(DcOpenStoreEvent/g)].length + [...HUD.matchAll(/sendLocally\(DcOpenStoreEvent/g)].length;
  assert.equal(senders, 1);
  assert.ok(body(MENU, 'handleGemStore(): void').includes('EventService.sendLocally(DcOpenStoreEvent, {})'));
  assert.ok(/@subscribe\(DcOpenStoreEvent, \{execution: ExecuteOn\.Everywhere\}\)\s+onOpenStore\(\): void/.test(HUD));
});

test('store (source): opening needs no match; a stray open with a match just shows the menu; Back returns to the menu', () => {
  const open = body(HUD, 'onOpenStore(): void');
  const guard = open.indexOf('if (this.match !== null)');
  const set = open.indexOf('this.storeOn = true');
  assert.ok(guard >= 0 && set > guard, 'the match check comes before storeOn is set');
  assert.ok(/if \(this\.match !== null\) \{\s+EventService\.sendLocally\(DcShowMenuEvent, \{\}\);\s+return;/.test(open));
  const back = body(HUD, 'private tapStoreBack(): void');
  assert.ok(back.includes('this.storeOn = false') && back.includes('EventService.sendLocally(DcShowMenuEvent, {})'));
  // starting any match closes it; applyStore is no longer driven by the render of a match
  assert.ok(!/this\.applyStore\(runOver/.test(HUD));
  assert.ok(!/applyStore\(\)/.test(body(HUD, 'private render(): void')), 'a match render never shows the store');
});

test('store (data): the store lists the eight permanent upgrades on page 1 and one Coming soon entry on page 2 (miniatures off), and no minotaur anywhere', () => {
  assert.equal(PERMANENT_ITEMS.length, 8);
  assert.equal(PAWN_SKINS.length, 9, 'wyrm, goblin, ogre and tower were retired; basic plus the eight hero avatars are left');
  assert.equal(PAWN_SKINS[0].id, 'basic');
  assert.ok(!PAWN_SKINS.some((s) => RETIRED_PAWN_SKIN_IDS.includes(s.id)));
  assert.ok(!PAWN_SKINS.some((s) => /minotaur/i.test(s.id + s.name + s.description + s.model)));
  assert.ok(/const STORE_ROWS = 10;/.test(HUD));
  assert.ok(/const MINIATURES_FOR_SALE: boolean = false;/.test(HUD), 'the shipped switch is off');
  assert.ok(!HUD.includes('function storeEntries'), 'storeEntries is replaced by storePages');
  const pages = body(HUD, 'function storePages(): StoreEntry[][]');
  assert.ok(pages.indexOf('PERMANENT_ITEMS.map') >= 0 && pages.indexOf('PERMANENT_ITEMS.map') < pages.indexOf('PAWN_SKINS'));
  // no store path lists 'minotaur': not the store source, not the title-menu source, not the xaml
  const storeSrc = HUD.slice(HUD.indexOf('interface StoreEntry'), HUD.indexOf('interface Popup')) + HUD.slice(HUD.indexOf('private applyStore(): void'), HUD.indexOf('/** Fills the stop screen fields'));
  assert.ok(storeSrc.length > 3000);
  assert.ok(!/minotaur/i.test(storeSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'code only; the doc comment may name what is left out');
  assert.ok(!/minotaur/i.test(HUD_XAML.slice(HUD_XAML.indexOf('<!-- Gem Store'), HUD_XAML.indexOf('<!-- Gem Store') + 40000)));
  assert.ok(!/minotaur/i.test(MENU_XAML));
});

// ---- Gem Store: miniatures off (real evaluation of the sliced DcHud functions) ----

/** Evaluates the real storePages / storeRow / tapStoreBuy source from DcHud.ts with the switch set to `forSale`. */
function hudStore(forSale, skins = PAWN_SKINS) {
  const fn = (sig, header) => {
    const src = body(HUD, sig) + '\n}';
    return stripTypeScriptTypes(src.replace(header[0], header[1]));
  };
  const code = [
    stripTypeScriptTypes(body(HUD, 'function plain(s: string): string') + '\n}'),
    fn('function storePages(): StoreEntry[][]', ['function storePages', 'function storePages']),
    fn('private storeRow(e: StoreEntry): StoreRow', ['private storeRow', 'function storeRow']),
    fn('private tapStoreBuy(i: number): void', ['private tapStoreBuy', 'function tapStoreBuy']),
  ].join('\n');
  const names = ['PERMANENT_ITEMS', 'PAWN_SKINS', 'itemPrice', 'itemLevel', 'itemMaxLevel', 'profileBuyItem', 'profileBuyPawnSkin', 'skinLocked', 'achievementDef', 'mergeItemIds', 'STORE_ROWS', 'MINIATURES_FOR_SALE',
    'STOP_CARD_BORDER', 'STOP_CARD_BORDER_PICKED', 'STOP_DIM_ON', 'STOP_DIM_OFF', 'STORE_BORDER_OWNED'];
  const vals = [PERMANENT_ITEMS, skins, itemPrice, itemLevel, itemMaxLevel, profileBuyItem, profileBuyPawnSkin, skinLocked, achievementDef, mergeItemIds, 10, forSale, 'B', 'BP', 'DON', 'DOFF', 'BO'];
  return new Function(...names, `${code}\nreturn {storePages, storeRow, tapStoreBuy};`)(...vals);
}
const fakeHud = (profile, page, funcs) => {
  const h = { profile, storeOn: true, storePage: page, sessionEconomy: false, pendingRun: null, pendingMatch: null, saves: 0, applied: 0,
    syncPendingRun() {}, writeSave() { this.saves++; }, applyStore() { this.applied++; }, storeRow(e) { return funcs.storeRow.call(this, e); } };
  return h;
};
const SOON = { name: 'Miniature Pawns', desc: 'Coming soon. Collect metal miniatures to play as your pawn.' };

test('store (miniatures off): page 2 is exactly one Coming soon entry with the exact title and text', () => {
  const { storePages } = hudStore(false);
  const pages = storePages();
  assert.equal(pages.length, 2);
  assert.equal(pages[1].length, 1);
  assert.equal(pages[1][0].name, SOON.name);
  assert.equal(pages[1][0].desc, SOON.desc);
  assert.equal(pages[1][0].soon, true);
  assert.equal(pages[1][0].skin, false);
  assert.equal(pages[1][0].price, 0);
});

test('store (miniatures off): no pawn miniature name or id appears on any page', () => {
  const { storePages } = hudStore(false);
  const all = storePages().flat();
  for (const sk of PAWN_SKINS) {
    assert.ok(!all.some((e) => e.id === sk.id || e.name === sk.name || e.desc.includes(sk.name)), sk.name);
  }
  assert.ok(!all.some((e) => e.skin), 'no skin entry on any page');
  // the four old miniatures are retired: they are gone from the data, so no page can list them, with the switch off or on
  for (const id of RETIRED_PAWN_SKIN_IDS) assert.ok(!PAWN_SKINS.some((s) => s.id === id) && !all.some((e) => e.id === id), `${id} is retired`);
});

test('store (miniatures off): the Coming soon row has no price, gem, button label, buy or owned state', () => {
  const f = hudStore(false);
  const h = fakeHud({ ...defaultProfile(), gems: 999 }, 1, f);
  const row = f.storeRow.call(h, f.storePages()[1][0]);
  assert.equal(row.name, SOON.name);
  assert.equal(row.desc, SOON.desc);
  assert.equal(row.price, '');
  assert.equal(row.priceShow, false, 'priceShow also drives the gem icon');
  assert.equal(row.label, '');
  assert.equal(row.buy, false);
  assert.equal(row.owned, false);
});

test('store (miniatures off): tapping the Coming soon row or a skin id never spends gems, owns or equips a skin, or saves', () => {
  const f = hudStore(false);
  const start = { ...defaultProfile(), gems: 999 };
  const h = fakeHud(start, 1, f);
  f.tapStoreBuy.call(h, 0);
  for (let i = 1; i < 10; i++) f.tapStoreBuy.call(h, i);
  assert.equal(h.profile, start, 'the soon row and empty slots leave the profile object untouched');
  assert.equal(h.saves, 0);
  // a skin id can never be reached through the pages, even on page 1 or past the end
  for (const page of [0, 1, 2]) {
    for (const sk of PAWN_SKINS) {
      const pages = f.storePages();
      assert.ok(!pages.flat().some((e) => e.id === sk.id));
    }
    const g = fakeHud(start, page, f);
    for (let i = 0; i < 10; i++) if (page !== 0) f.tapStoreBuy.call(g, i);
    assert.equal(g.profile.gems, 999);
    assert.deepEqual(g.profile.ownedPawnSkinIds, start.ownedPawnSkinIds);
    assert.equal(g.profile.pawnSkinId, start.pawnSkinId);
  }
  // the guard itself: a skin entry returns before any purchase while the switch is off
  const buy = body(HUD, 'private tapStoreBuy(i: number): void');
  assert.ok(buy.includes('e.soon === true || (e.skin && !MINIATURES_FOR_SALE)'));
});

test('store (miniatures off): page 1 is the eight upgrades in the old order with unchanged prices and level text', () => {
  const f = hudStore(false);
  const page = f.storePages()[0];
  assert.deepEqual(page.map((e) => e.id), PERMANENT_ITEMS.map((i) => i.id));
  assert.equal(page.length, 8);
  const h = fakeHud({ ...defaultProfile(), gems: 999 }, 0, f);
  PERMANENT_ITEMS.forEach((it, i) => {
    assert.equal(page[i].price, itemPrice(it.id, 1));
    assert.equal(page[i].skin, false);
    const row = f.storeRow.call(h, page[i]);
    assert.equal(row.price, `${itemPrice(it.id, 1)}`);
    assert.equal(row.priceShow, true);
    assert.equal(row.label, 'Buy');
    const max = itemMaxLevel(it.id);
    const eff = it.effect.replace(/−/g, '-').replace(/’/g, "'");
    assert.equal(row.desc, max > 1 ? `Level 1 of ${max}. ${eff}` : eff);
  });
  // buying an upgrade through the tap still works
  const g = fakeHud({ ...defaultProfile(), gems: 999 }, 0, f);
  f.tapStoreBuy.call(g, 0);
  assert.equal(g.profile.gems, 999 - itemPrice(PERMANENT_ITEMS[0].id, 1));
  assert.equal(g.saves, 1);
});

test('store (miniatures off): the store shows 8 upgrades, and Wide Roads is not one of them', () => {
  const f = hudStore(false);
  const page = f.storePages()[0];
  assert.equal(page.length, 8);
  assert.equal(page.filter((e) => !e.skin && !e.soon).length, 8);
  assert.ok(!page.some((e) => e.id === 'wide-roads' || /wide roads/i.test(e.name)));
  const h = fakeHud({ ...defaultProfile(), gems: 999 }, 0, f);
  assert.equal(page.map((e) => f.storeRow.call(h, e)).filter((r) => r.buy).length, 8, 'all eight can be bought with enough gems');
});

test('store (miniatures off): the More button still cycles between exactly two pages', () => {
  const f = hudStore(false);
  const more = body(HUD, 'private tapStoreMore(): void');
  assert.ok(more.includes('Math.max(1, storePages().length)') && more.includes('(this.storePage + 1) % pages'));
  const n = f.storePages().length;
  let page = 0;
  const seen = [];
  for (let i = 0; i < 4; i++) { page = (page + 1) % Math.max(1, n); seen.push(page); }
  assert.deepEqual(seen, [1, 0, 1, 0]);
});

test('store (miniatures on): forcing the switch true brings the figurines back and they can be bought and equipped', () => {
  const f = hudStore(true);
  const pages = f.storePages();
  assert.equal(pages.length, Math.ceil((8 + PAWN_SKINS.length) / 10), 'eight upgrades plus the nine pawns, ten rows a page');
  assert.equal(pages.flat().length, 8 + PAWN_SKINS.length);
  assert.ok(!pages.flat().some((e) => e.soon));
  assert.deepEqual(pages.flat().filter((e) => e.skin).map((e) => e.id), PAWN_SKINS.map((s) => s.id));
  // an open avatar (Rogue, 20 gems, no lock) drives the buy and equip path through the real tapStoreBuy
  return buyStandIn(f, PAWN_SKINS.find((s) => s.id === 'rogue'));
});

function buyStandIn(f, sk) {
  const pages = f.storePages();
  const pi = pages.findIndex((pg) => pg.some((e) => e.id === sk.id)); // eight upgrades plus the first figurines fill page 1; this one may sit on either page
  assert.ok(pi >= 0);
  const h = fakeHud({ ...defaultProfile(), gems: sk.price + 5 }, pi, f);
  const idx = pages[pi].findIndex((e) => e.id === sk.id);
  f.tapStoreBuy.call(h, idx);
  assert.equal(h.profile.gems, 5);
  assert.deepEqual(h.profile.ownedPawnSkinIds, [sk.id]);
  assert.equal(h.profile.pawnSkinId, sk.id);
}

test('store (miniatures off): a profile that owns and has equipped a retired skin loads with basic and the same gems; taps leave it alone', () => {
  const sk = { id: RETIRED_PAWN_SKIN_IDS[0] };
  const profile = { ...defaultProfile(), gems: 12, ownedPawnSkinIds: [sk.id], pawnSkinId: sk.id, lessonDone: true };
  const d = decodeSave(encodeSave(saveFromRun(profile, null, null)));
  assert.equal(d.ok, true);
  assert.deepEqual(d.data.profile.ownedPawnSkinIds, [], 'the retired skin is dropped');
  assert.equal(d.data.profile.pawnSkinId, 'basic');
  assert.equal(d.data.profile.gems, 12, 'no refund and no loss');
  // tapping around the store with that profile leaves it alone
  const f = hudStore(false);
  const h = fakeHud(profile, 1, f);
  for (let i = 0; i < 10; i++) f.tapStoreBuy.call(h, i);
  assert.equal(h.profile, profile);
  assert.equal(h.saves, 0);
});

test('store (source): figurine rows read Buy / Equip / Equipped from profile.pawnSkinId; a bought figurine is equipped; basic is always owned', () => {
  const row = body(HUD, 'private storeRow(e: StoreEntry): StoreRow');
  assert.ok(row.includes("e.id === 'basic' || p.ownedPawnSkinIds.includes(e.id)"));
  assert.ok(row.includes('p.pawnSkinId === e.id'));
  assert.ok(row.includes("equipped ? 'Equipped' : owned ? 'Equip' : 'Buy'"));
  assert.ok(row.includes("owned ? (maxLevel > 1 ? 'Maxed' : 'Owned') : 'Buy'"));
  assert.ok(row.includes('`Level ${Math.min(level + 1, maxLevel)} of ${maxLevel}. ${e.desc}`'), 'multi-level rows name the next level');
  assert.ok(row.includes('itemPrice(e.id, level + 1)'), 'the row shows the next level price');
  const buy = body(HUD, 'private tapStoreBuy(i: number): void');
  assert.ok(buy.includes('profileBuyPawnSkin(p, e.id)'), 'avatars go through the pure buy/equip function, which refuses a locked one');
  assert.ok(!buy.includes('next = {...p, pawnSkinId: e.id};'), 'no inline equip that could skip the unlock check');
  assert.ok(buy.includes('profileBuyItem(p, e.id)'));
  assert.ok(row.includes('skinLocked(p, e.id)') && row.includes('`Earn ${plain(need)} to unlock`'), 'a locked row reads Earn <name> to unlock');
  // the upgrade path is the tested pure function
  const prof = { ...defaultProfile(), gems: 99 };
  const it = PERMANENT_ITEMS.find((x) => x.prices.length === 1);
  const a = profileBuyItem(prof, it.id);
  assert.equal(a.gems, 99 - itemPrice(it.id, 1));
  assert.equal(profileBuyItem(a, it.id), null, 'a second tap on a one-level upgrade changes nothing');
});

// ---- save safety ----

test('store (source): purchases are saved with the waiting run and match, and mirrored into the saved run', () => {
  const buy = body(HUD, 'private tapStoreBuy(i: number): void');
  assert.ok(buy.includes('this.syncPendingRun(spent, e.skin ? null : e.id, e.skin ? e.id : null);'));
  assert.ok(buy.includes('this.writeSave(this.pendingRun, this.pendingMatch);'));
  assert.ok(!buy.includes('writeSave(null, null)'), 'a purchase must not wipe the saved run');
  assert.ok(buy.indexOf('syncPendingRun') < buy.indexOf('writeSave'), 'the run is synced before it is written');
  const sync = body(HUD, 'private syncPendingRun(spent: number');
  for (const part of ['r.gems = Math.max(0, r.gems - spent)', 'r.ownedItemIds = mergeItemIds(r.ownedItemIds, this.profile.ownedItemIds)', 'r.ownedPawnSkinIds = [...r.ownedPawnSkinIds, skinId]', 'r.pawnSkinId = skinId']) assert.ok(sync.includes(part), part);
  assert.ok(sync.includes('if (r === null) return;'));
});

test('store (logic): a saved run that mirrors a title-screen purchase settles to the bought state; one that does not would refund it', () => {
  const profile = { ...defaultProfile(), gems: 100 };
  const run = createRunFromProfile(4, profile);
  const it = { id: PERMANENT_ITEMS[0].id, price: itemPrice(PERMANENT_ITEMS[0].id, 1) };
  const bought = profileBuyItem(profile, it.id);
  // what syncPendingRun does to the waiting run
  const synced = { ...run, gems: Math.max(0, run.gems - it.price), ownedItemIds: [...run.ownedItemIds, it.id] };
  const lost = matchResult(synced, { won: false });
  const end = profileAfterRun(bought, lost);
  assert.equal(end.gems, 100 - it.price);
  assert.ok(end.ownedItemIds.includes(it.id));
  // without the mirror the run-end settle would hand the gems back
  const refunded = profileAfterRun(bought, matchResult(run, { won: false }));
  assert.equal(refunded.gems, 100);
  // the saved text of a synced run carries the item and gems
  const d = decodeSave(encodeSave(saveFromRun(bought, synced, null)));
  assert.equal(d.ok, true);
  assert.equal(d.data.run.gems, 100 - it.price);
  assert.ok(d.data.run.ownedItemIds.includes(it.id));
});

// ---- last rounds ----

test('last rounds: warning constant 3, Worth comes from the rules netWorth, none on the lesson, one popup per match', () => {
  assert.ok(/const LAST_ROUNDS_WARN = 3;/.test(HUD));
  const apply = body(HUD, 'private applyLastRounds(match: Match, view: MatchView): void');
  assert.ok(apply.includes('g.config.maxRounds - g.round + 1'), 'the current round counts');
  assert.ok(apply.includes('left <= LAST_ROUNDS_WARN'));
  assert.ok(apply.includes('this.lesson === null && this.tut === null'));
  assert.ok(apply.includes('`Worth ${netWorth(g, s.seat)}`'));
  assert.ok(apply.includes('!s.isOut'), 'a knocked-out seat shows no worth');
  assert.ok(apply.includes('vm.roundWarn = on;') && apply.includes('vm.roundCalm = !on;'));
  for (let i = 0; i < 4; i++) {
    assert.ok(apply.includes(`vm.p${i}Worth = worth(${i});`));
    assert.ok(/Binding p0Worth/.test(HUD_XAML) && new RegExp(`Binding p${i}Worth`).test(HUD_XAML));
    assert.ok(HUD.includes(`public p${i}Worth: string = '';`));
  }
  assert.ok(/Foreground="#FFFF5A4D"[^>]*Visibility="\{Binding roundWarn,/.test(HUD_XAML) || /roundWarn/.test(HUD_XAML));
  const warn = body(HUD, 'private warnLastRounds(match: Match): void');
  assert.ok(warn.includes('this.roundWarned') && warn.includes('this.roundWarned = true;'));
  assert.ok(warn.includes('g.round !== cap - LAST_ROUNDS_WARN + 1'));
  assert.ok(warn.includes('g.turn !== match.humanSeat'), 'queued only on the person\'s own turn, never during a rival step');
  assert.ok(warn.includes('this.lesson !== null || this.tut !== null || this.ended'));
  assert.ok(warn.includes('title: `${LAST_ROUNDS_WARN} rounds left`'));
  // a new match re-arms it
  assert.ok(/this\.roundWarned = false;/.test(HUD));
});

test('last rounds (rules): the worth shown is the one that decides a capped board, and every run board is long enough to warn', () => {
  const g = createGame({ seed: 2, players: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], config: { castles: true, boardLen: 20, sideCards: 'none' } });
  const base = netWorth(g, 0);
  assert.equal(base, g.players[0].coins);
  const tile = g.spaces.findIndex((c) => c.t === 'prop');
  const set = g.spaces[tile].g;
  g.owners[set] = 0;
  const price = netWorth(g, 0) - base;
  assert.ok(price > 0);
  g.reinforced.push(tile);
  assert.equal(netWorth(g, 0) - base - price, g.config.housePrice, 'an ogre counts at the house price');
  g.reinforced.pop();
  g.castles = [tile];
  assert.equal(netWorth(g, 0) - base - price, GAME_DATA.castle.price, 'a castle counts at the castle price');
  g.castles = [];
  const other = g.spaces.findIndex((c) => c.t === 'prop' && c.g !== set);
  g.bribes[g.spaces[other].g] = { who: 0, amount: 4 };
  assert.equal(netWorth(g, 0) - base - price, 4, 'an outstanding bribe counts');
  for (const b of LADDER) if (!b.lesson) assert.ok((b.config.maxRounds ?? 0) > 3, `board ${b.board ?? ''}: a round cap above 3, so the warning can fire`);
});
