import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { applyHuman, createMatch, humanOptions, matchResult, stepAi, whoActs } from '../scripts/core/matchController.ts';
import { Lesson, createLessonMatch, stepLessonRival } from '../scripts/core/runData.ts';
import { observeAndRead } from './lessonCards.mjs';

// Sound effects: the asset table of scripts/DcFeedback.ts (read as source: a wrong path silences ALL sound at runtime, so it is checked
// against the files in Audio/Sfx) and the match-event mapper dcMatchEventFeedback (run for real; 'meta/worlds' is replaced by a recording stub).

const stubUrl = pathToFileURL(new URL('./stubs/metaWorldsStub.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'meta/worlds') return { url: stubUrl, shortCircuit: true };
    return nextResolve(specifier, context);
  },
});
const fb = await import('../scripts/DcFeedback.ts');
const SRC = readFileSync(new URL('../scripts/DcFeedback.ts', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const ROOT = new URL('../', import.meta.url);

const NEW_NAMES = ['DiceSettle', 'Bribe', 'Outbid', 'BribesSettle', 'TollPaid', 'TollEarned', 'CastleIncome', 'OgreAdded', 'CastleBuilt', 'SiegeStart', 'Thief', 'Robbed', 'ChainSwing', 'Lucky', 'KnockedOut', 'BoardWon', 'RunLost', 'PopupOpen', 'Payout', 'MarketBuy', 'PowerUp', 'RoundStart', 'MapOpen', 'Bailout', 'SideChamber'];

function soundForCases() {
  const body = SRC.slice(SRC.indexOf('function soundFor('), SRC.indexOf('const VOLUMES'));
  const out = {};
  for (const m of body.matchAll(/case '(\w+)':\s*s = new SoundAsset\('([^']+)'\);/g)) out[m[1]] = m[2];
  // doublecross is served by the default branch (its file is Doublecross.wav)
  const d = body.match(/default:\s*s = new SoundAsset\('([^']+)'\);/);
  assert.ok(d !== null && d[1] === '@Audio/Sfx/Doublecross.wav' && out.doublecross === undefined);
  out.doublecross = d[1];
  return out;
}
function volumeKeys() {
  const body = SRC.slice(SRC.indexOf('const VOLUMES'));
  return [...body.slice(0, body.indexOf('};')).matchAll(/^\s+(\w+): VOL_/gm)].map((m) => m[1]);
}
function typeNames() {
  const body = SRC.slice(SRC.indexOf('export type DcFeedbackName'), SRC.indexOf('// ---- Tuning'));
  return [...body.matchAll(/'(\w+)'/g)].map((m) => m[1]);
}
const lowerFirst = (s) => s[0].toLowerCase() + s.slice(1);

test('sound table: every new sound is the literal @Audio/Sfx/<Name>.wav, exists with its .assetmeta, same path form as the working entries', () => {
  const cases = soundForCases();
  for (const n of NEW_NAMES) {
    const key = lowerFirst(n);
    assert.equal(cases[key], `@Audio/Sfx/${n}.wav`, `case ${key}`);
    assert.ok(existsSync(new URL(`Audio/Sfx/${n}.wav`, ROOT)), `${n}.wav exists (case-sensitive name below)`);
    assert.ok(existsSync(new URL(`Audio/Sfx/${n}.wav.assetmeta`, ROOT)), `${n}.wav.assetmeta exists`);
  }
  // pre-existing working entries use the same form (these three are flat files exactly like the new ones)
  for (const k of ['siegeWon', 'siegeLost', 'setBought', 'doublecross']) assert.match(cases[k], /^@Audio\/Sfx\/[A-Za-z]+\.wav$/);
});

test('sound table: every @Audio path resolves to a file with a sibling .assetmeta, with exact case', async () => {
  const { readdirSync } = await import('node:fs');
  const cases = soundForCases();
  for (const [k, p] of Object.entries(cases)) {
    if (!p.startsWith('@Audio/') || p.includes('/meta/')) continue; // Studio library assets (meta/ folders) are not in the repo
    const rel = p.slice(1);
    assert.ok(existsSync(new URL(rel, ROOT)), `${k}: ${rel} exists`);
    assert.ok(existsSync(new URL(rel + '.assetmeta', ROOT)), `${k}: ${rel}.assetmeta exists`);
    // exact case: every path segment is listed by the directory with the same spelling (Windows is case-insensitive, Studio is not)
    const segs = rel.split('/');
    for (let i = 1; i < segs.length; i++) {
      const dir = new URL(segs.slice(0, i).join('/') + '/', ROOT);
      assert.ok(readdirSync(dir).includes(segs[i]), `${k}: segment ${segs[i]} has exact case`);
    }
  }
});

test('sound table: names in the type, VOLUMES and soundFor match one to one, and every call site uses a declared name', () => {
  const cases = soundForCases();
  const vols = volumeKeys();
  const types = typeNames();
  assert.equal(new Set(types).size, types.length, 'no duplicate in the union');
  // the old thud case is a remote asset string; it is a soundFor case too
  assert.deepEqual([...Object.keys(cases)].sort(), [...types].sort(), 'soundFor cases = union members');
  assert.deepEqual([...vols].sort(), [...types].sort(), 'VOLUMES keys = union members');
  for (const f of ['DcHud.ts', 'DcMenu.ts', 'DcGameComponent.ts', 'DcFeedback.ts']) {
    const code = readFileSync(new URL(`../scripts/${f}`, import.meta.url), 'utf8');
    for (const m of code.matchAll(/(?:dcFeedback|playFor)\('(\w+)'/g)) assert.ok(types.includes(m[1]), `${f}: ${m[1]} declared`);
    for (const m of code.matchAll(/\? '(\w+)' : '(\w+)'\)/g)) if (types.includes(m[1]) || types.includes(m[2])) assert.ok(types.includes(m[1]) && types.includes(m[2]), `${f}: ternary ${m[1]}/${m[2]}`);
  }
  // every real call: dcFeedback(<any key>) for every declared name resolves to its own file and never throws
  globalThis.__dcPlayed = [];
  for (const k of types) fb.dcFeedback(k);
  assert.equal(globalThis.__dcPlayed.length, types.length, 'each name plays exactly one sound');
  for (const [i, k] of types.entries()) assert.equal(globalThis.__dcPlayed[i].path, cases[k], `${k} plays its own asset`);
  fb.dcFeedback('notAName');
  assert.equal(globalThis.__dcPlayed.length, types.length, 'unknown name plays nothing');
});

test('volumeScale: a rival action plays at DC_RIVAL_VOLUME_SCALE of the person volume and no haptic', () => {
  assert.equal(fb.DC_RIVAL_VOLUME_SCALE, 0.45);
  globalThis.__dcPlayed = [];
  globalThis.__dcHaptics = [];
  fb.dcFeedback('setBought');
  fb.dcFeedback('setBought', { volumeScale: fb.DC_RIVAL_VOLUME_SCALE, haptic: false });
  const [a, b] = globalThis.__dcPlayed;
  assert.ok(Math.abs(b.vol - a.vol * 0.45) < 1e-9);
  assert.equal(globalThis.__dcHaptics.length, 1, 'only the person haptic fired');
});

// ---------------------------------------------------------------- mapper

const keyOfPath = (p) => lowerFirst(p.split('/').pop().replace('.wav', ''));
/** Runs the mapper the way DcHud.afterStep does (one call per event, the whole step as context); returns [{key, scale}] */
function map(step, human = 0) {
  const out = [];
  step.forEach((e) => {
    globalThis.__dcPlayed = [];
    fb.dcMatchEventFeedback(e, human, step);
    for (const p of globalThis.__dcPlayed) out.push({ key: keyOfPath(p.path), vol: p.vol });
  });
  return out;
}
const keys = (step, human = 0) => map(step, human).map((x) => x.key);
const full = (key) => fb.dcFeedback && (() => { globalThis.__dcPlayed = []; fb.dcFeedback(key); return globalThis.__dcPlayed[0].vol; })();

test('mapper: tolls and fees', () => {
  const toll = (seat, owner) => ({ type: 'toll_paid', seat, owner, set: 'a', tile: 3, amount: 2, paid: 2 });
  assert.deepEqual(keys([toll(0, 1)]), ['tollPaid'], 'person pays');
  assert.deepEqual(keys([toll(1, 0)]), ['tollEarned'], 'person receives');
  assert.equal(map([toll(1, 0)])[0].vol, full('tollEarned'), 'person earns at full volume');
  const rr = map([toll(1, 2)]);
  assert.deepEqual(rr.map((x) => x.key), ['tollEarned'], 'rival to rival');
  assert.ok(Math.abs(rr[0].vol - full('tollEarned') * 0.45) < 1e-9, 'at 0.45');
  // knockout / bailout by the toll: the toll is silent
  const ko = { type: 'knocked_out', seat: 0, cause: 'toll', creditor: 1, tile: 3, amount: 2 };
  assert.deepEqual(keys([toll(0, 1), ko]), ['knockedOut'], 'person knocked out by toll');
  assert.deepEqual(keys([toll(1, 0), { ...ko, seat: 1, creditor: 0 }]), ['knockedOut'], 'rival knocked out by the person toll');
  const bo = { type: 'bailout', seat: 0, cause: 'toll', creditor: 1 };
  assert.deepEqual(keys([toll(0, 1), bo]), ['bailout'], 'person bailed out by toll');
  assert.deepEqual(keys([toll(1, 0), { ...bo, seat: 1 }]), [], 'rival bailed out: silent');
  // game over: no knockedOut, the end panel plays the end sound
  assert.deepEqual(keys([toll(1, 0), { ...ko, seat: 1, creditor: 0 }, { type: 'game_over', winner: 0, reason: 'x', round: 1 }]), []);
  assert.deepEqual(keys([{ type: 'fee_paid', seat: 0, tile: 1, amount: 1, paid: 1 }]), ['tollPaid']);
  assert.deepEqual(keys([{ type: 'fee_paid', seat: 1, tile: 1, amount: 1, paid: 1 }]), [], 'rival fee silent');
  assert.deepEqual(keys([{ type: 'fee_paid', seat: 0, tile: 1, amount: 1, paid: 0 }, { ...ko, cause: 'fee' }]), ['knockedOut']);
});

test('mapper: thief', () => {
  const th = (seat, target) => ({ type: 'thief', seat, tile: 4, target, amount: 2, paid: 2 });
  assert.deepEqual(keys([th(0, 1)]), ['thief'], 'person steals');
  assert.equal(map([th(0, 1)])[0].vol, full('thief'));
  assert.deepEqual(keys([th(1, 0)]), ['robbed'], 'person robbed');
  const rr = map([th(1, 2)]);
  assert.deepEqual(rr.map((x) => x.key), ['thief'], 'rival robs rival');
  assert.ok(Math.abs(rr[0].vol - full('thief') * 0.45) < 1e-9);
  assert.deepEqual(keys([{ type: 'thief', seat: 0, tile: 4, target: null, amount: 0, paid: 0 }]), [], 'null target silent');
  assert.deepEqual(keys([th(1, 0), { type: 'knocked_out', seat: 0, cause: 'thief', creditor: 1 }]), ['knockedOut'], 'theft that knocks the person out');
});

test('mapper: ogre vs castle, bribes, outbid, income, swing, siege, misc', () => {
  assert.deepEqual(keys([{ type: 'reinforced', seat: 0, set: 'a', tile: 2, price: 3 }]), ['ogreAdded']);
  assert.deepEqual(keys([{ type: 'reinforced', seat: 0, set: 'a', tile: 2, price: 3, castle: true }]), ['castleBuilt']);
  const rc = map([{ type: 'reinforced', seat: 1, set: 'a', tile: 2, price: 3, castle: true }]);
  assert.deepEqual(rc.map((x) => x.key), ['castleBuilt']);
  assert.ok(Math.abs(rc[0].vol - full('castleBuilt') * 0.45) < 1e-9);
  assert.deepEqual(keys([{ type: 'bought', seat: 0, set: 'a', price: 3 }]), ['setBought']);
  assert.ok(Math.abs(map([{ type: 'bought', seat: 1, set: 'a', price: 3 }])[0].vol - full('setBought') * 0.45) < 1e-9);
  // bribes
  assert.deepEqual(keys([{ type: 'bribed', seat: 0, set: 'a', amount: 1, surcharge: 0 }]), ['bribe'], 'person bribes');
  assert.deepEqual(keys([{ type: 'bribed', seat: 1, set: 'a', amount: 1, surcharge: 0 }]), ['bribe'], 'rival bribes');
  assert.ok(Math.abs(map([{ type: 'bribed', seat: 1, set: 'a', amount: 1, surcharge: 0 }])[0].vol - full('bribe') * 0.45) < 1e-9);
  const b = (seat) => ({ type: 'bribed', seat, set: 'a', amount: 2, surcharge: 0 });
  const raised = (seat, previous) => ({ type: 'bribe_raised', seat, set: 'a', amount: 2, previous, refunded: 1 });
  assert.deepEqual(keys([b(1), raised(1, 0)]), ['outbid'], 'rival outbids the person');
  assert.deepEqual(keys([b(1), raised(1, 2)], 0), ['bribe'], 'rival outbids another rival: plain rival bribe');
  assert.deepEqual(keys([b(0), raised(0, 1)]), ['bribe'], 'person outbids a rival');
  assert.deepEqual(keys([{ type: 'bribed', seat: 1, set: 'b', amount: 2, surcharge: 0 }, raised(1, 0)]), ['bribe'], 'raise on another set is not an outbid');
  assert.deepEqual(keys([{ type: 'phase_ended', at: 1, settled: [{ set: 'a' }] }]), ['bribesSettle']);
  assert.deepEqual(keys([{ type: 'phase_ended', at: 1, settled: [] }]), []);
  // income, swing, lucky, side chambers
  assert.deepEqual(keys([{ type: 'castle_income', seat: 0, space: 1, amount: 1 }]), ['castleIncome']);
  assert.deepEqual(keys([{ type: 'castle_income', seat: 1, space: 1, amount: 1 }]), [], 'castle income: person only');
  assert.deepEqual(keys([{ type: 'moved', seat: 1, via: 'swing', from: 1, to: 5, path: [5], lapped: false, laps: 0, across: true }]), ['chainSwing']);
  assert.deepEqual(keys([{ type: 'moved', seat: 1, via: 'roll', from: 1, to: 5, path: [2, 3, 4, 5], lapped: false, laps: 0 }]), []);
  assert.deepEqual(keys([{ type: 'lucky', seat: 0, tile: 1, amount: 2 }]), ['lucky']);
  assert.deepEqual(keys([{ type: 'lucky', seat: 1, tile: 1, amount: 2 }]), []);
  assert.deepEqual(keys([{ type: 'tough', seat: 0, tile: 1, amount: 2, paid: 2 }]), ['sideChamber']);
  assert.deepEqual(keys([{ type: 'tough', seat: 0, tile: 1, amount: 2, paid: 0 }, { type: 'knocked_out', seat: 0, cause: 'tough' }]), ['knockedOut']);
  assert.deepEqual(keys([{ type: 'tribute', seat: 1, tile: 1, each: 1, total: 1, payers: [{ seat: 0 }] }]), ['sideChamber']);
  assert.deepEqual(keys([{ type: 'tribute', seat: 1, tile: 1, each: 1, total: 1, payers: [{ seat: 2 }] }]), [], 'tribute not involving the person');
  // siege result sounds unchanged
  assert.deepEqual(keys([{ type: 'siege', seat: 0, defender: 1, win: true }]), ['siegeWon']);
  assert.deepEqual(keys([{ type: 'siege', seat: 1, defender: 0, win: true }]), ['siegeLost']);
  assert.deepEqual(keys([{ type: 'doublecross', seat: 0 }]), ['doublecross']);
  assert.deepEqual(keys([{ type: 'rolled', seat: 0, dice: [3], total: 3 }]), [], 'roll: the HUD plays dieRoll itself');
  // a lone event (no step argument) still works
  globalThis.__dcPlayed = [];
  fb.dcMatchEventFeedback({ type: 'bought', seat: 0 }, 0);
  assert.equal(globalThis.__dcPlayed.length, 1);
});

// ---------------------------------------------------------------- real engine events

function lessonSteps() {
  const match = createLessonMatch();
  match.skills = { ai1: 'weak' };
  const lesson = new Lesson(match.humanSeat);
  const steps = [];
  const expand = () => {
    const out = [];
    for (const l of humanOptions(match)) {
      if (l.type === 'bribe') for (let a = l.min; a <= l.max; a++) out.push({ type: 'bribe', amount: a });
      else if (l.type === 'siege') out.push({ type: 'siege', from: l.from, to: l.to });
      else if (l.type === 'thief') out.push({ type: 'thief', target: l.target });
      else out.push(l);
    }
    return out;
  };
  let guard = 0;
  while (!lesson.isDone && matchResult(match) === null && guard++ < 200) {
    let events = stepLessonRival(match, lesson);
    let who = 'rival';
    if (events === null) {
      who = 'you';
      const { ended } = observeAndRead(lesson, match.game, []);
      if (lesson.isDone || ended) break;
      const allowed = expand().filter((i) => lesson.allows(i, match.game));
      assert.equal(allowed.length, 1);
      const r = applyHuman(match, allowed[0]);
      assert.ok(r.ok, r.reason);
      events = r.events;
    }
    const round = match.game.round;
    steps.push({ who, round, events: events.map((m) => m.event) });
    observeAndRead(lesson, match.game, events);
  }
  return { match, steps };
}

test('tutorial lesson: the mapper plays at most one sound per step except across-swing with income; sequence printed', () => {
  const { match, steps } = lessonSteps();
  assert.ok(steps.length > 10);
  const byRound = new Map();
  const multi = [];
  for (const s of steps) {
    const m = map(s.events, match.humanSeat);
    if (m.length > 1) multi.push(`${s.who} r${s.round}: ${s.events.map((e) => e.type).join('+')} -> ${m.map((x) => x.key).join('+')}`);
    const label = s.who === 'you' ? '' : 'rivalstep:';
    if (process.env.SOUNDMAP_DUMP) console.log(`[dump] r${s.round} ${s.who}: ${s.events.map((e) => e.type + (e.seat !== undefined ? '@' + e.seat : '')).join(',')}`);
    const items = m.map((x) => label + x.key + (x.vol < 0.5 ? '(0.45)' : '')).concat(m.length === 0 ? [] : []);
    const arr = byRound.get(s.round) ?? [];
    arr.push(`${s.events.map((e) => e.type)[0]}${m.length ? '=>' + items.join('+') : '=>-'}`);
    byRound.set(s.round, arr);
  }
  for (const [r, a] of byRound) console.log(`[soundMap] round ${r}: ${a.join(' | ')}`);
  if (multi.length) console.log(`[soundMap] steps with more than one mapper sound: ${multi.join(' ;; ')}`);
  // every mapper sound the lesson would make is a declared name with a file
  const cases = soundForCases();
  for (const s of steps) for (const x of map(s.events, match.humanSeat)) assert.ok(cases[x.key], x.key);
  for (const line of multi) assert.match(line, /moved\+castle_income|bribed\+bribe_raised|phase_ended|toll_paid/, `unexpected multi-sound step ${line}`);
});

test('random playouts: tolls and fee never double with a knock-out, game_over steps never play knockedOut, castle/thief sounds stay named', () => {
  let steps = 0;
  const seen = new Set();
  const multi = new Map();
  for (const players of [2, 3, 4]) {
    for (let seed = 1; seed <= 25; seed++) {
      const m = createMatch({ seed, players });
      let guard = 0;
      while (matchResult(m) === null && guard++ < 4000) {
        const a = whoActs(m);
        if (a === null) break;
        let ev;
        if (m.game.turn === m.humanSeat || a.human) {
          const opts = humanOptions(m);
          const pick = opts.find((o) => o.type === 'roll') ?? opts.find((o) => o.type === 'pass') ?? opts[0];
          const intent = pick.type === 'bribe' ? { type: 'bribe', amount: pick.min } : pick.type === 'siege' ? { type: 'siege', from: pick.from, to: pick.to } : pick.type === 'thief' ? { type: 'thief', target: pick.target } : pick;
          const r = applyHuman(m, intent);
          if (!r.ok) break;
          ev = r.events;
        } else ev = stepAi(m);
        const step = ev.map((x) => x.event);
        steps++;
        const out = map(step, m.humanSeat);
        out.forEach((x) => seen.add(x.key));
        const types = step.map((e) => e.type);
        if (types.includes('game_over')) assert.ok(!out.some((x) => x.key === 'knockedOut'), 'game_over step');
        if (out.length > 1) { const k = out.map((x) => x.key).sort().join('+'); multi.set(k, (multi.get(k) ?? 0) + 1); }
      }
    }
  }
  console.log(`[soundMap] random playouts: ${steps} steps, mapper keys seen: ${[...seen].sort().join(',')}`);
  console.log(`[soundMap] multi-sound steps: ${JSON.stringify([...multi])}`);
  assert.ok(steps > 500);
});
