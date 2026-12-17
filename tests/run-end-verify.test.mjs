import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  createRun, runNext, chooseNode, matchResult, leaveStop, buyCoinPurse, stopOffers, encodeSave, decodeSave, defaultSave, saveFromRun,
  createRunFromProfile, defaultProfile, profileAfterRun, GEM_REWARDS, RUN_BOARD_COUNT, SAVE_VERSION, PERMANENT_ITEMS, runNode, mulberry32,
} from '../scripts/core/runData.ts';

// 2026-12-07 (runend-1): run-end overlay, RunState.gemsEarned, per-board siege win counting. DcHud.ts imports the SDK so its logic is checked by text.
const read = (rel) => fs.readFileSync(new URL('../' + rel, import.meta.url), 'utf8').split('\r\n').join('\n');
const HUD = read('scripts/DcHud.ts');
const XAML = read('UI/DcHud.xaml');


// Mirrors runData.ts checksumOf/withChecksum (FNV-1a, 8 hex chars appended) so tests can hand-edit the JSON.
const checksum = (t) => { let h = 0x811c9dc5; for (let i = 0; i < t.length; i++) h = Math.imul(h ^ t.charCodeAt(i), 0x01000193) >>> 0; return h.toString(16).padStart(8, '0'); };
const unpack = (text) => JSON.parse(text.slice(0, -8));
const repack = (o) => { const j = JSON.stringify(o); return j + checksum(j); };

/** Plays a run to its end; returns {run, sumAdded} where sumAdded is the gems added to the balance by matchResult. */
function playRun(seed, { winAll = true, loseAt = 0, siege = 2, gauntlet = false } = {}) {
  let s = createRun(seed);
  let sum = 0;
  let guard = 0;
  while (s.status === 'playing' && guard++ < 40) {
    const n = runNext(s);
    if (n.kind === 'match') {
      const won = winAll && s.boardIndex !== loseAt;
      const before = s.gems;
      s = matchResult(s, { won, siegeWins: siege, goldEarned: 5 });
      sum += s.gems - before;
    } else if (n.kind === 'choose') {
      const pick = (gauntlet && n.options.find((o) => o.id === 'gauntlet')) || n.options[0];
      s = chooseNode(s, pick.id);
    } else if (n.kind === 'shop' || n.kind === 'powerup' || n.kind === 'stop') s = leaveStop(s);
    else break;
  }
  return { run: s, sum };
}

test('gemsEarned starts at 0 and equals the gems added across full runs (win, loss, boss)', () => {
  assert.equal(createRun(7).gemsEarned, 0);
  for (let seed = 1; seed <= 40; seed++) {
    for (const siege of [0, 1, 3]) {
      const w = playRun(seed, { siege });
      assert.equal(w.run.status, 'won', `seed ${seed}`);
      assert.equal(w.run.gemsEarned, w.sum);
      assert.equal(w.run.gemsEarned, w.run.gems);
      const boards = w.run.history.filter((h) => h.type === 'match').length;
      assert.equal(w.run.gemsEarned, boards * GEM_REWARDS.matchWin + boards * siege * GEM_REWARDS.siegeWin + GEM_REWARDS.boss);
      const l = playRun(seed, { loseAt: 3, siege });
      assert.equal(l.run.status, 'lost');
      assert.equal(l.run.gemsEarned, l.sum);
      assert.equal(l.run.history.filter((h) => h.type === 'match' && h.won).length, 2);
    }
    const l1 = playRun(seed, { loseAt: 1 });
    assert.equal(l1.run.gemsEarned, 0);
    assert.equal(l1.run.history.filter((h) => h.type === 'match' && h.won).length, 0);
  }
});

test('spending gems does not reduce gemsEarned; profile gems start does not count as earned', () => {
  const p = { ...defaultProfile(), gems: 500 };
  let s = createRunFromProfile(5, p);
  assert.equal(s.gems, 500);
  assert.equal(s.gemsEarned, 0);
  s = matchResult(s, { won: true, siegeWins: 2 });
  assert.equal(s.gemsEarned, 5);
  // walk to a shop stop and buy with Favors: gems and gemsEarned are untouched; the market never sells for gems
  s = createRunFromProfile(5, { ...p, gems: 500 });
  let bought = false;
  for (let g = 0; g < 30 && s.status === 'playing' && !bought; g++) {
    const n = runNext(s);
    if (n.kind === 'match') s = matchResult(s, { won: true, siegeWins: 1 });
    else if (n.kind === 'choose') s = chooseNode(s, n.options[0].id);
    else if (n.kind === 'shop') {
      assert.ok(stopOffers(s).entries.every((x) => x.currency === 'favors'));
      s = { ...s, favors: 50 };
      const g0 = s.gems, e0 = s.gemsEarned;
      s = buyCoinPurse(s);
      assert.equal(s.gems, g0);
      assert.equal(s.gemsEarned, e0);
      bought = true;
    } else s = leaveStop(s);
  }
  assert.ok(bought, 'a market purchase was made');
  const r = playRun(9, {});
  assert.ok(r.run.gemsEarned > 0);
});

test('negative / fractional / NaN siegeWins never reduce or break gemsEarned', () => {
  let s = createRun(3);
  s = matchResult(s, { won: true, siegeWins: -4 });
  assert.equal(s.gemsEarned, GEM_REWARDS.matchWin);
  const t = matchResult(createRun(3), { won: true, siegeWins: 2.9 });
  assert.equal(t.gemsEarned, GEM_REWARDS.matchWin + 2);
  const u = matchResult(createRun(3), { won: true, siegeWins: NaN });
  assert.equal(u.gemsEarned, GEM_REWARDS.matchWin);
});

test('encodeSave/decodeSave round-trips gemsEarned (17th element, SAVE_VERSION 2); lost and won runs too', () => {
  assert.equal(SAVE_VERSION, 2);
  for (const seed of [1, 2, 3, 11, 25]) {
    for (const opts of [{ siege: 2 }, { loseAt: 2, siege: 4 }]) {
      const { run } = playRun(seed, opts);
      const text = encodeSave(saveFromRun(defaultProfile(), run, null));
      const d = decodeSave(text);
      assert.equal(d.ok, true, JSON.stringify(d));
      assert.equal(d.data.run.gemsEarned, run.gemsEarned);
      assert.deepEqual(d.data.run, run);
      const arr = unpack(text).r;
      assert.ok(Array.isArray(arr) && arr.length === 20, 'run encodes as 20 elements');
    }
  }
  // mid-run (playing) round trip with earned > 0 and spent gems
  let s = matchResult(createRun(8), { won: true, siegeWins: 3 });
  const d = decodeSave(encodeSave(saveFromRun(defaultProfile(), s, null)));
  assert.equal(d.data.run.gemsEarned, 6);
});

test('a legacy 16-element run decodes with gemsEarned 0 and re-encodes as 20', () => {
  let s = matchResult(createRun(8), { won: true, siegeWins: 1 });
  const text = encodeSave(saveFromRun(defaultProfile(), s, null));
  const parsed = unpack(text);
  const path = [];
  const find = (o) => {
    if (Array.isArray(o) && o.length === 20 && typeof o[0] === 'number' && typeof o[1] === 'string') return o;
    if (o && typeof o === 'object') for (const k of Object.keys(o)) { const r = find(o[k]); if (r) { path.push(k); return r; } }
    return null;
  };
  const arr = find(parsed);
  assert.ok(arr, 'found the run array');
  arr.length = 16; // drops gemsEarned, favors, favorsEarned
  const d = decodeSave(repack(parsed));
  assert.equal(d.ok, true, JSON.stringify(d).slice(0, 300));
  assert.equal(d.data.run.gemsEarned, 0);
  assert.equal(d.data.run.favors, 0);
  assert.equal(d.data.run.favorsEarned, 0);
  assert.equal(d.data.run.gems, s.gems);
  assert.equal(decodeSave(encodeSave(d.data)).data.run.gemsEarned, 0);
});

test('a garbage gemsEarned is rejected, not clamped', () => {
  const s = createRun(4);
  const parsed = unpack(encodeSave(saveFromRun(defaultProfile(), s, null)));
  const find = (o) => {
    if (Array.isArray(o) && o.length === 20 && typeof o[1] === 'string') return o;
    if (o && typeof o === 'object') for (const k of Object.keys(o)) { const r = find(o[k]); if (r) return r; }
    return null;
  };
  find(parsed)[16] = -3;
  const d = decodeSave(repack(parsed));
  assert.ok(!d.ok || d.data.run === null, 'negative gemsEarned does not yield a run');
});

test('gauntlet total: runBoardTotal text matches the real number of boards of a won gauntlet run', () => {
  assert.match(HUD, /function runBoardTotal\(run: RunState\): number \{\n  return run\.visited\.includes\('gauntlet'\) \? RUN_BOARD_COUNT - 1 : RUN_BOARD_COUNT;/);
  let sawGauntlet = false;
  for (let seed = 1; seed <= 60; seed++) {
    const { run } = playRun(seed, { gauntlet: true });
    if (run.status !== 'won') continue;
    const total = run.visited.includes('gauntlet') ? RUN_BOARD_COUNT - 1 : RUN_BOARD_COUNT;
    if (run.visited.includes('gauntlet')) sawGauntlet = true;
    const cleared = run.history.filter((h) => h.type === 'match' && h.won === true).length;
    assert.equal(cleared, total, `seed ${seed} visited ${run.visited}`);
    assert.equal(run.visited.length, total);
  }
  assert.ok(sawGauntlet, 'at least one seed offered the gauntlet');
});

test('DcHud siege counting: only the human\'s won sieges, counted once in afterStep, reset in startMatch, paid in runOnEnd', () => {
  const lines = HUD.split('\n');
  assert.equal(lines.filter((l) => l.includes('this.boardSiegeWins += 1')).length, 1);
  assert.equal(lines.filter((l) => /this\.boardSiegeWins = 0;/.test(l)).length, 1);
  const inc = HUD.indexOf('this.boardSiegeWins += 1');
  const afterStepAt = HUD.indexOf('private afterStep(');
  const nextMethod = HUD.indexOf('\n  private ', afterStepAt + 10);
  assert.ok(inc > afterStepAt && inc < nextMethod, 'increment lives in afterStep');
  assert.match(HUD, /m\.event\.type === 'siege' && m\.event\.win && m\.event\.seat === match\.humanSeat/);
  const start = HUD.indexOf('private startMatch(');
  const reset = HUD.indexOf('this.boardSiegeWins = 0;');
  assert.ok(reset > start && reset < start + 3000, 'reset inside startMatch');
  assert.match(HUD, /siegeWins: this\.boardSiegeWins,/);
  // every path that starts a run board goes through startMatch (next board, new run, retry): no other startMatch-bypassing assignment of match
  const matchAssigns = [...HUD.matchAll(/this\.match = (?!null)/g)].length;
  assert.ok(matchAssigns >= 1);
  const startAt = HUD.indexOf('private startMatch(');
  const assignAt = HUD.indexOf('this.match = ', startAt);
  assert.ok(assignAt > startAt && assignAt < startAt + 6000, 'match assignment sits in startMatch');
  // the 5 non-null assignments: 3 in startMatch (lesson, variant, scrimmage), 2 tutorial hand-offs (no run, no run siege payout)
  assert.equal([...HUD.matchAll(/this\.match = (?!null)/g)].length, 5);
});

test('siege event shape: seat is the attacker and win means the attacker won (a successful defense is not counted)', () => {
  const types = read('scripts/core/types.ts');
  const i = types.indexOf("type: 'siege';\n      seat: Seat;\n      defender: Seat;");
  assert.ok(i > 0);
  const rules = read('scripts/core/rules.ts');
  assert.match(rules, /type: 'siege',\n    seat,\n    defender: o\.owner,/);
});

test('run-end overlay wiring: render swaps the panels, startMatch/goToMenu clear, XAML binds and buttons', () => {
  assert.match(HUD, /vm\.showEnd = endShown && !runOver;/);
  assert.match(HUD, /vm\.runEndShow = endShown && runOver;/);
  assert.match(HUD, /const runOver = this\.run !== null && this\.variant !== null && this\.run\.status !== 'playing';/);
  assert.equal(HUD.split('this.viewModel.runEndShow = false;').length - 1, 2);
  for (const b of ['runEndShow', 'runEndTitle', 'runEndLine', 'runEndBoards', 'runEndGems']) {
    assert.ok(new RegExp(`public ${b}: (boolean|string) = `).test(HUD), b);
    assert.ok(XAML.includes(`{Binding ${b}`), b);
  }
  const grid = XAML.slice(XAML.indexOf('<Grid Visibility="{Binding runEndShow'));
  const body = grid.slice(0, grid.indexOf('</Grid>'));
  assert.ok(body.includes('Command="{Binding events.onPlayAgain}"') && body.includes('Text="New run"'));
  assert.ok(body.includes('Command="{Binding events.onEndMenu}"') && body.includes('Text="Menu"'));
  assert.ok(!/FontWeight/.test(body));
  // tapPlayAgain on a finished run creates a fresh run (a leftover lost/won status cannot reopen the panel after it)
  const tp = HUD.slice(HUD.indexOf('private tapPlayAgain('), HUD.indexOf('private runOnEnd('));
  // behavior, not shape: the fresh run comes from the profile (createRunFromProfile), with a fresh seed, and is not saved twice-created
  assert.match(tp, /this\.run = createRunFromProfile\(/);
  assert.match(tp, /newRunSeed\(\)/);
  assert.match(tp, /this\.startMatch\(board\.players, board\);/);
  // a scrimmage / tutorial never has a run
  assert.ok(HUD.includes('this.run = null;\n    this.runCanAdvance = false;\n    this.hideMap();'), 'goToMenu clears run');
});

test('player text is American English', () => {
  const body = HUD.slice(HUD.indexOf("vm.runEndTitle ="), HUD.indexOf("vm.runEndGems"));
  assert.ok(!/colour|favour|honour|armour|defence/i.test(body));
});
