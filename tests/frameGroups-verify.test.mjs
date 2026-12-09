import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { buildMatchView } from '../scripts/core/matchView.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

const SRC = fs.readFileSync(new URL('../scripts/DcHud.ts', import.meta.url), 'utf8').split('\r\n').join('\n');
const XAML = fs.readFileSync(new URL('../UI/DcHud.xaml', import.meta.url), 'utf8').split('\r\n').join('\n');

// Lift the real grouping code from DcHud.ts as text, strip types, and evaluate.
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
const ts = [line('const SLOT_ROWS'), line('const FRAME_COLORS'), line('const FRAME_BID_ALPHA'), line('const OWNER_TINT_ALPHA'), iface,
  ...['boardRows', 'slotToSpace', 'slotCell', 'colorIndex', 'outlineIndex', 'frameGroupKey', 'slotNeighbor', 'frameBits'].map(fn)].join('\n');
const { frameBits, slotCell, slotToSpace, slotNeighbor, FRAME_COLORS } = new Function('GAME_DATA',
  `${stripTypeScriptTypes(ts)}\nreturn {frameBits, slotCell, slotToSpace, slotNeighbor, FRAME_COLORS};`)(GAME_DATA);

const NAMES = ['Ann', 'Bob', 'Cy', 'Dee'];
function mk(seed, n) {
  return createGame({ seed, players: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: NAMES[i], isAi: true, persona: 'balanced' })) });
}
// Independent on-screen geometry for a 20-space board: space 0..9 left column (0 bottom row 9, 9 top row 0); 10..19 right column (10 top row 0, 19 bottom row 9).
const colOf = (sp) => (sp < 10 ? 'L' : 'R');
const rowOf = (sp) => (sp < 10 ? 9 - sp : sp - 10);

test('slotCell / slotToSpace on a 20-space board match the on-screen rows', () => {
  for (let sp = 0; sp < 20; sp++) {
    const c = slotCell(sp);
    assert.equal(slotToSpace(20, sp), sp);
    assert.equal(c.left, colOf(sp) === 'L');
    assert.equal(c.row, rowOf(sp));
  }
  assert.equal(slotNeighbor(9, -1), -1); // top of left column
  assert.equal(slotNeighbor(10, -1), -1); // top of right column
  assert.equal(slotNeighbor(0, 1), -1);
  assert.equal(slotNeighbor(19, 1), -1);
  assert.equal(slotNeighbor(0, -1), 1);
  assert.equal(slotNeighbor(10, 1), 11);
});

function checkView(view, players, tally) {
  assert.equal(view.spaces.length, 20);
  const fb = view.spaces.map((_, i) => frameBits(view, 20, i));
  const kind = (sp) => (sp.ownerColor !== null ? 'o' + sp.ownerColor : sp.bribe !== null ? 'b' : '');
  // unframed
  view.spaces.forEach((sp, i) => {
    const k = kind(sp);
    if (k === '') { assert.equal(fb[i].show, false); assert.equal(fb[i].tab, false); tally.none++; }
    else assert.equal(fb[i].show, true);
  });
  // oracle groups: runs of equal owner in one column, ordered top->bottom
  const groups = [];
  for (const col of ['L', 'R']) {
    const idx = view.spaces.map((_, i) => i).filter((i) => colOf(i) === col).sort((a, b) => rowOf(a) - rowOf(b));
    let cur = null;
    for (const i of idx) {
      const sp = view.spaces[i];
      // 2026-12-06 (liquid-2), owner request "during the bribe phase show the initial only on the set, the same way as when bribes are settled":
      // adjacent bids with the same leader color merge like owned runs; a bid never merges with an owned chamber.
      const k = sp.ownerColor !== null ? 'o' + sp.ownerColor : sp.bribe !== null ? 'b' + sp.bribe.color : '';
      if (k !== '' && cur !== null && cur.k === k) cur.members.push(i);
      else { cur = k !== '' ? { k, members: [i] } : null; if (cur) groups.push(cur); }
    }
  }
  for (const g of groups) {
    const m = g.members; // top -> bottom
    for (let j = 1; j < m.length; j++) { assert.equal(colOf(m[j]), colOf(m[0])); assert.equal(rowOf(m[j]), rowOf(m[j - 1]) + 1, 'contiguous'); }
    const tops = m.filter((i) => fb[i].top), bots = m.filter((i) => fb[i].bottom), tabs = m.filter((i) => fb[i].tab);
    assert.deepEqual(tops, [m[0]], `top cap group ${m}`);
    assert.deepEqual(bots, [m[m.length - 1]], `bottom cap group ${m}`);
    if (g.k[0] === 'b') {
      // 2026-12-06: owner request "during the bribe phase show the initial of the leading briber with their color" -> a bid now shows a tab with the bidder's initial.
      const sp = view.spaces[m[0]];
      const bidder = players.find((p) => p.seat === sp.bribe.seat);
      assert.deepEqual(tabs, [m[0]]); assert.equal(fb[m[0]].letter, bidder.name.trim().charAt(0).toUpperCase());
      assert.equal(fb[m[0]].color, '#99' + FRAME_COLORS[GAME_DATA.playerColors.indexOf(sp.bribe.color)].slice(1));
      for (const i of m) assert.equal(fb[i].color, '#99' + FRAME_COLORS[GAME_DATA.playerColors.indexOf(sp.bribe.color)].slice(1));
      tally.bid++; if (m.length > 1) tally.bidMulti++;
    } else {
      assert.deepEqual(tabs, [m[0]], `tab group ${m}`);
      const sp = view.spaces[m[0]];
      const owner = players.find((p) => p.color === sp.ownerColor);
      assert.equal(fb[m[0]].letter, owner.name.charAt(0).toUpperCase());
      for (const i of m) { assert.equal(fb[i].color, FRAME_COLORS[GAME_DATA.playerColors.indexOf(sp.ownerColor)]) }
      tally.groups++; if (m.length > 1) tally.multi++;
    }
    for (const i of m.slice(1)) assert.equal(fb[i].tab, false);
  }
  // groups never span columns: 9|10 and 19|0 with equal owner are separate groups, each capped
  for (const [a, b] of [[9, 10], [19, 0]]) {
    const A = view.spaces[a], B = view.spaces[b];
    if (A.ownerColor !== null && A.ownerColor === B.ownerColor) {
      tally.cross++;
      assert.ok(fb[a].top === (a === 9 ? true : fb[a].top));
      if (a === 9) { assert.ok(fb[9].top && fb[10].top, 'both column tops capped'); assert.ok(fb[9].tab && fb[10].tab); }
      else { assert.ok(fb[19].bottom && fb[0].bottom, 'both column bottoms capped'); }
    }
  }
}

test('frame groups over real games: caps, tabs, columns, bids, unframed', () => {
  const tally = { none: 0, bid: 0, bidMulti: 0, groups: 0, multi: 0, cross: 0 };
  let steps = 0;
  for (const n of [3, 4]) for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    let s = mk(seed, n);
    const rngs = s.players.map((p) => createBotRng(seed, p.seat));
    for (let k = 0; k < 20000 && s.step !== 'over'; k++) {
      const r = applyIntent(s, s.turn, chooseIntent(s, s.turn, 'balanced', rngs[s.turn]));
      assert.ok(r.ok);
      s = r.state;
      checkView(buildMatchView(s), s.players, tally);
      steps++;
    }
  }
  console.log(`frame oracle: steps=${steps}`, JSON.stringify(tally));
  assert.ok(tally.bid > 0 && tally.groups > 0 && tally.multi > 0 && tally.none > 0);
});

test('hand-built views: cross-column and merge rules', () => {
  const c = GAME_DATA.playerColors;
  const mkView = (own) => ({ seats: [{ seat: 0, name: 'Ann' }, { seat: 1, name: 'Bob' }, { seat: 2, name: ' cy ' }], spaces: Array.from({ length: 20 }, (_, i) => ({ ownerColor: own[i] ?? null, ownerName: own[i] ? 'Zed' : null, bribe: null })) });
  const v = mkView({ 9: c[0], 10: c[0], 19: c[0], 0: c[0], 8: c[0] });
  const f = (i) => frameBits(v, 20, i);
  assert.ok(f(9).top && !f(9).bottom && f(9).tab);
  assert.ok(f(8).bottom && !f(8).top && !f(8).tab);
  assert.ok(f(10).top && f(10).bottom && f(10).tab);
  assert.ok(f(19).top && f(19).bottom && f(0).top && f(0).bottom);
  assert.equal(f(9).letter, 'Z');
  // a bid between two same-owner spaces never merges (2026-12-06 liquid-2: a bid never merges with an owned chamber, even of the same player)
  const w = mkView({ 5: c[1], 3: c[1] });
  w.spaces[4].bribe = { color: c[2], amount: 3, seat: 2 };
  // 2026-12-06: bids now carry a tab (owner request: show the leading briber's initial with their color); still never merged with owned neighbours.
  assert.ok(frameBits(w, 20, 4).tab === true && frameBits(w, 20, 4).letter === 'C' && frameBits(w, 20, 4).top && frameBits(w, 20, 4).bottom);
  assert.ok(frameBits(w, 20, 5).top && frameBits(w, 20, 5).tab && frameBits(w, 20, 3).tab);
});

// ---- XAML ----
const frames = [...XAML.matchAll(/<Grid Margin="(\d+),(\d+),0,0" Width="470" Height="116"[^>]*Binding s(\d+)Fr,[\s\S]*?\n          <\/Grid>/g)];
const cards = new Map([...XAML.matchAll(/<Grid Margin="(\d+),(\d+),0,0" Width="446" Height="102"[^>]*Binding s(\d+)Show,/g)].map((m) => [+m[3], { x: +m[1], y: +m[2] }]));

test('XAML: 20 frame Grids, six bindings each, geometry consistent relative to the card', () => {
  assert.equal(frames.length, 20);
  assert.equal(cards.size, 20);
  const seen = new Set();
  for (const m of frames) {
    const n = +m[3], body = m[0];
    seen.add(n);
    assert.equal(+m[1], cards.get(n).x - 12, `s${n} x`);
    assert.equal(+m[2], cards.get(n).y - 7, `s${n} y`);
    // 2026-12-06: the tab fill moved from Fc to Fx (full-alpha seat color), so Fc is bound 4 times, not 5.
    for (const b of ['Fr', 'Fc', 'Ft', 'Fb', 'Fk', 'Fl', 'Fx']) assert.ok(body.includes(`Binding s${n}${b}`), `s${n}${b}`);
    for (const b of ['Fr', 'Fc', 'Ft', 'Fb', 'Fk', 'Fl']) assert.equal(XAML.split(`Binding s${n}${b}`).length - 1, b === 'Fc' ? 4 : 1, `s${n}${b} count`);
    // frame comes after its card grid and not before the previous space's card
    assert.ok(m.index > XAML.indexOf(`Binding s${n}Show,`));
    // bars: left 0..12, right 458..470; card spans 12..458 inside the frame -> bars touch the card edges, no intersection
    assert.match(body, /<Border Width="12" HorizontalAlignment="Left"/);
    assert.match(body, /<Border Margin="458,0,0,0" Width="12"/);
    assert.ok(12 <= 12 && 458 >= 12 + 446, 'bars outside the card'); assert.ok(12 === 12 && 458 === 12 + 446, 'bars touch the card, no gap');
    assert.match(body, /Width="470" Height="10"[^>]*VerticalAlignment="Top"[^>]*s\d+Ft/);
    assert.match(body, /Width="470" Height="10"[^>]*VerticalAlignment="Bottom"[^>]*s\d+Fb/);
    assert.match(body, /Margin="426,0,0,0" Width="44" Height="44"/);
  }
  assert.equal(seen.size, 20);
  // geometry normalised relative to card: identical for all 20
  assert.equal(new Set(frames.map((m) => m[0].replace(/s\d+/g, 's').replace(/Margin="\d+,\d+,0,0" Width="470"/, 'M'))).size, 1);
});

test('XAML: lesson prompt box at y 520 clears the chooser popup that starts at 600', () => {
  assert.match(SRC, /const COACH_Y_ABOVE_CHOOSER = 520;/);
  assert.match(SRC, /vm\.coachY = vm\.showSiegePick \? COACH_Y_BOTTOM : vm\.showChooser \? COACH_Y_ABOVE_CHOOSER : COACH_Y_TOP/);
  const box = XAML.match(/Lesson prompt[\s\S]*?<Grid Margin="(\d+),0,0,0" Width="(\d+)" Height="(\d+)"/);
  assert.deepEqual([+box[1], +box[2], +box[3]], [24, 1032, 78]);
  assert.ok(520 + 78 <= 600);
  assert.match(XAML, /Margin="24,600,0,0" Width="1032" Height="1330"/);
});
