import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

// The REAL creature profile table and helpers of scripts/DcMenu.ts (it imports the Horizon SDK so it cannot be loaded): lifted by source text and type-stripped.
// Used by the harnesses that eval the CREATURES table of DcGameComponent.ts, whose rows read homeKeys: creatureHomeKeys('<id>').
const MENU = fs.readFileSync(new URL('../scripts/DcMenu.ts', import.meta.url), 'utf8').split('\r\n').join('\n');
const a = MENU.indexOf('export type CreatureProfile');
const b = MENU.indexOf('export function creatureHomingOn');
const e = MENU.indexOf('\n}\n', b);
if (a < 0 || b < a || e < b) throw new Error('creature profile section not found in DcMenu.ts');
const code = stripTypeScriptTypes(MENU.slice(a, e + 3).replace(/^export /gm, ''));
export const { CREATURE_PROFILES, creatureHomeKeys, creatureHomingOn } = new Function(`${code}\nreturn {CREATURE_PROFILES, creatureHomeKeys, creatureHomingOn};`)();

// The real tileTemplateKey of DcMenu.ts (valid keys from TILE_TEMPLATE_KEYS in the same file).
const ka = MENU.indexOf('const TILE_TEMPLATE_KEYS');
const kb = MENU.indexOf('export function tileTemplateKey');
const kc = MENU.indexOf('\n}\n', kb);
if (ka < 0 || kb < ka || kc < kb) throw new Error('tileTemplateKey section not found in DcMenu.ts');
export const { TILE_TEMPLATE_KEYS, tileTemplateKey } = new Function(`${stripTypeScriptTypes(MENU.slice(ka, kc + 3).replace(/^export /gm, ''))}\nreturn {TILE_TEMPLATE_KEYS, tileTemplateKey};`)();
