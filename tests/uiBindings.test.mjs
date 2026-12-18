// XAML <-> script binding check for UI/DcHud.xaml and UI/DcMenu.xaml (only Meta Horizon Studio compiles them, so this reads the source).
// Every {Binding X} must be a public field of the view model, every Command a key of its `events` object, no FontWeight, every UiEvent
// declared in the script is subscribed (DcHud) or bound (DcMenu), and the icon / end-panel / chart rectangles do not collide.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const MENU = read('scripts/DcMenu.ts');
const HUD_XAML = read('UI/DcHud.xaml');
const MENU_XAML = read('UI/DcMenu.xaml');

function viewModel(src, cls) {
  const at = src.indexOf(`export class ${cls} extends UiViewModel`);
  assert.ok(at >= 0, `${cls} not found`);
  const evAt = src.indexOf('override readonly events = {', at);
  assert.ok(evAt > at, `${cls}.events not found`);
  const evEnd = src.indexOf('\n  };', evAt);
  const body = src.slice(at, evAt);
  const fields = new Set([...body.matchAll(/^  public (?:readonly )?(\w+)\s*[:=]/gm)].map((m) => m[1]));
  const events = new Set(src.slice(evAt, evEnd).split('{').slice(1).join('{').split(',').map((s) => s.trim().split(':')[0].trim()).filter(Boolean));
  return { fields, events };
}
const VMS = { hud: viewModel(HUD, 'DcHudViewModel'), menu: viewModel(MENU, 'DcMenuViewModel') };

/** The one allowed ElementName pattern: the Options sliders' hidden value TextBlocks (Value / Text of a named element). */
const sliderOnly = new Set(['Value', 'Text']);
function bindings(xaml) {
  const out = [];
  for (const m of xaml.matchAll(/\{Binding\s+([^,}\s]+)/g)) out.push(m[1]);
  return out;
}

for (const [label, xaml, vm] of [['DcHud', HUD_XAML, VMS.hud], ['DcMenu', MENU_XAML, VMS.menu]]) {
  test(`${label}.xaml: every {Binding} names a view-model field or an events key`, () => {
    const bad = [];
    for (const path of new Set(bindings(xaml))) {
      if (sliderOnly.has(path)) continue;
      if (path.startsWith('events.')) {
        if (!vm.events.has(path.slice(7))) bad.push(`${path} (no such event)`);
      } else if (!vm.fields.has(path)) bad.push(`${path} (no such field)`);
    }
    assert.deepEqual(bad, [], `${label}.xaml binds names the script does not declare`);
  });

  test(`${label}.xaml: no FontWeight, ElementName only for the option sliders, no RelativeSource, no Margin binding`, () => {
    assert.ok(!/FontWeight/.test(xaml), 'FontWeight is not supported in Studio XAML');
    assert.ok(!/RelativeSource/.test(xaml));
    for (const m of xaml.matchAll(/\{Binding[^}]*ElementName=(\w+)/g)) assert.ok(/(Music|Sfx)(Slider|ValueText)$/.test(m[1]), `unexpected ElementName binding to ${m[1]}`);
    assert.ok(!/Margin="\{Binding/.test(xaml), 'Margin cannot be bound');
  });

  test(`${label}: every field and every event bound in XAML is real, and every declared event is used`, () => {
    const used = new Set(bindings(xaml).filter((p) => p.startsWith('events.')).map((p) => p.slice(7)));
    const unused = [...vm.events].filter((e) => !used.has(e));
    if (label === 'DcMenu') assert.deepEqual(unused, [], 'DcMenu events never bound by the XAML');
    else {
      // DcHud: other XAML-less triggers do not exist, so every event must be bound too (some are bound through StaticResource styles).
      assert.deepEqual(unused, [], `${label} events never bound by the XAML`);
    }
  });
}

test('DcHud: every UiEvent it declares has a @subscribe handler (a tap that goes nowhere)', () => {
  const declared = [...HUD.matchAll(/^const (on\w+) = new UiEvent\(/gm)].map((m) => m[1]);
  const subscribed = new Set([...HUD.matchAll(/@subscribe\((on\w+),/g)].map((m) => m[1]));
  const orphan = declared.filter((d) => !subscribed.has(d) && !HUD.includes(`this.${d}`));
  assert.deepEqual(orphan, []);
  for (const e of ['onAchMore', 'onAchBack', 'onRecBack']) assert.ok(subscribed.has(e), e);
});

test('DcMenu: the two new icon events are subscribed-to or sent (onAchievements -> DcOpenAchievementsEvent, onRecords -> DcOpenRecordsEvent)', () => {
  assert.ok(/onAchievements/.test(MENU) && /sendLocally\(DcOpenAchievementsEvent/.test(MENU));
  assert.ok(/onRecords/.test(MENU) && /sendLocally\(DcOpenRecordsEvent/.test(MENU));
  assert.ok(/DcOpenAchievementsEvent/.test(HUD) && /DcOpenRecordsEvent/.test(HUD));
});

test('DcHud.xaml: the 12 achievement rows bind all seven fields, the 82 chart bindings exist', () => {
  for (let i = 0; i < 12; i++) for (const f of ['Show', 'Name', 'Desc', 'Reward', 'Done', 'Border', 'Dim']) {
    assert.ok(VMS.hud.fields.has(`ach${i}${f}`), `field ach${i}${f}`);
    assert.ok(HUD_XAML.includes(`{Binding ach${i}${f}`), `xaml ach${i}${f}`);
  }
  const ch = new Set(bindings(HUD_XAML).filter((p) => /^ch[A-Z]/.test(p)));
  assert.equal(ch.size, 82, `ch* bindings: ${ch.size}`);
});

// ---------------------------------------------------------------- layout from the XAML numbers
const DESIGN_H = 2340;
const DESIGN_W = 1080;
/** Element rectangles with Margin="l,t,0,0" Width Height inside a slice of XAML. */
function rects(slice) {
  const out = [];
  for (const m of slice.matchAll(/<(\w+)\s[^>]*>/g)) {
    const t = m[0];
    const mar = /\sMargin="(-?\d+),(-?\d+),/.exec(t);
    const w = /\sWidth="(\d+)"/.exec(t);
    const h = /\sHeight="(\d+)"/.exec(t);
    if (mar && w && h) out.push({ tag: m[1], x: +mar[1], y: +mar[2], w: +w[1], h: +h[1], text: t });
  }
  return out;
}
const sliceOf = (xaml, startMark, endMark) => {
  const a = xaml.indexOf(startMark);
  assert.ok(a >= 0, startMark);
  const b = xaml.indexOf(endMark, a + startMark.length);
  assert.ok(b > a, endMark);
  return xaml.slice(a, b);
};
const overlapY = (a, b) => a.y < b.y + b.h && b.y < a.y + a.h;

const LAYOUTS = [
  { name: 'match-end art', from: '<Grid Visibility="{Binding endArtShow', to: '<!-- Run-end screen', chartTop: 1345, textBinds: ['endTitle', 'endReason', 'endL0', 'endL1', 'endL2', 'endL3'], banner: true },
  { name: 'match-end plain', from: '<Grid Visibility="{Binding endPlainShow', to: '<Grid Visibility="{Binding endArtShow', chartTop: 1175, textBinds: ['endTitle', 'endReason', 'endL0', 'endL1', 'endL2', 'endL3'] },
  { name: 'run-end art', from: '<Grid Visibility="{Binding runEndArtShow', to: '<!-- "Who was favored" chart', chartTop: 1275, textBinds: ['runEndTitle', 'runEndLine', 'runEndBoards', 'runEndGems', 'runEndFavorGems'] },
  { name: 'run-end plain', from: '<Grid Visibility="{Binding runEndPlainShow', to: '<Grid Visibility="{Binding runEndArtShow', chartTop: 1115, textBinds: ['runEndTitle', 'runEndLine', 'runEndBoards', 'runEndGems', 'runEndFavorGems'] },
];
const CHART_H = 424;
const numbers = [];

for (const L of LAYOUTS) {
  test(`layout ${L.name}: text, chart block and buttons never overlap vertically and everything fits the ${DESIGN_H} design height`, () => {
    const slice = sliceOf(HUD_XAML, L.from, L.to);
    const all = rects(slice);
    const texts = all.filter((r) => r.tag === 'TextBlock' && L.textBinds.some((b) => r.text.includes(`{Binding ${b}}`)));
    assert.equal(texts.length, L.textBinds.length, 'panel text blocks found');
    const buttons = all.filter((r) => r.tag === 'Button');
    assert.equal(buttons.length, 2, 'two buttons');
    const chart = { x: 130, y: L.chartTop, w: 820, h: CHART_H };
    const chartSource = HUD.includes(L.name.includes('run-end') ? (L.name.endsWith('art') ? '1275' : '1115') : (L.name.endsWith('art') ? '1345' : '1175'));
    assert.ok(chartSource, 'chTop number in DcHud.applyWinChart matches this layout');
    const lowestText = Math.max(...texts.map((t) => t.y + t.h));
    const topButton = Math.min(...buttons.map((b) => b.y));
    const lowestButton = Math.max(...buttons.map((b) => b.y + b.h));
    numbers.push(`${L.name}: text bottom ${lowestText}, chart ${chart.y}..${chart.y + chart.h}, buttons ${topButton}..${lowestButton}`);
    for (const t of texts) assert.ok(!overlapY(t, chart), `${L.name}: text ${t.text.slice(0, 60)} (${t.y}..${t.y + t.h}) overlaps the chart ${chart.y}..${chart.y + chart.h}`);
    for (const b of buttons) assert.ok(!overlapY(b, chart), `${L.name}: button ${b.y}..${b.y + b.h} overlaps the chart ${chart.y}..${chart.y + chart.h}`);
    for (const b of buttons) for (const t of texts) assert.ok(!overlapY(b, t), `${L.name}: button overlaps text`);
    assert.ok(lowestButton <= DESIGN_H, `${L.name}: lowest button bottom ${lowestButton} beyond ${DESIGN_H}`);
    // the frame must contain chart and buttons
    const frame = all.filter((r) => r.tag === 'Image' && r.w >= 900 && r.h >= 1100)[0];
    assert.ok(frame, 'frame image found');
    assert.ok(frame.y + frame.h <= DESIGN_H, `${L.name}: frame bottom ${frame.y + frame.h} beyond ${DESIGN_H}`);
    assert.ok(lowestButton <= frame.y + frame.h, `${L.name}: buttons (${lowestButton}) hang below the frame (${frame.y + frame.h})`);
    assert.ok(chart.y >= frame.y && chart.y + chart.h <= frame.y + frame.h, `${L.name}: chart outside the frame`);
  });
}

test('layout: chart internals fit the 424 high block (title 44, plot 50..250 + labels to 288, legend below) and the 820 wide block', () => {
  const slice = sliceOf(HUD_XAML, '<Grid Visibility="{Binding chShow', '<!-- Achievements (opened');
  const all = rects(slice);
  for (const r of all) {
    assert.ok(r.x >= 0 && r.x + r.w <= 820, `chart child wider than the block: ${r.text.slice(0, 90)}`);
    assert.ok(r.y + r.h <= CHART_H, `chart child below the 424 block: ${r.text.slice(0, 90)} bottom ${r.y + r.h}`);
  }
});

test('menu: the two 180 px icon buttons do not overlap Options / Gem Store / Tutorial / Play / Scrimmage and sit inside the design size', () => {
  const main = sliceOf(MENU_XAML, '<Grid Visibility="{Binding showMain', '<!-- Scrimmage setup screen');
  const btns = rects(main).filter((r) => r.tag === 'Button');
  const icons = btns.filter((b) => b.w === 180 && b.h === 180);
  assert.equal(icons.length, 2, 'two icon buttons');
  const others = btns.filter((b) => !(b.w === 180 && b.h === 180));
  assert.ok(others.length >= 5);
  for (const i of icons) {
    assert.ok(i.x >= 0 && i.x + i.w <= DESIGN_W && i.y + i.h <= DESIGN_H, `icon out of the design area ${JSON.stringify([i.x, i.y])}`);
    for (const o of others) {
      const hit = i.x < o.x + o.w && o.x < i.x + i.w && overlapY(i, o);
      assert.ok(!hit, `icon at ${i.x},${i.y} overlaps button at ${o.x},${o.y} ${o.w}x${o.h}`);
    }
  }
  assert.ok(icons[0].x + icons[0].w <= icons[1].x, 'icons side by side');
});

test('menu root and hud root design size', () => {
  assert.ok(/Width="1080" Height="2340"/.test(HUD_XAML));
  assert.ok(/Width="1080"[^>]*Height="2340"|Height="2340"[^>]*Width="1080"/.test(MENU_XAML));
});

test('layout numbers (informational)', () => {
  console.log(numbers.join('\n'));
});
