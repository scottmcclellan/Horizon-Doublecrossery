import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGame, netWorth } from '../scripts/core/rules.ts';
import { GAME_DATA } from '../scripts/core/data.ts';
import {
  PAWN_SKINS, PERMANENT_ITEMS, LADDER, itemPrice, defaultProfile, profileBuyItem, profileAfterRun, createRunFromProfile, matchResult, saveFromRun, encodeSave, decodeSave,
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
  assert.ok(/Command="\{Binding events\.onGemStore\}">\s*<TextBlock Text="Gem Store"/.test(MENU_XAML));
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

test('store (data): the store lists the nine permanent upgrades then the pawn figurines over two pages of ten rows, and no minotaur anywhere', () => {
  assert.equal(PERMANENT_ITEMS.length, 9);
  assert.equal(PAWN_SKINS.length, 5);
  assert.equal(PAWN_SKINS[0].id, 'basic');
  assert.ok(!PAWN_SKINS.some((s) => /minotaur/i.test(s.id + s.name + s.description + s.model)));
  assert.ok(/const STORE_ROWS = 10;/.test(HUD));
  assert.equal(Math.ceil((PERMANENT_ITEMS.length + PAWN_SKINS.length) / 10), 2);
  const entries = body(HUD, 'function storeEntries(): StoreEntry[]');
  assert.ok(entries.indexOf('PERMANENT_ITEMS.map') >= 0 && entries.indexOf('PERMANENT_ITEMS.map') < entries.indexOf('PAWN_SKINS'));
  // no store path lists 'minotaur': not the store source, not the title-menu source, not the xaml
  const storeSrc = HUD.slice(HUD.indexOf('interface StoreEntry'), HUD.indexOf('interface Popup')) + HUD.slice(HUD.indexOf('private applyStore(): void'), HUD.indexOf('/** Fills the stop screen fields'));
  assert.ok(storeSrc.length > 3000);
  assert.ok(!/minotaur/i.test(storeSrc.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'code only; the doc comment may name what is left out');
  assert.ok(!/minotaur/i.test(HUD_XAML.slice(HUD_XAML.indexOf('<!-- Gem Store'), HUD_XAML.indexOf('<!-- Gem Store') + 40000)));
  assert.ok(!/minotaur/i.test(MENU_XAML));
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
  assert.ok(buy.includes('next = {...p, pawnSkinId: e.id};'), 'equip an owned figurine');
  assert.ok(buy.includes('gems: p.gems - e.price, ownedPawnSkinIds: [...p.ownedPawnSkinIds, e.id], pawnSkinId: e.id'), 'a bought figurine is equipped and paid once');
  assert.ok(buy.includes('profileBuyItem(p, e.id)'));
  assert.ok(buy.includes('p.gems >= e.price'));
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
