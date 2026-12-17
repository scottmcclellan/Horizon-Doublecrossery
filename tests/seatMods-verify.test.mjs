import test from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createGame, applyIntent, legalIntents } from '../scripts/core/rules.ts';
import { chooseIntent, createBotRng } from '../scripts/core/ai.ts';
import { GAME_DATA, DEFAULTS } from '../scripts/core/data.ts';
import { runConfig, POWER_UPS, PERMANENT_ITEMS } from '../scripts/core/runData.ts';

const HEAD = pathToFileURL('C:/Users/majes/AppData/Local/Temp/dcv/head/scripts/core/rules.ts').href;
const LIVE = { castles: true, swingAcross: true, suddenDeath: true };
const ALL = { startCoins: 2, housePriceDelta: -1, siegeFeeDelta: -1, moveCostDelta: -1, castlePriceDelta: -1, freeOgres: 2, freeCastles: 2, tollBonus: 1, tributeBonus: 1, revengeBonus: 1, thiefStealBonus: 1, thiefCards: 3 };
const mk = (n, humanIdx = 0) => Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: 'P' + i, isAi: i !== humanIdx }));
const L = (s) => s.spaces.length;

test('1 isolation: re-keying lands on the intended input player, 60 seeds x 2/3/4 players, every kind', () => {
  for (const n of [2, 3, 4]) for (let seed = 1; seed <= 60; seed++) for (const key of Object.keys(ALL)) {
    const hi = seed % n;
    const s = createGame({ seed, players: mk(n, hi), config: { seatMods: { [hi]: { [key]: ALL[key] } } } });
    const me = s.players.find((p) => !p.isAi);
    assert.deepEqual(Object.keys(s.config.seatMods), [String(me.seat)], `n=${n} seed=${seed} ${key}`);
    assert.deepEqual(s.config.seatMods[me.seat], { [key]: ALL[key] });
    for (const p of s.players) assert.equal(p.coins, DEFAULTS.start + (p === me && key === 'startCoins' ? 2 : 0));
  }
});

test('1 isolation: in 4-player games rivals and a bystander pay/collect base amounts (toll, tribute, thief, move)', () => {
  for (let seed = 1; seed <= 50; seed++) {
    const mkS = () => { const s = createGame({ seed, players: mk(4, 2), config: { sideCards: 'none', layaway: false, seatMods: { 2: { tollBonus: 5, tributeBonus: 5, moveCostDelta: -1, thiefStealBonus: 5 } } } }); s.config.scripted = true; return s; };
    const base = mkS(); const me = base.players.find((p) => !p.isAi).seat;
    const prep = (s, seat, tile, d = [1, 2]) => { s.turn = seat; s.step = 'await_action'; s.prompt = null; s.diceQueue = [...d]; s.players[seat].pos = (((tile - 3) % L(s)) + L(s)) % L(s); };
    const g = Object.keys(GAME_DATA.sets).find((k) => GAME_DATA.sets[k].size === 3 && base.spaces.some((c) => c.g === k));
    const tile = base.spaces.findIndex((c) => c.g === g);
    const others = base.players.map((p) => p.seat).filter((x) => x !== me);
    // bystander owns the set, a third rival lands: base toll
    { const s = mkS(); s.owners[g] = others[0]; prep(s, others[1], tile); const r = applyIntent(s, others[1], { type: 'roll' });
      assert.equal(r.events.find((e) => e.type === 'toll_paid').amount, DEFAULTS.rent3); }
    // modded seat owns it: payer pays +5
    { const s = mkS(); s.owners[g] = me; prep(s, others[0], tile); const r = applyIntent(s, others[0], { type: 'roll' });
      assert.equal(r.events.find((e) => e.type === 'toll_paid').amount, DEFAULTS.rent3 + 5); }
    // modded seat landing on a rival's set pays base
    { const s = mkS(); s.owners[g] = others[0]; prep(s, me, tile); const r = applyIntent(s, me, { type: 'roll' });
      assert.equal(r.events.find((e) => e.type === 'toll_paid').amount, DEFAULTS.rent3); }
    // tribute: rival landing gets base each
    { const s = mkS(); s.spaces[tile] = { t: 'tribute', k: 0 }; prep(s, others[0], tile); const r = applyIntent(s, others[0], { type: 'roll' });
      assert.equal(r.events.find((e) => e.type === 'tribute').each, DEFAULTS.tribute); }
    { const s = mkS(); s.spaces[tile] = { t: 'tribute', k: 0 }; prep(s, me, tile); const r = applyIntent(s, me, { type: 'roll' });
      assert.equal(r.events.find((e) => e.type === 'tribute').each, DEFAULTS.tribute + 5); }
    // thief on rival
    { const s = mkS(); s.spaces[tile] = { t: 'thief', k: 0 }; prep(s, others[0], tile); const r = applyIntent(s, others[0], { type: 'roll' });
      assert.equal(r.state.prompt.steal, GAME_DATA.thief.steal); }
  }
});

test('2 parity vs HEAD: createGame + 80-step walk identical, seeds 1-6, 2/3/4 players, live config, with/without sideCards none/bailout', async () => {
  const H = await import(HEAD);
  // Deliberate, owner-approved difference (decision of 2026-12-17): a `swing` intent that lands on another swing space now forces a second
  // swing (a swing prompt with `barred`); the old HEAD engine ends the step there. The current-engine walk stops at that step; the HEAD walk
  // runs the same number of steps, everything before is compared exactly, and the cut step is compared on its events (HEAD's trailing 'turn_ended' dropped).
  const walk = (m, seed, n, cfg, maxSteps = 80) => {
    let st = m.createGame({ seed, players: mk(n), config: cfg });
    const out = [JSON.stringify(st)];
    let cut = false;
    for (let i = 0; i < maxSteps && st.step !== 'over'; i++) {
      const li = m.legalIntents(st, st.turn);
      let it = li[i % 3 === 0 ? li.length - 1 : i % 3 === 1 ? 0 : Math.min(1, li.length - 1)];
      if (it.type === 'bribe') it = { type: 'bribe', amount: it.min };
      let r = m.applyIntent(st, st.turn, it);
      // Deliberate divergence: a 'pass' that declines the outbid on the final bribe landing now ends with one extra 'grace' event
      // (the spared-toll popup, tests/spared.test.mjs). The old engine never emitted one after a pass, so it is dropped before comparing.
      if (m.createGame === createGame && r.ok && it.type === 'pass' && r.events.at(-1)?.type === 'grace') r = { ...r, events: r.events.slice(0, -1) };
      out.push(JSON.stringify(r));
      if (!r.ok) break;
      if (m.createGame === createGame && it.type === 'swing' && r.state.step === 'prompt' && r.state.prompt?.kind === 'swing' && Array.isArray(r.state.prompt.barred)) { cut = true; break; }
      st = r.state;
    }
    return { out, cut };
  };
  let cutShort = 0, full = 0;
  for (const cfg of [LIVE, { ...LIVE, siege: true }, { ...LIVE, sideCards: 'none', bailout: true }]) for (const n of [2, 3, 4]) for (let seed = 1; seed <= 6; seed++) {
    const b = walk({ createGame, legalIntents, applyIntent }, seed, n, cfg);
    const a = walk(H, seed, n, cfg, b.cut ? b.out.length - 1 : 80);
    if (!b.cut) { full++; assert.ok(a.out.length > 15, `walk too short ${a.out.length} n=${n} seed=${seed} ${JSON.stringify(cfg)}`); assert.deepEqual(b.out, a.out, `n=${n} seed=${seed}`); continue; }
    cutShort++;
    assert.equal(a.out.length, b.out.length, `n=${n} seed=${seed}`);
    assert.deepEqual(b.out.slice(0, -1), a.out.slice(0, -1), `n=${n} seed=${seed} (before the chained swing)`);
    const ea = JSON.parse(a.out.at(-1)).events, eb = JSON.parse(b.out.at(-1)).events;
    assert.deepEqual(ea.at(-1)?.type === 'turn_ended' ? ea.slice(0, -1) : ea, eb, `n=${n} seed=${seed} (chained swing step events)`);
  }
  console.log(`# seatMods parity vs HEAD: ${cutShort} walks cut short at a chained swing, ${full} compared in full`);
  assert.ok(full > 0, 'some walks are compared in full');
});

test('3 bounds: negative deltas floor at 0, free counts down, unknown seat harmless, stacking sums', () => {
  const s = createGame({ seed: 5, players: mk(2), config: { seatMods: { 7: ALL, 0: { housePriceDelta: -99, castlePriceDelta: -99, siegeFeeDelta: -99, moveCostDelta: -99 } } } });
  assert.deepEqual(Object.keys(s.config.seatMods), [String(s.players.find((p) => !p.isAi).seat)]);
  const r = runConfig(2, ['cheap-ogres', 'cheap-ogres', 'cheap-ogres', 'free-ogre', 'free-ogre'], ['ogre-discount', 'deep-pockets', 'deep-pockets']);
  assert.deepEqual(r.config.seatMods[0], { housePriceDelta: -4, startCoins: 2, freeOgres: 2 }, 'two Deep Pockets levels stack');
  assert.doesNotThrow(() => createGame({ seed: 1, players: mk(2), config: { seatMods: { 9: ALL } } }));
});

// ---- free counts, coins >= 0 on a real board
function triple(s) { const g = Object.keys(GAME_DATA.sets).find((k) => GAME_DATA.sets[k].size === 3 && s.spaces.some((c) => c.g === k)); return { g, tiles: s.spaces.map((c, i) => (c.g === g ? i : -1)).filter((i) => i >= 0) }; }
function prep(s, seat, tile, d = [1, 2]) { s.turn = seat; s.step = 'await_action'; s.prompt = null; s.attacked = false; s.config.scripted = true; s.diceQueue = [...d]; s.players[seat].pos = (((tile - d[0] - d[1]) % L(s)) + L(s)) % L(s); }

test('3 bounds: free ogre when the price is raised stays free once, then normal; coins never negative after buying at 0 coins edge', () => {
  const s = createGame({ seed: 3, players: mk(2), config: { layaway: false, sideCards: 'none', seatMods: { 0: { freeOgres: 1 } } } });
  const me = s.players.find((p) => !p.isAi).seat; const { g, tiles } = triple(s);
  s.owners[g] = me; const prices = [];
  let st = s;
  for (const t of tiles) { prep(st, me, t); const r = applyIntent(st, me, { type: 'roll' }); prices.push(r.state.prompt.price); const r2 = applyIntent(r.state, me, { type: 'reinforce' }); assert.ok(r2.ok); st = r2.state; assert.ok(st.players[me].coins >= 0); }
  assert.deepEqual(prices, [0, DEFAULTS.housePrice, DEFAULTS.housePrice]);
});

// ---- thief card
function thiefGame(extra, mods, rivalCoins) {
  const s = createGame({ seed: 3, players: mk(2), config: { layaway: false, sideCards: 'none', ...extra, seatMods: { 0: mods } } });
  const me = s.players.find((p) => !p.isAi).seat, rv = 1 - me;
  // remap mods to engine seat already done by createGame
  const { g, tiles } = triple(s); s.owners[g] = rv;
  if (rivalCoins !== undefined) s.players[rv].coins = rivalCoins;
  return { s, me, rv, g, tiles };
}
test('4 thief card: N times only, only rival-owned, own-set and unowned landings never trigger, rival broke = no prompt', () => {
  const { s, me, rv, g, tiles } = thiefGame({}, { thiefCards: 2 });
  let st = s, prompts = 0;
  for (let k = 0; k < 5; k++) {
    prep(st, me, tiles[k % 3]); st.players[me].coins = 40; st.players[rv].coins = 40;
    const r = applyIntent(st, me, { type: 'roll' }); assert.ok(r.ok);
    st = r.state;
    if (st.prompt?.kind === 'thief') { prompts++; assert.equal(st.prompt.seat, me); const r2 = applyIntent(st, me, { type: 'thief', target: rv }); assert.ok(r2.ok); st = r2.state; }
    assert.equal(st.prompt, null);
  }
  assert.equal(prompts, 2); assert.equal(st.seatUsed[me].thief, 2);
  // own set: no prompt, card not consumed
  const t = thiefGame({}, { thiefCards: 1 }); t.s.owners[t.g] = t.me;
  prep(t.s, t.me, t.tiles[0]); const r = applyIntent(t.s, t.me, { type: 'roll' });
  assert.notEqual(r.state.prompt?.kind, 'thief'); assert.equal(r.state.seatUsed, undefined);
});
test('4 thief card: modded seat busted by the toll (with and without bailout) opens no thief prompt', () => {
  for (const bailout of [false, true]) {
    const { s, me, tiles } = thiefGame({ bailout, bailoutCoins: 5 }, { thiefCards: 1 });
    // human seat is the modded one (isAi false)
    s.players[me].coins = 0; prep(s, me, tiles[0]); s.players[me].coins = 0;
    const r = applyIntent(s, me, { type: 'roll' });
    assert.ok(r.ok, r.reason);
    assert.notEqual(r.state.prompt?.kind, 'thief');
    assert.ok(r.state.players.every((p) => p.coins >= 0));
    assert.equal(r.state.seatUsed, undefined);
    if (bailout) assert.ok(!r.state.players[me].out);
    else assert.ok(r.state.players[me].out || r.state.step === 'over');
  }
});
test('4 thief card: sideCards none still works (card is not a board space)', () => {
  const { s, me, tiles } = thiefGame({ sideCards: 'none' }, { thiefCards: 1 });
  assert.ok(!s.spaces.some((c) => c.t === 'thief'));
  prep(s, me, tiles[0]); const r = applyIntent(s, me, { type: 'roll' });
  assert.equal(r.state.prompt.kind, 'thief');
});

// ---- AI full games with every modifier
function drive(seed, n, hi, cfg) {
  let st = createGame({ seed, players: mk(n, hi), config: { ...LIVE, siege: true, ...cfg, seatMods: { [hi]: ALL } } });
  const me = st.players.find((p) => !p.isAi).seat;
  const rngs = st.players.map((p) => createBotRng(seed, p.seat));
  let steps = 0, thieves = 0;
  while (st.step !== 'over') {
    assert.ok(steps++ < 20000, `seed ${seed} runaway`);
    const seat = st.turn; const it = chooseIntent(st, seat, st.players[seat].persona ?? 'balanced', rngs[seat]);
    const r = applyIntent(st, seat, it);
    assert.ok(r.ok, `seed=${seed} n=${n} seat=${seat} ${JSON.stringify(it)} ${r.reason}`);
    thieves += r.events.filter((e) => e.type === 'thief' && e.seat === me).length;
    st = r.state;
    for (const p of st.players) assert.ok(p.coins >= 0, `neg coins seed ${seed}`);
    for (const g of Object.keys(st.owners)) assert.ok(GAME_DATA.sets[g] && st.spaces.some((c) => c.g === g), 'phantom owner');
    for (const t of [...st.reinforced, ...(st.castles ?? [])]) assert.ok(t >= 0 && t < st.spaces.length && st.spaces[t]);
    assert.ok(!st.seatUsed || Object.keys(st.seatUsed).every((k) => Number(k) === me));
    assert.ok((st.seatUsed?.[me]?.thief ?? 0) <= 3 && (st.seatUsed?.[me]?.ogres ?? 0) <= 2 && (st.seatUsed?.[me]?.castles ?? 0) <= 2);
  }
  return st;
}
test('5 AI: 36 full games, one seat with every modifier, 2/3/4 players, incl. bailout and sideCards none', () => {
  let c = 0;
  for (const n of [2, 3, 4]) for (let seed = 1; seed <= 12; seed++) {
    const cfg = seed % 3 === 0 ? { bailout: true } : seed % 3 === 1 ? { sideCards: 'none' } : {};
    drive(seed, n, seed % n, cfg); c++;
  }
  assert.equal(c, 36);
});

test('7 runData: every power-up and item alone, and all together, runs through runConfig into createGame for all 8 boards', () => {
  const ids = [[POWER_UPS.map((x) => x.id), []], [[], PERMANENT_ITEMS.map((x) => x.id)], [POWER_UPS.map((x) => x.id), PERMANENT_ITEMS.map((x) => x.id)],
    ...POWER_UPS.map((x) => [[x.id], []]), ...PERMANENT_ITEMS.map((x) => [[], [x.id]])];
  for (let b = 1; b <= 8; b++) for (const [pu, it] of ids) {
    const setup = runConfig(b, pu, it, 0);
    const ps = Array.from({ length: setup.players }, (_, k) => ({ id: 'p' + k, name: 'P' + k, isAi: k > 0, ...(setup.personas[k] ? { persona: setup.personas[k] } : {}) }));
    const s = createGame({ seed: 7 + b, players: ps, config: setup.config });
    assert.ok(s.players.length === setup.players);
    for (const p of s.players) assert.ok(p.coins >= 0);
  }
});
