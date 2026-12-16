// Headless balance simulator: plays whole roguelike runs with an AI standing in for the human seat.
// Run from the project root:
//   node --experimental-strip-types --import ./tests/ts-resolve.mjs tests/sim/runBalance.mjs [--runs=500] [--seed=base] [--out=file.json] [--dump-map] ...
// See printHelp() for every flag. Deterministic from --seed. Does not touch game code: variants are applied to the created match state here.
import { createMatch, commit, matchResult as playResult } from '../../scripts/core/matchController.ts';
import { chooseIntent } from '../../scripts/core/ai.ts';
import { applyIntent, netWorth, carryWorth } from '../../scripts/core/rules.ts';
import { createRng } from '../../scripts/core/rng.ts';
import * as R from '../../scripts/core/runData.ts';
import { DEFAULTS, GAME_DATA } from '../../scripts/core/data.ts';

// ------------------------------------------------------------------ args
const argv = {};
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) argv[m[1]] = m[2] === undefined ? true : m[2];
}
const num = (k, d) => (argv[k] === undefined || argv[k] === true || argv[k] === '' ? d : Number(argv[k]));
const str = (k, d) => (argv[k] === undefined || argv[k] === true ? d : String(argv[k]));
/** Comma list of numbers; '-' becomes null (no value). Absent flag gives null. */
function lst(k) {
  if (argv[k] === undefined || argv[k] === true) return null;
  return String(argv[k]).split(',').map((x) => (x.trim() === '-' ? null : Number(x)));
}
const K = {
  runs: num('runs', 500),
  seed: str('seed', 'balance'),
  playerSkill: str('playerSkill', 'average'),
  playerPersona: str('playerPersona', 'balanced'),
  route: str('route', 'random'),
  shop: str('shop', 'greedy'),
  purse: str('purse', 'last'),
  carry: (str('carry', 'none') === 'worth' || str('carry', 'none') === 'carry') ? 'none' : str('carry', 'none'),
  // which figure feeds the carried run gold: 'carry' = the product's carryWorth (default, coins + bribes + set prices); 'worth' = the old rule, netWorth (ogres and castles count)
  carryRule: str('carry', 'none') === 'worth' ? 'worth' : 'carry',
  start1: num('start1', DEFAULTS.start),
  carryFloor: num('carryFloor', 0),
  carryCap: num('carryCap', Infinity),
  winBonus: num('winBonus', 0),
  koOwn: num('koOwn', 0),
  koAny: num('koAny', 0),
  richFrom: num('richFrom', 0),
  richCoins: num('richCoins', NaN),
  richMult: num('richMult', NaN),
  bossRichCoins: num('bossRichCoins', NaN),
  allRivalsStart: num('allRivalsStart', NaN),
  rivalScale: num('rivalScale', NaN),
  stepLimit: num('stepLimit', 30000),
  rivalStartByBoard: lst('rivalStartByBoard'),
  richByBoard: lst('richByBoard'),
  bossRich: num('bossRich', NaN),
  gauntletRich: num('gauntletRich', NaN),
  playerStartByBoard: lst('playerStartByBoard'),
  carryShare: num('carryShare', 1),
  capByBoard: lst('capByBoard'),
  humanEdge: num('humanEdge', 0),
  richBids: str('richBids', 'game'),
  playerRich: str('playerRich', 'off'),
};
const BASE = DEFAULTS.start;
if (argv.help) { printHelp(); process.exit(0); }
if (argv['dump-map']) { dumpMap(); process.exit(0); }
if (!['weak', 'average', 'sharp'].includes(K.playerSkill)) throw new Error('playerSkill must be weak|average|sharp');
if (!['none', 'coins', 'networth'].includes(K.carry)) throw new Error('carry must be none|coins|networth');
if (!['random', 'easy', 'hard'].includes(K.route)) throw new Error('route must be random|easy|hard');
const shopMode = K.shop === 'none' ? { kind: 'none' } : K.shop === 'greedy' ? { kind: 'greedy', reserve: 0 } : /^reserve:(\d+)$/.test(K.shop) ? { kind: 'greedy', reserve: Number(K.shop.split(':')[1]) } : null;
if (!shopMode) throw new Error('shop must be none|greedy|reserve:<n>');
if (!['first', 'last', 'never'].includes(K.purse)) throw new Error('purse must be first|last|never');
if (!['game', 'on', 'off'].includes(K.richBids)) throw new Error('richBids must be on|off');
if (!['on', 'off'].includes(K.playerRich)) throw new Error('playerRich must be on|off');
const CARRY = K.carry !== 'none';

function printHelp() {
  console.log(`flags (--key=value): runs seed playerSkill=weak|average|sharp playerPersona route=random|easy|hard shop=none|greedy|reserve:<n> (reserve:<n> keeps n Favors) purse=first|last|never (when the greedy shop buys the Coin Purse: before or after the power-ups)
 carry=worth|carry (which figure is carried to the next board: worth = old netWorth rule, carry = the product's carryWorth, default) or the older carry=none|coins|networth purse knob; start1 carryFloor carryCap winBonus koOwn koAny richFrom richCoins richMult bossRichCoins allRivalsStart rivalScale
 richBids=on|off (default: the game's RUN_ECONOMY.richBids) playerRich=on|off (default off: the player stand-in bids rich too)
 stepLimit out=<json path> dump-map help`);
}

// ------------------------------------------------------------------ helpers
const hashStr = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN);
const median = (a) => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2; };
const pctl = (a, q) => { if (!a.length) return NaN; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(q * b.length))]; };
const SK = { weak: 1, average: 2, sharp: 3 };

// ------------------------------------------------------------------ one board
/** Plays one board with the human seat driven by chooseIntent(playerSkill, playerPersona). */
/** carryWorth recomputed here without the product's function, for the sanity counter: coins + own bribes + set prices (size 1/2/3 -> price1/2/3). */
function independentCarry(g, seat) {
  let w = g.players[seat].coins;
  for (const k of Object.keys(g.bribes)) if (g.bribes[k].who === seat) w += g.bribes[k].amount;
  for (const k of Object.keys(g.owners)) if (g.owners[k] === seat) w += g.config[`price${GAME_DATA.sets[k].size}`];
  return w;
}

function playBoard(run, matchSeed, rivalCoinsPlan, humanBase) {
  const set = R.matchSetup(run, 0);
  if (K.richBids !== 'game' || K.playerRich === 'on') {
    const mods = { ...(set.config.seatMods ?? {}) };
    for (let i = 0; i < set.players; i++) {
      const on = i === 0 ? K.playerRich === 'on' : K.richBids === 'game' ? mods[i]?.richBids === true : K.richBids === 'on';
      mods[i] = { ...(mods[i] ?? {}), richBids: on };
    }
    set.config = { ...set.config, seatMods: mods };
  }
  if (K.capByBoard) { const cap = K.capByBoard[Math.min(run.boardIndex, K.capByBoard.length) - 1]; if (cap) set.config = { ...set.config, maxRounds: cap }; }
  const node = R.runNode(run);
  const personas = [...set.personas]; personas[0] = K.playerPersona;
  const m = createMatch({ seed: matchSeed, players: set.players, personas, skills: set.skills, config: set.config });
  const g = m.game;
  const hs = m.humanSeat;
  const engineStart = g.players[hs].coins; // config.start + seatMods.startCoins
  const mods = g.config.seatMods?.[hs]?.startCoins ?? 0; // the person's power-up bonus inside engineStart
  // Per-seat start coins come from matchSetup (RUN_ECONOMY via seatMods.startBase); the variant knobs below edit on top of them.
  // Edited before the first step; stats.minCash is filled lazily, and nothing else caches coins (netWorth reads players[].coins).
  const wantHuman = (humanBase === null ? engineStart : humanBase + mods) + K.humanEdge;
  g.players[hs].coins = wantHuman;
  const rivalStarts = [];
  let richStart = null;
  for (const p of g.players) {
    if (p.seat === hs) continue;
    const idx = Number(p.id.slice(2)) - 1; // ai<i>, i = pre-shuffle index (rivals 1..)
    const c = rivalCoinsPlan(idx, p.coins); // p.coins = the rival's engine start from matchSetup
    p.coins = c.coins;
    rivalStarts.push(c.coins);
    if (c.rich) richStart = c.coins;
  }
  if (richStart === null && rivalStarts.length > 1 && Math.max(...rivalStarts) > Math.min(...rivalStarts)) richStart = Math.max(...rivalStarts); // the real game's rich rival
  const humanStart = g.players[hs].coins;
  const brng = createRng(0);
  let steps = 0, kos = 0, kosOwn = 0, kosUnattributed = 0, humanOut = false, hitLimit = false;
  let siegeWins = 0;
  while (m.game.step !== 'over') {
    if (steps++ >= K.stepLimit) { hitLimit = true; break; }
    const st = m.game;
    const seat = st.turn;
    const persona = st.players[seat].persona ?? 'balanced';
    let skill;
    if (seat === hs) skill = K.playerSkill; else skill = m.skills?.[st.players[seat].id];
    brng.setState(m.botRng[seat]);
    const intent = chooseIntent(st, seat, persona, brng, skill);
    m.botRng[seat] = brng.getState();
    const r = applyIntent(st, seat, intent);
    if (!r.ok) throw new Error(`intent rejected seat=${seat} ${JSON.stringify(intent)} ${r.reason}`);
    commit(m, r.state, r.events);
    for (const ev of m.pending) {
      const e = ev.event;
      if (e.type === 'knocked_out') {
        if (e.seat === hs) humanOut = true;
        else { kos++; if (e.creditor === hs) kosOwn++; else if (e.creditor === null) kosUnattributed++; }
      }
      if (e.type === 'siege' && e.win && e.seat === hs) siegeWins++;
    }
    m.pending.length = 0;
    // The game settles the run at once when the person is knocked out mid-board.
    if (humanOut) break;
  }
  const g2 = m.game;
  let won = false, reason;
  if (hitLimit) reason = 'steplimit';
  else if (humanOut) reason = 'bankrupt';
  else { const res = playResult(m); won = !!res && res.humanWon; reason = won ? (res.reason === 'knockout' ? 'win-ko' : 'win-cap') : 'lost-cap'; }
  const endCoins = g2.players[hs].coins;
  return {
    won, reason, hitLimit, humanOut, node, siegeWins, steps,
    humanStart, rivalStarts, richStart, mods,
    endReason: g2.endReason, rounds: g2.round,
    endCoins, endNet: netWorth(g2, hs), endCarry: carryWorth(g2, hs), endCarryIndep: independentCarry(g2, hs), kos, kosOwn, kosUnattributed, kosOwnReal: R.ownKnockouts(g2, hs),
    nRivals: set.players - 1,
    skillMix: node.rivals.map((r) => r.skill),
    humanStartEngine: engineStart,
    startDelta: (set.config.start ?? DEFAULTS.start) - DEFAULTS.start, // a boss restriction (Lean Purses) lowers config.start
    bailoutUsed: (g2.bailouts ?? []).includes(hs),
  };
}

// ------------------------------------------------------------------ stops
function doStop(run) {
  const nx = R.runNext(run);
  let s = run;
  const log = [];
  if (nx.kind === 'shop' && shopMode.kind !== 'none') {
    for (let guard = 0; guard < 10; guard++) {
      const offer = R.stopOffers(s);
      const cands = offer.entries.filter((e) => !e.owned && (e.kind !== 'purse' || K.purse !== 'never') && ((e.currency === 'favors' && s.favors - e.price >= shopMode.reserve && s.favors >= e.price) || (e.currency === 'gems' && s.gems >= e.price)));
      if (!cands.length) break;
      // gems first (they do not compete with Favors), then the Coin Purse when --purse=first, then the most expensive affordable Favors power-up, the Coin Purse last by default
      const rank = (e) => (e.currency === 'gems' ? 0 : e.kind === 'purse' ? (K.purse === 'first' ? 1 : 3) : 2);
      cands.sort((a, b) => (rank(a) !== rank(b) ? rank(a) - rank(b) : b.price - a.price));
      const c = cands[0];
      s = c.kind === 'purse' ? R.buyCoinPurse(s) : c.kind === 'powerup' ? R.buyPowerUp(s, c.id) : c.kind === 'item' ? R.buyItem(s, c.id) : R.buyPawnSkin(s, c.id);
      log.push('buy:' + c.id);
    }
  }
  return { run: R.leaveStop(s), log, spent: run.favors - s.favors };
}

// ------------------------------------------------------------------ one run
function rivalPlanFor(run, node) {
  const board = run.boardIndex;
  const skills = node.rivals.map((r) => r.skill);
  let richIdx = 0;
  skills.forEach((s, i) => { if (SK[s] > SK[skills[richIdx]]) richIdx = i; });
  const at = (list) => list[Math.min(board, list.length) - 1];
  return (idx, startBase) => {
    let c = startBase;
    if (!Number.isNaN(K.allRivalsStart)) c = K.allRivalsStart;
    if (!Number.isNaN(K.rivalScale)) c = Math.round(BASE + K.rivalScale * (board - 1));
    if (K.rivalStartByBoard) c = at(K.rivalStartByBoard) ?? c;
    let rich = false;
    if (K.richByBoard || !Number.isNaN(K.bossRich) || !Number.isNaN(K.gauntletRich)) {
      let v = K.richByBoard ? at(K.richByBoard) : null;
      if (node.boss && !Number.isNaN(K.bossRich)) v = K.bossRich;
      else if (node.gauntlet && !Number.isNaN(K.gauntletRich)) v = K.gauntletRich;
      if (idx === richIdx && v !== null && v !== undefined && v > 0) { c = v; rich = true; }
      else if (K.richByBoard) return { coins: c, rich };
    }
    if (rich) return { coins: c, rich };
    if (K.richFrom > 0 && board >= K.richFrom && idx === richIdx) {
      if (node.boss && !Number.isNaN(K.bossRichCoins)) { c = K.bossRichCoins; rich = true; }
      else if (!Number.isNaN(K.richCoins)) { c = K.richCoins; rich = true; }
      else if (!Number.isNaN(K.richMult)) { c = Math.round(BASE * K.richMult); rich = true; }
    } else if (node.boss && !Number.isNaN(K.bossRichCoins) && idx === richIdx && K.richFrom <= 0) {
      c = K.bossRichCoins; rich = true;
    }
    return { coins: c, rich };
  };
}

function playRun(runIdx, S) {
  const seed = hashStr(`${K.seed}:run:${runIdx}`);
  const rr = (() => { const f = R.mulberry32(hashStr(`${K.seed}:route:${runIdx}`)); return f; })();
  let run = R.createRun(seed);
  let purse = K.start1; // carry modes: the one purse (also run.gold)
  const out = { favorsEarned: 0, favorsSpent: 0, favorsLeft: 0, boards: 0, status: null, endKind: null, reachedBoss: false, boardIndexReached: 0, items: [] };
  while (true) {
    const board = run.boardIndex;
    const node = R.runNode(run);
    const key = boardKey(board, node);
    let humanBase = CARRY ? Math.min(K.carryCap, Math.max(K.carryFloor, board === 1 ? K.start1 : purse)) : (board === 1 && K.start1 !== BASE ? K.start1 : null);
    if (!CARRY && K.playerStartByBoard) humanBase = K.playerStartByBoard[Math.min(board, K.playerStartByBoard.length) - 1] ?? humanBase;
    const purseStart = CARRY ? (board === 1 ? K.start1 : purse) : run.gold;
    S.purseStart.push([key, purseStart, node.boss]);
    const goldBefore = run.gold;
    const powerUpsOwned = run.ownedPowerUpIds.length, itemsOwned = run.ownedItemIds.length;
    const b = playBoard(run, hashStr(`${K.seed}:match:${runIdx}:${board}`), rivalPlanFor(run, node), humanBase);
    const T = (S.boards[key] ??= newBoardStats(board, node));
    out.boards++; out.boardIndexReached = board;
    if (node.boss) out.reachedBoss = true;
    T.reached++;
    if (b.hitLimit) S.stepLimitHits.push({ run: runIdx, board, seed: hashStr(`${K.seed}:match:${runIdx}:${board}`) });
    // sanity: with no start knob the person starts with the starting gold on board 1, else exactly the carried run gold (plus power-up bonuses), as the real game sets it up
    if (!CARRY && humanBase === null && !K.humanEdge && b.humanStart !== b.humanStartEngine) S.check.startMismatch++;
    if (!CARRY && humanBase === null && !K.humanEdge && b.humanStart - b.mods !== Math.max(1, (board === 1 ? DEFAULTS.start : Math.floor(goldBefore)) + b.startDelta)) S.check.startNotPurse++;
    if (b.kosOwn !== b.kosOwnReal && !b.humanOut) S.check.koCount++;
    T.nRivals.push(b.nRivals);
    for (const sk of b.skillMix) T.skillMix[sk]++;
    T.humanStart.push(b.humanStart);
    T.rivalStart.push(mean(b.rivalStarts));
    if (b.richStart !== null) T.richStart.push(b.richStart);
    T.endCoinsAll.push(b.endCoins); T.endNetAll.push(b.endNet);
    T.rounds.push(b.rounds);
    T.owned.push(powerUpsOwned + itemsOwned);
    if (b.endReason === 'rounds') T.capEnds++; else if (b.endReason === 'knockout') T.koEnds++;
    T.kos.push(b.kos); T.kosOwn.push(b.kosOwn); T.kosUnattr += b.kosUnattributed;
    if (b.hitLimit) T.stepLimit++;
    if (!b.won) {
      T.endBy[b.reason] = (T.endBy[b.reason] ?? 0) + 1;
      run = R.matchResult(run, { won: false, siegeWins: b.siegeWins, ownKnockouts: b.kosOwnReal, bailoutUsed: b.bailoutUsed });
      out.favorsLeft = run.favors;
      out.status = 'lost'; out.endKind = b.reason; break;
    }
    T.wins++;
    T.endCoinsWin.push(b.endCoins); T.endNetWin.push(b.endNet);
    // gold for the win: the real function (default) or the carried amount plus bonuses (carry modes)
    const carried = K.carryRule === 'worth' ? b.endNet : b.endCarry; // the figure the chosen rule carries: carryWorth (product) or netWorth (old rule)
    const realAfter = R.goldAfterWin(run, carried, true); // new run gold: exactly that figure at the end (it replaces the purse); bounty and knockouts pay Favors
    const bonus = K.winBonus + K.koOwn * b.kosOwn + K.koAny * b.kos;
    let goldAfter = realAfter + bonus;
    let newPurse = null;
    if (CARRY) {
      newPurse = (K.carry === 'networth' ? b.endCoins + Math.floor(K.carryShare * (b.endNet - b.endCoins)) : b.endCoins) + bonus;
      goldAfter = 0;
    } else {
      // sanity against the documented formula: net worth at end
      const expect = K.carryRule === 'worth' ? b.endNet : b.endCarryIndep;
      if (realAfter !== expect) S.check.goldFormula++;
    }
    const favorsBefore = run.favors;
    run = R.matchResult(run, { won: true, siegeWins: b.siegeWins, goldAfter, ownKnockouts: b.kosOwnReal, bailoutUsed: b.bailoutUsed });
    const favorsGot = run.favors - favorsBefore;
    if (favorsGot !== R.RUN_ECONOMY.favorPerWin + R.RUN_ECONOMY.favorPerOwnKnockout * b.kosOwnReal) S.check.favorFormula++;
    if (run.ownedPowerUpIds.some((id) => id !== 'second-wind')) S.check.expiry++;
    out.favorsEarned += favorsGot;
    T.favorsEarned.push(favorsGot);
    if (CARRY) run = { ...run, gold: newPurse };
    else if (run.gold !== realAfter + bonus) S.check.goldReal++;
    purse = run.gold;
    T.purseAfter.push(run.gold);
    T.favorsBalance.push(run.favors);
    if (run.status === 'won') { out.status = 'won'; out.endKind = 'won'; out.favorsLeft = run.favors; break; }
    if (run.position.phase === 'stop') {
      const kind = R.runNext(run).kind;
      const r = doStop(run);
      run = r.run;
      purse = run.gold;
      out.favorsSpent += r.spent;
      T.favorsSpent.push(r.spent);
      T.stopKind = kind;
      T.purseAfterStop.push(run.gold);
    }
    // choose the next node
    const opts = R.branchNextNodes(R.runMap(run), R.runNode(run).id);
    const map = R.runMap(run);
    let pick;
    if (K.route === 'random') pick = opts[Math.floor(rr() * opts.length)];
    else {
      const sc = (id) => R.branchDifficulty(map.nodes.find((n) => n.id === id).rivals) * 10 + map.nodes.find((n) => n.id === id).rivals.length;
      const best = opts.reduce((a, id) => (K.route === 'easy' ? (sc(id) < sc(a) ? id : a) : (sc(id) > sc(a) ? id : a)), opts[0]);
      const ties = opts.filter((id) => sc(id) === sc(best));
      pick = ties[Math.floor(rr() * ties.length)];
    }
    run = R.chooseNode(run, pick);
  }
  out.items = [...run.ownedPowerUpIds, ...run.ownedItemIds];
  return out;
}

function boardKey(board, node) { return `${board}${node.gauntlet ? ' gauntlet' : node.boss ? ' boss' : ''}`; }
function newBoardStats(board, node) {
  return {
    label: boardKey(board, node), board, gauntlet: node.gauntlet, boss: node.boss, reached: 0, wins: 0, nRivals: [], skillMix: { weak: 0, average: 0, sharp: 0 },
    humanStart: [], rivalStart: [], richStart: [], endCoinsWin: [], endCoinsAll: [], endNetWin: [], endNetAll: [], rounds: [], capEnds: 0, koEnds: 0, kos: [], kosOwn: [], kosUnattr: 0,
    favorsEarned: [], favorsSpent: [], favorsBalance: [], purseAfter: [], purseAfterStop: [], owned: [], stepLimit: 0, endBy: {},
  };
}

// ------------------------------------------------------------------ main
const S = { purseStart: [], boards: {}, stepLimitHits: [], check: { startMismatch: 0, startNotPurse: 0, koCount: 0, goldFormula: 0, goldReal: 0, favorFormula: 0, expiry: 0 } };
const runs = [];
const t0 = Date.now();
for (let i = 0; i < K.runs; i++) runs.push(playRun(i, S));
const ms = Date.now() - t0;

const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : '-');
const pct = (x) => (Number.isFinite(x) ? (100 * x).toFixed(1) + '%' : '-');
const keys = Object.keys(S.boards).sort((a, b) => parseInt(a) - parseInt(b) || a.localeCompare(b));
const boardRows = keys.map((k) => {
  const T = S.boards[k];
  const sm = T.nRivals.length ? T.skillMix : null;
  const tot = T.reached;
  return {
    board: T.label, reached: T.reached, wins: T.wins, winRate: T.wins / T.reached,
    meanRivals: mean(T.nRivals), skillMixPerBoard: { weak: T.skillMix.weak / tot, average: T.skillMix.average / tot, sharp: T.skillMix.sharp / tot },
    playerStart: mean(T.humanStart), medianPlayerStart: median(T.humanStart), p10PlayerStart: pctl(T.humanStart, 0.1), p90PlayerStart: pctl(T.humanStart, 0.9),
    meanPurseStartOfBoard: mean(S.purseStart.filter((x) => x[0] === k).map((x) => x[1])), rivalStart: mean(T.rivalStart), richRivalStart: mean(T.richStart),
    endCoinsWin: mean(T.endCoinsWin), endCoinsAll: mean(T.endCoinsAll), endNetWin: mean(T.endNetWin), endNetAll: mean(T.endNetAll),
    meanRounds: mean(T.rounds), capShare: T.capEnds / tot, koShare: T.koEnds / tot,
    meanKos: mean(T.kos), meanKosByPlayer: mean(T.kosOwn), kosUnattributed: T.kosUnattr,
    favorsEarned: mean(T.favorsEarned), favorsSpent: mean(T.favorsSpent), favorsBalanceAfterStop: mean(T.favorsBalance),
    purseAfterBoard: mean(T.purseAfter), purseAfterStop: mean(T.purseAfterStop), stopKind: T.stopKind ?? null, ownedAtStart: mean(T.owned),
    stepLimitHits: T.stepLimit, endBy: T.endBy,
  };
});
const won = runs.filter((r) => r.status === 'won').length;
const reachedBoss = runs.filter((r) => r.reachedBoss).length;
const ends = {};
for (const r of runs) ends[r.endKind] = (ends[r.endKind] ?? 0) + 1;
const itemCounts = {};
for (const r of runs) for (const id of r.items) itemCounts[id] = (itemCounts[id] ?? 0) + 1;
const overall = {
  runs: runs.length, meanPurseAtBossStart: mean(S.purseStart.filter((x) => x[2]).map((x) => x[1])), bossBeatenShare: won / runs.length, reachBossShare: reachedBoss / runs.length,
  meanFavorsEarnedPerRun: mean(runs.map((r) => r.favorsEarned)), meanFavorsSpentPerRun: mean(runs.map((r) => r.favorsSpent)), meanFavorsLeftAtRunEnd: mean(runs.map((r) => r.favorsLeft)), meanGemsFromFavors: mean(runs.map((r) => R.favorGems(r.favorsLeft))),
  medianBoardReached: median(runs.map((r) => r.boardIndexReached)), runEnds: ends, itemsOwnedAtRunEnd: itemCounts,
  stepLimitHits: S.stepLimitHits.length, msTotal: ms, msPerRun: ms / runs.length,
};
const knobs = { ...K, carryCap: Number.isFinite(K.carryCap) ? K.carryCap : 'none', richBids: K.richBids === 'game' ? (R.RUN_ECONOMY.richBids ? 'on (game)' : 'off (game)') : K.richBids };
const report = { knobs, overall, boards: boardRows, sanity: S.check, stepLimitMatches: S.stepLimitHits.slice(0, 20) };

const L = [];
L.push('# Run balance simulation', '', '## Knobs', '```', ...Object.entries(knobs).map(([k, v]) => `${k}=${Number.isNaN(v) ? 'unset' : v}`), '```', '');
L.push('## Overall', '',
  `- mean purse at boss start: ${f(overall.meanPurseAtBossStart, 1)}`, `- runs: ${overall.runs}; boss beaten: ${pct(overall.bossBeatenShare)}; reached boss: ${pct(overall.reachBossShare)}; median board reached: ${overall.medianBoardReached}`,
  `- run endings: ${Object.entries(ends).map(([k, v]) => `${k} ${v} (${pct(v / runs.length)})`).join(', ')}  (bankrupt = knocked out mid-board; lost-cap = lower net worth at the round cap)`,
  `- Favors per run: earned ${f(overall.meanFavorsEarnedPerRun, 1)}, spent ${f(overall.meanFavorsSpentPerRun, 1)}, left at run end ${f(overall.meanFavorsLeftAtRunEnd, 1)} (= ${f(overall.meanGemsFromFavors)} gems)`,
  `- step-limit hits: ${overall.stepLimitHits}; time ${(ms / 1000).toFixed(1)}s total, ${f(overall.msPerRun, 1)} ms/run`,
  `- power-ups/items owned at run end (count of runs): ${Object.entries(itemCounts).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`, '');
L.push('## Per board', '',
  '| board | reached | win% | rivals | skills w/a/s | P start | R start | rich R | P coins end win/all | P net end win/all | rounds | cap% | ko% | KOs (by P) | purse after board | after stop | Favors earned | Favors spent | Favors after stop | owned |',
  '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const r of boardRows) {
  L.push(`| ${r.board} | ${r.reached} | ${pct(r.winRate)} | ${f(r.meanRivals)} | ${f(r.skillMixPerBoard.weak)}/${f(r.skillMixPerBoard.average)}/${f(r.skillMixPerBoard.sharp)} | ${f(r.playerStart)} | ${f(r.rivalStart)} | ${f(r.richRivalStart)} | ${f(r.endCoinsWin, 1)}/${f(r.endCoinsAll, 1)} | ${f(r.endNetWin, 1)}/${f(r.endNetAll, 1)} | ${f(r.meanRounds, 1)} | ${pct(r.capShare)} | ${pct(r.koShare)} | ${f(r.meanKos)} (${f(r.meanKosByPlayer)}) | ${f(r.purseAfterBoard, 1)} | ${f(r.purseAfterStop, 1)}${r.stopKind ? ' ' + r.stopKind : ''} | ${f(r.favorsEarned)} | ${f(r.favorsSpent)} | ${f(r.favorsBalanceAfterStop)} | ${f(r.ownedAtStart)} |`);
}
L.push('', 'Favor income (won boards, mean per board): ' + boardRows.map((r) => `${r.board}=${f(r.favorsEarned)}`).join(' '));
L.push('Favors in hand on arrival at each market (meaningful with --shop=none; mean over runs that arrive): ' + boardRows.filter((r) => r.stopKind).map((r) => `after ${r.board}=${f(r.favorsBalanceAfterStop)}`).join(' '));
L.push('', 'Loss causes per board: ' + boardRows.map((r) => `${r.board}: ${JSON.stringify(r.endBy)}`).join('; '));
L.push(`Unattributed knockouts (creditor null): ${boardRows.map((r) => `${r.board}=${r.kosUnattributed}`).join(' ')}`);
L.push('', `Sanity (all should be 0): ${JSON.stringify(S.check)}`);
if (S.stepLimitHits.length) L.push('', `Step-limit matches (first 20): ${JSON.stringify(S.stepLimitHits.slice(0, 20))}`);
console.log(L.join('\n'));
if (argv.out && argv.out !== true) {
  const { writeFileSync } = await import('node:fs');
  writeFileSync(String(argv.out), JSON.stringify(report, null, 1));
}

// ------------------------------------------------------------------ dump-map
function dumpMap() {
  const o = [];
  const sk = (list) => list.join('+');
  o.push('# Run map rules (read from live constants)', '');
  o.push(`Boards per run: ${R.RUN_BOARD_COUNT} (5 via the gauntlet shortcut). Start gold ${R.RUN_START_GOLD}; every seat starts a board with ${DEFAULTS.start} coins (+ person's startCoins mods). Gold carries between boards: ${R.GOLD_CARRIES_BETWEEN_BOARDS}.`);
  o.push(`Win gold = net worth at end x ${R.GOLD_PER_COIN}; the next board starts with exactly that (no floor). Win Favors = flat ${R.RUN_ECONOMY.favorPerWin} (rival skill does not matter) + ${R.RUN_ECONOMY.favorPerOwnKnockout} per own knockout; ${R.RUN_ECONOMY.favorsPerGem} leftover Favors = 1 gem. Reward tiers: tier2 at difficulty ${R.BRANCH_TIER_THRESHOLDS.tier2}, tier3 at ${R.BRANCH_TIER_THRESHOLDS.tier3}.`);
  o.push(`Gems: win ${R.GEM_REWARDS.matchWin}, per siege win ${R.GEM_REWARDS.siegeWin}, boss ${R.GEM_REWARDS.boss}. Stops after boards ${JSON.stringify(R.STOP_AFTER_BOARDS)} (every stop is a market: after boards 2 and 4, plus right before the boss; the board-5 stop exists on the normal route only, the gauntlet route's board-4 stop already precedes the boss); market offers ${R.SHOP_OFFER_COUNT} entries (power-ups plus the Coin Purse; no gem items). Boss restrictions per run: ${R.BOSS_RESTRICTION_COUNT}. Round cap floor after board 1: ${R.NODE_MIN_ROUNDS.full}.`, '');
  o.push('## Rules per board number played (rules board -> LADDER config)', '', '| board # | ladder board | sideCards | castles | siege | swingAcross | layaway | bailout | maxRounds (effective) | boardLen |', '|---|---|---|---|---|---|---|---|---|---|');
  const rows = [];
  R.RULES_BOARD_BY_BOARD.forEach((lb, i) => rows.push([`${i + 1}${i + 1 === R.RULES_BOARD_BY_BOARD.length ? '+' : ''}`, lb]));
  rows.push(['gauntlet', R.GAUNTLET_RULES_BOARD], ['boss', R.BOSS_RULES_BOARD]);
  for (const [lab, lb] of rows) {
    const c = R.LADDER[lb - 1].config;
    const eff = lab === '1' ? c.maxRounds : Math.max(c.maxRounds ?? 0, R.NODE_MIN_ROUNDS.full);
    o.push(`| ${lab} | ${lb} | ${JSON.stringify(c.sideCards)} | ${c.castles} | ${c.siege} | ${c.swingAcross} | ${c.layaway ?? DEFAULTS.layaway} | ${c.bailout} | ${eff} (ladder ${c.maxRounds}) | ${c.boardLen} |`);
  }
  o.push('', 'Board 1 in a first-ever run is the scripted lesson (cap ' + R.LESSON_MAX_ROUNDS + '); the sim plays the normal board 1 (cap ' + R.BOARD_ONE_MAX_ROUNDS + ').', '');
  o.push('## Rivals per map row', '', '| row | profiles (skills; difficulty; Favors paid) |', '|---|---|');
  const prof = (p) => `${sk(p.skills)}; d=${R.branchDifficulty(p.skills.map((s) => ({ skill: s })))}; Favors ${R.RUN_ECONOMY.favorPerWin} flat`;
  o.push(`| 1 start | ${prof(R.BRANCH_START_PROFILE)} |`);
  for (const row of Object.keys(R.BRANCH_ROW_PROFILES)) o.push(`| ${row} | ${R.BRANCH_ROW_PROFILES[row].map(prof).join(' / ')} |`);
  o.push(`| gauntlet (shortcut, row ${R.BRANCH_GAUNTLET_ROW}) | ${prof(R.BRANCH_GAUNTLET_PROFILE)} |`, `| 6 boss | ${prof(R.BRANCH_BOSS_PROFILE)}; personas ${R.BRANCH_BOSS_PERSONAS.join(', ')} (+ third seeded) |`);
  o.push('', `Row sizes ${JSON.stringify(R.BRANCH_ROW_SIZES)}. Skill personas: ${JSON.stringify(R.BRANCH_SKILL_PERSONAS)}.`, '');
  o.push('## Map layouts (links)', '');
  for (const id of R.BRANCH_MAP_IDS) o.push(`- ${id}: ${R.BRANCH_LAYOUTS[id].nodes.map((n) => `${n.id}(r${n.row})->${n.links.join(',') || 'boss'}`).join('; ')}`);
  o.push('', '## Boss restrictions (one per run, seeded)', '');
  for (const r of R.BOSS_RESTRICTIONS) o.push(`- ${r.id}: ${r.text}`);
  o.push('', '## Power-ups (Favors; market price; next board only)', '', '| id | price | scope | effect |', '|---|---|---|---|');
  for (const p of R.POWER_UPS) o.push(`| ${p.id} | ${p.price} | ${p.scope} | ${p.effect} |`);
  o.push('', '## Permanent items (gems; price per level)', '', '| id | prices | scope | effect |', '|---|---|---|---|');
  for (const p of R.PERMANENT_ITEMS) o.push(`| ${p.id} | ${p.prices.join('/')} | ${p.scope} | ${p.effect} |`);
  o.push('', '## Example generated maps (seed 1)', '');
  for (const id of R.BRANCH_MAP_IDS) {
    const map = R.generateBranchMap(id, 1);
    o.push(`- ${id}: ` + map.nodes.map((n) => `${n.id}[${n.rivals.map((r) => r.skill + ':' + r.persona).join(',')}; tier ${n.rewardTier}; Favors ${R.RUN_ECONOMY.favorPerWin} flat]`).join(' '));
  }
  console.log(o.join('\n'));
}
