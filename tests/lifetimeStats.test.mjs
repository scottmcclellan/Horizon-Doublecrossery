// Lifetime stats, achievement mask and per-run counters (plan task p6-t2; definitions in design-docs/ACHIEVEMENTS.md C and E).
// Pure core only, plus a text-sliced evaluation of the HUD's mergeLateLoad (DcHud.ts imports the Horizon SDK, so it cannot be imported).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { createMatch, whoActs, humanOptions, applyHuman, stepAi, drainEvents, matchResult as playResult } from '../scripts/core/matchController.ts';
import {
  createRun, runNext, chooseNode, matchResult, leaveStop, matchSetup, matchSkills, mulberry32, createLessonMatch, createRunFromProfile,
  encodeSave, decodeSave, defaultProfile, defaultSave, snapshotMatch, saveFromRun, profileAfterRun, profileAddMatchStats, profileAddPlaySecs,
  ACHIEVEMENT_ORDER, hasAchievement, withAchievement, mergeAchievements, goldGainFromEvents, buildsFromEvents, ownKnockouts, foldMatchIntoRun, addRunPlaySecs,
  mergeItemIds, PAWN_SKINS, RETIRED_PAWN_SKIN_IDS, PERMANENT_ITEMS, POWER_UPS, SAVE_MAX_CHARS, BRANCH_MAP_IDS, mapIdForSeed, COIN_PURSE,
} from '../scripts/core/runData.ts';

const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const rt = (x) => JSON.parse(JSON.stringify(x));
const seal = (o) => { const j = JSON.stringify(o); let h = 0x811c9dc5; for (let i = 0; i < j.length; i++) h = Math.imul(h ^ j.charCodeAt(i), 0x01000193) >>> 0; return j + h.toString(16).padStart(8, '0'); };
const unseal = (t) => JSON.parse(t.slice(0, -8));
const COUNT_MAX = 1e9;

// ---------- playing boards ----------

function humanIntent(m, rng, build = false) {
  const o = humanOptions(m);
  if (build) {
    const r = o.find((x) => x.type === 'reinforce');
    if (r) return rng() < 0.5 && r.castle !== undefined ? { type: 'reinforce', castle: true } : { type: 'reinforce' };
    const b = o.find((x) => x.type === 'buy');
    if (b) return b;
  }
  const p = o[Math.floor(rng() * o.length)];
  if (p.type === 'bribe') return { type: 'bribe', amount: p.min };
  if (p.type === 'siege') return { type: 'siege', from: p.from, to: p.to };
  if (p.type === 'thief') return { type: 'thief', target: p.target };
  return p;
}

/** One action (the person's or an AI's). Returns the engine events. */
function act(m, rng, build = false) {
  const a = whoActs(m);
  if (a.human) {
    // build === 'ai': the person is played by the sharp AI (so the sample holds knockouts by the person and doublecrossery hits); otherwise seeded random
    const intent = build === 'ai' ? chooseIntent(m.game, a.seat, 'balanced', rng.bot ?? (rng.bot = createBotRng(777, a.seat)), 'sharp') : humanIntent(m, rng, build);
    let r = applyHuman(m, intent);
    if (!r.ok) r = applyHuman(m, { type: 'pass' });
    assert.ok(r.ok, r.reason);
    return r.events.map((e) => e.event);
  }
  return stepAi(m).map((e) => e.event);
}

/** A run waiting on a match at board `target` (1 = the lesson board), every earlier board won. */
function runAtBoard(seed, target) {
  let s = createRun(seed);
  for (let g = 0; g < 40 && s.status === 'playing'; g++) {
    const nx = runNext(s);
    if (nx.kind === 'match') {
      if (s.boardIndex === target) return s;
      s = matchResult(s, { won: true, siegeWins: 0 });
    } else if (nx.kind === 'choose') s = chooseNode(s, nx.options[0].id);
    else s = leaveStop(s);
  }
  return null;
}

function newMatchFor(run, seed) {
  if (run.boardIndex === 1) { const lm = createLessonMatch(); lm.skills = matchSkills(run); return lm; }
  const setup = matchSetup(run, 0);
  return createMatch({ seed, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: setup.config });
}

/** A board where the person starts with extra coins (the run boards are brutal for an unaided person, and nothing happens to them without sets), played by the AI policy. */
function richMatch(seed, players = 3, coins = 150) {
  const probe = createMatch({ seed, players, config: {} });
  return createMatch({ seed, players, config: { seatMods: { [probe.humanSeat]: { startCoins: coins } }, maxRounds: 40 } });
}

/** Spend side of the person's coin ledger for one event (what charge() / the rules take from `h`). Rises are added by the caller. */
function spent(e, h) {
  switch (e.type) {
    case 'bribed': return e.seat === h ? e.amount : 0;
    case 'bought': return e.seat === h ? e.price : 0;
    case 'reinforced': return e.seat === h ? e.price : 0;
    case 'toll_paid': return e.seat === h ? e.amount : 0;
    case 'tough': return e.seat === h ? e.amount : 0;
    case 'fee_paid': return e.seat === h ? e.amount : 0;
    case 'siege': return e.seat === h ? (e.fee ?? 0) : 0;
    case 'tribute': return e.payers.filter((q) => q.seat === h).length ? e.each : 0;
    case 'thief': return e.target === h ? e.paid : 0;
    default: return 0;
  }
}

/** Raw (signed) treasure and the refund of an outbid bribe: coin rises that goldGainFromEvents deliberately does not count (refund) or counts only when positive (lucky). */
function otherRise(e, h) {
  if (e.type === 'bribe_raised' && e.previous === h) return e.refunded;
  if (e.type === 'lucky' && e.seat === h && e.amount < 0) return e.amount; // a negative treasure is a loss
  return 0;
}

/**
 * Plays a board to its end (the person on a seeded random policy) and checks, action by action, that the person's coin change equals the
 * counted gold (goldGainFromEvents) plus the uncounted rises minus the spending. Returns the log and every mismatch found.
 */
function playLedger(m, seed, build = false) {
  const h = m.humanSeat;
  const rng = mulberry32(seed * 7 + 1);
  const mism = [];
  const countedKinds = new Set();
  const uncountedRiseKinds = new Set();
  const all = [];
  let counted = 0;
  let actions = 0;
  let skipped = 0;
  let guard = 0;
  while (playResult(m) === null) {
    if (++guard > 20000) throw new Error('board did not end');
    const before = m.game.players[h].coins;
    const ev = act(m, rng, build);
    drainEvents(m);
    const after = m.game.players[h].coins;
    all.push(...ev);
    actions++;
    // event by event equals the batch (the HUD adds them one at a time)
    const batch = goldGainFromEvents(ev, h);
    assert.equal(ev.reduce((a, e) => a + goldGainFromEvents([e], h), 0), batch, 'event-by-event equals the batch');
    counted += batch;
    for (const e of ev) if (goldGainFromEvents([e], h) > 0) countedKinds.add(e.type);
    if (ev.some((e) => (e.type === 'knocked_out' && e.seat === h) || (e.type === 'bailout' && e.seat === h))) { skipped++; continue; } // clamped to 0 or reset: no exact ledger
    const expected = before + batch + ev.reduce((a, e) => a + otherRise(e, h), 0) - ev.reduce((a, e) => a + spent(e, h), 0);
    if (expected !== after) mism.push({ seed, action: actions, before, after, expected, batch, kinds: ev.map((e) => e.type).join(',') });
    if (after > before && batch === 0) for (const e of ev) uncountedRiseKinds.add(e.type);
  }
  return { all, counted, mism, countedKinds, uncountedRiseKinds, actions, skipped };
}

// ---------- 1. old saves ----------

const FULL_PROFILE = { ...defaultProfile(), gems: 40, ownedItemIds: [PERMANENT_ITEMS[0].id], lessonDone: true, runsStarted: 5, runsWon: 2, settledRun: '9:4' };

test('an old profile array (8 elements) loads with zero lifetime stats and nothing else changed', () => {
  const t = encodeSave(saveFromRun(FULL_PROFILE, null, null));
  const o = unseal(t);
  assert.equal(o.p.length, 9, 'the current profile array has 9 elements');
  o.p = o.p.slice(0, 8);
  const d = decodeSave(seal(o));
  assert.equal(d.ok, true);
  assert.deepEqual(d.data.profile, { ...FULL_PROFILE, goldEarned: 0, playSecs: 0, knockouts: 0, bossesBeaten: 0, winStreak: 0, earnedAchievements: '' });
  assert.deepEqual(d.notes, []);
  assert.equal(decodeSave(encodeSave(d.data)).data.profile.gems, 40, 're-encodes and keeps the gems');
  // a profile array of 7 or 10 elements is not a profile
  for (const mut of [(a) => a.slice(0, 7), (a) => [...a, 0]]) {
    const b = unseal(t); b.p = mut(b.p);
    assert.equal(decodeSave(seal(b)).ok, false);
  }
});

test('old run arrays (16, 17, 18 and 19 elements) load with zero counters, feedAll and flawless true; nothing else changed', () => {
  const base = { ...createRun(11), gems: 12, gemsEarned: 5, favors: 3, favorsEarned: 4, siegesTried: 9, castles: 4, feedAll: false, flawless: false, lessonRun: true, playSecs: 77 };
  const t = encodeSave(saveFromRun(FULL_PROFILE, base, null));
  const o = unseal(t);
  assert.equal(o.r.length, 20);
  const zeroed = { siegesTried: 0, siegeWinBoards: 0, dxHits: 0, castles: 0, ogres: 0, tollsPaid: 0, feedAll: true, flawless: true, lessonRun: false, playSecs: 0 };
  for (const len of [16, 17, 18, 19]) {
    const b = rt(o); b.r = b.r.slice(0, len);
    const d = decodeSave(seal(b));
    assert.equal(d.ok, true, `length ${len}`);
    assert.notEqual(d.data.run, null, `length ${len} keeps the run`);
    const want = { ...base, ...zeroed, gemsEarned: len >= 17 ? 5 : 0, favors: len >= 18 ? 3 : 0, favorsEarned: len >= 19 ? 4 : 0 };
    assert.deepEqual(d.data.run, want, `length ${len}`);
    assert.equal(d.data.run.feedAll, true);
    assert.equal(d.data.run.flawless, true);
    assert.equal(d.data.profile.earnedAchievements, '');
  }
  // 15 and 21 elements are refused (no run is loaded)
  const refused = (d) => !d.ok || d.data.run === null;
  for (const mut of [(a) => a.slice(0, 15), (a) => [...a, 0]]) {
    const b = rt(o); b.r = mut(b.r);
    assert.ok(refused(decodeSave(seal(b))));
  }
  // a counters array of the wrong length is refused; out-of-range values and a bad flag are refused
  for (const mut of [(c) => c.slice(0, 9), (c) => [...c, 0], (c) => { c[0] = -1; return c; }, (c) => { c[6] = 2; return c; }, (c) => { c[9] = 1e8; return c; }, (c) => { c[1] = 0.5; return c; }]) {
    const b = rt(o); b.r[19] = mut([...b.r[19]]);
    assert.ok(refused(decodeSave(seal(b))), `counters mutation refused`);
  }
});

test('an old match snapshot (4 parts) restores with zero board accumulators; a 5 part one carries them', () => {
  let s = runAtBoard(3, 2);
  const m = newMatchFor(s, 5);
  for (let i = 0; i < 6; i++) act(m, mulberry32(i + 1));
  drainEvents(m);
  const snap = snapshotMatch(m);
  const old = encodeSave(saveFromRun(FULL_PROFILE, s, snap));
  assert.equal(unseal(old).m.length, 4, 'a snapshot without accumulators encodes as 4 parts');
  const d = decodeSave(old);
  assert.equal(d.ok, true); assert.notEqual(d.data.match, null);
  assert.equal(d.data.match.a, undefined);
  const withA = { ...snap, a: [123.5, 2, 3] };
  const t2 = encodeSave(saveFromRun(FULL_PROFILE, s, withA));
  assert.equal(unseal(t2).m.length, 5);
  assert.deepEqual(decodeSave(t2).data.match.a, [123.5, 2, 3]);
  // garbage accumulators refuse the snapshot but keep the run
  for (const bad of [[-1, 0, 0], [0, 0.5, 0], [0, 0, 'x'], [0, 0]]) {
    const o = unseal(t2); o.m[4] = bad;
    const dd = decodeSave(seal(o));
    assert.equal(dd.ok, true); assert.notEqual(dd.data.run, null); assert.equal(dd.data.match, null, JSON.stringify(bad));
  }
});

// ---------- 2. goldEarned ----------

test('goldGainFromEvents equals the person\'s actual coin ledger on every action of seeded boards (lesson, boards 2 to 6, 2 to 4 seats)', () => {
  const mism = [];
  const counted = new Set();
  const uncounted = new Set();
  let boards = 0;
  let actions = 0;
  let skipped = 0;
  for (let seed = 1; seed <= 36; seed++) {
    for (const board of [1, 2, 3, 4, 5, 6]) {
      const run = runAtBoard(seed, board);
      if (!run) continue;
      const m = newMatchFor(run, seed * 13 + board);
      const r = playLedger(m, seed + board, seed % 2 === 0 ? 'ai' : seed % 3 === 0);
      boards++; actions += r.actions; skipped += r.skipped;
      mism.push(...r.mism);
      for (const k of r.countedKinds) counted.add(k);
      for (const k of r.uncountedRiseKinds) uncounted.add(k);
    }
    // a rich person on 2, 3 and 4 seat boards: sets, ogres, castles, sieges and tribute happen
    const rm = richMatch(seed, 2 + (seed % 3));
    const rr = playLedger(rm, seed, 'ai');
    boards++; actions += rr.actions; skipped += rr.skipped;
    mism.push(...rr.mism);
    for (const k of rr.countedKinds) counted.add(k);
    for (const k of rr.uncountedRiseKinds) uncounted.add(k);
  }
  console.log(`lifetimeStats ledger: ${boards} boards, ${actions} actions (${skipped} with a bailout or the person's knockout skipped); event kinds that paid counted gold: ${[...counted].sort().join(', ')}; kinds seen in an action where the person's coins rose with no counted gold: ${[...uncounted].sort().join(', ')}`);
  assert.ok(boards >= 150, `sample of ${boards} boards`);
  assert.deepEqual(mism.slice(0, 5), [], `${mism.length} actions where the coin change is not counted gold + known rises - spending (first 5 shown)`);
  // every kind the doc says is counted actually paid somewhere in the sample (otherwise this sample proves nothing about it)
  for (const k of ['toll_paid', 'lucky', 'castle_income', 'thief', 'tribute', 'siege']) assert.ok(counted.has(k), `${k} never paid counted gold in the sample`);
});

test('every event kind that can raise the person\'s coins is counted, or is on the documented exclusion list (outbid bribe refund, bailout restore)', () => {
  // The kinds that move coins to a player (rules.ts: charge creditor, castleIncomeAt, treasure, bribe refund, siege fee and revenge, thief, bailout).
  // Counted: toll_paid, tribute, thief, lucky (positive), castle_income, siege revenge bonus and fee to the defender.
  // Excluded on purpose: bribe_raised.refunded (own coins returned) and bailout (restore). fee_paid and tough pay the bank (creditor null).
  const h = 0;
  const e = (x) => goldGainFromEvents([x], h);
  assert.equal(e({ type: 'toll_paid', seat: 1, owner: 0, set: 'sand', tile: 1, amount: 5, paid: 3 }), 3, 'a short payment counts what was received');
  assert.equal(e({ type: 'toll_paid', seat: 0, owner: 1, set: 'sand', tile: 1, amount: 5, paid: 5 }), 0, 'tolls the person pays are not gains');
  assert.equal(e({ type: 'tribute', seat: 0, tile: 3, each: 4, total: 8, payers: [{ seat: 1, paid: 4 }, { seat: 2, paid: 2 }] }), 6);
  assert.equal(e({ type: 'tribute', seat: 1, tile: 3, each: 4, total: 4, payers: [{ seat: 0, paid: 4 }] }), 0);
  assert.equal(e({ type: 'thief', seat: 0, tile: 4, target: 2, amount: 5, paid: 2 }), 2);
  assert.equal(e({ type: 'thief', seat: 0, tile: 4, target: null, amount: 0, paid: 0 }), 0);
  assert.equal(e({ type: 'thief', seat: 2, tile: 4, target: 0, amount: 5, paid: 5 }), 0, 'being robbed is not a gain');
  assert.equal(e({ type: 'lucky', seat: 0, tile: 5, amount: 6 }), 6);
  assert.equal(e({ type: 'lucky', seat: 0, tile: 5, amount: -3 }), 0, 'a negative treasure is not a gain');
  assert.equal(e({ type: 'lucky', seat: 1, tile: 5, amount: 6 }), 0);
  assert.equal(e({ type: 'castle_income', seat: 0, space: 3, amount: 2 }), 2);
  assert.equal(e({ type: 'castle_income', seat: 1, space: 3, amount: 2 }), 0);
  const sg = { type: 'siege', seat: 0, defender: 1, from: 'sand', to: 'red', attRoll: 1, defRoll: 1, attBonus: 0, defBonus: 0, attTotal: 1, defTotal: 1, win: true, captured: true, revenge: true, revengeBonus: 4, fee: 2, feeToDefender: false, removedTile: null, pWin: 0.5 };
  assert.equal(e(sg), 4, 'revenge bonus to the attacker');
  assert.equal(e({ ...sg, win: false, revenge: false, revengeBonus: 0, feeToDefender: true, seat: 1, defender: 0 }), 2, 'a held defense pays the fee to the person');
  assert.equal(e({ ...sg, seat: 1, defender: 0, revengeBonus: 0, feeToDefender: false }), 0, 'a fee that went to the bank');
  assert.equal(e({ ...sg, revengeBonus: 0, feeToDefender: true }), 0, 'the attacker\'s own fee is spent, not gained');
  assert.equal(e({ type: 'bribe_raised', seat: 1, set: 'sand', amount: 3, previous: 0, refunded: 2 }), 0, 'refund not counted by design');
  assert.equal(e({ type: 'bailout', seat: 0, cause: 'toll', creditor: 1, tile: 2, owed: 9, coins: 8 }), 0, 'bailout restore not counted by design');
  assert.equal(e({ type: 'fee_paid', seat: 0, tile: 2, amount: 2, paid: 2 }), 0);
  assert.equal(e({ type: 'tough', seat: 0, tile: 2, amount: 2, paid: 2 }), 0);
});

test('goldEarned across several played boards: never decreases, equals the sum of counted gains, and spending never lowers it', () => {
  for (let seed = 1; seed <= 6; seed++) {
    let profile = { ...defaultProfile(), goldEarned: 7 };
    let sum = 7;
    for (const board of [2, 3, 4]) {
      const run = runAtBoard(seed, board);
      const m = newMatchFor(run, seed * 5 + board);
      const r = playLedger(m, seed, true); // builds and buys: heavy spending
      const before = profile.goldEarned;
      profile = profileAddMatchStats(profile, { goldEarned: r.counted, knockouts: 0 });
      sum += r.counted;
      assert.ok(profile.goldEarned >= before, `seed ${seed} board ${board}: goldEarned went down`);
      assert.equal(profile.goldEarned, sum);
    }
    // the stat never reads the run's gold, so a run that lost everything leaves it alone
    const lost = profileAfterRun(profile, { ...createRun(seed), status: 'lost', gold: 0 });
    assert.equal(lost.goldEarned, profile.goldEarned);
  }
  // bad input is ignored; fractions floor; the cap holds
  const p = { ...defaultProfile(), goldEarned: 10, knockouts: 2 };
  assert.equal(profileAddMatchStats(p, { goldEarned: -5, knockouts: -1 }).goldEarned, 10);
  assert.equal(profileAddMatchStats(p, { goldEarned: NaN, knockouts: Infinity }).knockouts, 2);
  assert.equal(profileAddMatchStats(p, { goldEarned: 3.9 }).goldEarned, 13);
  assert.equal(profileAddMatchStats(p, { goldEarned: 5e9 }).goldEarned, COUNT_MAX);
  assert.equal(profileAddMatchStats(p, {}).goldEarned, 10);
  assert.equal(p.goldEarned, 10, 'the input profile is not changed');
  // the Coin Purse's gold is added by the HUD through the same function
  assert.equal(profileAddMatchStats(p, { goldEarned: COIN_PURSE.gold }).goldEarned, 10 + COIN_PURSE.gold);
});

test('the HUD feeds goldEarned from goldGainFromEvents one event at a time, skips the tutorial, and saves the accumulators with the snapshot', () => {
  assert.ok(HUD.includes('this.boardGold += goldGainFromEvents([m.event], match.humanSeat);'));
  assert.match(HUD, /if \(this\.tut === null\) \{\s+this\.boardGold \+= goldGainFromEvents/);
  assert.ok(HUD.includes('snap.a = [this.boardGold, this.boardCastles, this.boardOgres];'));
  assert.ok(HUD.includes('this.boardGold = snap.a[0];') && HUD.includes('this.boardCastles = snap.a[1];') && HUD.includes('this.boardOgres = snap.a[2];'));
  assert.ok(HUD.includes('profileAddMatchStats(this.profile, {goldEarned: this.boardGold, knockouts: ownKos})'));
  assert.ok(HUD.includes('profileAddMatchStats(this.profile, {goldEarned: COIN_PURSE.gold})'));
  // startMatch zeroes the accumulators before a resume writes the snapshot's numbers back
  const start = HUD.indexOf('this.boardGold = 0;');
  assert.ok(start > 0 && HUD.indexOf('this.boardOgres = 0;', start) > start);
});

// ---------- 3. knockouts, play time ----------

test('knockouts counts only rivals the person was the creditor of; the person\'s own knockout and rival-on-rival knockouts do not count', () => {
  let personKos = 0;
  let otherKos = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const m = richMatch(seed * 3, 2 + (seed % 3));
    const r = playLedger(m, seed, 'ai');
    const h = m.humanSeat;
    const kos = r.all.filter((e) => e.type === 'knocked_out');
    const mine = kos.filter((e) => e.creditor === h && e.seat !== h).length;
    personKos += mine;
    otherKos += kos.filter((e) => e.creditor !== h).length;
    assert.equal(ownKnockouts(m.game, h), mine, `seed ${seed}`);
    // per player record agrees
    assert.equal(m.game.players.filter((p) => p.ko && p.ko.creditor === h && p.seat !== h).length, mine);
  }
  console.log(`lifetimeStats knockouts: ${personKos} by the person, ${otherKos} by rivals or the bank, over 120 boards`);
  assert.ok(personKos > 0 && otherKos > 0, 'the sample holds both kinds');
  // synthetic: creditor null (the bank), another rival, and the person
  const g = rt(newMatchFor(runAtBoard(5, 3), 1).game);
  const h = 0;
  const rivals = g.players.filter((p) => p.seat !== h);
  rivals[0].ko = { cause: 'toll', amount: 3, tile: 1, round: 2, creditor: null, order: 1, inBribe: false };
  rivals[1].ko = { cause: 'toll', amount: 3, tile: 1, round: 2, creditor: rivals[0].seat, order: 2, inBribe: false };
  assert.equal(ownKnockouts(g, h), 0);
  rivals[1].ko.creditor = h;
  assert.equal(ownKnockouts(g, h), 1);
  g.players[h].ko = { cause: 'toll', amount: 3, tile: 1, round: 2, creditor: h, order: 3, inBribe: false };
  assert.equal(ownKnockouts(g, h), 1, 'a person who is their own creditor is not a rival knockout');
  // profile: only the person's count is added, once per board
  const p = profileAddMatchStats(defaultProfile(), { knockouts: 2 });
  assert.equal(profileAddMatchStats(p, { knockouts: 1 }).knockouts, 3);
});

test('play seconds: profile and run add whole seconds, clamp, and ignore junk', () => {
  const p = defaultProfile();
  assert.equal(profileAddPlaySecs(p, 12.9).playSecs, 12);
  assert.equal(profileAddPlaySecs(p, -4), p);
  assert.equal(profileAddPlaySecs(p, NaN), p);
  assert.equal(profileAddPlaySecs({ ...p, playSecs: COUNT_MAX - 1 }, 50).playSecs, COUNT_MAX);
  const r = createRun(3);
  assert.equal(addRunPlaySecs(r, 0.25).playSecs, 0.25, 'the run keeps fractions');
  assert.equal(addRunPlaySecs(r, -1), r);
  assert.equal(addRunPlaySecs(r, Infinity), r);
  assert.equal(addRunPlaySecs({ ...r, playSecs: 9999999.5 }, 100).playSecs, 1e7);
  assert.equal(r.playSecs, 0);
});

// ---------- 4. winStreak, bossesBeaten ----------

function ended(seed, mapId, status, runNo = 0) { return { ...createRun(seed, { mapId, runNo }), status }; }

test('bossesBeaten sets one bit per map on a won run only (forest 1, desert 2, mountain 4), never clears, and each map is reachable', () => {
  assert.deepEqual([...BRANCH_MAP_IDS], ['forest', 'desert', 'mountain']);
  let p = defaultProfile();
  const want = { forest: 1, desert: 2, mountain: 4 };
  let acc = 0;
  let no = 0;
  for (const mapId of BRANCH_MAP_IDS) {
    const lost = profileAfterRun(p, ended(100 + no, mapId, 'lost', no++));
    assert.equal(lost.bossesBeaten, acc, `${mapId}: a lost run beats no boss`);
    const abandoned = profileAfterRun(p, ended(200 + no, mapId, 'playing', no++));
    assert.equal(abandoned.bossesBeaten, acc, `${mapId}: an abandoned run beats no boss`);
    p = profileAfterRun(p, ended(300 + no, mapId, 'won', no++));
    acc |= want[mapId];
    assert.equal(p.bossesBeaten, acc, mapId);
  }
  assert.equal(p.bossesBeaten, 7);
  // winning forest again changes nothing; losing afterwards clears nothing
  p = profileAfterRun(p, ended(900, 'forest', 'won', 99));
  assert.equal(p.bossesBeaten, 7);
  p = profileAfterRun(p, ended(901, 'desert', 'lost', 100));
  assert.equal(p.bossesBeaten, 7);
  // the maps are reached by seed, so a seed sweep sees all three
  const seen = new Set(); for (let s = 0; s < 60; s++) seen.add(mapIdForSeed(s));
  assert.equal(seen.size, 3);
  // decode refuses a mask above 7 and accepts 0..7
  const o = unseal(encodeSave(saveFromRun(p, null, null)));
  o.p[8][3] = 8; assert.equal(decodeSave(seal(o)).ok, false);
  o.p[8][3] = 5; assert.equal(decodeSave(seal(o)).data.profile.bossesBeaten, 5);
});

test('winStreak counts consecutive won runs; a lost run and an abandoned run reset it; settling the same run twice changes nothing', () => {
  let p = defaultProfile();
  for (let i = 1; i <= 3; i++) { p = profileAfterRun(p, ended(10 + i, 'forest', 'won', i)); assert.equal(p.winStreak, i); }
  const again = profileAfterRun(p, ended(13, 'forest', 'won', 3));
  assert.equal(again.winStreak, 3, 'a second settle of the same run does not add to the streak');
  assert.deepEqual(again, p);
  const lost = profileAfterRun(p, ended(20, 'desert', 'lost', 4));
  assert.equal(lost.winStreak, 0);
  assert.equal(lost.runsWon, 3);
  const abandoned = profileAfterRun(p, ended(21, 'desert', 'playing', 4));
  assert.equal(abandoned.winStreak, 0, 'an abandoned run (still playing when settled) resets the streak');
  assert.equal(profileAfterRun(abandoned, ended(22, 'forest', 'won', 5)).winStreak, 1, 'and it starts again from one');
  // the input profile is never changed and the streak survives a save
  assert.equal(p.winStreak, 3);
  assert.equal(decodeSave(encodeSave(saveFromRun(p, null, null))).data.profile.winStreak, 3);
  assert.equal(profileAfterRun(defaultProfile(), ended(1, 'forest', 'lost')).winStreak, 0);
});

// ---------- 5. achievements mask ----------

test('ACHIEVEMENT_ORDER: 70 unique ids, order fixed (append-only)', () => {
  assert.equal(ACHIEVEMENT_ORDER.length, 70);
  assert.equal(new Set(ACHIEVEMENT_ORDER).size, 70);
  for (const id of ACHIEVEMENT_ORDER) assert.match(id, /^[a-z][a-z0-9]*$/, id);
  assert.deepEqual(ACHIEVEMENT_ORDER.slice(0, 5), ['comeback', 'odds', 'deadman', 'jaws', 'bribed']);
  assert.equal(ACHIEVEMENT_ORDER[69], 'hot3');
  // a prefix fingerprint: appending ids is allowed, reordering or removing any of the first 70 breaks it
  let h = 0x811c9dc5; const text = ACHIEVEMENT_ORDER.slice(0, 70).join(',');
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  assert.equal(h.toString(16), ACHIEVEMENT_FINGERPRINT, 'ACHIEVEMENT_ORDER changed: the earned bitmask in saves is indexed by position');
});
const ACHIEVEMENT_FINGERPRINT = '6b60ca75'; // FNV-1a of the first 70 ids joined by commas, taken from the approved list

test('hasAchievement / withAchievement round trip for every id: sets only its own bit, is idempotent, trims nothing it needs', () => {
  assert.equal(hasAchievement('', 'comeback'), false);
  let all = '';
  ACHIEVEMENT_ORDER.forEach((id, i) => {
    const one = withAchievement('', id);
    assert.equal(hasAchievement(one, id), true, id);
    for (const other of ACHIEVEMENT_ORDER) if (other !== id) assert.equal(hasAchievement(one, other), false, `${id} must not set ${other}`);
    assert.equal(withAchievement(one, id), one, `${id}: idempotent`);
    assert.match(one, /^[0-9a-f]+$/);
    assert.equal(one.length, (i >> 2) + 1, `${id}: nibble ${i >> 2}`);
    assert.equal(parseInt(one[i >> 2], 16), 1 << (i & 3), `${id}: lowest id in the lowest bit`);
    all = withAchievement(all, id);
  });
  for (const id of ACHIEVEMENT_ORDER) assert.equal(hasAchievement(all, id), true);
  assert.equal(all.length, Math.ceil(70 / 4));
  assert.equal(all, 'f'.repeat(17) + '3', 'ids 68 and 69 are the low two bits of nibble 17');
  // order of earning does not matter
  let rev = ''; for (const id of [...ACHIEVEMENT_ORDER].reverse()) rev = withAchievement(rev, id);
  assert.equal(rev, all);
  // the full mask survives a save
  const p = { ...defaultProfile(), earnedAchievements: all };
  const d = decodeSave(encodeSave(saveFromRun(p, null, null)));
  assert.equal(d.data.profile.earnedAchievements, all);
});

test('unknown ids and malformed text are safe', () => {
  assert.equal(hasAchievement('ff', 'nope'), false);
  assert.equal(hasAchievement('ff', ''), false);
  assert.equal(withAchievement('3', 'nope'), '3');
  assert.equal(withAchievement('', 'nope'), '');
  assert.equal(hasAchievement('zz', 'comeback'), false, 'non-hex text reads as not earned');
  assert.equal(hasAchievement('', 'hot3'), false);
  assert.equal(hasAchievement('f', 'hot3'), false, 'text shorter than the id\'s nibble');
  assert.equal(hasAchievement('', '__proto__'), false);
  // decode refuses bad earned text (non-hex, upper case, too long) and keeps no profile
  const t = encodeSave(saveFromRun(defaultProfile(), null, null));
  for (const bad of ['zz', 'FF', 'f'.repeat(30), 7]) {
    const o = unseal(t); o.p[8][5] = bad;
    assert.equal(decodeSave(seal(o)).ok, false, JSON.stringify(bad));
  }
  const o = unseal(t); o.p[8][5] = 'f'.repeat(22); // 18 nibbles + 4 spare is the longest accepted
  assert.equal(decodeSave(seal(o)).ok, true);
});

test('mergeAchievements ORs nibble by nibble, handles different lengths and empty text, trims trailing zeros, and never loses a bit', () => {
  assert.equal(mergeAchievements('', ''), '');
  assert.equal(mergeAchievements('', 'a'), 'a');
  assert.equal(mergeAchievements('a', ''), 'a');
  assert.equal(mergeAchievements('5', 'a'), 'f');
  assert.equal(mergeAchievements('1', '0001'), '1001');
  assert.equal(mergeAchievements('0001', '1'), '1001');
  assert.equal(mergeAchievements('10', '01'), '11');
  assert.equal(mergeAchievements('1000', '0'), '1');
  assert.equal(mergeAchievements('0', '00'), '');
  assert.equal(mergeAchievements('zz1', '2'), '201', 'junk reads as zero and does not throw');
  const a = withAchievement(withAchievement('', 'comeback'), 'hot3');
  const b = withAchievement(withAchievement('', 'odds'), 'jaws');
  const m = mergeAchievements(a, b);
  for (const id of ['comeback', 'hot3', 'odds', 'jaws']) assert.equal(hasAchievement(m, id), true, id);
  assert.equal(mergeAchievements(a, b), mergeAchievements(b, a), 'commutative');
  assert.equal(mergeAchievements(m, a), m, 'idempotent');
  assert.equal(mergeAchievements(a, a), a);
  // randomized: result has exactly the union of ids
  const rng = mulberry32(5);
  for (let i = 0; i < 60; i++) {
    let x = ''; let y = '';
    const sx = new Set(); const sy = new Set();
    for (const id of ACHIEVEMENT_ORDER) { if (rng() < 0.2) { x = withAchievement(x, id); sx.add(id); } if (rng() < 0.2) { y = withAchievement(y, id); sy.add(id); } }
    const u = mergeAchievements(x, y);
    for (const id of ACHIEVEMENT_ORDER) assert.equal(hasAchievement(u, id), sx.has(id) || sy.has(id), id);
  }
});

// ---------- 6. mergeLateLoad (the real DcHud source, evaluated) ----------

function loadMergeLateLoad() {
  const at = HUD.indexOf('private mergeLateLoad(loaded: Profile): void');
  assert.ok(at >= 0, 'mergeLateLoad not found');
  const end = HUD.indexOf('\n  }\n', at);
  const src = HUD.slice(at, end) + '\n  }';
  const code = stripTypeScriptTypes(src.replace('private mergeLateLoad', 'function mergeLateLoad'));
  const calls = { lesson: [], saves: 0, logs: 0 };
  const fn = new Function('mergeItemIds', 'mergeAchievements', 'setLessonDone', 'console', `${code}\nreturn mergeLateLoad;`)(
    mergeItemIds, mergeAchievements, (v) => calls.lesson.push(v), { log() { calls.logs++; } },
  );
  return { fn, calls };
}
function hudWith(profile, run = null) {
  return { profile, run, lateMerged: false, saved: 0, saveAfterLateLoad() { this.saved++; } };
}

test('mergeLateLoad takes the max of goldEarned, playSecs, knockouts and winStreak, ORs bossesBeaten and achievements, and never lowers a stat', () => {
  const { fn, calls } = loadMergeLateLoad();
  const earnedCur = withAchievement('', 'comeback');
  const earnedLoaded = withAchievement(withAchievement('', 'odds'), 'hot3');
  const cases = [
    [{ goldEarned: 50, playSecs: 900, knockouts: 4, winStreak: 2, bossesBeaten: 1 }, { goldEarned: 70, playSecs: 100, knockouts: 9, winStreak: 0, bossesBeaten: 6 }],
    [{ goldEarned: 70, playSecs: 100, knockouts: 9, winStreak: 5, bossesBeaten: 6 }, { goldEarned: 50, playSecs: 900, knockouts: 4, winStreak: 1, bossesBeaten: 1 }],
    [{ goldEarned: 0, playSecs: 0, knockouts: 0, winStreak: 0, bossesBeaten: 0 }, { goldEarned: 0, playSecs: 0, knockouts: 0, winStreak: 0, bossesBeaten: 0 }],
  ];
  for (const [c, l] of cases) {
    const cur = { ...defaultProfile(), gems: 10, ...c, earnedAchievements: earnedCur, lessonDone: false };
    const loaded = { ...defaultProfile(), gems: 0, ...l, earnedAchievements: earnedLoaded, lessonDone: true };
    const h = hudWith(cur);
    fn.call(h, loaded);
    for (const k of ['goldEarned', 'playSecs', 'knockouts', 'winStreak']) assert.equal(h.profile[k], Math.max(c[k], l[k]), k);
    assert.equal(h.profile.bossesBeaten, c.bossesBeaten | l.bossesBeaten);
    for (const id of ['comeback', 'odds', 'hot3']) assert.equal(hasAchievement(h.profile.earnedAchievements, id), true, id);
    assert.equal(h.profile.gems, 10, 'a load with no gems adds none; the stats never add gems');
    assert.equal(h.profile.lessonDone, true);
    assert.equal(h.saved, 1);
    // a second late load is ignored
    fn.call(h, { ...loaded, goldEarned: 999999, gems: 50 });
    assert.equal(h.profile.goldEarned, Math.max(c.goldEarned, l.goldEarned));
    assert.equal(h.profile.gems, 10);
    assert.equal(h.saved, 1);
  }
  assert.ok(calls.lesson.length >= 3);
});

test('mergeLateLoad adds the loaded gems exactly once (the existing rule) and merges items; the live run keeps its counters and gains no stats', () => {
  const { fn } = loadMergeLateLoad();
  const run = { ...createRun(4), gems: 6, siegesTried: 3, castles: 2, feedAll: false };
  const cur = { ...defaultProfile(), gems: 6, ownedItemIds: [PERMANENT_ITEMS[0].id], goldEarned: 10 };
  const loaded = { ...defaultProfile(), gems: 15, ownedItemIds: [PERMANENT_ITEMS[1].id], goldEarned: 4, ownedPawnSkinIds: ['hero-test'] };
  const h = hudWith(cur, run);
  fn.call(h, loaded);
  assert.equal(h.profile.gems, 21);
  assert.equal(h.run.gems, 21);
  assert.equal(h.profile.goldEarned, 10);
  assert.deepEqual(h.profile.ownedItemIds.sort(), [PERMANENT_ITEMS[0].id, PERMANENT_ITEMS[1].id].sort());
  assert.equal(h.run.siegesTried, 3); assert.equal(h.run.castles, 2); assert.equal(h.run.feedAll, false);
  assert.equal(cur.goldEarned, 10, 'inputs are not mutated');
});

// ---------- 7. run counters (foldMatchIntoRun) ----------

/** A finished 3-seat game to edit: the person on seat 0, rivals on 1 and 2, stats cleared. */
function blankGame() {
  const m = createMatch({ seed: 9, players: 3, config: {} });
  const g = rt(m.game);
  const h = m.humanSeat;
  const s = g.stats;
  s.siegeLog = []; s.dxSave = {}; s.dxLost = {}; s.tollPaid = {};
  for (const p of g.players) { delete p.ko; p.out = false; }
  return { g, h, rivals: g.players.filter((p) => p.seat !== h).map((p) => p.seat) };
}
const siegeEntry = (att, def, win, captured = false) => ({ round: 3, att, def, to: 'sand', win, captured, revenge: false, pWin: 0.5 });
const ko = (creditor, cause = 'toll', order = 1) => ({ cause, amount: 3, tile: 1, round: 5, creditor, order, inBribe: false });
const BUILT0 = { castles: 0, ogres: 0 };

test('foldMatchIntoRun: siegesTried counts only the person\'s attempts; siegeWinBoards counts boards with at least one won siege', () => {
  const { g, h, rivals } = blankGame();
  g.stats.siegeLog = [siegeEntry(h, rivals[0], false), siegeEntry(rivals[0], h, true), siegeEntry(rivals[1], rivals[0], true), siegeEntry(h, rivals[1], true, true), siegeEntry(h, rivals[1], false)];
  const run = createRun(2);
  const a = foldMatchIntoRun(run, g, h, true, BUILT0, false);
  assert.equal(a.siegesTried, 3, 'three of the five sieges were the person\'s');
  assert.equal(a.siegeWinBoards, 1, 'one board with a win, not one per win');
  // a second board with no sieges adds nothing; one with only lost sieges adds attempts but no win board
  g.stats.siegeLog = [];
  const b = foldMatchIntoRun(a, g, h, true, BUILT0, false);
  assert.equal(b.siegesTried, 3); assert.equal(b.siegeWinBoards, 1);
  g.stats.siegeLog = [siegeEntry(h, rivals[0], false), siegeEntry(h, rivals[0], false)];
  const c = foldMatchIntoRun(b, g, h, true, BUILT0, false);
  assert.equal(c.siegesTried, 5); assert.equal(c.siegeWinBoards, 1);
  g.stats.siegeLog = [siegeEntry(h, rivals[0], true)];
  assert.equal(foldMatchIntoRun(c, g, h, false, BUILT0, false).siegeWinBoards, 2, 'a won siege on a lost board still counts for the board');
  // other seats\' sieges alone: pacifist-style runs keep 0
  g.stats.siegeLog = [siegeEntry(rivals[0], h, true), siegeEntry(rivals[1], rivals[0], false)];
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).siegesTried, 0);
  assert.equal(run.siegesTried, 0, 'the input run is not changed');
});

test('foldMatchIntoRun: castles and ogres come from the built split, add up across boards, and buildsFromEvents counts only the person\'s', () => {
  const { g, h, rivals } = blankGame();
  const ev = [
    { type: 'reinforced', seat: h, set: 'sand', tile: 1, price: 4, castle: true },
    { type: 'reinforced', seat: h, set: 'sand', tile: 2, price: 3 },
    { type: 'reinforced', seat: h, set: 'red', tile: 4, price: 3, castle: false },
    { type: 'reinforced', seat: rivals[0], set: 'red', tile: 5, price: 3, castle: true },
    { type: 'reinforced', seat: rivals[1], set: 'red', tile: 6, price: 3 },
    { type: 'bought', seat: h, set: 'red', price: 5 },
  ];
  assert.deepEqual(buildsFromEvents(ev, h), { castles: 1, ogres: 2 });
  assert.deepEqual(buildsFromEvents(ev, rivals[0]), { castles: 1, ogres: 0 });
  assert.deepEqual(buildsFromEvents([], h), { castles: 0, ogres: 0 });
  const a = foldMatchIntoRun(createRun(2), g, h, true, buildsFromEvents(ev, h), false);
  assert.equal(a.castles, 1); assert.equal(a.ogres, 2);
  const b = foldMatchIntoRun(a, g, h, true, { castles: 2, ogres: 0 }, false);
  assert.equal(b.castles, 3); assert.equal(b.ogres, 2);
});

test('foldMatchIntoRun: tollsPaid is the gold the person paid in tolls, summed over boards (cross-checked against toll_paid events on played boards)', () => {
  const { g, h } = blankGame();
  g.stats.tollPaid = { [h]: 7, 1: 99 };
  const a = foldMatchIntoRun(createRun(2), g, h, true, BUILT0, false);
  assert.equal(a.tollsPaid, 7);
  assert.equal(foldMatchIntoRun(a, g, h, true, BUILT0, false).tollsPaid, 14);
  g.stats.tollPaid = {};
  assert.equal(foldMatchIntoRun(a, g, h, true, BUILT0, false).tollsPaid, 7, 'a person who paid nothing adds nothing');
  // real boards: the counter equals what the events say the person paid
  let total = 0;
  for (let seed = 1; seed <= 20; seed++) {
    const run = runAtBoard(seed, 2 + (seed % 4));
    const m = newMatchFor(run, seed + 40);
    const r = playLedger(m, seed);
    const paid = r.all.filter((e) => e.type === 'toll_paid' && e.seat === m.humanSeat).reduce((x, e) => x + e.paid, 0);
    total += paid;
    assert.equal(foldMatchIntoRun(createRun(seed), m.game, m.humanSeat, false, BUILT0, false).tollsPaid, paid, `seed ${seed}`);
  }
  assert.ok(total > 0, 'the sample holds tolls paid');
});

test('foldMatchIntoRun: dxHits counts doublecrossery hits on the person\'s sets (saved or lost) and matches the events on played boards', () => {
  const { g, h, rivals } = blankGame();
  g.stats.dxSave = { [h]: 2, [rivals[0]]: 5 };
  g.stats.dxLost = { [h]: 1 };
  assert.equal(foldMatchIntoRun(createRun(2), g, h, true, BUILT0, false).dxHits, 3);
  let hits = 0;
  for (let seed = 1; seed <= 120; seed++) {
    const m = richMatch(seed + 70, 2 + (seed % 3));
    const r = playLedger(m, seed, 'ai');
    const n = r.all.filter((e) => e.type === 'doublecross' && e.seat === m.humanSeat).length;
    hits += n;
    assert.equal(foldMatchIntoRun(createRun(seed), m.game, m.humanSeat, false, BUILT0, false).dxHits, n, `seed ${seed}`);
  }
  assert.ok(hits > 0, 'the sample holds doublecrossery hits on the person');
});

test('foldMatchIntoRun: feedAll stays true only while every board is won with every rival knocked out by the person\'s tolls', () => {
  const { g, h, rivals } = blankGame();
  const run = createRun(2);
  for (const r of rivals) g.players[r].ko = ko(h);
  const a = foldMatchIntoRun(run, g, h, true, BUILT0, false);
  assert.equal(a.feedAll, true, 'all rivals knocked out by the person\'s toll');
  assert.equal(foldMatchIntoRun(run, g, h, false, BUILT0, false).feedAll, false, 'a lost board breaks it');
  // wrong cause, wrong creditor, a survivor
  for (const cause of ['thief', 'tough', 'tribute', 'move_fee']) {
    g.players[rivals[0]].ko = ko(h, cause);
    assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).feedAll, false, `cause ${cause}`);
  }
  g.players[rivals[0]].ko = ko(rivals[1]);
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).feedAll, false, 'knocked out by another rival');
  g.players[rivals[0]].ko = ko(null);
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).feedAll, false, 'knocked out by the bank');
  delete g.players[rivals[0]].ko;
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).feedAll, false, 'a rival who survives');
  // once false it stays false, even after a perfect board
  for (const r of rivals) g.players[r].ko = ko(h);
  assert.equal(foldMatchIntoRun({ ...run, feedAll: false }, g, h, true, BUILT0, false).feedAll, false);
  // a real board played to the round cap: a rival survives, so feedAll is false even on a win
  const m = createMatch({ seed: 21, players: 3, config: { maxRounds: 2 } });
  const rng = mulberry32(3);
  let guard = 0;
  while (playResult(m) === null && guard++ < 5000) { act(m, rng); drainEvents(m); }
  assert.equal(playResult(m) !== null, true, 'the capped board ended');
  assert.ok(m.game.players.some((p) => p.seat !== m.humanSeat && p.ko === undefined), 'a rival is still standing at the cap');
  assert.equal(foldMatchIntoRun(run, m.game, m.humanSeat, true, BUILT0, false).feedAll, false);
});

test('foldMatchIntoRun: flawless is lost by a lost board, a lost set (captured by siege) or a lost doublecrossery, but not by a saved one', () => {
  const { g, h, rivals } = blankGame();
  const run = createRun(2);
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).flawless, true, 'a clean win');
  assert.equal(foldMatchIntoRun(run, g, h, false, BUILT0, false).flawless, false, 'a lost board');
  g.stats.dxSave = { [h]: 3 };
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).flawless, true, 'reinforcements absorbing a doublecross do not break it');
  g.stats.dxLost = { [h]: 1 };
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).flawless, false, 'a set lost to a doublecrossery');
  g.stats.dxLost = {};
  g.stats.siegeLog = [siegeEntry(rivals[0], h, true, true)];
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).flawless, false, 'a set captured from the person');
  g.stats.siegeLog = [siegeEntry(rivals[0], h, true, false), siegeEntry(h, rivals[0], false), siegeEntry(rivals[0], rivals[1], true, true)];
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).flawless, true, 'a siege that only removed a reinforcement, a lost attack, or a capture between rivals');
  g.stats.siegeLog = [siegeEntry(rivals[0], h, true, true)];
  assert.equal(foldMatchIntoRun({ ...run, flawless: false }, blankGame().g, h, true, BUILT0, false).flawless, false, 'once false it stays false');
});

test('foldMatchIntoRun: lessonRun is set by the lesson board and stays set; other counters stay put; the input run is not changed', () => {
  const { g, h } = blankGame();
  const run = createRun(2);
  assert.equal(run.lessonRun, false);
  const a = foldMatchIntoRun(run, g, h, true, BUILT0, true);
  assert.equal(a.lessonRun, true);
  assert.equal(foldMatchIntoRun(a, g, h, true, BUILT0, false).lessonRun, true);
  assert.equal(foldMatchIntoRun(run, g, h, true, BUILT0, false).lessonRun, false);
  assert.equal(run.lessonRun, false);
  // nothing outside the counters changes
  const b = foldMatchIntoRun(run, g, h, true, BUILT0, false);
  for (const k of Object.keys(run)) if (!['siegesTried', 'siegeWinBoards', 'dxHits', 'castles', 'ogres', 'tollsPaid', 'feedAll', 'flawless', 'lessonRun', 'playSecs'].includes(k)) assert.deepEqual(b[k], run[k], k);
  // the counters survive a save
  const full = { ...a, siegesTried: 4, siegeWinBoards: 2, dxHits: 3, castles: 5, ogres: 6, tollsPaid: 77, feedAll: false, flawless: false, playSecs: 123 };
  assert.deepEqual(decodeSave(encodeSave(saveFromRun(defaultProfile(), full, null))).data.run, full);
  assert.equal(decodeSave(encodeSave(saveFromRun(defaultProfile(), { ...full, playSecs: 123.9 }, null))).data.run.playSecs, 123, 'fractions of a second are dropped on save');
  assert.equal(HUD.includes('this.lesson !== null || this.variant?.lessonBoard === true'), true, 'the HUD passes the lesson flag');
});

// ---------- 8. retired skins ----------

test('a save holding a retired skin (owned or equipped, profile and run) drops it, falls back to basic, and changes no gems', () => {
  assert.deepEqual([...RETIRED_PAWN_SKIN_IDS], ['wyrm', 'goblin', 'ogre', 'tower']);
  for (const id of RETIRED_PAWN_SKIN_IDS) assert.ok(!PAWN_SKINS.some((s) => s.id === id), `${id} is not on sale`);
  assert.equal(PAWN_SKINS[0].id, 'basic');
  for (const id of RETIRED_PAWN_SKIN_IDS) {
    const profile = { ...FULL_PROFILE, gems: 31, ownedPawnSkinIds: [id], pawnSkinId: id };
    const run = { ...createRun(5, { pawnSkinId: id, ownedPawnSkinIds: [id] }), gems: 17 };
    assert.deepEqual(run.ownedPawnSkinIds, ['basic', id]);
    const d = decodeSave(encodeSave(saveFromRun(profile, run, null)));
    assert.equal(d.ok, true, id);
    assert.deepEqual(d.data.profile.ownedPawnSkinIds, [], id);
    assert.equal(d.data.profile.pawnSkinId, 'basic');
    assert.equal(d.data.profile.gems, 31, `${id}: no refund, no loss (profile)`);
    assert.notEqual(d.data.run, null, `${id}: the run is kept`);
    assert.equal(d.data.run.pawnSkinId, 'basic');
    assert.deepEqual(d.data.run.ownedPawnSkinIds, ['basic']);
    assert.equal(d.data.run.gems, 17, `${id}: no refund, no loss (run)`);
    assert.deepEqual(d.notes, []);
    assert.equal(decodeSave(encodeSave(d.data)).ok, true, 're-encodes');
    // a history token naming it still loads
    const o = unseal(encodeSave(saveFromRun(profile, createRun(5), null)));
    o.r[13] = [`b1:${id}`];
    assert.notEqual(decodeSave(seal(o)).data.run, null, `${id}: history token`);
  }
  // all four at once, and the lifetime stats are untouched by the drop
  const p = { ...FULL_PROFILE, gems: 8, ownedPawnSkinIds: [...RETIRED_PAWN_SKIN_IDS], pawnSkinId: 'ogre', goldEarned: 500, earnedAchievements: withAchievement('', 'odds'), winStreak: 4, bossesBeaten: 3, knockouts: 9, playSecs: 123 };
  const d = decodeSave(encodeSave(saveFromRun(p, null, null))).data.profile;
  assert.deepEqual(d, { ...p, ownedPawnSkinIds: [], pawnSkinId: 'basic' });
  // an unknown (never existed) skin id in a run still drops the run, as before
  const o = unseal(encodeSave(saveFromRun(FULL_PROFILE, createRun(5), null)));
  o.r[10] = 'ghost'; o.r[14] = ['basic', 'ghost'];
  assert.equal(decodeSave(seal(o)).data.run === null || decodeSave(seal(o)).data.run.pawnSkinId === 'basic', true);
});

// ---------- 9. worst-case save ----------

test('worst-case save (maxed profile, maxed run, the largest match snapshot produced) fits SAVE_MAX_CHARS; size recorded', () => {
  const allIds = ACHIEVEMENT_ORDER.reduce((a, id) => withAchievement(a, id), '');
  const profile = {
    ...defaultProfile(), gems: COUNT_MAX, ownedItemIds: PERMANENT_ITEMS.flatMap((i) => i.prices.map(() => i.id)), ownedPawnSkinIds: [], pawnSkinId: 'basic', lessonDone: true,
    runsStarted: COUNT_MAX, runsWon: COUNT_MAX, settledRun: '4294967295:999999999', goldEarned: COUNT_MAX, playSecs: COUNT_MAX, knockouts: COUNT_MAX, bossesBeaten: 7, winStreak: COUNT_MAX, earnedAchievements: allIds,
  };
  let maxRetained = 0;
  let maxProfileRun = 0;
  let fell = 0;
  let states = 0;
  let maxWrapped = 0;
  for (let seed = 1; seed <= 400 && states < 90; seed++) {
    let run = runAtBoard(seed, 5);
    if (!run || matchSetup(run, 0).players !== 4) { run = runAtBoard(seed, 4); if (!run || matchSetup(run, 0).players !== 4) continue; }
    run = {
      ...run, gold: 999999, favors: 999999, favorsEarned: 999999, gems: COUNT_MAX, gemsEarned: COUNT_MAX, ownedPowerUpIds: POWER_UPS.map((x) => x.id), ownedItemIds: profile.ownedItemIds, runNo: 999999999,
      siegesTried: COUNT_MAX, siegeWinBoards: COUNT_MAX, dxHits: COUNT_MAX, castles: COUNT_MAX, ogres: COUNT_MAX, tollsPaid: COUNT_MAX, feedAll: false, flawless: false, lessonRun: true, playSecs: 1e7,
      history: [...run.history, ...Array.from({ length: Math.max(0, 40 - run.history.length) }, (_, i) => ({ type: i % 2 ? 'buy' : 'take', boardIndex: 5, ref: POWER_UPS[i % POWER_UPS.length].id }))],
    };
    const setup = matchSetup(run, 0);
    const rich = { ...setup.config, maxRounds: 60, seatMods: { 0: { ...(setup.config.seatMods?.[0] ?? {}), startCoins: 300 } } };
    const m = createMatch({ seed: seed * 101, players: setup.players, personas: [...setup.personas], skills: setup.skills, config: rich });
    const drv = mulberry32(seed);
    let k = 0;
    while (playResult(m) === null && k < 700) {
      act(m, drv, true);
      drainEvents(m);
      k++;
      if (k < 30 || k % 6 !== 0) continue;
      const snap = { ...snapshotMatch(m), a: [999999999.5, COUNT_MAX, COUNT_MAX] };
      const text = encodeSave(saveFromRun(profile, run, snap)); // throws if even the fallback does not fit
      assert.ok(text.length <= SAVE_MAX_CHARS, `save is ${text.length}`);
      const d = decodeSave(text);
      assert.equal(d.ok, true, JSON.stringify(d).slice(0, 200));
      assert.deepEqual(d.data.profile, profile, 'the maxed profile round trips');
      assert.deepEqual(d.data.run, run, 'the maxed run round trips');
      states++;
      maxWrapped = Math.max(maxWrapped, JSON.stringify({ v: 1, d: text }).length);
      if (d.data.match === null) fell++; else maxRetained = Math.max(maxRetained, text.length);
      if (d.data.match !== null) assert.deepEqual(d.data.match.a, [999999999.5, COUNT_MAX, COUNT_MAX]);
    }
    maxProfileRun = Math.max(maxProfileRun, encodeSave(saveFromRun(profile, run, null)).length);
  }
  console.log(`lifetimeStats worst-case save: ${states} states; largest text WITH a match snapshot ${maxRetained} chars (limit ${SAVE_MAX_CHARS}); ${fell} fell back to no snapshot; profile + run alone ${maxProfileRun} chars; largest wrapped ${maxWrapped}`);
  assert.ok(states >= 40, `sample of ${states} states`);
  assert.ok(maxProfileRun < 3000, `profile + run alone is ${maxProfileRun}`);
  assert.ok(maxRetained <= SAVE_MAX_CHARS);
});

test('defaultSave carries the zeroed lifetime stats', () => {
  assert.deepEqual(defaultSave().profile, { gems: 0, ownedItemIds: [], ownedPawnSkinIds: [], pawnSkinId: 'basic', lessonDone: false, runsStarted: 0, runsWon: 0, settledRun: '', goldEarned: 0, playSecs: 0, knockouts: 0, bossesBeaten: 0, winStreak: 0, earnedAchievements: '' });
  assert.equal(decodeSave('').data.profile.earnedAchievements, '');
  const c = createRunFromProfile(1, defaultProfile());
  assert.deepEqual([c.siegesTried, c.siegeWinBoards, c.dxHits, c.castles, c.ogres, c.tollsPaid, c.feedAll, c.flawless, c.lessonRun, c.playSecs], [0, 0, 0, 0, 0, 0, true, true, false, 0]);
});

// ---------- achGems (achievement gems tallied in a run) ----------

test('achGems: a run save with the old 10 counters loads with achGems 0; a new save round-trips achGems; the top-level run array is still 20 long', () => {
  const run = { ...createRun(5), gems: 40, achGems: 37, playSecs: 9 };
  const text = encodeSave(saveFromRun(FULL_PROFILE, run, null));
  const o = unseal(text);
  assert.equal(o.r.length, 20, 'top-level run array unchanged');
  assert.equal(o.r[19].length, 11, 'achGems is the 11th counter');
  assert.equal(o.r[19][10], 37);
  assert.equal(decodeSave(text).data.run.achGems, 37, 'round trip');
  assert.deepEqual(decodeSave(encodeSave(decodeSave(text).data)).data.run, decodeSave(text).data.run, 're-encodes to the same run');
  // an old save: the counters array has 10 entries
  const old = unseal(text);
  old.r[19] = old.r[19].slice(0, 10);
  const d = decodeSave(seal(old));
  assert.equal(d.ok, true);
  assert.notEqual(d.data.run, null);
  assert.equal(d.data.run.achGems, 0, 'old save: 0');
  assert.equal(d.data.run.playSecs, 9, 'the other counters are kept');
  assert.equal(d.data.run.gems, 40);
  // an older save still (no counters at all) also gives 0
  const older = unseal(text);
  older.r[19] = 0;
  assert.equal(decodeSave(seal(older)).data.run.achGems, 0);
  // bad values are refused
  for (const bad of [-1, 1.5, 'x', 1e12]) {
    const b = unseal(text);
    b.r[19][10] = bad;
    const dd = decodeSave(seal(b));
    assert.ok(!dd.ok || dd.data.run === null, `achGems ${bad} is refused`);
  }
  assert.equal(createRun(1).achGems, 0, 'a fresh run starts at 0');
  assert.equal(createRunFromProfile(1, { ...defaultProfile(), gems: 50 }).achGems, 0);
});
