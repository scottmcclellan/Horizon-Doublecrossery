import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LADDER, ladderConfig, runConfig, PERMANENT_ITEMS, RETIRED_ITEM_PRICES, POWER_UPS, createRun, createRunFromProfile, matchSetup, runNext, chooseNode, matchResult,
  stopOffers, leaveStop, buyItem, encodeSave, decodeSave, saveFromRun, defaultProfile, profileAfterRun, profileBuyItem, snapshotMatch,
} from '../scripts/core/runData.ts';
import { createMatch, whoActs, applyHuman, stepAi, humanOptions, matchResult as playResult, drainEvents, CASTLE_PASS_INCOME } from '../scripts/core/matchController.ts';

// Owner decisions 2026-12-07: sudden death removed (and the item "sudden-victory" with it); castles pay their owner 1 gold per pass.

const rt = (x) => JSON.parse(JSON.stringify(x));
const unseal = (t) => JSON.parse(t.slice(0, -8));
const seal = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, '0'); };
const saveObj = (run, profile = defaultProfile()) => unseal(encodeSave(saveFromRun(profile, run, null)));

test('ladder: sudden death is off on every board; castle income is 1 exactly on the boards with castles and 0 elsewhere', () => {
  assert.equal(LADDER.length, 8);
  for (let i = 1; i <= LADDER.length; i++) {
    const c = ladderConfig(i).config;
    assert.ok(!c.suddenDeath, `board ${i}: sudden death off`);
    if (c.castles === true) assert.equal(c.castlePassIncome, CASTLE_PASS_INCOME, `board ${i}: castles pay`);
    else assert.ok(!c.castlePassIncome, `board ${i}: no castles, no income`);
    const r = runConfig(i, [], []).config;
    assert.equal(!!r.castlePassIncome, c.castles === true);
  }
  assert.ok(LADDER.filter((b) => b.config.castles).length >= 2, 'boards 7 and 8 have castles');
  for (const i of [7, 8]) { assert.equal(ladderConfig(i).config.castles, true); assert.equal(ladderConfig(i).config.suddenDeath, false); assert.equal(ladderConfig(i).config.castlePassIncome, 1); }
  assert.equal(LADDER[6].newIdea.includes('Sudden'), false);
  // the real match of a run follows its rule board: castles boards pay, others do not
  for (let seed = 1; seed <= 12; seed++) {
    const run = createRun(seed);
    const cfg = matchSetup(run).config;
    assert.ok(!cfg.suddenDeath);
    assert.equal(!!cfg.castlePassIncome, cfg.castles === true);
  }
});

test('items: eight permanent items, none called sudden-victory, none turns sudden death on; the retired id is priced for a refund', () => {
  assert.equal(PERMANENT_ITEMS.length, 8);
  assert.ok(!PERMANENT_ITEMS.some((i) => i.id === 'sudden-victory'));
  for (const i of [...PERMANENT_ITEMS, ...POWER_UPS]) assert.ok(!i.changes.some((c) => c.field === 'suddenDeath'), i.id);
  assert.deepEqual({ ...RETIRED_ITEM_PRICES }, { 'sudden-victory': 14, 'wide-roads': 80 });
  assert.throws(() => runConfig(1, [], ['sudden-victory']), /unknown run item/);
  assert.equal(profileBuyItem({ ...defaultProfile(), gems: 99 }, 'sudden-victory'), null, 'the store does not sell it');
});

test('offers: a shop never offers the retired item (60 seeds, every stop)', () => {
  let shops = 0;
  for (let seed = 1; seed <= 60; seed++) {
    let r = createRunFromProfile(seed, { ...defaultProfile(), gems: 200, runsStarted: 1 });
    for (let i = 0; i < 40 && r.status === 'playing'; i++) {
      const nx = runNext(r);
      if (nx.kind === 'match') r = matchResult(r, { won: true, goldEarned: 3 });
      else if (nx.kind === 'choose') r = chooseNode(r, nx.options[0].id);
      else {
        const o = stopOffers(r);
        if (o.kind === 'shop') shops++;
        assert.ok(!o.entries.some((e) => e.id === 'sudden-victory'), `seed ${seed}`);
        r = leaveStop(r);
      }
    }
  }
  assert.ok(shops > 10);
});

test('profile that owns the retired item: refunded 14 gems once, the id dropped; decoding again or re-encoding never refunds twice', () => {
  const o = saveObj(null);
  o.p[0] = 5; o.p[1] = ['sudden-victory', PERMANENT_ITEMS[0].id];
  const text = seal(o);
  const a = decodeSave(text);
  assert.ok(a.ok);
  assert.equal(a.data.profile.gems, 5 + 14);
  assert.deepEqual(a.data.profile.ownedItemIds, [PERMANENT_ITEMS[0].id]);
  // the same text decoded again gives the same profile (decode is pure; the caller writes the result back)
  assert.deepEqual(decodeSave(text).data.profile, a.data.profile);
  // re-encoding what the first decode returned, then decoding, adds nothing
  const text2 = encodeSave(a.data);
  const b = decodeSave(text2);
  assert.equal(b.data.profile.gems, 19);
  assert.deepEqual(b.data.profile.ownedItemIds, [PERMANENT_ITEMS[0].id]);
  assert.equal(decodeSave(encodeSave(b.data)).data.profile.gems, 19);
  // listed twice still refunds once per id... (the id appears twice in a hand-edited save)
  o.p[1] = ['sudden-victory', 'sudden-victory'];
  assert.equal(decodeSave(seal(o)).data.profile.gems, 5 + 14, 'a duplicate id is one item');
  // the refund is capped like every gem total
  o.p[0] = 1e9; o.p[1] = ['sudden-victory'];
  assert.equal(decodeSave(seal(o)).data.profile.gems, 1e9);
  // no retired id: no refund
  o.p[0] = 5; o.p[1] = [PERMANENT_ITEMS[0].id];
  assert.equal(decodeSave(seal(o)).data.profile.gems, 5);
});

test('a saved run with unknown or retired item ids is kept with the ids stripped, and a stripped run still plays', () => {
  const o = saveObj(createRun(5));
  o.r[9] = ['sudden-victory', 'ghost', PERMANENT_ITEMS[2].id];
  const r = decodeSave(seal(o));
  assert.ok(r.ok);
  assert.notEqual(r.data.run, null);
  assert.deepEqual(r.data.run.ownedItemIds, [PERMANENT_ITEMS[2].id]);
  // the retired id in the run history (bought mid-run) is tolerated, an unknown one is not
  const h = rt(o); h.r[9] = []; h.r[13] = ['b1:sudden-victory'];
  assert.notEqual(decodeSave(seal(h)).data.run, null, 'history token with the retired id is tolerated');
  const g = rt(o); g.r[9] = []; g.r[13] = ['b1:ghost'];
  assert.equal(decodeSave(seal(g)).data.run, null, 'history token with an unknown id still drops the run');
  // play the stripped run's first match to its end
  const run = r.data.run;
  const setup = matchSetup(run);
  const m = createMatch({ seed: 3, players: setup.players, personas: setup.personas, config: setup.config });
  let k = 0;
  while (whoActs(m) && k++ < 5000) {
    const a = whoActs(m);
    if (a.human) {
      const opts = humanOptions(m);
      const p = opts.find((x) => x.type === 'roll') ?? opts.find((x) => x.type === 'pass') ?? opts[0];
      assert.ok(applyHuman(m, p.type === 'bribe' ? { type: 'bribe', amount: p.min } : p.type === 'siege' ? { type: 'siege', from: p.from, to: p.to } : p.type === 'thief' ? { type: 'thief', target: p.target } : p).ok);
    } else stepAi(m);
  }
  assert.ok(playResult(m) !== null, 'the match ends');
});

test('an unknown id inside the run in a save never leaves the profile refund path (profile items unaffected)', () => {
  const o = saveObj(createRun(5));
  o.p[1] = [PERMANENT_ITEMS[0].id]; o.r[9] = ['ghost'];
  const r = decodeSave(seal(o));
  assert.deepEqual(r.data.profile.ownedItemIds, [PERMANENT_ITEMS[0].id]);
  assert.equal(r.data.profile.gems, 0);
});

// DEFECT PROBE (expected to fail until the refund also reaches a run in progress): profileAfterRun overwrites the profile's gems with
// run.gems, and a run in progress carries the gems the profile had when it started, so a refund made at decode time is lost as soon as
// that run ends.
test('the retired-item refund survives the end of a run that was already in progress when the save was loaded', () => {
  const profile = { ...defaultProfile(), gems: 5, ownedItemIds: [PERMANENT_ITEMS[0].id], runsStarted: 1 };
  const run = createRunFromProfile(5, profile);
  assert.equal(run.gems, 5);
  const o = saveObj(run, profile);
  o.p[1] = ['sudden-victory', PERMANENT_ITEMS[0].id];
  const loaded = decodeSave(seal(o)).data;
  assert.equal(loaded.profile.gems, 19);
  const after = profileAfterRun(loaded.profile, loaded.run);
  assert.equal(after.gems >= 19, true, `gems after the run: ${after.gems} (the 14 refunded gems were overwritten by the run's own gem count)`);
});
