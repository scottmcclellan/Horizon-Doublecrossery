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

test('stamp is liquid-1', () => {
  assert.ok(SRC.includes("BUILD_STAMP = '2026-12-06-liquid-1'"));
});

test('hand-built: owned -> Oc E6 / Ot 33 of the owner color, tab full alpha; bid -> transparent liquid, tab, #99 frame, no merge', () => {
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
  // bid-only: tab with bidder initial, full-alpha tab color, #99 frame, own caps (never merged), transparent liquid/tint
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
          assert.equal(fb.tab, true);
          assert.equal(fb.letter, bidder.name.trim().charAt(0).toUpperCase());
          assert.equal(fb.tabColor, col);
          assert.equal(fb.color, '#99' + col.slice(1));
          assert.ok(fb.top && fb.bottom);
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
