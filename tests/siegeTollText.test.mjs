import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi } from '../scripts/core/matchController.ts';
import { tileToll, seatMod } from '../scripts/core/rules.ts';
import { GAME_DATA } from '../scripts/core/data.ts';

// DcHud.ts imports the Horizon SDK, so it cannot be imported. The text functions are pure: this test slices their real source out of
// DcHud.ts, strips the types and evaluates them, so the strings checked here are the ones the HUD builds.
const root = new URL('../', import.meta.url);
const HUD = fs.readFileSync(new URL('scripts/DcHud.ts', root), 'utf8').split('\r\n').join('\n');
function between(a, b) {
  const i = HUD.indexOf(a);
  assert.ok(i >= 0, `marker not found: ${a}`);
  const j = HUD.indexOf(b, i + a.length);
  assert.ok(j > i, `end marker not found: ${b}`);
  return HUD.slice(i, j);
}
const parts = [
  between('function plain(', '\ninterface CardBits'),
  between('const EDITION =', '/** Chambers in the dungeon'),
  between('function money(', '/** One event in words'),
  between('/** One event in words', 'function pushView'),
  between('const EVENT_TITLES', "/** The battle panel's numbers"),
];
const code = [
  `import { GAME_DATA } from ${JSON.stringify(pathToFileURL(new URL('scripts/core/data.ts', root).pathname.replace(/^\/([A-Za-z]:)/, '$1')).href)};`,
  `import { cardSpriteKey, chamberNameAt } from ${JSON.stringify(pathToFileURL(new URL('scripts/core/matchView.ts', root).pathname.replace(/^\/([A-Za-z]:)/, '$1')).href)};`,
  ...parts,
  'export { describeEvent, popupFor, tollCastleGold };',
].join('\n');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-hud-text-'));
const file = path.join(dir, 'hudText.mts');
fs.writeFileSync(file, stripTypeScriptTypes(code, { mode: 'strip' }).replace(/^/, ''));
const hudFile = file.replace(/\.mts$/, '.mjs');
fs.renameSync(file, hudFile);
const { describeEvent, popupFor, tollCastleGold } = await import(pathToFileURL(hudFile).href);

const EDITION = GAME_DATA.editions.dungeon;
const SETS = Object.keys(EDITION.sets);
const [S1, S2] = SETS;
const plainName = (s) => s.replace(/−/g, '-').replace(/’/g, "'");
const N1 = plainName(EDITION.sets[S1].name);
const N2 = plainName(EDITION.sets[S2].name);

/** A real 3-player match; the human is seat humanSeat, rivals are named by the engine (Bram, Alys...). */
function freshMatch() { return createMatch({ seed: 5, players: 3 }); }
const rivalSeats = (m) => m.game.players.filter((p) => p.isAi).map((p) => p.seat);
const wrap = (m, event, involvesHuman = true) => ({ kind: event.type, step: 1, involvesHuman, event });
const siegeEv = (o) => ({
  type: 'siege', seat: 0, defender: 1, from: S1, to: S2, attRoll: 4, defRoll: 2, attBonus: 0, defBonus: 0, attTotal: 4, defTotal: 2,
  win: true, captured: true, revenge: false, revengeBonus: 0, fee: 1, feeToDefender: false, removedTile: null, pWin: 0.5, ...o,
});
const names = (m) => ({ bram: m.game.players[rivalSeats(m)[0]].name, cora: m.game.players[rivalSeats(m)[1]].name });

test('siege popup and ticker, rival attacks the person', () => {
  const m = freshMatch();
  const h = m.humanSeat, [a, b] = rivalSeats(m);
  const A = m.game.players[a].name, B = m.game.players[b].name;
  const pop = (o) => popupFor(m, wrap(m, siegeEv({ seat: a, defender: h, ...o })), describeEvent(m, wrap(m, siegeEv({ seat: a, defender: h, ...o }))), []);
  const tick = (o) => describeEvent(m, wrap(m, siegeEv({ seat: a, defender: h, ...o })));
  assert.equal(pop({ win: false, captured: false }).body, `${A} attacked ${N2} from ${N1} and failed. You keep it.`);
  assert.equal(pop({}).body, `${A} attacked ${N2} from ${N1} and won. You lose ${N2}.`);
  assert.equal(pop({ castlesLost: [3] }).body, `${A} attacked ${N2} from ${N1} and won. You lose ${N2} and its castle.`);
  assert.equal(pop({ captured: false, removedTile: 4 }).body, `${A} attacked ${N2} from ${N1} and won. You lose an ogre on ${N2}.`);
  assert.equal(tick({ win: false, captured: false }), `${A} attacked ${N2} and failed.`);
  assert.equal(tick({}), `${A} took ${N2} from you.`);
  assert.equal(tick({ captured: false, removedTile: 4 }), `${A}'s attack cost you an ogre on ${N2}.`);
  // rival-on-rival siege: ticker names both, no popup (neither is the person)
  const rr = wrap(m, siegeEv({ seat: a, defender: b }), false);
  assert.equal(describeEvent(m, rr), `${A} took ${N2} from ${B}.`);
  assert.equal(popupFor(m, rr, describeEvent(m, rr), []), null);
});

test('siege popup and ticker, the person attacks a rival', () => {
  const m = freshMatch();
  const h = m.humanSeat, [a] = rivalSeats(m);
  const A = m.game.players[a].name;
  const run = (o) => { const w = wrap(m, siegeEv({ seat: h, defender: a, ...o })); return [popupFor(m, w, describeEvent(m, w), []).body, describeEvent(m, w)]; };
  assert.equal(run({ win: false, captured: false })[0], `You attacked ${N2} from ${N1} and failed. ${A} keeps it.`);
  assert.equal(run({ win: false, captured: false })[1], `You attacked ${N2} and failed.`);
  assert.equal(run({})[0], `You attacked ${N2} from ${N1} and won. ${A} loses ${N2}.`);
  assert.equal(run({})[1], `You took ${N2} from ${A}.`);
  assert.equal(run({ castlesLost: [3, 5] })[0], `You attacked ${N2} from ${N1} and won. ${A} loses ${N2} and its castle.`);
  assert.equal(run({ captured: false, removedTile: 4 })[0], `You attacked ${N2} from ${N1} and won. ${A} loses an ogre on ${N2}.`);
  assert.equal(run({ captured: false, removedTile: 4 })[1], `Your attack cost ${A} an ogre on ${N2}.`);
});

test('no old siege wording in player-facing siege strings', () => {
  const m = freshMatch();
  const h = m.humanSeat, [a, b] = rivalSeats(m);
  const all = [];
  for (const [seat, defender] of [[a, h], [h, a], [a, b]]) for (const o of [{ win: false, captured: false }, {}, { castlesLost: [2] }, { captured: false, removedTile: 4 }]) {
    const w = wrap(m, siegeEv({ seat, defender, ...o }), seat === h || defender === h);
    all.push(describeEvent(m, w));
    const p = popupFor(m, w, describeEvent(m, w), []);
    if (p) all.push(p.body, p.title);
  }
  for (const s of all) { assert.ok(!/besieged/i.test(s), s); assert.ok(!/\): failed/.test(s), s); assert.ok(!/undefined|NaN|\?/.test(s), s); assert.ok(s.length > 0); }
  const src = between('const EVENT_TITLES', "/** The battle panel's numbers") + between('/** One event in words', 'function pushView');
  assert.ok(!/besieged|\): failed/.test(src), 'siege source no longer carries the old log wording');
});

test('siege art is assigned to every siege popup whoever attacked (source shape)', () => {
  const block = between('// every siege popup carries siege art', 'this.popups.push(p)');
  assert.ok(!/humanSeat/.test(block), 'art assignment does not look at who attacked');
  assert.ok(/SIEGE_WIN_KEYS\[/.test(block) && /SIEGE_FAIL_KEYS\[/.test(block));
  assert.ok(/m\.event\.type === 'siege' && m\.event\.win\)/.test(block));
  assert.ok(/m\.event\.type === 'siege' && !m\.event\.win\)/.test(block));
  // a rival's win/fail on the person still gets a popup that the art block runs on
  const m = freshMatch();
  const [a] = rivalSeats(m);
  for (const win of [true, false]) {
    const w = wrap(m, siegeEv({ seat: a, defender: m.humanSeat, win, captured: win }));
    assert.notEqual(popupFor(m, w, describeEvent(m, w), []), null);
  }
  for (const k of ['siege_win_1', 'siege_win_2', 'siege_win_3', 'siege_win_4', 'siege_fail_1', 'siege_fail_2']) assert.ok(HUD.includes(`'${k}'`), k);
});

/** Plays seeded matches; the person picks random legal options. Calls onStep(match, events, castlesBefore) after every step. */
function lcg(seed) { let a = seed >>> 0; return () => { a = (Math.imul(a, 1664525) + 1013904223) >>> 0; return a / 4294967296; }; }
function playMany(seeds, players, onStep) {
  for (const seed of seeds) {
    const m = createMatch({ seed, players });
    const rnd = lcg(seed * 7 + players);
    let n = 0;
    while (whoActs(m) && n++ < 20000) {
      const castlesBefore = [...(m.game.castles ?? [])];
      const reinforcedBefore = [...m.game.reinforced];
      let events;
      if (whoActs(m).human) {
        const o = humanOptions(m);
        const x = o[Math.floor(rnd() * o.length)];
        const r = applyHuman(m, x.type === 'bribe' ? { type: 'bribe', amount: x.min } : x);
        assert.ok(r.ok, r.reason);
        events = r.events;
      } else events = stepAi(m);
      onStep(m, events, castlesBefore, reinforcedBefore);
    }
  }
}

test('real sieges: captured takes the set and crumbles its castles; an ogre-guarded win only removes the ogre', () => {
  const seen = { captured: 0, ogre: 0, castleCrumble: 0, fail: 0 };
  playMany(Array.from({ length: 60 }, (_, i) => i + 1), 3, (m, events, castlesBefore, reinforcedBefore) => {
    for (const ev of events.filter((x) => x.event.type === 'siege')) {
      const e = ev.event;
      const setTiles = (g) => m.game.spaces.map((s, i) => (s.g === g ? i : -1)).filter((i) => i >= 0);
      if (!e.win) {
        seen.fail++;
        assert.equal(m.game.owners[e.to], e.defender, 'failed attack: defender keeps the set');
        assert.ok(!e.captured);
      } else if (e.captured) {
        seen.captured++;
        assert.equal(m.game.owners[e.to], e.seat);
        assert.ok(setTiles(e.to).every((i) => !(m.game.castles ?? []).includes(i)), 'captured set holds no castle afterwards');
        const had = castlesBefore.filter((i) => setTiles(e.to).includes(i));
        assert.deepEqual([...(e.castlesLost ?? [])].sort(), had.sort(), 'castlesLost lists exactly the crumbled castles');
        if (had.length) seen.castleCrumble++;
      } else {
        seen.ogre++;
        assert.equal(m.game.owners[e.to], e.defender, 'ogre-guarded win: set stays with the defender');
        assert.ok(e.removedTile !== null && reinforcedBefore.includes(e.removedTile) && !m.game.reinforced.includes(e.removedTile));
        assert.equal(e.castlesLost, undefined);
      }
      // the strings built from the real event
      const w = ev;
      const txt = popupFor(m, w, describeEvent(m, w), events.map((x) => x.event));
      if (ev.involvesHuman) {
        assert.ok(txt.body.includes(e.win ? ' and won. ' : ' and failed. '), txt.body);
        if (e.win && e.captured) assert.equal(txt.body.endsWith(' and its castle.'), (e.castlesLost ?? []).length > 0, txt.body);
        if (e.win && !e.captured) assert.ok(/ an ogre on /.test(txt.body), txt.body);
      }
    }
  });
  assert.ok(seen.captured > 0 && seen.fail > 0, JSON.stringify(seen));
  console.log('# real siege outcomes seen', JSON.stringify(seen));
});

test('castle toll: bonus is exactly GAME_DATA.castle.tollBonus and the castle is keyed by tile', () => {
  const m = freshMatch();
  const g = m.game;
  assert.ok(Array.isArray(g.castles), 'castles is a list of tile indices');
  const tile = g.spaces.findIndex((s) => SETS.includes(s.g));
  const bare = tileToll(g, tile);
  g.castles = [tile];
  assert.equal(tileToll(g, tile) - bare, GAME_DATA.castle.tollBonus);
  const other = g.spaces.findIndex((s, i) => i !== tile && s.g === g.spaces[tile].g);
  if (other >= 0) assert.equal(tileToll(g, other), bare, 'a castle on one tile does not raise the toll of the other tiles of its set');
  // the HUD helper reads the same list
  const ev = { type: 'toll_paid', seat: 1, owner: 0, set: g.spaces[tile].g, tile, amount: bare + GAME_DATA.castle.tollBonus, paid: bare + GAME_DATA.castle.tollBonus };
  assert.equal(tollCastleGold(m, ev), GAME_DATA.castle.tollBonus);
  if (other >= 0) assert.equal(tollCastleGold(m, { ...ev, tile: other }), 0);
  g.castles = [];
  assert.equal(tollCastleGold(m, ev), 0);
});

test('castle toll popup and ticker wording, person pays and person collects', () => {
  const m = freshMatch();
  const g = m.game, h = m.humanSeat, [a, b] = rivalSeats(m);
  const A = g.players[a].name, B = g.players[b].name;
  const tile = g.spaces.findIndex((s) => SETS.includes(s.g));
  const base = tileToll(g, tile);
  const bonus = GAME_DATA.castle.tollBonus;
  const mk = (seat, owner, amount) => wrap(m, { type: 'toll_paid', seat, owner, set: g.spaces[tile].g, tile, amount, paid: amount }, seat === h || owner === h);
  const out = (w) => [popupFor(m, w, describeEvent(m, w), [])?.body ?? null, describeEvent(m, w)];
  // with a castle
  g.castles = [tile];
  let [p, t] = out(mk(h, a, base + bonus));
  assert.equal(p, `You paid ${A} ${base + bonus} gold. That includes ${bonus} gold for the castle.`);
  assert.equal(t, `You paid ${base + bonus} toll to ${A} (${bonus} for the castle)`);
  [p, t] = out(mk(a, h, base + bonus));
  assert.equal(p, `${A} paid you ${base + bonus} gold. That includes ${bonus} gold for your castle.`);
  assert.equal(t, `${A} paid ${base + bonus} toll to You (${bonus} for the castle)`);
  [, t] = out(mk(a, b, base + bonus));
  assert.equal(t, `${A} paid ${base + bonus} toll to ${B} (${bonus} for the castle)`);
  // without a castle: no clause anywhere
  g.castles = [];
  [p, t] = out(mk(h, a, base));
  assert.ok(!/castle/i.test(t), t);
  assert.ok(p === null || !/castle/i.test(p), p);
  [p] = out(mk(a, h, base));
  assert.ok(p === null || !/castle/i.test(p), p);
});

test('real tolls: the castle clause shows exactly when a castle raised the toll, and the castle state at popup time is the state at payment time', () => {
  const seen = { withCastle: 0, without: 0 };
  playMany(Array.from({ length: 80 }, (_, i) => i + 1), 3, (m, events, castlesBefore) => {
    for (const ev of events.filter((x) => x.event.type === 'toll_paid')) {
      const e = ev.event;
      const hadCastle = castlesBefore.includes(e.tile);
      assert.equal((m.game.castles ?? []).includes(e.tile), hadCastle, 'castle state unchanged between payment and the end of the step the HUD reads');
      // the real amount is the tile's toll (with the castle) plus the owner's seat bonus
      assert.equal(e.amount, tileToll(m.game, e.tile) + seatMod(m.game, e.owner, 'tollBonus'));
      const castleGold = tollCastleGold(m, e);
      assert.equal(castleGold, hadCastle ? GAME_DATA.castle.tollBonus : 0);
      const text = describeEvent(m, ev);
      assert.equal(/for the castle\)/.test(text), hadCastle, text);
      if (hadCastle) {
        seen.withCastle++;
        assert.ok(e.amount >= castleGold);
        if (ev.involvesHuman) {
          const p = popupFor(m, ev, text, events.map((x) => x.event));
          if (p) assert.ok(new RegExp(`That includes ${castleGold} gold for (your|the) castle\\.$`).test(p.body), p.body);
        }
      } else seen.without++;
    }
  });
  assert.ok(seen.withCastle > 0, `no castle toll seen: ${JSON.stringify(seen)}`);
  console.log('# real tolls seen', JSON.stringify(seen));
});
