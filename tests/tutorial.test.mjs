import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DEFAULT_WEB_SRC } from './ts-resolve.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const webSrc = (process.env.DC_WEB_SRC || DEFAULT_WEB_SRC).replace(/\\/g, '/').replace(/\/+$/, '');
const webPresent = existsSync(join(webSrc, 'rules.ts')) && existsSync(join(webSrc, 'tutorial', 'controller.ts'));
const skipWeb = webPresent ? false : `web game source not found at ${webSrc} (set DC_WEB_SRC); tutorial web-parity test skipped`;
if (skipWeb) console.log('# ' + skipWeb);

const coreUrl = (f) => pathToFileURL(join(here, '..', 'scripts', 'core', f)).href;
const webUrl = (f) => pathToFileURL(join(webSrc, f)).href;

const { startTutorialSession, resumeCard, clearProgress } = await import(coreUrl('tutorial/session.ts'));
const { memoryStorage, PROGRESS_KEY, COMPLETED_KEY, BEATS } = await import(coreUrl('tutorial/controller.ts'));
const { TUTORIAL_STEPS, TUTORIAL_DICE, TUTORIAL_CONFIG } = await import(coreUrl('tutorial/script-data.ts'));
const { COACH_TEMPLATES, HINT_TEMPLATES, confirmSkipCard: coachConfirmSkipCard } = await import(coreUrl('tutorial/coach-text.ts'));
const sessionMod = await import(coreUrl('tutorial/session.ts'));
const confirmSkipCard = sessionMod.confirmSkipCard || coachConfirmSkipCard;

const j = (x) => JSON.stringify(x);
const MAX_STEPS = 500;

/** Drive with the intended inputs. stopAtChapterCard: return 'card<n>' when a chapter card shows. */
function drive(s, rec = null, stopAtChapterCard = false) {
  for (let i = 0; i < MAX_STEPS; i++) {
    const v = s.view();
    if (rec) rec.push({ id: v.beatId, kind: v.kind, chapter: v.chapter, coach: v.coachText, hint: v.hintText, hl: [...v.highlights], card: v.card, game: j(s.game) });
    if (v.finished) return 'finish';
    if (stopAtChapterCard && v.chapterCard) return 'card' + v.chapterCard;
    const aw = s.awaiting();
    if (aw === 'human') {
      assert.equal(v.advancedBy, 'intent');
      const r = s.applyHuman(v.expected);
      assert.ok(r.ok, `expected intent rejected at ${v.beatId}: ${j(v.expected)}`);
    } else if (aw === 'rivals') {
      assert.equal(v.advancedBy, 'rivals');
      assert.ok(s.stepAi().length > 0, `rivals produced no events at ${v.beatId}`);
    } else if (v.kind === 'coach') { assert.equal(v.advancedBy, 'next'); s.next(); }
    else if (v.kind === 'chapterEnd') s.chooseCard('continue');
    else if (v.kind === 'pace') s.chooseCard('normal');
    else assert.fail(`stuck at ${v.beatId} (${v.kind}, awaiting ${aw})`);
  }
  assert.fail('tutorial did not finish');
}

function playThrough() {
  const storage = memoryStorage();
  const s = startTutorialSession({ storage });
  const events = [];
  s.onEvent((e) => events.push(e));
  const rec = [];
  assert.equal(drive(s, rec), 'finish');
  return { s, storage, rec, events, final: j(s.game) };
}

function stepOnce(t) {
  const v = t.view();
  const aw = t.awaiting();
  if (aw === 'human') assert.ok(t.applyHuman(v.expected).ok);
  else if (aw === 'rivals') t.stepAi();
  else if (v.kind === 'coach') t.next();
  else if (v.kind === 'chapterEnd') t.chooseCard('continue');
  else if (v.kind === 'pace') t.chooseCard('normal');
  else assert.fail('stuck ' + v.kind);
}

function playTo(t, id) {
  for (let i = 0; i < MAX_STEPS && t.view().beatId !== id; i++) stepOnce(t);
  assert.equal(t.view().beatId, id);
}

const base = playThrough();

test('full playthrough finishes, human wins by knockout (Rival A out on a toll), 4 chapters in order, completion flag written', () => {
  const { s, storage, rec, events } = base;
  assert.ok(s.view().finished);
  assert.equal(s.awaiting(), 'screen');
  const res = s.result();
  assert.ok(res, 'result present');
  assert.equal(res.humanWon, true);
  assert.equal(res.reason, 'knockout');
  assert.equal(res.winner, s.humanSeat);
  assert.equal(s.game.step, 'over');
  assert.equal(storage.get(COMPLETED_KEY), '1');
  assert.equal(storage.get(PROGRESS_KEY), null);
  assert.ok(s.view().awarded);
  assert.deepEqual(events.filter((e) => e.type === 'chapterComplete').map((e) => e.chapter), [1, 2, 3, 4]);
  assert.deepEqual(events.filter((e) => e.type === 'tutorialComplete'), [{ type: 'tutorialComplete', firstTime: true }]);
  assert.deepEqual([...new Set(rec.map((r) => r.chapter))], [1, 2, 3, 4]);
  const chapters = rec.map((r) => r.chapter);
  assert.deepEqual(chapters, [...chapters].sort(), 'chapters never go backwards');
  assert.equal(rec.length, BEATS.length, 'every beat visited exactly once');
  // NOTE: beat id 'c3.1' is shared by two consecutive player beats (roll then action), as in the web key scheme; all others are unique.
  const dupes = rec.map((r) => r.id).filter((id, i, a) => a.indexOf(id) !== i);
  assert.deepEqual(dupes, ['c3.1']);
});

// Intentional rewordings of the port against the web text (template key -> reason). Anything else differing fails.
const ALLOWED_REWORDINGS = {
  'tut.c4.1': 'owner decision 2026-12-07: sudden death is removed; the old "own N sets" line becomes the knockout setup line',
  'tut.c4.2': 'owner decision 2026-12-07: "Buy the last set now" (a sudden-death win) becomes a plain buy line',
  'tut.c3.2': 'web adds "or wait" to the pop-up line; the port has no timers, so a pop-up is dismissed by tap only',
  'tut.c3.9a': 'owner decision 2026-12-17: player text says "doublecrossery" (one word), the web says "double cross"',
  'tut.c3.9': 'owner decision 2026-12-17: player text says "doublecrossery" (one word), the web says "double cross"',
  'hint.next': 'web hint is worded for the web UI; the port says it for the Horizon HUD',
};

test('web parity: same beats, identical GameState at every step, only allow-listed text rewordings', { skip: skipWeb }, async () => {
  const wc = await import(webUrl('tutorial/controller.ts'));
  const wcp = await import(webUrl('tutorial/checkpoint.ts'));
  const wr = await import(webUrl('rules.ts'));
  const wt = await import(webUrl('tutorial/coach-text.ts'));

  let state = wcp.createTutorialGame();
  let ctl;
  const port = {
    handleIntent(id, intent) {
      const r = wr.applyIntent(state, wcp.seatOfId(state, id), intent);
      if (!r.ok) return false;
      state = r.state;
      ctl.onBroadcast({ state, events: r.events });
      return true;
    },
    hold() {}, release() {}, restartAt(s2) { state = s2; }, currentState: () => state,
  };
  ctl = new wc.TutorialController({ theme: 'dungeon', storage: wc.memoryStorage(), port, chapter: 1 });
  ctl.begin();
  const web = [];
  for (let i = 0; i < MAX_STEPS; i++) {
    const v = ctl.getState();
    web.push({ kind: v.kind, coach: v.coachText, game: j(state) });
    if (v.kind === 'finish') break;
    if (v.kind === 'player') assert.ok(ctl.submit(v.expected));
    else if (v.kind === 'auto') { const st = TUTORIAL_STEPS[ctl.stepCursor]; assert.ok(port.handleIntent(st.actor, st.intent)); }
    else if (v.kind === 'coach') ctl.next();
    else if (v.kind === 'chapterEnd') ctl.continueFromChapter();
    else if (v.kind === 'pace') ctl.choosePace('normal');
  }
  const ported = base.rec;
  // Owner decision 2026-12-07: the port's tutorial ends on a knockout, not sudden death. The web game has 65 beats, the port 67;
  // beats 0..PARITY_LAST (the buy of the last set) are the same beats and the same GameState, except the config's suddenDeath flag.
  const PARITY_LAST = ported.findIndex((r) => r.id === 'c4.2');
  assert.equal(PARITY_LAST, 62, 'the last beat before the web ending diverges is c4.2');
  assert.equal(web.length, 65, 'web beat count');
  assert.equal(ported.length, 67, 'port beat count');
  // The port's queue carries two more dice at its end (Rival A's finishing roll, 1 and 2): compare the queues up to the web's length.
  const noSd = (g, n) => { const o = JSON.parse(g); delete o.config.suddenDeath; o.diceQueue = o.diceQueue.slice(0, o.diceQueue.length - n); return j(o); };
  assert.deepEqual(JSON.parse(ported[0].game).diceQueue.slice(-2), [1, 2]);
  const textDiffs = [];
  for (let i = 0; i <= PARITY_LAST; i++) {
    assert.equal(ported[i].kind, web[i].kind, `kind @${i} (${ported[i].id})`);
    assert.equal(noSd(ported[i].game, 2), noSd(web[i].game, 0), `GameState differs @${i} (${ported[i].id})`);
    if (ported[i].coach !== web[i].coach) textDiffs.push(ported[i].id);
  }
  assert.equal(JSON.parse(web[0].game).config.suddenDeath, true, 'the web tutorial runs with sudden death');
  assert.ok(!JSON.parse(ported[0].game).config.suddenDeath, 'the port tutorial runs without it');
  assert.deepEqual(web.slice(PARITY_LAST + 1).map((w) => w.kind), ['pace', 'finish'], 'the web tail');

  // Template-level allow-list (also covers hints, which the walk does not show). The port's new key tut.c4.5 has no web twin.
  const diffKeys = [];
  for (const k of new Set([...Object.keys(wt.COACH_TEMPLATES), ...Object.keys(COACH_TEMPLATES)])) if (wt.COACH_TEMPLATES[k] !== COACH_TEMPLATES[k]) diffKeys.push(k);
  for (const k of new Set([...Object.keys(wt.HINT_TEMPLATES), ...Object.keys(HINT_TEMPLATES)])) if (wt.HINT_TEMPLATES[k] !== HINT_TEMPLATES[k]) diffKeys.push(k);
  assert.deepEqual(diffKeys.sort(), [...Object.keys(ALLOWED_REWORDINGS), 'tut.c4.5'].sort(), 'text templates differing from web must be exactly the allow-list');
  // Rendered coach text may differ only on the beats that use an allow-listed coach template (tut.c3.2, tut.c3.9a, tut.c3.9, tut.c4.1, tut.c4.2).
  for (const id of textDiffs) assert.ok(['c3.2', 'c3.9a', 'c3.9', 'c4.1', 'c4.2'].includes(id), `rendered coach text differs on non-allow-listed beat ${id}`);
});

test('gating: wrong actions are rejected with a hint and leave the game unchanged', () => {
  const t = startTutorialSession({ storage: memoryStorage() });
  const tried = [];
  const wrong = (beatId, label, cands) => {
    playTo(t, beatId);
    const v = t.view();
    const before = j(t.game);
    const stepBefore = t.match.step;
    const bad = cands.find((c) => j(c) !== j(v.expected));
    const r = t.applyHuman(bad);
    assert.equal(r.ok, false, `${beatId} accepted a wrong action ${j(bad)}`);
    assert.ok(typeof r.hint === 'string' && r.hint.trim().length > 0, `${beatId} empty hint`);
    assert.equal(j(t.game), before, `${beatId} changed the game`);
    assert.equal(t.match.step, stepBefore);
    assert.equal(t.view().beatId, beatId, 'beat unchanged');
    assert.equal(t.view().hintText, r.hint);
    tried.push(label);
  };
  wrong('c1.3a', 'roll', [{ type: 'buy' }, { type: 'pass' }]);
  playTo(t, 'c1.3');
  assert.equal(t.view().expected.type, 'bribe');
  wrong('c1.3', 'bribe', [{ type: 'bribe', amount: 3 }, { type: 'roll' }, { type: 'pass' }]);
  wrong('c2.4', 'buy', [{ type: 'roll' }, { type: 'pass' }]);
  wrong('c3.3', 'siege', [{ type: 'roll' }, { type: 'pass' }]);
  while (t.view().kind !== 'coach') stepOnce(t);
  wrong(t.view().beatId, 'coach', [{ type: 'roll' }]);
  assert.equal(tried.length, 5);
  assert.equal(drive(t), 'finish', 'lesson still completes after refusals');
  assert.equal(j(t.game), base.final);
});

test('skipStep plays the scripted intent and reaches the same final state; skipTutorial does not write completion', () => {
  const t = startTutorialSession({ storage: memoryStorage() });
  let played = 0;
  for (let i = 0; i < MAX_STEPS && !t.view().finished; i++) {
    const v = t.view();
    if (v.kind === 'player') { const ev = t.skipStep(); assert.ok(ev.length > 0); played++; }
    else if (v.kind === 'auto') assert.ok(t.stepAi().length > 0);
    else if (v.kind === 'coach' || v.kind === 'pace') t.skipStep();
    else if (v.kind === 'chapterEnd') t.chooseCard('continue');
    else assert.fail('stuck ' + v.kind);
  }
  assert.ok(t.view().finished);
  assert.ok(played > 0);
  assert.equal(j(t.game), base.final);

  const storage = memoryStorage();
  const u = startTutorialSession({ storage });
  for (let i = 0; i < 12; i++) stepOnce(u);
  assert.equal(confirmSkipCard().kind, 'confirm-skip');
  u.skipTutorial();
  assert.ok(u.view().exited);
  assert.equal(u.view().exitReason, 'skip');
  assert.equal(u.awaiting(), 'exited');
  assert.equal(storage.get(COMPLETED_KEY), null);
  assert.equal(u.view().awarded, false);
});

test('checkpoints: resume at each chapter boundary over the same storage, identical final state', () => {
  for (const ch of [1, 2, 3]) {
    const storage = memoryStorage();
    const a = startTutorialSession({ storage });
    let cur = drive(a, null, true);
    while (cur !== 'card' + ch) { a.chooseCard('continue'); cur = drive(a, null, true); }
    const boundary = j(a.game);
    assert.ok(storage.get(PROGRESS_KEY), `progress stored at chapter ${ch} boundary`);
    const card = resumeCard(storage);
    assert.ok(card && card.kind === 'welcome-back', `welcome-back card at ch ${ch}`);
    const b = startTutorialSession({ storage });
    assert.equal(b.view().chapter, ch + 1);
    assert.equal(j(b.game), boundary, `restored state at boundary ${ch}`);
    assert.equal(drive(b), 'finish');
    assert.equal(j(b.game), base.final);
    assert.equal(b.result().humanWon, true);
  }
  const fresh = memoryStorage();
  assert.equal(resumeCard(fresh), null);
  fresh.set(PROGRESS_KEY, '{"v":1,"chapter":3,"at":0}');
  assert.ok(resumeCard(fresh));
  clearProgress(fresh);
  assert.equal(fresh.get(PROGRESS_KEY), null);
  assert.equal(resumeCard(fresh), null);
});

test('restartChapter returns to the chapter start; restartAll returns to the very start', () => {
  const freshGame = j(startTutorialSession({ storage: memoryStorage() }).game);
  const t = startTutorialSession({ storage: memoryStorage() });
  assert.equal(drive(t, null, true), 'card1');
  t.chooseCard('continue');
  const c2start = t.view().beatId;
  const c2state = j(t.game);
  assert.equal(t.view().chapter, 2);
  for (let i = 0; i < 10; i++) stepOnce(t);
  assert.notEqual(j(t.game), c2state, 'played some of chapter 2');
  t.restartChapter();
  assert.equal(t.view().chapter, 2);
  assert.equal(t.view().beatId, c2start);
  assert.equal(j(t.game), c2state);
  t.restartAll();
  assert.equal(t.view().chapter, 1);
  assert.equal(t.view().beatId, 'c1.1');
  assert.equal(j(t.game), freshGame);
  assert.equal(drive(t), 'finish');
  assert.equal(j(t.game), base.final);
});

const BANNED = [/sudden/i, /colour/i, /defence/i, /centre/i, /Press /, /mouse/i, /keyboard/i, /lobby/i, /the page/i];

test('text hygiene: coach, hint and card text is non-empty, resolved and in house style', () => {
  const texts = [];
  const addCard = (where, c) => texts.push([where + ' card title', c.title], [where + ' card body', c.body], ...c.choices.map((x) => [where + ' choice', x.label]));
  for (const r of base.rec) {
    // auto (rivals) beats carry no coach line by design; cards are checked separately
    if (r.kind === 'coach' || r.kind === 'player') texts.push([r.id + ' coach', r.coach]);
    if (r.card) addCard(r.id, r.card);
  }
  // hints: one wrong action on every player and coach beat
  const t = startTutorialSession({ storage: memoryStorage() });
  for (let i = 0; i < MAX_STEPS && !t.view().finished; i++) {
    const v = t.view();
    if (v.kind === 'player' || v.kind === 'coach') {
      const bad = [{ type: 'roll' }, { type: 'pass' }, { type: 'buy' }].find((c) => j(c) !== j(v.expected));
      const r = t.applyHuman(bad);
      assert.equal(r.ok, false, `${v.beatId} accepted ${j(bad)}`);
      texts.push([v.beatId + ' hint', r.hint], [v.beatId + ' hintText', t.view().hintText]);
    }
    stepOnce(t);
  }
  addCard('confirm-skip', confirmSkipCard());
  const m = memoryStorage();
  m.set(PROGRESS_KEY, '{"v":1,"chapter":2,"at":0}');
  addCard('welcome-back', resumeCard(m));
  assert.ok(texts.length > 80, `only ${texts.length} texts collected`);
  for (const [where, text] of texts) {
    assert.ok(typeof text === 'string' && text.trim().length > 0, `${where}: empty text`);
    assert.ok(!/\{[^}]*\}/.test(text), `${where}: unresolved token in "${text}"`);
    for (const re of BANNED) assert.ok(!re.test(text), `${where}: banned ${re} in "${text}"`);
  }
});

test('highlights and card kinds come from the documented vocabulary', () => {
  const hlRe = /^(board|gold|sets-badge|popup|pace-buttons|seat:\d+|space:\d+|action:(roll|bribe|buy|pass|reinforce|castle|swing|thief|siege))$/;
  const kinds = new Set(['chapter', 'pace', 'finish', 'confirm-skip', 'welcome-back']);
  let n = 0;
  for (const r of base.rec) {
    for (const h of r.hl) { assert.match(h, hlRe, `${r.id}: bad highlight ${h}`); n++; }
    if (r.card) assert.ok(kinds.has(r.card.kind), `${r.id}: bad card kind ${r.card.kind}`);
  }
  assert.ok(n > 20);
  for (const k of ['chapter', 'pace', 'finish']) assert.ok(base.rec.some((r) => r.card && r.card.kind === k), `no ${k} card shown`);
  assert.ok(kinds.has(confirmSkipCard().kind));
});

test('determinism: two independent playthroughs are identical', () => {
  const again = playThrough();
  assert.deepEqual(again.rec.map((r) => [r.id, r.coach, r.hint, r.game]), base.rec.map((r) => [r.id, r.coach, r.hint, r.game]));
  assert.equal(again.final, base.final);
  assert.deepEqual(again.events, base.events);
});

// ---------- the ending (owner decisions 2026-12-07): sudden death is gone, the lesson ends by eliminating the rivals ----------

test('script data: 45 steps, 67 beats, 58 dice, no sudden death anywhere', () => {
  assert.equal(TUTORIAL_STEPS.length, 45);
  assert.equal(BEATS.length, 67);
  assert.equal(TUTORIAL_DICE.length, 58);
  assert.ok(TUTORIAL_DICE.every((d) => Number.isInteger(d) && d >= 1 && d <= 6));
  assert.ok(!TUTORIAL_CONFIG.suddenDeath, 'the tutorial config has sudden death off');
  assert.ok(!TUTORIAL_CONFIG.castlePassIncome, 'the tutorial keeps castle income off so it stays the web game');
  assert.ok(!JSON.stringify(TUTORIAL_STEPS).includes('suddenDeath'), 'no step expects a sudden-death ending');
  for (const [k, t] of [...Object.entries(COACH_TEMPLATES), ...Object.entries(HINT_TEMPLATES)]) assert.ok(!/sudden/i.test(t), `${k} mentions sudden death`);
  for (const r of base.rec) assert.ok(!/sudden/i.test(`${r.coach} ${r.hint ?? ''}`), `${r.id} coach text mentions sudden death`);
  assert.deepEqual(BEATS.slice(-7).map((b) => (b.kind === 'player' || b.kind === 'coach' ? b.key : b.kind + (b.step !== undefined ? ':' + (b.step + 1) : ''))),
    ['tut.c4.1', 'tut.c4.2a', 'tut.c4.2', 'auto:45', 'tut.c4.5', 'pace', 'finish']);
});

test('the ending: step 45 is Rival A rolling onto the person\'s castle in round 12, it cannot pay the toll and is knocked out', () => {
  const t = startTutorialSession({ storage: memoryStorage() });
  const seen = [];
  let guard = 0;
  while (!t.view().finished && guard++ < MAX_STEPS) {
    const v = t.view();
    const aw = t.awaiting();
    if (aw === 'human') { const r = t.applyHuman(v.expected); assert.ok(r.ok); seen.push(...r.events); }
    else if (aw === 'rivals') { const round = t.game.round; const ev = t.stepAi(); if (v.stepN === 45) assert.equal(round, 12, 'the finisher is in round 12'); seen.push(...ev); }
    else stepOnce(t);
    if (v.stepN === 44 && aw === 'human') assert.equal(t.game.step === 'over', false, 'the match is not over after the last buy');
  }
  const kinds = seen.map((m) => m.kind);
  const koIdx = kinds.lastIndexOf('knocked_out');
  assert.ok(koIdx >= 0 && seen[koIdx].event.cause === 'toll' && seen[koIdx].event.seat === 1 && seen[koIdx].event.creditor === t.humanSeat);
  assert.deepEqual(kinds.slice(koIdx - 3), ['rolled', 'moved', 'toll_paid', 'knocked_out', 'turn_ended', 'game_over']);
  const toll = seen[koIdx - 1].event;
  assert.equal(toll.type, 'toll_paid');
  assert.equal(toll.owner, t.humanSeat);
  assert.equal(toll.seat, 1);
  assert.equal(t.game.spaces[toll.tile].g, t.game.spaces[2].g, 'the toll is on chamber 2');
  assert.ok(t.game.castles.includes(toll.tile) && t.game.owners[t.game.spaces[toll.tile].g] === t.humanSeat, 'chamber 2 is the person\'s castle');
  assert.equal(seen[seen.length - 1].kind, 'game_over');
  const over = seen[seen.length - 1].event;
  assert.equal(over.reason, 'knockout');
  assert.equal(over.winner, t.humanSeat);
  assert.equal(t.game.round, 12);
  assert.ok(t.game.players.filter((p) => p.seat !== t.humanSeat).every((p) => p.out), 'both rivals are out');
  assert.equal(t.result().reason, 'knockout');
  assert.equal(t.result().humanWon, true);
  assert.equal(TUTORIAL_STEPS.length, 45);
  assert.equal(t.game.diceQueue.length, 0, 'the 58 scripted dice are all used, none left over and no rng fallback needed');
});
