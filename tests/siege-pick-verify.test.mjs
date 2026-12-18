import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

// 2026-12-09 (siege-2): the siege picker modal. Source-shape checks only: DcHud.ts imports meta/worlds (SDK) so it cannot be loaded.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const XAML = read('UI/DcHud.xaml');
const TS = read('scripts/DcHud.ts');

const START = XAML.indexOf('<!-- Siege picker');
// the picker ends with its Cancel button; other overlays (popup, coach) follow it
const CANCEL_AT = XAML.indexOf('events.onPickCancel}', START);
const END = XAML.indexOf('</Button>', CANCEL_AT) + '</Button>'.length;
assert.ok(START > 0 && CANCEL_AT > START && END > CANCEL_AT, 'picker section located');
const PICKER = XAML.slice(START, END);

// every <Button ...> ... </Button> in the picker whose Command is onPickTile{N}, in document order
const strips = [...PICKER.matchAll(/<Button\b[^>]*?Command="\{Binding events\.onPickTile(\d+)\}"[^>]*>([\s\S]*?)<\/Button>/g)]
  .map((m) => ({ n: +m[1], body: m[0], at: m.index }));

test('picker: exactly 20 strip Buttons, onPickTile0..19 once each across the whole file', () => {
  assert.equal(strips.length, 20);
  assert.equal([...XAML.matchAll(/events\.onPickTile\d+\b/g)].length, 20);
  assert.deepEqual(new Set(strips.map((s) => s.n)), new Set([...Array(20).keys()]));
});

test('picker: each strip binds its own s{N}Card, s{N}Show and pk{N}Dim/Edge/Name/Pct/PctClr/Hl and nothing from another slot', () => {
  for (const s of strips) {
    const n = s.n;
    assert.equal([...s.body.matchAll(/<Image\b[^>]*>/g)].filter((m) => m[0].includes(`{Binding s${n}Card}`)).length, 1, `strip ${n} Image binds s${n}Card`);
    assert.match(s.body, new RegExp(`Visibility="\\{Binding s${n}Show,`), `strip ${n} shown by s${n}Show`);
    for (const f of ['Dim', 'Edge', 'Name', 'Pct', 'PctClr', 'Hl']) {
      assert.equal([...s.body.matchAll(new RegExp(`\\{Binding pk${n}${f}\\}|\\{Binding pk${n}${f},`, 'g'))].length, 1, `strip ${n} binds pk${n}${f} once`);
    }
    const slots = new Set([...s.body.matchAll(/\{Binding (?:s|pk)(\d+)[A-Za-z]*/g)].map((m) => +m[1]));
    assert.deepEqual([...slots], [n], `strip ${n} references only slot ${n}`);
    assert.doesNotMatch(s.body, /cardOpacity/, `strip ${n} does not bind cardOpacity`);
  }
});

test('picker: left column lists spaces 9..0 top to bottom, right column 10..19, by document order', () => {
  const order = strips.map((s) => s.n);
  assert.deepEqual(order.slice(0, 10), [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
  assert.deepEqual(order.slice(10), [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
  // the two columns are separate vertical stacks: a column boundary lies between strip 0 and strip 10
  const between = PICKER.slice(strips[9].at + strips[9].body.length, strips[10].at);
  assert.match(between, /<StackPanel\b/, 'a new StackPanel starts the right column');
});

test('picker: target rows onPickRow0..3 and onPickCancel exist once, bound to pr{N}*', () => {
  for (let i = 0; i < 4; i++) {
    assert.equal([...XAML.matchAll(new RegExp(`events\\.onPickRow${i}\\}`, 'g'))].length, 1);
    for (const f of ['Show', 'Title', 'Sub', 'Pct', 'PctClr', 'Hl']) assert.match(PICKER, new RegExp(`\\{Binding pr${i}${f}[},]`), `pr${i}${f}`);
  }
  assert.equal([...XAML.matchAll(/events\.onPickCancel\}/g)].length, 1);
});

test('picker: every view-model field and event the picker binds is declared in DcHud.ts', () => {
  const fields = new Set([...PICKER.matchAll(/\{Binding ([A-Za-z_]\w*)[,}]/g)].map((m) => m[1]));
  for (const f of ['showSiegePick', 'pickTitle', 'pickH', 'pk0Dim', 'pr0Show', 's0Card', 's19Show']) assert.ok(fields.has(f), `${f} is bound by the picker`);
  for (const f of fields) assert.match(TS, new RegExp(`^  public ${f}\\b`, 'm'), `view-model field ${f} declared`);
  const events = new Set([...PICKER.matchAll(/\{Binding events\.(\w+)\}/g)].map((m) => m[1]));
  assert.equal(events.size, 25);
  for (const e of events) {
    assert.match(TS, new RegExp(`^const ${e} = new UiEvent\\('DcHud-${e}'\\);`, 'm'), `${e} constructed`);
    assert.match(TS, new RegExp(`^    ${e},$`, 'm'), `${e} listed in the events object`);
    assert.match(TS, new RegExp(`@subscribe\\(${e},`), `${e} subscribed`);
  }
  // the 20 pk groups and 4 pr groups are all declared, not just the ones the XAML happens to use
  for (let n = 0; n < 20; n++) for (const f of ['Dim', 'Edge', 'Name', 'Pct', 'PctClr', 'Hl']) assert.match(TS, new RegExp(`^  public pk${n}${f}\\b`, 'm'));
});

test('picker: every pick handler runs through dcFeedback + guard, and the pick ends in humanAct with a siege intent', () => {
  for (let n = 0; n < 20; n++) {
    assert.match(TS, new RegExp(`@subscribe\\(onPickTile${n}, \\{execution: ExecuteOn\\.Everywhere\\}\\)\\s*handleOnPickTile${n}\\(\\): void \\{\\s*dcFeedback\\('buttonTap'\\);\\s*this\\.guard\\(\\(\\) => this\\.tapPickTile\\(${n}\\)\\);`));
  }
  for (let i = 0; i < 4; i++) {
    assert.match(TS, new RegExp(`@subscribe\\(onPickRow${i}, \\{execution: ExecuteOn\\.Everywhere\\}\\)\\s*handleOnPickRow${i}\\(\\): void \\{\\s*dcFeedback\\('buttonTap'\\);\\s*this\\.guard\\(\\(\\) => this\\.tapPickRow\\(${i}\\)\\);`));
  }
  assert.match(TS, /@subscribe\(onPickCancel, \{execution: ExecuteOn\.Everywhere\}\)\s*handleOnPickCancel\(\): void \{\s*dcFeedback\('buttonTap'\);\s*this\.guard\(\(\) => this\.tapPickCancel\(\)\);/);
  const tp = TS.slice(TS.indexOf('private tapPick('), TS.indexOf('private tapPickRow('));
  assert.match(tp, /this\.humanAct\(\{type: 'siege', from: o\.from, to: o\.to\}\)/);
  assert.doesNotMatch(tp, /applyHuman|this\.match/, 'no bypass of the humanAct gate (lesson allows, animation gating)');
  assert.match(TS, /private tapPickRow\(i: number\): void \{\s*this\.tapPick\(this\.pickRows\[i\]\);/);
  assert.match(TS, /private tapPickTile\(slot: number\): void \{\s*this\.tapPick\(this\.pickTile\[slot\]\);/);
  const ha = TS.slice(TS.indexOf('private humanAct('), TS.indexOf('private tapAction('));
  assert.match(ha, /lesson\.allows\(intent/);
});

test('picker: coach box moves to the bottom while the picker shows, panel stays above it', () => {
  assert.match(TS, /vm\.coachY = vm\.showSiegePick \? COACH_Y_BOTTOM/);
  assert.match(PICKER, /<Grid Margin="24,300,0,0" Width="1032" Height="\{Binding pickH\}"/);
  assert.match(TS, /const COACH_Y_BOTTOM = 1950;/);
  assert.ok(300 + 1528 <= 1950, 'tallest picker clears the bottom coach box');
});

test('XAML: no Foreground or BorderBrush is bound to the view model (only Background color strings are proven)', () => {
  assert.doesNotMatch(XAML, /\bForeground\s*=\s*"\{(?:Binding|TemplateBinding|DynamicResource|StaticResource)/);
  assert.doesNotMatch(XAML, /\bBorderBrush\s*=\s*"\{(?:Binding|TemplateBinding|DynamicResource)/);
  assert.doesNotMatch(PICKER, /<Setter\b[^>]*Property="(?:Foreground|BorderBrush)"[^>]*\{Binding/);
});

test('XAML: still exactly 182 Opacity=, 7 <Trigger, 2 <b:EventTrigger (runtime-safe feature budget)', () => {
  assert.equal([...XAML.matchAll(/Opacity=/g)].length, 182);
  assert.equal([...XAML.matchAll(/<Trigger/g)].length, 7);
  assert.equal([...XAML.matchAll(/<b:EventTrigger /g)].length, 2);
});
