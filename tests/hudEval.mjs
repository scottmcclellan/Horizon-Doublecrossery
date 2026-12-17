// Evaluates the real text functions of scripts/DcHud.ts (which imports the Horizon SDK and so cannot be imported): slices their source out,
// strips the types and imports the result. Same technique as tests/siegeTollText.test.mjs. Not a test file itself.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripTypeScriptTypes } from 'node:module';

const root = new URL('../', import.meta.url);
export const HUD = fs.readFileSync(new URL('scripts/DcHud.ts', root), 'utf8').split('\r\n').join('\n');
export function between(a, b, src = HUD) {
  const i = src.indexOf(a);
  assert.ok(i >= 0, `marker not found: ${a}`);
  const j = src.indexOf(b, i + a.length);
  assert.ok(j > i, `end marker not found: ${b}`);
  return src.slice(i, j);
}
const url = (rel) => pathToFileURL(new URL(rel, root).pathname.replace(/^\/([A-Za-z]:)/, '$1')).href;
const parts = [
  between('function plain(', '\ninterface CardBits'),
  between('const EDITION =', '/** Chambers in the dungeon'),
  between('function money(', '/** One event in words'),
  between('/** One event in words', 'function pushView'),
  between('const EVENT_TITLES', "/** The battle panel's numbers"),
  between('/** Body of the boss introduction popup', 'const SIEGE_WIN_KEYS'),
];
const build = (packOn) => [
  `import { GAME_DATA } from ${JSON.stringify(url('scripts/core/data.ts'))};`,
  `import { cardSpriteKeyIn, chamberNameAt } from ${JSON.stringify(url('scripts/core/matchView.ts'))};`,
  `import { RUN_ECONOMY, BOSS_RESTRICTIONS, bossRestrictionIdsFor, bossPowerText, mapIdForSeed${packOn === null ? ', BOSS_PACK' : ''} } from ${JSON.stringify(url('scripts/core/runData.ts'))};`,
  ...(packOn === null ? [] : [`const BOSS_PACK = ${packOn};`]),
  ...parts,
  'export { describeEvent, popupFor, bossIntroBody, BOSS_PACK_SHORT };',
].join(String.fromCharCode(10));
async function load(packOn, tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dc-hud-boss-'));
  const file = path.join(dir, `hudBoss${tag}.mts`);
  fs.writeFileSync(file, stripTypeScriptTypes(build(packOn), { mode: 'strip' }));
  const out = path.join(dir, `hudBoss${tag}.mjs`);
  fs.renameSync(file, out);
  return import(pathToFileURL(out).href);
}
// as shipped: BOSS_PACK is imported from runData (the real switch)
export const { describeEvent, popupFor, bossIntroBody, BOSS_PACK_SHORT } = await load(null, 'A');
// the same source with the switch forced to true / false, so both branches of bossIntroBody stay covered
export const bossIntroBodyPackOn = (await load(true, 'B')).bossIntroBody;
export const bossIntroBodyPackOff = (await load(false, 'C')).bossIntroBody;
