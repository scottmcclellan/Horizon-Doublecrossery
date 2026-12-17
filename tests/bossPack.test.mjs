import test from 'node:test';
import assert from 'node:assert/strict';
import { createRng, siegeOptions, thiefTargets, applyIntent } from '../scripts/core/rules.ts';
import { chooseIntent } from '../scripts/core/ai.ts';
import { stepAi, whoActs, matchResult as playResult } from '../scripts/core/matchController.ts';
import { adjacentSets } from '../scripts/core/deal.ts';
import { RUN_ECONOMY, BOSS_PACK, bossNameFor, mapIdForSeed } from '../scripts/core/runData.ts';
import { nonBossStreamHash } from './streamHash.mjs';
import { MAPS, runBoards, runAtBoss, buildMatch, bossMatch, playOut, clone, boardSets, tilesOf } from './bossHelpers.mjs';

// The boss pack (SeatMods.pack on every non-human seat of a boss board). The data switch BOSS_PACK ships false, so as shipped no seat carries the flag
// and boss-board rivals fight each other like any rivals. The dormant pack code (ai.ts) stays covered by configs that set pack: true directly.

const BOSS_SEEDS = Array.from({ length: 160 }, (_, i) => i + 1); // 160 seeds, three maps by seed mod 3
const PICKS = [0, 9]; // first route and the far route: different boards before the boss, so different boss-board seeds

/** Sets the pack flag on every non-human seat of the match's config (what matchSetup does when BOSS_PACK is true). */
function addPack(m) {
  const mods = m.game.config.seatMods ?? (m.game.config.seatMods = {});
  for (const p of m.game.players) if (p.isAi) mods[p.seat] = { ...(mods[p.seat] ?? {}), pack: true };
  return m;
}
/** bossMatch with the pack flag constructed on the AI seats. */
function packBossMatch(mapId, opts) {
  const b = bossMatch(mapId, opts);
  addPack(b.m);
  return b;
}

/** Plays one boss board and collects every pack rule observation. `pack` constructs the pack flag on the AI seats (the shipped boards carry none). */
function playBoss(seed, pick, { pack = false, humanAi = false } = {}) {
  const s = runAtBoss(seed, pick);
  const m = buildMatch(s, 0, seed * 13 + pick);
  if (pack) addPack(m);
  const obs = { sieges: 0, packSieges: 0, bribes: 0, packOutbids: 0, thiefPrompts: 0, thiefHumanOffered: 0, thiefMissedHuman: 0, thiefPackTargets: 0, bailouts: [], reinforced: [], over: false, steps: 0 };
  const human = m.humanSeat;
  const boss = m.game.players.find((p) => p.name === bossNameFor(mapIdForSeed(s.seed))).seat;
  obs.boss = boss; obs.human = human; obs.mapId = mapIdForSeed(s.seed);
  obs.steps = playOut(m, seed * 5 + pick, (before, evs, seat, isHuman) => {
    for (const { event: e } of evs) {
      if (e.type === 'siege' && e.seat !== human) { obs.sieges++; if (e.defender !== human) obs.packSieges++; }
      if ((e.type === 'bribed' || e.type === 'bribe_raised') && e.seat !== human) {
        obs.bribes++;
        const top = before.bribes[e.set]?.who;
        if (top !== undefined && top !== e.seat && top !== human) obs.packOutbids++;
      }
      if (e.type === 'bailout') obs.bailouts.push(e.seat);
      if (e.type === 'reinforced') obs.reinforced.push({ seat: e.seat, price: e.price, castle: e.castle === true, ogre: before.config.housePrice });
      if (e.type === 'thief' && !isHuman && before.prompt?.kind === 'thief') {
        obs.thiefPrompts++;
        const legal = before.prompt.targets.map((t) => t.seat);
        if (legal.includes(human)) { obs.thiefHumanOffered++; if (e.target !== human) obs.thiefMissedHuman++; }
        if (!legal.includes(human) && e.target !== before.prompt.preferred) obs.thiefPackTargets++; // forced: the preferred target stays
      }
    }
  }, 6000, humanAi);
  obs.over = playResult(m) !== null;
  obs.m = m;
  return obs;
}

const all = []; // as shipped: no pack
for (const seed of BOSS_SEEDS) for (const pick of PICKS) all.push({ seed, pick, mode: 'random person', ...playBoss(seed, pick) });
for (const seed of BOSS_SEEDS) for (const pick of PICKS) all.push({ seed, pick, mode: 'ai person', ...playBoss(seed, pick, { humanAi: true }) });
// the same boards with the pack flag constructed: the dormant pack behavior
const packed = [];
for (const seed of BOSS_SEEDS) for (const pick of PICKS) packed.push({ seed, pick, mode: 'random person', ...playBoss(seed, pick, { pack: true }) });
// the person played by the AI policy: it owns sets, so rivals besiege, outbid and rob it
for (const seed of BOSS_SEEDS) for (const pick of PICKS) packed.push({ seed, pick, mode: 'ai person', ...playBoss(seed, pick, { pack: true, humanAi: true }) });

test('sample: 640 seeded boss-board matches (320 boards x person random or AI-played) across all three maps, each ran to a result (no deadlock or loop)', () => {
  assert.equal(all.length, 640);
  assert.equal(packed.length, 640);
  assert.deepEqual([...new Set(all.map((o) => o.mapId))].sort(), [...MAPS].sort());
  for (const o of [...all, ...packed]) assert.ok(o.over, `seed ${o.seed} pick ${o.pick} did not finish in ${o.steps} steps`);
  const steps = all.reduce((a, o) => a + o.steps, 0);
  console.log(`bossPack: ${all.length} boss matches (${all.filter((o) => o.mode === 'ai person').length} with an AI-played person), ${steps} steps, ${all.reduce((a, o) => a + o.sieges, 0)} rival sieges, ${all.reduce((a, o) => a + o.bribes, 0)} rival bribes, ${all.reduce((a, o) => a + o.thiefPrompts, 0)} rival thief picks`);
});

test('shipped: the pack switch is off, so no boss-board seat carries the pack flag and boss-board rivals besiege and outbid each other', () => {
  assert.equal(BOSS_PACK, false);
  for (const o of all) for (const p of o.m.game.players) assert.notEqual(o.m.game.config.seatMods?.[p.seat]?.pack, true, `seed ${o.seed} seat ${p.seat}`);
  const sieges = all.reduce((a, o) => a + o.sieges, 0), rivalOnRival = all.reduce((a, o) => a + o.packSieges, 0);
  const outbids = all.reduce((a, o) => a + o.packOutbids, 0);
  assert.ok(rivalOnRival >= 100, `${rivalOnRival} rival-on-rival sieges in ${all.length} matches (of ${sieges} rival sieges)`);
  assert.ok(outbids > 0, `${outbids} rival-on-rival outbids`);
  assert.ok(all.filter((o) => o.packSieges > 0).length >= 20, 'rival-on-rival sieges occur in many matches');
  assert.ok(all.reduce((a, o) => a + o.thiefMissedHuman, 0) > 0, 'a rival thief sometimes picks a rival over the person');
  console.log(`bossPack shipped: ${rivalOnRival} rival-on-rival sieges, ${outbids} rival-on-rival outbids in ${all.length} matches`);
});

test('pack: no pack member ever besieges a set owned by another pack member', () => {
  const sieges = packed.reduce((a, o) => a + o.sieges, 0);
  // with the pack, rivals almost never siege at all (only the person is a target); the control test below shows the same boards produce
  // hundreds of rival-on-rival sieges without the flag, so zero here is the rule at work and not a lack of chances
  assert.ok(sieges >= 1, `${sieges} rival sieges seen`);
  for (const o of packed) assert.equal(o.packSieges, 0, `seed ${o.seed} pick ${o.pick} ${o.mode}`);
});

test('pack: no pack member ever places a bribe that outbids another pack member\'s top bribe', () => {
  const bribes = packed.reduce((a, o) => a + o.bribes, 0);
  assert.ok(bribes >= 100, `only ${bribes} rival bribes seen`);
  for (const o of packed) assert.equal(o.packOutbids, 0, `seed ${o.seed} pick ${o.pick}`);
});

test('pack: the thief targets the person whenever the person is a legal target', () => {
  const offered = packed.reduce((a, o) => a + o.thiefHumanOffered, 0);
  assert.ok(offered >= 10, `only ${offered} thief picks offered the person`);
  for (const o of packed) { assert.equal(o.thiefMissedHuman, 0, `seed ${o.seed} pick ${o.pick}`); assert.equal(o.thiefPackTargets, 0, `seed ${o.seed} pick ${o.pick}: a thief hit a pack mate though it was not forced`); }
});

test('control: the same detectors DO fire on the shipped boards without the flag (the checks can see violations)', () => {
  let packSieges = 0, packOutbids = 0, missed = 0;
  for (const seed of BOSS_SEEDS.slice(0, 80)) {
    const o = playBoss(seed, 0, { humanAi: true });
    packSieges += o.packSieges; packOutbids += o.packOutbids; missed += o.thiefMissedHuman;
  }
  assert.ok(packSieges >= 100, `rivals besiege each other without the flag (${packSieges} in 80 matches)`);
  assert.ok(packOutbids > 0, 'rivals outbid each other without the flag');
  assert.ok(missed > 0, 'the thief sometimes picks a rival without the flag');
});

test('pack: the pack still plays against the person (rivals besiege the person and bribe against the person in seeded matches)', () => {
  assert.ok(packed.some((o) => o.sieges > 0), 'rivals besiege the person');
  assert.ok(packed.some((o) => o.thiefHumanOffered > 0), 'rivals rob the person');
});

test('boss bailout in seeded matches: only the boss is ever bailed out, at most once per match, never by another rule', () => {
  let bossBails = 0;
  for (const o of all) {
    assert.ok(o.bailouts.filter((x) => x === o.boss).length <= 1, `seed ${o.seed}: boss bailed out twice`);
    for (const seat of o.bailouts) assert.equal(seat, o.boss, `seed ${o.seed}: seat ${seat} (not the boss) was bailed out`);
    bossBails += o.bailouts.length;
  }
  assert.ok(bossBails >= 1, 'the bailout happened in at least one seeded match (' + bossBails + ')');
  console.log(`bossPack: ${bossBails} boss bailouts in ${all.length} matches (${RUN_ECONOMY.bossBailout} gold each)`);
});

test('boss price in seeded matches: Gorehorn buys ogres only at 3, Frostbight castles only at 2; everyone else at the normal price', () => {
  const seen = { forestOgre: 0, mountainCastle: 0 };
  for (const o of all) {
    for (const r of o.reinforced) {
      const isBoss = r.seat === o.boss;
      const castleNormal = 3;
      if (o.mapId === 'forest' && isBoss && !r.castle) { assert.equal(r.price, 3, `seed ${o.seed}`); seen.forestOgre++; continue; }
      if (o.mapId === 'mountain' && isBoss && r.castle) { assert.equal(r.price, 2, `seed ${o.seed}`); seen.mountainCastle++; continue; }
      if (r.castle) assert.equal(r.price, castleNormal, `seed ${o.seed} seat ${r.seat} castle`);
      else assert.equal(r.price, r.ogre, `seed ${o.seed} seat ${r.seat} ogre`);
    }
  }
  assert.ok(seen.forestOgre >= 5, `Gorehorn bought ${seen.forestOgre} ogres`);
  assert.ok(seen.mountainCastle >= 5, `Frostbight bought ${seen.mountainCastle} castles`);
  console.log(`bossPack: Gorehorn bought ${seen.forestOgre} ogres at 3, Frostbight bought ${seen.mountainCastle} castles at 2`);
});

test('seeded boss matches are deterministic: the same seed replays the same ending', () => {
  for (const seed of [3, 4, 5, 33, 100]) {
    const a = playBoss(seed, 0), b = playBoss(seed, 0);
    assert.equal(a.steps, b.steps);
    assert.deepEqual(a.m.game.players.map((p) => [p.coins, p.out === true]), b.m.game.players.map((p) => [p.coins, p.out === true]));
    assert.deepEqual(a.bailouts, b.bailouts);
  }
});

// ---------- constructed: no deadlock when the only targets are pack members ----------

/** A real boss board where `attacker` owns a reinforced set next to a set owned by `victim`, on `attacker`'s turn; null when the board has no such pair. */
function siegeScene(b, attacker, victim) {
  const g = clone(b.m.game);
  for (const a of boardSets(g)) for (const v of adjacentSets(g.spaces, a)) {
    if (!boardSets(g).includes(v)) continue;
    const x = clone(g);
    x.owners[a] = attacker; x.owners[v] = victim;
    x.reinforced = [...(x.reinforced ?? []), tilesOf(x, a)[0]];
    x.turn = attacker; x.step = 'await_action'; x.phase = 'main'; x.attacked = false; x.prompt = null;
    x.players[attacker].coins = 40; x.players[victim].coins = 40;
    if (siegeOptions(x, attacker).some((o) => o.to === v)) return { g: x, from: a, to: v };
  }
  return null;
}

test('pack: when the only siege targets are pack members the AI rolls instead (no siege, no throw, no loop), for every persona and skill', () => {
  let scenes = 0;
  for (const mapId of MAPS) {
    const b = packBossMatch(mapId);
    const [r1, r2] = b.rivals;
    for (const [attacker, victim] of [[b.boss, r1], [r1, b.boss], [r1, r2], [r2, r1]]) {
      const sc = siegeScene(b, attacker, victim);
      assert.ok(sc, `${mapId}: a siege scene exists`);
      scenes++;
      assert.ok(siegeOptions(sc.g, attacker).length >= 1, 'the engine offers the siege');
      for (const persona of ['balanced', 'bold', 'careful', 'cautious', 'warlord']) for (const skill of ['weak', 'average', 'sharp']) {
        const rng = createRng(0);
        for (let i = 0; i < 60; i++) {
          rng.setState(1000 + i * 977);
          const intent = chooseIntent(sc.g, attacker, persona, rng, skill);
          assert.notEqual(intent.type, 'siege', `${mapId} ${persona}/${skill} ${attacker}->${victim}`);
          assert.equal(intent.type, 'roll');
        }
      }
      // and the match keeps moving: stepAi applies the roll and the turn passes
      const m = { ...b.m, game: clone(sc.g) };
      const before = m.game.step;
      const acts = whoActs(m);
      assert.equal(acts.seat, attacker);
      const evs = stepAi(m);
      assert.ok(evs.length > 0 && !evs.some((e) => e.event.type === 'siege'));
      void before;
    }
  }
  assert.equal(scenes, 12);
});

test('pack: the person is still a siege target; when pack mates and the person are both options the pick is the person', () => {
  let seen = 0;
  for (const mapId of MAPS) {
    const b = packBossMatch(mapId);
    const [r1] = b.rivals;
    // attacker r1 owns A; pack mate (boss) owns an adjacent set; the person owns another set adjacent to A
    const g = clone(b.m.game);
    const sets = boardSets(g);
    outer: for (const a of sets) {
      const adj = adjacentSets(g.spaces, a).filter((x) => sets.includes(x));
      for (const v of adj) for (const h of adj) {
        if (v === h) continue;
        const x = clone(g);
        x.owners[a] = r1; x.owners[v] = b.boss; x.owners[h] = b.human;
        x.reinforced = [tilesOf(x, a)[0]];
        x.turn = r1; x.step = 'await_action'; x.phase = 'main'; x.attacked = false; x.prompt = null;
        for (const p of x.players) p.coins = 40;
        const opts = siegeOptions(x, r1);
        if (!(opts.some((o) => o.to === v) && opts.some((o) => o.to === h))) continue;
        for (const persona of ['bold', 'warlord']) for (let i = 0; i < 40; i++) {
          const rng = createRng(0); rng.setState(77 + i * 131);
          const it = chooseIntent(x, r1, persona, rng, 'sharp');
          assert.ok(it.type !== 'siege' || it.to === h, `${mapId}: sieges only the person`);
          if (it.type === 'siege') seen++;
        }
        break outer;
      }
    }
  }
  assert.ok(seen > 0, 'some siege on the person was chosen');
});

test('pack: bribe prompt with a pack mate on top is a pass; with the person on top the normal logic applies', () => {
  let passes = 0, outbidsOnPerson = 0;
  for (const mapId of MAPS) {
    const b = packBossMatch(mapId);
    const [r1] = b.rivals;
    const g = clone(b.m.game);
    const set = boardSets(g)[0];
    const tile = tilesOf(g, set)[0];
    for (const top of [b.boss, b.human]) {
      const x = clone(g);
      x.phase = 'bribe'; x.turn = r1; x.step = 'prompt';
      x.bribes[set] = { who: top, amount: 3 };
      for (const p of x.players) p.coins = 60;
      x.prompt = { kind: 'bribe', seat: r1, set, tile, price: 2, top: x.bribes[set], surcharge: 0, min: 4, max: 10 };
      for (const persona of ['balanced', 'bold', 'careful', 'cautious', 'warlord']) for (const skill of ['weak', 'average', 'sharp']) for (let i = 0; i < 30; i++) {
        const rng = createRng(0); rng.setState(5 + i * 313);
        const it = chooseIntent(x, r1, persona, rng, skill);
        if (top === b.boss) { assert.equal(it.type, 'pass', `${mapId} ${persona}/${skill}`); passes++; } else if (it.type === 'bribe') outbidsOnPerson++;
      }
    }
  }
  assert.ok(passes > 0);
  assert.ok(outbidsOnPerson > 0, 'the pack still outbids the person');
});

test('pack: a thief prompt that lists the person picks the person; a prompt without the person keeps the preferred target', () => {
  for (const mapId of MAPS) {
    const b = packBossMatch(mapId);
    const [r1, r2] = b.rivals;
    const base = clone(b.m.game);
    base.turn = r1; base.step = 'prompt'; base.phase = 'main';
    // the pack mate is listed FIRST (preferred), the person second
    base.prompt = { kind: 'thief', seat: r1, tile: 0, steal: 2, targets: [{ seat: b.boss, sets: 3, coins: 20 }, { seat: r2, sets: 2, coins: 20 }, { seat: b.human, sets: 0, coins: 5 }], preferred: b.boss };
    for (const persona of ['balanced', 'warlord']) for (const skill of ['weak', 'sharp']) {
      const rng = createRng(0); rng.setState(9);
      assert.deepEqual(chooseIntent(base, r1, persona, rng, skill), { type: 'thief', target: b.human });
    }
    const forced = clone(base);
    forced.prompt = { ...base.prompt, targets: [{ seat: b.boss, sets: 3, coins: 20 }, { seat: r2, sets: 2, coins: 20 }], preferred: b.boss };
    const rng = createRng(0); rng.setState(9);
    assert.deepEqual(chooseIntent(forced, r1, 'balanced', rng, 'sharp'), { type: 'thief', target: b.boss }, 'forced: no non-pack target, preferred stays');
  }
  void thiefTargets; void applyIntent;
});

test('non-boss boards: the AI event streams are identical to the last commit before the boss work except for the treasure die and the gauntlet rich rival (560 matches pinned)', () => {
  const seeds = Array.from({ length: 60 }, (_, i) => i + 1);
  // The hash covers real run boards (boards 1-5 of two routes), and matchSetup now puts the treasure table on all of them, so each lucky landing
  // draws one extra die and the stream changes. With the table switched off the stream is byte-identical to e687fdc (the previous commit before the boss work):
  // the treasure die is the ONLY difference. The table is emptied on the shared object for the one call and restored in finally.
  const saved = [...RUN_ECONOMY.treasureTable];
  let off;
  try { RUN_ECONOMY.treasureTable.length = 0; off = nonBossStreamHash(seeds); } finally { RUN_ECONOMY.treasureTable.push(...saved); }
  assert.deepEqual([...RUN_ECONOMY.treasureTable], [1, 1, 1, 2, 2, 3]);
  assert.equal(off.matches, 560);
  // Re-pinned for the owner decision of 2026-12-17 (forced second Chain Swing; the web/e687fdc engine ends the step instead): off steps 21783 -> 21790,
  // off hash 4b863a6d... -> bad8ff5a...; shipped steps 22089 -> 22124, hash 41305859... -> 2154ea03.... Verified sound: with landChained's chained-swing
  // branch disabled in a scratch copy of scripts/core, the OLD pins (21783/4b863a6d..., 22089/41305859...) pass exactly, so chained swings are the only change.
  // Re-pinned again for cf86c8b (swing across on for every run board): off steps 21790 -> 21737, hash bad8ff5a... -> 37865ecc...; shipped steps 22124 -> 22115,
  // hash 2154ea03... -> 81b82d63.... Verified: in a scratch copy of scripts/core with BASE_RULES.swingAcross put back to false (boards 7, 8 and the lesson keep their own true),
  // the previous pins (21790/bad8ff5a..., 22124/2154ea03...) pass exactly, so swing across on boards 1-6 is the only change.
  assert.equal(off.steps, 21737);
  assert.equal(off.hash, '37865ecc2d5f9348801c68f9726c8772f075a167d9c02381ca2ff6aa57443c67');
  // as shipped (treasure roll on): re-pinned when the treasure roll landed
  const r = nonBossStreamHash(seeds);
  assert.equal(r.matches, 560);
  assert.equal(r.steps, 22115);
  assert.equal(r.hash, '81b82d637ba1406f9d3c55b7a86f1beef7643a41ac90143655959b0567a0aa5d');
});

test('no board carries the pack flag as shipped; a constructed pack config flags exactly the non-human seats', () => {
  assert.equal(BOSS_PACK, false);
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    const s = runAtBoss(seed);
    const g = buildMatch(s, 0).game;
    for (const p of g.players) assert.notEqual(g.config.seatMods?.[p.seat]?.pack, true, `boss board ${p.name}`);
    // the constructed flag lands exactly on the non-human seats (what the switch would do) and on nothing else
    const gp = addPack(buildMatch(s, 0)).game;
    for (const p of gp.players) assert.equal(gp.config.seatMods[p.seat].pack === true, p.isAi, `${p.name}`);
  }
  // non-boss boards never carried the flag either
  for (const seed of [1, 2, 3]) for (const st of runBoards(seed)) {
    const g = buildMatch(st, 0).game;
    for (const p of g.players) assert.notEqual(g.config.seatMods?.[p.seat]?.pack, true, `seed ${seed} board ${st.boardIndex}`);
  }
});
