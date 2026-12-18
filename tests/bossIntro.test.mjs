import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  RUN_ECONOMY, BOSS_PACK, BOSS_RESTRICTIONS, BOSS_ART_KEYS, bossRestrictionIdsFor, bossPowerText, bossNameFor, mapIdForSeed,
} from '../scripts/core/runData.ts';
import { describeEvent, popupFor, bossIntroBody, bossIntroBodyPackOn, bossIntroBodyPackOff, BOSS_PACK_SHORT, HUD, between } from './hudEval.mjs';
import { MAPS, bossMatch } from './bossHelpers.mjs';

const ASSETS = fs.readFileSync(new URL('../scripts/DcAssets.ts', import.meta.url), 'utf8');
const TEXTURE_KEYS = new Set([...between('export const DC_TEXTURES = {', '} as const', ASSETS + '\n} as const').matchAll(/^\s+([A-Za-z0-9_]+):\s*new TextureAsset/gm)].map((m) => m[1]));
const plainText = (s) => s.replace(/−/g, '-').replace(/’/g, "'");

/** First seed (from 1) of `mapId` whose boss rule is `ruleId`. */
function seedFor(mapId, ruleId) {
  for (let seed = 1; seed < 2000; seed++) if (mapIdForSeed(seed) === mapId && bossRestrictionIdsFor(seed)[0] === ruleId) return seed;
  throw new Error(`no seed for ${mapId} ${ruleId}`);
}

/** The slice of a run the intro body reads: its seed and its own map (the seed's map unless the run was created with another). */
const runOf = (seed, mapId = mapIdForSeed(seed)) => ({ seed, mapId });

test("boss intro body: follows the run's own mapId, not the seed's map", () => {
  for (const mapId of MAPS) {
    const seed = seedFor(MAPS.find((m) => m !== mapId), 'heavy-tolls');
    assert.notEqual(mapIdForSeed(seed), mapId);
    const body = bossIntroBody(runOf(seed, mapId));
    assert.ok(body.startsWith(bossPowerText(mapId)), mapId);
    assert.ok(bossIntroBodyPackOn(runOf(seed, mapId)).startsWith(bossPowerText(mapId)), mapId);
    assert.ok(!body.includes(bossPowerText(mapIdForSeed(seed))));
    assert.ok(body.includes(plainText(BOSS_RESTRICTIONS.find((r) => r.id === 'heavy-tolls').text)), 'the rule still follows the seed');
  }
});

// ---------- E: the boss introduction popup ----------

test('boss intro body: all 3 maps x 4 boss rules have the exact format, no newline, at most 160 characters', () => {
  assert.equal(BOSS_RESTRICTIONS.length, 4);
  assert.equal(BOSS_PACK_SHORT, 'His rivals fight for him.');
  let longest = 0, n = 0;
  for (const mapId of MAPS) for (const rule of BOSS_RESTRICTIONS) {
    const seed = seedFor(mapId, rule.id);
    assert.equal(mapIdForSeed(seed), mapId);
    const body = bossIntroBody(runOf(seed));
    // the pack switch ships off: no pack sentence; the body is power, bailout, rule
    assert.equal(BOSS_PACK, false);
    assert.equal(body, `${bossPowerText(mapId)} Bailed out once for 6 gold. Rule: ${plainText(rule.text)}`, `${mapId} ${rule.id}`);
    assert.ok(!body.includes('His rivals fight for him'), 'no pack sentence while the switch is off');
    assert.equal(bossIntroBodyPackOff(runOf(seed)), body, 'forcing the switch off gives the shipped body');
    // with the switch on the sentence returns between the bailout and the rule
    const on = bossIntroBodyPackOn(runOf(seed));
    assert.equal(on, `${bossPowerText(mapId)} Bailed out once for 6 gold. His rivals fight for him. Rule: ${plainText(rule.text)}`, `${mapId} ${rule.id} pack on`);
    assert.ok(on.length <= 160, `${mapId} ${rule.id}: pack-on body ${on.length} characters`);
    assert.ok(!body.includes('\n'), `${mapId} ${rule.id}: no newline`);
    assert.ok(body.length <= 160, `${mapId} ${rule.id}: ${body.length} characters: ${body}`);
    assert.ok(!/[−’]/.test(body), 'plain characters only');
    assert.ok(!/undefined|NaN|\[object/.test(body));
    longest = Math.max(longest, body.length); n++;
  }
  assert.equal(n, 12);
  console.log(`bossIntro: ${n} bodies, longest ${longest} characters`);
});

test('boss intro body: the 6 comes from RUN_ECONOMY.bossBailout, the power from the map\'s boss power text', () => {
  const seed = seedFor('forest', 'heavy-tolls');
  assert.ok(bossIntroBody(runOf(seed)).includes(`Bailed out once for ${RUN_ECONOMY.bossBailout} gold.`));
  const was = RUN_ECONOMY.bossBailout;
  try {
    RUN_ECONOMY.bossBailout = 9;
    assert.ok(bossIntroBody(runOf(seed)).includes('Bailed out once for 9 gold.'), 'follows the data');
    assert.ok(!bossIntroBody(runOf(seed)).includes('6 gold'));
  } finally { RUN_ECONOMY.bossBailout = was; }
  assert.ok(bossIntroBody(runOf(seed)).includes('for 6 gold.'));
  for (const mapId of MAPS) assert.ok(bossIntroBody(runOf(seedFor(mapId, 'no-mercy'))).startsWith(bossPowerText(mapId)));
  assert.match(HUD, /`Bailed out once for \$\{RUN_ECONOMY\.bossBailout\} gold\.`/);
  assert.match(HUD, /if \(BOSS_PACK\) parts\.push\(BOSS_PACK_SHORT\);/);
});

test('boss intro source shape: pending set only for a boss node of a run without lesson at step 0; queued once from finishIntro; popup holds; console line', () => {
  assert.match(HUD, /private bossIntroPending: boolean = false;/);
  assert.match(HUD, /this\.bossIntroPending = this\.lesson === null && variant !== null && this\.run !== null && runNode\(this\.run\)\.boss && this\.match\.step === 0;/);
  // set after the match exists and the lesson is decided, in startMatch
  const start = between('private startMatch(', 'private decidingAfterIntro');
  assert.ok(start.includes('this.bossIntroPending ='));
  assert.ok(start.indexOf('this.lesson = new Lesson') < start.indexOf('this.bossIntroPending ='), 'decided after the lesson branch');
  assert.ok(start.indexOf('this.bossIntroPending =') < start.indexOf('this.popups = [];'));
  // queued only when pending, once
  const q = between('private queueBossIntro(): void {', '/** DcGameComponent -> here');
  assert.match(q, /if \(!this\.bossIntroPending\) return;\s*this\.bossIntroPending = false;/);
  assert.ok(q.indexOf('if (!this.bossIntroPending) return;') < q.indexOf('this.popups.push('));
  assert.match(q, /holds: true/);
  assert.match(q, /body: bossIntroBody\(run\)/);
  assert.match(q, /title: boss/);
  assert.match(q, /console\.log\(`\[DcHud\] boss intro shown boss=\$\{boss\}`\);/);
  assert.ok(q.indexOf('this.popups.push(') < q.indexOf('[DcHud] boss intro shown boss='));
  // called from finishIntro, and only there
  const fin = between('private finishIntro(): void {', 'private queueBossIntro');
  assert.ok(fin.includes('this.queueBossIntro();'));
  assert.ok(fin.indexOf('this.queueBossIntro();') < fin.indexOf('this.render();'), 'queued before the redraw');
  assert.equal((HUD.match(/this\.queueBossIntro\(\)/g) ?? []).length, 1);
  // fast pace never dismisses a holding popup; a plain tap still does
  assert.match(HUD, /this\.popups\[0\]\?\.holds !== true && this\.anim === null && getPace\(\) === 'fast'/);
  assert.match(HUD, /\/\*\* True for the boss introduction: fast pace never dismisses it, only a tap does\. \*\/\s*holds\?: boolean;/);
  assert.equal((HUD.match(/holds: true/g) ?? []).length, 1, 'only the boss intro holds');
});

test('boss intro: the popup title is the boss name and its art key is the boss\'s own', () => {
  const q = between('private queueBossIntro(): void {', '/** DcGameComponent -> here');
  assert.match(q, /const mapId = run\.mapId;\s*const boss = bossNameFor\(mapId\);\s*const artKey = bossArtKeyFor\(mapId\);/);
  assert.deepEqual(Object.values(BOSS_ART_KEYS).sort(), ['boss_frostbight', 'boss_gorehorn', 'boss_ssarak']);
  assert.deepEqual(MAPS.map((m) => BOSS_ART_KEYS[m]), ['boss_gorehorn', 'boss_ssarak', 'boss_frostbight']);
  assert.deepEqual(MAPS.map(bossNameFor).map((n) => n.toLowerCase()), MAPS.map((m) => BOSS_ART_KEYS[m].slice(5)).map((k) => k));
});

// ---------- F: hero art chain ----------

test('hero art: every key the HUD can assign exists in DC_TEXTURES, so no existing popup loses its picture', () => {
  const arr = (name) => [...HUD.match(new RegExp(`const ${name} = \\[([^\\]]*)\\]`))[1].matchAll(/'([a-z_0-9]+)'/g)].map((m) => m[1]);
  const assigned = new Set([...arr('SIEGE_WIN_KEYS'), ...arr('SIEGE_FAIL_KEYS'), ...arr('BRIBE_SETTLED_KEYS')]);
  for (const m of HUD.matchAll(/p\.heroKey = '([a-z_0-9]+)'/g)) assigned.add(m[1]);
  for (const m of HUD.matchAll(/heroKey: '([a-z_0-9]+)'/g)) assigned.add(m[1]);
  assert.deepEqual([...assigned].sort(), ['bribe_settled_1', 'bribe_settled_2', 'bribe_settled_3', 'lesson_spare', 'outbid_1', 'siege_fail_1', 'siege_fail_2', 'siege_win_1', 'siege_win_2', 'siege_win_3', 'siege_win_4']);
  for (const k of assigned) assert.ok(TEXTURE_KEYS.has(k), `${k} is registered in DC_TEXTURES`);
  // the old hand-written chain covered these ten; each still resolves
  for (const k of ['siege_win_1', 'siege_win_2', 'siege_win_3', 'siege_win_4', 'bribe_settled_1', 'bribe_settled_2', 'bribe_settled_3', 'outbid_1', 'siege_fail_1', 'siege_fail_2']) assert.ok(TEXTURE_KEYS.has(k), k);
  assert.ok(TEXTURE_KEYS.size > 100, `parsed ${TEXTURE_KEYS.size} texture keys`);
});

test('hero art: every boss art key is registered, so the boss intro uses the hero variant; an unknown key still falls back to plain', () => {
  for (const k of Object.values(BOSS_ART_KEYS)) assert.ok(TEXTURE_KEYS.has(k), `${k} is registered in DC_TEXTURES`);
  // the intro popup only carries a key that resolves, so the plain variant shows without an empty picture
  const q = between('private queueBossIntro(): void {', '/** DcGameComponent -> here');
  assert.match(q, /heroKey: dcTexture\(artKey\) !== null \? artKey : null/);
  // the render chain is generic and every flag follows the RESOLVED art, not the key
  const chain = between('const heroKey = pop !== undefined ? pop.heroKey : null;', 'this.renderTutorial(');
  assert.match(chain, /const heroArt = heroKey !== null \? dcTexture\(heroKey\) : null;/);
  assert.match(chain, /vm\.popupArt = pop !== undefined && heroArt === null && pop\.cardKey !== null \? cardTexture\(pop\.cardKey\) : null;/);
  assert.match(chain, /vm\.showPopupHero = heroArt !== null;/);
  assert.match(chain, /const exitBanner = exitPop && heroArt === null \? dcTexture\('end_lose'\) : null;/);
  assert.match(chain, /vm\.showPopupPlain = heroArt === null && exitBanner === null;/);
  assert.match(chain, /vm\.popupHeroArt = heroArt;/);
  assert.ok(!/heroKey === 'siege_win_1'/.test(HUD), 'the hand-written key chain is gone');
  // evaluate the chain's three flags with a texture table: a registered key shows hero art, an unregistered or null one the plain variant
  const flags = (heroKey, cardKey) => {
    const dcTexture = (k) => (TEXTURE_KEYS.has(k) ? { tex: k } : null);
    const heroArt = heroKey !== null ? dcTexture(heroKey) : null;
    return { hero: heroArt !== null, plain: heroArt === null, popupArt: heroArt === null && cardKey !== null ? dcTexture(cardKey) : null };
  };
  assert.equal(flags('siege_win_2', null).hero, true);
  assert.equal(flags('boss_unknown_key', null).hero, false);
  assert.equal(flags('boss_unknown_key', null).plain, true);
  assert.equal(flags(null, null).plain, true);
  // and the boss intro uses the hero variant for every boss
  for (const mapId of MAPS) {
    const f = flags(BOSS_ART_KEYS[mapId], null);
    assert.equal(f.hero, true, mapId);
    assert.equal(f.plain, false, mapId);
  }
});

// Studio's record lost these 13 after a partial delete and revert on 2026-12-18; they still render; empty the list when the icons are re-uploaded.
const REFS_RECORD_GAPS = ['ach_army_png_65b50f94','ach_back10_png_641cae90','ach_back5_png_9002c71c','ach_barehands_png_159c62be','ach_baron_png_18f023e0','ach_bidwar_png_c72dc69a','ach_blitz_png_6014759e','ach_block_png_e1d7f52e','ach_bossslayer_png_bbd941ff','ach_bribed_png_c1bbb2ac','ach_bridesmaid_png_dd5c2616','ach_castlebuilder_png_264c4156','ach_cleanhands_png_9c3d6e19'];

test('DcAssets: every trashbyrdsteam/<package>@ reference has a packageName in .genstudio_asset_refs.json', () => {
  const names = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') {
      if (typeof v.packageName === 'string') names.add(v.packageName);
      Object.values(v).forEach(walk);
    }
  };
  walk(JSON.parse(fs.readFileSync(new URL('../.genstudio_asset_refs.json', import.meta.url), 'utf8')));
  const used = [...ASSETS.matchAll(/trashbyrdsteam\/([^@"']+)@/g)].map((m) => m[1]);
  assert.ok(used.length > 100, `parsed ${used.length} references`);
  const metaPkg = fs.readFileSync(new URL('../.meta/package.json', import.meta.url), 'utf8');
  const missing = used.filter((p) => !names.has(p) && !(REFS_RECORD_GAPS.includes(p) && metaPkg.includes(p)));
  assert.deepEqual(missing, [], 'references to packages Studio has not registered');
});

// ---------- G: siege popup title ----------

const wrap = (m, event, involvesHuman = true) => ({ kind: event.type, step: 1, involvesHuman, event });
const siegeEv = (o) => ({
  type: 'siege', seat: 0, defender: 1, from: 'gray', to: 'pink', attRoll: 4, defRoll: 2, attBonus: 0, defBonus: 0, attTotal: 4, defTotal: 2,
  win: true, captured: true, revenge: false, revengeBonus: 0, fee: 1, feeToDefender: false, removedTile: null, pWin: 0.5, ...o,
});

test('siege popup title: "Siege succeeded" when the attacker won, "Siege failed" otherwise, for the person and a rival attacking', () => {
  const b = bossMatch('forest');
  const [r1, r2] = b.rivals;
  const cases = [
    { seat: b.human, defender: r1, win: true, want: 'Siege succeeded' },
    { seat: b.human, defender: r1, win: false, captured: false, want: 'Siege failed' },
    { seat: r1, defender: b.human, win: true, want: 'Siege succeeded' },
    { seat: r1, defender: b.human, win: false, captured: false, want: 'Siege failed' },
    // an ogre-removing win and a castle-crumbling win are still wins
    { seat: r1, defender: b.human, win: true, captured: false, removedTile: 4, want: 'Siege succeeded' },
    { seat: b.human, defender: b.boss, win: true, castlesLost: [3], want: 'Siege succeeded' },
  ];
  for (const { want, ...o } of cases) {
    const w = wrap(b.m, siegeEv(o));
    const p = popupFor(b.m, w, describeEvent(b.m, w), []);
    assert.ok(p, 'a siege on or by the person pops up');
    assert.equal(p.title, want, JSON.stringify(o));
  }
  // rival against rival: no popup at all
  assert.equal(popupFor(b.m, wrap(b.m, siegeEv({ seat: r1, defender: r2 }), false), 'x', []), null);
  // the other popups keep their titles
  const toll = { type: 'toll_paid', seat: b.human, owner: r1, set: 'gray', tile: 0, amount: 2, paid: 2 };
  assert.equal(popupFor(b.m, wrap(b.m, toll), describeEvent(b.m, wrap(b.m, toll)), []).title, 'Toll');
  const grace = { type: 'grace', seat: b.human, set: 'gray', owner: r1 };
  assert.equal(popupFor(b.m, wrap(b.m, grace), describeEvent(b.m, wrap(b.m, grace)), []).title, 'Spared');
});

// ---------- H: the map line ----------

test('map selection line: "<boss>: <power> Rule: <name>" for each map, built from the same data as the intro', () => {
  assert.match(HUD, /vm\.mapSelRule = `\$\{bossNameFor\(run\.mapId\)\}: \$\{bossPowerText\(run\.mapId\)\} Rule: \$\{plain\(rule\.name\)\}`;/);
  for (const mapId of MAPS) for (const rule of BOSS_RESTRICTIONS) {
    const seed = seedFor(mapId, rule.id);
    const line = `${bossNameFor(mapIdForSeed(seed))}: ${bossPowerText(mapIdForSeed(seed))} Rule: ${plainText(rule.name)}`;
    assert.ok(line.length > 20 && !line.includes('\n'));
    assert.ok(line.startsWith(`${bossNameFor(mapId)}: `));
  }
});
