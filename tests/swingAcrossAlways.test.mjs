import test from 'node:test';
import assert from 'node:assert/strict';
import { applyIntent, createGame, legalIntents, swingTargetOf } from '../scripts/core/rules.ts';
import {
  LADDER, ladderConfig, runConfig, PERMANENT_ITEMS, RETIRED_ITEM_PRICES, createRun, createLessonMatch, matchSetup, encodeSave, decodeSave, saveFromRun,
  defaultProfile, profileBuyItem, itemPrice,
} from '../scripts/core/runData.ts';

// Owner decision (cf86c8b): swing across is always on, so the Gem Store item Wide Roads is retired (dropped on load, refunded 80 gems once).

const unseal = (t) => JSON.parse(t.slice(0, -8));
const seal = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, '0'); };
const saveObj = (run) => unseal(encodeSave(saveFromRun(defaultProfile(), run, null)));

/** The game of ladder board `i` (its real config), a swing chamber on 5 and a real dealt board elsewhere; seat 0 on space 3, ready to roll a 1 + 1. */
function boardWithSwing(config, players) {
  const ps = Array.from({ length: players }, (_, k) => ({ id: 'p' + k, name: 'P' + k }));
  const s = createGame({ seed: 7, players: ps, config });
  s.config.scripted = true;
  s.spaces[5] = { t: 'swing', k: 0 };
  s.turn = 0; s.step = 'await_action'; s.phase = 'main';
  s.players[0].pos = 3;
  s.diceQueue = [1, 1];
  return s;
}

test('swing across is on in the config of every ladder board 1-8, in runConfig and in matchSetup, and in the lesson match', () => {
  assert.equal(LADDER.length, 8);
  for (let i = 1; i <= 8; i++) {
    assert.equal(LADDER[i - 1].config.swingAcross, true, `LADDER board ${i}`);
    assert.equal(ladderConfig(i).config.swingAcross, true, `ladderConfig ${i}`);
    assert.equal(runConfig(i, [], []).config.swingAcross, true, `runConfig ${i}`);
  }
  assert.equal(matchSetup(createRun(5)).config.swingAcross, true);
  assert.equal(createLessonMatch().game.config.swingAcross, true);
});

test('a Chain Swing landing offers the across target (the space straight across) on every ladder board 1-8', () => {
  for (let i = 1; i <= 8; i++) {
    const { config, players } = ladderConfig(i);
    const s = boardWithSwing(config, players.length ?? players);
    const r = applyIntent(s, 0, { type: 'roll' });
    assert.ok(r.ok, `board ${i}: ${r.reason}`);
    const pr = r.state.prompt;
    assert.equal(pr.kind, 'swing', `board ${i}`);
    assert.equal(pr.tile, 5);
    const L = r.state.spaces.length;
    assert.equal(pr.across, L - 1 - 5, `board ${i}: the across target`);
    assert.notEqual(pr.across, pr.ahead);
    assert.notEqual(pr.across, pr.back);
    assert.equal(swingTargetOf(pr, 0), L - 1 - 5);
    const dirs = legalIntents(r.state, 0).filter((l) => l.type === 'swing').map((l) => l.dir).sort();
    assert.deepEqual(dirs, [-1, 0, 1], `board ${i}: ahead, back and across are all legal`);
    // taking it hops the pawn straight across
    const hop = applyIntent(r.state, 0, { type: 'swing', dir: 0 });
    assert.ok(hop.ok, hop.reason);
    assert.equal(hop.state.players[0].pos, L - 1 - 5);
    assert.ok(hop.events.some((e) => e.type === 'moved' && e.via === 'swing' && e.across === true));
  }
});

test('the lesson board offers the across target too (the lesson match config, a swing chamber landing)', () => {
  const m = createLessonMatch();
  const s = structuredClone(m.game);
  s.spaces[5] = { t: 'swing', k: 0 };
  s.turn = 0; s.step = 'await_action'; s.phase = 'main';
  s.players[0].pos = 3;
  s.config.scripted = true; s.diceQueue = [1, 1];
  const r = applyIntent(s, 0, { type: 'roll' });
  assert.ok(r.ok, r.reason);
  assert.equal(r.state.prompt.kind, 'swing');
  assert.equal(r.state.prompt.across, s.spaces.length - 1 - 5);
});

test('wide-roads is not in the catalog and cannot be bought (it is only a retired id priced 80)', () => {
  assert.ok(!PERMANENT_ITEMS.some((i) => i.id === 'wide-roads' || /wide roads/i.test(i.name)));
  assert.equal(PERMANENT_ITEMS.length, 8);
  assert.equal(profileBuyItem({ ...defaultProfile(), gems: 9999 }, 'wide-roads'), null);
  assert.equal(itemPrice('wide-roads', 1), Number.POSITIVE_INFINITY);
  assert.throws(() => runConfig(1, [], ['wide-roads']), /unknown run item/);
  assert.equal(RETIRED_ITEM_PRICES['wide-roads'], 80);
  // no item sets swingAcross any more
  for (const it of PERMANENT_ITEMS) assert.ok(!it.changes.some((c) => c.field === 'swingAcross'), it.id);
});

test('a saved profile owning wide-roads loads with the id dropped and +80 gems; loading the result again never refunds twice; a profile without it is unchanged', () => {
  const keep = PERMANENT_ITEMS[0].id;
  const o = saveObj(null);
  o.p[0] = 5; o.p[1] = ['wide-roads', keep];
  const a = decodeSave(seal(o));
  assert.ok(a.ok);
  assert.equal(a.data.profile.gems, 85);
  assert.deepEqual(a.data.profile.ownedItemIds, [keep]);
  // the same text decoded again gives the same profile; what the first load returns, saved and loaded, adds nothing
  assert.deepEqual(decodeSave(seal(o)).data.profile, a.data.profile);
  const b = decodeSave(encodeSave(a.data));
  assert.equal(b.data.profile.gems, 85);
  assert.deepEqual(b.data.profile.ownedItemIds, [keep]);
  assert.equal(decodeSave(encodeSave(b.data)).data.profile.gems, 85);
  // a duplicate id in a hand-edited save is one item; with the other retired id both refunds apply once each
  o.p[1] = ['wide-roads', 'wide-roads'];
  assert.equal(decodeSave(seal(o)).data.profile.gems, 85);
  o.p[1] = ['sudden-victory', 'wide-roads', keep];
  assert.equal(decodeSave(seal(o)).data.profile.gems, 5 + 14 + 80);
  // a profile that does not own it is unchanged
  o.p[0] = 5; o.p[1] = [keep];
  const c = decodeSave(seal(o));
  assert.equal(c.data.profile.gems, 5);
  assert.deepEqual(c.data.profile.ownedItemIds, [keep]);
});

test('wide-roads held by both the profile and the saved run is refunded once; the id is stripped from both', () => {
  const keep = PERMANENT_ITEMS[1].id;
  const o = saveObj(createRun(5));
  o.p[0] = 5; o.p[1] = ['wide-roads'];
  o.r[9] = ['wide-roads', keep];
  const gemsBefore = decodeSave(seal({ ...o, p: [...o.p.slice(0, 1), [], ...o.p.slice(2)], r: [...o.r.slice(0, 9), [], ...o.r.slice(10)] })).data.run.gems;
  const d = decodeSave(seal(o));
  assert.ok(d.ok);
  assert.equal(d.data.profile.gems, 85);
  assert.deepEqual(d.data.profile.ownedItemIds, []);
  assert.deepEqual(d.data.run.ownedItemIds, [keep]);
  assert.equal(d.data.run.gems, gemsBefore + 80);
});
