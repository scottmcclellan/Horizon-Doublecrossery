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
const rd = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8').split('\r\n').join('\n');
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

test('lesson prompts: every LESSON_TEXT string is at most 90 characters, one line', () => {
  assert.ok(Object.keys(LESSON_TEXT).length >= 9);
  for (const [id, t] of Object.entries(LESSON_TEXT)) assert.ok(t.length <= 90 && !/[\r\n]/.test(t), `${id} is ${t.length} chars: ${t}`);
  assert.equal(LESSON_TEXT.skip, undefined, 'the skip beat is gone');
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

// 2026-12-06 (slab-4): owner saw a bright strip (the vat's inner wall) between the liquid and the overlay on device; the overlay now starts at the vat wall: scrim + Ot wrapper widened 392 -> 402 (left x 44..446, right 0..402), text kept in place by inner margins +10.
test('XAML: 20 scrims 402 x 94 at y 4 (left cards x 44..446, right cards 0..402), vat wall covered, no stripes, scrim first in document order, name FontSize 28', () => {
  for (let s = 0; s < 20; s++) {
    const a = XAML.indexOf(`<!-- Space ${s} -->`);
    assert.ok(a >= 0, `Space ${s} block`);
    const b = XAML.indexOf('<!-- Space ', a + 5);
    const blk = XAML.slice(a, b < 0 ? undefined : b);
    const card = /<Grid Margin="([^"]*)" Width="(\d+)" Height="(\d+)"[^>]*>\s*<Image Width="402" HorizontalAlignment="(?:Right|Left)" Source="\{Binding s\d+Card\}"/.exec(blk);
    assert.ok(card && Number(card[2]) === 446, `card ${s}`);
    const left = s < 10;
    const pm = /<Grid Margin="(\d+),(\d+),0,0" Width="402" Height="94" HorizontalAlignment="Left" VerticalAlignment="Top"[^>]*>\s*<Border Background="#99101018"/.exec(blk);
    assert.ok(pm, `scrim 402x94 #99101018 on card ${s}`);
    const x0 = Number(pm[1]);
    assert.equal(Number(pm[2]), 4, `card ${s} scrim y`);
    assert.deepEqual([x0, x0 + 402], left ? [44, 446] : [0, 402], `card ${s} scrim x range`);
    // vat zone: the outer 44 units stay uncovered (left cards: 0..44, right cards: 402..446)
    assert.ok(left ? x0 >= 44 : x0 + 402 <= 402, `card ${s} scrim leaves the vat zone uncovered`);
    // on-screen name/pill x unchanged: left = wrapper margin + inner left margin = 74; right = wrapper width - inner right margin = 372
    const nm = new RegExp(`<TextBlock Margin="(\\d+),8,(\\d+),0"[^>]*Text="\\{Binding s${s}Name\\}"`).exec(blk);
    const pill = /<StackPanel Orientation="Horizontal" Margin="(\d+),48,(\d+),0"/.exec(blk.slice(blk.indexOf(`s${s}Name}`)));
    assert.ok(nm && pill, `card ${s} name and pill margins`);
    if (left) { assert.equal(x0 + Number(nm[1]), 74, `card ${s} name x`); assert.equal(x0 + Number(pill[1]), 74, `card ${s} pill x`); }
    else { assert.equal(402 - Number(nm[2]), 372, `card ${s} name right edge`); assert.equal(402 - Number(pill[2]), 372, `card ${s} pill right edge`); }
    assert.ok(!/Binding s\d+StripeColor/.test(blk) && !/Width="10" HorizontalAlignment="(Left|Right)" Background="\{Binding/.test(blk), `card ${s} has no stripe`);
    assert.ok(new RegExp(`Text="\{Binding s${s}Name\}" Opacity="\{Binding tileNameOpacity\}" FontSize="28"`).test(blk), `name font ${s} (main 2026-12-18 added Opacity=tileNameOpacity between Text and FontSize)`);
    assert.ok(left ? !/TextAlignment="Right"[^>]*Text="\{Binding s\d+Name/.test(blk) && !/Text="\{Binding s\d+Name\}"[^>]*TextAlignment="Right"/.test(blk) : new RegExp(`Text="\{Binding s${s}Name\}"[^>]*TextAlignment="Right"`).test(blk), `text alignment ${s}`);
    assert.ok(new RegExp(`Text="\{Binding s${s}Name\}"[^>]*TextTrimming="CharacterEllipsis"`).test(blk) && !/TextWrapping/.test(blk.slice(blk.indexOf(`s${s}Name`), blk.indexOf(`s${s}Name`) + 200)), `name is one line ${s}`);
    // document order inside the card Grid: scrim before name, toll (Good/Bad), Bid pill, pawns; owner frame Grid follows the card Grid.
    // 2026-12-06 (liquid-2), owner request "pawns should not occupy the same space as the ogre; ogre and castle slightly taller than a tile":
    // ogre and castle Images moved out of the card into 20 overlay Grids after the last frame Grid (see liquid-verify), so they are no longer in this block.
    const pos = (needle) => { const k = blk.indexOf(needle); assert.ok(k >= 0, `card ${s}: ${needle} missing`); return k; };
    const scrim = blk.indexOf(pm[0]);
    for (const needle of [`{Binding s${s}Name}`, `{Binding s${s}Good`, `{Binding s${s}TagShow`, `{Binding s${s}P0`]) assert.ok(scrim < pos(needle), `card ${s}: scrim must precede ${needle}`);
    const frame = pos(`Visibility="{Binding s${s}Fr,`);
    assert.ok(frame > pos(`{Binding s${s}P3`) && !blk.slice(0, blk.indexOf('Ogre and castle icons') < 0 ? undefined : blk.indexOf('Ogre and castle icons')).includes(`{Binding s${s}Ogre`), `card ${s}: owner frame Grid follows the card Grid`);
    assert.ok(/<Grid Margin="\d+,\d+,0,0" Width="470" Height="116"/.test(blk.slice(blk.lastIndexOf('<Grid ', frame))), `card ${s}: frame Grid 470x116`);
  }
  assert.equal((XAML.match(/Width="402" Height="94"/g) ?? []).length, 20);
  assert.equal((XAML.match(/Width="270" Height="94"/g) ?? []).length, 0);
  assert.equal((XAML.match(/StripeColor/g) ?? []).length, 0, 'no StripeColor anywhere in XAML');
});

test('DcHud.ts: no StripeColor bindings, fields or assignments remain; tag assignment kept; stamp plate-2', () => {
  assert.ok(!/StripeColor|stripeHex/.test(HUD), 'StripeColor/stripeHex still in DcHud.ts');
  // 2026-12-07: stamp moved to intro-2 (intro-1 with) the board intro (the source spells it without a space before the =).
  // Stamp format only (2026-12-07): a specific stamp would need a test edit on every tuning push.
  assert.ok(/BUILD_STAMP\s*=\s*'\d{4}-\d{2}-\d{2}-[a-z]+-\d+'/.test(HUD));
  assert.ok(HUD.includes('vm.s1L2 = k.tag;') && HUD.includes('vm.s1TagShow = k.tag !== \'\';'));
});

test('tag: never an owner name; empty for owned chambers; "Bid N" otherwise (real matches)', () => {
  let owned = 0, bids = 0, sets = 0, sides = 0;
  for (const { m } of realMatches()) {
    const view = buildMatchView(m.game, m.humanSeat);
    const names = new Set(m.game.players.map((p) => p.name));
    view.spaces.forEach((sp, i) => {
      if (m.game.spaces[i].t === 'prop') sets++; else sides++;
      const k = cardBits(view, sp);
      assert.ok(!names.has(k.tag), `owner name shown as tag on ${i}: ${k.tag}`);
      assert.ok(k.tag === '' || /^Bid \d+$/.test(k.tag), `tag "${k.tag}"`);
      if (sp.ownerName !== null) { assert.equal(k.tag, ''); owned++; }
      if (k.tag !== '') bids++;
    });
  }
  assert.ok(sets > 100 && sides > 50 && owned > 20 && bids > 0, `coverage sets=${sets} sides=${sides} owned=${owned} bids=${bids}`);
});

// 2026-12-06 (slab-5): owner saw the current-chamber highlight extend over the liquid past the dark overlay and asked that it end where the overlay ends.
test('XAML: 20 Here highlight Borders start/end where the scrim wrapper does (left cards x 44.., right cards ..402)', () => {
  for (let s = 0; s < 20; s++) {
    const a = XAML.indexOf(`<!-- Space ${s} -->`);
    assert.ok(a >= 0, `Space ${s} block`);
    const b = XAML.indexOf('<!-- Space ', a + 5);
    const blk = XAML.slice(a, b < 0 ? undefined : b);
    const hb = [...blk.matchAll(/<Border Margin="([^"]*)" BorderBrush="#FFFFF2B0" BorderThickness="5" Visibility="\{Binding s(\d+)Here,/g)];
    assert.equal(hb.length, 1, `card ${s}: exactly one Here border`);
    assert.equal(Number(hb[0][2]), s);
    const left = s < 10;
    assert.equal(hb[0][1], left ? '44,3,3,3' : '3,3,44,3', `card ${s} highlight margin`);
    const [ml, , mr] = hb[0][1].split(',').map(Number);
    const pm = /<Grid Margin="(\d+),(\d+),0,0" Width="402" Height="94" HorizontalAlignment="Left" VerticalAlignment="Top"[^>]*>\s*<Border Background="#99101018"/.exec(blk);
    assert.ok(pm, `card ${s} scrim wrapper`);
    const scrimL = Number(pm[1]), scrimR = scrimL + 402;
    // highlight outer edge on the card Grid (width 446) equals the scrim wrapper's outer edge
    if (left) assert.equal(ml, scrimL, `card ${s} highlight left edge == scrim left edge (44)`);
    else assert.equal(446 - mr, scrimR, `card ${s} highlight right edge == scrim right edge (402)`);
  }
  assert.equal((XAML.match(/Margin="44,3,3,3" BorderBrush="#FFFFF2B0"/g) ?? []).length, 10);
  assert.equal((XAML.match(/Margin="3,3,44,3" BorderBrush="#FFFFF2B0"/g) ?? []).length, 10);
  assert.equal((XAML.match(/Margin="3" BorderBrush="#FFFFF2B0"/g) ?? []).length, 0);
});
