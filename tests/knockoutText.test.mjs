import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';
import { GAME_DATA } from '../scripts/core/data.ts';
import { createGame, applyIntent } from '../scripts/core/rules.ts';
import { RIVAL_NAME_POOL, BOSS_CHAMBER_NAMES } from '../scripts/core/runData.ts';
import { chamberNameAt } from '../scripts/core/matchView.ts';
import { CREATURE_PROFILES, TILE_TEMPLATE_KEYS, tileTemplateKey as realTileKey } from './menuProfiles.mjs';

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
  `import { RUN_ECONOMY, BOSS_RESTRICTIONS, bossRestrictionIdsFor, bossPowerText, mapIdForSeed, BOSS_PACK, bossTileKeyForName } from ${JSON.stringify(url('scripts/core/runData.ts'))};`,
  `import { creatureHomingOn, tileTemplateKey } from ${JSON.stringify(url('tests/menuProfiles.mjs'))};`,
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

// ================================================================ toll line names the resident creature (commit a1f6de6)
// Boards are REAL (createGame boards of many seeds, chamber names from chamberNameAt, keys from the real tileTemplateKey); a state is CONSTRUCTED (and listed in `constructed`) only
// when no real board has it: the boss chambers (a boss board is a mutated game: bossChamber set), the Thief space as a toll tile (a toll is never taken there in play), and the eater-sibling fallback.
const BOSS_KEYS = { gorehornthrone: BOSS_CHAMBER_NAMES.forest, ssaraktomb: BOSS_CHAMBER_NAMES.desert, frostbightcitadel: BOSS_CHAMBER_NAMES.mountain };
const mkGame = (seed, n = 2) => {
  const g = createGame({ seed, players: Array.from({ length: n }, (_, i) => ({ id: 'p' + i, name: i === 1 ? 'Bram' : 'P' + i, isAi: i > 0 })) });
  g.players.forEach((p, i) => { p.name = i === 1 ? 'Bram' : i === 0 ? 'You' : 'P' + i; }); // seat order is shuffled by createGame: name by seat
  return g;
};
const realBoards = [];
for (let seed = 1; seed <= 120; seed++) for (const n of [2, 3, 4]) { try { realBoards.push(mkGame(seed, n)); } catch { /* seed not valid for this seat count */ } }
const matchOf = (game) => ({ humanSeat: 0, game });
const tollKo = (seat, tile, cause = 'toll') => ({ kind: 'knocked_out', step: 1, involvesHuman: true, event: { type: 'knocked_out', seat, cause, creditor: null, tile, amount: 5, bribesForfeited: [], setsReturned: [] } });
const tollLog = (game, tile, seat = 1, cause = 'toll') => describeEvent(matchOf(game), tollKo(seat, tile, cause));
const tollPopup = (game, tile, seat = 1, cause = 'toll') => { const m = tollKo(seat, tile, cause); return popupFor(matchOf(game), m, describeEvent(matchOf(game), m), [m]).body; };
/** Every prop chamber of the real boards: { game, i, name, key }. */
const realChambers = [];
for (const game of realBoards) game.spaces.forEach((sp, i) => { if (sp.t === 'prop') realChambers.push({ game, i, name: chamberNameAt(game, i), key: realTileKey(chamberNameAt(game, i)) }); });
const constructed = [];
/** A board state whose toll tile has tile key `key`: real when one exists, else constructed (recorded). */
function chamberWithKey(key) {
  const hit = realChambers.find((c) => c.key === key);
  if (hit !== undefined) return { game: hit.game, i: hit.i };
  if (key in BOSS_KEYS) {
    const game = mkGame(3);
    const i = game.spaces.findIndex((sp) => sp.t === 'prop' && sp.g === 's1');
    game.bossChamber = { set: 's1', seat: 1, name: BOSS_KEYS[key] };
    constructed.push(key);
    return { game, i };
  }
  const game = realBoards.find((g) => g.spaces.some((sp) => realTileKey(chamberNameAt(g, g.spaces.indexOf(sp))) === key));
  if (game !== undefined) { constructed.push(key + ' (non-prop tile)'); return { game, i: game.spaces.findIndex((sp, i) => realTileKey(chamberNameAt(game, i)) === key) }; }
  return null;
}
const rivalEaten = (res) => `Bram couldn't pay the toll and was eaten by ${res}`;
const homed = (key) => CREATURE_PROFILES.find((c) => c.homeKeys.includes(key));

test('toll on a chamber whose resident is an eater: names it, rival and human, log without period and popup with', () => {
  let n = 0;
  for (const c of realChambers) {
    const res = homed(c.key);
    if (res === undefined || !res.eats) continue;
    n++;
    assert.equal(tollLog(c.game, c.i, 1), `Bram couldn't pay the toll and was eaten by ${res.name}`, c.name);
    assert.equal(tollLog(c.game, c.i, 0), `You couldn't pay the toll and were eaten by ${res.name}`, c.name);
    assert.equal(tollPopup(c.game, c.i, 1), `Bram couldn't pay the toll and was eaten by ${res.name}.`, c.name);
    assert.equal(tollPopup(c.game, c.i, 0), `You couldn't pay the toll and were eaten by ${res.name}.`, c.name);
  }
  assert.ok(n > 100, 'many real eater chambers driven: ' + n);
  const names = new Set(realChambers.filter((c) => homed(c.key)?.eats).map((c) => homed(c.key).id));
  for (const id of ['minotaur', 'orc', 'spider', 'basilisk', 'kobold', 'goblin', 'wyrm', 'slime', 'toad']) assert.ok(names.has(id), id + ' seen on a real board');
});

test('toll on a chamber whose resident is not an eater: "is/are knocked out", never the word eaten, for every non-eater with a home key', () => {
  const drivable = CREATURE_PROFILES.filter((p) => !p.eats && p.homeKeys.length > 0);
  assert.ok(drivable.length >= 8, 'the non-eaters: ' + drivable.map((p) => p.id).join(','));
  for (const p of drivable) {
    for (const key of p.homeKeys) {
      const st = chamberWithKey(key);
      assert.ok(st !== null, `a board state for ${p.id} home key ${key}`);
      const lines = [tollLog(st.game, st.i, 1), tollLog(st.game, st.i, 0), tollPopup(st.game, st.i, 1), tollPopup(st.game, st.i, 0)];
      assert.equal(lines[0], "Bram couldn't pay the toll and is knocked out", `${p.id}/${key}`);
      assert.equal(lines[1], "You couldn't pay the toll and are knocked out", `${p.id}/${key}`);
      assert.equal(lines[2], "Bram couldn't pay the toll and is knocked out.", `${p.id}/${key}`);
      assert.equal(lines[3], "You couldn't pay the toll and are knocked out.", `${p.id}/${key}`);
      for (const l of lines) assert.ok(!/eaten/i.test(l) && !l.includes(p.name), `${p.id}/${key}: ${l}`);
    }
  }
  console.log('# constructed board states (no real board has them): ' + constructed.join(', '));
});

test('toll on a property chamber with no resident in its whole set: plain "was eaten" / "were eaten" with no creature (Chasm Bridge and Toll Gate are home to the wraith, an eater since the 2026-12-17 owner decision)', () => {
  for (const name of ['Chasm Bridge', 'Toll Gate']) {
    const c = realChambers.find((x) => x.name === name);
    assert.ok(c !== undefined, name + ' on a real board');
    assert.equal(homed(c.key)?.id, 'wraith', name);
    assert.equal(tollLog(c.game, c.i, 1), rivalEaten('the Wraith'), name);
    assert.equal(tollLog(c.game, c.i, 0), "You couldn't pay the toll and were eaten by the Wraith", name);
    assert.equal(tollPopup(c.game, c.i, 1), "Bram couldn't pay the toll and was eaten by the Wraith.", name);
    assert.equal(tollPopup(c.game, c.i, 0), "You couldn't pay the toll and were eaten by the Wraith.", name);
  }
  // CONSTRUCTED (no real board has it any more): a set whose spaces are all chambers without a resident (two Soul Vaults, as in the next test) falls back to the plain wording
  const sv = realChambers.find((c) => c.name === 'Soul Vault' && c.game.spaces.some((sp, j) => chamberNameAt(c.game, j) === 'Bone Throne'));
  assert.ok(sv !== undefined, 'a real board with Soul Vault and Bone Throne');
  assert.equal(homed(sv.key), undefined);
  const g = structuredClone(sv.game);
  g.spaces[g.spaces.findIndex((sp, j) => chamberNameAt(g, j) === 'Bone Throne')] = { ...sv.game.spaces[sv.i] };
  assert.equal(tollLog(g, sv.i, 1), "Bram couldn't pay the toll and was eaten");
  assert.equal(tollLog(g, sv.i, 0), "You couldn't pay the toll and were eaten");
  assert.equal(tollPopup(g, sv.i, 1), "Bram couldn't pay the toll and was eaten.");
  assert.equal(tollPopup(g, sv.i, 0), "You couldn't pay the toll and were eaten.");
});

test('same-set fallback: Soul Vault has no resident of its own, takes the Bone Throne lich (not an eater); with an eater sibling it names the eater; own resident wins over a sibling', () => {
  const sv = realChambers.find((c) => c.name === 'Soul Vault' && c.game.spaces.some((sp, j) => chamberNameAt(c.game, j) === 'Bone Throne'));
  assert.ok(sv !== undefined, 'a real board with Soul Vault and Bone Throne');
  assert.equal(homed(sv.key), undefined, 'Soul Vault has no home creature');
  assert.equal(tollLog(sv.game, sv.i, 1), "Bram couldn't pay the toll and is knocked out");
  assert.equal(tollPopup(sv.game, sv.i, 0), "You couldn't pay the toll and are knocked out.");
  // CONSTRUCTED: the dungeon edition's name of the Bone Throne tile is swapped for 'Mess Hall' (restored in finally), so the sibling resident is the Orc, an eater
  const tiles = GAME_DATA.editions.dungeon.sets.dblue.tiles;
  const bt = sv.game.spaces.findIndex((sp, j) => chamberNameAt(sv.game, j) === 'Bone Throne');
  const orig = tiles[sv.game.spaces[bt].k];
  assert.equal(orig, 'Bone Throne');
  tiles[sv.game.spaces[bt].k] = 'Mess Hall';
  try {
    assert.equal(chamberNameAt(sv.game, bt), 'Mess Hall');
    assert.equal(tollLog(sv.game, sv.i, 1), rivalEaten('the Orc'));
    assert.equal(tollPopup(sv.game, sv.i, 0), "You couldn't pay the toll and were eaten by the Orc.");
  } finally { tiles[sv.game.spaces[bt].k] = orig; }
  assert.equal(chamberNameAt(sv.game, bt), 'Bone Throne', 'edition restored');
  // own resident wins: on the original board the toll on Bone Throne names its own (non-eater) lich, and a Soul Vault-less set is unaffected
  const own = realChambers.find((c) => c.name === 'Bone Throne');
  assert.equal(tollLog(own.game, own.i, 1), "Bram couldn't pay the toll and is knocked out");
  const orcSet = structuredClone(sv.game);
  orcSet.spaces[orcSet.spaces.findIndex((sp, j) => chamberNameAt(orcSet, j) === 'Bone Throne')] = { ...sv.game.spaces[sv.i] }; // two Soul Vaults: no resident anywhere in the set
  assert.equal(tollLog(orcSet, sv.i, 1), "Bram couldn't pay the toll and was eaten");
});

test('table rules over the real CREATURE_PROFILES', () => {
  for (const id of ['thief', 'vampire', 'wizard', 'cultist', 'lich']) assert.equal(CREATURE_PROFILES.find((p) => p.id === id).eats, false, id + ' never eats');
  const gc = fs.readFileSync(new URL('scripts/DcGameComponent.ts', root), 'utf8');
  const rows = gc.slice(gc.indexOf('const CREATURES:'));
  const ids = [...rows.slice(0, rows.indexOf('\n];')).matchAll(/^\s+\{id: '([a-z]+)'/gm)].map((m) => m[1]);
  assert.equal(ids.length, 23); // 22 + the wraith row (main 2026-12-18); the wraith2, slime2, orc2... copies are separate rows without a profile (ids with digits do not match [a-z]+)
  // the castle row is a bestiary-only piece (homeKeys [], no toll, never eats): the one CREATURES id without a profile
  const profileIds = CREATURE_PROFILES.map((p) => p.id);
  for (const id of profileIds) assert.ok(ids.includes(id), id + ' (profile) is a CREATURES id');
  assert.deepEqual(ids.filter((id) => !profileIds.includes(id)), ['castle'], 'castle is the only CREATURES id without a profile');
  assert.equal(new Set(CREATURE_PROFILES.map((p) => p.id)).size, CREATURE_PROFILES.length, 'ids unique');
  for (const p of CREATURE_PROFILES) { assert.equal(typeof p.name, 'string'); assert.ok(p.name.trim().length > 0, p.id + ' has a name'); assert.equal(typeof p.eats, 'boolean'); }
  // a home key belongs to one creature only (otherwise creatureHomingOn would name the wrong one) and is a real tile key
  const all = CREATURE_PROFILES.flatMap((p) => p.homeKeys.map((k) => [k, p.id]));
  assert.equal(new Set(all.map((a) => a[0])).size, all.length, 'no home key claimed by two creatures');
  for (const [k, id] of all) assert.ok(TILE_TEMPLATE_KEYS.includes(k) || k in BOSS_KEYS, `${id} home key ${k} is a real tile key`);
  // every eater with a home chamber: the produced line contains "eaten by " + its name, for each of its home keys
  for (const p of CREATURE_PROFILES.filter((q) => q.eats && q.homeKeys.length > 0)) {
    for (const key of p.homeKeys) {
      const st = chamberWithKey(key);
      assert.ok(st !== null, `${p.id}/${key} drivable`);
      assert.ok(tollLog(st.game, st.i, 1).includes('eaten by ' + p.name), `${p.id}/${key}: ${tollLog(st.game, st.i, 1)}`);
      assert.ok(tollLog(st.game, st.i, 1).endsWith(p.name), 'the name ends the line');
    }
  }
  assert.equal(CREATURE_PROFILES.find((p) => p.id === 'ogre').homeKeys.length, 0, 'the ogre has no home chamber');
});

test('no cause other than toll ever names a creature, even on a chamber with an eater resident', () => {
  const orc = realChambers.find((c) => c.name === 'Mess Hall');
  const plain = { tough: ['never escaped the dungeon', 'never escaped the dungeon.'], tribute: ['is knocked out', 'is knocked out'], thief: ['is knocked out', 'is knocked out'], move_fee: ['is knocked out', 'is knocked out'] };
  const names = CREATURE_PROFILES.map((p) => p.name);
  for (const [cause, [lt, pt]] of Object.entries(plain)) {
    for (const [seat, who, verb] of [[1, 'Bram', ''], [0, 'You', '']]) {
      const l = tollLog(orc.game, orc.i, seat, cause), p = tollPopup(orc.game, orc.i, seat, cause);
      const t = seat === 0 ? lt.replace(/^is /, 'are ') : lt;
      assert.equal(l, `${who} ${t}`, cause);
      assert.equal(p, `${who} ${seat === 0 ? pt.replace(/^is /, 'are ') : pt}`, cause);
      for (const n of names) assert.ok(!l.includes(n) && !p.includes(n), `${cause}: ${l}`);
      assert.ok(!/ by |eaten/.test(l + p), cause);
    }
  }
});

test('the longest possible toll line (longest rival name + longest creature name)', (t) => {
  const eaters = CREATURE_PROFILES.filter((p) => p.eats && p.homeKeys.length > 0);
  const longest = eaters.reduce((a, b) => (b.name.length > a.name.length ? b : a));
  const st = chamberWithKey(longest.homeKeys[0]);
  const g = structuredClone(st.game);
  g.players[1].name = LONGEST;
  const line = tollLog(g, st.i, 1);
  const body = tollPopup(g, st.i, 1);
  assert.equal(line, `${LONGEST} couldn't pay the toll and was eaten by ${longest.name}`);
  assert.equal(body, line + '.');
  // brute force over every pool name and every eater: nothing longer
  let max = 0;
  for (const nm of RIVAL_NAME_POOL) for (const p of eaters) { const gg = structuredClone(chamberWithKey(p.homeKeys[0]).game); gg.players[1].name = nm; max = Math.max(max, tollLog(gg, chamberWithKey(p.homeKeys[0]).i, 1).length); }
  assert.equal(max, line.length);
  t.diagnostic(`longest toll line: ${line.length} chars (log), ${body.length} (popup): "${body}"`);
  console.log(`# longest toll line: ${line.length} chars (log), ${body.length} (popup): ${body}`);
});
