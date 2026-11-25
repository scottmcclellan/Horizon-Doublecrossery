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
const { TUTORIAL_STEPS } = await import(coreUrl('tutorial/script-data.ts'));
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

test('full playthrough finishes, human wins by sudden death, 4 chapters in order, completion flag written', () => {
  const { s, storage, rec, events } = base;
  assert.ok(s.view().finished);
  assert.equal(s.awaiting(), 'screen');
  const res = s.result();
  assert.ok(res, 'result present');
  assert.equal(res.humanWon, true);
  assert.equal(res.reason, 'suddenDeath');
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
  'tut.c3.2': 'web adds "or wait" to the pop-up line; the port has no timers, so a pop-up is dismissed by tap only',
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
  assert.equal(web.length, ported.length, 'beat count');
  const textDiffs = [];
  for (let i = 0; i < web.length; i++) {
    assert.equal(ported[i].kind, web[i].kind, `kind @${i} (${ported[i].id})`);
    assert.equal(ported[i].game, web[i].game, `GameState differs @${i} (${ported[i].id})`);
    if (ported[i].coach !== web[i].coach) textDiffs.push(ported[i].id);
  }
  assert.equal(base.final, j(state), 'final state');

  // Template-level allow-list (also covers hints, which the walk does not show).
  const diffKeys = [];
  for (const k of new Set([...Object.keys(wt.COACH_TEMPLATES), ...Object.keys(COACH_TEMPLATES)])) if (wt.COACH_TEMPLATES[k] !== COACH_TEMPLATES[k]) diffKeys.push(k);
  for (const k of new Set([...Object.keys(wt.HINT_TEMPLATES), ...Object.keys(HINT_TEMPLATES)])) if (wt.HINT_TEMPLATES[k] !== HINT_TEMPLATES[k]) diffKeys.push(k);
  assert.deepEqual(diffKeys.sort(), Object.keys(ALLOWED_REWORDINGS).sort(), 'text templates differing from web must be exactly the allow-list');
  // Rendered coach text may differ only on the beat that uses an allow-listed coach template (tut.c3.2 -> c3.2 popup beat).
  for (const id of textDiffs) assert.equal(id, 'c3.2', `rendered coach text differs on non-allow-listed beat ${id}`);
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

const BANNED = [/colour/i, /defence/i, /centre/i, /Press /, /mouse/i, /keyboard/i, /lobby/i, /the page/i];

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
