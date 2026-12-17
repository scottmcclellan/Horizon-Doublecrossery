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
  `import { cardSpriteKeyIn, chamberNameAt } from ${JSON.stringify(pathToFileURL(new URL('scripts/core/matchView.ts', root).pathname.replace(/^\/([A-Za-z]:)/, '$1')).href)};`,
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
      assert.equal(/for the castle\)/.test(text), hadCastle && e.paid >= e.amount, text);
      if (hadCastle) {
        seen.withCastle++;
        if (e.paid < e.amount) continue; // short-paid: no castle clause (see the short-paid test)
        if (e.paid < e.amount) continue; // short-paid: no castle clause, covered by the short-paid test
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

// ---- Spared popup / ticker and short-paid tolls ----

const graceEv = (seat, owner, set = S1) => ({ type: 'grace', seat, set, owner });
const tollEv = (m, seat, owner, amount, paid, tile) => ({ type: 'toll_paid', seat, owner, set: m.game.spaces[tile].g, tile, amount, paid });

test('spared popup and ticker: person landed, person owns, rival on rival', () => {
  const m = freshMatch();
  const h = m.humanSeat, [a, b] = rivalSeats(m);
  const A = m.game.players[a].name, B = m.game.players[b].name;
  const w1 = wrap(m, graceEv(h, a), true);
  assert.equal(popupFor(m, w1, describeEvent(m, w1), []).body, `${A} now owns ${N1}. You were spared the toll this once.`);
  assert.equal(describeEvent(m, w1), `${A} spared you the toll on ${N1}.`);
  const w2 = wrap(m, graceEv(a, h), true);
  assert.equal(popupFor(m, w2, describeEvent(m, w2), []).body, `You now own ${N1}. ${A} was spared the toll this once.`);
  assert.equal(describeEvent(m, w2), `You spared ${A} the toll on ${N1}.`);
  const w3 = wrap(m, graceEv(b, a, S2), false);
  assert.equal(describeEvent(m, w3), `${A} spared ${B} the toll on ${N2}.`);
  // popup title is Spared
  assert.equal(popupFor(m, w1, describeEvent(m, w1), []).title, 'Spared');
});

test('spared strings: capitalised, end with a full stop, no leftovers, and the old wording is gone', () => {
  const m = freshMatch();
  const h = m.humanSeat, [a, b] = rivalSeats(m);
  const all = [];
  for (const [seat, owner, inv] of [[h, a, true], [a, h, true], [b, a, false]]) {
    const w = wrap(m, graceEv(seat, owner), inv);
    all.push(describeEvent(m, w));
    const p = popupFor(m, w, describeEvent(m, w), []);
    if (p && inv) all.push(...p.body.split(/(?<=\.) /));
  }
  for (const s of all) {
    assert.match(s, /^[A-Z]/, s);
    assert.match(s, /\.$/, s);
    assert.ok(!/undefined|NaN|\?|\s{2}/.test(s), s);
    assert.ok(!/was spared a toll by|were spared a toll by/.test(s), s);
  }
  const src = between('const EVENT_TITLES', "/** The battle panel's numbers") + between('/** One event in words', 'function pushView');
  assert.ok(!src.includes('spared a toll by'), 'old wording removed from source');
});

test('spared popup art: lesson_spare is a real texture and is the hero key of every grace popup (source shape)', () => {
  const assets = fs.readFileSync(new URL('scripts/DcAssets.ts', root), 'utf8');
  assert.match(assets, /^\s*lesson_spare:\s*new TextureAsset\(/m, 'DC_TEXTURES has lesson_spare');
  const i = assets.indexOf('export const DC_TEXTURES'), j = assets.indexOf('export type DcTextureKey');
  assert.ok(i >= 0 && j > i && assets.slice(i, j).includes('lesson_spare:'), 'inside DC_TEXTURES');
  const block = between('// every siege popup carries siege art', 'this.popups.push(p)');
  assert.match(block, /m\.event\.type === 'grace'\) \{\s*p\.heroKey = 'lesson_spare';/);
  assert.ok(!/humanSeat/.test(block), 'art does not depend on the seat');
});

test('short-paid toll text: owed vs paid, no castle clause, both roles, ticker shows what was paid', () => {
  const m = freshMatch();
  const g = m.game, h = m.humanSeat, [a, b] = rivalSeats(m);
  const A = g.players[a].name, B = g.players[b].name;
  const tile = g.spaces.findIndex((s) => SETS.includes(s.g));
  g.castles = [tile]; // a castle applies, yet a short payment must not claim it
  const out = (e, inv = true) => { const w = wrap(m, e, inv); return [popupFor(m, w, describeEvent(m, w), [])?.body ?? null, describeEvent(m, w)]; };
  let [p, t] = out(tollEv(m, h, a, 4, 2, tile));
  assert.equal(p, `You owed ${A} 4 gold and paid your last 2.`);
  assert.equal(t, `You paid 2 toll to ${A}`);
  [p, t] = out(tollEv(m, a, h, 4, 2, tile));
  assert.equal(p, `${A} owed you 4 gold and paid the last 2.`);
  assert.equal(t, `${A} paid 2 toll to You`);
  [p, t] = out(tollEv(m, a, b, 4, 2, tile), false);
  assert.equal(t, `${A} paid 2 toll to ${B}`);
  for (const s of [p, t]) if (s) assert.ok(!/castle/i.test(s), s);
  // exactly the full amount keeps the old text, and a castle clause shows only then
  [p, t] = out(tollEv(m, h, a, 4, 4, tile));
  assert.equal(p, `You paid ${A} 4 gold. That includes ${GAME_DATA.castle.tollBonus} gold for the castle.`);
  assert.equal(t, `You paid 4 toll to ${A} (${GAME_DATA.castle.tollBonus} for the castle)`);
  g.castles = [];
  [p, t] = out(tollEv(m, h, a, 4, 4, tile));
  assert.ok(p === null || !/castle/i.test(p));
  assert.equal(t, `You paid 4 toll to ${A}`);
  assert.ok(!/was spared a toll by/.test(HUD));
});

test('short-paid toll with nothing paid reads as plain English (no "last 0")', () => {
  const m = freshMatch();
  const g = m.game, h = m.humanSeat, [a] = rivalSeats(m);
  const A = g.players[a].name;
  const tile = g.spaces.findIndex((s) => SETS.includes(s.g));
  for (const e of [tollEv(m, h, a, 4, 0, tile), tollEv(m, a, h, 4, 0, tile)]) {
    const w = wrap(m, e, true);
    const p = popupFor(m, w, describeEvent(m, w), []).body;
    assert.ok(!/last 0/.test(p), `paid 0 should not say "last 0": ${p}`);
    assert.match(p, /^[A-Z].*\.$/);
    assert.ok(!/NaN|undefined/.test(p + describeEvent(m, w)));
  }
  assert.ok(A.length > 0);
});

test('toll_paid carries amount (owed) and paid (received) in the engine: a purse short of the toll pays what it has', async () => {
  const { createGame, applyIntent } = await import('../scripts/core/rules.ts');
  const ps = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
  const s = createGame({ seed: 5, players: ps, config: { layaway: false, boardLen: 20, sideCards: 'none' }, diceQueue: [1, 1] });
  const tile = 2;
  const g = s.spaces[tile].g;
  s.owners[g] = 1; s.turn = 0; s.step = 'await_action';
  s.players[0].pos = 0; s.players[0].coins = 1; s.players[1].coins = 10;
  const owed = tileToll(s, tile) + seatMod(s, 1, 'tollBonus');
  assert.ok(owed > 1);
  const r = applyIntent(s, 0, { type: 'roll' });
  assert.ok(r.ok, r.reason);
  const e = r.events.find((x) => x.type === 'toll_paid');
  assert.ok(e, 'toll event');
  assert.equal(e.amount, owed);
  assert.equal(e.paid, 1);
  assert.equal(r.state.players[1].coins, 10 + 1);
  // a fully paid toll has paid === amount
  const s2 = createGame({ seed: 5, players: ps, config: { layaway: false, boardLen: 20, sideCards: 'none' }, diceQueue: [1, 1] });
  s2.owners[g] = 1; s2.players[0].coins = 20; s2.players[1].coins = 10;
  const e2 = applyIntent(s2, 0, { type: 'roll' }).events.find((x) => x.type === 'toll_paid');
  assert.equal(e2.paid, e2.amount);
});
