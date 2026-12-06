import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { LESSON_TEXT } from '../scripts/core/runData.ts';
import { buildMatchView, chamberNameAt } from '../scripts/core/matchView.ts';
import { createMatch, whoActs, applyHuman, stepAi, drainEvents } from '../scripts/core/matchController.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

// DcHud.ts imports the Horizon SDK and cannot load in node, so its pieces are read from the real source text: cardBits (and its helpers) are
// extracted, type-stripped and executed; the move-log line is extracted and executed; the XAML is parsed as text.
const rd = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const HUD = rd('../scripts/DcHud.ts');
const XAML = rd('../UI/DcHud.xaml');

function extractFn(name) {
  const i = HUD.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `function ${name} not found`);
  const j = HUD.indexOf('\n}\n', i);
  return HUD.slice(i, j + 3);
}
const cardBits = new Function('GAME_DATA', `${['plain', 'colorIndex', 'stripeKey', 'cardBits'].map((f) => stripTypeScriptTypes(extractFn(f))).join('\n')}\nreturn cardBits;`)(GAME_DATA);

/** Real matches: every seat (human included) driven by the bot; yields the match after every 5th step plus the end, collecting move events. */
function* realMatches() {
  for (const seed of [1, 2, 3, 4, 5, 6]) for (const n of [2, 3, 4]) {
    const m = createMatch({ seed, players: n, humanIndex: seed % n });
    const hrng = createBotRng(seed, m.humanSeat);
    const moves = [];
    let k = 0;
    yield { m, moves, seed, n };
    while (whoActs(m) !== null && k < 20000) {
      const a = whoActs(m);
      const evs = a.human ? (() => { const r = applyHuman(m, chooseIntent(m.game, a.seat, 'balanced', hrng)); assert.ok(r.ok, r.reason); return r.events; })() : stepAi(m);
      drainEvents(m);
      for (const e of evs) if (e.event.type === 'moved') moves.push(e);
      if (++k % 5 === 0) yield { m, moves, seed, n };
    }
    yield { m, moves, seed, n };
  }
}

test('lesson prompts: every LESSON_TEXT string is at most 56 characters', () => {
  assert.ok(Object.keys(LESSON_TEXT).length >= 9);
  for (const [id, t] of Object.entries(LESSON_TEXT)) assert.ok(t.length <= 56, `${id} is ${t.length} chars: ${t}`);
  assert.equal(LESSON_TEXT.skip, "Pass: save your coins. Run out and you're knocked out");
});

test('no player-visible string says "space"/"spaces" as prose (scan of 5 TS files + UI/*.xaml Text="")', () => {
  // Filter: TS lines that are blank, comment-only (//, /*, *), or console.* are skipped; trailing // comments are cut. In the rest every '..', "..", `..`
  // literal is scanned, but only ones containing whitespace (prose; lone words like 'spaces' are keys/identifiers) and with {space} placeholders removed.
  // XAML: every Text="..." attribute value (skipping {Binding} values).
  const hits = [];
  for (const f of ['DcHud.ts', 'DcMenu.ts', 'core/runData.ts', 'core/gameData.ts', 'core/matchView.ts']) {
    let inBlock = false;
    rd(`../scripts/${f}`).split(/\r?\n/).forEach((raw, i) => {
      let line = raw.trim();
      if (inBlock) { if (line.includes('*/')) inBlock = false; return; }
      if (line.startsWith('/*')) { if (!line.includes('*/')) inBlock = true; return; }
      if (line === '' || line.startsWith('//') || line.startsWith('*') || /console\./.test(line)) return;
      line = line.replace(/\s\/\/.*$/, '');
      for (const m of line.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)) {
        const s = (m[1] ?? m[2] ?? m[3]).replace(/\{space\}/g, '').replace(/\$\{[^}]*\}/g, '');
        if (/\s/.test(s) && /\bspaces?\b/i.test(s)) hits.push(`${f}:${i + 1}: ${s}`);
      }
    });
  }
  const dir = new URL('../UI/', import.meta.url);
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.xaml'))) {
    fs.readFileSync(new URL(f, dir), 'utf8').split(/\r?\n/).forEach((line, i) => {
      for (const m of line.matchAll(/\bText="([^"]*)"/g)) if (!m[1].startsWith('{') && /\bspaces?\b/i.test(m[1].replace(/\{space\}/g, ''))) hits.push(`${f}:${i + 1}: ${m[1]}`);
    });
  }
  assert.deepEqual(hits, [], `player text still says space:\n${hits.join('\n')}`);
});

test('chamberNameAt equals view.spaces[i].name on real matches and "chamber N" off the board; the move log line names the destination', () => {
  const line = /case 'moved':\s*\n\s*return (`[^`]*`);/.exec(HUD);
  assert.ok(line, 'moved case not found in DcHud.ts');
  assert.ok(line[1].includes('chamberNameAt('), 'move log must use chamberNameAt');
  assert.ok(!/\bspace\b/i.test(line[1].replace(/chamberNameAt/g, '')), 'move log still says space');
  const plain = (s) => s.replace(/−/g, '-').replace(/’/g, "'");
  let checked = 0, logged = 0;
  for (const { m, moves } of realMatches()) {
    const view = buildMatchView(m.game, m.humanSeat);
    assert.equal(view.spaces.length, m.game.spaces.length);
    for (let i = 0; i < m.game.spaces.length; i++) { assert.equal(chamberNameAt(m.game, i), view.spaces[i].name); checked++; }
    for (const idx of [-1, m.game.spaces.length, 99]) assert.equal(chamberNameAt(m.game, idx), `chamber ${idx}`);
    for (const mv of moves.splice(0)) {
      const e = mv.event;
      const n = (seat) => (seat === null ? 'nobody' : (m.game.players[seat]?.name ?? '?'));
      const text = new Function('n', 'e', 'match', 'chamberNameAt', 'plain', `return ${line[1]};`)(n, e, m, chamberNameAt, plain);
      const dest = text.slice(text.indexOf(' moved to ') + ' moved to '.length);
      assert.ok(dest.length > 0 && !/^\d+$/.test(dest), `destination is digits only: ${text}`);
      assert.equal(dest, plain(chamberNameAt(m.game, e.to)));
      assert.ok(!/\bspace\b/i.test(text));
      logged++;
    }
  }
  assert.ok(checked > 500 && logged > 100, `checked ${checked}, logged ${logged}`);
});

test('XAML: 20 nameplates 270 x 94 at the stated x ranges, 20 stripe bindings, name FontSize 28, clear of the vat zone', () => {
  const plates = [];
  for (let s = 0; s < 20; s++) {
    const a = XAML.indexOf(`<!-- Space ${s} -->`);
    assert.ok(a >= 0, `Space ${s} block`);
    const b = XAML.indexOf('<!-- Space ', a + 5);
    const blk = XAML.slice(a, b < 0 ? undefined : b);
    const card = /<Grid Margin="([^"]*)" Width="(\d+)" Height="(\d+)"[^>]*>\s*<Image Source="\{Binding s\d+Card\}"/.exec(blk);
    assert.ok(card && Number(card[2]) === 446, `card ${s}`);
    const pm = new RegExp(`<Grid Margin="([^"]*)" Width="270" Height="94" HorizontalAlignment="(Left|Right)"[^>]*>\\s*<Border Background="#D0101018"`).exec(blk);
    assert.ok(pm, `plate 270x94 on card ${s}`);
    const m = pm[1].split(',').map(Number);
    const left = s < 10;
    assert.equal(pm[2], left ? 'Left' : 'Right', `card ${s} alignment`);
    const x0 = left ? m[0] : 446 - m[2] - 270;
    assert.deepEqual([x0, x0 + 270], left ? [54, 324] : [122, 392], `card ${s} plate x range`);
    assert.ok(left ? x0 >= 50 : x0 + 270 <= 396, `card ${s} plate covers the vat zone`);
    assert.equal(blk.match(new RegExp(`Background="\\{Binding s${s}StripeColor\\}"`, 'g'))?.length, 1, `s${s}StripeColor binding`);
    assert.ok(new RegExp(`<Border Width="10" HorizontalAlignment="${left ? 'Left' : 'Right'}" Background="\\{Binding s${s}StripeColor\\}"`).test(blk), `stripe 10 wide ${s}`);
    assert.ok(new RegExp(`Text="\\{Binding s${s}Name\\}" FontSize="28"`).test(blk), `name font ${s}`);
    assert.ok(left ? !/TextAlignment="Right"[^>]*Text="\{Binding s\d+Name/.test(blk) && !/Text="\{Binding s\d+Name\}"[^>]*TextAlignment="Right"/.test(blk) : new RegExp(`Text="\\{Binding s${s}Name\\}"[^>]*TextAlignment="Right"`).test(blk), `text alignment ${s}`);
    assert.ok(new RegExp(`Text="\\{Binding s${s}Name\\}"[^>]*TextTrimming="CharacterEllipsis"`).test(blk) && !/TextWrapping/.test(blk.slice(blk.indexOf(`s${s}Name`), blk.indexOf(`s${s}Name`) + 200)), `name is one line ${s}`);
    plates.push(x0);
  }
  assert.equal(plates.length, 20);
  assert.equal((XAML.match(/\{Binding s\d+StripeColor\}/g) ?? []).length, 20);
  assert.equal((XAML.match(/Width="270" Height="94"/g) ?? []).length, 20);
});

test('stripe color and tag: set color for set chambers, transparent for side spaces; the tag is never an owner name (real matches)', () => {
  // pushView line is read from source: all 20 slots assign sN StripeColor from sp.setColor with a transparent fallback.
  // slot 0 keeps its earlier probe form (PROBE_STRIPE_S0 must stay true), which is the same expression.
  assert.ok(HUD.includes('export const PROBE_STRIPE_S0 = true;') && HUD.includes("const stripeHex = PROBE_STRIPE_S0 && sp.setColor ? sp.setColor : '#00000000';"));
  for (let s = 1; s < 20; s++) assert.ok(HUD.includes(`vm.s${s}StripeColor = sp.setColor ? sp.setColor : '#00000000';`), `slot ${s}`);
  for (let s = 0; s < 20; s++) assert.ok(HUD.includes(`public s${s}StripeColor: string = '#00000000';`), `default ${s}`);
  assert.ok(HUD.includes('vm.s1L2 = k.tag;') && HUD.includes('vm.s1TagShow = k.tag !== \'\';'));
  const stripeOf = (sp) => (sp.setColor ? sp.setColor : '#00000000');
  let sets = 0, sides = 0, owned = 0, bids = 0;
  for (const { m } of realMatches()) {
    const view = buildMatchView(m.game, m.humanSeat);
    const names = new Set(m.game.players.map((p) => p.name));
    view.spaces.forEach((sp, i) => {
      const gs = m.game.spaces[i];
      if (gs.t === 'prop') { assert.equal(stripeOf(sp), GAME_DATA.sets[gs.g].color, `space ${i}`); sets++; }
      else { assert.equal(stripeOf(sp), '#00000000', `side space ${i} (${gs.t})`); sides++; }
      const k = cardBits(view, sp);
      assert.ok(!names.has(k.tag), `owner name shown as tag on ${i}: ${k.tag}`);
      assert.ok(k.tag === '' || /^Bid \d+$/.test(k.tag), `tag "${k.tag}"`);
      if (sp.ownerName !== null) { assert.equal(k.tag, ''); owned++; }
      if (k.tag !== '') bids++;
    });
  }
  assert.ok(sets > 100 && sides > 50 && owned > 20 && bids > 0, `coverage sets=${sets} sides=${sides} owned=${owned} bids=${bids}`);
});
