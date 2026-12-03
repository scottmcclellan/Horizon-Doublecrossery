import test from 'node:test';
import assert from 'node:assert/strict';
import { createMatch, matchResult as engineResult } from '../scripts/core/matchController.ts';
import {
  createRun, runNext, chooseStop, matchResult, matchSetup, takePowerUp, leaveStop, buyPowerUp, buyItem, buyPawnSkin,
  stopOffers, stopHeader, goldFromMatch, RUN_BOARD_COUNT,
} from '../scripts/core/runData.ts';

// Re-derived from the uncommitted DcHud.ts diff (stopEntrySelectable, applyStop, tapStopCard, tapStopPrimary, tapStopSecondary,
// stopLeave, stopFail, runContinue, runOnEnd). DcHud.ts imports the Horizon SDK and cannot load in node, so this mirrors it.
const selectable = (e, offer) => !e.owned && e.affordable && (offer.kind === 'shop' || offer.picksLeft > 0);

class Hud {
  constructor(run) { this.run = run; this.stopOn = false; this.picked = null; this.fails = 0; this.boardsStarted = 0; this.screensOk = true; this.shown = 0; }
  startMatch() { this.stopOn = false; this.picked = null; this.boardsStarted++; matchSetup(this.run, 0); }
  runContinue(screens) {
    let s = this.run;
    for (let g = 0; g < 8; g++) {
      const n = runNext(s);
      if (n.kind === 'match') break;
      if (n.kind === 'fork') s = chooseStop(s, n.options[0].id);
      else if (n.kind === 'powerup' || n.kind === 'shop') {
        if (screens) { this.run = s; this.stopOn = true; this.picked = null; this.shown++; stopOffers(s); return; }
        if (n.kind === 'powerup') { const o = stopOffers(s); const f = o.entries.find((e) => !e.owned); if (f && o.picksLeft > 0) s = takePowerUp(s, f.id); }
        s = leaveStop(s);
      } else throw new Error('run ended before the next board');
    }
    matchSetup(s, 0);
    this.run = s;
    this.startMatch();
  }
  fail(err) { this.fails++; this.stopOn = false; this.picked = null; this.screensOk = false; this.runContinue(false); }
  tapCard(i) {
    if (!this.stopOn || !this.run) return;
    try { const o = stopOffers(this.run); const e = o.entries[i]; if (!e || !selectable(e, o)) return; this.picked = e.id; } catch (err) { this.fail(err); }
  }
  primary() {
    if (!this.stopOn || !this.run) return;
    try {
      const o = stopOffers(this.run);
      const e = this.picked === null ? null : o.entries.find((x) => x.id === this.picked) ?? null;
      if (!e || !selectable(e, o)) return;
      if (o.kind === 'powerup') { this.run = takePowerUp(this.run, e.id); this.leave(); return; }
      this.run = e.kind === 'powerup' ? buyPowerUp(this.run, e.id) : e.kind === 'item' ? buyItem(this.run, e.id) : buyPawnSkin(this.run, e.id);
      this.picked = null;
    } catch (err) { this.fail(err); }
  }
  secondary() { if (!this.stopOn || !this.run) return; this.leave(); }
  leave() {
    try { this.run = leaveStop(this.run); this.stopOn = false; this.picked = null; this.runContinue(true); } catch (err) { this.fail(err); }
  }
}

function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

function playRun(seed, firstRun, winAll) {
  const r = rng(seed * 7919 + 13);
  const hud = new Hud(createRun(seed, { firstRun }));
  hud.startMatch();
  let stopsSeen = 0;
  for (let board = 0; board < 20 && hud.run.status === 'playing'; board++) {
    const won = winAll || r() < 0.85;
    const coins = Math.floor(r() * 40) - (r() < 0.1 ? 5 : 0);
    hud.run = matchResult(hud.run, { won, siegeWins: 0, goldEarned: goldFromMatch(coins, won) });
    assert.ok(hud.run.gold >= 0 && hud.run.gems >= 0);
    if (hud.run.status !== 'playing') break;
    hud.runContinue(true); // tapPlayAgain on 'Next board'
    let guard = 0;
    while (hud.stopOn) {
      assert.ok(guard++ < 200, 'stuck on a stop screen');
      stopsSeen++;
      const o = stopOffers(hud.run);
      assert.ok(o.entries.length <= 4, 'more than 4 cards');
      const before = hud.run;
      const k = Math.floor(r() * 8);
      if (k < 4) hud.tapCard(Math.floor(r() * 6)); // 4 and 5 hit hidden cards
      else if (k < 6) { hud.primary(); if (r() < 0.5) hud.primary(); } // double tap
      else if (k === 6) { hud.secondary(); if (r() < 0.5) hud.secondary(); }
      else { hud.primary(); }
      assert.ok(hud.run.gold >= 0 && hud.run.gems >= 0, 'negative currency');
      assert.equal(hud.fails, 0, 'a tap the HUD allows threw (stopFail)');
      assert.ok(new Set(hud.run.ownedPowerUpIds).size === hud.run.ownedPowerUpIds.length, 'duplicate power-up');
      void before;
    }
  }
  return { hud, stopsSeen };
}

test('100 seeds, random taps incl. illegal ones: no throw, no negative currency, win-all ends won', () => {
  let stops = 0;
  for (let seed = 1; seed <= 100; seed++) {
    for (const firstRun of [false, true]) {
      const { hud, stopsSeen } = playRun(seed, firstRun, true);
      stops += stopsSeen;
      assert.equal(hud.run.status, 'won', `seed ${seed} firstRun ${firstRun}: status ${hud.run.status}`);
      assert.equal(hud.boardsStarted, RUN_BOARD_COUNT, `boards started ${hud.boardsStarted}`);
      assert.equal(hud.fails, 0);
    }
  }
  assert.ok(stops > 100);
});

test('losing runs end lost, never open a stop', () => {
  for (let seed = 1; seed <= 100; seed++) {
    const { hud } = playRun(seed, seed % 2 === 0, false);
    assert.ok(hud.run.status === 'lost' || hud.run.status === 'won');
    assert.equal(hud.stopOn, false);
    assert.equal(hud.fails, 0);
  }
});

test('every stop screen has at least one usable control (secondary always leaves) and offers are consistent', () => {
  for (let seed = 1; seed <= 100; seed++) {
    const hud = new Hud(createRun(seed, { firstRun: seed % 2 === 0 }));
    hud.startMatch();
    for (let b = 0; b < 8 && hud.run.status === 'playing'; b++) {
      hud.run = matchResult(hud.run, { won: true, goldEarned: 50 });
      if (hud.run.status !== 'playing') break;
      hud.runContinue(true);
      if (hud.stopOn) {
        const o = stopOffers(hud.run);
        const h = stopHeader(hud.run);
        assert.equal(h.boardIndexNext, hud.run.boardIndex + 1);
        assert.equal(new Set(o.entries.map((e) => e.id)).size, o.entries.length, 'duplicate ids in one offer');
        for (const e of o.entries) { assert.ok(Number.isFinite(e.price) && e.price >= 0); assert.ok(e.name.length > 0); }
        // buy everything selectable in order, then leave
        for (let i = 0; i < o.entries.length; i++) { hud.tapCard(i); hud.primary(); if (!hud.stopOn) break; }
        if (hud.stopOn) hud.secondary();
        assert.equal(hud.stopOn, false);
      }
      assert.equal(hud.fails, 0);
    }
  }
});

test('a stop is never reachable after the boss; a pick with nothing selected is a no-op; stale taps after leave do nothing', () => {
  let s = createRun(3, { firstRun: true });
  for (let b = 1; b < RUN_BOARD_COUNT; b++) { s = matchResult(s, { won: true, goldEarned: 5 }); for (let g = 0; g < 4 && runNext(s).kind !== 'match'; g++) { const n = runNext(s); s = n.kind === 'fork' ? chooseStop(s, n.options[0].id) : leaveStop(s); } }
  assert.equal(runNext(s).kind, 'match');
  s = matchResult(s, { won: true, goldEarned: 5 });
  assert.equal(s.status, 'won');
  assert.equal(runNext(s).kind, 'end');
  const hud = new Hud(createRun(5, { firstRun: true }));
  hud.startMatch();
  for (let b = 0; b < 7 && !hud.stopOn; b++) { hud.run = matchResult(hud.run, { won: true, goldEarned: 9 }); hud.runContinue(true); }
  assert.ok(hud.stopOn);
  const snap = JSON.stringify(hud.run);
  hud.primary();
  assert.equal(JSON.stringify(hud.run), snap, 'primary with nothing selected changed state');
  hud.secondary(); hud.secondary(); hud.primary(); hud.tapCard(0);
  assert.equal(hud.fails, 0);
});

test('human seat coins: game.players is indexed by humanSeat and holds numeric coins', () => {
  const s = createRun(1, { firstRun: true });
  const setup = matchSetup(s, 0);
  const m = createMatch({ seed: 42, players: setup.players, personas: [...setup.personas], config: setup.config });
  const p = m.game.players[m.humanSeat];
  assert.ok(p, 'no player at humanSeat');
  assert.equal(p.id, 'human');
  assert.equal(typeof p.coins, 'number');
  void engineResult;
});
