import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { GAME_DATA } from '../scripts/core/data.ts';
import { LESSON_CARDS, LESSON_WELCOME_CARD } from '../scripts/core/runData.ts';

// 2026-12-14 (welcome-2): the lesson board opens with a welcome card, the board-intro caption is a framed panel, and the run map / market
// headers are one centered row. DcHud.ts and the XAML import the SDK, so they are pinned by text; the data is checked for real.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const HUD_XAML = read('UI/DcHud.xaml');
const MENU = read('scripts/DcMenu.ts');
const MENU_XAML = read('UI/DcMenu.xaml');

const edition = GAME_DATA.editions.dungeon ?? Object.values(GAME_DATA.editions)[0];
const poolSize = Object.values(edition.sets).reduce((n, set) => n + set.tiles.length, 0) + GAME_DATA.sideDeck.length;

test('welcome card data: title, body, art lesson_welcome, and the 52 in the body is the real pool size', () => {
  assert.equal(LESSON_WELCOME_CARD.title, 'Welcome to Doublecrossery');
  assert.equal(LESSON_WELCOME_CARD.art, 'lesson_welcome');
  assert.ok(LESSON_WELCOME_CARD.body.includes('bribe phase'));
  assert.ok(LESSON_WELCOME_CARD.body.includes('walked once around the dungeon'));
  const n = /dealt at random from (\d+) chambers/.exec(LESSON_WELCOME_CARD.body);
  assert.ok(n, 'body names the pool size');
  assert.equal(Number(n[1]), poolSize, 'body number equals the chambers in the data');
  assert.ok(!LESSON_WELCOME_CARD.body.includes('\n') && !LESSON_WELCOME_CARD.title.includes('\n'));
  // fits the plain card: body box 780 x 380 at font 52 (about 28 characters a line, 7 lines)
  assert.ok(LESSON_WELCOME_CARD.body.length <= 28 * 7);
  assert.ok(!Object.values(LESSON_CARDS).includes(LESSON_WELCOME_CARD), 'not one of the scripted beat cards');
});

test('HUD source: the welcome card comes before the first lesson beat and only a lesson start re-arms it', () => {
  assert.ok(/private welcomeRead: boolean = true;/.test(HUD), 'true by default: plain scrimmages, tutorial and resumed boards never wait on it');
  assert.equal((HUD.match(/this\.welcomeRead = false;/g) ?? []).length, 1, 'armed in one place only');
  const arm = HUD.indexOf('this.welcomeRead = false;');
  assert.ok(HUD.slice(arm - 200, arm).includes('this.lesson = new Lesson('), 'armed right where the lesson is created');
  // card selection: welcome wins over the beat card, only while the lesson is not done
  assert.ok(/const welcome = !this\.welcomeRead && !lesson\.isDone;\s*const card = welcome \? LESSON_WELCOME_CARD : v\.card;/.test(HUD));
  // while it is unread the lesson counts as having a card pending (AI waits, no dead-end release, no end panel)
  assert.ok(/lessonCardPending\(\): boolean \{[\s\S]*?\(!this\.welcomeRead \|\| lesson\.view\(/.test(HUD));
  // the OK tap: first tap only marks it read (no ackCard, so the roll card is still the next one), then the normal flow
  const tap = HUD.slice(HUD.indexOf('private tapLessonCardOk(): void {'));
  const body = tap.slice(0, tap.indexOf('\n  }\n'));
  assert.ok(body.indexOf('!this.welcomeRead') > 0 && body.indexOf('!this.welcomeRead') < body.indexOf('lesson.ackCard()'));
  assert.ok(/if \(!this\.welcomeRead\) \{\s*this\.welcomeRead = true;\s*this\.render\(\);\s*return;\s*\}/.test(body));
  assert.ok(body.includes('!this.viewModel.showLessonCard) return;'), 'still gated on the card being on screen');
  // dismissed once: nothing else sets it back to false
  assert.equal((HUD.match(/welcomeRead = true/g) ?? []).length, 1);
  // scripted beats untouched: the roll beat is still the first card, its text unchanged
  assert.ok(Object.keys(LESSON_CARDS)[0] === 'roll');
});

test('HUD source: the board-intro caption is sent on ordinary boards and never on the lesson board; line 2 format', () => {
  const sends = HUD.match(/^.*EventService\.sendLocally\(DcIntroCaptionEvent.*$/gm) ?? [];
  assert.equal(sends.length, 1);
  assert.ok(sends[0].includes('this.lesson === null && introTotalS(full) >= INTRO_CAPTION_MIN_S'), 'guarded by the lesson check');
  assert.ok(sends[0].includes('${this.match.game.spaces.length} chambers dealt at random from ${dungeonPoolSize()}'));
  assert.ok(!HUD.includes('chambers drawn from'));
  // the lesson is created before the caption line is reached
  assert.ok(HUD.indexOf('this.lesson = new Lesson(') < HUD.indexOf('sendLocally(DcIntroCaptionEvent'));
  // the pool size the caption quotes is computed from the same data the test uses
  assert.ok(/function dungeonPoolSize\(\): number \{\s*return Object\.values\(EDITION\.sets\)\.reduce\(\(n, set\) => n \+ set\.tiles\.length, 0\) \+ GAME_DATA\.sideDeck\.length;/.test(HUD));
  assert.ok(poolSize > 0);
});

test('menu source and XAML: the caption is a framed panel with the registered frame texture', () => {
  assert.ok(/public panelFrameImg: Maybe<TextureAsset> = null;/.test(MENU));
  assert.ok(MENU.includes("this.viewModel.panelFrameImg = dcTexture('uia_panel_frame');"));
  assert.ok(/uia_panel_frame: new TextureAsset\(/.test(read('scripts/DcAssets.ts')));
  const i = MENU_XAML.indexOf('Intro caption');
  const cap = MENU_XAML.slice(i, MENU_XAML.indexOf('Load screen'));
  assert.ok(cap.includes('Source="{Binding panelFrameImg}"'));
  assert.ok(cap.includes('Text="A new dungeon"') && !cap.includes('Building a random dungeon'));
  assert.ok(cap.includes('Text="{Binding captionLine2}"'));
  assert.ok(/Opacity="\{Binding captionOpacity\}"/.test(cap) && /Binding showCaption/.test(cap), 'fade and visibility bindings kept');
  assert.ok(/IsHitTestVisible="False"/.test(cap.split('\n').slice(1, 3).join('\n')), 'never takes taps');
  assert.ok(MENU.includes('this.viewModel.captionLine2 = p.line2;'));
});

test('headers: map and market bind board/gold/Favors/gems, and every binding is declared and assigned', () => {
  const mapHdr = HUD_XAML.slice(HUD_XAML.indexOf('Binding mapBoard') - 400, HUD_XAML.indexOf('mapUiPanel}"'));
  const stopHdr = HUD_XAML.slice(HUD_XAML.indexOf('Binding stopTitle') - 60, HUD_XAML.indexOf('Binding marketBannerImg'));
  for (const b of ['mapBoard', 'mapUiGoldstack', 'mapGold', 'mapUiFavorsIcon', 'mapFavors', 'gemIconImg', 'mapGems']) assert.ok(mapHdr.includes(`{Binding ${b}}`), `map header binds ${b}`);
  for (const b of ['stopTitle', 'actCoinImg', 'stopGold', 'stopFavorsIcon', 'stopFavors', 'gemIconImg', 'stopGems']) assert.ok(stopHdr.includes(`{Binding ${b}}`), `market header binds ${b}`);
  // order in the market header: gold, Favors, gems
  const ord = [...stopHdr.matchAll(/Binding (stopGold|stopFavors|stopGems)\}/g)].map((m) => m[1]);
  assert.deepEqual(ord, ['stopGold', 'stopFavors', 'stopGems']);
  // declared on the view model
  for (const f of ['mapFavors', 'mapUiFavorsIcon', 'stopFavors', 'stopFavorsIcon', 'gemIconImg', 'mapPlateImg', 'mapPrimaryOn', 'mapPrimaryOffShow']) assert.ok(new RegExp(`public ${f}: `).test(HUD), `${f} declared`);
  // assigned: text fields in the screens that show them; gems icon at startup
  assert.ok(HUD.includes('vm.mapGold = `${run.gold}`;') && HUD.includes('vm.mapFavors = `Favors ${run.favors}`;') && HUD.includes('vm.mapGems = `${run.gems}`;'));
  assert.ok(HUD.includes('vm.stopGold = `${hdr.gold}`;') && HUD.includes('vm.stopFavors = `Favors ${hdr.favors}`;') && HUD.includes('vm.stopGems = `${hdr.gems}`;'));
  assert.ok(HUD.includes("this.viewModel.gemIconImg = dcTexture('icon_gem');"));
  // icon slots default to null and are set from the favors_icon texture
  assert.ok(/mapUiFavorsIcon: Maybe<TextureAsset> = null;/.test(HUD) && /stopFavorsIcon: Maybe<TextureAsset> = null;/.test(HUD));
  assert.ok(HUD.includes("vm.mapUiFavorsIcon = dcTexture('favors_icon');") && HUD.includes("vm.stopFavorsIcon = dcTexture('favors_icon');"));
  assert.ok(HUD.includes("(e.currency === 'favors' ? (dcTexture('favors_icon') ?? dcTexture('runmap_ui_coin')) : dcTexture('icon_gem'))"), 'market Favor price icon');
  // Enter dungeon button: plate picture, labels by state, tap handler and its no-node gate untouched
  assert.ok(HUD.includes("vm.mapPlateImg = dcTexture(chosen !== undefined ? 'uia_plate_gold_wide' : 'uia_plate_wide');"));
  assert.ok(HUD.includes('vm.mapPrimaryOn = chosen !== undefined;') && HUD.includes('vm.mapPrimaryOffShow = chosen === undefined;'));
  const btn = HUD_XAML.slice(HUD_XAML.indexOf('Command="{Binding events.onMapPrimary}"'));
  const btnEnd = btn.slice(0, btn.indexOf('</Button>'));
  for (const b of ['mapPlateImg', 'mapPrimaryOn', 'mapPrimaryOffShow', 'mapPrimaryText']) assert.ok(btnEnd.includes(`{Binding ${b}`), `button binds ${b}`);
  assert.ok(!btnEnd.includes('mapPrimaryBg') && !btnEnd.includes('mapPrimaryDim'));
  assert.ok(/@subscribe\(onMapPrimary[\s\S]*?this\.tapMapPrimary\(\)/.test(HUD), 'tap handler still wired');
  assert.ok(/private tapMapPrimary\(\): void \{[\s\S]*?const node = pick === null \? undefined : nx\.options\.find\(\(o\) => o\.id === pick\);\s*if \(node === undefined\) return;/.test(HUD), 'no node picked: tap does nothing');
});
