import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyHuman, createMatch, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import {
  BOARD_ONE_MAX_ROUNDS, LADDER, POWER_UPS, createRun, decodeSave, defaultProfile, encodeSave, goldAfterWin, matchSetup, matchSkills, saveFromRun,
} from '../scripts/core/runData.ts';
import { createRng } from '../scripts/core/rng.ts';

// Owner decision 2026-12-12: the scripted tutorial plays only on a player's first visit. Afterwards Play starts a run whose board one is a
// normal shuffled board, and a Tutorial button on the main menu starts a fresh run forced onto the lesson. The pure parts are tested here
// (profile flag, the normal board one); the HUD and menu are read as source text, as the other HUD text tests do.

const root = new URL('../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, root), 'utf8').split('\r\n').join('\n');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
const HUD = stripComments(read('scripts/DcHud.ts'));
const MENU = stripComments(read('scripts/DcMenu.ts'));
const MENU_XAML = read('UI/DcMenu.xaml');

test('profile.lessonDone: false by default, survives encodeSave / decodeSave both ways, an empty save reads false, a profile array without the field is refused', () => {
  assert.equal(defaultProfile().lessonDone, false);
  for (const done of [false, true]) {
    const run = createRun(5);
    const text = encodeSave(saveFromRun({ ...defaultProfile(), lessonDone: done }, run, null));
    const dec = decodeSave(text);
    assert.ok(dec.ok, dec.reason);
    assert.equal(dec.data.profile.lessonDone, done);
    const noRun = decodeSave(encodeSave(saveFromRun({ ...defaultProfile(), lessonDone: done, gems: 3 }, null, null)));
    assert.ok(noRun.ok, noRun.reason);
    assert.equal(noRun.data.profile.lessonDone, done);
    assert.equal(noRun.data.profile.gems, 3);
  }
  const empty = decodeSave('');
  assert.ok(empty.ok);
  assert.equal(empty.data.profile.lessonDone, false, 'a first-time player (nothing stored) has not seen the lesson');
  // a hand-made profile array of seven values (the field dropped) is not silently defaulted: the whole save is refused (there is no migration)
  const good = encodeSave(saveFromRun(defaultProfile(), null, null));
  const body = JSON.parse(good.slice(0, -8));
  body.p.splice(4, 1);
  const json = JSON.stringify(body);
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) h = Math.imul(h ^ json.charCodeAt(i), 0x01000193) >>> 0;
  const refused = decodeSave(json + h.toString(16).padStart(8, '0'));
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /profile/);
});

test('the normal board one (ladder board one config): 20 chambers, two seats, round cap 8, swing across on, differs between seeds', () => {
  assert.equal(BOARD_ONE_MAX_ROUNDS, 8);
  assert.equal(LADDER[0].config.maxRounds, 8);
  assert.equal(LADDER[0].config.swingAcross, true);
  const seen = new Set();
  for (let seed = 1; seed <= 12; seed++) {
    const run = createRun(seed);
    const set = matchSetup(run, 0);
    const m = createMatch({ seed: seed * 7919, players: set.players, personas: [...set.personas], skills: [...set.skills], config: set.config });
    assert.equal(m.game.spaces.length, 20);
    assert.equal(m.game.players.length, 2);
    assert.equal(m.game.config.maxRounds, 8);
    assert.equal(m.game.config.swingAcross, true);
    assert.equal(m.game.config.castles, true);
    assert.equal(m.game.config.siege, true);
    assert.equal(m.game.config.bailout, true);
    assert.deepEqual(m.game.players.filter((q) => q.seat !== m.humanSeat).map((q) => q.persona), ['cautious']);
    seen.add(JSON.stringify(m.game.spaces));
  }
  assert.ok(seen.size >= 10, `the board differs between seeds (${seen.size} distinct of 12)`);
});

function playout(seed, i) {
  const run = createRun(seed);
  const set = matchSetup(run, 0);
  const m = createMatch({ seed: seed * 104729 + i, players: set.players, personas: [...set.personas], skills: [...set.skills], config: set.config });
  const rng = createRng(77 + i * 13);
  let guard = 0;
  while (matchResult(m) === null && guard++ < 2000) {
    const a = whoActs(m);
    assert.ok(a, 'someone acts until the game is over');
    if (a.human) {
      const opts = [];
      for (const l of humanOptions(m)) {
        if (l.type === 'bribe') for (let k = l.min; k <= l.max; k++) opts.push({ type: 'bribe', amount: k });
        else if (l.type === 'siege') opts.push({ type: 'siege', from: l.from, to: l.to });
        else if (l.type === 'thief') opts.push({ type: 'thief', target: l.target });
        else opts.push(l);
      }
      const r = applyHuman(m, opts[Math.floor(rng.next() * opts.length) % opts.length]);
      assert.ok(r.ok, r.reason);
    } else assert.ok(stepAi(m).length > 0);
  }
  return { m, res: matchResult(m) };
}

test('normal board one: random-policy playouts finish within 8 rounds with a winner (win rate against the weak rival reported, not asserted)', () => {
  let wins = 0;
  const N = 240;
  for (let i = 0; i < N; i++) {
    const { m, res } = playout(1 + (i % 12), i);
    assert.ok(res !== null, `playout ${i} ends`);
    assert.ok(m.game.round <= BOARD_ONE_MAX_ROUNDS, `playout ${i}: round ${m.game.round}`);
    assert.ok(res.winner === 0 || res.winner === 1, `playout ${i}: a winner`);
    if (res.humanWon) wins++;
  }
  console.log(`normal board one: random person wins ${wins} of ${N} (${Math.round((wins / N) * 100)} percent) against the weak cautious rival`);
});

test('goldAfterWin: a won board one carries exactly the worth at the end (no floor), a loss pays 0', () => {
  const run = createRun(3);
  assert.equal(run.boardIndex, 1);
  for (const coins of [0, 1, 2, 5, 9]) assert.equal(goldAfterWin(run, coins, true), coins, `coins ${coins}`);
  assert.equal(goldAfterWin(run, 14, false), 0);
  assert.ok(Object.keys(matchSkills(run)).length >= 1);
});

// ---- source checks (the HUD and menu are compiled only by Meta Horizon Studio) ----

test('HUD source: the lesson is served only until it was played; the Tutorial payload forces it; Play does not', () => {
  assert.match(read('scripts/DcHud.ts'), /export const LESSON_EVERY_TIME = false;/);
  // the gate in boardOneVariant combines force, the testing switch and the saved flag; nothing else forces the lesson
  assert.match(HUD, /lessonBoard: forceLesson \|\| LESSON_EVERY_TIME \|\| !isLessonDone\(\)/);
  assert.equal((HUD.match(/LESSON_EVERY_TIME/g) ?? []).length, 2, 'declared once, read once (in the variant gate)');
  assert.match(HUD, /onStartDungeonRun\(p: DcStartDungeonRunPayload\)/);
  assert.match(HUD, /p\.tutorial \? null : this\.pendingRun/);
  assert.match(HUD, /p\.tutorial \? null : this\.pendingMatch/);
  assert.match(HUD, /boardOneVariant\(this\.run, p\.tutorial\)/);
  // resume never replays the lesson once it was played
  assert.match(HUD, /lessonBoard: restored === null && run\.boardIndex === 1 && !isLessonDone\(\)/);
  // the flag is stored when the script ends, when it is released and when the board ends
  assert.match(HUD, /private noteLessonPlayed\(\): void \{\s*markLessonDone\(\);\s*if \(this\.profile\.lessonDone\) return;\s*this\.profile = \{\.\.\.this\.profile, lessonDone: true\};\s*this\.saveAfterLateLoad\(\);/);
  assert.equal((HUD.match(/this\.noteLessonPlayed\(\)/g) ?? []).length, 3, 'release, script end, board end');
  assert.match(HUD, /setLessonDone\(profile\.lessonDone\)/);
  assert.match(HUD, /setLessonDone\(this\.profile\.lessonDone\)/);
  assert.ok(read('scripts/DcHud.ts').includes("const BUILD_STAMP = '2026-12-18-art-57';"));
});

test('menu source: onTutorial sends the run event with tutorial true, Play with tutorial false; the button follows the flag', () => {
  assert.match(MENU, /@serializable\(\)\s*export class DcStartDungeonRunPayload \{\s*@property\(\) readonly tutorial: boolean = false;/);
  assert.match(MENU, /new LocalEvent\('Dc-StartDungeonRun', DcStartDungeonRunPayload\)/);
  assert.match(MENU, /const onTutorial = new UiEvent\('DcMenu-onTutorial'\)/);
  assert.match(MENU, /handleTutorial\(\): void \{[\s\S]*?sendLocally\(DcStartDungeonRunEvent, \{tutorial: true\}\)/);
  assert.equal((MENU.match(/DcStartDungeonRunEvent, \{tutorial: true\}/g) ?? []).length, 1);
  assert.equal((MENU.match(/DcStartDungeonRunEvent, \{tutorial: false\}/g) ?? []).length, 1, 'Play sends false');
  assert.match(MENU, /@subscribe\(onTutorial, \{execution: ExecuteOn\.Everywhere\}\)/);
  assert.match(MENU, /public showTutorial: boolean = false;/);
  assert.match(MENU, /this\.viewModel\.showTutorial = isLessonDone\(\) && !savedRunPending;\s*this\.viewModel\.scrimmageBtnOpacity = [^;]+;\s*onLessonDoneChanged\(\(\) => \{\s*this\.viewModel\.showTutorial = isLessonDone\(\) && !savedRunPending;/);
  assert.match(MENU, /export function setLessonDone\(v: boolean\): void \{\s*if \(lessonDone === v\) return;\s*lessonDone = v;\s*for \(const fn of lessonListeners\) fn\(\);/);
});

test('menu source: the Tutorial button is hidden while a saved run is pending (gate truth table)', () => {
  assert.match(MENU, /let savedRunPending = false;/);
  assert.match(MENU, /export function setSavedRunPending\(v: boolean\): void \{\s*if \(savedRunPending === v\) return;\s*savedRunPending = v;\s*for \(const fn of lessonListeners\) fn\(\);/);
  const gates = MENU.match(/this\.viewModel\.showTutorial = [^;]+;/g) ?? [];
  assert.equal(gates.length, 2, 'initial assignment and the listener');
  for (const g of gates) assert.ok(g.includes('isLessonDone() && !savedRunPending'), g);
  const shown = (lessonDone, pending) => lessonDone && !pending;
  assert.equal(shown(true, true), false, 'lesson done, saved run pending: hidden');
  assert.equal(shown(true, false), true, 'lesson done, no saved run: shown');
  assert.equal(shown(false, true), false, 'lesson not done: hidden');
  assert.equal(shown(false, false), false, 'lesson not done: hidden');
});

test('HUD source: every this.pendingRun assignment is followed by its setSavedRunPending call', () => {
  const lines = HUD.split('\n');
  const idx = lines.map((l, i) => (/this\.pendingRun = /.test(l) ? i : -1)).filter((i) => i >= 0);
  assert.equal(idx.length, 3, 'goToMenu, onSaveLoaded, onStartDungeonRun');
  const expected = [/setSavedRunPending\(true\);/, /setSavedRunPending\(resumable !== null\);/, /setSavedRunPending\(false\);/];
  idx.forEach((i, k) => assert.match(lines[i + 1], expected[k], `line after assignment ${k}`));
  assert.equal((HUD.match(/setSavedRunPending\(/g) ?? []).length, 3, 'three calls');
  assert.match(HUD, /setSavedRunPending, markTutorialHandled/, 'imported');
});

/** A small well-formedness check (no XML parser in node's core): tags nest and close, attribute values are quoted. */
function wellFormed(xml) {
  const body = xml.replace(/<\?[\s\S]*?\?>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const tag = /<(\/?)([A-Za-z_][\w:.\-]*)((?:\s+[\w:.\-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/y;
  const stack = [];
  let i = 0;
  while (i < body.length) {
    const lt = body.indexOf('<', i);
    if (lt < 0) break;
    tag.lastIndex = lt;
    const m = tag.exec(body);
    if (!m) return `bad tag near: ${body.slice(lt, lt + 80)}`;
    if (m[1] === '/') {
      if (stack.pop() !== m[2]) return `unmatched </${m[2]}>`;
    } else if (m[4] !== '/') stack.push(m[2]);
    i = tag.lastIndex;
  }
  return stack.length === 0 ? null : `unclosed ${stack.join(',')}`;
}

test('DcMenu.xaml: well formed, exactly one button bound to events.onTutorial, visible only with showTutorial', () => {
  assert.equal(wellFormed(MENU_XAML), null);
  const buttons = [...MENU_XAML.matchAll(/<Button\b[^>]*>/g)].map((x) => x[0]).filter((b) => b.includes('events.onTutorial'));
  assert.equal(buttons.length, 1);
  assert.match(buttons[0], /Visibility="\{Binding showTutorial, Converter=\{StaticResource BoolToVis\}\}"/);
  assert.equal((MENU_XAML.match(/events\.onTutorial/g) ?? []).length, 1);
  assert.match(MENU_XAML, /<Button[^>]*Margin="270,2080,0,0"[^>]*Width="540" Height="130"[^>]*events\.onTutorial|<Button[^>]*events\.onTutorial/);
});

// Lesson cards with a picture: LESSON_CARDS[x].art is a DC_TEXTURES key; the HUD shows the compact card or the taller picture card, never both.
const ART_CARDS = { roll: 'lesson_roll', bid: 'lesson_bribe', bid2: 'lesson_claim', bid3: 'lesson_spare', keep: 'lesson_keep2', toll: 'lesson_toll', crossed: 'lesson_crossed2', broke: 'lesson_broke', raise: 'lesson_outbid', siege: 'lesson_siege', ogre: 'lesson_ogre', castle: 'lesson_castle', swing: 'lesson_swing', swing2: 'lesson_castle_swing', thief: 'lesson_thief' };
const PLAIN_CARDS = [];

test('lesson card art: fifteen cards carry an art key that exists in DC_TEXTURES (bid2 lesson_claim, bid3 lesson_spare)', async () => {
  const { LESSON_CARDS } = await import('../scripts/core/runData.ts');
  const assets = read('scripts/DcAssets.ts');
  const tex = assets.slice(assets.indexOf('export const DC_TEXTURES'), assets.indexOf('} as const', assets.indexOf('export const DC_TEXTURES')));
  const keys = new Set([...tex.matchAll(/^\s*['"]?([A-Za-z0-9_]+)['"]?\s*:\s*new TextureAsset/gm)].map((m) => m[1]));
  assert.ok(keys.size > 50, 'parsed the texture table');
  assert.equal(Object.keys(LESSON_CARDS).length, 15);
  for (const [id, art] of Object.entries(ART_CARDS)) {
    assert.equal(LESSON_CARDS[id].art, art, id);
    assert.ok(keys.has(art), `${id}: art ${art} is not in DC_TEXTURES`);
  }
  for (const id of PLAIN_CARDS) assert.equal(LESSON_CARDS[id].art, undefined, id);
  assert.equal(Object.keys(ART_CARDS).length + PLAIN_CARDS.length, 15);
});

test('lesson card XAML: compact and picture cards are gated by their own flags, each with a Got it button on onLessonCardOk; the picture shows whole', () => {
  const xaml = read('UI/DcHud.xaml');
  const grab = (flag) => {
    const start = xaml.indexOf(`<Grid Visibility="{Binding ${flag}, Converter={StaticResource BoolToVis}}">`);
    assert.ok(start >= 0, `${flag} block exists`);
    assert.equal(xaml.split(`Binding ${flag},`).length - 1, 1, `${flag} gates exactly one block`);
    return xaml.slice(start, xaml.indexOf('\n      </Grid>', start));
  };
  const plain = grab('lessonCardPlainShow');
  const art = grab('lessonCardArtShow');
  for (const block of [plain, art]) {
    assert.match(block, /<Rectangle Fill="#D0000000" HorizontalAlignment="Stretch" VerticalAlignment="Stretch"\/>/, 'scrim');
    assert.equal((block.match(/events\.onLessonCardOk/g) ?? []).length, 1);
    assert.match(block, /<Button[^>]*Command="\{Binding events\.onLessonCardOk\}"[^>]*>[\s\S]*Got it/);
    assert.match(block, /Text="\{Binding lessonCardTitle\}"/);
    assert.match(block, /Text="\{Binding lessonCardBody\}"/);
  }
  assert.doesNotMatch(plain, /lessonCardArt\b/);
  const pic = [...art.matchAll(/<Image\b[^>]*>/g)].map((m) => m[0]).filter((t) => t.includes('Source="{Binding lessonCardArt}"'));
  assert.equal(pic.length, 1);
  assert.match(pic[0], /Stretch="Uniform"/);
  assert.doesNotMatch(pic[0], /Stretch="(UniformToFill|Fill|None)"/);
  assert.equal((xaml.match(/events\.onLessonCardOk/g) ?? []).length, 2, 'only the two cards bind it');
  assert.equal(xaml.includes('Binding showLessonCard,'), false, 'the old flag no longer gates a block directly');
  // the taller card stays inside the 2340 design height
  const frame = art.match(/<Image Margin="(\d+),(\d+),0,0" Width="(\d+)" Height="(\d+)"[^>]*Source="\{Binding panelFrameImg\}"/);
  assert.ok(frame);
  assert.ok(Number(frame[2]) + Number(frame[4]) <= 2340);
});

test('lesson card HUD source: setLessonCard is the only writer of the four card fields, both gates follow cardUp and are never both true', () => {
  const m = HUD.match(/function setLessonCard\(vm: DcHudViewModel, cardUp: boolean, card: LessonCard \| null\): void \{([\s\S]*?)\n\}/);
  assert.ok(m, 'helper exists');
  assert.equal(
    m[1].replace(/\s+/g, ' ').trim(),
    'const cardArt = card !== null && card.art !== undefined ? dcTexture(card.art) : null; vm.lessonCardArt = cardArt; vm.showLessonCard = cardUp; vm.lessonCardArtShow = cardUp && cardArt !== null; vm.lessonCardPlainShow = cardUp && cardArt === null;',
  );
  const outside = HUD.replace(m[0], '');
  for (const f of ['showLessonCard', 'lessonCardArtShow', 'lessonCardPlainShow', 'lessonCardArt']) {
    const assign = new RegExp(String.raw`\.${f}\s*(=[^=]|\+\+|--)`);
    assert.equal(assign.test(outside), false, f + ' assigned outside the helper');
  }
  // every clear site (new board, new match, tutorial off, tutorial render, goToMenu) clears through the helper; the lesson render sets it
  assert.equal((HUD.match(/setLessonCard\([^,]+, false, null\);/g) ?? []).length, 5);
  assert.equal((HUD.match(/setLessonCard\(vm, cardUp, card\);/g) ?? []).length, 1);
  assert.match(HUD, /setLessonCard\(this\.viewModel, false, null\);/);
  assert.equal((HUD.match(/setLessonCard\(/g) ?? []).length, 7, 'declaration + 5 clears + 1 set');
});

test('Scrimmage button: dimmed and notice-only until the lesson was played, normal and starting a scrimmage after; XAML bindings exist', () => {
  assert.match(MENU, /export function scrimmageUnlocked\(\): boolean \{\s*return lessonDone;\s*\}/);
  assert.match(MENU, /SCRIMMAGE_LOCKED_TEXT = 'Scrimmage unlocks after your first game\.'/);
  const gates = MENU.match(/this\.viewModel\.scrimmageBtnOpacity = [^;]+;/g) ?? [];
  assert.equal(gates.length, 2, 'initial assignment and the late-load listener');
  for (const g of gates) assert.equal(g, 'this.viewModel.scrimmageBtnOpacity = scrimmageUnlocked() ? 1 : SCRIMMAGE_LOCKED_OPACITY;');
  assert.equal(defaultProfile().lessonDone, false, 'a new profile starts locked');
  // locked tap: notice shown, handler returns before the setup screen opens, so no scrimmage can start
  const h = MENU.match(/handleScrimmage\(\): void \{([\s\S]*?)\n  \}/)[1];
  assert.match(h, /if \(!scrimmageUnlocked\(\)\) \{\s*this\.lockNoticeAge = 0;[\s\S]*?this\.viewModel\.showLockNotice = true;\s*return;\s*\}/);
  assert.ok(h.indexOf('scrimmageUnlocked') < h.indexOf('showScreen'), 'the lock check comes before the setup screen opens');
  assert.match(MENU, /if \(this\.customUi === null \|\| !this\.viewModel\.showScrimmage\) return;/, 'Start also needs the setup screen');
  assert.equal((MENU.match(/DcStartScrimmageEvent, \{/g) ?? []).length, 1, 'only the setup screen starts a scrimmage');
  const buttons = [...MENU_XAML.matchAll(/<Button\b[^>]*>/g)].map((x) => x[0]).filter((b) => b.includes('events.onScrimmage'));
  assert.equal(buttons.length, 1);
  assert.match(buttons[0], /Opacity="\{Binding scrimmageBtnOpacity\}"/);
  assert.doesNotMatch(buttons[0], /Visibility=/);
  assert.match(MENU_XAML, /Opacity="\{Binding lockNoticeOpacity\}"\s*Visibility="\{Binding showLockNotice, Converter=\{StaticResource BoolToVis\}\}"/);
  assert.ok(MENU_XAML.includes('Text="Scrimmage unlocks after your first game."'));
  // truth table: unlocked exactly when the lesson flag is set
  const unlocked = (lessonDone) => lessonDone;
  assert.equal(unlocked(false), false);
  assert.equal(unlocked(true), true);
});
