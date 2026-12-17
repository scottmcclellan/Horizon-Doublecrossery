import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { RIVAL_NAME_POOL } from '../scripts/core/runData.ts';

// Knockout wording by cause (commit 0b0916a). DcHud.ts imports the Horizon SDK, so the real source of knockoutCauseText, describeEvent and popupFor is
// sliced out, type-stripped and imported (same technique as tests/hudEval.mjs, which starts its slice after knockoutCauseText and so cannot be reused).
const root = new URL('../', import.meta.url);
const HUD = fs.readFileSync(new URL('scripts/DcHud.ts', root), 'utf8').split('\r\n').join('\n');
function between(a, b) {
  const i = HUD.indexOf(a);
  assert.ok(i >= 0, `marker not found: ${a}`);
  const j = HUD.indexOf(b, i + a.length);
  assert.ok(j > i, `end marker not found: ${b}`);
  return HUD.slice(i, j);
}
const url = (rel) => pathToFileURL(new URL(rel, root).pathname.replace(/^\/([A-Za-z]:)/, '$1')).href;
const code = [
  `import { GAME_DATA } from ${JSON.stringify(url('scripts/core/data.ts'))};`,
  `import { cardSpriteKeyIn, chamberNameAt } from ${JSON.stringify(url('scripts/core/matchView.ts'))};`,
  `import { RUN_ECONOMY, BOSS_RESTRICTIONS, bossRestrictionIdsFor, bossPowerText, mapIdForSeed, BOSS_PACK } from ${JSON.stringify(url('scripts/core/runData.ts'))};`,
  between('function plain(', '\ninterface CardBits'),
  between('const EDITION =', '/** Chambers in the dungeon'),
  between('function money(', '/** The cause sentence of a knockout'),
  between('/** The cause sentence of a knockout', 'function pushView'),
  between('const EVENT_TITLES', "/** The battle panel's numbers"),
  between('/** Body of the boss introduction popup', 'const SIEGE_WIN_KEYS'),
  'export { describeEvent, popupFor };',
].join('\n');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-hud-ko-'));
const tmp = path.join(dir, 'hudKo.mts');
fs.writeFileSync(tmp, stripTypeScriptTypes(code, { mode: 'strip' }));
const out = path.join(dir, 'hudKo.mjs');
fs.renameSync(tmp, out);
const { describeEvent, popupFor } = await import(pathToFileURL(out).href);

const LONGEST = RIVAL_NAME_POOL.reduce((a, b) => (b.length > a.length ? b : a));
const fakeMatch = (rivalName = 'Bram') => ({ humanSeat: 0, game: { players: [{ name: 'You' }, { name: rivalName }], spaces: [] } });
const ko = (seat, cause) => ({ kind: 'knocked_out', step: 1, involvesHuman: true, event: { type: 'knocked_out', seat, cause, creditor: null, tile: 3, amount: 5, bribesForfeited: [], setsReturned: [] } });
const log = (match, seat, cause) => describeEvent(match, ko(seat, cause));
const popup = (match, seat, cause) => { const m = ko(seat, cause); return popupFor(match, m, describeEvent(match, m), [m]); };

test('log lines: all five causes, rival and human, exact text and no final period', () => {
  const m = fakeMatch('Bram');
  const rival = { toll: "Bram couldn't pay the toll and was eaten", tough: 'Bram never escaped the dungeon', tribute: 'Bram is knocked out', thief: 'Bram is knocked out', move_fee: 'Bram is knocked out' };
  const human = { toll: "You couldn't pay the toll and were eaten", tough: 'You never escaped the dungeon', tribute: 'You are knocked out', thief: 'You are knocked out', move_fee: 'You are knocked out' };
  for (const c of Object.keys(rival)) {
    assert.equal(log(m, 1, c), rival[c], `rival ${c}`);
    assert.equal(log(m, 0, c), human[c], `human ${c}`);
    assert.ok(!log(m, 1, c).endsWith('.') && !log(m, 0, c).endsWith('.'));
  }
});

test('popup body: toll and tough end with a period for rival and human; other causes keep the plain text', () => {
  const m = fakeMatch('Bram');
  assert.equal(popup(m, 1, 'toll').body, "Bram couldn't pay the toll and was eaten.");
  assert.equal(popup(m, 0, 'toll').body, "You couldn't pay the toll and were eaten.");
  assert.equal(popup(m, 1, 'tough').body, 'Bram never escaped the dungeon.');
  assert.equal(popup(m, 0, 'tough').body, 'You never escaped the dungeon.');
  for (const c of ['tribute', 'thief', 'move_fee']) {
    assert.equal(popup(m, 1, c).body, 'Bram is knocked out', `rival ${c}`);
    assert.equal(popup(m, 0, c).body, 'You are knocked out', `human ${c}`);
  }
  assert.equal(popup(m, 1, 'toll').title, 'Knocked out');
});

test('a rival with the longest pool name gets the same wording', () => {
  assert.ok(LONGEST.length <= 8 && LONGEST.length > 0);
  const m = fakeMatch(LONGEST);
  assert.equal(log(m, 1, 'toll'), `${LONGEST} couldn't pay the toll and was eaten`);
  assert.equal(log(m, 1, 'tough'), `${LONGEST} never escaped the dungeon`);
  assert.equal(popup(m, 1, 'tough').body, `${LONGEST} never escaped the dungeon.`);
});

test('the wording follows the event cause: same seat and tile, different cause, different text', () => {
  const m = fakeMatch('Bram');
  const texts = ['toll', 'tough', 'tribute'].map((c) => log(m, 1, c));
  assert.equal(new Set(texts).size, 3);
  assert.notEqual(popup(m, 1, 'toll').body, popup(m, 1, 'tough').body);
});

/** Two-seat game, seat to move is the human (non-AI) with its next roll landing on index 2. */
function landing(place, coins) {
  const s = createGame({ seed: 3, players: [{ id: 'p0', name: 'P0', isAi: false }, { id: 'p1', name: 'P1', isAi: true }], diceQueue: [1, 2, 1, 2], config: { layaway: false } });
  const seat = s.turn;
  s.players.forEach((p) => { p.isAi = p.seat !== seat; });
  place(s, seat);
  s.players[seat].coins = coins;
  return { s, seat };
}

test('rules: too little gold on a rival-owned set records cause toll with the owner as creditor', () => {
  const { s, seat } = landing((st, me) => {
    const j = st.spaces.findIndex((c) => c.g !== undefined);
    st.spaces[2] = { ...st.spaces[j] };
    st.owners[st.spaces[2].g] = 1 - me;
  }, 0);
  const r = applyIntent(s, seat, { type: 'roll' });
  assert.ok(r.ok);
  const k = r.events.filter((e) => e.type === 'knocked_out');
  assert.equal(k.length, 1);
  assert.equal(k[0].seat, seat);
  assert.equal(k[0].cause, 'toll');
  assert.equal(k[0].creditor, 1 - seat);
});

test('rules: too little gold on a trap records cause tough with no creditor', () => {
  const { s, seat } = landing((st) => { st.spaces[2] = { t: 'tough', k: 0, amt: 99 }; }, 5);
  const r = applyIntent(s, seat, { type: 'roll' });
  assert.ok(r.ok);
  const k = r.events.filter((e) => e.type === 'knocked_out');
  assert.equal(k.length, 1);
  assert.equal(k[0].cause, 'tough');
  assert.equal(k[0].creditor, null);
});
