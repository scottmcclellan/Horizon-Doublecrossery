// Achievements screen, Records screen and the end-panel "Who was favored" chart (art-49). DcHud.ts imports the SDK, so the real methods are lifted
// out of its source and run on plain objects (same technique as tests/winChanceHistory.test.mjs). Anything not liftable is pinned by source text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import {
  ACHIEVEMENT_ORDER, ACHIEVEMENT_GEMS, achievementDef, hasAchievement, withAchievement, defaultProfile, buildWinChart,
} from '../scripts/core/runData.ts';
import { createMatch } from '../scripts/core/matchController.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';

const HUD = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD_XAML = fs.readFileSync(new URL('../UI/DcHud.xaml', import.meta.url), 'utf8').split('\r\n').join('\n');
const clone = (x) => JSON.parse(JSON.stringify(x));

function liftMethod(name) {
  const m = new RegExp(`\\n  (?:private )?${name}\\(`).exec(HUD);
  assert.ok(m, `${name} not found`);
  const at = m.index + 1;
  const end = HUD.indexOf('\n  }\n', at);
  const code = stripTypeScriptTypes((HUD.slice(at, end) + '\n  }').replace(/^ {2}(?:private )?/, 'function '));
  return (env) => new Function(...Object.keys(env), `${code}\nreturn ${name};`)(...Object.values(env));
}
function liftFn(name) {
  const at = HUD.indexOf(`\nfunction ${name}(`) + 1;
  assert.ok(at > 0, `${name} not found`);
  const end = HUD.indexOf('\n}\n', at);
  return stripTypeScriptTypes(HUD.slice(at, end + 2));
}
const plain = new Function(`${liftFn('plain')}\nreturn plain;`)();
const achText = new Function('plain', `${liftFn('achText')}\nreturn achText;`)(plain);
const setWinChart = new Function(`${liftFn('setWinChart')}\nreturn setWinChart;`)();

const STORE_BORDER_OWNED = 'OWNED';
const STOP_CARD_BORDER = '#FF6B5A2A';
const STOP_DIM_OFF = '#00000000';
const ACH_DIM_ON = '#58101018';
const ACH_UNEARNED_FADE = Number(/const ACH_UNEARNED_FADE = ([\d.]+);/.exec(HUD)[1]);
const ACH_ROWS = Number(/const ACH_ROWS = (\d+);/.exec(HUD)[1]);

function makeHud(profile, extra = {}) {
  const sent = [];
  const env = {
    dcTexture: (k) => (extra.textures ?? {})[k] ?? null, ACHIEVEMENT_ORDER, ACHIEVEMENT_GEMS, achievementDef, hasAchievement, achText, plain, ACH_ROWS, STORE_BORDER_OWNED, STOP_CARD_BORDER, STOP_DIM_OFF, ACH_DIM_ON, ACH_UNEARNED_FADE,
    EventService: { sendLocally: (e) => sent.push(e) }, DcShowMenuEvent: 'SHOWMENU', DcOpenAchievementsEvent: 'OPENACH', DcOpenRecordsEvent: 'OPENREC',
    console: { log() {} }, buildWinChart, setWinChart, plain_: plain,
  };
  const { textures: _t, ...rest } = extra;
  const hud = { viewModel: { hudOpacity: 0 }, achOn: false, achPage: 0, recOn: false, profile, customUi: { isVisible: false }, match: null, sent, ...rest };
  for (const n of ['applyAchievements', 'applyRecords', 'tapAchBack', 'tapAchMore', 'tapRecBack', 'onOpenAchievements', 'onOpenRecords']) hud[n] = liftMethod(n)(env);
  return hud;
}
const rowsOf = (vm) => Array.from({ length: 12 }, (_, i) => ({ show: vm[`ach${i}Show`], name: vm[`ach${i}Name`], desc: vm[`ach${i}Desc`], reward: vm[`ach${i}Reward`], done: vm[`ach${i}Done`], border: vm[`ach${i}Border`], dim: vm[`ach${i}Dim`] }));
const pages = () => Math.ceil(ACHIEVEMENT_ORDER.length / ACH_ROWS);
const earnedSet = (ids) => ids.reduce((s, id) => withAchievement(s, id), '');
const ALL = earnedSet(ACHIEVEMENT_ORDER);

// ================================================================ Achievements screen
test('Achievements: 70 ids, 12 rows a page, 6 pages, last page 10 rows; every id once across the pages in ACHIEVEMENT_ORDER order', () => {
  assert.equal(ACHIEVEMENT_ORDER.length, 70);
  assert.equal(new Set(ACHIEVEMENT_ORDER).size, 70);
  assert.equal(ACH_ROWS, 12);
  assert.equal(pages(), 6);
  const hud = makeHud({ ...defaultProfile() });
  hud.onOpenAchievements();
  const seen = [];
  for (let p = 0; p < pages(); p++) {
    const rows = rowsOf(hud.viewModel);
    const shown = rows.filter((r) => r.show);
    assert.equal(shown.length, p === pages() - 1 ? 10 : 12, `page ${p + 1} row count`);
    rows.forEach((r, i) => {
      const id = ACHIEVEMENT_ORDER[p * 12 + i];
      if (id === undefined) { assert.equal(r.show, false); assert.equal(r.name, ''); assert.equal(r.desc, ''); return; }
      assert.equal(r.show, true);
      assert.equal(r.name, achText(achievementDef(id).name), `${id} name on page ${p + 1}`);
      seen.push(id);
    });
    assert.equal(hud.viewModel.achMoreText, `More (${p + 1}/6)`);
    hud.tapAchMore();
  }
  assert.deepEqual(seen, [...ACHIEVEMENT_ORDER]);
  assert.equal(hud.achPage, 0, 'More wraps to page 1 after page 6');
  assert.equal(hud.viewModel.achMoreText, 'More (1/6)');
});

test('Achievements: every id has a definition, a positive gem reward and unique text', () => {
  const names = new Set();
  for (const id of ACHIEVEMENT_ORDER) {
    const d = achievementDef(id);
    assert.ok(d, `no def for ${id}`);
    assert.ok((ACHIEVEMENT_GEMS[id] ?? d.gems) > 0, `${id} reward`);
    names.add(d.name);
  }
  assert.equal(names.size, 70, 'duplicate achievement names');
});

test('Achievements: earned rows show Earned state (Done, owned border, no dim, no reward); unearned show +N gems and the dim', () => {
  const mix = ACHIEVEMENT_ORDER.filter((_, i) => i % 3 === 0);
  const hud = makeHud({ ...defaultProfile(), earnedAchievements: earnedSet(mix), gems: 123 });
  hud.onOpenAchievements();
  for (let p = 0; p < pages(); p++) {
    rowsOf(hud.viewModel).forEach((r, i) => {
      const id = ACHIEVEMENT_ORDER[p * 12 + i];
      if (id === undefined) return;
      const earned = mix.includes(id);
      assert.equal(r.done, earned, `${id} done flag`);
      assert.equal(r.reward, earned ? '' : `+${ACHIEVEMENT_GEMS[id] ?? achievementDef(id).gems} gems`, `${id} reward`);
      assert.equal(r.border, earned ? STORE_BORDER_OWNED : STOP_CARD_BORDER);
      assert.equal(r.dim, earned ? STOP_DIM_OFF : ACH_DIM_ON);
    });
    hud.tapAchMore();
  }
  assert.equal(hud.viewModel.achGems, '123');
  assert.equal(hud.viewModel.achCount, `${mix.length} of 70`);
});

test('Achievements: count reads "0 of 70", "1 of 70" and "70 of 70"', () => {
  for (const [earned, label] of [['', '0 of 70'], [earnedSet([ACHIEVEMENT_ORDER[41]]), '1 of 70'], [ALL, '70 of 70']]) {
    const hud = makeHud({ ...defaultProfile(), earnedAchievements: earned });
    hud.onOpenAchievements();
    assert.equal(hud.viewModel.achCount, label);
  }
  const full = makeHud({ ...defaultProfile(), earnedAchievements: ALL });
  full.onOpenAchievements();
  for (let p = 0; p < pages(); p++) { for (const r of rowsOf(full.viewModel).filter((x) => x.show)) assert.equal(r.done, true); full.tapAchMore(); }
});

test('Achievements: Back returns to the menu (screen hidden, ui hidden, DcShowMenuEvent sent once); More / Back do nothing while closed', () => {
  const hud = makeHud({ ...defaultProfile() });
  hud.tapAchMore();
  hud.tapAchBack();
  assert.deepEqual(hud.sent, []);
  hud.onOpenAchievements();
  assert.equal(hud.viewModel.achShow, true);
  assert.equal(hud.customUi.isVisible, true);
  assert.equal(hud.viewModel.hudOpacity, 1);
  hud.tapAchMore();
  hud.tapAchBack();
  assert.equal(hud.achOn, false);
  assert.equal(hud.viewModel.achShow, false);
  assert.equal(hud.customUi.isVisible, false);
  assert.deepEqual(hud.sent, ['SHOWMENU']);
  hud.tapAchBack();
  assert.deepEqual(hud.sent, ['SHOWMENU'], 'a second Back is ignored');
  hud.onOpenAchievements();
  assert.equal(hud.achPage, 0, 'reopening starts on page 1');
});

test('Achievements and Records cannot open over a running match: they bounce to the menu event and open nothing', () => {
  for (const [open, flag, show] of [['onOpenAchievements', 'achOn', 'achShow'], ['onOpenRecords', 'recOn', 'recShow']]) {
    const hud = makeHud({ ...defaultProfile() }, { match: {} });
    hud[open]();
    assert.equal(hud[flag], false);
    assert.notEqual(hud.viewModel[show], true);
    assert.equal(hud.customUi.isVisible, false);
    assert.deepEqual(hud.sent, ['SHOWMENU']);
  }
});

test('Achievements: no row text has braces or the word "doublecross" without "ery"; placeholders are filled', () => {
  const texts = [];
  for (const id of ACHIEVEMENT_ORDER) { const d = achievementDef(id); texts.push([id, 'name', achText(d.name)], [id, 'text', achText(d.text)]); }
  for (const [id, what, t] of texts) {
    assert.ok(!/[{}]/.test(t), `${id} ${what}: "${t}" has braces`);
    assert.ok(!/double[ -]?cross(?!ery)/i.test(t), `${id} ${what}: "${t}" says doublecross`);
    assert.ok(t.trim() !== '', `${id} ${what} empty`);
    assert.ok(!/  /.test(t), `${id} ${what}: "${t}" has a double space (a stripped placeholder left a gap)`);
  }
  assert.equal(achText('a {lucky} b {tough} c {rent} d {other} e'), 'a lucky b tough c toll d  e');
  // the same text as shown on screen
  const hud = makeHud({ ...defaultProfile() });
  hud.onOpenAchievements();
  for (let p = 0; p < pages(); p++) { for (const r of rowsOf(hud.viewModel)) for (const v of [r.name, r.desc, r.reward]) { assert.ok(!/[{}]/.test(v)); assert.ok(!/double[ -]?cross(?!ery)/i.test(v)); } hud.tapAchMore(); }
});

test('Achievements: the raw definitions that contain braces are exactly the placeholder ones (so nothing else is silently stripped)', () => {
  for (const id of ACHIEVEMENT_ORDER) {
    const d = achievementDef(id);
    for (const s of [d.name, d.text]) for (const m of s.matchAll(/\{([^}]*)\}/g)) assert.ok(['lucky', 'tough', 'rent'].includes(m[1]), `${id}: unknown placeholder {${m[1]}} is stripped to nothing`);
  }
});

test('Achievements: onSaveLoaded refreshes an open screen (source pin) and a changed profile changes the count', () => {
  assert.ok(/onSaveLoaded\(p: DcSaveLoadedPayload\): void \{[^}]*if \(this\.achOn\) this\.applyAchievements\(\);[^}]*if \(this\.recOn\) this\.applyRecords\(\);/s.test(HUD));
  const hud = makeHud({ ...defaultProfile() });
  hud.onOpenAchievements();
  assert.equal(hud.viewModel.achCount, '0 of 70');
  hud.profile = { ...hud.profile, earnedAchievements: ALL, gems: 9 };
  hud.applyAchievements();
  assert.equal(hud.viewModel.achCount, '70 of 70');
  assert.equal(hud.viewModel.achGems, '9');
});

test('Achievements: a page index past the last page falls back to page 1', () => {
  const hud = makeHud({ ...defaultProfile() });
  hud.onOpenAchievements();
  hud.achPage = 99;
  hud.applyAchievements();
  assert.equal(hud.achPage, 0);
});

// ================================================================ Records screen
test('Records: values equal the profile; closed screen stays hidden; Back returns to the menu', () => {
  const hud = makeHud({ ...defaultProfile(), goldEarned: 4321, playSecs: 3725, runsWon: 7, knockouts: 19 });
  hud.applyRecords();
  assert.equal(hud.viewModel.recShow, false);
  hud.onOpenRecords();
  const vm = hud.viewModel;
  assert.equal(vm.recShow, true);
  assert.equal(vm.recGold, '4321');
  assert.equal(vm.recTime, '1:02');
  assert.equal(vm.recWins, '7');
  assert.equal(vm.recKos, '19');
  assert.equal(hud.customUi.isVisible, true);
  hud.tapRecBack();
  assert.equal(vm.recShow, false);
  assert.equal(hud.recOn, false);
  assert.deepEqual(hud.sent, ['SHOWMENU']);
  hud.tapRecBack();
  assert.deepEqual(hud.sent, ['SHOWMENU']);
});

test('Records: time is h:mm at 0 s, 59 s, 60 s, 3599 s, 3600 s and 100 h', () => {
  const cases = [[0, '0:00'], [59, '0:00'], [60, '0:01'], [599, '0:09'], [600, '0:10'], [3599, '0:59'], [3600, '1:00'], [3660, '1:01'], [100 * 3600, '100:00'], [100 * 3600 + 59 * 60 + 59, '100:59'], [-5, '0:00']];
  for (const [secs, text] of cases) {
    const hud = makeHud({ ...defaultProfile(), playSecs: secs });
    hud.onOpenRecords();
    assert.equal(hud.viewModel.recTime, text, `${secs} s`);
  }
});

test('Records: large gold, wins and knockouts print as whole integers (no exponent, no separator surprises)', () => {
  for (const g of [0, 999999, 1e9, 123456789012]) {
    const hud = makeHud({ ...defaultProfile(), goldEarned: g, runsWon: g, knockouts: g });
    hud.onOpenRecords();
    assert.ok(/^\d+$/.test(hud.viewModel.recGold), `gold ${g} -> ${hud.viewModel.recGold}`);
    assert.equal(hud.viewModel.recGold, String(g));
    assert.equal(hud.viewModel.recKos, String(g));
  }
});

test('Records: "Leaderboards coming soon" is in the XAML and the four value bindings exist', () => {
  const xaml = fs.readFileSync(new URL('../UI/DcHud.xaml', import.meta.url), 'utf8');
  assert.ok(/Leaderboards coming soon/.test(xaml));
  for (const b of ['recShow', 'recGold', 'recTime', 'recWins', 'recKos']) assert.ok(xaml.includes(`{Binding ${b}`), b);
});

// ================================================================ buildWinChart (pure)
const seatsN = (n, i) => Array.from({ length: n }, (_, k) => ((i + k) % 7) + 1);
function samples(count, seats, shape = 'even') {
  return Array.from({ length: count }, (_, i) => {
    const raw = shape === 'even' ? seatsN(seats, i) : shape === 'dominant' ? Array.from({ length: seats }, (_, k) => (k === 0 ? 8 : 1)) : seatsN(seats, i);
    const t = raw.reduce((a, b) => a + b, 0);
    return { round: i + 1, chances: raw.map((x) => x / t) };
  });
}

test('buildWinChart: no more than 12 columns, first and last sample always kept, rounds ascending, for 1/2/12/13/30/60 samples and 2/3/4 seats', () => {
  for (const n of [1, 2, 12, 13, 30, 60]) for (const seats of [2, 3, 4]) {
    const h = samples(n, seats);
    const c = buildWinChart(h, seats);
    assert.equal(c.columns.length, Math.min(n, 12), `${n} samples`);
    assert.equal(c.columns[0].round, n === 1 ? 1 : 1);
    assert.equal(c.columns[c.columns.length - 1].round, n, `last sample kept for ${n}`);
    for (let i = 1; i < c.columns.length; i++) assert.ok(c.columns[i].round > c.columns[i - 1].round, `strictly ascending for ${n}`);
    assert.ok(c.colW * c.columns.length <= 700 && c.colW >= 1 && c.colW <= 100, `colW ${c.colW} for ${c.columns.length} columns`);
    assert.equal(c.columns[0].label, String(1));
    assert.equal(c.columns[c.columns.length - 1].label, String(n));
  }
});

test('buildWinChart: each column stacks to 100% of the 200 px bar (last present seat reaches 200), tops never decrease, unused seat slots are 0', () => {
  for (const n of [1, 2, 12, 13, 30, 60]) for (const seats of [2, 3, 4]) {
    const c = buildWinChart(samples(n, seats), seats);
    for (const col of c.columns) {
      assert.equal(col.tops.length, 4);
      assert.equal(col.tops[seats - 1], 200, `${n}x${seats}: column ${col.round} reaches ${col.tops[seats - 1]}`);
      for (let k = 1; k < seats; k++) assert.ok(col.tops[k] >= col.tops[k - 1], 'cumulative');
      for (let k = seats; k < 4; k++) assert.equal(col.tops[k], 0);
      for (const t of col.tops) assert.ok(Number.isInteger(t) && t >= 0 && t <= 200);
    }
  }
});

test('buildWinChart: segment heights follow the chances within rounding (+-1 px) for a normalized sample', () => {
  const h = [{ round: 1, chances: [0.5, 0.3, 0.2] }, { round: 2, chances: [0.1, 0.1, 0.8] }];
  const c = buildWinChart(h, 3);
  const seg = (col) => col.tops.slice(0, 3).map((t, k) => t - (k === 0 ? 0 : col.tops[k - 1]));
  assert.deepEqual(seg(c.columns[0]), [100, 60, 40]);
  assert.deepEqual(seg(c.columns[1]), [20, 20, 160]);
});

test('buildWinChart: a knocked-out seat (chance 0 from round r on) has zero height from r on, in any seat position', () => {
  for (const out of [0, 1, 2, 3]) {
    const h = Array.from({ length: 20 }, (_, i) => {
      const raw = [4, 3, 2, 1].map((v, k) => (k === out && i >= 8 ? 0 : v));
      const t = raw.reduce((a, b) => a + b, 0);
      return { round: i + 1, chances: raw.map((x) => x / t) };
    });
    const c = buildWinChart(h, 4);
    for (const col of c.columns) {
      const height = col.tops[out] - (out === 0 ? 0 : col.tops[out - 1]);
      if (col.round >= 9) assert.equal(height, 0, `seat ${out} round ${col.round}`);
      else assert.ok(height > 0, `seat ${out} round ${col.round} should have height`);
      assert.equal(col.tops[3], 200);
    }
  }
});

test('buildWinChart: an all-zero sample (no winner in any rollout) gives empty bars, not NaN; legend data is zeros', () => {
  const h = [{ round: 1, chances: [0.5, 0.5, 0] }, { round: 2, chances: [0, 0, 0] }, { round: 3, chances: [0, 0, 0] }];
  const c = buildWinChart(h, 3);
  assert.equal(c.columns.length, 3);
  assert.deepEqual(c.columns[1].tops, [0, 0, 0, 0]);
  assert.deepEqual(c.columns[2].tops, [0, 0, 0, 0]);
  assert.deepEqual(c.last, [0, 0, 0, 0]);
  for (const col of c.columns) for (const t of col.tops) assert.ok(Number.isFinite(t));
  // missing / short chance arrays and negative or NaN-free values
  const odd = buildWinChart([{ round: 1, chances: [0.7] }], 3);
  assert.deepEqual(odd.columns[0].tops, [200, 200, 200, 0]);
  const neg = buildWinChart([{ round: 1, chances: [-1, 1, 0] }], 3);
  assert.deepEqual(neg.columns[0].tops, [0, 200, 200, 0]);
});

test('buildWinChart: empty history gives no columns; last equals the last sample (clamped) and sums to ~100%; the input is not mutated; same input same output', () => {
  assert.deepEqual(buildWinChart([], 3).columns, []);
  for (const seats of [2, 3, 4]) {
    const h = samples(30, seats);
    const before = clone(h);
    const a = buildWinChart(h, seats);
    assert.deepEqual(h, before, 'input mutated');
    assert.deepEqual(buildWinChart(clone(h), seats), a);
    h[h.length - 1].chances.forEach((x, i) => assert.equal(a.last[i], x));
    const pctSum = a.last.slice(0, seats).reduce((s, x) => s + Math.round(x * 100), 0);
    assert.ok(Math.abs(pctSum - 100) <= seats, `legend percentages sum ${pctSum}`);
    for (let i = seats; i < 4; i++) assert.equal(a.last[i], 0);
  }
  assert.deepEqual(buildWinChart(Object.freeze([Object.freeze({ round: 1, chances: Object.freeze([0.5, 0.5]) })]), 2).columns[0].tops, [100, 200, 0, 0]);
});

test('buildWinChart: label slots are first, middle and last only', () => {
  const c = buildWinChart(samples(60, 3), 3);
  const labelled = c.columns.map((x, i) => (x.label !== '' ? i : -1)).filter((i) => i >= 0);
  assert.deepEqual(labelled, [0, 5, 11]);
  assert.equal(buildWinChart(samples(1, 3), 3).columns[0].label, '1');
  assert.equal(buildWinChart(samples(2, 3), 3).columns.map((x) => x.label).join('|'), '1|2');
});

// ================================================================ chart states in the HUD (applyWinChart, lifted)
function chartHud({ history, endDrain = null, winIncomplete = false, runOver = false, art = true, seats = 3 }) {
  const match = createMatch({ seed: 11, players: seats });
  const view = buildMatchView(match.game, match.humanSeat);
  const vm = { runEndArtShow: runOver && art, endArtShow: !runOver && art, chShow: false };
  const hud = { winChanceHistory: history, endDrain, winIncomplete, chartKey: '' };
  hud.applyWinChart = liftMethod('applyWinChart')({ buildWinChart, setWinChart, plain });
  return { hud, vm, match, view, runOver };
}
const chartApply = (c, shown = true) => c.hud.applyWinChart(c.vm, c.match, c.view, shown, c.runOver);
const barsOf = (vm) => Array.from({ length: 12 }, (_, i) => [0, 1, 2, 3].map((k) => vm[`chC${i}T${k}`] ?? 0)).filter((t) => t.some((x) => x > 0));

test('chart: pending drain shows the frame and "Calculating who was favored..." and no bars, even with samples', () => {
  const c = chartHud({ history: samples(9, 3), endDrain: { frames: 0 } });
  chartApply(c);
  assert.equal(c.vm.chShow, true);
  assert.equal(c.vm.chCalc, 'Calculating who was favored...');
  assert.equal(c.vm.chCalcShow, true);
  assert.equal(barsOf(c.vm).length, 0);
  assert.equal(c.vm.chNote, '');
  for (let k = 0; k < 3; k++) assert.equal(c.vm[`chLegP${k}`], '', 'no percentages while pending');
});

test('chart: after the drain the bars, round labels, legend (seat colors, human "You", last sample percents) and note appear', () => {
  const h = samples(9, 3);
  const c = chartHud({ history: h, endDrain: { frames: 0 } });
  chartApply(c);
  c.hud.endDrain = null;
  chartApply(c);
  const vm = c.vm;
  assert.equal(vm.chCalc, '');
  assert.equal(vm.chCalcShow, false);
  assert.equal(barsOf(vm).length, 9);
  assert.equal(vm.chNote, 'Chance to win by round (1 to 9)');
  const human = c.match.humanSeat;
  for (let k = 0; k < 3; k++) {
    assert.equal(vm[`chClr${k}`], c.view.seats[k].color);
    assert.equal(vm[`chLegS${k}`], true);
    assert.equal(vm[`chLegN${k}`], k === human ? 'You' : plain(c.view.seats[k].name));
    assert.equal(vm[`chLegP${k}`], `${Math.round(h[8].chances[k] * 100)}%`);
  }
  assert.equal(vm.chLegS3, false);
  assert.equal(vm.chLegN3, '');
  assert.equal(vm.chC0L, '1');
  assert.equal(vm.chC8L, '9');
  assert.equal(vm.chC9L, '');
  assert.equal(vm.chC11T3, 0);
});

test('chart: winIncomplete keeps what exists and says "Chart incomplete"; no samples says "Too short to chart"', () => {
  const inc = chartHud({ history: samples(6, 3), winIncomplete: true });
  chartApply(inc);
  assert.equal(inc.vm.chNote, 'Chart incomplete');
  assert.equal(barsOf(inc.vm).length, 6);
  const empty = chartHud({ history: [] });
  chartApply(empty);
  assert.equal(empty.vm.chShow, true);
  assert.equal(empty.vm.chCalc, 'Too short to chart');
  assert.equal(barsOf(empty.vm).length, 0);
  assert.equal(empty.vm.chNote, '');
  for (let k = 0; k < 3; k++) assert.equal(empty.vm[`chLegP${k}`], '');
  const both = chartHud({ history: [], winIncomplete: true });
  chartApply(both);
  assert.equal(both.vm.chNote, 'Chart incomplete');
  assert.equal(both.vm.chCalc, 'Too short to chart');
});

test('chart: chTop follows the layout (match-end art 1345 / plain 1175, run-end art 1275 / plain 1115)', () => {
  for (const [runOver, art, top] of [[false, true, 1345], [false, false, 1175], [true, true, 1275], [true, false, 1115]]) {
    const c = chartHud({ history: samples(4, 3), runOver, art });
    chartApply(c);
    assert.equal(c.vm.chTop, top, `runOver=${runOver} art=${art}`);
  }
});

test('chart: 2, 3 and 4 seat boards fill the right number of legend rows', () => {
  for (const seats of [2, 3, 4]) {
    const c = chartHud({ history: samples(5, seats), seats });
    chartApply(c);
    for (let k = 0; k < 4; k++) assert.equal(c.vm[`chLegS${k}`], k < seats, `${seats} seats, row ${k}`);
  }
});

test('chart: the same data does not rewrite the view model (key unchanged); changed data does; a layout switch does', () => {
  const c = chartHud({ history: samples(9, 3) });
  chartApply(c);
  const key = c.hud.chartKey;
  assert.notEqual(key, '');
  c.vm.chNote = 'SENTINEL';
  c.vm.chC0T0 = -7;
  chartApply(c);
  assert.equal(c.vm.chNote, 'SENTINEL', 'unchanged key rewrote the view model');
  assert.equal(c.vm.chC0T0, -7);
  assert.equal(c.hud.chartKey, key);
  c.hud.winChanceHistory = [...c.hud.winChanceHistory, { round: 10, chances: [0.2, 0.3, 0.5] }];
  chartApply(c);
  assert.notEqual(c.vm.chNote, 'SENTINEL');
  assert.notEqual(c.hud.chartKey, key);
  c.vm.chNote = 'SENTINEL';
  c.vm.endArtShow = false;
  chartApply(c);
  assert.notEqual(c.vm.chNote, 'SENTINEL', 'banner picture arriving (art -> plain) must reposition the chart');
  // a same-length history whose last sample changed (a rewritten estimate) also rebuilds
  const k2 = c.hud.chartKey;
  c.hud.winChanceHistory = c.hud.winChanceHistory.map((s, i, a) => (i === a.length - 1 ? { ...s, chances: [0.6, 0.2, 0.2] } : s));
  chartApply(c);
  assert.notEqual(c.hud.chartKey, k2);
});

test('chart: hidden when the end panel is not shown (chShow false, key cleared) and with no history object', () => {
  const c = chartHud({ history: samples(5, 3) });
  chartApply(c);
  assert.equal(c.vm.chShow, true);
  chartApply(c, false);
  assert.equal(c.vm.chShow, false);
  assert.equal(c.hud.chartKey, '');
  chartApply(c);
  assert.equal(c.vm.chShow, true, 'shows again when the panel comes back');
  const none = chartHud({ history: null });
  chartApply(none);
  assert.equal(none.vm.chShow, false);
  assert.equal(none.hud.chartKey, '');
});

test('chart: a stale chart from an earlier panel is rebuilt for a new board even when the new board has the same round count and chances', () => {
  const h = samples(5, 3);
  const c = chartHud({ history: h });
  chartApply(c);
  chartApply(c, false); // panel left
  c.hud.winChanceHistory = clone(h); // new board, identical numbers
  c.vm.chNote = 'SENTINEL';
  chartApply(c);
  assert.notEqual(c.vm.chNote, 'SENTINEL');
});

test('chart wiring (source pins): applyWinChart is called from the HUD refresh with endShown && result and runOver; chShow is cleared on start of a board, goToMenu, the stop and map screens', () => {
  assert.ok(/this\.applyWinChart\(vm, match, view, endShown && result !== null, runOver\);/.test(HUD));
  const clears = [...HUD.matchAll(/(?:this\.viewModel|vm)\.chShow = false;\n\s*(?:this\.)?chartKey = '';/g)].length;
  assert.ok(clears >= 4, `chShow cleared with the key in ${clears} places`);
  const start = HUD.slice(HUD.indexOf('private startMatch('), HUD.indexOf('private startMatch(') + 6000);
  assert.ok(/chShow = false;\s*\n\s*this\.chartKey = '';/.test(start), 'startMatch clears the chart');
  const menu = HUD.slice(HUD.indexOf('  private goToMenu(): void {'), HUD.indexOf('  private goToMenu(): void {') + 5000);
  assert.ok(/chShow = false;\s*\n\s*this\.chartKey = '';/.test(menu), 'goToMenu clears the chart');
  assert.ok(/const BUILD_STAMP = '2026-12-18-art-57';/.test(HUD));
});

test('chart: endReason and runEndLine never contain the calculating text; the chart frame (chCalc) is the only panel text for it, plus the knockout popup suffix (source pin)', () => {
  const lines = HUD.split('\n');
  const reasonLine = lines.find((l) => l.includes('vm.endReason = '));
  assert.ok(reasonLine, 'vm.endReason assignment exists');
  assert.ok(!/Calculating/.test(reasonLine), 'endReason has no calculating text');
  const runLines = lines.filter((l) => l.includes('vm.runEndLine'));
  assert.ok(runLines.length >= 1);
  for (const l of runLines) assert.ok(!/Calculating/.test(l), `runEndLine has no calculating text: ${l.trim()}`);
  assert.ok(!/this\.endDrain !== null\) vm\.runEndLine/.test(HUD), 'no drain-conditional runEndLine append');
  const all = HUD.match(/Calculating who was favored\.\.\./g) ?? [];
  const code = lines.filter((l) => /Calculating who was favored\.\.\./.test(l) && !l.trim().startsWith('/**') && !l.trim().startsWith('//'));
  assert.equal(code.length, 2, `calculating text only in applyWinChart and the knockout popup (found ${all.length} mentions)`);
  assert.ok(code.some((l) => l.includes("const calc = pending ? 'Calculating who was favored...'")), 'chart frame text');
  assert.ok(code.some((l) => l.includes('vm.popupTap') || l.includes("' - Calculating who was favored...'")), 'knockout popup suffix');
});

// While a drain is pending and an end panel is shown, the chart frame (chShow + chCalcShow + chCalc) is visible on that panel. The drain only exists on boards with a chart.
test('chart: endDrain pending and an end panel shown -> the calculating text is visible on the panel (scrimmage end, mid-run board end, run-end panel; art and plain layouts)', () => {
  const cases = [
    ['scrimmage end / mid-run board end (match-end panel)', false, true],
    ['scrimmage end / mid-run board end, plain layout', false, false],
    ['run-end panel', true, true],
    ['run-end panel, plain layout', true, false],
  ];
  for (const [label, runOver, art] of cases) {
    const c = chartHud({ history: samples(5, 3), endDrain: { frames: 0 }, runOver, art });
    chartApply(c, true);
    assert.equal(c.vm.chShow, true, `${label}: chart frame shown`);
    assert.equal(c.vm.chCalcShow, true, `${label}: calculating text shown`);
    assert.equal(c.vm.chCalc, 'Calculating who was favored...', label);
    // with an empty history (drain pending on the first round) the text still shows
    const e = chartHud({ history: [], endDrain: { frames: 0 }, runOver, art });
    chartApply(e, true);
    assert.equal(e.vm.chCalc, 'Calculating who was favored...', `${label}: empty history`);
    // the drain finishing replaces it
    c.hud.endDrain = null;
    chartApply(c, true);
    assert.equal(c.vm.chCalc, '', `${label}: gone after the drain`);
  }
});

test('chart: a drain can only be pending where a chart exists (source pin: endDrain needs winRows, winRows and winChanceHistory are set together; lesson boards and restored boards without saved history have neither)', () => {
  const start = HUD.slice(HUD.indexOf('private startMatch('), HUD.indexOf('private decidingAfterIntro'));
  assert.ok(start.includes('this.winRows = this.lesson === null && restored === null ? [] : null;'));
  assert.ok(start.includes('this.winChanceHistory = this.winRows !== null ? [] : null;'), 'history exists exactly when winRows does');
  const at = HUD.indexOf('private settleBoard(');
  const body = HUD.slice(at, HUD.indexOf('\n  }\n', at));
  assert.ok(body.includes('const pending = match !== null && this.winRows !== null && this.winJobs.length > 0;'), 'a drain starts only with winRows');
  assert.equal((HUD.match(/this\.endDrain = \{/g) ?? []).length, 1, 'the only place a drain is created');
  // a restored snapshot with saved history sets both together; one without leaves both null
  assert.ok(/this\.winRows = snap\.w\.map[^\n]*\n[^\n]*\n\s*this\.winChanceHistory = expandWinChance\(this\.winRows\);/.test(HUD));
  assert.equal((HUD.match(/this\.winRows = /g) ?? []).length, 2, 'winRows is only assigned in startMatch and the history restore');
  // and the chart is skipped when history is null, so no panel can show without it while pending
  assert.ok(/const history = this\.winChanceHistory;\s*\n\s*if \(!shown \|\| history === null\)/.test(HUD));
  // chart hidden when history is null (lesson / untracked restore)
  const c = chartHud({ history: null, endDrain: null });
  chartApply(c, true);
  assert.notEqual(c.vm.chShow, true);
});

// ================================================================ Achievement icon slots (ach_<id> textures, registered later)
test('Achievement icons: twelve icon bindings with a has/no flag each, wired in the XAML; the row text moves right only while an icon shows', () => {
  for (let i = 0; i < 12; i++) {
    for (const f of ['Icon', 'HasIcon', 'NoIcon']) assert.ok(HUD.includes(`public ach${i}${f}:`), `ach${i}${f}`);
    assert.ok(HUD_XAML.includes(`Source="{Binding ach${i}Icon}"`), `xaml ach${i}Icon`);
    assert.ok(HUD_XAML.includes(`Visibility="{Binding ach${i}HasIcon, Converter={StaticResource BoolToVis}}"`) && HUD_XAML.includes(`Visibility="{Binding ach${i}NoIcon, Converter={StaticResource BoolToVis}}"`));
    assert.ok(HUD.includes(`vm.ach${i}Icon = rows[${i}]?.icon ?? null; vm.ach${i}HasIcon = vm.ach${i}Icon !== null; vm.ach${i}NoIcon = vm.ach${i}Icon === null;`));
  }
  assert.ok(HUD.includes('icon: dcTexture(`ach_${id}`)'));
});

test('Achievement icons: unregistered keys leave every icon null and the row unchanged (no-icon text shown)', () => {
  const hud = makeHud({ ...defaultProfile() });
  hud.onOpenAchievements();
  for (let p = 0; p < pages(); p++) {
    for (let i = 0; i < 12; i++) {
      assert.equal(hud.viewModel[`ach${i}Icon`], null);
      assert.equal(hud.viewModel[`ach${i}HasIcon`], false);
      assert.equal(hud.viewModel[`ach${i}NoIcon`], true);
    }
    hud.tapAchMore();
  }
});

test('Achievement icons: a registered stub texture sets the field, and paging updates the icons', () => {
  const textures = {};
  for (const id of ACHIEVEMENT_ORDER) textures[`ach_${id}`] = { tex: id };
  delete textures[`ach_${ACHIEVEMENT_ORDER[13]}`]; // one id on page 2 stays unregistered
  const hud = makeHud({ ...defaultProfile() }, { textures });
  hud.onOpenAchievements();
  for (let i = 0; i < 12; i++) {
    assert.deepEqual(hud.viewModel[`ach${i}Icon`], { tex: ACHIEVEMENT_ORDER[i] });
    assert.equal(hud.viewModel[`ach${i}HasIcon`], true);
    assert.equal(hud.viewModel[`ach${i}NoIcon`], false);
  }
  hud.tapAchMore();
  assert.deepEqual(hud.viewModel.ach0Icon, { tex: ACHIEVEMENT_ORDER[12] });
  assert.equal(hud.viewModel.ach1Icon, null);
  assert.equal(hud.viewModel.ach1HasIcon, false);
  assert.equal(hud.viewModel.ach1NoIcon, true);
  assert.equal(hud.viewModel.ach2HasIcon, true);
  // last page has 10 rows: the two unused slots carry no icon
  for (let p = 2; p < pages(); p++) hud.tapAchMore();
  assert.equal(hud.viewModel.ach11Icon, null);
  assert.equal(hud.viewModel.ach11HasIcon, false);
});

test('Achievement icons: the earned popup takes the icon through the existing hero art slot only when registered', () => {
  assert.ok(HUD.includes("heroKey: dcTexture(`ach_${a.id}`) !== null ? `ach_${a.id}` : null};"));
});

test('Achievements: unearned rows report the fade value (0.4), earned rows report 1, and the XAML rows bind it', () => {
  const first = ACHIEVEMENT_ORDER[0];
  const hud = makeHud({ ...defaultProfile(), earnedAchievements: earnedSet([first]) });
  hud.achOn = true;
  hud.applyAchievements();
  assert.equal(ACH_UNEARNED_FADE, 0.4);
  assert.equal(hud.viewModel.ach0Fade, 1, 'earned row');
  for (let i = 1; i < ACH_ROWS; i++) assert.equal(hud.viewModel[`ach${i}Fade`], 0.4, `unearned row ${i}`);
  for (let i = 0; i < 12; i++) assert.ok(HUD_XAML.includes(`Opacity="{Binding ach${i}Fade}"`), `row ${i} bound`);
});
