import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

// 2026-12-06 owner request: "during the bribe phase show the initial of the leading briber with their color". Owned chambers also carry the
// seat color as a liquid (Oc, alpha E6) and a floor tint (Ot, alpha 33). frameBits is lifted from the real DcHud.ts text, as frameGroups-verify does.
const SRC = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8');
const XAML = fs.readFileSync(new URL('../UI/DcHud.xaml', import.meta.url), 'utf8');
const fn = (name) => {
  const m = new RegExp(`(?:export )?function ${name}\\(`).exec(SRC);
  assert.ok(m, name);
  return SRC.slice(m.index, SRC.indexOf('\n}\n', m.index) + 3).replace(/^export /, '');
};
const line = (prefix) => {
  const i = SRC.indexOf(prefix);
  assert.ok(i >= 0, prefix);
  return SRC.slice(i, SRC.indexOf('\n', i));
};
const iface = SRC.slice(SRC.indexOf('interface FrameBits'), SRC.indexOf('\n}\n', SRC.indexOf('interface FrameBits')) + 3);
const ts = [line('const SLOT_ROWS'), line('const FRAME_COLORS'), line('const FRAME_BID_ALPHA'), line('const OWNER_LIQUID_ALPHA'), line('const OWNER_TINT_ALPHA'), iface,
  ...['boardRows', 'slotToSpace', 'slotCell', 'colorIndex', 'outlineIndex', 'frameGroupKey', 'slotNeighbor', 'frameBits'].map(fn)].join('\n');
const { frameBits, FRAME_COLORS } = new Function('GAME_DATA',
  `${stripTypeScriptTypes(ts)}\nreturn {frameBits, FRAME_COLORS};`)(GAME_DATA);

const NAMES = ['Ann', 'Bob', 'Cy', 'Dee'];
const TRANSPARENT = '#00000000';
const c = GAME_DATA.playerColors;
const seatColor = (color) => FRAME_COLORS[c.indexOf(color)];

test('stamp is liquid-2', () => {
  assert.ok(SRC.includes("BUILD_STAMP = '2026-12-06-liquid-2'"));
});

test('hand-built: owned -> Oc E6 / Ot 33 of the owner color, tab full alpha; bid -> transparent liquid, tab, #99 frame, lone bid has its own caps', () => {
  const seats = [{ seat: 0, name: 'Ann' }, { seat: 1, name: '  bob' }, { seat: 2, name: 'Cy' }];
  const spaces = Array.from({ length: 20 }, () => ({ ownerColor: null, ownerName: null, bribe: null }));
  for (const i of [3, 5]) { spaces[i].ownerColor = c[0]; spaces[i].ownerName = 'Ann'; }
  spaces[4].bribe = { color: c[1], amount: 3, seat: 1 };
  const v = { seats, spaces };
  const f = (i) => frameBits(v, 20, i);
  const a = seatColor(c[0]), b = seatColor(c[1]);
  for (const i of [3, 5]) {
    assert.equal(f(i).liquid, '#E6' + a.slice(1));
    assert.equal(f(i).tint, '#33' + a.slice(1));
    assert.equal(f(i).tabColor, a);
    assert.equal(f(i).color, a);
  }
  assert.equal(f(3).liquid, f(5).liquid);
  assert.equal(f(3).tint, f(5).tint);
  // bid-only (2026-12-06 liquid-2: a bid never merges with owned neighbours, only with same-leader bids): tab with bidder initial, full-alpha tab color, #99 frame, own caps, transparent liquid/tint
  const bid = f(4);
  assert.equal(bid.tab, true);
  assert.equal(bid.letter, 'B');
  assert.equal(bid.tabColor, b);
  assert.equal(bid.tabColor.length, 7);
  assert.equal(bid.color, '#99' + b.slice(1));
  assert.ok(bid.top && bid.bottom);
  assert.equal(bid.liquid, TRANSPARENT);
  assert.equal(bid.tint, TRANSPARENT);
  // unowned, no bid
  const none = f(8);
  assert.deepEqual([none.show, none.tab, none.liquid, none.tint, none.tabColor], [false, false, TRANSPARENT, TRANSPARENT, TRANSPARENT]);
  // bid whose bidder is not in seats: no letter, no tab
  const v2 = { seats: [], spaces: spaces.map((s, i) => (i === 4 ? { ...s, bribe: { color: c[1], amount: 3, seat: 9 } } : s)) };
  assert.equal(frameBits(v2, 20, 4).tab, false);
  assert.equal(frameBits(v2, 20, 4).letter, '');
  // owned run of 3: tab only on the top card, liquid on all
  const w = { seats, spaces: Array.from({ length: 20 }, (_, i) => ({ ownerColor: i >= 2 && i <= 4 ? c[2] : null, ownerName: i >= 2 && i <= 4 ? 'Cy' : null, bribe: null })) };
  const tabs = [2, 3, 4].filter((i) => frameBits(w, 20, i).tab);
  assert.deepEqual(tabs, [4]); // slot 4 is the highest on screen in the left column
  for (const i of [2, 3, 4]) assert.equal(frameBits(w, 20, i).liquid, '#E6' + seatColor(c[2]).slice(1));
});

test('real games: Oc/Ot per owner, transparent for unowned and bids, bid tab visible with bidder initial', () => {
  const tally = { owned: 0, bid: 0, none: 0, sameStr: 0 };
  for (const n of [3, 4]) for (const seed of [1, 2, 3, 4, 5, 6]) {
    let s = createGame({ seed, players: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: NAMES[i], isAi: true, persona: 'balanced' })) });
    const rngs = s.players.map((p) => createBotRng(seed, p.seat));
    for (let k = 0; k < 20000 && s.step !== 'over'; k++) {
      const r = applyIntent(s, s.turn, chooseIntent(s, s.turn, 'balanced', rngs[s.turn]));
      assert.ok(r.ok);
      s = r.state;
      const view = buildMatchView(s);
      const byOwner = new Map();
      view.spaces.forEach((sp, i) => {
        const fb = frameBits(view, 20, i);
        if (sp.ownerColor !== null) {
          const col = seatColor(sp.ownerColor);
          assert.equal(fb.liquid, '#E6' + col.slice(1));
          assert.equal(fb.tint, '#33' + col.slice(1));
          assert.equal(fb.tabColor, col);
          const prev = byOwner.get(sp.ownerColor);
          if (prev !== undefined) { assert.equal(prev.liquid, fb.liquid); assert.equal(prev.tint, fb.tint); tally.sameStr++; }
          byOwner.set(sp.ownerColor, fb);
          tally.owned++;
        } else if (sp.bribe !== null) {
          const bidder = view.seats.find((x) => x.seat === sp.bribe.seat);
          const col = seatColor(sp.bribe.color);
          assert.equal(fb.liquid, TRANSPARENT);
          assert.equal(fb.tint, TRANSPARENT);
          // 2026-12-06 (liquid-2): owner request "during the bribe phase show the initial only on the set, the same way as when bribes are settled" ->
          // adjacent same-leader bids in one column now merge; only the top card of the run carries the tab, caps only at the run's ends.
          const up = i < 10 ? (i < 9 ? i + 1 : -1) : (i > 10 ? i - 1 : -1);
          const down = i < 10 ? (i > 0 ? i - 1 : -1) : (i < 19 ? i + 1 : -1);
          const same = (j) => j >= 0 && view.spaces[j].ownerColor === null && view.spaces[j].bribe !== null && view.spaces[j].bribe.color === sp.bribe.color;
          assert.equal(fb.tab, !same(up));
          assert.equal(fb.top, !same(up));
          assert.equal(fb.bottom, !same(down));
          if (fb.tab) assert.equal(fb.letter, bidder.name.trim().charAt(0).toUpperCase());
          assert.equal(fb.tabColor, col);
          assert.equal(fb.color, '#99' + col.slice(1));
          tally.bid++;
        } else {
          assert.deepEqual([fb.show, fb.tab, fb.liquid, fb.tint], [false, false, TRANSPARENT, TRANSPARENT]);
          tally.none++;
        }
      });
    }
  }
  console.log('liquid oracle', JSON.stringify(tally));
  assert.ok(tally.owned > 0 && tally.bid > 0 && tally.none > 0 && tally.sameStr > 0);
});

test('XAML: 20 Oc Borders (40x90, margin 6,6 / 400,6) before the scrim, 20 Ot Borders right after it, tab Borders bind Fx; Oc/Ot/Fx fields exist', () => {
  assert.equal(XAML.split('Binding s').filter((x) => /^\d+Oc\}/.test(x)).length, 20);
  assert.equal(XAML.split('Binding s').filter((x) => /^\d+Ot\}/.test(x)).length, 20);
  for (let n = 0; n < 20; n++) {
    const margin = n < 10 ? '6,6,0,0' : '400,6,0,0';
    const oc = `<Border Margin="${margin}" Width="40" Height="90" HorizontalAlignment="Left" VerticalAlignment="Top" Background="{Binding s${n}Oc}"`;
    const ot = `<Border Background="{Binding s${n}Ot}" CornerRadius="8"/>`;
    assert.equal(XAML.split(oc).length - 1, 1, `s${n}Oc border`);
    assert.equal(XAML.split(ot).length - 1, 1, `s${n}Ot border`);
    const iOc = XAML.indexOf(oc), iOt = XAML.indexOf(ot);
    const scrim = XAML.indexOf('<Border Background="#99101018" CornerRadius="8"/>', iOc);
    assert.ok(scrim > iOc, `s${n} Oc before scrim`);
    // the scrim belongs to the same card: nothing but the scrim Grid opener sits between Oc and scrim
    assert.ok(!XAML.slice(iOc, scrim).includes(`Binding s${n + 1}`) && XAML.slice(iOc, scrim).includes('<Grid '), `s${n} scrim same card`);
    const afterScrim = scrim + '<Border Background="#99101018" CornerRadius="8"/>'.length;
    assert.equal(XAML.slice(afterScrim).replace(/^\s+/, '').indexOf(ot), 0, `s${n} Ot directly after scrim`);
    assert.ok(iOt > scrim);
    // name / toll / pill come after Ot
    assert.ok(XAML.indexOf(`Binding s${n}Name}`) > iOt, `s${n} name after Ot`);
    // tab Border binds Fx, not Fc
    assert.ok(XAML.includes(`<Border Background="{Binding s${n}Fx}" BorderBrush="#FF101018" BorderThickness="3"/>`), `s${n}Fx tab`);
    assert.ok(!XAML.includes(`<Border Background="{Binding s${n}Fc}" BorderBrush="#FF101018"`), `s${n} tab no longer Fc`);
    for (const f of ['Fx', 'Oc', 'Ot']) assert.match(SRC, new RegExp(`public s${n}${f}: string = '#00000000';`));
    for (const [f, v] of [['Fx', 'tabColor'], ['Oc', 'liquid'], ['Ot', 'tint']]) assert.ok(SRC.includes(`vm.s${n}${f} = fb.${v};`), `s${n}${f} pushed`);
  }
});

// 2026-12-06 (liquid-2), owner request: "during the bribe phase show the initial only on the set, the same way as when bribes are settled".
test('bids merge by leader: same-leader adjacent bids share one frame and one tab; other cases stay separate', () => {
  const seats = [{ seat: 0, name: 'Ann' }, { seat: 1, name: 'Bob' }, { seat: 2, name: 'Cy' }];
  const mk = (own, bids) => ({ seats, spaces: Array.from({ length: 20 }, (_, i) => ({
    ownerColor: own[i] !== undefined ? c[own[i]] : null, ownerName: own[i] !== undefined ? NAMES[own[i]] : null,
    bribe: bids[i] !== undefined ? { color: c[bids[i]], amount: 2, seat: bids[i] } : null })) });
  // slots 3,4,5 left column; 5 is highest on screen. Same leader on all three: one frame, tab only on slot 5, caps at 5 (top) and 3 (bottom).
  let v = mk({}, { 3: 1, 4: 1, 5: 1 });
  const f = (i) => frameBits(v, 20, i);
  assert.deepEqual([3, 4, 5].filter((i) => f(i).tab), [5]);
  assert.deepEqual([3, 4, 5].filter((i) => f(i).top), [5]);
  assert.deepEqual([3, 4, 5].filter((i) => f(i).bottom), [3]);
  assert.equal(f(5).letter, 'B');
  assert.equal(f(5).tabColor, seatColor(c[1]));
  for (const i of [3, 4, 5]) { assert.equal(f(i).color, '#99' + seatColor(c[1]).slice(1)); assert.equal(f(i).liquid, TRANSPARENT); }
  // different leaders: no merge, each its own tab and caps
  v = mk({}, { 4: 1, 5: 2 });
  for (const i of [4, 5]) assert.ok(f(i).tab && f(i).top && f(i).bottom, `slot ${i} alone`);
  assert.equal(f(5).letter, 'C');
  // bid next to an owned chamber of the same player: no merge
  v = mk({ 5: 1 }, { 4: 1 });
  assert.ok(f(4).tab && f(4).top && f(4).bottom && f(5).tab && f(5).top && f(5).bottom);
  assert.equal(f(4).color, '#99' + seatColor(c[1]).slice(1));
  assert.equal(f(5).color, seatColor(c[1]));
  // across columns (slots 9 and 10 are both the top row): no merge
  v = mk({}, { 9: 1, 10: 1 });
  for (const i of [9, 10]) assert.ok(f(i).tab && f(i).top && f(i).bottom, `slot ${i} alone`);
  // right column merges too: 11 is below 10; 10 is the top
  v = mk({}, { 10: 2, 11: 2 });
  assert.ok(f(10).tab && f(10).top && !f(10).bottom && !f(11).tab && !f(11).top && f(11).bottom);
});

test('XAML liquid-2: 20 icon overlay Grids after the last frame Grid, no ogre/castle Image inside a card, pawn margins keep clear of the icon slot', () => {
  const lastFrame = XAML.lastIndexOf('Binding s19Fr,');
  const overlayStart = XAML.indexOf('Ogre and castle icons', lastFrame);
  assert.ok(lastFrame > 0 && overlayStart > lastFrame, 'overlay section follows the s19 frame Grid');
  const tail = XAML.slice(overlayStart);
  const grids = [...tail.matchAll(/<Grid Margin="(\d+),(\d+),0,0" Width="446" Height="114"[^>]*Binding s(\d+)Show,[\s\S]*?<\/Grid>/g)];
  assert.equal(grids.length, 20);
  const cards = new Map([...XAML.matchAll(/<Grid Margin="(\d+),(\d+),0,0" Width="446" Height="102"[^>]*Binding s(\d+)Show,/g)].map((m) => [+m[3], { x: +m[1], y: +m[2] }]));
  assert.equal(cards.size, 20);
  const seen = new Set();
  for (const g of grids) {
    const n = +g[3]; seen.add(n);
    assert.equal(+g[1], cards.get(n).x, `s${n} overlay x`);
    assert.equal(+g[2], cards.get(n).y - 6, `s${n} overlay y`);
    const left = n < 10;
    const edge = left ? 'Right' : 'Left';
    assert.match(g[0], new RegExp(`Margin="${left ? '0,0,12,0' : '12,0,0,0'}" Width="92" Height="114" HorizontalAlignment="${edge}"[^>]*Binding ogreImage[^>]*Stretch="Uniform"[^>]*Binding s${n}Ogre,`), `s${n} ogre`);
    assert.match(g[0], new RegExp(`Margin="${left ? '0,0,18,0' : '18,0,0,0'}" Width="81" Height="114" HorizontalAlignment="${edge}"[^>]*Binding castleImage[^>]*Stretch="Uniform"[^>]*Binding s${n}Castle,`), `s${n} castle`);
  }
  assert.equal(seen.size, 20);
  // nothing ogre/castle left before the overlay section
  assert.ok(!/Binding (ogreImage|castleImage)/.test(XAML.slice(0, overlayStart)), 'no ogre/castle Image inside a card Grid');
  assert.equal((XAML.match(/Binding ogreImage/g) ?? []).length, 20);
  assert.equal((XAML.match(/Binding castleImage/g) ?? []).length, 20);
  // pawns: 4 x (56 - 26 overlap) + 26 = 146 wide; right-aligned at 110 from the right on left cards (x 190-336), left-aligned at 110 on right cards (x 110-256)
  for (let n = 0; n < 20; n++) {
    const a = XAML.indexOf(`Binding s${n}P0,`);
    const st = XAML.lastIndexOf('<StackPanel Orientation="Horizontal"', a);
    const tag = XAML.slice(st, XAML.indexOf('>', st));
    assert.match(tag, n < 10 ? /Margin="0,0,110,4" HorizontalAlignment="Right"/ : /Margin="110,0,0,4" HorizontalAlignment="Left"/, `s${n} pawn margin`);
  }
  // geometry: left pawns end at 446-110=336 (ogre starts 446-12-92=342), right pawns start at 110 (ogre ends 12+92=104)
  assert.ok(446 - 110 <= 446 - 12 - 92 && 110 >= 12 + 92);
  assert.ok(446 - 110 - 146 === 190 && 110 + 146 === 256);
});

test('DcHud.ts liquid-2: frameGroupKey keys owned by o+idx and bids by b+leader idx', () => {
  assert.match(SRC, /sp\.ownerColor !== null\) return 'o' \+ colorIndex\(sp\.ownerColor\)/);
  assert.match(SRC, /sp\.bribe !== null\) return 'b' \+ colorIndex\(sp\.bribe\.color\)/);
});
